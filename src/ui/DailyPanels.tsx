import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { DayReview, Habit, HabitLogStatus, Project, ScheduleRule, Task, TaskOccurrence } from '../data/domain';
import type { CalendarEvent } from '../data/domain';
import { buildAdaptiveRoutinePlan, clockMinutes, findActiveRoutineBlock, findTimeConflicts, localWeekday, resolveScheduledHabits, resolveScheduledTasks, type AdaptiveRoutineAllocation } from '../data/schedule';
import { TimeSelect } from './TimeSelect';
import { AppIcon } from './AppIcon';
import { playSoundCue } from './soundCues';
import { refreshAppReminders } from '../native/platform';
import { habitCollectionChangedEvent, habitLogChangedEvent } from './QuickHabitAccess';
import {
  dayReviewsRepository,
  calendarEventsRepository,
  assignCompatibleRoutineRulesToBlocks,
  habitLogsRepository,
  habitsRepository,
  lifeAreasRepository,
  projectsRepository,
  routineBlocksRepository,
  scheduleRulesRepository,
  taskOccurrencesRepository,
  tasksRepository,
  timeEntriesRepository,
} from '../data/repositories';

export type FinishReason = 'all_complete' | 'bedtime' | 'manual';

export type DailyPanelProps = {
  localDate: string;
  onDateChange: (date: string) => void;
  onError: (error: unknown) => void;
  onNotice: (message: string) => void;
};

