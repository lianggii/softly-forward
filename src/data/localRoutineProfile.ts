import { z } from 'zod';
import { habitSchema, routineBlockSchema, scheduleRuleSchema, type EntityByStore } from './domain';
import { notifyLocalDatabaseChanged, openDatabase } from './database';
import { readLocalWorkflowProfile, saveLocalWorkflowProfileReport } from '../native/platform';

const localRoutineProfileSchema = z.object({
  id: z.string().trim().min(1).max(120),
  blocks: z.array(z.object({
    name: z.string().trim().min(1).max(80),
    startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1),
    override: z.boolean().optional(),
  }).strict()).min(1),
  routines: z.array(z.object({
    matches: z.array(z.string().trim().min(1)).min(1),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).optional(),
    name: z.string().trim().min(1).max(160),
    block: z.string().trim().min(1).max(80),
    priority: z.enum(['protect', 'keep', 'flexible']),
    durationMinutes: z.number().int().min(0).max(1440),
    minimumDurationMinutes: z.number().int().min(0).max(1440),
    splittable: z.boolean().default(false),
  }).strict()).min(1),
}).strict().superRefine((profile, context) => {
  const blockNames = new Set(profile.blocks.map((block) => block.name));
  if (blockNames.size !== profile.blocks.length) {
    context.addIssue({ code: 'custom', path: ['blocks'], message: 'Block names must be unique.' });
  }
  const routineNames = new Set<string>();
  profile.routines.forEach((routine, index) => {
    if (!blockNames.has(routine.block)) context.addIssue({ code: 'custom', path: ['routines', index, 'block'], message: `Unknown routine block: ${routine.block}` });
    if (routineNames.has(routine.name.toLocaleLowerCase())) context.addIssue({ code: 'custom', path: ['routines', index, 'name'], message: 'Routine names must be unique.' });
    routineNames.add(routine.name.toLocaleLowerCase());
    if (routine.minimumDurationMinutes > routine.durationMinutes) context.addIssue({ code: 'custom', path: ['routines', index, 'minimumDurationMinutes'], message: 'Minimum duration cannot exceed its target.' });
  });
});

export type LocalRoutineProfile = z.infer<typeof localRoutineProfileSchema>;

export type LocalRoutineProfileReport = {
  profileId: string;
  status: 'applied' | 'rejected' | 'already-applied' | 'not-configured';
  blocksCreated: number;
  routinesUpdated: number;
  unmatchedRoutines?: string[];
  message?: string;
};

export class LocalRoutineProfileError extends Error {
  constructor(message: string, readonly report: LocalRoutineProfileReport) {
    super(message);
    this.name = 'LocalRoutineProfileError';
  }
}

function makeEntity<T extends { id: string; createdAt: string; updatedAt: string }>(input: Omit<T, 'id' | 'createdAt' | 'updatedAt'>): T {
  const now = new Date().toISOString();
  return { ...input, id: globalThis.crypto.randomUUID(), createdAt: now, updatedAt: now } as T;
}

