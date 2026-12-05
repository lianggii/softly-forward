import { z } from 'zod';
import {
  activeTimerSchema,
  dayReviewSchema,
  calendarEventSchema,
  habitLogSchema,
  habitSchema,
  lifeAreaSchema,
  projectSchema,
  milestoneSchema,
  routineBlockSchema,
  scheduleRuleSchema,
  taskSchema,
  taskRevisionSchema,
  taskOccurrenceSchema,
  timeEntrySchema,
  noteSchema,
  notebookSchema,
} from './domain';
import { DATABASE_VERSION, notifyLocalDatabaseChanged, openDatabase, storeNames } from './database';
import { PersistenceError } from './repositories';

export const BACKUP_FORMAT_VERSION = 1;

const backupSchema = z.object({
  // Continue accepting backups created before the Softly Forward rebrand.
  format: z.union([z.literal('softly-forward-backup'), z.literal('flow-backup')]),
  formatVersion: z.literal(BACKUP_FORMAT_VERSION),
  // Older backups lacked LifeAreas and scheduled-task history; restore those as empty stores.
  databaseVersion: z.union([z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6), z.literal(7), z.literal(8), z.literal(9), z.literal(10), z.literal(11), z.literal(DATABASE_VERSION)]),
  exportedAt: z.string().datetime({ offset: true }),
  entities: z.object({
    lifeAreas: z.array(lifeAreaSchema).default([]),
    scheduleRules: z.array(scheduleRuleSchema),
    routineBlocks: z.array(routineBlockSchema).default([]),
    habits: z.array(habitSchema),
    habitLogs: z.array(habitLogSchema),
    projects: z.array(projectSchema),
    milestones: z.array(milestoneSchema).default([]),
    tasks: z.array(taskSchema),
    taskRevisions: z.array(taskRevisionSchema).default([]),
    taskOccurrences: z.array(taskOccurrenceSchema).default([]),
    timeEntries: z.array(timeEntrySchema),
    activeTimers: z.array(activeTimerSchema).default([]),
    dayReviews: z.array(dayReviewSchema),
    calendarEvents: z.array(calendarEventSchema).default([]),
    notebooks: z.array(notebookSchema).default([]),
    notes: z.array(noteSchema).default([]),
  }).strict(),
}).strict();

export type SoftlyForwardBackup = z.infer<typeof backupSchema>;

export class BackupValidationError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'BackupValidationError';
  }
}

function assertUnique(values: readonly string[], label: string): void {
  if (new Set(values).size !== values.length) {
    throw new BackupValidationError(`Import contains duplicate ${label}.`);
  }
}