const weekdayLabels = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function localDateToday(): string {
  const date = new Date();
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function formatDate(localDate: string): string {
  const [year, month, day] = localDate.split('-').map(Number);
  const date = new Date(0);
  date.setFullYear(year!, month! - 1, day!);
  date.setHours(12, 0, 0, 0);
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(date);
}

function localTimeOf(timestamp: string): string {
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return hours ? `${hours} hr${remainder ? ` ${remainder} min` : ''}` : `${remainder} min`;
}

function formatClockMinute(value: number): string {
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

function happenedAfterSchedule(scheduledTime: string | undefined, completedAt: string | undefined, durationMinutes: number): boolean {
  if (!scheduledTime || !completedAt) return false;
  const startMinute = clockMinutes(scheduledTime);
  const plannedEndMinute = startMinute + Math.max(0, durationMinutes);
  let completedMinute = clockMinutes(localTimeOf(completedAt));
  if (plannedEndMinute >= 1440 && completedMinute < startMinute) completedMinute += 1440;
  return completedMinute > plannedEndMinute;
}

function calendarEventTime(event: CalendarEvent, localDate: string): string {
  const endDate = event.endLocalDate ?? event.localDate;
  if (localDate > event.localDate) return event.endTime ? `Continues · until ${event.endTime}` : 'Continues';
  if (!event.startTime) return endDate > event.localDate ? 'All day · multi-day' : 'All day';
  const time = event.endTime ? `${event.startTime}–${event.endTime}` : event.startTime;
  return endDate > event.localDate ? `${time} · ends ${new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(`${endDate}T12:00:00`))}` : time;
}

function DatePicker({ localDate, onDateChange }: Pick<DailyPanelProps, 'localDate' | 'onDateChange'>) {
  return (
    <label className="date-picker">Choose a day
      <input aria-label="Choose a day" type="date" value={localDate} onChange={(event) => { if (event.target.value) onDateChange(event.target.value); }} />
    </label>
  );
}

type TodaySpotlightItem =
  | { kind: 'task'; id: string; title: string; intervals: Array<{ startMinute: number; endMinute: number }>; task: Task; occurrence?: TaskOccurrence }
  | { kind: 'routine'; id: string; title: string; intervals: Array<{ startMinute: number; endMinute: number }>; habit: Habit; rule: ScheduleRule; status?: HabitLogStatus; allocation?: AdaptiveRoutineAllocation }
  | { kind: 'event'; id: string; title: string; intervals: Array<{ startMinute: number; endMinute: number }>; event: CalendarEvent; allDay: boolean };

function itemStartMinute(item: TodaySpotlightItem): number {
  return item.intervals[0]?.startMinute ?? Number.MAX_SAFE_INTEGER;
}

function itemIsPending(item: TodaySpotlightItem): boolean {
  if (item.kind === 'event') return true;
  if (item.kind === 'task') return item.occurrence?.status !== 'completed' && item.occurrence?.status !== 'skipped';
  return item.status !== 'completed' && item.status !== 'skipped';
}

function itemIsActive(item: TodaySpotlightItem, minute: number): boolean {
  return item.intervals.some(({ startMinute, endMinute }) => startMinute <= minute && minute < endMinute);
}

function itemIsAllDay(item: TodaySpotlightItem): boolean {
  return item.kind === 'event' && item.allDay;
}

function itemHasNoBlockTime(item: TodaySpotlightItem): boolean {
  return item.kind === 'routine' && item.allocation?.outcome === 'does_not_fit';
}

function itemUsesAdaptiveBlock(item: TodaySpotlightItem): boolean {
  return item.kind === 'routine' && item.allocation !== undefined;
}

function itemNextStartMinute(item: TodaySpotlightItem, minute: number): number | undefined {
  return item.intervals.find(({ startMinute }) => startMinute > minute)?.startMinute;
}

function itemIsOverdue(item: TodaySpotlightItem, minute: number): boolean {
  return item.kind !== 'event' && item.intervals.length > 0
    && item.intervals.every(({ endMinute }) => endMinute <= minute);
}

function itemKindLabel(item: TodaySpotlightItem): string {
  return item.kind === 'task' ? item.intervals.length ? 'Scheduled task' : 'Task' : item.kind === 'routine' ? 'Routine' : 'Agenda';
}

function itemEstimatedMinutes(item: TodaySpotlightItem): number | undefined {
  if (item.kind === 'task') return item.task.estimateMinutes;
  if (item.kind === 'routine') return item.allocation?.targetMinutes ?? item.rule.durationMinutes;
  return undefined;
}

function itemTimeLabel(item: TodaySpotlightItem, localDate: string, minute: number): string {
  if (item.kind === 'event') return calendarEventTime(item.event, localDate);
  if (item.kind === 'routine' && item.allocation) {
    const estimate = itemEstimatedMinutes(item);
    if (item.allocation.allocatedMinutes <= 0) {
      return `No room left in this block${estimate ? ` · Est. ${formatMinutes(estimate)}` : ''}`;
    }
    const allocationLabel = item.allocation.allocatedMinutes < item.allocation.targetMinutes
      ? ` · ${formatMinutes(item.allocation.allocatedMinutes)} fit in this block`
      : ' · in this block';
    return `${estimate ? `Est. ${formatMinutes(estimate)}` : formatMinutes(item.allocation.allocatedMinutes)}${allocationLabel}`;
  }
  const estimate = itemEstimatedMinutes(item);
  const estimateLabel = estimate ? ` · Est. ${formatMinutes(estimate)}` : '';
  if (item.intervals.length === 0) return `${itemHasNoBlockTime(item) ? 'No room left in this block' : 'Any time today'}${estimateLabel}`;
  const relevant = item.intervals.find(({ startMinute, endMinute }) => startMinute <= minute && minute < endMinute)
    ?? item.intervals.find(({ startMinute }) => startMinute > minute)
    ?? item.intervals[item.intervals.length - 1]!;
  return `${formatClockMinute(relevant.startMinute)}–${formatClockMinute(relevant.endMinute)}${estimateLabel}`;
}

export function TodayPanel({ localDate, onDateChange, onError, onNotice, onOpenJournal, onOpenSchedule, onOpenProjects, onOpenCalendar, onFocusTask, routinesOpen, onRoutinesOpenChange }: DailyPanelProps & {
  onOpenJournal: (reason: FinishReason) => void;
  onOpenSchedule: () => void;
  onOpenProjects: () => void;
  onOpenCalendar: () => void;
  onFocusTask: (task: Task) => void;
  routinesOpen: boolean;
  onRoutinesOpenChange: (open: boolean) => void;
}) {
  const [habits, setHabits] = useState<Habit[]>([]);
  const [rules, setRules] = useState<ScheduleRule[]>([]);
  const [routineBlocks, setRoutineBlocks] = useState<Awaited<ReturnType<typeof routineBlocksRepository.list>>>([]);
  const [logs, setLogs] = useState<Awaited<ReturnType<typeof habitLogsRepository.list>>>([]);
  const [reviews, setReviews] = useState<DayReview[]>([]);
  const [areas, setAreas] = useState<Awaited<ReturnType<typeof lifeAreasRepository.list>>>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [taskOccurrences, setTaskOccurrences] = useState<TaskOccurrence[]>([]);
  const [timeEntries, setTimeEntries] = useState<Awaited<ReturnType<typeof timeEntriesRepository.list>>>([]);
  const [calendarEvents, setCalendarEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const bedtime = window.localStorage.getItem('softly-forward-bedtime') ?? '22:00';
  const [now, setNow] = useState(() => new Date());
  const [plannerNow, setPlannerNow] = useState(() => new Date());
  const autoFollowToday = useRef(localDate === localDateToday());

  async function refresh() {
    const [nextHabits, nextRules, nextLogs, nextReviews, nextAreas, nextProjects, nextTasks, nextOccurrences, nextEvents, nextRoutineBlocks, nextEntries] = await Promise.all([
      habitsRepository.list(), scheduleRulesRepository.list(), habitLogsRepository.list(), dayReviewsRepository.list(),
      lifeAreasRepository.list(), projectsRepository.list(), tasksRepository.list(), taskOccurrencesRepository.list(), calendarEventsRepository.list(), routineBlocksRepository.list(), timeEntriesRepository.list(),
    ]);
    setHabits(nextHabits);
    setRules(nextRules);
    setLogs(nextLogs);
    setReviews(nextReviews);
    setAreas(nextAreas);
    setProjects(nextProjects);
    setTasks(nextTasks);
    setTaskOccurrences(nextOccurrences);
    setCalendarEvents(nextEvents);
    setRoutineBlocks(nextRoutineBlocks);
    setTimeEntries(nextEntries);
    setLoading(false);
  }

  useEffect(() => {
    void refresh().catch((cause: unknown) => { setLoading(false); onError(cause); });
  }, []);

  useEffect(() => {
    const syncClock = () => {
      if (document.visibilityState !== 'visible') return;
      const current = new Date();
      setNow(current);
      setPlannerNow(current);
      if (autoFollowToday.current) {
        const currentDate = localDateToday();
        if (currentDate !== localDate) onDateChange(currentDate);
      }
    };
    window.addEventListener('focus', syncClock);
    document.addEventListener('visibilitychange', syncClock);
    return () => {
      window.removeEventListener('focus', syncClock);
      document.removeEventListener('visibilitychange', syncClock);
    };
  }, [localDate, onDateChange]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      const current = new Date();
      setNow(current);
      setPlannerNow(current);
      if (autoFollowToday.current) {
        const currentDate = localDateToday();
        if (currentDate !== localDate) onDateChange(currentDate);
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [localDate, onDateChange]);

  function changeSelectedDate(date: string) {
    autoFollowToday.current = date === localDateToday();
    onDateChange(date);
  }

  async function setStatus(habitId: string, status: HabitLogStatus) {
    try {
      const previous = logs.find((log) => log.habitId === habitId && log.localDate === localDate);
      await habitLogsRepository.upsert({ habitId, localDate, status });
      if (status === 'completed' && previous?.status !== 'completed') playSoundCue('routine');
      window.dispatchEvent(new Event(habitLogChangedEvent));
      await refresh();
      const current = new Date();
      setNow(current);
      setPlannerNow(current);
      refreshAppReminders();
      onNotice(`Routine log saved for ${localDate}.`);
    } catch (cause) {
      onError(cause);
    }
  }

  async function setTaskStatus(task: Task, status: 'completed' | 'skipped', reason = '') {
    const skipReason = status === 'skipped' ? (reason.trim() || window.prompt('Why is this task occurrence not happening?')?.trim() || '') : '';
    if (status === 'skipped' && !skipReason) return;
    try {
      const previous = taskOccurrences.find((item) => item.taskId === task.id && item.localDate === localDate);
      await taskOccurrencesRepository.upsert({ taskId: task.id, localDate, status, ...(status === 'skipped' ? { reason: skipReason } : {}) });
      if (status === 'completed' && previous?.status !== 'completed') playSoundCue('task');
      await refresh();
      refreshAppReminders();
      onNotice(`Task occurrence saved for ${localDate}.`);
    } catch (cause) { onError(cause); }
  }

  const scheduled = useMemo(() => resolveScheduledHabits(rules, habits, localDate), [rules, habits, localDate]);
  const scheduledTasks = useMemo(() => resolveScheduledTasks(tasks, taskOccurrences, localDate), [tasks, taskOccurrences, localDate]);
  const logsByHabit = useMemo(() => new Map(logs.filter((log) => log.localDate === localDate).map((log) => [log.habitId, log])), [logs, localDate]);
  const taskProjects = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  const trackedMinutesByTask = useMemo(() => {
    const totals = new Map<string, number>();
    for (const entry of timeEntries) totals.set(entry.taskId, (totals.get(entry.taskId) ?? 0) + entry.durationMinutes);
    return totals;
  }, [timeEntries]);
  const estimatedMinutesRemainingToday = scheduledTasks.reduce((total, { task, occurrence }) => {
    if (occurrence?.status === 'completed' || occurrence?.status === 'skipped' || !task.estimateMinutes) return total;
    return total + Math.max(0, task.estimateMinutes - (trackedMinutesByTask.get(task.id) ?? 0));
  }, 0);
  const areaNames = new Map(areas.map((area) => [area.id, area.name]));
  const dayReview = reviews.find((review) => review.localDate === localDate);
  const hasReview = Boolean(dayReview);
  const eventsForDate = useMemo(() => calendarEvents.filter((event) => event.localDate <= localDate && (event.endLocalDate ?? event.localDate) >= localDate).sort((left, right) => {
    const leftContinues = left.localDate < localDate;
    const rightContinues = right.localDate < localDate;
    if (leftContinues !== rightContinues) return leftContinues ? -1 : 1;
    return (left.startTime ?? '').localeCompare(right.startTime ?? '');
  }), [calendarEvents, localDate]);
  const todayDate = localDateToday();
  const isToday = localDate === todayDate;
  const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const planTime = `${String(plannerNow.getHours()).padStart(2, '0')}:${String(plannerNow.getMinutes()).padStart(2, '0')}`;
  const activeRoutineBlock = useMemo(() => isToday ? findActiveRoutineBlock(routineBlocks, localDate, currentTime) : undefined, [isToday, routineBlocks, localDate, currentTime]);
  const upcomingRoutineBlock = useMemo(() => isToday ? routineBlocks.filter((block) => block.enabled
    && block.weekdays.includes(localWeekday(localDate))
    && block.startTime > currentTime).sort((left, right) => left.startTime.localeCompare(right.startTime))[0] : undefined, [isToday, routineBlocks, localDate, currentTime]);
  const activeBlockRoutines = useMemo(() => activeRoutineBlock ? scheduled.filter(({ rule }) => rule.blockId === activeRoutineBlock.id) : [], [activeRoutineBlock?.id, scheduled]);
  const activeBlockRoutineIds = useMemo(() => new Set(activeBlockRoutines.map(({ habit }) => habit.id)), [activeBlockRoutines]);
  const adaptivePlan = useMemo(() => activeRoutineBlock
    ? buildAdaptiveRoutinePlan({
      routines: activeBlockRoutines.map(({ habit, rule }) => ({ habit, rule, status: logsByHabit.get(habit.id)?.status ?? 'pending' })),
      localDate,
      currentTime: planTime,
      blockEndTime: activeRoutineBlock.endTime,
      events: eventsForDate,
    })
    : [], [activeRoutineBlock?.id, activeRoutineBlock?.endTime, activeBlockRoutines, logsByHabit, localDate, planTime, eventsForDate]);
  const adaptiveByRoutine = useMemo(() => new Map(adaptivePlan.map((item) => [item.routineId, item])), [adaptivePlan]);
  const adaptivePlannedMinutes = adaptivePlan.reduce((total, item) => total + item.allocatedMinutes, 0);
  const spotlightItems = useMemo<TodaySpotlightItem[]>(() => {
    const routineItems: TodaySpotlightItem[] = scheduled.flatMap(({ habit, rule }) => {
      const allocation = adaptiveByRoutine.get(habit.id);
      const intervals = allocation
        ? allocation.segments
        : rule.timeOfDay
          ? [{ startMinute: clockMinutes(rule.timeOfDay), endMinute: clockMinutes(rule.timeOfDay) + Math.max(1, rule.durationMinutes ?? 30) }]
          : [];
      return [{ kind: 'routine', id: `routine-${habit.id}`, title: habit.name, intervals, habit, rule, status: logsByHabit.get(habit.id)?.status, allocation }];
    });
    const taskItems: TodaySpotlightItem[] = scheduledTasks.map(({ task, occurrence }) => task.timeOfDay
      ? { kind: 'task', id: `task-${task.id}`, title: task.title, intervals: [{ startMinute: clockMinutes(task.timeOfDay), endMinute: clockMinutes(task.timeOfDay) + (task.durationMinutes ?? task.estimateMinutes ?? 30) }], task, occurrence }
      : { kind: 'task', id: `task-${task.id}`, title: task.title, intervals: [], task, occurrence });
    const eventItems: TodaySpotlightItem[] = eventsForDate.map((event) => {
      const endDate = event.endLocalDate ?? event.localDate;
      const allDay = !event.startTime;
      const startMinute = event.localDate < localDate ? 0 : event.startTime ? clockMinutes(event.startTime) : 0;
      const endMinute = endDate > localDate ? 1440 : event.endTime ? clockMinutes(event.endTime) : event.startTime ? startMinute + 60 : 1440;
      return { kind: 'event', id: `event-${event.id}`, title: event.title, intervals: [{ startMinute, endMinute }], event, allDay };
    });
    return [...routineItems, ...taskItems, ...eventItems].sort((left, right) => itemStartMinute(left) - itemStartMinute(right)
      || left.title.localeCompare(right.title));
  }, [scheduled, scheduledTasks, eventsForDate, adaptiveByRoutine, logsByHabit, localDate]);
  const currentMinute = clockMinutes(currentTime);
  const pendingSpotlightItems = spotlightItems.filter(itemIsPending);
  const activeSpotlightItems = isToday
    ? pendingSpotlightItems.filter((item) => !itemIsAllDay(item) && itemIsActive(item, currentMinute))
      .sort((left, right) => itemStartMinute(left) - itemStartMinute(right) || left.title.localeCompare(right.title))
    : [];
  const activeSpotlight = activeSpotlightItems[0];
  const upcomingSpotlightItems = pendingSpotlightItems
    .filter((item) => !itemIsAllDay(item) && !activeSpotlightItems.includes(item)
      && (isToday ? itemNextStartMinute(item, currentMinute) !== undefined : item.intervals.length > 0))
    .sort((left, right) => (isToday ? itemNextStartMinute(left, currentMinute)! - itemNextStartMinute(right, currentMinute)! : itemStartMinute(left) - itemStartMinute(right))
      || left.title.localeCompare(right.title));
  const overdueSpotlightItems = isToday
    ? pendingSpotlightItems.filter((item) => itemIsOverdue(item, currentMinute))
      .sort((left, right) => (right.intervals[right.intervals.length - 1]?.endMinute ?? 0) - (left.intervals[left.intervals.length - 1]?.endMinute ?? 0)
        || left.title.localeCompare(right.title))
    : [];
  const flexibleSpotlightItems = pendingSpotlightItems
    .filter((item) => !itemIsAllDay(item) && item.intervals.length === 0)
    .sort((left, right) => left.title.localeCompare(right.title));
  const allDaySpotlightItems = pendingSpotlightItems.filter(itemIsAllDay);
  const primarySpotlight = activeSpotlight
    ?? upcomingSpotlightItems[0]
    ?? overdueSpotlightItems[0]
    ?? flexibleSpotlightItems[0]
    ?? allDaySpotlightItems[0];
  const primaryIsActive = Boolean(primarySpotlight && activeSpotlightItems.includes(primarySpotlight));
  const primaryIsUpcoming = Boolean(primarySpotlight && upcomingSpotlightItems.includes(primarySpotlight));
  const primaryIsOverdue = Boolean(primarySpotlight && overdueSpotlightItems.includes(primarySpotlight));
  const primaryIsAllDay = Boolean(primarySpotlight && itemIsAllDay(primarySpotlight));
  const primarySpotlightLabel = primaryIsActive ? primarySpotlight && itemUsesAdaptiveBlock(primarySpotlight) ? 'In this block' : 'Happening now'
    : primaryIsUpcoming ? primarySpotlight && itemUsesAdaptiveBlock(primarySpotlight) ? 'Next in this block' : isToday ? 'Coming up' : 'On this day'
      : primaryIsOverdue || (primarySpotlight && itemHasNoBlockTime(primarySpotlight)) ? 'Still on your list'
        : primaryIsAllDay ? 'On your agenda'
          : primarySpotlight ? 'Whenever you’re ready' : isToday ? 'A clear moment' : 'Day at a glance';
  const remainingUpcomingItems = upcomingSpotlightItems.filter((item) => item !== primarySpotlight);
  const followUpSpotlight = activeSpotlightItems.find((item) => item !== primarySpotlight)
    ?? remainingUpcomingItems[0]
    ?? overdueSpotlightItems.find((item) => item !== primarySpotlight)
    ?? flexibleSpotlightItems.find((item) => item !== primarySpotlight)
    ?? allDaySpotlightItems.find((item) => item !== primarySpotlight);
  const followUpIsActive = Boolean(followUpSpotlight && activeSpotlightItems.includes(followUpSpotlight));
  const followUpIsUpcoming = Boolean(followUpSpotlight && upcomingSpotlightItems.includes(followUpSpotlight));
  const followUpIsOverdue = Boolean(followUpSpotlight && overdueSpotlightItems.includes(followUpSpotlight));
  const spotlightMinute = isToday ? currentMinute : -1;
  const allPlannedItemsComplete = localDate === localDateToday()
    && scheduled.length + scheduledTasks.length > 0
    && scheduled.every(({ habit }) => logsByHabit.get(habit.id)?.status === 'completed')
    && scheduledTasks.every(({ occurrence }) => occurrence?.status === 'completed');
  const ungroupedRoutines = scheduled.filter(({ habit }) => !activeBlockRoutineIds.has(habit.id));
  const routineGroups = [
    ...routineBlocks.flatMap((block) => {
      const items = block.id === activeRoutineBlock?.id
        ? activeBlockRoutines
        : ungroupedRoutines.filter(({ rule }) => rule.blockId === block.id);
      return items.length ? [{ key: `block-${block.id}`, label: block.name, items, startTime: block.startTime, position: block.position }] : [];
    }).sort((left, right) => left.startTime.localeCompare(right.startTime) || left.position - right.position),
    { key: 'morning', label: 'Morning', items: ungroupedRoutines.filter(({ rule }) => !rule.blockId && Boolean(rule.timeOfDay && rule.timeOfDay < '09:00')) },
    { key: 'workday', label: 'Afternoon', items: ungroupedRoutines.filter(({ rule }) => !rule.blockId && Boolean(rule.timeOfDay && rule.timeOfDay >= '09:00' && rule.timeOfDay < '18:00')) },
    { key: 'evening', label: 'Evening', items: ungroupedRoutines.filter(({ rule }) => !rule.blockId && Boolean(rule.timeOfDay && rule.timeOfDay >= '18:00')) },
    { key: 'flexible', label: 'Flexible', items: ungroupedRoutines.filter(({ rule }) => !rule.blockId && !rule.timeOfDay) },
  ].filter((group) => group.items.length > 0);
  const bedtimeReached = localDate === todayDate && currentTime >= bedtime;
  const finishPromptReason: FinishReason | undefined = bedtimeReached ? 'bedtime' : allPlannedItemsComplete ? 'all_complete' : undefined;
  const selectedDayTimeline = [
    ...scheduled.flatMap(({ habit, rule }) => {
      const allocation = adaptiveByRoutine.get(habit.id);
      if (allocation) return allocation.segments.map((segment, index) => ({
        id: `routine-${habit.id}-${index}`,
        time: formatClockMinute(segment.startMinute),
        label: habit.name,
        durationMinutes: segment.endMinute - segment.startMinute,
      }));
      return rule.timeOfDay ? [{ id: `routine-${habit.id}`, time: rule.timeOfDay, label: habit.name, durationMinutes: rule.durationMinutes }] : [];
    }),
    ...scheduledTasks.flatMap(({ task }) => task.timeOfDay ? [{ id: `task-${task.id}`, time: task.timeOfDay, label: task.title, durationMinutes: task.durationMinutes }] : []),
  ];
  const conflicts = findTimeConflicts(selectedDayTimeline.map(({ id, time, label, durationMinutes }) => ({ id, timeOfDay: time, label, durationMinutes })));
  if (!loading && isToday && dayReview?.finishReason) {
    const isBedtime = dayReview.finishReason === 'bedtime';
    return <section className="content-section day-closed-section" aria-labelledby="today-heading">
      <p className="eyebrow">Today · {formatDate(localDate)}</p>
      <div className="day-closed-card" role="status">
        <span className="day-closed-icon">{isBedtime ? <AppIcon name="clock" size={25} /> : <AppIcon name="archive" size={25} />}</span>
        <h2 id="today-heading">{isBedtime ? 'Good night' : 'Your day is complete'}</h2>
        <p>{isBedtime ? 'Semoga tidurmu nyenyak malam ini.' : 'Your plan and reflection are saved for today.'}</p>
        <button className="button" type="button" onClick={() => onOpenJournal(dayReview.finishReason ?? 'manual')}>Open today’s journal</button>
      </div>
    </section>;
  }

  return (
    <section className={`content-section daily-section ${isToday ? '' : 'read-only-day'}`} aria-labelledby="today-heading">
      <div className="section-heading">
        <div><p className="eyebrow">Your routine agenda</p><h2 id="today-heading">{localDate === localDateToday() ? 'Today' : formatDate(localDate)}</h2></div>
        <div className="date-tools"><DatePicker localDate={localDate} onDateChange={changeSelectedDate} />
          {localDate !== localDateToday() && <button className="text-button" onClick={() => changeSelectedDate(localDateToday())}>Back to today</button>}
        </div>
      </div>
      <p className="section-intro today-intro">Your day, one step at a time.</p>
      {!isToday && <div className="inline-note read-only-note" role="note">You’re viewing another date. Its plan and history are read-only; check-ins and Finish Day are available for today.</div>}

      {!loading && spotlightItems.length > 0 && <section className="today-command-center" aria-label="Today at a glance">
        <article className={`today-now-card${activeSpotlight ? ' has-active-item' : ''}`}>
          <div className="today-command-copy">
            <p className="today-command-label"><span className={primaryIsActive ? 'today-live-dot' : 'today-open-dot'} aria-hidden="true" />{primarySpotlightLabel}</p>
            {primarySpotlight ? <>
              <span className="today-command-kind">{itemKindLabel(primarySpotlight)}</span>
              <h3>{primarySpotlight.title}</h3>
              <p className="today-command-meta">
                {primaryIsUpcoming && isToday && primarySpotlight && !itemUsesAdaptiveBlock(primarySpotlight)
                  ? `Starts in ${formatMinutes(Math.max(1, (itemNextStartMinute(primarySpotlight, currentMinute) ?? currentMinute + 1) - currentMinute))} · `
                  : primaryIsOverdue || itemHasNoBlockTime(primarySpotlight) ? 'Planned · ' : ''}
                {itemTimeLabel(primarySpotlight, localDate, spotlightMinute)}
                {primarySpotlight.kind === 'event' && primarySpotlight.event.location ? ` · ${primarySpotlight.event.location}` : ''}
              </p>
            </> : <>
              <span className="today-command-kind">{allPlannedItemsComplete ? 'Everything planned is done' : 'No current activity'}</span>
              <h3>{allPlannedItemsComplete ? 'You’re done for today' : 'Nothing else is scheduled'}</h3>
              <p className="today-command-meta">{isToday ? 'Your remaining time is open.' : 'There are no remaining items on this day.'}</p>
            </>}
          </div>
          {primarySpotlight?.kind === 'routine' && isToday && (primaryIsActive || primaryIsOverdue || primarySpotlight.intervals.length === 0) && <button className="button primary today-command-action" type="button" onClick={() => void setStatus(primarySpotlight.habit.id, 'completed')}>Mark routine done</button>}
          {primarySpotlight?.kind === 'task' && isToday && <button className="button primary today-command-action" type="button" onClick={() => onFocusTask(primarySpotlight.task)}>Focus now</button>}
          {primarySpotlight?.kind === 'event' && <button className="button today-command-action" type="button" onClick={onOpenCalendar}>Open agenda</button>}
        </article>
        <article className="today-next-card" aria-label="Next item">
          <div className="today-next-copy">
            <p className="today-command-label">{followUpIsActive ? 'Also happening' : followUpIsUpcoming ? followUpSpotlight && itemUsesAdaptiveBlock(followUpSpotlight) ? 'Then in this block' : primaryIsUpcoming ? 'Then' : 'Up next' : followUpIsOverdue || (followUpSpotlight && itemHasNoBlockTime(followUpSpotlight)) ? 'Still on your list' : followUpSpotlight?.kind === 'event' && followUpSpotlight.allDay ? 'On your agenda' : followUpSpotlight ? 'Whenever you’re ready' : 'After this'}</p>
            {followUpSpotlight ? <>
              <span className="today-command-kind">{itemKindLabel(followUpSpotlight)}</span>
              <h3>{followUpSpotlight.title}</h3>
              <p className="today-command-meta">
                {followUpIsOverdue || itemHasNoBlockTime(followUpSpotlight) ? 'Planned · ' : followUpIsUpcoming && isToday && !itemUsesAdaptiveBlock(followUpSpotlight) ? `Starts in ${formatMinutes(Math.max(1, (itemNextStartMinute(followUpSpotlight, currentMinute) ?? currentMinute + 1) - currentMinute))} · ` : ''}
                {itemTimeLabel(followUpSpotlight, localDate, spotlightMinute)}
                {followUpSpotlight.kind === 'event' && followUpSpotlight.event.location ? ` · ${followUpSpotlight.event.location}` : ''}
              </p>
            </> : <>
              <span className="today-command-kind">No other active item</span>
              <h3>You can leave the rest of this day open</h3>
              <p className="today-command-meta">The full plan stays below.</p>
            </>}
          </div>
          {followUpSpotlight?.kind === 'event' && <button className="text-button today-next-action" type="button" onClick={onOpenCalendar}>View agenda <AppIcon name="arrow-right" size={14} /></button>}
        </article>
      </section>}

      {loading ? <p className="empty-state">Loading today’s agenda…</p> : scheduled.length === 0 && scheduledTasks.length === 0 && eventsForDate.length === 0 ? (
        <div className="empty-state today-empty"><span className="empty-icon"><AppIcon name="clock" size={23} /></span><h3>Nothing planned yet</h3><p>Add one task or routine when you’re ready.</p><div className="empty-actions"><button className="button" onClick={onOpenProjects}>Add a task</button><button className="button" onClick={onOpenSchedule}>Add a routine</button></div></div>
      ) : scheduled.length > 0 || scheduledTasks.length > 0 ? (
        <div className="today-agenda">
          {scheduledTasks.length > 0 && <section className="agenda-section today-task-section" aria-labelledby="tasks-today-heading"><div className="agenda-section-heading"><h3 id="tasks-today-heading">Tasks</h3><span>{scheduledTasks.filter(({ occurrence }) => occurrence?.status === 'completed').length}/{scheduledTasks.length} done{estimatedMinutesRemainingToday > 0 ? ` · ${formatMinutes(estimatedMinutesRemainingToday)} left` : ''}</span></div><div className="agenda-list">
            {scheduledTasks.map(({ task, occurrence }) => {
              const project = task.projectId ? taskProjects.get(task.projectId) : undefined;
              const areaName = areaNames.get(task.lifeAreaId ?? project?.lifeAreaId ?? '') ?? 'Unassigned area';
              const taskDuration = task.durationMinutes ?? task.estimateMinutes ?? 30;
              const overdue = isToday && Boolean(task.timeOfDay && currentMinute >= clockMinutes(task.timeOfDay) + taskDuration && !occurrence);
              const completedLate = happenedAfterSchedule(task.timeOfDay, occurrence?.completedAt, taskDuration);
              return <article className={`agenda-card task-agenda-card ${occurrence?.status ?? 'unlogged'} ${overdue ? 'overdue' : ''}`} key={task.id}>
                <div className="agenda-card-heading"><div className="agenda-title"><span className={`status-dot ${occurrence?.status ?? 'unlogged'}`} aria-hidden="true" /><div><h3>{task.title}</h3><p className="muted">{areaName}</p></div></div><div className="agenda-meta">{task.timeOfDay && <time>{task.timeOfDay}</time>}{completedLate && <span className="status-label">Done late</span>}</div></div>
                {(overdue || completedLate) && <p className="overdue-label" role="status">{completedLate ? 'Completed after its planned time.' : `Past its planned time · ${task.timeOfDay}`}</p>}
                <div className="status-actions"><button disabled={!isToday} className={occurrence?.status === 'completed' ? 'choice selected' : 'choice'} aria-pressed={occurrence?.status === 'completed'} onClick={() => void setTaskStatus(task, 'completed')}>{occurrence?.status === 'completed' ? 'Done' : 'Mark done'}</button><details className="agenda-more-actions"><summary>More</summary><div><button disabled={!isToday} className={occurrence?.status === 'skipped' ? 'choice selected' : 'choice'} aria-pressed={occurrence?.status === 'skipped'} onClick={() => void setTaskStatus(task, 'skipped', occurrence?.reason ?? '')}>Skip today</button>{occurrence?.status === 'skipped' && occurrence.reason && <p className="missed-reason">{occurrence.reason}</p>}</div></details></div>
              </article>;
            })}
          </div></section>}
          {scheduled.length > 0 && <details className="today-routines-disclosure" open={routinesOpen} onToggle={(event) => {
            if (event.target !== event.currentTarget) return;
            onRoutinesOpenChange(event.currentTarget.open);
          }}>
            <summary><strong>Routines</strong><span>{scheduled.filter(({ habit }) => logsByHabit.get(habit.id)?.status === 'completed').length}/{scheduled.length} done</span></summary>
            <div className="today-routines-content">
              {isToday && <section className={`adaptive-plan-inline${activeRoutineBlock ? ' is-active' : ''}`} aria-labelledby="adaptive-plan-heading">
                <div className="adaptive-plan-inline-copy"><h3 id="adaptive-plan-heading">{activeRoutineBlock ? `Flexible ${activeRoutineBlock.name.toLocaleLowerCase()} block` : upcomingRoutineBlock ? `${upcomingRoutineBlock.name} starts at ${upcomingRoutineBlock.startTime}` : 'Adaptive schedule'}</h3>
                  {activeRoutineBlock && activeBlockRoutines.length > 0 ? <p>{planTime}–{activeRoutineBlock.endTime} · {formatMinutes(adaptivePlannedMinutes)} planned · {adaptivePlan.filter((item) => ['scheduled', 'shortened', 'completed'].includes(item.outcome)).length} fit</p> : <p>{routineBlocks.length ? 'No active routine block right now.' : 'Set time blocks and let the plan flex with your day.'}</p>}
                </div>
                {activeRoutineBlock && activeBlockRoutines.length > 0 ? <button className="button small primary" type="button" onClick={() => { setPlannerNow(new Date()); onNotice('Your remaining block plan is up to date.'); }}>Adjust now</button> : <button className="button small" type="button" onClick={onOpenSchedule}>{routineBlocks.length ? 'Plan blocks' : 'Set up'}</button>}
                {activeRoutineBlock && activeBlockRoutines.length > 0 && <details className="adaptive-plan-details"><summary>See adjusted plan</summary><div className="adaptive-plan-preview">{adaptivePlan.map((item) => <div className="adaptive-plan-row" key={item.routineId}><span className="adaptive-plan-time">{item.segments.length ? item.segments.map(({ startMinute, endMinute }) => `${formatClockMinute(startMinute)}–${formatClockMinute(endMinute)}`).join(' · ') : '—'}</span><strong>{item.title}</strong><span className={`adaptive-outcome ${item.outcome}`}>{item.outcome === 'does_not_fit' ? 'Does not fit' : item.outcome === 'shortened' ? 'Shortened' : item.outcome === 'completed' ? 'Done' : item.outcome === 'skipped' ? 'Skipped' : item.priority}</span></div>)}</div></details>}
              </section>}
              {conflicts.length > 0 && <div className="inline-note conflict-note" role="status"><strong>Time overlap:</strong> {conflicts.map(([left, right]) => `${left.label} overlaps ${right.label}`).join('; ')}.</div>}
              <div className="routine-groups">
          {routineGroups.map((group) => <details className="routine-group" key={group.key}>
            <summary><span className="routine-group-name">{group.label}</span><span className="routine-group-count">{group.items.length} {group.items.length === 1 ? 'routine' : 'routines'}</span><span className="routine-group-progress">{group.items.filter(({ habit }) => logsByHabit.get(habit.id)?.status === 'completed').length}/{group.items.length} done</span></summary>
            <div className="agenda-list">{group.items.map(({ habit, rule }) => {
            const log = logsByHabit.get(habit.id);
            const allocation = adaptiveByRoutine.get(habit.id);
            const displayTime = allocation ? allocation.segments[0] ? formatClockMinute(allocation.segments[0].startMinute) : undefined : rule.timeOfDay;
            const routineDuration = Math.max(1, rule.durationMinutes ?? 30);
            const overdue = isToday && !allocation && Boolean(rule.timeOfDay && currentMinute >= clockMinutes(rule.timeOfDay) + routineDuration && log?.status !== 'completed' && log?.status !== 'skipped');
            const completedLate = !allocation && happenedAfterSchedule(rule.timeOfDay, log?.completedAt, routineDuration);
            return (
              <article className={`agenda-card routine-agenda-card ${overdue ? 'overdue' : ''}`} key={rule.id}>
                <div className="agenda-card-heading">
                  <div className="agenda-title"><span className={`status-dot ${log?.status ?? 'unlogged'}`} aria-hidden="true" /><div><h3>{habit.name}</h3><p className="muted">{allocation ? `${allocation.allocatedMinutes}/${allocation.targetMinutes} min` : rule.durationMinutes ? `${rule.durationMinutes} min` : areaNames.get(habit.lifeAreaId ?? '') ?? 'Routine'}</p></div></div>
                  <div className="agenda-meta">{displayTime ? <time>{displayTime}{allocation?.segments.length && allocation.segments.length > 1 ? ' +' : ''}</time> : <span>Any time</span>}<span className="status-label">{allocation?.outcome === 'does_not_fit' ? 'does not fit today' : allocation?.outcome === 'shortened' ? 'shortened today' : completedLate ? 'completed late' : log?.status ?? 'not tracked'}</span>{log?.completedAt && <span className="completion-time">checked {localTimeOf(log.completedAt)}</span>}</div>
                </div>
                {allocation?.segments.length ? <p className="adaptive-time-note">Planned for {allocation.segments.map(({ startMinute, endMinute }) => `${String(Math.floor(startMinute / 60)).padStart(2, '0')}:${String(startMinute % 60).padStart(2, '0')}–${String(Math.floor(endMinute / 60)).padStart(2, '0')}:${String(endMinute % 60).padStart(2, '0')}`).join(' · ')}{allocation.outcome === 'shortened' ? ' · shorter than target to fit this block' : ''}</p> : allocation?.outcome === 'does_not_fit' ? <p className="overdue-label">There is not enough time left in this block. It will stay in its original block and will not roll over automatically.</p> : null}
                {overdue && <p className="overdue-label" role="status">Past its planned time · {rule.timeOfDay}</p>}
                {completedLate && <p className="late-completion-label">Completed after its planned time.</p>}
                <div className="status-actions" aria-label={`Track ${habit.name} for ${localDate}`}><button disabled={!isToday} className={log?.status === 'completed' ? 'choice selected' : 'choice'} onClick={() => void setStatus(habit.id, log?.status === 'completed' ? 'pending' : 'completed')} aria-pressed={log?.status === 'completed'}>{log?.status === 'completed' ? 'Done' : 'Mark done'}</button><details className="agenda-more-actions"><summary>More</summary><div><button disabled={!isToday} className={log?.status === 'pending' ? 'choice selected' : 'choice'} onClick={() => void setStatus(habit.id, 'pending')} aria-pressed={log?.status === 'pending'}>Leave for later</button><button disabled={!isToday} className={log?.status === 'skipped' ? 'choice selected' : 'choice'} onClick={() => void setStatus(habit.id, 'skipped')} aria-pressed={log?.status === 'skipped'}>Skip today</button></div></details></div>
                {log?.status === 'skipped' && <p className="missed-reason">{log.reason ?? 'You can add the reason in Finish Day.'}</p>}
              </article>
            );
          })}</div>
          </details>)}
              </div>
            </div>
          </details>}
        </div>
      ) : null}

      {eventsForDate.length > 0 && <details className="today-calendar-disclosure"><summary>Agenda <span>{eventsForDate.length} {eventsForDate.length === 1 ? 'event' : 'events'}</span><button className="text-button" type="button" onClick={(event) => { event.preventDefault(); onOpenCalendar(); }}>Open agenda →</button></summary><div className="today-event-list">{eventsForDate.map((event) => <article className={`today-event ${localDate > event.localDate ? 'continuing-event' : ''}`} key={event.id}><span className="today-event-time">{calendarEventTime(event, localDate)}</span><div className="today-event-copy"><strong>{event.title}</strong>{event.location && <p>{event.location}</p>}</div></article>)}</div></details>}
      {finishPromptReason && <div className={`finish-prompt ${finishPromptReason}`} role="status"><div><p className="eyebrow">{finishPromptReason === 'bedtime' ? 'Your day is winding down' : 'Planned work complete'}</p><h3>{finishPromptReason === 'bedtime' ? 'Ready to finish the day?' : 'You finished everything planned.'}</h3><p>{finishPromptReason === 'bedtime' ? 'Review your routines, mood, and what you want to remember.' : 'Take a moment to reflect before adding anything else.'}</p></div><button className="button primary" onClick={() => onOpenJournal(finishPromptReason)}>Open Finish Day</button></div>}

      <div className="daily-footer">
        <p>{hasReview ? 'A journal entry exists for this date.' : 'Skipped routines keep their reason; tasks stay with their Life Area or goal.'}</p>
        {isToday
          ? !finishPromptReason && <button className="button primary" onClick={() => onOpenJournal('manual')}>Finish day <AppIcon name="arrow-right" size={16} /></button>
          : <button className="button" onClick={() => changeSelectedDate(todayDate)}>Back to today <AppIcon name="arrow-right" size={16} /></button>}
      </div>
    </section>
  );
}

type ScheduleFormProps = {
  habits: Habit[];
  blocks: Awaited<ReturnType<typeof routineBlocksRepository.list>>;
  rule?: ScheduleRule;
  onCancel: () => void;
  onSaved: (rule: ScheduleRule) => Promise<void> | void;
  onError: (error: unknown) => void;
  onNotice: (message: string) => void;
};

function ScheduleRuleForm({ habits, blocks, rule, initialHabitId, onCancel, onSaved, onError, onNotice }: ScheduleFormProps & { initialHabitId?: string }) {
  const [habitId, setHabitId] = useState(rule?.habitId ?? initialHabitId ?? habits[0]?.id ?? '');
  const [timeOfDay, setTimeOfDay] = useState(rule?.timeOfDay ?? '');
  const [durationMinutes, setDurationMinutes] = useState(rule?.durationMinutes !== undefined ? String(rule.durationMinutes) : '30');
  const [blockId, setBlockId] = useState(rule?.blockId ?? '');
  const [priority, setPriority] = useState<NonNullable<ScheduleRule['priority']>>(rule?.priority ?? 'keep');
  const [minimumDurationMinutes, setMinimumDurationMinutes] = useState(String(rule?.minimumDurationMinutes ?? Math.min(rule?.durationMinutes ?? 30, 15)));
  const [splittable, setSplittable] = useState(rule?.splittable ?? false);
  const [kind, setKind] = useState<'weekdays' | 'rotation' | 'dates'>(rule?.applicability.kind ?? 'weekdays');
  const [weekdays, setWeekdays] = useState<number[]>(rule?.applicability.kind === 'weekdays' ? rule.applicability.weekdays : []);
  const [startsOn, setStartsOn] = useState(rule?.applicability.kind === 'rotation' ? rule.applicability.startsOn : localDateToday());
  const [cycleLengthDays, setCycleLengthDays] = useState(String(rule?.applicability.kind === 'rotation' ? rule.applicability.cycleLengthDays : 7));
  const [activeDays, setActiveDays] = useState(rule?.applicability.kind === 'rotation' ? rule.applicability.activeDayOffsets.map((offset) => offset + 1).join(', ') : '1');
  const [dates, setDates] = useState<string[]>(rule?.applicability.kind === 'dates' ? rule.applicability.dates : [localDateToday()]);
  const [busy, setBusy] = useState(false);

  function toggleWeekday(day: number) {
    setWeekdays((current) => current.includes(day) ? current.filter((value) => value !== day) : [...current, day].sort((left, right) => left - right));
  }

  async function saveRule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const habit = habits.find((item) => item.id === habitId);
    if (!habit) {
      onError(new Error('Create a habit before adding it to a schedule.'));
      return;
    }

    let applicability: ScheduleRule['applicability'];
    if (kind === 'weekdays') {
      if (weekdays.length === 0) {
        onError(new Error('Choose at least one weekday.'));
        return;
      }
      applicability = { kind: 'weekdays', weekdays };
    } else if (kind === 'rotation') {
      const cycleLength = Number(cycleLengthDays);
      const dayNumbers = activeDays.split(',').map((value) => Number(value.trim()));
      if (!Number.isInteger(cycleLength) || cycleLength < 1 || cycleLength > 366
        || dayNumbers.length === 0
        || dayNumbers.some((day) => !Number.isInteger(day) || day < 1 || day > cycleLength)) {
        onError(new Error('Use a cycle from 1 to 366 days and list active cycle days from 1 through the cycle length.'));
        return;
      }
      applicability = { kind: 'rotation', startsOn, cycleLengthDays: cycleLength, activeDayOffsets: [...new Set(dayNumbers)].map((day) => day - 1) };
    } else {
      const selectedDates = dates.filter(Boolean);
      if (!selectedDates.length || new Set(selectedDates).size !== selectedDates.length) {
        onError(new Error('Choose one or more different calendar dates.'));
        return;
      }
      applicability = { kind: 'dates', dates: selectedDates.sort() };
    }

    setBusy(true);
    try {
      const duration = Number(durationMinutes);
      if (!Number.isInteger(duration) || duration < 0 || duration > 1440) {
        onError(new Error('Routine duration must be between 0 and 1,440 minutes.'));
        return;
      }
      const minimum = Number(minimumDurationMinutes);
      if (!Number.isInteger(minimum) || minimum < 0 || minimum > duration) {
        onError(new Error('Minimum duration must be between zero and the target duration.'));
        return;
      }
      if (blockId && !blocks.some((block) => block.id === blockId)) {
        onError(new Error('Choose an existing routine block.'));
        return;
      }
      const changes = {
        name: habit.name, habitId, enabled: true, applicability, durationMinutes: duration,
        blockId: blockId || undefined, priority, minimumDurationMinutes: minimum, splittable,
        ...(timeOfDay ? { timeOfDay } : { timeOfDay: undefined }),
      };
      const saved = rule
        ? await scheduleRulesRepository.update(rule.id, changes)
        : await scheduleRulesRepository.create(changes);
      await onSaved(saved);
      refreshAppReminders();
      onNotice(rule ? 'Schedule updated. Existing habit logs and journal entries were left as they are.' : 'Routine added to the schedule.');
    } catch (cause) {
      onError(cause);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="schedule-form" onSubmit={(event) => void saveRule(event)}>
      <div className="form-heading"><div><p className="eyebrow">{rule ? 'Change a reminder' : 'Plan a routine'}</p><h3>{rule ? 'Edit schedule' : 'Add to schedule'}</h3></div><button className="text-button" type="button" onClick={onCancel}>Close</button></div>
      <div className="form-grid">
        <label>Routine
          <select value={habitId} onChange={(event) => setHabitId(event.target.value)} required>
            {habits.length === 0 ? <option value="">Create a routine first</option> : habits.map((habit) => <option key={habit.id} value={habit.id}>{habit.name}</option>)}
          </select>
        </label>
        <label>Reminder time <span className="optional-label">optional</span>
          <TimeSelect label="Routine reminder time" value={timeOfDay} onChange={setTimeOfDay} />
        </label>
      </div>
      <label className="duration-field">Planned duration (minutes; 0 = moment)<input type="number" min="0" max="1440" value={durationMinutes} onChange={(event) => setDurationMinutes(event.target.value)} required /></label>
      <details className="advanced-details adaptive-rule-details" open={Boolean(blockId)}>
        <summary>Adaptive schedule <span>optional</span></summary>
        <div className="form-grid">
          <label>Routine block
            <select value={blockId} onChange={(event) => setBlockId(event.target.value)}>
              <option value="">Keep its fixed reminder time</option>
              {blocks.filter((block) => block.enabled).map((block) => <option key={block.id} value={block.id}>{block.name} · {block.startTime}–{block.endTime}</option>)}
            </select>
          </label>
          <label>Priority
            <select value={priority} onChange={(event) => setPriority(event.target.value as NonNullable<ScheduleRule['priority']>)}>
              <option value="protect">Protect · reserve full target first</option>
              <option value="keep">Keep · reserve minimum, then add time</option>
              <option value="flexible">Flexible · schedule after protected work</option>
            </select>
          </label>
        </div>
        {blockId && <div className="form-grid">
          <label>Minimum time (minutes)<input type="number" min="0" max={durationMinutes || 0} value={minimumDurationMinutes} onChange={(event) => setMinimumDurationMinutes(event.target.value)} /></label>
          <label className="inline-checkbox"><input type="checkbox" checked={splittable} onChange={(event) => setSplittable(event.target.checked)} /> This routine can be split into shorter sessions</label>
        </div>}
      </details>
      <fieldset className="repeat-fieldset">
        <legend>Repeat</legend>
        <div className="radio-row">
          <label><input type="radio" name="repeat-kind" checked={kind === 'weekdays'} onChange={() => setKind('weekdays')} /> Weekdays</label>
          <label><input type="radio" name="repeat-kind" checked={kind === 'rotation'} onChange={() => setKind('rotation')} /> Rotating cycle</label>
          <label><input type="radio" name="repeat-kind" checked={kind === 'dates'} onChange={() => setKind('dates')} /> Specific dates</label>
        </div>
        {kind === 'weekdays' ? (
          <div className="weekday-options">
            {weekdayLabels.map((label, day) => <label key={label}><input type="checkbox" checked={weekdays.includes(day)} onChange={() => toggleWeekday(day)} /> {label.slice(0, 3)}</label>)}
          </div>
        ) : kind === 'rotation' ? (
          <div className="rotation-fields">
            <label>Cycle starts on<input type="date" value={startsOn} onChange={(event) => setStartsOn(event.target.value)} required /></label>
            <label>Cycle length in days<input type="number" min="1" max="366" value={cycleLengthDays} onChange={(event) => setCycleLengthDays(event.target.value)} required /></label>
            <label className="wide-field">Active cycle days <span className="optional-label">count from 1</span><input value={activeDays} onChange={(event) => setActiveDays(event.target.value)} placeholder="1, 4" required /></label>
          </div>
        ) : (
          <div className="fixed-date-fields">
            {dates.map((date, index) => <div className="fixed-date-row" key={index}>
              <label>Routine date<input type="date" value={date} onChange={(event) => setDates((current) => current.map((item, itemIndex) => itemIndex === index ? event.target.value : item))} required /></label>
              {dates.length > 1 && <button className="text-button danger-text" type="button" onClick={() => setDates((current) => current.filter((_item, itemIndex) => itemIndex !== index))}>Remove date</button>}
            </div>)}
            <button className="text-button" type="button" onClick={() => setDates((current) => [...current, localDateToday()])}>Add another date</button>
          </div>
        )}
      </fieldset>
      <p className="form-help">A schedule places this routine on Today. Use 0 minutes for a point such as waking up. It never creates a task or marks the routine complete automatically.</p>
      <div className="form-actions"><button className="button primary" type="submit" disabled={busy || habits.length === 0}>{busy ? 'Saving…' : rule ? 'Save schedule' : 'Add routine'}</button></div>
    </form>
  );
}

type RoutineBlock = Awaited<ReturnType<typeof routineBlocksRepository.list>>[number];

function RoutineBlockForm({ block, position, onCancel, onSaved, onError }: {
  block?: RoutineBlock;
  position: number;
  onCancel: () => void;
  onSaved: () => Promise<void> | void;
  onError: (error: unknown) => void;
}) {
  const [name, setName] = useState(block?.name ?? '');
  const [startTime, setStartTime] = useState(block?.startTime ?? '');
  const [endTime, setEndTime] = useState(block?.endTime ?? '');
  const [weekdays, setWeekdays] = useState<number[]>(block?.weekdays ?? [0, 1, 2, 3, 4, 5, 6]);
  const [enabled, setEnabled] = useState(block?.enabled ?? true);
  const [override, setOverride] = useState(block?.override ?? false);
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (weekdays.length === 0) { onError(new Error('Choose at least one weekday for this block.')); return; }
    setBusy(true);
    try {
      const input = { name: name.trim(), startTime, endTime, weekdays, enabled, position, override };
      if (block) await routineBlocksRepository.update(block.id, input);
      else await routineBlocksRepository.create(input);
      await onSaved();
    } catch (cause) { onError(cause); }
    finally { setBusy(false); }
  }

  return <form className="schedule-form routine-block-form" onSubmit={(event) => void save(event)}>
    <div className="form-heading"><div><p className="eyebrow">Adaptive schedule</p><h3>{block ? 'Edit routine block' : 'Create a time block'}</h3></div>{block && <button className="text-button" type="button" onClick={onCancel}>Cancel</button>}</div>
    <div className="form-grid">
      <label>Block name<input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} placeholder="e.g. Morning" required /></label>
      <label>Available on
        <div className="weekday-options">{weekdayLabels.map((label, day) => <label key={label}><input type="checkbox" checked={weekdays.includes(day)} onChange={() => setWeekdays((current) => current.includes(day) ? current.filter((item) => item !== day) : [...current, day].sort((a, b) => a - b))} />{label.slice(0, 3)}</label>)}</div>
      </label>
      <label>Starts<TimeSelect label="Block starts" value={startTime} onChange={setStartTime} required /></label>
      <label>Ends<TimeSelect label="Block ends" value={endTime} onChange={setEndTime} required /></label>
      {block && <label className="inline-checkbox"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /> Block is active</label>}
      <label className="inline-checkbox"><input type="checkbox" checked={override} onChange={(event) => setOverride(event.target.checked)} /> This is a special block that temporarily takes priority over overlapping blocks</label>
    </div>
    <p className="form-help">Regular blocks cannot overlap. A special block can override one regular block for a limited window, such as Saturday Weekly Review. Routines stay in their configured block and never roll forward after it ends.</p>
    <div className="form-actions"><button className="button primary" type="submit" disabled={busy}>{busy ? 'Saving…' : block ? 'Save block' : 'Add block'}</button></div>
  </form>;
}

function scheduleSummary(rule: ScheduleRule): string {
  const time = rule.timeOfDay ? ` · ${rule.timeOfDay}` : '';
  if (rule.applicability.kind === 'weekdays') {
    const days = rule.applicability.weekdays.map((day) => weekdayLabels[day]!.slice(0, 3)).join(', ');
    return `${days}${time}`;
  }
  if (rule.applicability.kind === 'dates') return `On ${rule.applicability.dates.join(', ')}${time}`;
  const activeDays = rule.applicability.activeDayOffsets.map((day) => day + 1).join(', ');
  return `Every ${rule.applicability.cycleLengthDays} days from ${rule.applicability.startsOn} · cycle days ${activeDays}${time}`;
}

export function SchedulePanel({ onError, onNotice, initialRoutineSearch = '' }: Pick<DailyPanelProps, 'onError' | 'onNotice'> & { initialRoutineSearch?: string }) {
  const [habits, setHabits] = useState<Habit[]>([]);
  const [blocks, setBlocks] = useState<RoutineBlock[]>([]);
  const [areas, setAreas] = useState<Awaited<ReturnType<typeof lifeAreasRepository.list>>>([]);
  const [rules, setRules] = useState<ScheduleRule[]>([]);
  const [editingScheduleHabitId, setEditingScheduleHabitId] = useState<string | undefined>();
  const [editingLegacyRuleId, setEditingLegacyRuleId] = useState<string | undefined>();
  const [editingBlockId, setEditingBlockId] = useState<string | undefined>();
  const [creatingBlock, setCreatingBlock] = useState(false);
  const [editingRoutineId, setEditingRoutineId] = useState<string>();
  const [routineNameDraft, setRoutineNameDraft] = useState('');
  const [routineName, setRoutineName] = useState('');
  const [routineAreaId, setRoutineAreaId] = useState('');
  const [routineSearch, setRoutineSearch] = useState(initialRoutineSearch);
  const [loading, setLoading] = useState(true);

  async function refresh() {
    const [nextHabits, nextRules, nextAreas, nextBlocks] = await Promise.all([habitsRepository.list(), scheduleRulesRepository.list(), lifeAreasRepository.list(), routineBlocksRepository.list()]);
    setHabits(nextHabits);
    setRules(nextRules);
    setAreas(nextAreas);
    setBlocks(nextBlocks.sort((left, right) => left.position - right.position));
    setLoading(false);
  }

  useEffect(() => {
    void refresh().catch((cause: unknown) => { setLoading(false); onError(cause); });
  }, []);

  async function removeRule(rule: ScheduleRule) {
    if (!window.confirm('Remove this reminder from the schedule? Habit logs and journal history stay saved.')) return;
    try {
      await scheduleRulesRepository.delete(rule.id);
      if (editingScheduleHabitId === rule.habitId) setEditingScheduleHabitId(undefined);
      if (editingLegacyRuleId === rule.id) setEditingLegacyRuleId(undefined);
      await refresh();
      window.dispatchEvent(new Event('softly-forward:project-data-changed'));
      refreshAppReminders();
      onNotice('Schedule rule removed. Habit history was kept.');
    } catch (cause) {
      onError(cause);
    }
  }

  const rulesByHabit = new Set(rules.flatMap(({ habitId }) => habitId ? [habitId] : []));
  const routines = habits.filter((habit) => habit.kind === 'routine' || (!habit.kind && rulesByHabit.has(habit.id)));
  const normalizedRoutineSearch = routineSearch.trim().toLocaleLowerCase();
  const visibleRoutines = routines.filter((habit) => {
    if (!normalizedRoutineSearch) return true;
    const areaName = areas.find((area) => area.id === habit.lifeAreaId)?.name ?? '';
    const rule = rules.find((item) => item.habitId === habit.id);
    return `${habit.name} ${areaName} ${rule ? scheduleSummary(rule) : ''}`.toLocaleLowerCase().includes(normalizedRoutineSearch);
  });
  const editingRoutine = routines.find((habit) => habit.id === editingScheduleHabitId);
  const editingLegacyRule = rules.find((rule) => rule.id === editingLegacyRuleId);
  const editorRule = editingRoutine ? rules.find((rule) => rule.habitId === editingRoutine.id) : editingLegacyRule;

  useEffect(() => {
    if (!editingScheduleHabitId && !editingLegacyRuleId && !editingBlockId && !creatingBlock) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setEditingScheduleHabitId(undefined);
        setEditingLegacyRuleId(undefined);
        setEditingBlockId(undefined);
        setCreatingBlock(false);
      }
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [editingLegacyRuleId, editingScheduleHabitId, editingBlockId, creatingBlock]);

  async function addRoutine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const routine = await habitsRepository.create({ name: routineName.trim(), kind: 'routine', ...(routineAreaId ? { lifeAreaId: routineAreaId } : {}) });
      setRoutineName('');
      setEditingScheduleHabitId(routine.id);
      await refresh();
      window.dispatchEvent(new Event('softly-forward:project-data-changed'));
      onNotice('Routine saved. Choose its schedule here.');
    } catch (cause) { onError(cause); }
  }

  async function renameRoutine(habit: Habit) {
    const nextName = routineNameDraft.trim();
    if (!nextName) { onError(new Error('Routine name cannot be empty.')); return; }
    try {
      await habitsRepository.update(habit.id, { name: nextName });
      setEditingRoutineId(undefined);
      await refresh();
      onNotice('Routine name updated. Past tracking was kept.');
    } catch (cause) { onError(cause); }
  }

  async function deleteRoutine(habit: Habit) {
    if (!window.confirm(`Delete “${habit.name}”? Past tracking and finished-day history prevent deletion.`)) return;
    try {
      await habitsRepository.delete(habit.id);
      window.dispatchEvent(new Event(habitCollectionChangedEvent));
      window.dispatchEvent(new Event('softly-forward:project-data-changed'));
      refreshAppReminders();
      await refresh();
      onNotice('Routine deleted.');
    } catch (cause) { onError(cause); }
  }

  async function removeBlock(block: RoutineBlock) {
    try {
      await routineBlocksRepository.delete(block.id);
      await refresh();
      onNotice('Routine block removed. Routine logs remain unchanged.');
    } catch (cause) { onError(cause); }
  }

  async function assignRoutinesToBlocks() {
    if (blocks.length === 0) return;
    try {
      const assigned = await assignCompatibleRoutineRulesToBlocks();
      await refresh();
      refreshAppReminders();
      onNotice(assigned ? `${assigned} routines assigned to matching time blocks. Activities that cross a block boundary stay fixed, and past logs were left unchanged.` : 'No unassigned routines fit entirely inside the current blocks and weekdays.');
    } catch (cause) { onError(cause); }
  }

  return (
    <section className="content-section" aria-labelledby="schedule-heading">
      <div className="section-heading"><div><p className="eyebrow">Recurring activities</p><h2 id="schedule-heading">Routines</h2></div><span className="date-chip">One rule per routine</span></div>
      <p className="section-intro">Choose which days and times each routine appears on Today. This is a routine plan, not your event calendar. Changes leave past tracking and journals untouched.</p>
      <form className="create-row routine-create-row" onSubmit={(event) => void addRoutine(event)}>
        <label className="sr-only" htmlFor="new-routine">New routine</label><input id="new-routine" value={routineName} onChange={(event) => setRoutineName(event.target.value)} maxLength={160} placeholder="Add a routine…" required />
        <label className="sr-only" htmlFor="routine-area">Life Area for routine</label><select id="routine-area" value={routineAreaId} onChange={(event) => setRoutineAreaId(event.target.value)}><option value="">Unassigned area</option>{areas.map((area) => <option value={area.id} key={area.id}>{area.name}</option>)}</select>
        <button className="button primary" type="submit">Add routine</button>
      </form>
      <section className="routine-blocks-section" aria-labelledby="routine-blocks-heading">
        <div className="agenda-section-heading"><div><p className="eyebrow">For adaptive scheduling</p><h3 id="routine-blocks-heading">Routine blocks</h3></div><div className="routine-block-heading-actions"><span>{blocks.filter((block) => block.enabled).length} active</span><button id="create-routine-block" className="button small" type="button" onClick={() => setCreatingBlock(true)}>＋ Create block</button>{blocks.length > 0 && rules.some((rule) => !rule.blockId && rule.timeOfDay) && <button className="button small" type="button" onClick={() => void assignRoutinesToBlocks()}>Assign by time</button>}</div></div>
        <p className="muted">Create your own blocks, such as morning, afternoon, and evening. Softly Forward only adapts routines explicitly assigned to the active block.</p>
        {blocks.length > 0 && <div className="routine-block-list">{blocks.map((block) => <article className="schedule-rule-card" key={block.id}>
          <div className="schedule-rule-copy"><span className="rule-indicator" aria-hidden="true">◷</span><div><h3>{block.name}{block.override ? ' · special window' : ''}{!block.enabled ? ' · paused' : ''}</h3><p>{block.startTime}–{block.endTime} · {block.weekdays.map((day) => weekdayLabels[day]!.slice(0, 3)).join(', ')}</p></div></div>
          <div className="schedule-rule-actions"><button className="text-button" type="button" onClick={() => setEditingBlockId(editingBlockId === block.id ? undefined : block.id)}>Edit block</button><button className="text-button danger-text" type="button" onClick={() => void removeBlock(block)}>Delete block</button></div>
        </article>)}</div>}
      </section>
      <div className="routine-list-tools">
        <label className="sr-only" htmlFor="routine-search">Search routines</label>
        <input id="routine-search" type="search" value={routineSearch} onChange={(event) => setRoutineSearch(event.target.value)} placeholder="Find a routine by name, area, or time…" />
        <span>{normalizedRoutineSearch ? `${visibleRoutines.length} matching` : `${routines.length} routines`}</span>
      </div>
      {routines.length > 0 && routines.every((habit) => rulesByHabit.has(habit.id)) && <p className="inline-note">Every routine already has a schedule. Edit its days below when plans change.</p>}
      {!loading && routines.length === 0 && <div className="inline-note">No routines yet. Add one above. Habits are managed separately.</div>}
      {!loading && rules.some((rule) => !rule.habitId) && <div className="inline-note legacy-note">Older schedule rules need to be linked to a habit. Edit each rule below and choose its matching habit.</div>}

      {(editingRoutine || editingLegacyRule || editingBlockId || creatingBlock) && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) { setEditingScheduleHabitId(undefined); setEditingLegacyRuleId(undefined); setEditingBlockId(undefined); setCreatingBlock(false); } }}>
        <section className="routine-schedule-dialog" role="dialog" aria-modal="true" aria-labelledby="routine-editor-title">
          <div className="routine-dialog-heading"><div><p className="eyebrow">{editingBlockId || creatingBlock ? 'Adaptive schedule' : 'Routine schedule'}</p><h3 id="routine-editor-title">{editingBlockId ? 'Edit routine block' : creatingBlock ? 'Create a routine block' : editingRoutine?.name ?? editingLegacyRule?.name ?? 'Edit routine'}</h3></div><button className="routine-close-button" type="button" aria-label="Close schedule editor" onClick={() => { setEditingScheduleHabitId(undefined); setEditingLegacyRuleId(undefined); setEditingBlockId(undefined); setCreatingBlock(false); }}>×</button></div>
          {editingBlockId || creatingBlock
            ? <RoutineBlockForm key={editingBlockId ?? 'new-block'} block={blocks.find((block) => block.id === editingBlockId)} position={blocks.length} onCancel={() => { setEditingBlockId(undefined); setCreatingBlock(false); }} onSaved={async () => { const wasEditing = Boolean(editingBlockId); setEditingBlockId(undefined); setCreatingBlock(false); await refresh(); onNotice(wasEditing ? 'Routine block updated. Existing daily logs were kept.' : 'Routine block saved. You can assign routines to it below.'); }} onError={onError} />
            : <ScheduleRuleForm key={editorRule?.id ?? `new-${editingRoutine?.id ?? editingLegacyRuleId}`} habits={editingRoutine ? [editingRoutine] : routines} blocks={blocks} rule={editorRule} initialHabitId={editingRoutine?.id} onCancel={() => { setEditingScheduleHabitId(undefined); setEditingLegacyRuleId(undefined); }} onSaved={async () => { setEditingScheduleHabitId(undefined); setEditingLegacyRuleId(undefined); await refresh(); window.dispatchEvent(new Event('softly-forward:project-data-changed')); }} onError={onError} onNotice={onNotice} />}
        </section>
      </div>}

      <div className="schedule-rules">
          {loading ? <p className="empty-state">Loading schedule…</p> : routines.length === 0 && rules.filter((rule) => !rule.habitId).length === 0 ? (
            <div className="empty-state compact-empty"><h3>No routine reminders yet</h3><p>Adding a habit does not add it to your schedule automatically.</p></div>
          ) : <>
            {normalizedRoutineSearch && visibleRoutines.length === 0 && <p className="empty-state compact-empty">No routines match “{routineSearch}”.</p>}
            {visibleRoutines.map((habit) => {
              const rule = rules.find((item) => item.habitId === habit.id);
              return <article className="schedule-rule-card" key={habit.id}>
                <div className="schedule-rule-copy"><span className="rule-indicator" aria-hidden="true">◷</span><div>{editingRoutineId === habit.id
                  ? <form className="inline-rename-form" onSubmit={(event) => { event.preventDefault(); void renameRoutine(habit); }}><label className="sr-only" htmlFor={`rename-routine-${habit.id}`}>New name for {habit.name}</label><input id={`rename-routine-${habit.id}`} value={routineNameDraft} onChange={(event) => setRoutineNameDraft(event.target.value)} maxLength={160} required autoFocus /><button className="button small primary" type="submit">Save</button><button className="button small" type="button" onClick={() => setEditingRoutineId(undefined)}>Cancel</button></form>
                  : <h3>{habit.name}</h3>}<p>{rule ? scheduleSummary(rule) : 'No schedule set'}</p></div></div>
                <div className="schedule-rule-actions">{editingRoutineId !== habit.id && <button className="text-button" type="button" onClick={() => { setEditingRoutineId(habit.id); setRoutineNameDraft(habit.name); }}>Rename</button>}{rule ? <><button className="text-button" type="button" onClick={() => setEditingScheduleHabitId(editingScheduleHabitId === habit.id ? undefined : habit.id)}>{editingScheduleHabitId === habit.id ? 'Close editor' : 'Edit schedule'}</button><button className="text-button danger-text" type="button" onClick={() => void removeRule(rule)}>Remove schedule</button></> : <><button className="text-button" type="button" onClick={() => setEditingScheduleHabitId(editingScheduleHabitId === habit.id ? undefined : habit.id)}>{editingScheduleHabitId === habit.id ? 'Close editor' : 'Add schedule'}</button><button className="text-button danger-text" type="button" onClick={() => void deleteRoutine(habit)}>Delete routine</button></>}</div>
              </article>;
            })}
            {rules.filter((rule) => !rule.habitId && (!normalizedRoutineSearch || rule.name.toLocaleLowerCase().includes(normalizedRoutineSearch))).map((rule) => <article className="schedule-rule-card" key={rule.id}><div className="schedule-rule-copy"><span className="rule-indicator" aria-hidden="true">◷</span><div><h3>{rule.name}</h3><p>Needs a routine link</p></div></div><div className="schedule-rule-actions"><button className="text-button" type="button" onClick={() => setEditingLegacyRuleId(rule.id)}>Edit</button><button className="text-button danger-text" type="button" onClick={() => void removeRule(rule)}>Remove</button></div></article>)}
          </>}
      </div>
      <p className="backup-note">The current rules shape future Today views. Existing routine logs and DayReviews keep their original dates.</p>
    </section>
  );
}

