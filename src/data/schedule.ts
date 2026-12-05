import { localDateSchema, type CalendarEvent, type EntityByStore, type Habit, type ScheduleRule, type Task, type TaskOccurrence, type TaskSchedule } from './domain';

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
  if (schedule.startDate && localDate < schedule.startDate) return false;
  if (schedule.endDate && localDate > schedule.endDate) return false;
  if (schedule.kind === 'weekdays') return schedule.weekdays.includes(weekday);
  if (schedule.kind === 'interval') {
    if (localDate < schedule.startDate) return false;
    const offset = localDateOrdinal(localDate) - localDateOrdinal(schedule.startDate);
    if (schedule.unit === 'days') return offset % schedule.every === 0;
    const weekStart = localDateOrdinal(localDate) - weekday;
    const anchorWeekStart = localDateOrdinal(schedule.startDate) - ((localDateOrdinal(schedule.startDate) + 1) % 7);
    const weekIndex = Math.floor((weekStart - anchorWeekStart) / 7);
    const selectedWeekdays = schedule.weekdays ?? [((localDateOrdinal(schedule.startDate) + 1) % 7)];
    return weekIndex % schedule.every === 0 && selectedWeekdays.includes(weekday);
  }
  const [year, month, day] = localDate.split('-').map(Number) as [number, number, number];
  return schedule.days.includes(day) && localDate >= (schedule.startDate ?? `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`);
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
    .filter((task) => !task.archivedAt && !task.deletedAt && task.status !== 'cancelled' && task.status !== 'done'
      && taskScheduleAppliesOn(task.schedule, localDate))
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

export function localWeekday(localDate: string): number {
  return (localDateOrdinal(localDate) + 1) % 7;
}

export function clockMinutes(value: string): number {
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
}

export function scheduleRuleWeekdays(rule: ScheduleRule): Set<number> {
  if (rule.applicability.kind === 'weekdays') return new Set(rule.applicability.weekdays);
  if (rule.applicability.kind === 'dates') return new Set(rule.applicability.dates.map(localWeekday));

  const startWeekday = localWeekday(rule.applicability.startsOn);
  const cycleCount = 7 / gcd(7, rule.applicability.cycleLengthDays);
  const weekdays = new Set<number>();
  for (let cycle = 0; cycle < cycleCount; cycle += 1) {
    for (const offset of rule.applicability.activeDayOffsets) {
      weekdays.add((startWeekday + cycle * rule.applicability.cycleLengthDays + offset) % 7);
    }
  }
  return weekdays;
}

function gcd(left: number, right: number): number {
  let a = left;
  let b = right;
  while (b !== 0) [a, b] = [b, a % b];
  return a;
}

export function findCompatibleRoutineBlock(
  rule: ScheduleRule,
  blocks: readonly EntityByStore['routineBlocks'][],
): EntityByStore['routineBlocks'] | undefined {
  if (!rule.enabled || !rule.habitId || !rule.timeOfDay) return undefined;
  const start = clockMinutes(rule.timeOfDay);
  const end = start + (rule.durationMinutes ?? 0);
  const applicableDays = scheduleRuleWeekdays(rule);
  return [...blocks]
    .filter((block) => block.enabled
      && start >= clockMinutes(block.startTime)
      && start < clockMinutes(block.endTime)
      && end <= clockMinutes(block.endTime)
      && [...applicableDays].every((day) => block.weekdays.includes(day)))
    .sort((left, right) => Number(Boolean(right.override)) - Number(Boolean(left.override)) || left.position - right.position)[0];
}

export type MinuteInterval = { startMinute: number; endMinute: number };
export type AdaptiveRoutine = { habit: Habit; rule: ScheduleRule; status: 'pending' | 'completed' | 'skipped' };
export type AdaptiveRoutineAllocation = {
  routineId: string;
  title: string;
  priority: 'protect' | 'keep' | 'flexible';
  targetMinutes: number;
  allocatedMinutes: number;
  segments: MinuteInterval[];
  outcome: 'scheduled' | 'shortened' | 'completed' | 'skipped' | 'does_not_fit';
};