export function validateBackup(input: unknown): SoftlyForwardBackup {
  let backup: SoftlyForwardBackup;
  try {
    // v4 called standalone habits "optional". Normalize that label while restoring older backups.
    let normalizedInput: unknown = input;
    if (input && typeof input === 'object' && !Array.isArray(input)) {
      const normalized = { ...input as Record<string, unknown> };
      const entityValue = normalized.entities;
      if (entityValue && typeof entityValue === 'object' && !Array.isArray(entityValue)) {
      const entities = entityValue as Record<string, unknown>;
      if (Array.isArray(entities.habits)) {
        const scheduledIds = new Set(Array.isArray(entities.scheduleRules)
          ? entities.scheduleRules.flatMap((rule) => rule && typeof rule === 'object' && typeof (rule as { habitId?: unknown }).habitId === 'string' ? [(rule as { habitId: string }).habitId] : [])
          : []);
        normalized.entities = {
          ...entities,
          habits: entities.habits.map((habit) => {
            if (!habit || typeof habit !== 'object') return habit;
            const record = { ...habit as Record<string, unknown> };
            if (record.kind === 'optional' || (record.kind !== 'routine' && !scheduledIds.has(String(record.id)))) record.kind = 'habit';
            if (record.kind === 'habit') delete record.lifeAreaId;
            return record;
          }),
        };
      }
      }
      normalizedInput = normalized;
    }
    backup = backupSchema.parse(normalizedInput);
  } catch (cause) {
    throw new BackupValidationError('Import does not match a supported Softly Forward backup.', cause);
  }

  for (const store of storeNames) assertUnique(backup.entities[store].map((item) => item.id), `${store} IDs`);
  assertUnique(backup.entities.habitLogs.map(({ habitId, localDate }) => `${habitId}\u0000${localDate}`), 'habit/date pairs');
  assertUnique(backup.entities.scheduleRules.flatMap(({ habitId }) => habitId ? [habitId] : []), 'schedule rules per habit');
  assertUnique(backup.entities.dayReviews.map(({ localDate }) => localDate), 'DayReview dates');
  for (const review of backup.entities.dayReviews) {
    assertUnique(review.completedHabitIds, `completed routines in ${review.localDate}`);
    assertUnique(review.completedTaskIds, `completed tasks in ${review.localDate}`);
    const missedHabitIds = review.missedActivities.flatMap(({ habitId }) => habitId ? [habitId] : []);
    const missedTaskIds = review.missedActivities.flatMap(({ taskId }) => taskId ? [taskId] : []);
    assertUnique(missedHabitIds, `missed routines in ${review.localDate}`);
    assertUnique(missedTaskIds, `missed tasks in ${review.localDate}`);
    if (missedHabitIds.some((id) => review.completedHabitIds.includes(id))
      || missedTaskIds.some((id) => review.completedTaskIds.includes(id))) {
      throw new BackupValidationError('Import marks an activity as both completed and missed.');
    }
    const lateKeys = review.lateActivities.flatMap(({ habitId, taskId }) => habitId ? [`habit:${habitId}`] : taskId ? [`task:${taskId}`] : []);
    assertUnique(lateKeys, `late activities in ${review.localDate}`);
    if (lateKeys.some((key) => ![...review.completedHabitIds.map((id) => `habit:${id}`), ...review.completedTaskIds.map((id) => `task:${id}`)].includes(key))) {
      throw new BackupValidationError('Import contains an activity marked late without also being completed.');
    }
  }
  assertUnique(backup.entities.calendarEvents.map(({ id }) => id), 'calendar event IDs');
  assertUnique(backup.entities.milestones.map(({ id }) => id), 'milestone IDs');
  assertUnique(backup.entities.taskRevisions.map(({ id }) => id), 'task revision IDs');

  const habitIds = new Set(backup.entities.habits.map(({ id }) => id));
  const projectIds = new Set(backup.entities.projects.map(({ id }) => id));
  const taskIds = new Set(backup.entities.tasks.map(({ id }) => id));
  const areaIds = new Set(backup.entities.lifeAreas.map(({ id }) => id));
  const milestoneIds = new Set(backup.entities.milestones.map(({ id }) => id));
  const blockIds = new Set(backup.entities.routineBlocks.map(({ id }) => id));
  const notebookIds = new Set(backup.entities.notebooks.map(({ id }) => id));

  if (backup.entities.habitLogs.some(({ habitId }) => !habitIds.has(habitId))) {
    throw new BackupValidationError('Import contains a HabitLog whose habit is missing.');
  }
  if (backup.entities.scheduleRules.some(({ habitId }) => habitId !== undefined && !habitIds.has(habitId))) {
    throw new BackupValidationError('Import contains a ScheduleRule whose habit is missing.');
  }
  if (backup.entities.dayReviews.some(({ missedActivities }) => missedActivities.some(({ habitId }) => habitId !== undefined && !habitIds.has(habitId)))) {
    throw new BackupValidationError('Import contains a missed activity whose habit is missing.');
  }
  if (backup.entities.dayReviews.some(({ missedActivities }) => missedActivities.some(({ taskId }) => taskId !== undefined && !taskIds.has(taskId)))) {
    throw new BackupValidationError('Import contains a missed activity whose task is missing.');
  }
  if (backup.entities.dayReviews.some(({ lateActivities }) => lateActivities.some(({ habitId }) => habitId !== undefined && !habitIds.has(habitId)))) {
    throw new BackupValidationError('Import contains a late activity whose routine is missing.');
  }
  if (backup.entities.dayReviews.some(({ lateActivities }) => lateActivities.some(({ taskId }) => taskId !== undefined && !taskIds.has(taskId)))) {
    throw new BackupValidationError('Import contains a late activity whose task is missing.');
  }
  if (backup.entities.dayReviews.some((review) => review.completedHabitIds.some((id) => !habitIds.has(id)))) {
    throw new BackupValidationError('Import contains a completed routine whose record is missing.');
  }
  if (backup.entities.dayReviews.some((review) => review.completedTaskIds.some((id) => !taskIds.has(id)))) {
    throw new BackupValidationError('Import contains a completed task whose record is missing.');
  }
  if (backup.entities.tasks.some(({ projectId }) => projectId !== undefined && !projectIds.has(projectId))) {
    throw new BackupValidationError('Import contains a Task whose project is missing.');
  }
  if (backup.entities.tasks.some(({ lifeAreaId }) => lifeAreaId !== undefined && !areaIds.has(lifeAreaId))) {
    throw new BackupValidationError('Import contains a task whose Life Area is missing.');
  }
  if (backup.entities.tasks.some(({ lifeAreaId, projectId }) => {
    if (!lifeAreaId || !projectId) return false;
    const projectAreaId = backup.entities.projects.find(({ id }) => id === projectId)?.lifeAreaId;
    return projectAreaId !== undefined && projectAreaId !== lifeAreaId;
  })) {
    throw new BackupValidationError('Import contains a task linked to a different Life Area than its goal.');
  }
  if (backup.entities.milestones.some(({ projectId }) => !projectIds.has(projectId))) {
    throw new BackupValidationError('Import contains a milestone whose project is missing.');
  }
  if (backup.entities.tasks.some(({ milestoneId, projectId }) => milestoneId !== undefined
    && (!milestoneIds.has(milestoneId) || backup.entities.milestones.find(({ id }) => id === milestoneId)?.projectId !== projectId))) {
    throw new BackupValidationError('Import contains a task whose milestone is missing or belongs to another project.');
  }
  if (backup.entities.taskRevisions.some(({ taskId, snapshot }) => !taskIds.has(taskId) || snapshot.id !== taskId)) {
    throw new BackupValidationError('Import contains a task revision whose task is missing or inconsistent.');
  }
  if (backup.entities.scheduleRules.some(({ blockId }) => blockId !== undefined && !blockIds.has(blockId))) {
    throw new BackupValidationError('Import contains a routine assigned to a missing block.');
  }
  if (backup.entities.timeEntries.some(({ taskId }) => !taskIds.has(taskId))) {
    throw new BackupValidationError('Import contains a TimeEntry whose task is missing.');
  }
  if (backup.entities.activeTimers.length > 1 || backup.entities.activeTimers.some(({ taskId }) => !taskIds.has(taskId))) {
    throw new BackupValidationError('Import contains an invalid active timer or a timer whose task is missing.');
  }
  if (backup.entities.taskOccurrences.some(({ taskId }) => !taskIds.has(taskId))) {
    throw new BackupValidationError('Import contains a scheduled task history whose task is missing.');
  }
  if (backup.entities.projects.some(({ lifeAreaId }) => lifeAreaId !== undefined && !areaIds.has(lifeAreaId))) {
    throw new BackupValidationError('Import contains a project whose Life Area is missing.');
  }
  if (backup.entities.habits.some(({ lifeAreaId }) => lifeAreaId !== undefined && !areaIds.has(lifeAreaId))) {
    throw new BackupValidationError('Import contains a routine or habit whose Life Area is missing.');
  }
  if (backup.entities.notes.some(({ notebookId }) => !notebookIds.has(notebookId))) {
    throw new BackupValidationError('Import contains a note whose notebook is missing.');
  }
  assertUnique(backup.entities.taskOccurrences.map(({ taskId, localDate }) => `${taskId}\u0000${localDate}`), 'task/date pairs');

  return backup;
}

