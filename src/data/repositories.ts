import { z, ZodError, type ZodType } from 'zod';
import type { IDBPTransaction } from 'idb';
import {
  dayReviewSchema,
  calendarEventSchema,
  activeTimerSchema,
  habitLogSchema,
  habitSchema,
  lifeAreaSchema,
  milestoneSchema,
  projectSchema,
  routineBlockSchema,
  scheduleRuleSchema,
  taskSchema,
  taskRevisionSchema,
  taskOccurrenceSchema,
  timeEntrySchema,
  notebookSchema,
  noteSchema,
  type EntityByStore,
  type DayReview,
  type ActiveTimer,
  type Task,
  type HabitLog,
  type HabitLogStatus,
  type ScheduleRule,
  type StoreName,
} from './domain';
import { notifyLocalDatabaseChanged, openDatabase, type SoftlyForwardDatabase, type SoftlyForwardDB } from './database';
import { findCompatibleRoutineBlock } from './schedule';

type Entity = { id: string; createdAt: string; updatedAt: string };
export type NewEntity<T extends Entity> = Omit<T, keyof Entity>;
export type EntityChanges<T extends Entity> = Partial<Omit<T, 'id' | 'createdAt' | 'updatedAt' | 'habitId' | 'projectId' | 'taskId'>>;

export class PersistenceError extends Error {
  constructor(operation: string, cause: unknown) {
    super(`Could not ${operation}. The data was not reported as saved.`, { cause });
    this.name = 'PersistenceError';
  }
}

export class MissingRecordError extends Error {
  constructor(entity: string, id: string) {
    super(`${entity} "${id}" does not exist.`);
    this.name = 'MissingRecordError';
  }
}

export class ReferencedRecordError extends Error {
  constructor(entity: string, id: string, reference: string) {
    super(`Cannot delete ${entity} "${id}" while ${reference} still refers to it.`);
    this.name = 'ReferencedRecordError';
  }
}

export class DuplicateScheduleRuleError extends Error {
  constructor(habitId: string) {
    super(`A schedule rule already exists for habit "${habitId}".`);
    this.name = 'DuplicateScheduleRuleError';
  }
}

export class RoutineBlockOverlapError extends Error {
  constructor(blockName: string) {
    super(`Routine block "${blockName}" overlaps another enabled block on one or more weekdays.`);
    this.name = 'RoutineBlockOverlapError';
  }
}

export class DayReviewConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DayReviewConflictError';
  }
}

export class ActiveTimerAlreadyRunningError extends Error {
  constructor() {
    super('Stop the running task timer before starting another one.');
    this.name = 'ActiveTimerAlreadyRunningError';
  }
}

export class ActiveTimerNotRunningError extends Error {
  constructor() {
    super('There is no running task timer to stop.');
    this.name = 'ActiveTimerNotRunningError';
  }
}

export class InvalidTimerRangeError extends Error {
  constructor() {
    super('The timer end time must be later than its start time. No time was saved.');
    this.name = 'InvalidTimerRangeError';
  }
}

export class TaskLifeAreaMismatchError extends Error {
  constructor() {
    super('A task and its goal must belong to the same Life Area.');
    this.name = 'TaskLifeAreaMismatchError';
  }
}

async function runDatabaseOperation<T>(operation: string, action: (database: SoftlyForwardDatabase) => Promise<T>): Promise<T> {
  try {
    const result = await action(await openDatabase());
    if (!/^(?:read|list)\b/i.test(operation)) notifyLocalDatabaseChanged();
    return result;
  } catch (cause) {
    if (cause instanceof PersistenceError || cause instanceof MissingRecordError || cause instanceof ReferencedRecordError || cause instanceof DuplicateScheduleRuleError || cause instanceof RoutineBlockOverlapError || cause instanceof DayReviewConflictError || cause instanceof ActiveTimerAlreadyRunningError || cause instanceof ActiveTimerNotRunningError || cause instanceof InvalidTimerRangeError || cause instanceof TaskLifeAreaMismatchError || cause instanceof ZodError) {
      throw cause;
    }
    throw new PersistenceError(operation, cause);
  }
}

function makeEntity<T extends Entity>(input: NewEntity<T>): T {
  const now = new Date().toISOString();
  return {
    ...input,
    id: globalThis.crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
  } as T;
}

export interface Repository<T extends Entity> {
  create(input: NewEntity<T>): Promise<T>;
  get(id: string): Promise<T | undefined>;
  list(): Promise<T[]>;
  update(id: string, changes: EntityChanges<T>): Promise<T>;
  delete(id: string): Promise<boolean>;
}

function createRepository<S extends StoreName>(store: S, schema: ZodType<EntityByStore[S]>): Repository<EntityByStore[S]> {
  type T = EntityByStore[S];

  return {
    async create(input) {
      const entity = schema.parse(makeEntity(input as NewEntity<T>));
      return runDatabaseOperation(`create ${store}`, async (database) => {
        await database.add(store, entity as EntityByStore[S]);
        return entity;
      });
    },

    async get(id) {
      return runDatabaseOperation(`read ${store}`, (database) => database.get(store, id) as Promise<T | undefined>);
    },

    async list() {
      return runDatabaseOperation(`list ${store}`, (database) => database.getAll(store) as Promise<T[]>);
    },

    async update(id, changes) {
      return runDatabaseOperation(`update ${store}`, async (database) => {
        const transaction = database.transaction(store, 'readwrite');
        const current = await transaction.store.get(id) as T | undefined;
        if (!current) {
          transaction.abort();
          await transaction.done.catch(() => undefined);
          throw new MissingRecordError(store, id);
        }

        const updated = schema.parse({
          ...current,
          ...changes,
          id: current.id,
          createdAt: current.createdAt,
          updatedAt: new Date().toISOString(),
        });
        await transaction.store.put(updated as EntityByStore[S]);
        await transaction.done;
        return updated;
      });
    },

    async delete(id) {
      return runDatabaseOperation(`delete ${store}`, async (database) => {
        const transaction = database.transaction(store, 'readwrite');
        const current = await transaction.store.get(id);
        if (!current) {
          await transaction.done;
          return false;
        }
        await transaction.store.delete(id);
        await transaction.done;
        return true;
      });
    },
  };
}