export function findActiveRoutineBlock<T extends { enabled: boolean; weekdays: number[]; startTime: string; endTime: string; position: number; override?: boolean }>(
  blocks: readonly T[],
  localDate: string,
  currentTime: string,
): T | undefined {
  const now = clockMinutes(currentTime);
  return [...blocks]
    .filter((block) => block.enabled && block.weekdays.includes(localWeekday(localDate))
      && clockMinutes(block.startTime) <= now && now < clockMinutes(block.endTime))
    .sort((left, right) => Number(Boolean(right.override)) - Number(Boolean(left.override))
      || clockMinutes(right.startTime) - clockMinutes(left.startTime)
      || left.position - right.position)[0];
}

function subtractIntervals(window: MinuteInterval, busy: readonly MinuteInterval[]): MinuteInterval[] {
  let free = [window];
  for (const occupied of [...busy].sort((left, right) => left.startMinute - right.startMinute)) {
    free = free.flatMap((segment) => {
      if (occupied.endMinute <= segment.startMinute || occupied.startMinute >= segment.endMinute) return [segment];
      const parts: MinuteInterval[] = [];
      if (occupied.startMinute > segment.startMinute) parts.push({ startMinute: segment.startMinute, endMinute: occupied.startMinute });
      if (occupied.endMinute < segment.endMinute) parts.push({ startMinute: occupied.endMinute, endMinute: segment.endMinute });
      return parts;
    });
  }
  return free;
}

function eventBusyIntervals(events: readonly CalendarEvent[], localDate: string): MinuteInterval[] {
  return events.flatMap((event): MinuteInterval[] => {
    const endDate = event.endLocalDate ?? event.localDate;
    if (localDate < event.localDate || localDate > endDate) return [];
    if (!event.startTime) return [{ startMinute: 0, endMinute: 1440 }];
    const startMinute = event.localDate < localDate ? 0 : clockMinutes(event.startTime);
    const endMinute = endDate > localDate || event.localDate < localDate
      ? 1440
      : event.endTime
        ? clockMinutes(event.endTime)
        : Math.min(1440, startMinute + 60);
    return [{ startMinute, endMinute }];
  });
}

function allocateFromFree(free: MinuteInterval[], minutes: number, splittable: boolean): MinuteInterval[] | undefined {
  if (minutes <= 0) return [];
  const next = free.map((interval) => ({ ...interval }));
  if (!splittable) {
    const index = next.findIndex((interval) => interval.endMinute - interval.startMinute >= minutes);
    if (index < 0) return undefined;
    const segment = next[index]!;
    const allocation = { startMinute: segment.startMinute, endMinute: segment.startMinute + minutes };
    segment.startMinute += minutes;
    if (segment.startMinute >= segment.endMinute) next.splice(index, 1);
    free.splice(0, free.length, ...next);
    return [allocation];
  }
  let remaining = minutes;
  const allocations: MinuteInterval[] = [];
  for (const interval of next) {
    if (remaining <= 0) break;
    const amount = Math.min(remaining, interval.endMinute - interval.startMinute);
    if (amount > 0) {
      allocations.push({ startMinute: interval.startMinute, endMinute: interval.startMinute + amount });
      interval.startMinute += amount;
      remaining -= amount;
    }
  }
  if (remaining > 0) return undefined;
  free.splice(0, free.length, ...next.filter((interval) => interval.startMinute < interval.endMinute));
  return allocations;
}

