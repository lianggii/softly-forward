import 'fake-indexeddb/auto';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { openDB } from 'idb';
import {
  BACKUP_FORMAT_VERSION,
  exportBackup,
  exportBackupData,
  restoreBackup,
} from './backup';
import { closeDatabase, DATABASE_NAME, deleteDatabase, openDatabase, storeNames } from './database';
import { findTimeConflicts, resolveScheduledHabits, resolveScheduledTasks, scheduleRuleAppliesOn, taskScheduleAppliesOn } from './schedule';
import {
  dayReviewsRepository,
  calendarEventsRepository,
  activeTimersRepository,
  lifeAreasRepository,
  habitsRepository,
  habitLogsRepository,
  PersistenceError,
  projectsRepository,
  ReferencedRecordError,
  scheduleRulesRepository,
  tasksRepository,
  taskOccurrencesRepository,
  timeEntriesRepository,
} from './repositories';
import type { EntityByStore } from './domain';

const timestamp = '2026-10-21T09:00:00.000Z';

beforeEach(async () => {
  await deleteDatabase(DATABASE_NAME);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await deleteDatabase(DATABASE_NAME);
});

async function createCompleteFixture() {
  const area = await lifeAreasRepository.create({ name: 'Wellbeing' });
  const habit = await habitsRepository.create({ name: 'Read', description: 'A little each day', kind: 'routine', lifeAreaId: area.id });
  const scheduleRule = await scheduleRulesRepository.create({
    name: 'Weekly review',
    habitId: habit.id,
    enabled: true,
    applicability: { kind: 'weekdays', weekdays: [1, 3, 5] },
  });
  const habitLog = await habitLogsRepository.upsert({
    habitId: habit.id,
    localDate: '2026-10-20',
    status: 'skipped',
    reason: 'Travel day',
  });
  const project = await projectsRepository.create({ name: 'Garden', status: 'active', lifeAreaId: area.id });
  const task = await tasksRepository.create({
    projectId: project.id,
    title: 'Prepare plan',
    status: 'todo',
    schedule: { kind: 'weekdays', weekdays: [1, 3, 5] },
    timeOfDay: '16:00',
  });
  const taskOccurrence = await taskOccurrencesRepository.upsert({
    taskId: task.id,
    localDate: '2026-10-20',
    status: 'skipped',
    reason: 'Rain delayed the work.',
  });
  const timeEntry = await timeEntriesRepository.create({
    taskId: task.id,
    localDate: '2026-10-20',
    durationMinutes: 35,
    startedAt: timestamp,
  });
  const dayReview = await dayReviewsRepository.create({
    localDate: '2026-10-20',
    reflection: 'A quiet day.',
    missedActivities: [{ activity: 'Routine A', reason: 'Schedule change' }],
  });
  const calendarEvent = await calendarEventsRepository.create({
    title: 'Visit a friend', localDate: '2026-10-20', startTime: '16:00', endTime: '17:30', location: 'Test location',
  });
  return { area, scheduleRule, habit, habitLog, project, task, taskOccurrence, timeEntry, dayReview, calendarEvent };
}