function normalize(value: string): string {
  return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function matchesRoutine(habit: EntityByStore['habits'], rule: EntityByStore['scheduleRules'], matches: string[]): boolean {
  const haystack = normalize(`${habit.name} ${rule.name}`);
  return matches.some((phrase) => haystack.includes(normalize(phrase)));
}

function matchesApplicability(rule: EntityByStore['scheduleRules'], weekdays: number[] | undefined): boolean {
  if (!weekdays) return true;
  if (rule.applicability.kind !== 'weekdays') return false;
  const expected = [...weekdays].sort((left, right) => left - right);
  const actual = [...rule.applicability.weekdays].sort((left, right) => left - right);
  return expected.length === actual.length && expected.every((day, index) => day === actual[index]);
}

function blockOverlaps(left: LocalRoutineProfile['blocks'][number], right: LocalRoutineProfile['blocks'][number]): boolean {
  return left.weekdays.some((day) => right.weekdays.includes(day))
    && left.startTime < right.endTime && right.startTime < left.endTime;
}

function validateProfileBlocks(profile: LocalRoutineProfile): void {
  for (const block of profile.blocks) routineBlockSchema.parse({ ...makeEntity(block), position: 0, enabled: true });
  for (let left = 0; left < profile.blocks.length; left += 1) {
    for (let right = left + 1; right < profile.blocks.length; right += 1) {
      const a = profile.blocks[left]!;
      const b = profile.blocks[right]!;
      if (blockOverlaps(a, b) && Boolean(a.override) === Boolean(b.override)) {
        throw new Error(`The ${a.name} and ${b.name} routine blocks overlap without a special-window override.`);
      }
    }
  }
}

export async function applyLocalRoutineProfile(profile: LocalRoutineProfile): Promise<LocalRoutineProfileReport> {
  validateProfileBlocks(profile);
  const database = await openDatabase();
  const transaction = database.transaction(['routineBlocks', 'scheduleRules', 'habits'], 'readwrite');
  const blocksStore = transaction.objectStore('routineBlocks');
  const rulesStore = transaction.objectStore('scheduleRules');
  const habitsStore = transaction.objectStore('habits');
  const [existingBlocks, rules, habits] = await Promise.all([blocksStore.getAll(), rulesStore.getAll(), habitsStore.getAll()]);
  const report: LocalRoutineProfileReport = {
    profileId: profile.id,
    status: 'rejected',
    blocksCreated: 0,
    routinesUpdated: 0,
  };

  if (existingBlocks.length > 0) {
    report.message = 'Routine blocks already exist, so the local profile was not allowed to replace them.';
    transaction.abort();
    await transaction.done.catch(() => undefined);
    throw new LocalRoutineProfileError(report.message, report);
  }

  const habitsById = new Map(habits.map((habit) => [habit.id, habit]));
  const linkedRoutines = rules.flatMap((rule) => {
    const habit = rule.habitId ? habitsById.get(rule.habitId) : undefined;
    return habit ? [{ habit, rule }] : [];
  });
  const claimedRuleIds = new Set<string>();
  const matches: Array<{ habit: EntityByStore['habits']; rule: EntityByStore['scheduleRules']; settings: LocalRoutineProfile['routines'][number] }> = [];
  const unresolved: string[] = [];

  for (const settings of profile.routines) {
    const found = linkedRoutines.filter(({ habit, rule }) => matchesRoutine(habit, rule, settings.matches)
      && matchesApplicability(rule, settings.weekdays));
    if (found.length !== 1 || claimedRuleIds.has(found[0]?.rule.id ?? '')) {
      unresolved.push(found.length > 1 ? `${settings.name} (ambiguous)` : settings.name);
      continue;
    }
    claimedRuleIds.add(found[0]!.rule.id);
    matches.push({ ...found[0]!, settings });
  }

  const unmatchedExisting = linkedRoutines.filter(({ rule }) => !claimedRuleIds.has(rule.id)).map(({ habit, rule }) => habit.name || rule.name);
  if (unresolved.length > 0 || unmatchedExisting.length > 0) {
    report.unmatchedRoutines = [...new Set([...unresolved, ...unmatchedExisting])];
    report.message = 'The private routine profile did not match every saved routine. No routine data was changed.';
    transaction.abort();
    await transaction.done.catch(() => undefined);
    throw new LocalRoutineProfileError(report.message, report);
  }

  const blockIds = new Map(profile.blocks.map((block) => [block.name, globalThis.crypto.randomUUID()]));
  const blockEntities = profile.blocks.map((block, position) => routineBlockSchema.parse({
    ...makeEntity({ ...block, position, enabled: true }),
    id: blockIds.get(block.name)!,
  }));
  const now = new Date().toISOString();
  const updatedRoutines = matches.map(({ habit, rule, settings }) => {
    const blockId = blockIds.get(settings.block);
    if (!blockId) throw new Error(`Could not find the ${settings.block} routine block.`);
    return {
      habit: habitSchema.parse({ ...habit, name: settings.name, updatedAt: now }),
      rule: scheduleRuleSchema.parse({
      ...rule,
      name: settings.name,
      blockId,
      priority: settings.priority,
      durationMinutes: settings.durationMinutes,
      minimumDurationMinutes: settings.minimumDurationMinutes,
      splittable: settings.splittable,
      updatedAt: now,
      }),
    };
  });

  for (const block of blockEntities) await blocksStore.add(block);
  for (const { habit, rule } of updatedRoutines) {
    await habitsStore.put(habit);
    await rulesStore.put(rule);
  }

  await transaction.done;
  notifyLocalDatabaseChanged();
  report.status = 'applied';
  report.blocksCreated = profile.blocks.length;
  report.routinesUpdated = matches.length;
  return report;
}

export async function applyLocalWorkflowProfileOnce(): Promise<LocalRoutineProfileReport> {
  const raw = await readLocalWorkflowProfile();
  if (!raw) return { profileId: '', status: 'not-configured', blocksCreated: 0, routinesUpdated: 0 };

  let profile: LocalRoutineProfile;
  try {
    profile = localRoutineProfileSchema.parse(JSON.parse(raw));
  } catch (cause) {
    const report: LocalRoutineProfileReport = { profileId: 'unknown', status: 'rejected', blocksCreated: 0, routinesUpdated: 0, message: cause instanceof Error ? cause.message : 'The local routine profile is invalid.' };
    await saveLocalWorkflowProfileReport(JSON.stringify(report, null, 2));
    throw new LocalRoutineProfileError(report.message!, report);
  }

  const markerKey = 'softly-forward-local-workflow-profile-id';
  if (window.localStorage.getItem(markerKey) === profile.id) {
    return { profileId: profile.id, status: 'already-applied', blocksCreated: 0, routinesUpdated: 0 };
  }

  try {
    const report = await applyLocalRoutineProfile(profile);
    window.localStorage.setItem(markerKey, profile.id);
    await saveLocalWorkflowProfileReport(JSON.stringify(report, null, 2)).catch((error) => console.error('Softly Forward could not save the local routine setup report.', error));
    return report;
  } catch (cause) {
    const report = cause instanceof LocalRoutineProfileError
      ? cause.report
      : { profileId: profile.id, status: 'rejected' as const, blocksCreated: 0, routinesUpdated: 0, message: cause instanceof Error ? cause.message : 'The routine profile could not be applied.' };
    await saveLocalWorkflowProfileReport(JSON.stringify(report, null, 2));
    if (cause instanceof LocalRoutineProfileError) throw cause;
    throw new LocalRoutineProfileError(report.message!, report);
  }
}