export function buildAdaptiveRoutinePlan(input: {
  routines: readonly AdaptiveRoutine[];
  localDate: string;
  currentTime: string;
  blockEndTime: string;
  events?: readonly CalendarEvent[];
}): AdaptiveRoutineAllocation[] {
  const start = clockMinutes(input.currentTime);
  const end = clockMinutes(input.blockEndTime);
  if (end <= start) return input.routines.map(({ habit, rule, status }) => ({
    routineId: habit.id,
    title: habit.name,
    priority: rule.priority ?? 'keep',
    targetMinutes: rule.durationMinutes ?? 30,
    allocatedMinutes: 0,
    segments: [],
    outcome: status === 'completed' ? 'completed' : status === 'skipped' ? 'skipped' : 'does_not_fit',
  }));

  const pending = input.routines.filter(({ status }) => status === 'pending').map(({ habit, rule }) => ({
    habit,
    rule,
    priority: rule.priority ?? 'keep' as const,
    target: rule.durationMinutes ?? 30,
    // Protect routines keep their full duration when no explicit minimum is set.
    // Once a minimum is configured, priority controls extra time, not ordering.
    minimum: rule.minimumDurationMinutes ?? (rule.priority === 'protect' ? rule.durationMinutes ?? 30 : 0),
    splittable: rule.splittable ?? false,
  })).sort((left, right) => {
    return (left.rule.timeOfDay ?? '99:99').localeCompare(right.rule.timeOfDay ?? '99:99')
      || left.habit.name.localeCompare(right.habit.name);
  });

  const priorityOrder: Record<AdaptiveRoutineAllocation['priority'], number> = { protect: 0, keep: 1, flexible: 2 };
  const baseFree = subtractIntervals({ startMinute: start, endMinute: end }, eventBusyIntervals(input.events ?? [], input.localDate));
  const totalCapacity = baseFree.reduce((total, interval) => total + interval.endMinute - interval.startMinute, 0);
  const selected = new Set<string>();
  const durations = new Map<string, number>();
  const placeInOrder = (requested: ReadonlyMap<string, number>): Map<string, MinuteInterval[]> | undefined => {
    const remaining = baseFree.map((interval) => ({ ...interval }));
    const segments = new Map<string, MinuteInterval[]>();
    for (const item of pending) {
      const duration = requested.get(item.habit.id) ?? 0;
      if (!duration) continue;
      const allocation = allocateFromFree(remaining, duration, item.splittable);
      if (!allocation) return undefined;
      segments.set(item.habit.id, allocation);
    }
    return segments;
  };

  // First admit each routine's minimum in priority order. The final placement is
  // still chronological, so a protected routine later in the block never jumps
  // ahead of an earlier activity in the user's routine.
  for (const item of [...pending].sort((left, right) => priorityOrder[left.priority] - priorityOrder[right.priority]
    || (left.rule.timeOfDay ?? '99:99').localeCompare(right.rule.timeOfDay ?? '99:99')
    || left.habit.name.localeCompare(right.habit.name))) {
    const required = Math.min(item.target, item.minimum);
    const proposed = new Map(durations);
    proposed.set(item.habit.id, required);
    if (placeInOrder(proposed)) {
      selected.add(item.habit.id);
      durations.set(item.habit.id, required);
    }
  }

  // Give spare minutes to higher-priority routines first. Test durations against
  // the complete chronological plan so events and non-splittable routines remain
  // valid as earlier items grow.
  for (const item of [...pending].sort((left, right) => priorityOrder[left.priority] - priorityOrder[right.priority]
    || (left.rule.timeOfDay ?? '99:99').localeCompare(right.rule.timeOfDay ?? '99:99')
    || left.habit.name.localeCompare(right.habit.name))) {
    if (!selected.has(item.habit.id)) continue;
    const current = durations.get(item.habit.id) ?? 0;
    let alreadyAllocated = 0;
    for (const duration of durations.values()) alreadyAllocated += duration;
    const maxPossible = Math.min(item.target, current + Math.max(0, totalCapacity - alreadyAllocated));
    let low = current;
    let high = maxPossible;
    while (low < high) {
      const next = Math.ceil((low + high) / 2);
      const proposed = new Map(durations);
      proposed.set(item.habit.id, next);
      if (placeInOrder(proposed)) low = next;
      else high = next - 1;
    }
    durations.set(item.habit.id, low);
  }

  const placed = placeInOrder(durations) ?? new Map<string, MinuteInterval[]>();
  const allocations: AdaptiveRoutineAllocation[] = pending.map(({ habit, priority, target }) => {
    const allocated = durations.get(habit.id) ?? 0;
    return {
      routineId: habit.id,
      title: habit.name,
      priority,
      targetMinutes: target,
      allocatedMinutes: allocated,
      segments: placed.get(habit.id) ?? [],
      outcome: target === 0 && selected.has(habit.id) ? 'scheduled' as const
        : allocated === 0 ? 'does_not_fit' as const
          : allocated < target ? 'shortened' as const : 'scheduled' as const,
    };
  });
  for (const routine of input.routines.filter(({ status }) => status !== 'pending')) {
    allocations.push({
      routineId: routine.habit.id,
      title: routine.habit.name,
      priority: routine.rule.priority ?? 'keep',
      targetMinutes: routine.rule.durationMinutes ?? 30,
      allocatedMinutes: 0,
      segments: [],
      outcome: routine.status === 'completed' ? 'completed' : routine.status === 'skipped' ? 'skipped' : 'does_not_fit',
    });
  }
  return allocations.sort((left, right) => (left.segments[0]?.startMinute ?? 1441) - (right.segments[0]?.startMinute ?? 1441)
    || left.title.localeCompare(right.title));
}