describe('IndexedDB repositories', () => {
  it('starts with empty stores and does not seed sample data', async () => {
    const database = await openDatabase();
    const transaction = database.transaction([...storeNames], 'readonly');
    const counts = await Promise.all(storeNames.map((store) => transaction.objectStore(store).count()));
    await transaction.done;
    expect(counts).toEqual(storeNames.map(() => 0));
  });

  it('persists one active task timer and records its time when stopped', async () => {
    const { task } = await createCompleteFixture();
    const started = new Date(2026, 9, 22, 10, 0, 0);
    const stopped = new Date(2026, 9, 22, 10, 35, 0);
    const timer = await activeTimersRepository.start(task.id, started);
    expect(timer).toMatchObject({ id: 'active', taskId: task.id, startedAt: started.toISOString() });
    await expect(activeTimersRepository.start(task.id)).rejects.toThrow('Stop the running task timer');
    expect(await activeTimersRepository.get()).toEqual(timer);

    const recorded = await activeTimersRepository.stop(stopped);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      taskId: task.id,
      localDate: `${stopped.getFullYear()}-${String(stopped.getMonth() + 1).padStart(2, '0')}-${String(stopped.getDate()).padStart(2, '0')}`,
      durationMinutes: 35,
      startedAt: started.toISOString(),
      endedAt: stopped.toISOString(),
    });
    expect(await activeTimersRepository.get()).toBeUndefined();
  });

  it('splits a running timer across local calendar dates', async () => {
    const { task } = await createCompleteFixture();
    const started = new Date(2026, 9, 21, 23, 50, 0);
    const stopped = new Date(2026, 9, 22, 0, 20, 0);
    await activeTimersRepository.start(task.id, started);

    const entries = await activeTimersRepository.stop(stopped);
    expect(entries.map(({ localDate, durationMinutes }) => ({ localDate, durationMinutes }))).toEqual([
      { localDate: `${started.getFullYear()}-${String(started.getMonth() + 1).padStart(2, '0')}-${String(started.getDate()).padStart(2, '0')}`, durationMinutes: 10 },
      { localDate: `${stopped.getFullYear()}-${String(stopped.getMonth() + 1).padStart(2, '0')}-${String(stopped.getDate()).padStart(2, '0')}`, durationMinutes: 20 },
    ]);
  });

  it('upserts one HabitLog for each habit and local date', async () => {
    const habit = await habitsRepository.create({ name: 'Stretch' });
    const first = await habitLogsRepository.upsert({ habitId: habit.id, localDate: '2026-10-20', status: 'pending' });
    const second = await habitLogsRepository.upsert({ habitId: habit.id, localDate: '2026-10-20', status: 'completed' });
    const records = await habitLogsRepository.list();

    expect(second.id).toBe(first.id);
    expect(second.status).toBe('completed');
    expect(records).toHaveLength(1);
  });

  it('upserts one scheduled task occurrence per task/date without carrying a skip forward', async () => {
    const project = await projectsRepository.create({ name: 'Art', status: 'active' });
    const task = await tasksRepository.create({
      projectId: project.id,
      title: 'Prepare a document',
      status: 'todo',
      schedule: { kind: 'weekdays', weekdays: [2, 3] },
    });
    const first = await taskOccurrencesRepository.upsert({ taskId: task.id, localDate: '2026-10-20', status: 'skipped', reason: 'Rest day' });
    const updated = await taskOccurrencesRepository.upsert({ taskId: task.id, localDate: '2026-10-20', status: 'completed' });
    const nextDate = resolveScheduledTasks([task], await taskOccurrencesRepository.list(), '2026-10-21');

    expect(updated.id).toBe(first.id);
    expect(updated.status).toBe('completed');
    expect((await taskOccurrencesRepository.list()).filter(({ taskId, localDate }) => taskId === task.id && localDate === '2026-10-20')).toHaveLength(1);
    expect(taskScheduleAppliesOn(task.schedule, '2026-10-21')).toBe(true);
    expect(nextDate[0]?.occurrence).toBeUndefined();
  });

  it('keeps yesterday’s logs when a later local date is recorded', async () => {
    const habit = await habitsRepository.create({ name: 'Journal' });
    await habitLogsRepository.upsert({ habitId: habit.id, localDate: '2026-10-20', status: 'completed' });
    await habitLogsRepository.upsert({ habitId: habit.id, localDate: '2026-10-21', status: 'pending' });

    expect((await habitLogsRepository.list()).map(({ localDate }) => localDate).sort()).toEqual([
      '2026-10-20',
      '2026-10-21',
    ]);
  });

  it('does not rewrite historical logs when a ScheduleRule changes', async () => {
    const habit = await habitsRepository.create({ name: 'Walk' });
    const log = await habitLogsRepository.upsert({ habitId: habit.id, localDate: '2026-10-18', status: 'completed' });
    const rule = await scheduleRulesRepository.create({
      name: 'Walk outside',
      habitId: habit.id,
      enabled: true,
      applicability: { kind: 'weekdays', weekdays: [1, 2, 3, 4, 5] },
    });
    await scheduleRulesRepository.update(rule.id, {
      applicability: { kind: 'rotation', startsOn: '2026-10-18', cycleLengthDays: 4, activeDayOffsets: [0, 2] },
    });

    expect(await habitLogsRepository.get(log.id)).toEqual(log);
  });

  it('resolves weekday and rotation reminders from local calendar dates', async () => {
    const weekdayHabit = await habitsRepository.create({ name: 'Activity A' });
    const rotationHabit = await habitsRepository.create({ name: 'Activity B' });
    const weekdayRule = await scheduleRulesRepository.create({
      name: 'Activity A', habitId: weekdayHabit.id, enabled: true,
      applicability: { kind: 'weekdays', weekdays: [3] },
    });
    const rotationRule = await scheduleRulesRepository.create({
      name: 'Activity B', habitId: rotationHabit.id, enabled: true,
      applicability: { kind: 'rotation', startsOn: '2026-10-20', cycleLengthDays: 3, activeDayOffsets: [0, 2] },
    });

    expect(scheduleRuleAppliesOn(weekdayRule, '2026-10-21')).toBe(true);
    expect(scheduleRuleAppliesOn(weekdayRule, '2026-10-22')).toBe(false);
    expect(scheduleRuleAppliesOn(rotationRule, '2026-10-19')).toBe(false);
    expect(scheduleRuleAppliesOn(rotationRule, '2026-10-20')).toBe(true);
    expect(scheduleRuleAppliesOn(rotationRule, '2026-10-21')).toBe(false);
    expect(scheduleRuleAppliesOn(rotationRule, '2026-10-22')).toBe(true);
    expect(resolveScheduledHabits([weekdayRule, rotationRule], [weekdayHabit, rotationHabit], '2026-10-21').map(({ habit }) => habit.name)).toEqual(['Activity A']);
  });

  it('supports routine reminders on explicitly selected calendar dates', async () => {
    const habit = await habitsRepository.create({ name: 'Activity A', kind: 'routine' });
    const rule = await scheduleRulesRepository.create({
      name: 'Activity A', habitId: habit.id, enabled: true,
      applicability: { kind: 'dates', dates: ['2026-10-22', '2026-10-29'] },
    });

    expect(scheduleRuleAppliesOn(rule, '2026-10-22')).toBe(true);
    expect(scheduleRuleAppliesOn(rule, '2026-10-23')).toBe(false);
    expect(resolveScheduledHabits([rule], [habit], '2026-10-29')).toHaveLength(1);
  });

  it('detects overlapping routine and task time blocks without treating adjacent blocks as conflicts', () => {
    const routine = { id: 'routine', label: 'Activity A', timeOfDay: '18:00', durationMinutes: 60 };
    const overlappingTask = { id: 'task', label: 'Work block A', timeOfDay: '18:45', durationMinutes: 30 };
    const adjacentTask = { id: 'task-later', label: 'Work block B', timeOfDay: '19:00', durationMinutes: 30 };

    expect(findTimeConflicts([routine, overlappingTask])).toHaveLength(1);
    expect(findTimeConflicts([routine, adjacentTask])).toHaveLength(0);
  });

  it('keeps one schedule rule per habit and protects it from habit deletion', async () => {
    const habit = await habitsRepository.create({ name: 'Activity A' });
    const rule = await scheduleRulesRepository.create({
      name: 'Activity A', habitId: habit.id, enabled: true,
      applicability: { kind: 'weekdays', weekdays: [2, 4] },
    });
    await expect(scheduleRulesRepository.create({
      name: 'Sing again', habitId: habit.id, enabled: true,
      applicability: { kind: 'weekdays', weekdays: [6] },
    })).rejects.toThrow('already exists');
    await expect(habitsRepository.delete(habit.id)).rejects.toBeInstanceOf(ReferencedRecordError);
    await scheduleRulesRepository.delete(rule.id);
    expect(await habitsRepository.delete(habit.id)).toBe(true);
  });

  it('refuses to delete entities that still have historical or child references', async () => {
    const { habit, project, task } = await createCompleteFixture();

    await expect(habitsRepository.delete(habit.id)).rejects.toBeInstanceOf(ReferencedRecordError);
    await expect(projectsRepository.delete(project.id)).rejects.toBeInstanceOf(ReferencedRecordError);
    await expect(tasksRepository.delete(task.id)).rejects.toBeInstanceOf(ReferencedRecordError);
    expect(await habitLogsRepository.list()).toHaveLength(1);
  });

  it('surfaces a failed IndexedDB write as an error', async () => {
    const habit = await habitsRepository.create({ name: 'Routine' });
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(() => {
      throw new DOMException('Storage is full', 'QuotaExceededError');
    });

    await expect(scheduleRulesRepository.create({
      name: 'Write failure',
      habitId: habit.id,
      enabled: true,
      applicability: { kind: 'weekdays', weekdays: [2] },
    })).rejects.toBeInstanceOf(PersistenceError);
  });
});