const rawScheduleRulesRepository = createRepository('scheduleRules', scheduleRuleSchema);
const rawHabitsRepository = createRepository('habits', habitSchema);
const rawHabitLogsRepository = createRepository('habitLogs', habitLogSchema);
const rawLifeAreasRepository = createRepository('lifeAreas', lifeAreaSchema);
const rawRoutineBlocksRepository = createRepository('routineBlocks', routineBlockSchema);
const rawProjectsRepository = createRepository('projects', projectSchema);
const rawMilestonesRepository = createRepository('milestones', milestoneSchema);
const rawTasksRepository = createRepository('tasks', taskSchema);
const rawTaskOccurrencesRepository = createRepository('taskOccurrences', taskOccurrenceSchema);
const rawTimeEntriesRepository = createRepository('timeEntries', timeEntrySchema);
const rawDayReviewsRepository = createRepository('dayReviews', dayReviewSchema);
const rawCalendarEventsRepository = createRepository('calendarEvents', calendarEventSchema);
const rawNotebooksRepository = createRepository('notebooks', notebookSchema);
const rawNotesRepository = createRepository('notes', noteSchema);

type NewScheduleRule = Omit<NewEntity<ScheduleRule>, 'habitId'> & { habitId: string };
type ScheduleRuleChanges = Partial<Omit<ScheduleRule, 'id' | 'createdAt' | 'updatedAt'>>;

export const scheduleRulesRepository: Omit<Repository<ScheduleRule>, 'create' | 'update'> & {
  create(input: NewScheduleRule): Promise<ScheduleRule>;
  update(id: string, changes: ScheduleRuleChanges): Promise<ScheduleRule>;
} = {
  ...rawScheduleRulesRepository,
  async create(input) {
    const entity = scheduleRuleSchema.parse(makeEntity(input));
    if (!entity.habitId) throw new Error('A new schedule rule must be linked to a habit.');
    return runDatabaseOperation('create schedule rule', async (database) => {
      const transaction = database.transaction(['habits', 'scheduleRules', 'routineBlocks'], 'readwrite');
      const habit = await transaction.objectStore('habits').get(entity.habitId!);
      if (!habit) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Habit', entity.habitId!);
      }
      if (entity.blockId && !await transaction.objectStore('routineBlocks').get(entity.blockId)) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Routine block', entity.blockId);
      }
      const existing = await transaction.objectStore('scheduleRules').index('by-habitId').get(entity.habitId!);
      if (existing) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new DuplicateScheduleRuleError(entity.habitId!);
      }
      await transaction.objectStore('scheduleRules').add(entity);
      await transaction.done;
      return entity;
    });
  },
  async update(id, changes) {
    return runDatabaseOperation('update schedule rule', async (database) => {
      const transaction = database.transaction(['habits', 'scheduleRules', 'routineBlocks'], 'readwrite');
      const rules = transaction.objectStore('scheduleRules');
      const current = await rules.get(id);
      if (!current) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('scheduleRules', id);
      }
      const updated = scheduleRuleSchema.parse({
        ...current,
        ...changes,
        id: current.id,
        createdAt: current.createdAt,
        updatedAt: new Date().toISOString(),
      });
      if (updated.habitId) {
        const habit = await transaction.objectStore('habits').get(updated.habitId);
        if (!habit) {
          transaction.abort();
          await transaction.done.catch(() => undefined);
          throw new MissingRecordError('Habit', updated.habitId);
        }
        const otherRule = await rules.index('by-habitId').get(updated.habitId);
        if (otherRule && otherRule.id !== id) {
          transaction.abort();
          await transaction.done.catch(() => undefined);
          throw new DuplicateScheduleRuleError(updated.habitId);
        }
      }
      if (updated.blockId && !await transaction.objectStore('routineBlocks').get(updated.blockId)) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Routine block', updated.blockId);
      }
      await rules.put(updated);
      await transaction.done;
      return updated;
    });
  },
};

function timeAsMinutes(value: string): number {
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
}

function blocksOverlap(left: EntityByStore['routineBlocks'], right: EntityByStore['routineBlocks']): boolean {
  return left.enabled && right.enabled && left.weekdays.some((day) => right.weekdays.includes(day))
    && timeAsMinutes(left.startTime) < timeAsMinutes(right.endTime)
    && timeAsMinutes(right.startTime) < timeAsMinutes(left.endTime);
}

export const routineBlocksRepository: Repository<EntityByStore['routineBlocks']> = {
  ...rawRoutineBlocksRepository,
  async create(input) {
    const entity = routineBlockSchema.parse(makeEntity(input));
    return runDatabaseOperation('create routine block', async (database) => {
      const transaction = database.transaction(['routineBlocks'], 'readwrite');
      const existing = await transaction.objectStore('routineBlocks').getAll();
      if (existing.some((block) => blocksOverlap(entity, block) && Boolean(entity.override) === Boolean(block.override))) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new RoutineBlockOverlapError(entity.name);
      }
      await transaction.objectStore('routineBlocks').add(entity);
      await transaction.done;
      return entity;
    });
  },
  async update(id, changes) {
    return runDatabaseOperation('update routine block', async (database) => {
      const transaction = database.transaction(['routineBlocks', 'scheduleRules'], 'readwrite');
      const store = transaction.objectStore('routineBlocks');
      const current = await store.get(id);
      if (!current) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('routineBlocks', id);
      }
      const updated = routineBlockSchema.parse({ ...current, ...changes, id, createdAt: current.createdAt, updatedAt: new Date().toISOString() });
      const existing = await store.getAll();
      if (existing.some((block) => block.id !== id && blocksOverlap(updated, block) && Boolean(updated.override) === Boolean(block.override))) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new RoutineBlockOverlapError(updated.name);
      }
      await store.put(updated);
      await transaction.done;
      return updated;
    });
  },
  async delete(id) {
    return runDatabaseOperation('delete routine block', async (database) => {
      const transaction = database.transaction(['routineBlocks', 'scheduleRules'], 'readwrite');
      const block = await transaction.objectStore('routineBlocks').get(id);
      if (!block) { await transaction.done; return false; }
      const rules = await transaction.objectStore('scheduleRules').getAll();
      if (rules.some((rule) => rule.blockId === id)) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new ReferencedRecordError('routine block', id, 'schedule rules');
      }
      await transaction.objectStore('routineBlocks').delete(id);
      await transaction.done;
      return true;
    });
  },
};

/** Assigns eligible fixed-time routines to matching blocks atomically. Existing logs and completed history are untouched. */
export async function assignCompatibleRoutineRulesToBlocks(): Promise<number> {
  return runDatabaseOperation('assign routines to time blocks', async (database) => {
    const transaction = database.transaction(['scheduleRules', 'routineBlocks'], 'readwrite');
    const rulesStore = transaction.objectStore('scheduleRules');
    const [rules, blocks] = await Promise.all([
      rulesStore.getAll(),
      transaction.objectStore('routineBlocks').getAll(),
    ]);
    let assigned = 0;
    for (const rule of rules) {
      if (rule.blockId) continue;
      const block = findCompatibleRoutineBlock(rule, blocks);
      if (!block) continue;
      const updated = scheduleRuleSchema.parse({ ...rule, blockId: block.id, updatedAt: new Date().toISOString() });
      await rulesStore.put(updated);
      assigned += 1;
    }
    await transaction.done;
    return assigned;
  });
}

