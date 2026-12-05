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
import { buildAdaptiveRoutinePlan, findActiveRoutineBlock, findCompatibleRoutineBlock, findTimeConflicts, resolveScheduledHabits, resolveScheduledTasks, scheduleRuleAppliesOn, taskScheduleAppliesOn } from './schedule';
import {
  dayReviewsRepository,
  calendarEventsRepository,
  activeTimersRepository,
  assignCompatibleRoutineRulesToBlocks,
  initializeFreshWorkspace,
  lifeAreasRepository,
  habitsRepository,
  milestonesRepository,
  notebooksRepository,
  notesRepository,
  habitLogsRepository,
  PersistenceError,
  RoutineBlockOverlapError,
  projectsRepository,
  routineBlocksRepository,
  ReferencedRecordError,
  scheduleRulesRepository,
  tasksRepository,
  taskRevisionsRepository,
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
  const routineBlock = await routineBlocksRepository.create({ name: 'Test evening', startTime: '18:00', endTime: '22:00', weekdays: [1, 2, 3, 4, 5, 6, 0], enabled: true, position: 0 });
  const scheduleRule = await scheduleRulesRepository.create({
    name: 'Weekly review',
    habitId: habit.id,
    blockId: routineBlock.id,
    enabled: true,
    priority: 'keep',
    minimumDurationMinutes: 10,
    applicability: { kind: 'weekdays', weekdays: [1, 3, 5] },
  });
  const habitLog = await habitLogsRepository.upsert({
    habitId: habit.id,
    localDate: '2026-10-20',
    status: 'skipped',
    reason: 'Travel day',
  });
  const project = await projectsRepository.create({ name: 'Garden', goal: 'Build a small garden', goalTargetDate: '2026-12-31', status: 'active', lifeAreaId: area.id });
  const milestone = await milestonesRepository.create({ projectId: project.id, title: 'Plan complete', position: 0, targetDate: '2026-11-01' });
  let task = await tasksRepository.create({
    projectId: project.id,
    milestoneId: milestone.id,
    title: 'Prepare plan',
    status: 'todo',
    estimateMinutes: 60,
    subtasks: [{ id: 'step-1', title: 'Measure the area', completed: false }],
    description: 'Write a **plan**.',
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
  task = await tasksRepository.update(task.id, { description: 'Write a **good** plan.' });
  return { area, routineBlock, scheduleRule, habit, habitLog, project, milestone, task, taskOccurrence, timeEntry, dayReview, calendarEvent };
}

describe('IndexedDB repositories', () => {
  it('starts with empty stores and does not seed sample data', async () => {
    const database = await openDatabase();
    const transaction = database.transaction([...storeNames], 'readonly');
    const counts = await Promise.all(storeNames.map((store) => transaction.objectStore(store).count()));
    await transaction.done;
    expect(counts).toEqual(storeNames.map(() => 0));
  });

  it('supports tasks directly inside a Life Area and keeps goal links in the same area', async () => {
    const firstArea = await lifeAreasRepository.create({ name: 'Art' });
    const secondArea = await lifeAreasRepository.create({ name: 'Work' });
    const directTask = await tasksRepository.create({ title: 'Sketch a study', status: 'todo', lifeAreaId: firstArea.id });
    const goal = await projectsRepository.create({ name: 'Fan art', status: 'active', lifeAreaId: firstArea.id });
    const goalTask = await tasksRepository.create({ title: 'Choose a reference', status: 'todo', projectId: goal.id });

    expect(directTask).toMatchObject({ lifeAreaId: firstArea.id });
    expect(goalTask).toMatchObject({ projectId: goal.id, lifeAreaId: firstArea.id });
    await expect(tasksRepository.create({ title: 'Mismatched work', status: 'todo', lifeAreaId: secondArea.id, projectId: goal.id }))
      .rejects.toThrow('same Life Area');
    await expect(lifeAreasRepository.delete(firstArea.id)).rejects.toBeInstanceOf(ReferencedRecordError);
  });

  it('persists notes, protects notebook relationships, and restores them from backup', async () => {
    const notebook = await notebooksRepository.create({ name: 'Journal notes' });
    const note = await notesRepository.create({ notebookId: notebook.id, title: 'First thought', markdown: 'A **local** note.', tags: ['idea'], pinned: true });
    expect(await notesRepository.get(note.id)).toMatchObject({ title: 'First thought', markdown: 'A **local** note.', notebookId: notebook.id, pinned: true });
    await notesRepository.update(note.id, { localDate: '2026-10-26' });
    expect(await notesRepository.update(note.id, { localDate: undefined })).toMatchObject({ localDate: undefined });
    await expect(notebooksRepository.delete(notebook.id)).rejects.toThrow('notes still refers');

    const backup = await exportBackup();
    await notesRepository.delete(note.id);
    await restoreBackup(backup);
    expect(await notebooksRepository.get(notebook.id)).toMatchObject({ name: 'Journal notes' });
    expect(await notesRepository.get(note.id)).toMatchObject({ notebookId: notebook.id, tags: ['idea'] });
  });

  it('creates first-run choices together and refuses to replace an existing workspace', async () => {
    await initializeFreshWorkspace({
      lifeAreas: ['Health'],
      todayTask: { title: 'Finish one important thing', localDate: '2026-10-23' },
      independentHabits: ['Read'],
      routineBlocks: [{ name: 'Morning', startTime: '04:00', endTime: '09:00' }],
    });

    expect((await lifeAreasRepository.list()).map(({ name }) => name)).toEqual(['Health']);
    expect((await habitsRepository.list()).map(({ name, kind }) => ({ name, kind }))).toEqual([{ name: 'Read', kind: 'habit' }]);
    expect(await tasksRepository.list()).toMatchObject([{ title: 'Finish one important thing', schedule: { kind: 'once', date: '2026-10-23' } }]);
    expect(await routineBlocksRepository.list()).toMatchObject([{ name: 'Morning', startTime: '04:00', endTime: '09:00', weekdays: [0, 1, 2, 3, 4, 5, 6] }]);

    await expect(initializeFreshWorkspace({ lifeAreas: ['Replace me'], independentHabits: [], routineBlocks: [] }))
      .rejects.toThrow('data was not reported as saved');
    expect((await lifeAreasRepository.list()).map(({ name }) => name)).toEqual(['Health']);
  });

  it('rejects overlapping first-run time blocks before writing anything', async () => {
    await expect(initializeFreshWorkspace({
      lifeAreas: ['Work'],
      independentHabits: ['Walk'],
      routineBlocks: [
        { name: 'Morning', startTime: '08:00', endTime: '12:00' },
        { name: 'Afternoon', startTime: '11:30', endTime: '18:00' },
      ],
    })).rejects.toThrow('blocks overlap');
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

  it('protects historical records while task removal uses recoverable archive and trash', async () => {
    const { habit, project, task } = await createCompleteFixture();

    await expect(habitsRepository.delete(habit.id)).rejects.toBeInstanceOf(ReferencedRecordError);
    await expect(projectsRepository.delete(project.id)).rejects.toBeInstanceOf(ReferencedRecordError);
    await expect(tasksRepository.archive(task.id)).resolves.toMatchObject({ archivedAt: expect.any(String) });
    await expect(tasksRepository.restore(task.id)).resolves.toMatchObject({ archivedAt: undefined });
    expect(await tasksRepository.delete(task.id)).toBe(true);
    expect(await tasksRepository.get(task.id)).toMatchObject({ deletedAt: expect.any(String) });
    await expect(tasksRepository.restore(task.id)).resolves.toMatchObject({ deletedAt: undefined });
    expect(await timeEntriesRepository.list()).toHaveLength(1);
    expect(await habitLogsRepository.list()).toHaveLength(1);
  });

  it('supports Inbox capture, project and milestone links, checklists, estimates, and version recovery', async () => {
    const project = await projectsRepository.create({ name: 'Cover project', goal: 'Finish one cover', status: 'active', goalTargetDate: '2026-12-31' });
    const milestone = await milestonesRepository.create({ projectId: project.id, title: 'Recording draft', position: 0, targetDate: '2026-11-15' });
    const task = await tasksRepository.create({ title: 'Record a rough vocal', status: 'todo' });
    expect(task.projectId).toBeUndefined();

    await tasksRepository.update(task.id, {
      projectId: project.id,
      milestoneId: milestone.id,
      estimateMinutes: 90,
      description: '## Plan\n\n- Set up microphone\n- Record a take',
      subtasks: [{ id: 'setup', title: 'Set up microphone', completed: true }, { id: 'take', title: 'Record a take', completed: false }],
      schedule: { kind: 'interval', every: 2, unit: 'weeks', startDate: '2026-10-20', weekdays: [2, 4], endDate: '2026-12-31' },
    });
    await tasksRepository.update(task.id, { title: 'Record the vocal draft' });
    await tasksRepository.archive(task.id);
    await tasksRepository.restore(task.id);
    await tasksRepository.delete(task.id);

    const revisions = await taskRevisionsRepository.listForTask(task.id);
    expect(revisions.map(({ operation }) => operation)).toEqual(expect.arrayContaining(['edit', 'archive', 'restore', 'delete']));
    await tasksRepository.restore(task.id);
    const restored = await tasksRepository.restoreRevision(task.id, revisions.find(({ operation }) => operation === 'archive')!.id);
    expect(restored).toMatchObject({ projectId: project.id, milestoneId: milestone.id, estimateMinutes: 90, title: 'Record the vocal draft' });
    expect(restored.subtasks).toHaveLength(2);
    await expect(milestonesRepository.delete(milestone.id)).rejects.toBeInstanceOf(ReferencedRecordError);
  });

  it('resolves interval and monthly task recurrence within its date bounds', () => {
    expect(taskScheduleAppliesOn({ kind: 'interval', every: 3, unit: 'days', startDate: '2026-10-20', endDate: '2026-10-26' }, '2026-10-23')).toBe(true);
    expect(taskScheduleAppliesOn({ kind: 'interval', every: 3, unit: 'days', startDate: '2026-10-20', endDate: '2026-10-26' }, '2026-10-24')).toBe(false);
    expect(taskScheduleAppliesOn({ kind: 'interval', every: 2, unit: 'weeks', startDate: '2026-10-20', weekdays: [4] }, '2026-11-05')).toBe(true);
    expect(taskScheduleAppliesOn({ kind: 'interval', every: 2, unit: 'weeks', startDate: '2026-10-20', weekdays: [4] }, '2026-10-29')).toBe(false);
    expect(taskScheduleAppliesOn({ kind: 'monthly', days: [1, 15, 31], startDate: '2026-10-10', endDate: '2026-12-15' }, '2026-10-01')).toBe(false);
    expect(taskScheduleAppliesOn({ kind: 'monthly', days: [1, 15, 31], startDate: '2026-10-10', endDate: '2026-12-15' }, '2026-11-15')).toBe(true);
    expect(taskScheduleAppliesOn({ kind: 'monthly', days: [31] }, '2026-11-30')).toBe(false);
    expect(taskScheduleAppliesOn({ kind: 'monthly', days: [15], endDate: '2026-10-31' }, '2026-11-15')).toBe(false);
  });

  it('assigns routines only inside an active block and respects priority, event time, target duration, and non-rollover', async () => {
    const block = await routineBlocksRepository.create({ name: 'Evening', startTime: '18:00', endTime: '22:00', weekdays: [5], enabled: true, position: 0 });
    expect(findActiveRoutineBlock([block], '2026-10-23', '20:00')?.id).toBe(block.id);
    expect(findActiveRoutineBlock([block], '2026-10-23', '22:00')).toBeUndefined();
    expect(findActiveRoutineBlock([block], '2026-10-24', '20:00')).toBeUndefined();

    const protect = await habitsRepository.create({ name: 'Practice singing', kind: 'routine' });
    const keep = await habitsRepository.create({ name: 'Read', kind: 'routine' });
    const flexible = await habitsRepository.create({ name: 'Stretch', kind: 'routine' });
    const rules = await Promise.all([
      scheduleRulesRepository.create({ name: protect.name, habitId: protect.id, enabled: true, blockId: block.id, timeOfDay: '19:00', durationMinutes: 20, minimumDurationMinutes: 10, priority: 'protect', splittable: true, applicability: { kind: 'weekdays', weekdays: [5] } }),
      scheduleRulesRepository.create({ name: keep.name, habitId: keep.id, enabled: true, blockId: block.id, timeOfDay: '19:30', durationMinutes: 30, minimumDurationMinutes: 10, priority: 'keep', applicability: { kind: 'weekdays', weekdays: [5] } }),
      scheduleRulesRepository.create({ name: flexible.name, habitId: flexible.id, enabled: true, blockId: block.id, timeOfDay: '20:00', durationMinutes: 25, minimumDurationMinutes: 0, priority: 'flexible', applicability: { kind: 'weekdays', weekdays: [5] } }),
    ]);
    const planned = buildAdaptiveRoutinePlan({
      routines: [{ habit: protect, rule: rules[0]!, status: 'pending' }, { habit: keep, rule: rules[1]!, status: 'pending' }, { habit: flexible, rule: rules[2]!, status: 'pending' }],
      localDate: '2026-10-23', currentTime: '19:00', blockEndTime: '20:00',
      events: [{ id: 'event', title: 'Meetup', localDate: '2026-10-23', startTime: '19:15', endTime: '19:45', createdAt: timestamp, updatedAt: timestamp }],
    });
    expect(planned.find(({ routineId }) => routineId === protect.id)).toMatchObject({ outcome: 'scheduled', allocatedMinutes: 20 });
    expect(planned.find(({ routineId }) => routineId === keep.id)?.allocatedMinutes).toBeLessThanOrEqual(30);
    expect(planned.find(({ routineId }) => routineId === flexible.id)?.allocatedMinutes).toBeLessThanOrEqual(25);
    expect(planned.every(({ allocatedMinutes, targetMinutes }) => allocatedMinutes <= targetMinutes)).toBe(true);
    expect(planned.flatMap(({ segments }) => segments).every(({ startMinute, endMinute }) => !(startMinute < 19 * 60 + 45 && endMinute > 19 * 60 + 15))).toBe(true);

    const keepRoutine = { ...keep };
    const keepRule = { ...rules[1]!, durationMinutes: 30, minimumDurationMinutes: 20, splittable: true };
    const belowMinimum = buildAdaptiveRoutinePlan({ routines: [{ habit: keepRoutine, rule: keepRule, status: 'pending' }], localDate: '2026-10-23', currentTime: '10:00', blockEndTime: '10:30', events: [{ id: 'busy', title: 'Appointment', localDate: '2026-10-23', startTime: '10:00', endTime: '10:12', createdAt: timestamp, updatedAt: timestamp }] });
    expect(belowMinimum[0]).toMatchObject({ allocatedMinutes: 0, outcome: 'does_not_fit' });
  });

  it('assigns only routines that fit completely inside a block and leaves existing logs unchanged', async () => {
    const morning = await routineBlocksRepository.create({ name: 'Morning', startTime: '04:00', endTime: '09:00', weekdays: [0, 1, 2, 3, 4, 5, 6], enabled: true, position: 0 });
    const weeklyReview = await routineBlocksRepository.create({ name: 'Weekly Review', startTime: '08:45', endTime: '14:00', weekdays: [6], enabled: true, position: 1, override: true });
    const admin = await habitsRepository.create({ name: 'PKBM admin', kind: 'routine' });
    const review = await habitsRepository.create({ name: 'Weekly review', kind: 'routine' });
    const adminRule = await scheduleRulesRepository.create({ name: admin.name, habitId: admin.id, enabled: true, timeOfDay: '07:15', durationMinutes: 90, applicability: { kind: 'weekdays', weekdays: [0, 1, 2, 3, 4, 5] } });
    const reviewRule = await scheduleRulesRepository.create({ name: review.name, habitId: review.id, enabled: true, timeOfDay: '08:45', durationMinutes: 315, applicability: { kind: 'weekdays', weekdays: [6] } });
    const priorLog = await habitLogsRepository.upsert({ habitId: admin.id, localDate: '2026-10-23', status: 'completed' });

    expect(findCompatibleRoutineBlock(adminRule, [morning])?.id).toBe(morning.id);
    expect(findCompatibleRoutineBlock(reviewRule, [morning])).toBeUndefined();
    expect(findCompatibleRoutineBlock(reviewRule, [morning, weeklyReview])?.id).toBe(weeklyReview.id);
    expect(await assignCompatibleRoutineRulesToBlocks()).toBe(2);
    expect(await scheduleRulesRepository.get(adminRule.id)).toMatchObject({ blockId: morning.id });
    expect(await scheduleRulesRepository.get(reviewRule.id)).toMatchObject({ blockId: weeklyReview.id });
    expect(await habitLogsRepository.get(priorLog.id)).toEqual(priorLog);
  });

  it('keeps adaptive routines in their configured order while maximizing protected time first', async () => {
    const earlier = await habitsRepository.create({ name: 'Earlier keep routine', kind: 'routine' });
    const protectedRoutine = await habitsRepository.create({ name: 'Later protected routine', kind: 'routine' });
    const flexible = await habitsRepository.create({ name: 'Flexible routine', kind: 'routine' });
    const [earlierRule, protectedRule, flexibleRule] = await Promise.all([
      scheduleRulesRepository.create({ name: earlier.name, habitId: earlier.id, enabled: true, timeOfDay: '18:10', durationMinutes: 30, minimumDurationMinutes: 10, priority: 'keep', applicability: { kind: 'weekdays', weekdays: [5] } }),
      scheduleRulesRepository.create({ name: protectedRoutine.name, habitId: protectedRoutine.id, enabled: true, timeOfDay: '18:30', durationMinutes: 30, minimumDurationMinutes: 10, priority: 'protect', applicability: { kind: 'weekdays', weekdays: [5] } }),
      scheduleRulesRepository.create({ name: flexible.name, habitId: flexible.id, enabled: true, timeOfDay: '18:45', durationMinutes: 20, minimumDurationMinutes: 0, priority: 'flexible', applicability: { kind: 'weekdays', weekdays: [5] } }),
    ]);

    const plan = buildAdaptiveRoutinePlan({
      routines: [
        { habit: protectedRoutine, rule: protectedRule!, status: 'pending' },
        { habit: flexible, rule: flexibleRule!, status: 'pending' },
        { habit: earlier, rule: earlierRule!, status: 'pending' },
      ],
      localDate: '2026-10-23', currentTime: '18:00', blockEndTime: '18:55',
    });

    expect(plan.map(({ routineId }) => routineId)).toEqual([earlier.id, protectedRoutine.id, flexible.id]);
    expect(plan.find(({ routineId }) => routineId === protectedRoutine.id)).toMatchObject({ allocatedMinutes: 30, outcome: 'scheduled', segments: [{ startMinute: 18 * 60 + 25, endMinute: 18 * 60 + 55 }] });
    expect(plan.find(({ routineId }) => routineId === earlier.id)).toMatchObject({ allocatedMinutes: 25, outcome: 'shortened', segments: [{ startMinute: 18 * 60, endMinute: 18 * 60 + 25 }] });
    expect(plan.find(({ routineId }) => routineId === flexible.id)).toMatchObject({ allocatedMinutes: 0, outcome: 'does_not_fit' });
  });

  it('prevents overlapping routine blocks and keeps blocks referenced by schedule rules', async () => {
    const first = await routineBlocksRepository.create({ name: 'Block A', startTime: '18:00', endTime: '20:00', weekdays: [1, 3], enabled: true, position: 0 });
    await expect(routineBlocksRepository.create({ name: 'Block B', startTime: '19:30', endTime: '21:00', weekdays: [3], enabled: true, position: 1 })).rejects.toBeInstanceOf(RoutineBlockOverlapError);
    const override = await routineBlocksRepository.create({ name: 'Special block', startTime: '19:30', endTime: '21:00', weekdays: [3], enabled: true, position: 2, override: true });
    await expect(routineBlocksRepository.create({ name: 'Another special block', startTime: '20:00', endTime: '22:00', weekdays: [3], enabled: true, position: 3, override: true })).rejects.toBeInstanceOf(RoutineBlockOverlapError);
    const routine = await habitsRepository.create({ name: 'Practice', kind: 'routine' });
    await scheduleRulesRepository.create({ name: routine.name, habitId: routine.id, blockId: first.id, enabled: true, applicability: { kind: 'weekdays', weekdays: [3] } });
    expect(override.override).toBe(true);
    await expect(routineBlocksRepository.delete(first.id)).rejects.toBeInstanceOf(ReferencedRecordError);
  });

  it('gives a special active block priority over the regular window it overlaps', async () => {
    const blocks = [
      { id: 'morning', name: 'Morning', startTime: '04:00', endTime: '09:00', weekdays: [6], enabled: true, position: 0 },
      { id: 'afternoon', name: 'Afternoon', startTime: '09:00', endTime: '18:00', weekdays: [6], enabled: true, position: 1 },
      { id: 'review', name: 'Weekly Review', startTime: '08:45', endTime: '14:00', weekdays: [6], enabled: true, position: 2, override: true },
    ];
    expect(findActiveRoutineBlock(blocks, '2026-10-24', '08:30')?.id).toBe('morning');
    expect(findActiveRoutineBlock(blocks, '2026-10-24', '10:00')?.id).toBe('review');
    expect(findActiveRoutineBlock(blocks, '2026-10-24', '14:00')?.id).toBe('afternoon');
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
    expect(restored.entities.routineBlocks).toEqual([fixture.routineBlock]);
    expect(restored.entities.lifeAreas).toEqual([fixture.area]);
    expect(restored.entities.habits).toEqual([fixture.habit]);
    expect(restored.entities.habitLogs).toEqual([fixture.habitLog]);
    expect(restored.entities.projects).toEqual([fixture.project]);
    expect(restored.entities.milestones).toEqual([fixture.milestone]);
    expect(restored.entities.tasks).toEqual([fixture.task]);
    expect(restored.entities.taskOccurrences).toEqual([fixture.taskOccurrence]);
    expect(restored.entities.timeEntries).toEqual([fixture.timeEntry]);
    expect(restored.entities.activeTimers).toEqual([timer]);
    expect(restored.entities.dayReviews).toEqual([fixture.dayReview]);
    expect(restored.entities.calendarEvents).toEqual([fixture.calendarEvent]);
    expect(restored.entities.taskRevisions).toHaveLength(1);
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
  it('saves one journal reflection without changing routine check-ins or their reasons', async () => {
    const habit = await habitsRepository.create({ name: 'Stretch', kind: 'routine' });
    await habitLogsRepository.upsert({ habitId: habit.id, localDate: '2026-10-21', status: 'skipped', reason: 'Unexpected plans' });
    await dayReviewsRepository.finishDay({
      localDate: '2026-10-21',
      reflection: 'Old reflection',
      missedActivities: [{ habitId: habit.id, activity: habit.name, reason: 'Unexpected plans' }],
    });

    const review = await dayReviewsRepository.saveReflection({
      localDate: '2026-10-21', reflection: 'A short note about my day.', mood: 'good', finishReason: 'bedtime',
    });

    expect(review).toMatchObject({
      reflection: 'A short note about my day.', mood: 'good', finishReason: 'bedtime',
      missedActivities: [{ habitId: habit.id, reason: 'Unexpected plans' }],
    });
    expect(await habitLogsRepository.list()).toMatchObject([{ habitId: habit.id, localDate: '2026-10-21', status: 'skipped', reason: 'Unexpected plans' }]);
  });

  it('can clear an optional mood while retaining existing history', async () => {
    await dayReviewsRepository.finishDay({ localDate: '2026-10-21', reflection: 'Keep this', missedActivities: [] });
    await dayReviewsRepository.saveReflection({ localDate: '2026-10-21', reflection: 'Updated', mood: 'good' });
    const cleared = await dayReviewsRepository.saveReflection({ localDate: '2026-10-21', reflection: 'Updated', mood: null });
    expect(cleared.reflection).toBe('Updated');
    expect(cleared.mood).toBeUndefined();
  });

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
  it('adds direct Life Area task links and sync state through version 13 without changing existing records', async () => {
    const name = 'softly-forward-migration-v10-notes';
    await deleteDatabase(name);
    const task: EntityByStore['tasks'] = { id: 'kept-task', title: 'Keep my work', status: 'todo', createdAt: timestamp, updatedAt: timestamp };
    const versionTen = await openDB(name, 10, {
      upgrade(database) { database.createObjectStore('tasks', { keyPath: 'id' }); },
    });
    await versionTen.put('tasks', task);
    versionTen.close();

    const upgraded = await openDatabase(name);
    expect(upgraded.version).toBe(13);
    expect(await upgraded.get('tasks', task.id)).toEqual(task);
    expect(upgraded.objectStoreNames.contains('notebooks')).toBe(true);
    expect(upgraded.objectStoreNames.contains('notes')).toBe(true);
    expect(upgraded.transaction('notes').store.indexNames.contains('by-notebookId')).toBe(true);
    expect(upgraded.transaction('tasks').store.indexNames.contains('by-lifeAreaId')).toBe(true);
    await closeDatabase(name);
    await deleteDatabase(name);
  });

  it('upgrades a version 9 native database while preserving its projects and tasks', async () => {
    const name = 'softly-forward-migration-v9-preserves-records';
    await deleteDatabase(name);
    const legacyProject: EntityByStore['projects'] = { id: 'project-v9', name: 'Legacy project', status: 'active', createdAt: timestamp, updatedAt: timestamp };
    const legacyTask: EntityByStore['tasks'] = { id: 'task-v9', projectId: legacyProject.id, title: 'Legacy task', status: 'todo', createdAt: timestamp, updatedAt: timestamp };
    const versionNine = await openDB(name, 9, {
      upgrade(database, oldVersion, _newVersion, transaction) {
        if (oldVersion < 1) for (const store of ['scheduleRules', 'habits', 'habitLogs', 'projects', 'tasks', 'timeEntries', 'dayReviews'] as const) database.createObjectStore(store, { keyPath: 'id' });
        if (oldVersion < 2) {
          transaction.objectStore('habitLogs').createIndex('by-habit-date', ['habitId', 'localDate'], { unique: true });
          transaction.objectStore('habitLogs').createIndex('by-habitId', 'habitId');
          transaction.objectStore('tasks').createIndex('by-projectId', 'projectId');
          transaction.objectStore('timeEntries').createIndex('by-taskId', 'taskId');
          transaction.objectStore('dayReviews').createIndex('by-localDate', 'localDate', { unique: true });
        }
        if (oldVersion < 3) transaction.objectStore('scheduleRules').createIndex('by-habitId', 'habitId', { unique: true });
        if (oldVersion < 4) {
          database.createObjectStore('lifeAreas', { keyPath: 'id' });
          const occurrences = database.createObjectStore('taskOccurrences', { keyPath: 'id' });
          occurrences.createIndex('by-task-date', ['taskId', 'localDate'], { unique: true });
          occurrences.createIndex('by-taskId', 'taskId');
        }
        if (oldVersion < 6) {
          const events = database.createObjectStore('calendarEvents', { keyPath: 'id' });
          events.createIndex('by-localDate', 'localDate');
        }
        if (oldVersion < 9) {
          const timers = database.createObjectStore('activeTimers', { keyPath: 'id' });
          timers.createIndex('by-taskId', 'taskId', { unique: true });
        }
      },
    });
    await versionNine.put('projects', legacyProject);
    await versionNine.put('tasks', legacyTask);
    versionNine.close();

    const upgraded = await openDatabase(name);
    expect(await upgraded.get('projects', legacyProject.id)).toEqual(legacyProject);
    expect(await upgraded.get('tasks', legacyTask.id)).toEqual(legacyTask);
    expect(upgraded.objectStoreNames.contains('routineBlocks')).toBe(true);
    expect(upgraded.objectStoreNames.contains('milestones')).toBe(true);
    expect(upgraded.objectStoreNames.contains('taskRevisions')).toBe(true);
    expect(upgraded.transaction('tasks').store.indexNames.contains('by-milestoneId')).toBe(true);
    await closeDatabase(name);
    await deleteDatabase(name);
  });

  it('upgrades a version 1 database while preserving existing records', async () => {
    const name = 'softly-forward-migration-preserves-records';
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
    const name = 'softly-forward-migration-v3-preserves-records';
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