describe('backup and restore', () => {
  it('rejects invalid import data without modifying existing records', async () => {
    const { habit, habitLog } = await createCompleteFixture();
    const original = await exportBackupData();
    const invalid = structuredClone(original);
    invalid.entities.habitLogs[0]!.status = 'missed' as never;

    await expect(restoreBackup(invalid)).rejects.toThrow();
    expect(await habitsRepository.get(habit.id)).toEqual(habit);
    expect(await habitLogsRepository.get(habitLog.id)).toEqual(habitLog);
    expect((await exportBackupData()).entities).toEqual(original.entities);
  });

  it('exports and restores every supported entity and its relationships', async () => {
    const fixture = await createCompleteFixture();
    const timer = await activeTimersRepository.start(fixture.task.id);
    const exported = await exportBackup();
    const decoded = JSON.parse(exported) as { formatVersion: number };
    expect(decoded.formatVersion).toBe(BACKUP_FORMAT_VERSION);

    await deleteDatabase(DATABASE_NAME);
    await restoreBackup(exported);
    const restored = await exportBackupData();

    expect(restored.entities.scheduleRules).toEqual([fixture.scheduleRule]);
    expect(restored.entities.lifeAreas).toEqual([fixture.area]);
    expect(restored.entities.habits).toEqual([fixture.habit]);
    expect(restored.entities.habitLogs).toEqual([fixture.habitLog]);
    expect(restored.entities.projects).toEqual([fixture.project]);
    expect(restored.entities.tasks).toEqual([fixture.task]);
    expect(restored.entities.taskOccurrences).toEqual([fixture.taskOccurrence]);
    expect(restored.entities.timeEntries).toEqual([fixture.timeEntry]);
    expect(restored.entities.activeTimers).toEqual([timer]);
    expect(restored.entities.dayReviews).toEqual([fixture.dayReview]);
    expect(restored.entities.calendarEvents).toEqual([fixture.calendarEvent]);
  });

  it('stores calendar events by local date and rejects invalid time ranges', async () => {
    const event = await calendarEventsRepository.create({ title: 'Weekend outing', localDate: '2026-10-24', startTime: '10:00', endTime: '13:00' });
    await expect(calendarEventsRepository.create({ title: 'Bad time', localDate: '2026-10-24', startTime: '13:00', endTime: '10:00' })).rejects.toThrow();
    expect((await calendarEventsRepository.list()).map(({ localDate }) => localDate)).toEqual(['2026-10-24']);
    expect(await calendarEventsRepository.update(event.id, { localDate: '2026-10-25' })).toMatchObject({ title: 'Weekend outing', localDate: '2026-10-25' });
  });

  it('supports an event ending the next local date and rejects an end date before its start', async () => {
    const event = await calendarEventsRepository.create({
      title: 'Overnight outing', localDate: '2026-10-24', endLocalDate: '2026-10-25', startTime: '21:56', endTime: '09:06',
    });
    expect(event).toMatchObject({ localDate: '2026-10-24', endLocalDate: '2026-10-25', startTime: '21:56', endTime: '09:06' });
    await expect(calendarEventsRepository.create({
      title: 'Invalid range', localDate: '2026-10-24', endLocalDate: '2026-10-23', startTime: '21:00', endTime: '09:00',
    })).rejects.toThrow();
    expect(await calendarEventsRepository.list()).toEqual([event]);
  });

  it('restores a version 2 backup after the additive version 3 schedule migration', async () => {
    const fixture = await createCompleteFixture();
    const oldBackup = await exportBackupData();
    const compatibleBackup = structuredClone(oldBackup);
    compatibleBackup.databaseVersion = 2;
    delete (compatibleBackup.entities.scheduleRules[0] as { habitId?: string }).habitId;
    delete (compatibleBackup.entities.scheduleRules[0] as { timeOfDay?: string }).timeOfDay;

    await deleteDatabase(DATABASE_NAME);
    await restoreBackup(compatibleBackup);

    expect(await habitsRepository.get(fixture.habit.id)).toEqual(fixture.habit);
    expect((await scheduleRulesRepository.list())[0]?.habitId).toBeUndefined();
  });

  it('normalizes a legacy optional habit from a version 4 backup to an independent habit', async () => {
    const area = await lifeAreasRepository.create({ name: 'Old area' });
    const habit = await habitsRepository.create({ name: 'Drink water', kind: 'habit' });
    const legacyBackup = await exportBackupData();
    legacyBackup.databaseVersion = 4;
    const legacyHabit = legacyBackup.entities.habits.find((record) => record.id === habit.id)! as unknown as Record<string, unknown>;
    legacyHabit.kind = 'optional';
    legacyHabit.lifeAreaId = area.id;

    await deleteDatabase(DATABASE_NAME);
    await restoreBackup(legacyBackup);

    expect(await habitsRepository.get(habit.id)).toMatchObject({ kind: 'habit' });
    expect((await habitsRepository.get(habit.id))?.lifeAreaId).toBeUndefined();
  });
});