export type FreshWorkspaceSetup = {
  lifeAreas: string[];
  todayTask?: { title: string; localDate: string };
  independentHabits: string[];
  routineBlocks: Array<Pick<NewEntity<EntityByStore['routineBlocks']>, 'name' | 'startTime' | 'endTime'>>;
};

/** Creates first-run setup data as one transaction; existing workspaces are never overwritten. */
export async function initializeFreshWorkspace(input: FreshWorkspaceSetup): Promise<void> {
  const areas = input.lifeAreas.map((name) => lifeAreaSchema.parse(makeEntity({ name })));
  const habits = input.independentHabits.map((name) => habitSchema.parse(makeEntity({ name, kind: 'habit', trackingMode: 'both' })));
  const task = input.todayTask?.title.trim()
    ? taskSchema.parse(makeEntity({
      title: input.todayTask.title,
      status: 'todo',
      schedule: { kind: 'once', date: input.todayTask.localDate },
    }))
    : undefined;
  const blocks = input.routineBlocks.map((block, position) => routineBlockSchema.parse(makeEntity({
    ...block,
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    position,
    enabled: true,
  })));

  for (let left = 0; left < blocks.length; left += 1) {
    for (let right = left + 1; right < blocks.length; right += 1) {
      if (blocksOverlap(blocks[left]!, blocks[right]!)) {
        throw new Error(`The ${blocks[left]!.name} and ${blocks[right]!.name} blocks overlap. Adjust their times before saving.`);
      }
    }
  }

  await runDatabaseOperation('set up Softly Forward', async (database) => {
    const stores = ['lifeAreas', 'habits', 'tasks', 'routineBlocks'] as const;
    const transaction = database.transaction(stores, 'readwrite');
    const existingCounts = await Promise.all(stores.map((store) => transaction.objectStore(store).count()));
    if (existingCounts.some((count) => count > 0)) {
      transaction.abort();
      await transaction.done.catch(() => undefined);
      throw new Error('This workspace already has data. First-run setup was not written.');
    }

    for (const area of areas) await transaction.objectStore('lifeAreas').add(area);
    for (const habit of habits) await transaction.objectStore('habits').add(habit);
    for (const block of blocks) await transaction.objectStore('routineBlocks').add(block);
    if (task) await transaction.objectStore('tasks').add(task);
    await transaction.done;
  });
}

async function deleteHabitWhenUnreferenced(id: string): Promise<boolean> {
  return runDatabaseOperation('delete habit', async (database) => {
    const transaction = database.transaction(['habits', 'habitLogs', 'scheduleRules', 'dayReviews'], 'readwrite');
    const habit = await transaction.objectStore('habits').get(id);
    if (!habit) {
      await transaction.done;
      return false;
    }

    const logs = await transaction.objectStore('habitLogs').index('by-habitId').count(id);
    const rules = await transaction.objectStore('scheduleRules').index('by-habitId').count(id);
    const reviews = await transaction.objectStore('dayReviews').getAll();
    const reviewReference = reviews.some((review) => review.missedActivities.some((activity) => activity.habitId === id));
    const reference = logs > 0 ? 'habit logs' : rules > 0 ? 'schedule rules' : reviewReference ? 'day reviews' : undefined;
    if (reference) {
      transaction.abort();
      await transaction.done.catch(() => undefined);
      throw new ReferencedRecordError('habit', id, reference);
    }

    await transaction.objectStore('habits').delete(id);
    await transaction.done;
    return true;
  });
}

export const habitsRepository: Repository<EntityByStore['habits']> = {
  ...rawHabitsRepository,
  delete: deleteHabitWhenUnreferenced,
};

export const lifeAreasRepository: Repository<EntityByStore['lifeAreas']> = {
  ...rawLifeAreasRepository,
  async delete(id) {
    return runDatabaseOperation('delete life area', async (database) => {
      const transaction = database.transaction(['lifeAreas', 'habits', 'projects', 'tasks'], 'readwrite');
      const area = await transaction.objectStore('lifeAreas').get(id);
      if (!area) {
        await transaction.done;
        return false;
      }
      const [habits, projects, tasks] = await Promise.all([
        transaction.objectStore('habits').getAll(),
        transaction.objectStore('projects').getAll(),
        transaction.objectStore('tasks').index('by-lifeAreaId').getAll(id),
      ]);
      if (habits.some((habit) => habit.kind === 'routine' && habit.lifeAreaId === id) || projects.some((project) => project.lifeAreaId === id) || tasks.length > 0) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new ReferencedRecordError('life area', id, 'routines, goals, or tasks');
      }
      await transaction.objectStore('lifeAreas').delete(id);
      await transaction.done;
      return true;
    });
  },
};

export const projectsRepository: Repository<EntityByStore['projects']> = {
  ...rawProjectsRepository,
  async delete(id) {
    return runDatabaseOperation('delete project', async (database) => {
      const transaction = database.transaction(['projects', 'tasks', 'milestones'], 'readwrite');
      const project = await transaction.objectStore('projects').get(id);
      if (!project) { await transaction.done; return false; }
      const [taskCount, milestoneCount] = await Promise.all([
        transaction.objectStore('tasks').index('by-projectId').count(id),
        transaction.objectStore('milestones').index('by-projectId').count(id),
      ]);
      if (taskCount || milestoneCount) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new ReferencedRecordError('project', id, taskCount ? 'tasks' : 'milestones');
      }
      await transaction.objectStore('projects').delete(id);
      await transaction.done;
      return true;
    });
  },
};