export async function exportBackupData(): Promise<SoftlyForwardBackup> {
  try {
    const database = await openDatabase();
    const transaction = database.transaction([...storeNames], 'readonly');
    const lifeAreas = transaction.objectStore('lifeAreas').getAll();
    const scheduleRules = transaction.objectStore('scheduleRules').getAll();
    const habits = transaction.objectStore('habits').getAll();
    const habitLogs = transaction.objectStore('habitLogs').getAll();
    const projects = transaction.objectStore('projects').getAll();
    const routineBlocks = transaction.objectStore('routineBlocks').getAll();
    const milestones = transaction.objectStore('milestones').getAll();
    const tasks = transaction.objectStore('tasks').getAll();
    const taskRevisions = transaction.objectStore('taskRevisions').getAll();
    const taskOccurrences = transaction.objectStore('taskOccurrences').getAll();
    const timeEntries = transaction.objectStore('timeEntries').getAll();
    const activeTimers = transaction.objectStore('activeTimers').getAll();
    const dayReviews = transaction.objectStore('dayReviews').getAll();
    const calendarEvents = transaction.objectStore('calendarEvents').getAll();
    const notebooks = transaction.objectStore('notebooks').getAll();
    const notes = transaction.objectStore('notes').getAll();
    const [lifeAreaRecords, scheduleRuleRecords, routineBlockRecords, habitRecords, habitLogRecords, projectRecords, milestoneRecords, taskRecords, taskRevisionRecords, taskOccurrenceRecords, timeEntryRecords, activeTimerRecords, dayReviewRecords, calendarEventRecords, notebookRecords, noteRecords] = await Promise.all([
      lifeAreas,
      scheduleRules,
      routineBlocks,
      habits,
      habitLogs,
      projects,
      milestones,
      tasks,
      taskRevisions,
      taskOccurrences,
      timeEntries,
      activeTimers,
      dayReviews,
      calendarEvents,
      notebooks,
      notes,
    ]);
    await transaction.done;
    return validateBackup({
      format: 'softly-forward-backup',
      formatVersion: BACKUP_FORMAT_VERSION,
      databaseVersion: DATABASE_VERSION,
      exportedAt: new Date().toISOString(),
      entities: {
        lifeAreas: lifeAreaRecords,
        scheduleRules: scheduleRuleRecords,
        routineBlocks: routineBlockRecords,
        habits: habitRecords,
        habitLogs: habitLogRecords,
        projects: projectRecords,
        milestones: milestoneRecords,
        tasks: taskRecords,
        taskRevisions: taskRevisionRecords,
        taskOccurrences: taskOccurrenceRecords,
        timeEntries: timeEntryRecords,
        activeTimers: activeTimerRecords,
        dayReviews: dayReviewRecords,
        calendarEvents: calendarEventRecords,
        notebooks: notebookRecords,
        notes: noteRecords,
      },
    });
  } catch (cause) {
    if (cause instanceof BackupValidationError) throw cause;
    throw new PersistenceError('export data', cause);
  }
}