describe('daily review', () => {
  it('saves missed habit logs and the day review atomically using the same local date', async () => {
    const habit = await habitsRepository.create({ name: 'Activity A' });
    const first = await dayReviewsRepository.finishDay({
      localDate: '2026-10-21',
      reflection: 'A full day.',
      missedActivities: [{ habitId: habit.id, activity: habit.name, reason: 'Ran out of time' }],
    });
    const firstLog = (await habitLogsRepository.list())[0]!;
    const updated = await dayReviewsRepository.finishDay({
      localDate: '2026-10-21',
      reflection: 'A full day, with a note.',
      missedActivities: [{ habitId: habit.id, activity: habit.name, reason: 'Unexpected call' }],
    });

    expect(firstLog.status).toBe('skipped');
    expect(firstLog.reason).toBe('Ran out of time');
    expect(updated.id).toBe(first.id);
    expect(await dayReviewsRepository.list()).toHaveLength(1);
    expect(await habitLogsRepository.list()).toHaveLength(1);
    expect((await habitLogsRepository.list())[0]?.reason).toBe('Unexpected call');
  });

  it('does not mark a completed habit missed or write a partial day review', async () => {
    const habit = await habitsRepository.create({ name: 'Stretch' });
    await habitLogsRepository.upsert({ habitId: habit.id, localDate: '2026-10-21', status: 'completed' });

    await expect(dayReviewsRepository.finishDay({
      localDate: '2026-10-21',
      reflection: '',
      missedActivities: [{ habitId: habit.id, activity: habit.name, reason: 'Too busy' }],
    })).rejects.toThrow('already marked completed');
    expect(await dayReviewsRepository.list()).toHaveLength(0);
    expect((await habitLogsRepository.list())[0]?.status).toBe('completed');
  });
});