export const milestonesRepository: Repository<EntityByStore['milestones']> = {
  ...rawMilestonesRepository,
  async create(input) {
    const entity = milestoneSchema.parse(makeEntity(input));
    return runDatabaseOperation('create milestone', async (database) => {
      const transaction = database.transaction(['projects', 'milestones'], 'readwrite');
      if (!await transaction.objectStore('projects').get(entity.projectId)) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Project', entity.projectId);
      }
      await transaction.objectStore('milestones').add(entity);
      await transaction.done;
      return entity;
    });
  },
  async update(id, changes) {
    return runDatabaseOperation('update milestone', async (database) => {
      const transaction = database.transaction(['milestones', 'tasks'], 'readwrite');
      const store = transaction.objectStore('milestones');
      const current = await store.get(id);
      if (!current) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('milestones', id);
      }
      const updated = milestoneSchema.parse({ ...current, ...changes, id, projectId: current.projectId, createdAt: current.createdAt, updatedAt: new Date().toISOString() });
      await store.put(updated);
      await transaction.done;
      return updated;
    });
  },
  async delete(id) {
    return runDatabaseOperation('delete milestone', async (database) => {
      const transaction = database.transaction(['milestones', 'tasks'], 'readwrite');
      const milestone = await transaction.objectStore('milestones').get(id);
      if (!milestone) { await transaction.done; return false; }
      const taskCount = await transaction.objectStore('tasks').index('by-milestoneId').count(id);
      if (taskCount) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new ReferencedRecordError('milestone', id, 'tasks');
      }
      await transaction.objectStore('milestones').delete(id);
      await transaction.done;
      return true;
    });
  },
};

type TaskChanges = Partial<Omit<Task, 'id' | 'createdAt' | 'updatedAt'>>;
type TaskRepository = Omit<Repository<Task>, 'update' | 'delete'> & {
  update(id: string, changes: TaskChanges): Promise<Task>;
  delete(id: string): Promise<boolean>;
  archive(id: string): Promise<Task>;
  restore(id: string): Promise<Task>;
  restoreRevision(taskId: string, revisionId: string): Promise<Task>;
};

async function appendTaskRevision(
  transaction: IDBPTransaction<SoftlyForwardDB, StoreName[], 'readwrite'>,
  task: Task,
  operation: EntityByStore['taskRevisions']['operation'],
): Promise<void> {
  const revision = taskRevisionSchema.parse(makeEntity({ taskId: task.id, operation, snapshot: task }));
  const revisions = transaction.objectStore('taskRevisions');
  await revisions.add(revision);
  const existing = await revisions.index('by-taskId').getAll(task.id);
  existing.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  for (const old of existing.slice(0, Math.max(0, existing.length - 30))) await revisions.delete(old.id);
}

export const tasksRepository: TaskRepository = {
  ...rawTasksRepository,
  async create(input) {
    const entity = taskSchema.parse(makeEntity(input));
    return runDatabaseOperation('create task', async (database) => {
      const transaction = database.transaction(['projects', 'lifeAreas', 'milestones', 'tasks'], 'readwrite');
      const [project, area] = await Promise.all([
        entity.projectId ? transaction.objectStore('projects').get(entity.projectId) : undefined,
        entity.lifeAreaId ? transaction.objectStore('lifeAreas').get(entity.lifeAreaId) : undefined,
      ]);
      if (entity.projectId && !project) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Project', entity.projectId);
      }
      if (entity.lifeAreaId && !area) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Life Area', entity.lifeAreaId);
      }
      if (project?.lifeAreaId && entity.lifeAreaId && project.lifeAreaId !== entity.lifeAreaId) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new TaskLifeAreaMismatchError();
      }
      const linkedEntity = project?.lifeAreaId && !entity.lifeAreaId
        ? taskSchema.parse({ ...entity, lifeAreaId: project.lifeAreaId })
        : entity;
      if (entity.milestoneId) {
        const milestone = await transaction.objectStore('milestones').get(entity.milestoneId);
        if (!milestone || milestone.projectId !== entity.projectId) {
          transaction.abort();
          await transaction.done.catch(() => undefined);
          throw new MissingRecordError('Milestone', entity.milestoneId);
        }
      }
      await transaction.objectStore('tasks').add(linkedEntity);
      await transaction.done;
      return linkedEntity;
    });
  },
  async update(id, changes) {
    return runDatabaseOperation('update task', async (database) => {
      const transaction = database.transaction(['tasks', 'taskOccurrences', 'taskRevisions', 'projects', 'lifeAreas', 'milestones', 'activeTimers'], 'readwrite');
      const tasks = transaction.objectStore('tasks');
      const current = await tasks.get(id);
      if (!current) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('tasks', id);
      }
      if (current.deletedAt && !Object.hasOwn(changes, 'deletedAt')) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new Error('Restore this task before editing it.');
      }
      if (changes.archivedAt && (await transaction.objectStore('activeTimers').get('active'))?.taskId === id) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new ReferencedRecordError('task', id, 'an active timer');
      }
      const updated = taskSchema.parse({
        ...current,
        ...changes,
        id: current.id,
        createdAt: current.createdAt,
        updatedAt: new Date().toISOString(),
      });
      if (updated.projectId && !await transaction.objectStore('projects').get(updated.projectId)) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Project', updated.projectId);
      }
      if (updated.lifeAreaId && !await transaction.objectStore('lifeAreas').get(updated.lifeAreaId)) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Life Area', updated.lifeAreaId);
      }
      const updatedProject = updated.projectId ? await transaction.objectStore('projects').get(updated.projectId) : undefined;
      if (updatedProject?.lifeAreaId && updated.lifeAreaId && updatedProject.lifeAreaId !== updated.lifeAreaId) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new TaskLifeAreaMismatchError();
      }
      if (updatedProject?.lifeAreaId && !updated.lifeAreaId) {
        updated.lifeAreaId = updatedProject.lifeAreaId;
      }
      if (updated.milestoneId) {
        const milestone = await transaction.objectStore('milestones').get(updated.milestoneId);
        if (!milestone || milestone.projectId !== updated.projectId) {
          transaction.abort();
          await transaction.done.catch(() => undefined);
          throw new MissingRecordError('Milestone', updated.milestoneId);
        }
      }
      const originalContent = { ...current, updatedAt: '' };
      const updatedContent = { ...updated, updatedAt: '' };
      if (JSON.stringify(originalContent) !== JSON.stringify(updatedContent)) {
        const operation = changes.deletedAt ? 'delete'
          : changes.archivedAt ? 'archive'
            : current.deletedAt && !updated.deletedAt || current.archivedAt && !updated.archivedAt ? 'restore' : 'edit';
        await appendTaskRevision(transaction, current, operation);
      }
      await tasks.put(updated);
      // Completing a task creates a dated occurrence; metadata-only edits to an
      // already-completed task must not manufacture a new completion for today.
      if (updated.status === 'done' && current.status !== 'done') {
        const now = new Date().toISOString();
        const localDate = localDateNow();
        const occurrenceStore = transaction.objectStore('taskOccurrences');
        const existing = await occurrenceStore.index('by-task-date').get([id, localDate]);
        await occurrenceStore.put(taskOccurrenceSchema.parse({
          ...existing,
          taskId: id,
          localDate,
          status: 'completed',
          id: existing?.id ?? globalThis.crypto.randomUUID(),
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        }));
      }
      await transaction.done;
      return updated;
    });
  },
  async archive(id) { return tasksRepository.update(id, { archivedAt: new Date().toISOString() }); },
  async restore(id) { return tasksRepository.update(id, { archivedAt: undefined, deletedAt: undefined }); },
  async restoreRevision(taskId, revisionId) {
    return runDatabaseOperation('restore task version', async (database) => {
      const transaction = database.transaction(['tasks', 'taskRevisions', 'projects', 'lifeAreas', 'milestones'], 'readwrite');
      const tasks = transaction.objectStore('tasks');
      const current = await tasks.get(taskId);
      const revision = await transaction.objectStore('taskRevisions').get(revisionId);
      if (!current || !revision || revision.taskId !== taskId) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Task version', revisionId);
      }
      const snapshot = taskSchema.parse(revision.snapshot);
      if (snapshot.projectId && !await transaction.objectStore('projects').get(snapshot.projectId)) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Project', snapshot.projectId);
      }
      if (snapshot.lifeAreaId && !await transaction.objectStore('lifeAreas').get(snapshot.lifeAreaId)) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Life Area', snapshot.lifeAreaId);
      }
      if (snapshot.milestoneId) {
        const milestone = await transaction.objectStore('milestones').get(snapshot.milestoneId);
        if (!milestone || milestone.projectId !== snapshot.projectId) {
          transaction.abort();
          await transaction.done.catch(() => undefined);
          throw new MissingRecordError('Milestone', snapshot.milestoneId);
        }
      }
      await appendTaskRevision(transaction, current, 'restore');
      const restored = taskSchema.parse({ ...snapshot, id: taskId, createdAt: current.createdAt, updatedAt: new Date().toISOString() });
      await tasks.put(restored);
      await transaction.done;
      return restored;
    });
  },
  async delete(id) {
    return runDatabaseOperation('move task to trash', async (database) => {
      const transaction = database.transaction(['tasks', 'activeTimers', 'taskRevisions'], 'readwrite');
      const tasks = transaction.objectStore('tasks');
      const task = await tasks.get(id);
      if (!task) { await transaction.done; return false; }
      if ((await transaction.objectStore('activeTimers').get('active'))?.taskId === id) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new ReferencedRecordError('task', id, 'an active timer');
      }
      if (task.deletedAt) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        return false;
      }
      await appendTaskRevision(transaction, task, 'delete');
      await tasks.put({ ...task, deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      await transaction.done;
      return true;
    });
  },
};