export async function exportBackup(): Promise<string> {
  return JSON.stringify(await exportBackupData(), null, 2);
}

function parseBackupInput(input: string | unknown): SoftlyForwardBackup {
  if (typeof input !== 'string') return validateBackup(input);
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch (cause) {
    throw new BackupValidationError('Import is not valid JSON.', cause);
  }
  return validateBackup(parsed);
}

export async function restoreBackup(input: string | unknown): Promise<void> {
  const backup = parseBackupInput(input);

  try {
    const database = await openDatabase();
    const transaction = database.transaction([...storeNames], 'readwrite');
    try {
      const requests: Promise<unknown>[] = [];
      for (const store of storeNames) requests.push(transaction.objectStore(store).clear());
      for (const store of storeNames) {
        const objectStore = transaction.objectStore(store);
        for (const entity of backup.entities[store] as Array<{ id: string }>) {
          requests.push(objectStore.put(entity as never));
        }
      }
      await Promise.all(requests);
      await transaction.done;
      notifyLocalDatabaseChanged();
    } catch (cause) {
      transaction.abort();
      await transaction.done.catch(() => undefined);
      throw cause;
    }
  } catch (cause) {
    if (cause instanceof BackupValidationError || cause instanceof PersistenceError) throw cause;
    throw new PersistenceError('restore data', cause);
  }
}
