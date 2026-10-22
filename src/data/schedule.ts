import { localDateSchema, type Habit, type ScheduleRule, type Task, type TaskOccurrence, type TaskSchedule } from './domain';

export function localDateOrdinal(value: string): number {
  const parsed = localDateSchema.parse(value);
  const [year, month, day] = parsed.split('-').map(Number) as [number, number, number];
  const previousYear = year - 1;
  const daysBeforeYear = previousYear * 365
    + Math.floor(previousYear / 4)
    - Math.floor(previousYear / 100)
    + Math.floor(previousYear / 400);
  const monthLengths = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const daysBeforeMonth = monthLengths.slice(0, month - 1).reduce((total, length) => total + length, 0);
  return daysBeforeYear + daysBeforeMonth + day - 1;
}

export function taskScheduleAppliesOn(schedule: TaskSchedule | undefined, localDate: string): boolean {
  localDateSchema.parse(localDate);
  if (!schedule) return false;
  if (schedule.kind === 'once') return schedule.date === localDate;
  const weekday = (localDateOrdinal(localDate) + 1) % 7;
  return schedule.weekdays.includes(weekday);
}

export type ScheduledTask = { task: Task; occurrence?: TaskOccurrence };

export function resolveScheduledTasks(
  tasks: readonly Task[],
  occurrences: readonly TaskOccurrence[],
  localDate: string,
): ScheduledTask[] {
  const occurrenceByTask = new Map(
    occurrences.filter((entry) => entry.localDate === localDate).map((entry) => [entry.taskId, entry]),
  );
  const seen = new Set<string>();
  return tasks
    .filter((task) => task.status !== 'done' && task.status !== 'cancelled' && taskScheduleAppliesOn(task.schedule, localDate))
    .filter((task) => {
      if (seen.has(task.id)) return false;
      seen.add(task.id);
      return true;
    })
    .map((task) => ({ task, occurrence: occurrenceByTask.get(task.id) }))
    .sort((left, right) => (left.task.timeOfDay ?? '99:99').localeCompare(right.task.timeOfDay ?? '99:99')
      || left.task.title.localeCompare(right.task.title));
}

export type PlannedTimeBlock = {
  id: string;
  label: string;
  timeOfDay?: string;
  durationMinutes?: number;
};

export function findTimeConflicts(items: readonly PlannedTimeBlock[]): Array<[PlannedTimeBlock, PlannedTimeBlock]> {
  const timed = items.filter((item): item is PlannedTimeBlock & { timeOfDay: string } => Boolean(item.timeOfDay));
  const conflicts: Array<[PlannedTimeBlock, PlannedTimeBlock]> = [];
  for (let leftIndex = 0; leftIndex < timed.length; leftIndex += 1) {
    const left = timed[leftIndex]!;
    const leftStart = Number(left.timeOfDay.slice(0, 2)) * 60 + Number(left.timeOfDay.slice(3, 5));
    const leftEnd = leftStart + (left.durationMinutes ?? 30);
    for (let rightIndex = leftIndex + 1; rightIndex < timed.length; rightIndex += 1) {
      const right = timed[rightIndex]!;
      const rightStart = Number(right.timeOfDay.slice(0, 2)) * 60 + Number(right.timeOfDay.slice(3, 5));
      const rightEnd = rightStart + (right.durationMinutes ?? 30);
      if (leftStart < rightEnd && rightStart < leftEnd) conflicts.push([left, right]);
    }
  }
  return conflicts;
}

export function scheduleRuleAppliesOn(rule: ScheduleRule, localDate: string): boolean {
  localDateSchema.parse(localDate);
  if (!rule.enabled || !rule.habitId) return false;

  if (rule.applicability.kind === 'weekdays') {
    // 0001-01-01 was a Monday; this keeps weekday math on calendar-date parts.
    const weekday = (localDateOrdinal(localDate) + 1) % 7;
    return rule.applicability.weekdays.includes(weekday);
  }

  if (rule.applicability.kind === 'dates') return rule.applicability.dates.includes(localDate);

  const offset = localDateOrdinal(localDate) - localDateOrdinal(rule.applicability.startsOn);
  return offset >= 0
    && rule.applicability.activeDayOffsets.includes(offset % rule.applicability.cycleLengthDays);
}

export type ScheduledHabit = { rule: ScheduleRule; habit: Habit };

export function resolveScheduledHabits(
  rules: readonly ScheduleRule[],
  habits: readonly Habit[],
  localDate: string,
): ScheduledHabit[] {
  const habitsById = new Map(habits.map((habit) => [habit.id, habit]));
  return rules
    .filter((rule) => scheduleRuleAppliesOn(rule, localDate))
    .flatMap((rule) => {
      const habit = rule.habitId ? habitsById.get(rule.habitId) : undefined;
      return habit ? [{ rule, habit }] : [];
    })
    .sort((left, right) => (left.rule.timeOfDay ?? '99:99').localeCompare(right.rule.timeOfDay ?? '99:99')
      || left.habit.name.localeCompare(right.habit.name));
}