export const taskRevisionsRepository = {
  async listForTask(taskId: string) {
    return runDatabaseOperation('list task versions', async (database) => {
      const transaction = database.transaction('taskRevisions', 'readonly');
      const revisions = await transaction.store.index('by-taskId').getAll(taskId);
      await transaction.done;
      return revisions.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    });
  },
};

function localDateNow(value = new Date()): string {
  const now = value;
  return `${String(now.getFullYear()).padStart(4, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export const taskOccurrencesRepository: Repository<EntityByStore['taskOccurrences']> & {
  upsert(input: { taskId: string; localDate: string; status: 'completed' | 'skipped'; reason?: string }): Promise<EntityByStore['taskOccurrences']>;
} = {
  ...rawTaskOccurrencesRepository,
  async create(input) {
    const entity = taskOccurrenceSchema.parse(makeEntity(input));
    return runDatabaseOperation('create task occurrence', async (database) => {
      const transaction = database.transaction(['tasks', 'taskOccurrences'], 'readwrite');
      if (!await transaction.objectStore('tasks').get(entity.taskId)) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Task', entity.taskId);
      }
      await transaction.objectStore('taskOccurrences').add(entity);
      await transaction.done;
      return entity;
    });
  },
  async upsert(input) {
    const valid = taskOccurrenceSchema.pick({ taskId: true, localDate: true, status: true, reason: true }).parse(input);
    return runDatabaseOperation('save task occurrence', async (database) => {
      const transaction = database.transaction(['tasks', 'taskOccurrences'], 'readwrite');
      const task = await transaction.objectStore('tasks').get(valid.taskId);
      if (!task) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Task', valid.taskId);
      }
      const store = transaction.objectStore('taskOccurrences');
      const existing = await store.index('by-task-date').get([valid.taskId, valid.localDate]);
      const now = new Date().toISOString();
      const nextRecord = {
        ...existing,
        ...valid,
        id: existing?.id ?? globalThis.crypto.randomUUID(),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        ...(valid.status === 'completed' ? { completedAt: existing?.status === 'completed' ? existing.completedAt ?? now : now } : { completedAt: undefined }),
        reason: valid.status === 'skipped' ? valid.reason : undefined,
      };
      const occurrence = taskOccurrenceSchema.parse(nextRecord);
      await store.put(occurrence);
      if (valid.status === 'completed' && task.schedule?.kind === 'once' && task.status !== 'done') {
        await transaction.objectStore('tasks').put({ ...task, status: 'done', updatedAt: now });
      }
      await transaction.done;
      return occurrence;
    });
  },
};

export const timeEntriesRepository: Repository<EntityByStore['timeEntries']> = {
  ...rawTimeEntriesRepository,
  async create(input) {
    const entity = timeEntrySchema.parse(makeEntity(input));
    return runDatabaseOperation('create time entry', async (database) => {
      const transaction = database.transaction(['tasks', 'timeEntries'], 'readwrite');
      const task = await transaction.objectStore('tasks').get(entity.taskId);
      if (!task) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Task', entity.taskId);
      }
      await transaction.objectStore('timeEntries').add(entity);
      await transaction.done;
      return entity;
    });
  },
};

type TimerSegment = { localDate: string; startedAt: string; endedAt: string; milliseconds: number; durationMinutes: number };

function splitTimerDuration(startedAt: string, endedAt: string): TimerSegment[] {
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new InvalidTimerRangeError();

  const rawSegments: Array<Omit<TimerSegment, 'durationMinutes'>> = [];
  let cursor = start;
  while (cursor < end) {
    const cursorDate = new Date(cursor);
    const localMidnight = new Date(cursorDate);
    localMidnight.setHours(24, 0, 0, 0);
    const segmentEnd = Math.min(end, localMidnight.getTime());
    rawSegments.push({
      localDate: localDateNow(cursorDate),
      startedAt: cursorDate.toISOString(),
      endedAt: new Date(segmentEnd).toISOString(),
      milliseconds: segmentEnd - cursor,
    });
    cursor = segmentEnd;
  }

  const totalMinutes = Math.max(1, Math.round((end - start) / 60_000));
  const wholeMinutes = rawSegments.map(({ milliseconds }) => Math.floor(milliseconds / 60_000));
  let remaining = totalMinutes - wholeMinutes.reduce((total, minutes) => total + minutes, 0);
  const allocationOrder = rawSegments
    .map((segment, index) => ({ index, remainder: segment.milliseconds % 60_000 }))
    .sort((left, right) => right.remainder - left.remainder);
  for (const { index } of allocationOrder) {
    if (remaining <= 0) break;
    wholeMinutes[index] = (wholeMinutes[index] ?? 0) + 1;
    remaining -= 1;
  }
  return rawSegments.flatMap((segment, index) => {
    const durationMinutes = wholeMinutes[index] ?? 0;
    return durationMinutes > 0 ? [{ ...segment, durationMinutes }] : [];
  });
}

export const activeTimersRepository = {
  async get(): Promise<ActiveTimer | undefined> {
    return runDatabaseOperation('read the active timer', async (database) => database.get('activeTimers', 'active'));
  },

  async start(taskId: string, startedAtDate = new Date()): Promise<ActiveTimer> {
    return runDatabaseOperation('start the task timer', async (database) => {
      const transaction = database.transaction(['tasks', 'activeTimers'], 'readwrite');
      if (!await transaction.objectStore('tasks').get(taskId)) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Task', taskId);
      }
      if (await transaction.objectStore('activeTimers').get('active')) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new ActiveTimerAlreadyRunningError();
      }
      const startedAt = startedAtDate.toISOString();
      const timer = activeTimerSchema.parse({ id: 'active', taskId, startedAt, heartbeatAt: startedAt, createdAt: startedAt, updatedAt: startedAt });
      await transaction.objectStore('activeTimers').add(timer);
      await transaction.done;
      return timer;
    });
  },

  async heartbeat(heartbeatAtDate = new Date()): Promise<ActiveTimer | undefined> {
    return runDatabaseOperation('save the active timer state', async (database) => {
      const transaction = database.transaction('activeTimers', 'readwrite');
      const store = transaction.objectStore('activeTimers');
      const timer = await store.get('active');
      if (!timer) {
        await transaction.done;
        return undefined;
      }
      const heartbeatAt = heartbeatAtDate.toISOString();
      const updated = activeTimerSchema.parse({ ...timer, heartbeatAt, updatedAt: heartbeatAt });
      await store.put(updated);
      await transaction.done;
      return updated;
    });
  },

  async stop(endedAtDate = new Date()): Promise<EntityByStore['timeEntries'][]> {
    return runDatabaseOperation('stop the task timer', async (database) => {
      const transaction = database.transaction(['tasks', 'activeTimers', 'timeEntries'], 'readwrite');
      const timers = transaction.objectStore('activeTimers');
      const timer = await timers.get('active');
      if (!timer) {
        await transaction.done;
        throw new ActiveTimerNotRunningError();
      }
      if (!await transaction.objectStore('tasks').get(timer.taskId)) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Task', timer.taskId);
      }

      const endedAt = endedAtDate.toISOString();
      const segments = splitTimerDuration(timer.startedAt, endedAt);
      const records = segments.map((segment) => timeEntrySchema.parse(makeEntity({
        taskId: timer.taskId,
        localDate: segment.localDate,
        durationMinutes: segment.durationMinutes,
        startedAt: segment.startedAt,
        endedAt: segment.endedAt,
      })));
      const entries = transaction.objectStore('timeEntries');
      for (const record of records) await entries.add(record);
      await timers.delete('active');
      await transaction.done;
      return records;
    });
  },
};

export const dayReviewsRepository: Omit<Repository<DayReview>, 'create'> & {
  create(input: Omit<NewEntity<DayReview>, 'lateActivities' | 'completedHabitIds' | 'completedTaskIds'> & Partial<Pick<DayReview, 'lateActivities' | 'completedHabitIds' | 'completedTaskIds'>>): Promise<DayReview>;
  saveReflection(input: { localDate: DayReview['localDate']; reflection: DayReview['reflection']; mood?: DayReview['mood'] | null; energy?: DayReview['energy'] | null; stress?: DayReview['stress'] | null; happyMemory?: DayReview['happyMemory']; finishReason?: DayReview['finishReason'] }): Promise<DayReview>;
  finishDay(input: Pick<DayReview, 'localDate' | 'reflection' | 'missedActivities'> & Partial<Pick<DayReview, 'lateActivities' | 'completedHabitIds' | 'completedTaskIds' | 'mood' | 'energy' | 'stress' | 'happyMemory' | 'finishReason'>>): Promise<DayReview>;
} = {
  ...rawDayReviewsRepository,
  async create(input) {
    const entity = dayReviewSchema.parse(makeEntity(input as NewEntity<DayReview>));
    return runDatabaseOperation('create day review', async (database) => {
      await database.add('dayReviews', entity);
      return entity;
    });
  },
  async saveReflection(input) {
    const validInput = z.object({
      localDate: dayReviewSchema.shape.localDate,
      reflection: dayReviewSchema.shape.reflection,
      mood: dayReviewSchema.shape.mood.nullable().optional(),
      energy: dayReviewSchema.shape.energy.nullable().optional(),
      stress: dayReviewSchema.shape.stress.nullable().optional(),
      happyMemory: dayReviewSchema.shape.happyMemory,
      finishReason: dayReviewSchema.shape.finishReason,
    }).parse(input);
    return runDatabaseOperation('save day reflection', async (database) => {
      const transaction = database.transaction('dayReviews', 'readwrite');
      const reviews = transaction.objectStore('dayReviews');
      const existing = await reviews.index('by-localDate').get(validInput.localDate);
      const now = new Date().toISOString();
      const nextRecord: Record<string, unknown> = {
        ...existing,
        localDate: validInput.localDate,
        reflection: validInput.reflection,
        ...(validInput.mood === null ? {} : validInput.mood ? { mood: validInput.mood } : existing?.mood ? { mood: existing.mood } : {}),
        ...(validInput.energy === null ? {} : validInput.energy !== undefined ? { energy: validInput.energy } : existing?.energy !== undefined ? { energy: existing.energy } : {}),
        ...(validInput.stress === null ? {} : validInput.stress !== undefined ? { stress: validInput.stress } : existing?.stress !== undefined ? { stress: existing.stress } : {}),
        ...(validInput.happyMemory !== undefined ? { happyMemory: validInput.happyMemory } : existing?.happyMemory !== undefined ? { happyMemory: existing.happyMemory } : {}),
        ...(validInput.finishReason ? { finishReason: validInput.finishReason } : existing?.finishReason ? { finishReason: existing.finishReason } : {}),
        missedActivities: existing?.missedActivities ?? [],
        lateActivities: existing?.lateActivities ?? [],
        completedHabitIds: existing?.completedHabitIds ?? [],
        completedTaskIds: existing?.completedTaskIds ?? [],
        id: existing?.id ?? globalThis.crypto.randomUUID(),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      if (validInput.mood === null) delete nextRecord.mood;
      if (validInput.energy === null) delete nextRecord.energy;
      if (validInput.stress === null) delete nextRecord.stress;
      const next = dayReviewSchema.parse(nextRecord);
      await reviews.put(next);
      await transaction.done;
      return next;
    });
  },
  async finishDay(input) {
    const validReview = dayReviewSchema.pick({
      localDate: true,
      reflection: true,
      missedActivities: true,
      lateActivities: true,
      completedHabitIds: true,
      completedTaskIds: true,
      mood: true,
      energy: true,
      stress: true,
      happyMemory: true,
      finishReason: true,
    }).parse(input);
    const linkedHabitIds = validReview.missedActivities.flatMap(({ habitId }) => habitId ? [habitId] : []);
    const linkedTaskIds = validReview.missedActivities.flatMap(({ taskId }) => taskId ? [taskId] : []);
    if (new Set(linkedHabitIds).size !== linkedHabitIds.length) {
      throw new DayReviewConflictError('A routine can only be marked missed once per day.');
    }
    if (new Set(linkedTaskIds).size !== linkedTaskIds.length) throw new DayReviewConflictError('A task can only be marked missed once per day.');
    if (new Set(validReview.completedHabitIds).size !== validReview.completedHabitIds.length
      || new Set(validReview.completedTaskIds).size !== validReview.completedTaskIds.length) {
      throw new DayReviewConflictError('An activity can only be marked complete once per day.');
    }
    if (linkedHabitIds.some((id) => validReview.completedHabitIds.includes(id))
      || linkedTaskIds.some((id) => validReview.completedTaskIds.includes(id))) {
      throw new DayReviewConflictError('An activity cannot be marked both complete and missed.');
    }
    const completedActivityIds = new Set([
      ...validReview.completedHabitIds.map((id) => `habit:${id}`),
      ...validReview.completedTaskIds.map((id) => `task:${id}`),
    ]);
    const lateActivityKeys = validReview.lateActivities.flatMap(({ habitId, taskId }) => {
      if (habitId) return [`habit:${habitId}`];
      if (taskId) return [`task:${taskId}`];
      return [];
    });
    const lateActivityKeySet = new Set(lateActivityKeys);
    if (new Set(lateActivityKeys).size !== lateActivityKeys.length
      || lateActivityKeys.some((key) => !completedActivityIds.has(key))) {
      throw new DayReviewConflictError('Late activities must be unique and marked complete.');
    }

    return runDatabaseOperation('finish day', async (database) => {
      const transaction = database.transaction(['habits', 'habitLogs', 'tasks', 'taskOccurrences', 'dayReviews'], 'readwrite');
      const habits = transaction.objectStore('habits');
      const logs = transaction.objectStore('habitLogs');
      const tasks = transaction.objectStore('tasks');
      const occurrences = transaction.objectStore('taskOccurrences');
      const reviews = transaction.objectStore('dayReviews');
      const linkedIds = new Set(linkedHabitIds);
      const linkedTaskIdSet = new Set(linkedTaskIds);
      const existingReview = await reviews.index('by-localDate').get(validReview.localDate);
      const previouslyReviewedHabitIds = new Set((existingReview?.missedActivities ?? []).flatMap(({ habitId }) => habitId ? [habitId] : []));
      const previouslyReviewedTaskIds = new Set((existingReview?.missedActivities ?? []).flatMap(({ taskId }) => taskId ? [taskId] : []));

      const now = new Date().toISOString();
      for (const habitId of validReview.completedHabitIds) {
        if (!await habits.get(habitId)) {
          transaction.abort();
          await transaction.done.catch(() => undefined);
          throw new MissingRecordError('Habit', habitId);
        }
        const existingLog = await logs.index('by-habit-date').get([habitId, validReview.localDate]);
        await logs.put(habitLogSchema.parse({
          ...existingLog,
          habitId,
          localDate: validReview.localDate,
          status: 'completed',
          id: existingLog?.id ?? globalThis.crypto.randomUUID(),
          createdAt: existingLog?.createdAt ?? now,
          updatedAt: now,
          completedAt: lateActivityKeySet.has(`habit:${habitId}`) ? now : existingLog?.status === 'completed' ? existingLog.completedAt ?? now : now,
        }));
      }

      for (const taskId of validReview.completedTaskIds) {
        const task = await tasks.get(taskId);
        if (!task) {
          transaction.abort();
          await transaction.done.catch(() => undefined);
          throw new MissingRecordError('Task', taskId);
        }
        const existingOccurrence = await occurrences.index('by-task-date').get([taskId, validReview.localDate]);
        await occurrences.put(taskOccurrenceSchema.parse({
          ...existingOccurrence,
          taskId,
          localDate: validReview.localDate,
          status: 'completed',
          id: existingOccurrence?.id ?? globalThis.crypto.randomUUID(),
          createdAt: existingOccurrence?.createdAt ?? now,
          updatedAt: now,
          completedAt: lateActivityKeySet.has(`task:${taskId}`) ? now : existingOccurrence?.status === 'completed' ? existingOccurrence.completedAt ?? now : now,
        }));
        if (task.schedule?.kind === 'once' && task.status !== 'done') {
          await tasks.put({ ...task, status: 'done', updatedAt: now });
        }
      }

      for (const missed of validReview.missedActivities) {
        if (missed.habitId) {
          const habit = await habits.get(missed.habitId);
          if (!habit) {
            transaction.abort();
            await transaction.done.catch(() => undefined);
            throw new MissingRecordError('Habit', missed.habitId);
          }
          const existingLog = await logs.index('by-habit-date').get([missed.habitId, validReview.localDate]);
          if (existingLog?.status === 'completed' && !previouslyReviewedHabitIds.has(missed.habitId)) {
            transaction.abort();
            await transaction.done.catch(() => undefined);
            throw new DayReviewConflictError(`“${missed.activity}” is already marked completed for this date.`);
          }
          await logs.put(habitLogSchema.parse({
            ...existingLog,
            habitId: missed.habitId,
            localDate: validReview.localDate,
            status: 'skipped',
            reason: missed.reason,
            id: existingLog?.id ?? globalThis.crypto.randomUUID(),
            createdAt: existingLog?.createdAt ?? now,
            updatedAt: now,
            completedAt: undefined,
          }));
        }
        if (missed.taskId) {
          if (!await tasks.get(missed.taskId)) {
            transaction.abort();
            await transaction.done.catch(() => undefined);
            throw new MissingRecordError('Task', missed.taskId);
          }
          const existingOccurrence = await occurrences.index('by-task-date').get([missed.taskId, validReview.localDate]);
          if (existingOccurrence?.status === 'completed' && !previouslyReviewedTaskIds.has(missed.taskId)) {
            transaction.abort();
            await transaction.done.catch(() => undefined);
            throw new DayReviewConflictError(`“${missed.activity}” is already marked completed for this date.`);
          }
          await occurrences.put(taskOccurrenceSchema.parse({
            ...existingOccurrence,
            taskId: missed.taskId,
            localDate: validReview.localDate,
            status: 'skipped',
            reason: missed.reason,
            id: existingOccurrence?.id ?? globalThis.crypto.randomUUID(),
            createdAt: existingOccurrence?.createdAt ?? now,
            updatedAt: now,
            completedAt: undefined,
          }));
        }
      }

      const existingSkippedLogs = (await logs.getAll()).filter((log) => log.localDate === validReview.localDate && log.status === 'skipped');
      if (existingSkippedLogs.some((log) => !linkedIds.has(log.habitId))) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new DayReviewConflictError('Include every habit already marked skipped in this day review.');
      }

      const existingSkippedOccurrences = (await occurrences.getAll()).filter((item) => item.localDate === validReview.localDate && item.status === 'skipped');
      if (existingSkippedOccurrences.some((item) => !linkedTaskIdSet.has(item.taskId))) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new DayReviewConflictError('Include every task already marked skipped in this day review.');
      }

      const review = dayReviewSchema.parse({
        ...validReview,
        ...(validReview.mood === undefined && existingReview?.mood !== undefined ? { mood: existingReview.mood } : {}),
        ...(validReview.energy === undefined && existingReview?.energy !== undefined ? { energy: existingReview.energy } : {}),
        ...(validReview.stress === undefined && existingReview?.stress !== undefined ? { stress: existingReview.stress } : {}),
        ...(validReview.happyMemory === undefined && existingReview?.happyMemory !== undefined ? { happyMemory: existingReview.happyMemory } : {}),
        id: existingReview?.id ?? globalThis.crypto.randomUUID(),
        createdAt: existingReview?.createdAt ?? now,
        updatedAt: now,
      });
      await reviews.put(review);
      await transaction.done;
      return review;
    });
  },
};

export const calendarEventsRepository: Repository<EntityByStore['calendarEvents']> = rawCalendarEventsRepository;

export const notebooksRepository: Repository<EntityByStore['notebooks']> = {
  ...rawNotebooksRepository,
  async delete(id) {
    return runDatabaseOperation('delete notebook', async (database) => {
      const transaction = database.transaction(['notebooks', 'notes'], 'readwrite');
      const notebook = await transaction.objectStore('notebooks').get(id);
      if (!notebook) { await transaction.done; return false; }
      const noteCount = await transaction.objectStore('notes').index('by-notebookId').count(id);
      if (noteCount) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new ReferencedRecordError('notebook', id, 'notes');
      }
      await transaction.objectStore('notebooks').delete(id);
      await transaction.done;
      return true;
    });
  },
};

export const notesRepository: Repository<EntityByStore['notes']> = {
  ...rawNotesRepository,
  async create(input) {
    const entity = noteSchema.parse(makeEntity(input));
    return runDatabaseOperation('create note', async (database) => {
      const transaction = database.transaction(['notebooks', 'notes'], 'readwrite');
      if (!await transaction.objectStore('notebooks').get(entity.notebookId)) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Notebook', entity.notebookId);
      }
      await transaction.objectStore('notes').add(entity);
      await transaction.done;
      return entity;
    });
  },
};

export const habitLogsRepository: Repository<HabitLog> & {
  upsert(input: { habitId: string; localDate: string; status: HabitLogStatus; reason?: string; count?: number; durationMinutes?: number }): Promise<HabitLog>;
  listForHabitsOnDate(habitIds: readonly string[], localDate: string): Promise<HabitLog[]>;
} = {
  ...rawHabitLogsRepository,

  async listForHabitsOnDate(habitIds, localDate) {
    if (habitIds.length === 0) return [];
    return runDatabaseOperation('list habit logs for date', async (database) => {
      const transaction = database.transaction('habitLogs', 'readonly');
      const index = transaction.objectStore('habitLogs').index('by-habit-date');
      const logs = await Promise.all(habitIds.map((habitId) => index.get([habitId, localDate])));
      await transaction.done;
      return logs.filter((log): log is HabitLog => Boolean(log));
    });
  },

  async create(input) {
    const entity = habitLogSchema.parse(makeEntity(input));
    return runDatabaseOperation('create habit log', async (database) => {
      const transaction = database.transaction(['habits', 'habitLogs'], 'readwrite');
      const habit = await transaction.objectStore('habits').get(entity.habitId);
      if (!habit) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Habit', entity.habitId);
      }
      await transaction.objectStore('habitLogs').add(entity);
      await transaction.done;
      return entity;
    });
  },

  async upsert(input) {
      const validInput = habitLogSchema.pick({ habitId: true, localDate: true, status: true, reason: true, count: true, durationMinutes: true }).parse(input);
    return runDatabaseOperation('save habit log', async (database) => {
      const transaction = database.transaction(['habits', 'habitLogs'], 'readwrite');
      const habits = transaction.objectStore('habits');
      const logs = transaction.objectStore('habitLogs');
      const habit = await habits.get(validInput.habitId);
      if (!habit) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Habit', validInput.habitId);
      }

      const existing = await logs.index('by-habit-date').get([validInput.habitId, validInput.localDate]);
      const now = new Date().toISOString();
      const next = habitLogSchema.parse({
        ...existing,
        ...validInput,
        id: existing?.id ?? globalThis.crypto.randomUUID(),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        ...(validInput.status === 'completed' ? { completedAt: existing?.status === 'completed' ? existing.completedAt ?? now : now } : { completedAt: undefined }),
        reason: validInput.status === 'skipped' ? validInput.reason : undefined,
      });
      await logs.put(next);
      await transaction.done;
      return next;
    });
  },
};