export function JournalPanel({ localDate, onDateChange, finishReason, onError, onNotice, onBackToToday }: DailyPanelProps & {
  finishReason: FinishReason;
  onBackToToday: () => void;
}) {
  type Outcome = 'done' | 'missed' | 'late';
  type FinishRow = { id: string; kind: 'routine' | 'task'; title: string; timeOfDay?: string; outcome?: Outcome; reason: string };
  const [reflection, setReflection] = useState('');
  const [mood, setMood] = useState<DayReview['mood']>();
  const [finishRows, setFinishRows] = useState<FinishRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadedDate, setLoadedDate] = useState('');
  const [savedReview, setSavedReview] = useState<DayReview>();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [finished, setFinished] = useState(false);

  async function refresh() {
    setLoading(true);
    const [reviews, habits, rules, logs, tasks, occurrences] = await Promise.all([
      dayReviewsRepository.list(), habitsRepository.list(), scheduleRulesRepository.list(), habitLogsRepository.list(),
      tasksRepository.list(), taskOccurrencesRepository.list(),
    ]);
    const review = reviews.find((item) => item.localDate === localDate);
    setReflection(review?.reflection ?? '');
    setMood(review?.mood);
    setSavedReview(review);
    const routineById = new Map(resolveScheduledHabits(rules, habits, localDate).map(({ habit, rule }) => [habit.id, { title: habit.name, timeOfDay: rule.timeOfDay }]));
    const habitById = new Map(habits.map((habit) => [habit.id, habit]));
    const taskById = new Map(tasks.map((task) => [task.id, task]));
    const dayLogs = logs.filter((log) => log.localDate === localDate && habitById.get(log.habitId)?.kind === 'routine');
    const dayOccurrences = occurrences.filter((item) => item.localDate === localDate);
    for (const log of dayLogs) {
      const habit = habitById.get(log.habitId);
      if (habit && !routineById.has(habit.id)) routineById.set(habit.id, { title: habit.name, timeOfDay: rules.find((rule) => rule.habitId === habit.id)?.timeOfDay });
    }
    for (const id of [...(review?.completedHabitIds ?? []), ...(review?.missedActivities.flatMap((item) => item.habitId ? [item.habitId] : []) ?? []), ...(review?.lateActivities.flatMap((item) => item.habitId ? [item.habitId] : []) ?? [])]) {
      const habit = habitById.get(id);
      if (habit && !routineById.has(id)) routineById.set(id, { title: habit.name, timeOfDay: rules.find((rule) => rule.habitId === id)?.timeOfDay });
    }
    const taskIds = new Set([
      ...resolveScheduledTasks(tasks, occurrences, localDate).map(({ task }) => task.id),
      ...dayOccurrences.map((item) => item.taskId),
      ...(review?.completedTaskIds ?? []),
      ...(review?.missedActivities.flatMap((item) => item.taskId ? [item.taskId] : []) ?? []),
      ...(review?.lateActivities.flatMap((item) => item.taskId ? [item.taskId] : []) ?? []),
    ]);
    const rows: FinishRow[] = [
      ...[...routineById.entries()].map(([id, data]) => {
        const log = dayLogs.find((item) => item.habitId === id);
        const missed = review?.missedActivities.find((item) => item.habitId === id);
        const late = review?.lateActivities.find((item) => item.habitId === id);
        return { id: `routine:${id}`, kind: 'routine' as const, title: data.title, ...(data.timeOfDay ? { timeOfDay: data.timeOfDay } : {}), outcome: late ? 'late' as const : missed || log?.status === 'skipped' ? 'missed' as const : log?.status === 'completed' || review?.completedHabitIds.includes(id) ? 'done' as const : undefined, reason: late?.reason ?? missed?.reason ?? log?.reason ?? '' };
      }),
      ...[...taskIds].flatMap((id) => {
        const task = taskById.get(id);
        if (!task) return [];
        const occurrence = dayOccurrences.find((item) => item.taskId === id);
        const missed = review?.missedActivities.find((item) => item.taskId === id);
        const late = review?.lateActivities.find((item) => item.taskId === id);
        return [{ id: `task:${id}`, kind: 'task' as const, title: task.title, ...(task.timeOfDay ? { timeOfDay: task.timeOfDay } : {}), outcome: late ? 'late' as const : missed || occurrence?.status === 'skipped' ? 'missed' as const : occurrence?.status === 'completed' || review?.completedTaskIds.includes(id) ? 'done' as const : undefined, reason: late?.reason ?? missed?.reason ?? occurrence?.reason ?? '' }];
      }),
    ].sort((left, right) => (left.timeOfDay ?? '99:99').localeCompare(right.timeOfDay ?? '99:99') || left.title.localeCompare(right.title));
    setFinishRows(rows);
    setLoadedDate(localDate);
    setLoading(false);
  }

  useEffect(() => {
    setFinished(false);
    setConfirmOpen(false);
    void refresh().catch((cause: unknown) => { setLoading(false); onError(cause); });
  }, [localDate]);

  const isToday = localDate === localDateToday();

  function updateFinishRow(id: string, changes: Partial<Pick<FinishRow, 'outcome' | 'reason'>>) {
    setFinishRows((rows) => rows.map((row) => row.id === id ? { ...row, ...changes, ...(changes.outcome && changes.outcome !== 'missed' && changes.outcome !== 'late' ? { reason: '' } : {}) } : row));
  }

  const finishRowsReady = finishRows.every((row) => row.outcome && (row.outcome === 'done' || row.reason.trim()));

  function reviewDay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loadedDate !== localDate || !isToday) {
      onError(new Error('Only today can be finished. Historical and future days are read-only.'));
      return;
    }
    if (!finishRowsReady) {
      onError(new Error('Choose how each planned routine or task went, and add a reason for anything missed or completed late.'));
      return;
    }
    setConfirmOpen(true);
  }

  async function confirmFinishDay() {
    if (!isToday || loadedDate !== localDate) {
      onError(new Error('Only today can be finished. Historical and future days are read-only.'));
      setConfirmOpen(false);
      return;
    }
    setBusy(true);
    try {
      const review = await dayReviewsRepository.finishDay({
        localDate,
        reflection,
        ...(mood ? { mood } : {}),
        finishReason,
        completedHabitIds: finishRows.filter((row) => row.kind === 'routine' && row.outcome !== 'missed').map((row) => row.id.slice('routine:'.length)),
        completedTaskIds: finishRows.filter((row) => row.kind === 'task' && row.outcome !== 'missed').map((row) => row.id.slice('task:'.length)),
        missedActivities: finishRows.filter((row) => row.outcome === 'missed').map((row) => ({ ...(row.kind === 'routine' ? { habitId: row.id.slice('routine:'.length) } : { taskId: row.id.slice('task:'.length) }), activity: row.title, reason: row.reason.trim() })),
        lateActivities: finishRows.filter((row) => row.outcome === 'late').map((row) => ({ ...(row.kind === 'routine' ? { habitId: row.id.slice('routine:'.length) } : { taskId: row.id.slice('task:'.length) }), activity: row.title, reason: row.reason.trim() })),
      });
      window.dispatchEvent(new Event(habitLogChangedEvent));
      setSavedReview(review);
      refreshAppReminders();
      setConfirmOpen(false);
      setFinished(true);
      onNotice('Day review saved. Semoga tidurmu nyenyak.');
    } catch (cause) {
      onError(cause);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="content-section journal-section" aria-labelledby="journal-heading">
      <div className="section-heading"><div><p className="eyebrow">{!isToday ? 'Journal archive' : finishReason === 'all_complete' ? 'You completed your plan' : finishReason === 'bedtime' ? 'Bedtime review' : 'Finish day'}</p><h2 id="journal-heading">{!isToday ? 'Day reflection' : finishReason === 'all_complete' ? 'A moment to reflect' : finishReason === 'bedtime' ? 'Close out today' : 'Daily journal'}</h2></div><DatePicker localDate={localDate} onDateChange={onDateChange} /></div>
      <p className="section-intro">{!isToday ? 'Read your reflection for this date.' : 'One journal for the whole day. Mark planned work below, then write your reflection.'}</p>
      {!isToday && <div className="inline-note read-only-note" role="note">This is a past or future day. Its journal can be viewed here, but only today can be edited or finished.</div>}

      {finished ? (
        <div className="finish-success" role="status">
          <span className="finish-success-icon" aria-hidden="true">✓</span>
          <p className="eyebrow">Day review saved</p>
          <h3>Your day is saved.</h3>
          <p>{finishReason === 'bedtime' ? 'Semoga tidurmu nyenyak malam ini.' : 'Terima kasih sudah meluangkan waktu untuk mengevaluasi harimu.'}</p>
          <div className="finish-success-summary"><span>{finishRows.filter((row) => row.outcome === 'done').length} done</span><span>{finishRows.filter((row) => row.outcome === 'missed').length} missed</span><span>{finishRows.filter((row) => row.outcome === 'late').length} late</span></div>
          <button className="button primary" type="button" onClick={onBackToToday}>Back to Today</button>
        </div>
      ) : (
        <form className="journal-form" onSubmit={reviewDay}>
          <fieldset className="journal-fields" disabled={!isToday || loading || loadedDate !== localDate}>
            <fieldset className="mood-picker"><legend>How did today feel? <span className="optional-label">optional</span></legend><div className="mood-options">{([['great', 'Great'], ['good', 'Good'], ['okay', 'Okay'], ['low', 'Low'], ['rough', 'Rough']] as const).map(([value, label]) => <button key={value} type="button" className={mood === value ? 'choice selected' : 'choice'} aria-pressed={mood === value} onClick={() => setMood((current) => current === value ? undefined : value)}>{label}</button>)}</div></fieldset>
            {isToday && <details className="finish-outcomes" open>
              <summary>How did your plan go? <span>{finishRows.filter((row) => row.outcome).length}/{finishRows.length} reviewed</span></summary>
              {finishRows.length ? <div className="finish-outcomes-list">{finishRows.map((row) => {
                const isPast = Boolean(row.timeOfDay && row.timeOfDay < `${String(new Date().getHours()).padStart(2, '0')}:${String(new Date().getMinutes()).padStart(2, '0')}` && !row.outcome);
                return <article className={`finish-item${row.outcome === 'missed' ? ' missed' : row.outcome === 'late' ? ' late' : row.outcome === 'done' ? ' completed' : ''}`} key={row.id}>
                  <div className="finish-item-heading"><span className="finish-item-kind">{row.kind === 'routine' ? 'Routine' : 'Task'}{row.timeOfDay ? ` · ${row.timeOfDay}` : ''}</span><h4>{row.title}</h4>{isPast && <span className="finish-overdue-hint">Past scheduled time</span>}</div>
                  <div className="finish-outcome-actions" role="group" aria-label={`Outcome for ${row.title}`}>
                    <button type="button" className={row.outcome === 'done' ? 'selected' : ''} aria-pressed={row.outcome === 'done'} onClick={() => updateFinishRow(row.id, { outcome: 'done' })}>Done</button>
                    <button type="button" className={row.outcome === 'missed' ? 'selected' : ''} aria-pressed={row.outcome === 'missed'} onClick={() => updateFinishRow(row.id, { outcome: 'missed' })}>Didn’t happen</button>
                    <button type="button" className={row.outcome === 'late' ? 'selected' : ''} aria-pressed={row.outcome === 'late'} onClick={() => updateFinishRow(row.id, { outcome: 'late' })}>Done late</button>
                  </div>
                  {row.outcome === 'missed' && <label className="reason-field">Why didn’t it happen?<input aria-label="Why didn’t it happen?" value={row.reason} onChange={(event) => updateFinishRow(row.id, { reason: event.target.value })} maxLength={2000} placeholder="Add a short reason" required /></label>}
                  {row.outcome === 'late' && <label className="reason-field">Why was it late?<input aria-label="Why was it late?" value={row.reason} onChange={(event) => updateFinishRow(row.id, { reason: event.target.value })} maxLength={2000} placeholder="Add a short reason" required /></label>}
                </article>;
              })}</div> : <p className="finish-outcomes-empty">No routines or scheduled tasks for this day.</p>}
            </details>}
            <label className="journal-field">Today’s journal
              <textarea aria-label="What stood out today?" value={reflection} onChange={(event) => setReflection(event.target.value)} maxLength={8000} rows={10} placeholder="Write something beautiful… What went well? What got in the way? What do you want to remember?" />
            </label>
          </fieldset>

          <div className="journal-actions"><p>Routine and task history stay attached to their original dates.</p><button className="button primary" type="submit" disabled={!isToday || busy || loading || loadedDate !== localDate || !finishRowsReady}>{busy ? 'Saving…' : savedReview ? 'Save changes and finish day' : 'Review and finish day'}</button></div>
        </form>
      )}

      {confirmOpen && <div className="modal-backdrop"><section className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="finish-confirm-title">
        <p className="eyebrow">One last check</p><h3 id="finish-confirm-title">Finish this day?</h3>
        <p>Save this journal entry for {formatDate(localDate)} and close out the day?</p>
        <p className="muted">Your reflection, routine outcomes, missed reasons, and task history will be saved together.</p>
        <div className="confirm-actions"><button className="button" type="button" disabled={busy} onClick={() => setConfirmOpen(false)}>Go back</button><button className="button primary" type="button" disabled={busy} onClick={() => void confirmFinishDay()}>{busy ? 'Saving…' : 'Confirm and finish day'}</button></div>
      </section></div>}
    </section>
  );
}
