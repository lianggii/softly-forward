import { ZodError, type ZodType } from 'zod';
import {
  dayReviewSchema,
  calendarEventSchema,
  activeTimerSchema,
  habitLogSchema,
  habitSchema,
  lifeAreaSchema,
  projectSchema,
  scheduleRuleSchema,
  taskSchema,
  taskOccurrenceSchema,
  timeEntrySchema,
  type EntityByStore,
  type DayReview,
  type ActiveTimer,
  type HabitLog,
  type HabitLogStatus,
  type ScheduleRule,
  type StoreName,
} from './domain';
import { openDatabase, type FlowDatabase } from './database';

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

async function runDatabaseOperation<T>(operation: string, action: (database: FlowDatabase) => Promise<T>): Promise<T> {
  try {
    return await action(await openDatabase());
  } catch (cause) {
    if (cause instanceof PersistenceError || cause instanceof MissingRecordError || cause instanceof ReferencedRecordError || cause instanceof DuplicateScheduleRuleError || cause instanceof DayReviewConflictError || cause instanceof ActiveTimerAlreadyRunningError || cause instanceof ActiveTimerNotRunningError || cause instanceof InvalidTimerRangeError || cause instanceof ZodError) {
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

function deleteWhenUnreferenced(
  entity: string,
  id: string,
  parentStore: 'habits' | 'projects' | 'tasks',
  childStore: 'habitLogs' | 'tasks' | 'timeEntries' | 'taskOccurrences',
): Promise<boolean> {
  return runDatabaseOperation(`delete ${entity}`, async (database) => {
    const transaction = database.transaction([parentStore, childStore], 'readwrite');
    const parent = await transaction.objectStore(parentStore).get(id);
    if (!parent) {
      await transaction.done;
      return false;
    }

    const references = childStore === 'habitLogs'
      ? await transaction.objectStore('habitLogs').index('by-habitId').count(id)
      : childStore === 'tasks'
        ? await transaction.objectStore('tasks').index('by-projectId').count(id)
        : childStore === 'timeEntries'
          ? await transaction.objectStore('timeEntries').index('by-taskId').count(id)
          : await transaction.objectStore('taskOccurrences').index('by-taskId').count(id);
    if (references > 0) {
      transaction.abort();
      await transaction.done.catch(() => undefined);
      const referenceName = childStore === 'habitLogs' ? 'habit logs' : childStore;
      throw new ReferencedRecordError(entity, id, referenceName);
    }

    await transaction.objectStore(parentStore).delete(id);
    await transaction.done;
    return true;
  });
}

const rawScheduleRulesRepository = createRepository('scheduleRules', scheduleRuleSchema);
const rawHabitsRepository = createRepository('habits', habitSchema);
const rawHabitLogsRepository = createRepository('habitLogs', habitLogSchema);
const rawLifeAreasRepository = createRepository('lifeAreas', lifeAreaSchema);
const rawProjectsRepository = createRepository('projects', projectSchema);
const rawTasksRepository = createRepository('tasks', taskSchema);
const rawTaskOccurrencesRepository = createRepository('taskOccurrences', taskOccurrenceSchema);
const rawTimeEntriesRepository = createRepository('timeEntries', timeEntrySchema);
const rawDayReviewsRepository = createRepository('dayReviews', dayReviewSchema);
const rawCalendarEventsRepository = createRepository('calendarEvents', calendarEventSchema);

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
      const transaction = database.transaction(['habits', 'scheduleRules'], 'readwrite');
      const habit = await transaction.objectStore('habits').get(entity.habitId!);
      if (!habit) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Habit', entity.habitId!);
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
      const transaction = database.transaction(['habits', 'scheduleRules'], 'readwrite');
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
      await rules.put(updated);
      await transaction.done;
      return updated;
    });
  },
};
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
      const transaction = database.transaction(['lifeAreas', 'habits', 'projects'], 'readwrite');
      const area = await transaction.objectStore('lifeAreas').get(id);
      if (!area) {
        await transaction.done;
        return false;
      }
      const [habits, projects] = await Promise.all([
        transaction.objectStore('habits').getAll(),
        transaction.objectStore('projects').getAll(),
      ]);
      if (habits.some((habit) => habit.kind === 'routine' && habit.lifeAreaId === id) || projects.some((project) => project.lifeAreaId === id)) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new ReferencedRecordError('life area', id, 'routines or projects');
      }
      await transaction.objectStore('lifeAreas').delete(id);
      await transaction.done;
      return true;
    });
  },
};

export const projectsRepository: Repository<EntityByStore['projects']> = {
  ...rawProjectsRepository,
  delete: (id) => deleteWhenUnreferenced('project', id, 'projects', 'tasks'),
};

export const tasksRepository: Repository<EntityByStore['tasks']> = {
  ...rawTasksRepository,
  async create(input) {
    const entity = taskSchema.parse(makeEntity(input));
    return runDatabaseOperation('create task', async (database) => {
      const transaction = database.transaction(['projects', 'tasks'], 'readwrite');
      const project = await transaction.objectStore('projects').get(entity.projectId);
      if (!project) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('Project', entity.projectId);
      }
      await transaction.objectStore('tasks').add(entity);
      await transaction.done;
      return entity;
    });
  },
  async update(id, changes) {
    return runDatabaseOperation('update task', async (database) => {
      const transaction = database.transaction(['tasks', 'taskOccurrences'], 'readwrite');
      const tasks = transaction.objectStore('tasks');
      const current = await tasks.get(id);
      if (!current) {
        transaction.abort();
        await transaction.done.catch(() => undefined);
        throw new MissingRecordError('tasks', id);
      }
      const updated = taskSchema.parse({
        ...current,
        ...changes,
        id: current.id,
        createdAt: current.createdAt,
        updatedAt: new Date().toISOString(),
      });
      await tasks.put(updated);
      if (updated.status === 'done') {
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
  delete: (id) => runDatabaseOperation('delete task', async (database) => {
    const transaction = database.transaction(['tasks', 'timeEntries', 'taskOccurrences', 'activeTimers'], 'readwrite');
    const task = await transaction.objectStore('tasks').get(id);
    if (!task) {
      await transaction.done;
      return false;
    }
    const [timeCount, occurrenceCount] = await Promise.all([
      transaction.objectStore('timeEntries').index('by-taskId').count(id),
      transaction.objectStore('taskOccurrences').index('by-taskId').count(id),
    ]);
    const activeTimer = await transaction.objectStore('activeTimers').get('active');
    if (timeCount || occurrenceCount || activeTimer?.taskId === id) {
      transaction.abort();
      await transaction.done.catch(() => undefined);
      throw new ReferencedRecordError('task', id, 'time entries, an active timer, or scheduled history');
    }
    await transaction.objectStore('tasks').delete(id);
    await transaction.done;
    return true;
  }),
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
  finishDay(input: Pick<DayReview, 'localDate' | 'reflection' | 'missedActivities'> & Partial<Pick<DayReview, 'lateActivities' | 'completedHabitIds' | 'completedTaskIds' | 'mood' | 'finishReason'>>): Promise<DayReview>;
} = {
  ...rawDayReviewsRepository,
  async create(input) {
    const entity = dayReviewSchema.parse(makeEntity(input as NewEntity<DayReview>));
    return runDatabaseOperation('create day review', async (database) => {
      await database.add('dayReviews', entity);
      return entity;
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

export const habitLogsRepository: Repository<HabitLog> & {
  upsert(input: { habitId: string; localDate: string; status: HabitLogStatus; reason?: string; count?: number; durationMinutes?: number }): Promise<HabitLog>;
} = {
  ...rawHabitLogsRepository,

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