describe('database migration', () => {
  it('upgrades a version 1 database while preserving existing records', async () => {
    const name = 'flow-migration-preserves-records';
    await deleteDatabase(name);

    const legacyHabit: EntityByStore['habits'] = {
      id: 'habit-old',
      name: 'Legacy habit',
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const legacyLog: EntityByStore['habitLogs'] = {
      id: 'log-old',
      habitId: legacyHabit.id,
      localDate: '2026-10-19',
      status: 'completed',
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const legacyRule: EntityByStore['scheduleRules'] = {
      id: 'rule-old',
      name: 'Old routine reminder',
      enabled: true,
      applicability: { kind: 'weekdays', weekdays: [2, 4] },
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    const versionOneStores = ['scheduleRules', 'habits', 'habitLogs', 'projects', 'tasks', 'timeEntries', 'dayReviews'] as const;
    const legacy = await openDB(name, 1, {
      upgrade(database) {
        for (const store of versionOneStores) database.createObjectStore(store, { keyPath: 'id' });
      },
    });
    await legacy.put('habits', legacyHabit);
    await legacy.put('habitLogs', legacyLog);
    await legacy.put('scheduleRules', legacyRule);
    legacy.close();

    const upgraded = await openDatabase(name);
    expect(await upgraded.get('habits', legacyHabit.id)).toEqual({ ...legacyHabit, kind: 'habit' });
    expect(await upgraded.get('habitLogs', legacyLog.id)).toEqual(legacyLog);
    expect(await upgraded.get('scheduleRules', legacyRule.id)).toEqual(legacyRule);
    expect(upgraded.transaction('habitLogs').store.indexNames.contains('by-habit-date')).toBe(true);
    expect(upgraded.objectStoreNames.contains('activeTimers')).toBe(true);
    await closeDatabase(name);
    await deleteDatabase(name);
  });

  it('upgrades a version 3 database and classifies linked routines without changing history', async () => {
    const name = 'flow-migration-v3-preserves-records';
    await deleteDatabase(name);
    const legacyHabit: EntityByStore['habits'] = {
      id: 'habit-routine-old', name: 'Legacy routine', createdAt: timestamp, updatedAt: timestamp,
    };
    const legacyLog: EntityByStore['habitLogs'] = {
      id: 'log-routine-old', habitId: legacyHabit.id, localDate: '2026-10-20', status: 'skipped', reason: 'Ill', createdAt: timestamp, updatedAt: timestamp,
    };
    const legacyRule: EntityByStore['scheduleRules'] = {
      id: 'rule-routine-old', name: 'Legacy routine', habitId: legacyHabit.id, enabled: true,
      applicability: { kind: 'weekdays', weekdays: [2, 4] }, createdAt: timestamp, updatedAt: timestamp,
    };
    const versionThree = await openDB(name, 3, {
      upgrade(database, oldVersion, _newVersion, transaction) {
        const names = ['scheduleRules', 'habits', 'habitLogs', 'projects', 'tasks', 'timeEntries', 'dayReviews'] as const;
        if (oldVersion < 1) for (const store of names) database.createObjectStore(store, { keyPath: 'id' });
        if (oldVersion < 2) {
          const logs = transaction.objectStore('habitLogs');
          logs.createIndex('by-habit-date', ['habitId', 'localDate'], { unique: true });
          logs.createIndex('by-habitId', 'habitId');
          transaction.objectStore('tasks').createIndex('by-projectId', 'projectId');
          transaction.objectStore('timeEntries').createIndex('by-taskId', 'taskId');
          transaction.objectStore('dayReviews').createIndex('by-localDate', 'localDate', { unique: true });
        }
        if (oldVersion < 3) transaction.objectStore('scheduleRules').createIndex('by-habitId', 'habitId', { unique: true });
      },
    });
    await versionThree.put('habits', legacyHabit);
    await versionThree.put('habitLogs', legacyLog);
    await versionThree.put('scheduleRules', legacyRule);
    versionThree.close();

    const upgraded = await openDatabase(name);
    expect(await upgraded.get('habits', legacyHabit.id)).toEqual({ ...legacyHabit, kind: 'routine' });
    expect(await upgraded.get('habitLogs', legacyLog.id)).toEqual(legacyLog);
    expect(await upgraded.get('scheduleRules', legacyRule.id)).toEqual(legacyRule);
    expect(upgraded.objectStoreNames.contains('lifeAreas')).toBe(true);
    expect(upgraded.objectStoreNames.contains('taskOccurrences')).toBe(true);
    await closeDatabase(name);
    await deleteDatabase(name);
  });
});
