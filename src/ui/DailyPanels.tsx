import { useEffect, useState, type FormEvent } from 'react';
import type { DayReview, Habit, HabitLogStatus, Project, ScheduleRule, Task, TaskOccurrence } from '../data/domain';
import type { CalendarEvent } from '../data/domain';
import { findTimeConflicts, resolveScheduledHabits, resolveScheduledTasks } from '../data/schedule';
import { getFlowNotificationPermission, refreshFlowReminders, reminderSettingsChangedEvent, requestFlowNotificationPermission } from '../native/desktop';
import {
  dayReviewsRepository,
  calendarEventsRepository,
  habitLogsRepository,
  habitsRepository,
  lifeAreasRepository,
  projectsRepository,
  scheduleRulesRepository,
  taskOccurrencesRepository,
  tasksRepository,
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

function happenedAfterSchedule(scheduledTime: string | undefined, completedAt: string | undefined): boolean {
  return Boolean(scheduledTime && completedAt && localTimeOf(completedAt) > scheduledTime);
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

export function TodayPanel({ localDate, onDateChange, onError, onNotice, onOpenJournal, onOpenSchedule, onOpenProjects, onOpenCalendar }: DailyPanelProps & {
  onOpenJournal: (reason: FinishReason) => void;
  onOpenSchedule: () => void;
  onOpenProjects: () => void;
  onOpenCalendar: () => void;
}) {
  const [habits, setHabits] = useState<Habit[]>([]);
  const [rules, setRules] = useState<ScheduleRule[]>([]);
  const [logs, setLogs] = useState<Awaited<ReturnType<typeof habitLogsRepository.list>>>([]);
  const [reviews, setReviews] = useState<DayReview[]>([]);
  const [areas, setAreas] = useState<Awaited<ReturnType<typeof lifeAreasRepository.list>>>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [taskOccurrences, setTaskOccurrences] = useState<TaskOccurrence[]>([]);
  const [calendarEvents, setCalendarEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [bedtime, setBedtime] = useState(() => window.localStorage.getItem('flow-bedtime') ?? '22:00');
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | 'unsupported'>('default');
  const [remindersEnabled, setRemindersEnabled] = useState(() => window.localStorage.getItem('flow-reminders-enabled') === 'true');
  const [now, setNow] = useState(() => new Date());

  async function refresh() {
    const [nextHabits, nextRules, nextLogs, nextReviews, nextAreas, nextProjects, nextTasks, nextOccurrences, nextEvents] = await Promise.all([
      habitsRepository.list(), scheduleRulesRepository.list(), habitLogsRepository.list(), dayReviewsRepository.list(),
      lifeAreasRepository.list(), projectsRepository.list(), tasksRepository.list(), taskOccurrencesRepository.list(), calendarEventsRepository.list(),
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
    setLoading(false);
  }

  useEffect(() => {
    void refresh().catch((cause: unknown) => { setLoading(false); onError(cause); });
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    void getFlowNotificationPermission().then((permission) => {
      if (active) setNotificationPermission(permission);
    }).catch(onError);
    return () => { active = false; };
  }, []);

  function updateBedtime(value: string) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return;
    setBedtime(value);
    window.localStorage.setItem('flow-bedtime', value);
    window.dispatchEvent(new Event(reminderSettingsChangedEvent));
  }

  async function enableNotifications() {
    try {
      const permission = await requestFlowNotificationPermission();
      setNotificationPermission(permission);
      if (permission === 'granted') {
        window.localStorage.setItem('flow-reminders-enabled', 'true');
        setRemindersEnabled(true);
        window.dispatchEvent(new Event(reminderSettingsChangedEvent));
        onNotice('Routine and bedtime reminders are enabled.');
      }
    } catch (cause) { onError(cause); }
  }

  function disableNotifications() {
    window.localStorage.setItem('flow-reminders-enabled', 'false');
    setRemindersEnabled(false);
    window.dispatchEvent(new Event(reminderSettingsChangedEvent));
    onNotice('Routine and bedtime reminders are turned off.');
  }

  async function setStatus(habitId: string, status: HabitLogStatus) {
    try {
      await habitLogsRepository.upsert({ habitId, localDate, status });
      await refresh();
      refreshFlowReminders();
      onNotice(`Routine log saved for ${localDate}.`);
    } catch (cause) {
      onError(cause);
    }
  }

  async function setTaskStatus(task: Task, status: 'completed' | 'skipped', reason = '') {
    const skipReason = status === 'skipped' ? (reason.trim() || window.prompt('Why is this task occurrence not happening?')?.trim() || '') : '';
    if (status === 'skipped' && !skipReason) return;
    try {
      await taskOccurrencesRepository.upsert({ taskId: task.id, localDate, status, ...(status === 'skipped' ? { reason: skipReason } : {}) });
      await refresh();
      refreshFlowReminders();
      onNotice(`Task occurrence saved for ${localDate}.`);
    } catch (cause) { onError(cause); }
  }

  const scheduled = resolveScheduledHabits(rules, habits, localDate);
  const scheduledTasks = resolveScheduledTasks(tasks, taskOccurrences, localDate);
  const logsByHabit = new Map(logs.filter((log) => log.localDate === localDate).map((log) => [log.habitId, log]));
  const taskProjects = new Map(projects.map((project) => [project.id, project]));
  const areaNames = new Map(areas.map((area) => [area.id, area.name]));
  const dayReview = reviews.find((review) => review.localDate === localDate);
  const hasReview = Boolean(dayReview);
  const eventsForDate = calendarEvents.filter((event) => event.localDate <= localDate && (event.endLocalDate ?? event.localDate) >= localDate).sort((left, right) => {
    const leftContinues = left.localDate < localDate;
    const rightContinues = right.localDate < localDate;
    if (leftContinues !== rightContinues) return leftContinues ? -1 : 1;
    return (left.startTime ?? '').localeCompare(right.startTime ?? '');
  });
  const todayDate = localDateToday();
  const isToday = localDate === todayDate;
  const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const allPlannedItemsComplete = localDate === localDateToday()
    && scheduled.length + scheduledTasks.length > 0
    && scheduled.every(({ habit }) => logsByHabit.get(habit.id)?.status === 'completed')
    && scheduledTasks.every(({ occurrence }) => occurrence?.status === 'completed');
  const routineGroups = [
    { key: 'morning', label: 'Morning', items: scheduled.filter(({ rule }) => Boolean(rule.timeOfDay && rule.timeOfDay < '09:00')) },
    { key: 'workday', label: 'Workday', items: scheduled.filter(({ rule }) => Boolean(rule.timeOfDay && rule.timeOfDay >= '09:00' && rule.timeOfDay < '18:00')) },
    { key: 'evening', label: 'Evening', items: scheduled.filter(({ rule }) => Boolean(rule.timeOfDay && rule.timeOfDay >= '18:00')) },
    { key: 'flexible', label: 'Flexible', items: scheduled.filter(({ rule }) => !rule.timeOfDay) },
  ].filter((group) => group.items.length > 0);
  const currentRoutineGroup = currentTime < '09:00' ? 'morning' : currentTime < '18:00' ? 'workday' : 'evening';
  const bedtimeReached = localDate === todayDate && currentTime >= bedtime;
  const finishPromptReason: FinishReason | undefined = bedtimeReached ? 'bedtime' : allPlannedItemsComplete ? 'all_complete' : undefined;
  const selectedDayTimeline = [
    ...scheduled.flatMap(({ habit, rule }) => rule.timeOfDay ? [{ id: `routine-${habit.id}`, time: rule.timeOfDay, label: habit.name, durationMinutes: rule.durationMinutes }] : []),
    ...scheduledTasks.flatMap(({ task }) => task.timeOfDay ? [{ id: `task-${task.id}`, time: task.timeOfDay, label: task.title, durationMinutes: task.durationMinutes }] : []),
  ];
  const conflicts = findTimeConflicts(selectedDayTimeline.map(({ id, time, label, durationMinutes }) => ({ id, timeOfDay: time, label, durationMinutes })));
  if (!loading && isToday && dayReview) {
    const isBedtime = dayReview.finishReason === 'bedtime';
    return <section className="content-section day-closed-section" aria-labelledby="today-heading">
      <p className="eyebrow">Today · {formatDate(localDate)}</p>
      <div className="day-closed-card" role="status">
        <span className="day-closed-icon" aria-hidden="true">{isBedtime ? '☾' : '✓'}</span>
        <h2 id="today-heading">{isBedtime ? 'Good night' : 'Hari ini sudah selesai'}</h2>
        <p>{isBedtime ? 'Semoga tidurmu nyenyak malam ini.' : 'Rencanamu dan refleksi hari ini sudah tersimpan.'}</p>
        <button className="button" type="button" onClick={() => onOpenJournal(dayReview.finishReason ?? 'manual')}>Lihat jurnal hari ini</button>
      </div>
    </section>;
  }

  return (
    <section className={`content-section daily-section ${isToday ? '' : 'read-only-day'}`} aria-labelledby="today-heading">
      <div className="section-heading">
        <div><p className="eyebrow">Your routine agenda</p><h2 id="today-heading">{localDate === localDateToday() ? 'Today' : formatDate(localDate)}</h2></div>
        <div className="date-tools"><DatePicker localDate={localDate} onDateChange={onDateChange} />
          {localDate !== localDateToday() && <button className="text-button" onClick={() => onDateChange(localDateToday())}>Back to today</button>}
        </div>
      </div>
      <p className="section-intro">See the routines, project work, and calendar events planned for this date. Independent habits stay in their own tracker.</p>
      {!isToday && <div className="inline-note read-only-note" role="note">You’re viewing another date. Its plan and history are read-only; check-ins and Finish Day are available for today.</div>}

      <details className="advanced-details today-preferences">
        <summary>Reminder and finish day settings</summary>
        <div className="today-tools">
          <label className="date-picker">Finish day time<input aria-label="Finish day time" type="time" value={bedtime} onChange={(event) => updateBedtime(event.target.value)} /></label>
          {remindersEnabled && notificationPermission === 'granted'
            ? <button className="button small" type="button" onClick={disableNotifications}>Reminders on · Turn off</button>
            : <button className="button small" type="button" onClick={() => void enableNotifications()}>{notificationPermission === 'unsupported' ? 'Notifications unavailable' : notificationPermission === 'denied' ? 'Allow notifications in system settings' : 'Enable reminders'}</button>}
        </div>
      </details>

      <section className="today-events" aria-labelledby="today-events-heading">
        <header className="today-events-header"><div><p className="eyebrow">Appointments and outings</p><h3 id="today-events-heading">Calendar {eventsForDate.length > 0 && <span>{eventsForDate.length}</span>}</h3></div><button className="text-button" type="button" onClick={onOpenCalendar}>Open calendar <span aria-hidden="true">→</span></button></header>
        {eventsForDate.length ? <div className="today-event-list">{eventsForDate.map((event) => <article className={`today-event ${localDate > event.localDate ? 'continuing-event' : ''}`} key={event.id}><span className="today-event-time">{calendarEventTime(event, localDate)}</span><div className="today-event-copy"><strong>{event.title}</strong>{event.location && <p>{event.location}</p>}</div></article>)}</div> : <p className="today-events-empty">No events planned for this date.</p>}
      </section>

      {conflicts.length > 0 && <div className="inline-note conflict-note" role="status"><strong>Time overlap:</strong> {conflicts.map(([left, right]) => `${left.label} overlaps ${right.label}`).join('; ')}. Adjust the start time or duration in Schedule or Projects &amp; tasks.</div>}

      {loading ? <p className="empty-state">Loading today’s agenda…</p> : scheduled.length === 0 && scheduledTasks.length === 0 ? (
        <div className="empty-state"><span className="empty-icon" aria-hidden="true">◷</span><h3>No routines or tasks planned</h3><p>Events stay visible above. Add a routine or a dated project task here.</p><div className="empty-actions"><button className="button" onClick={onOpenSchedule}>Set up a routine</button><button className="button" onClick={onOpenProjects}>Schedule a task</button></div></div>
      ) : (
        <div className="today-agenda">
          {scheduled.length > 0 && <section className="agenda-section" aria-labelledby="routines-today-heading"><div className="agenda-section-heading"><h3 id="routines-today-heading">Routines</h3><span>{scheduled.length} planned</span></div><div className="routine-groups">
          {routineGroups.map((group) => <details className="routine-group" key={group.key} open={localDate === todayDate && (group.key === currentRoutineGroup || routineGroups.length === 1)}>
            <summary><span className="routine-group-name">{group.label}</span><span className="routine-group-count">{group.items.length} {group.items.length === 1 ? 'routine' : 'routines'}</span><span className="routine-group-progress">{group.items.filter(({ habit }) => logsByHabit.get(habit.id)?.status === 'completed').length}/{group.items.length} done</span></summary>
            <div className="agenda-list">{group.items.map(({ habit, rule }) => {
            const log = logsByHabit.get(habit.id);
            const overdue = isToday && Boolean(rule.timeOfDay && currentTime > rule.timeOfDay && log?.status !== 'completed' && log?.status !== 'skipped');
            const completedLate = happenedAfterSchedule(rule.timeOfDay, log?.completedAt);
            return (
              <article className={`agenda-card routine-agenda-card ${overdue ? 'overdue' : ''}`} key={rule.id}>
                <div className="agenda-card-heading">
                  <div className="agenda-title"><span className={`status-dot ${log?.status ?? 'unlogged'}`} aria-hidden="true" /><div><h3>{habit.name}</h3><p className="muted">{areaNames.get(habit.lifeAreaId ?? '') ?? 'Unassigned area'} · Routine{rule.durationMinutes ? ` · ${rule.durationMinutes} min` : ''}</p></div></div>
                  <div className="agenda-meta">{rule.timeOfDay ? <time>{rule.timeOfDay}</time> : <span>Any time</span>}<span className="status-label">{completedLate ? 'completed late' : log?.status ?? 'not tracked'}</span>{log?.completedAt && <span className="completion-time">checked {localTimeOf(log.completedAt)}</span>}</div>
                </div>
                {overdue && <p className="overdue-label" role="status">Past its planned time · {rule.timeOfDay}</p>}
                {completedLate && <p className="late-completion-label">Completed after its planned time.</p>}
                <div className="status-actions" aria-label={`Track ${habit.name} for ${localDate}`}>
                  <button disabled={!isToday} className={log?.status === 'completed' ? 'choice selected' : 'choice'} onClick={() => void setStatus(habit.id, 'completed')} aria-pressed={log?.status === 'completed'}>Done</button>
                  <button disabled={!isToday} className={log?.status === 'pending' ? 'choice selected' : 'choice'} onClick={() => void setStatus(habit.id, 'pending')} aria-pressed={log?.status === 'pending'}>Pending</button>
                  <button disabled={!isToday} className={log?.status === 'skipped' ? 'choice selected' : 'choice'} onClick={() => void setStatus(habit.id, 'skipped')} aria-pressed={log?.status === 'skipped'}>Skipped</button>
                </div>
                {log?.status === 'skipped' && <p className="missed-reason">{log.reason ?? 'You can add the reason in Finish Day.'}</p>}
              </article>
            );
          })}</div>
          </details>)}
          </div></section>}
          {scheduledTasks.length > 0 && <section className="agenda-section" aria-labelledby="tasks-today-heading"><div className="agenda-section-heading"><h3 id="tasks-today-heading">Project tasks</h3><span>{scheduledTasks.filter(({ occurrence }) => occurrence?.status === 'completed').length}/{scheduledTasks.length} complete</span></div><div className="agenda-list">
            {scheduledTasks.map(({ task, occurrence }) => {
              const project = taskProjects.get(task.projectId);
              const areaName = areaNames.get(project?.lifeAreaId ?? '') ?? 'Unassigned area';
              const overdue = isToday && Boolean(task.timeOfDay && currentTime > task.timeOfDay && !occurrence);
              const completedLate = happenedAfterSchedule(task.timeOfDay, occurrence?.completedAt);
              return <article className={`agenda-card task-agenda-card ${occurrence?.status ?? 'unlogged'} ${overdue ? 'overdue' : ''}`} key={task.id}>
                <div className="agenda-card-heading"><div className="agenda-title"><span className={`status-dot ${occurrence?.status ?? 'unlogged'}`} aria-hidden="true" /><div><h3>{task.title}</h3><p className="muted">{areaName} · {project?.name ?? 'Project'}{task.durationMinutes ? ` · ${task.durationMinutes} min` : ''}</p></div></div><div className="agenda-meta">{task.timeOfDay ? <time>{task.timeOfDay}</time> : <span>Unscheduled time</span>}<span className="status-label">{completedLate ? 'completed late' : occurrence?.status ?? 'to do'}</span>{occurrence?.completedAt && <span className="completion-time">checked {localTimeOf(occurrence.completedAt)}</span>}</div></div>
                {overdue && <p className="overdue-label" role="status">Past its planned time · {task.timeOfDay}</p>}
                {completedLate && <p className="late-completion-label">Completed after its planned time.</p>}
                <div className="status-actions"><button disabled={!isToday} className={occurrence?.status === 'completed' ? 'choice selected' : 'choice'} onClick={() => void setTaskStatus(task, 'completed')}>Done</button><button disabled={!isToday} className={occurrence?.status === 'skipped' ? 'choice selected' : 'choice'} onClick={() => void setTaskStatus(task, 'skipped', occurrence?.reason ?? '')}>Skip occurrence</button></div>
                {occurrence?.status === 'skipped' && occurrence.reason && <p className="missed-reason">{occurrence.reason}</p>}
              </article>;
            })}
          </div></section>}
        </div>
      )}

      {finishPromptReason && <div className={`finish-prompt ${finishPromptReason}`} role="status"><div><p className="eyebrow">{finishPromptReason === 'bedtime' ? 'Your day is winding down' : 'Planned work complete'}</p><h3>{finishPromptReason === 'bedtime' ? 'Ready to finish the day?' : 'You finished everything planned.'}</h3><p>{finishPromptReason === 'bedtime' ? 'Review your routines, mood, and what you want to remember.' : 'Take a moment to reflect before adding anything else.'}</p></div><button className="button primary" onClick={() => onOpenJournal(finishPromptReason)}>Open Finish Day</button></div>}

      <div className="daily-footer">
        <p>{hasReview ? 'A journal entry exists for this date.' : 'Skipped routines keep their reason; tasks stay with their project.'}</p>
        {isToday
          ? <button className="button primary" onClick={() => onOpenJournal('manual')}>Finish day <span aria-hidden="true">→</span></button>
          : <button className="button" onClick={() => onDateChange(todayDate)}>Back to today <span aria-hidden="true">→</span></button>}
      </div>
    </section>
  );
}

type ScheduleFormProps = {
  habits: Habit[];
  rule?: ScheduleRule;
  onCancel: () => void;
  onSaved: (rule: ScheduleRule) => Promise<void> | void;
  onError: (error: unknown) => void;
  onNotice: (message: string) => void;
};

function ScheduleRuleForm({ habits, rule, onCancel, onSaved, onError, onNotice }: ScheduleFormProps) {
  const [habitId, setHabitId] = useState(rule?.habitId ?? habits[0]?.id ?? '');
  const [timeOfDay, setTimeOfDay] = useState(rule?.timeOfDay ?? '');
  const [durationMinutes, setDurationMinutes] = useState(rule?.durationMinutes !== undefined ? String(rule.durationMinutes) : '30');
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
      const changes = { name: habit.name, habitId, enabled: true, applicability, durationMinutes: duration, ...(timeOfDay ? { timeOfDay } : { timeOfDay: undefined }) };
      const saved = rule
        ? await scheduleRulesRepository.update(rule.id, changes)
        : await scheduleRulesRepository.create(changes);
      await onSaved(saved);
      refreshFlowReminders();
      onNotice(rule ? 'Schedule updated. Existing habit logs and journal entries were left as they are.' : 'Routine added to the schedule.');
    } catch (cause) {
      onError(cause);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="schedule-form" onSubmit={(event) => void saveRule(event)}>
      <div className="form-heading"><div><p className="eyebrow">{rule ? 'Change a reminder' : 'Plan a routine'}</p><h3>{rule ? 'Edit schedule' : 'Add to schedule'}</h3></div>{rule && <button className="text-button" type="button" onClick={onCancel}>Cancel</button>}</div>
      <div className="form-grid">
        <label>Routine
          <select value={habitId} onChange={(event) => setHabitId(event.target.value)} required>
            {habits.length === 0 ? <option value="">Create a routine first</option> : habits.map((habit) => <option key={habit.id} value={habit.id}>{habit.name}</option>)}
          </select>
        </label>
        <label>Reminder time <span className="optional-label">optional</span>
          <input type="time" value={timeOfDay} onChange={(event) => setTimeOfDay(event.target.value)} />
        </label>
      </div>
      <label className="duration-field">Planned duration (minutes; 0 = moment)<input type="number" min="0" max="1440" value={durationMinutes} onChange={(event) => setDurationMinutes(event.target.value)} required /></label>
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

export function SchedulePanel({ onError, onNotice }: Pick<DailyPanelProps, 'onError' | 'onNotice'>) {
  const [habits, setHabits] = useState<Habit[]>([]);
  const [areas, setAreas] = useState<Awaited<ReturnType<typeof lifeAreasRepository.list>>>([]);
  const [rules, setRules] = useState<ScheduleRule[]>([]);
  const [editingRuleId, setEditingRuleId] = useState<string | undefined>();
  const [routineName, setRoutineName] = useState('');
  const [routineAreaId, setRoutineAreaId] = useState('');
  const [loading, setLoading] = useState(true);

  async function refresh() {
    const [nextHabits, nextRules, nextAreas] = await Promise.all([habitsRepository.list(), scheduleRulesRepository.list(), lifeAreasRepository.list()]);
    setHabits(nextHabits);
    setRules(nextRules);
    setAreas(nextAreas);
    setLoading(false);
  }

  useEffect(() => {
    void refresh().catch((cause: unknown) => { setLoading(false); onError(cause); });
  }, []);

  async function removeRule(rule: ScheduleRule) {
    if (!window.confirm('Remove this reminder from the schedule? Habit logs and journal history stay saved.')) return;
    try {
      await scheduleRulesRepository.delete(rule.id);
      if (editingRuleId === rule.id) setEditingRuleId(undefined);
      await refresh();
      refreshFlowReminders();
      onNotice('Schedule rule removed. Habit history was kept.');
    } catch (cause) {
      onError(cause);
    }
  }

  const rulesByHabit = new Set(rules.flatMap(({ habitId }) => habitId ? [habitId] : []));
  const routines = habits.filter((habit) => habit.kind === 'routine' || (!habit.kind && rulesByHabit.has(habit.id)));
  const editingRule = rules.find((rule) => rule.id === editingRuleId);

  async function addRoutine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      await habitsRepository.create({ name: routineName.trim(), kind: 'routine', ...(routineAreaId ? { lifeAreaId: routineAreaId } : {}) });
      setRoutineName('');
      await refresh();
      onNotice('Routine saved. Choose its schedule below.');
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
      {routines.length > 0 && routines.every((habit) => rulesByHabit.has(habit.id)) && <p className="inline-note">Every routine already has a schedule. Edit its days below when plans change.</p>}
      {!loading && routines.length === 0 && <div className="inline-note">No routines yet. Add one above. Habits are managed separately.</div>}
      {!loading && rules.some((rule) => !rule.habitId) && <div className="inline-note legacy-note">Older schedule rules need to be linked to a habit. Edit each rule below and choose its matching habit.</div>}

      <div className="schedule-layout">
        <div className="schedule-rules">
          {loading ? <p className="empty-state">Loading schedule…</p> : rules.length === 0 ? (
            <div className="empty-state compact-empty"><h3>No routine reminders yet</h3><p>Adding a habit does not add it to your schedule automatically.</p></div>
          ) : rules.map((rule) => {
            const habit = habits.find((item) => item.id === rule.habitId);
            return (
              <article className="schedule-rule-card" key={rule.id}>
                <div className="schedule-rule-copy"><span className="rule-indicator" aria-hidden="true">◷</span><div><h3>{habit?.name ?? rule.name}</h3><p>{habit ? scheduleSummary(rule) : 'Needs a habit link'}</p></div></div>
                <div className="schedule-rule-actions"><button className="text-button" onClick={() => setEditingRuleId(rule.id)}>Edit</button><button className="text-button danger-text" onClick={() => void removeRule(rule)}>Remove</button></div>
              </article>
            );
          })}
        </div>
        {!loading && (!routines.every((habit) => rulesByHabit.has(habit.id)) || Boolean(editingRule)) && (
          <ScheduleRuleForm key={editingRule?.id ?? `new-${rules.length}`} habits={editingRule ? routines : routines.filter((habit) => !rulesByHabit.has(habit.id))} rule={editingRule} onCancel={() => setEditingRuleId(undefined)} onSaved={async () => { setEditingRuleId(undefined); await refresh(); }} onError={onError} onNotice={onNotice} />
        )}
      </div>
      <p className="backup-note">The current rules shape future Today views. Existing routine logs and DayReviews keep their original dates.</p>
    </section>
  );
}

type FinishOutcome = 'undecided' | 'completed' | 'late' | 'missed';
type FinishItemDraft = {
  key: string;
  kind: 'routine' | 'task';
  recordId: string;
  activity: string;
  scheduledAt?: string;
  outcome: FinishOutcome;
  reason: string;
  overdue: boolean;
};
type ExtraMissDraft = { key: string; activity: string; reason: string };

export function JournalPanel({ localDate, onDateChange, finishReason, onError, onNotice, onBackToToday }: DailyPanelProps & {
  finishReason: FinishReason;
  onBackToToday: () => void;
}) {
  const [reflection, setReflection] = useState('');
  const [mood, setMood] = useState<DayReview['mood']>();
  const [items, setItems] = useState<FinishItemDraft[]>([]);
  const [extraMisses, setExtraMisses] = useState<ExtraMissDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadedDate, setLoadedDate] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [finished, setFinished] = useState(false);

  async function refresh() {
    setLoading(true);
    const [habits, rules, logs, reviews, tasks, occurrences] = await Promise.all([
      habitsRepository.list(), scheduleRulesRepository.list(), habitLogsRepository.list(), dayReviewsRepository.list(),
      tasksRepository.list(), taskOccurrencesRepository.list(),
    ]);
    const review = reviews.find((item) => item.localDate === localDate);
    const dateLogs = logs.filter((log) => log.localDate === localDate);
    const dateOccurrences = occurrences.filter((item) => item.localDate === localDate);
    const logsByHabit = new Map(dateLogs.map((log) => [log.habitId, log]));
    const occurrencesByTask = new Map(dateOccurrences.map((item) => [item.taskId, item]));
    const reviewMissesByHabit = new Map((review?.missedActivities ?? []).flatMap((item) => item.habitId ? [[item.habitId, item] as const] : []));
    const reviewMissesByTask = new Map((review?.missedActivities ?? []).flatMap((item) => item.taskId ? [[item.taskId, item] as const] : []));
    const lateByHabit = new Map((review?.lateActivities ?? []).flatMap((item) => item.habitId ? [[item.habitId, item] as const] : []));
    const lateByTask = new Map((review?.lateActivities ?? []).flatMap((item) => item.taskId ? [[item.taskId, item] as const] : []));
    const completedHabitIds = new Set(review?.completedHabitIds ?? []);
    const completedTaskIds = new Set(review?.completedTaskIds ?? []);
    const habitById = new Map(habits.map((habit) => [habit.id, habit]));
    const ruleByHabitId = new Map(rules.flatMap((rule) => rule.habitId ? [[rule.habitId, rule] as const] : []));
    const scheduledHabits = resolveScheduledHabits(rules, habits, localDate);
    const scheduledTasks = resolveScheduledTasks(tasks, occurrences, localDate);
    const routineIds = new Set([
      ...scheduledHabits.map(({ habit }) => habit.id),
      ...dateLogs.filter((log) => habitById.get(log.habitId)?.kind === 'routine' || ruleByHabitId.has(log.habitId)).map((log) => log.habitId),
      ...reviewMissesByHabit.keys(), ...lateByHabit.keys(), ...completedHabitIds,
    ]);
    const taskIds = new Set([
      ...scheduledTasks.map(({ task }) => task.id),
      ...dateOccurrences.map((item) => item.taskId),
      ...reviewMissesByTask.keys(), ...lateByTask.keys(), ...completedTaskIds,
    ]);
    const now = new Date();
    const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const nextItems: FinishItemDraft[] = [
      ...[...routineIds].flatMap((habitId): FinishItemDraft[] => {
        const habit = habitById.get(habitId);
        if (!habit) return [];
        const rule = ruleByHabitId.get(habitId);
        const log = logsByHabit.get(habitId);
        const oldMiss = reviewMissesByHabit.get(habitId);
        const oldLate = lateByHabit.get(habitId);
        const lateByTimestamp = happenedAfterSchedule(rule?.timeOfDay, log?.completedAt);
        const outcome: FinishOutcome = oldMiss || log?.status === 'skipped' ? 'missed'
          : oldLate || lateByTimestamp ? 'late'
            : log?.status === 'completed' || completedHabitIds.has(habitId) ? 'completed' : 'undecided';
        return [{
          key: `routine:${habitId}`,
          kind: 'routine',
          recordId: habitId,
          activity: oldMiss?.activity ?? oldLate?.activity ?? habit.name,
          ...(rule?.timeOfDay ? { scheduledAt: rule.timeOfDay } : {}),
          outcome,
          reason: oldMiss?.reason ?? oldLate?.reason ?? log?.reason ?? '',
          overdue: localDate === localDateToday() && Boolean(rule?.timeOfDay && currentTime > rule.timeOfDay && log?.status !== 'completed' && log?.status !== 'skipped'),
        }];
      }),
      ...[...taskIds].flatMap((taskId): FinishItemDraft[] => {
        const task = tasks.find((item) => item.id === taskId);
        if (!task) return [];
        const occurrence = occurrencesByTask.get(taskId);
        const oldMiss = reviewMissesByTask.get(taskId);
        const oldLate = lateByTask.get(taskId);
        const lateByTimestamp = happenedAfterSchedule(task.timeOfDay, occurrence?.completedAt);
        const outcome: FinishOutcome = oldMiss || occurrence?.status === 'skipped' ? 'missed'
          : oldLate || lateByTimestamp ? 'late'
            : occurrence?.status === 'completed' || completedTaskIds.has(taskId) ? 'completed' : 'undecided';
        return [{
          key: `task:${taskId}`,
          kind: 'task',
          recordId: taskId,
          activity: oldMiss?.activity ?? oldLate?.activity ?? task.title,
          ...(task.timeOfDay ? { scheduledAt: task.timeOfDay } : {}),
          outcome,
          reason: oldMiss?.reason ?? oldLate?.reason ?? occurrence?.reason ?? '',
          overdue: localDate === localDateToday() && Boolean(task.timeOfDay && currentTime > task.timeOfDay && !occurrence),
        }];
      }),
    ].sort((left, right) => (left.scheduledAt ?? '99:99').localeCompare(right.scheduledAt ?? '99:99') || left.activity.localeCompare(right.activity));
    const nextExtraMisses = (review?.missedActivities ?? []).filter((item) => !item.habitId && !item.taskId).map((item) => ({
      key: globalThis.crypto.randomUUID(), activity: item.activity, reason: item.reason,
    }));
    setReflection(review?.reflection ?? '');
    setMood(review?.mood);
    setItems(nextItems);
    setExtraMisses(nextExtraMisses);
    setLoadedDate(localDate);
    setLoading(false);
  }

  useEffect(() => {
    setFinished(false);
    setConfirmOpen(false);
    void refresh().catch((cause: unknown) => { setLoading(false); onError(cause); });
  }, [localDate]);

  const isToday = localDate === localDateToday();

  function updateItem(key: string, changes: Partial<Pick<FinishItemDraft, 'outcome' | 'reason'>>) {
    setItems((current) => current.map((item) => item.key === key ? { ...item, ...changes } : item));
  }

  function updateExtraMiss(key: string, changes: Partial<Pick<ExtraMissDraft, 'activity' | 'reason'>>) {
    setExtraMisses((current) => current.map((item) => item.key === key ? { ...item, ...changes } : item));
  }

  const selectedLate = items.filter((item) => item.outcome === 'late');
  const selectedMissed = items.filter((item) => item.outcome === 'missed');
  const selectedCompleted = items.filter((item) => item.outcome === 'completed' || item.outcome === 'late');

  function reviewDay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loadedDate !== localDate || !isToday) {
      onError(new Error('Only today can be finished. Historical and future days are read-only.'));
      return;
    }
    if (items.some((item) => (item.outcome === 'late' || item.outcome === 'missed') && !item.reason.trim())) {
      onError(new Error('Add a reason for each late or missed activity.'));
      return;
    }
    const filledExtraMisses = extraMisses.filter((item) => item.activity.trim() || item.reason.trim());
    if (filledExtraMisses.some((item) => !item.activity.trim() || !item.reason.trim())) {
      onError(new Error('Each additional missed activity needs both a name and a reason.'));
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
    const completedHabitIds = selectedCompleted.filter((item) => item.kind === 'routine').map((item) => item.recordId);
    const completedTaskIds = selectedCompleted.filter((item) => item.kind === 'task').map((item) => item.recordId);
    const missedActivities = [
      ...selectedMissed.map((item) => ({ ...(item.kind === 'routine' ? { habitId: item.recordId } : { taskId: item.recordId }), activity: item.activity, reason: item.reason.trim() })),
      ...extraMisses.filter((item) => item.activity.trim() && item.reason.trim()).map((item) => ({ activity: item.activity.trim(), reason: item.reason.trim() })),
    ];
    const lateActivities = selectedLate.map((item) => ({ ...(item.kind === 'routine' ? { habitId: item.recordId } : { taskId: item.recordId }), activity: item.activity, reason: item.reason.trim() }));
    try {
      await dayReviewsRepository.finishDay({
        localDate, reflection, missedActivities, lateActivities, completedHabitIds, completedTaskIds,
        ...(mood ? { mood } : {}), finishReason,
      });
      refreshFlowReminders();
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
      <p className="section-intro">{!isToday ? 'Review the saved plan and notes for this date.' : 'Review what happened, mark anything completed late, explain what was missed, and capture how the day felt.'}</p>
      {!isToday && <div className="inline-note read-only-note" role="note">This is a past or future day. Its journal can be viewed here, but only today can be edited or finished.</div>}

      {finished ? (
        <div className="finish-success" role="status">
          <span className="finish-success-icon" aria-hidden="true">✓</span>
          <p className="eyebrow">Day review saved</p>
          <h3>Hari ini sudah tersimpan.</h3>
          <p>{finishReason === 'bedtime' ? 'Semoga tidurmu nyenyak malam ini.' : 'Terima kasih sudah meluangkan waktu untuk mengevaluasi harimu.'}</p>
          <div className="finish-success-summary"><span>{selectedCompleted.length} completed</span><span>{selectedLate.length} late</span><span>{selectedMissed.length} missed</span></div>
          <button className="button primary" type="button" onClick={onBackToToday}>Back to Today</button>
        </div>
      ) : (
        <form className="journal-form" onSubmit={reviewDay}>
          <fieldset className="journal-fields" disabled={!isToday || loading || loadedDate !== localDate}>
            <fieldset className="mood-picker"><legend>How did today feel?</legend><div className="mood-options">{([['great', 'Great'], ['good', 'Good'], ['okay', 'Okay'], ['low', 'Low'], ['rough', 'Rough']] as const).map(([value, label]) => <button key={value} type="button" className={mood === value ? 'choice selected' : 'choice'} aria-pressed={mood === value} onClick={() => setMood(value)}>{label}</button>)}</div></fieldset>
            <label className="journal-field">What stood out today?
              <textarea value={reflection} onChange={(event) => setReflection(event.target.value)} maxLength={8000} rows={5} placeholder="A small win, a hard moment, or something you want to remember…" />
            </label>

            <div className="journal-misses">
              <div className="journal-subheading"><div><h3>How did the plan go?</h3><p>Choose an outcome for each routine or scheduled task. Late and missed activities need a short reason.</p></div></div>
              {loading ? <p className="muted">Loading today’s plan…</p> : items.length === 0 ? <p className="journal-empty">Nothing scheduled for this date. You can still save a mood and reflection.</p> : (
                <div className="finish-item-list">
                  {items.map((item) => (
                    <article className={`finish-item ${item.outcome}`} key={item.key}>
                      <div className="finish-item-heading"><div><span className="finish-item-kind">{item.kind === 'routine' ? 'Routine' : 'Task'}</span><h4>{item.activity}</h4></div><div className="finish-item-time">{item.scheduledAt && <time>{item.scheduledAt}</time>}{item.overdue && <span className="overdue-label">Past planned time</span>}</div></div>
                      <div className="outcome-choices" role="group" aria-label={`Outcome for ${item.activity}`}>
                        <button type="button" className={item.outcome === 'completed' ? 'choice selected' : 'choice'} aria-pressed={item.outcome === 'completed'} onClick={() => updateItem(item.key, { outcome: 'completed', reason: '' })}>Done</button>
                        {item.scheduledAt && <button type="button" className={item.outcome === 'late' ? 'choice selected' : 'choice'} aria-pressed={item.outcome === 'late'} onClick={() => updateItem(item.key, { outcome: 'late' })}>Done late</button>}
                        <button type="button" className={item.outcome === 'missed' ? 'choice selected' : 'choice'} aria-pressed={item.outcome === 'missed'} onClick={() => updateItem(item.key, { outcome: 'missed' })}>Didn’t happen</button>
                      </div>
                      {(item.outcome === 'late' || item.outcome === 'missed') && <label className="reason-field">{item.outcome === 'late' ? 'Why was it late?' : 'Why didn’t it happen?'}<input value={item.reason} onChange={(event) => updateItem(item.key, { reason: event.target.value })} maxLength={2000} required placeholder="Add a short reason" /></label>}
                    </article>
                  ))}
                </div>
              )}
              {extraMisses.map((item) => (
                <div className="extra-miss-row" key={item.key}>
                  <label>Activity<input value={item.activity} onChange={(event) => updateExtraMiss(item.key, { activity: event.target.value })} maxLength={240} placeholder="What else didn’t happen?" /></label>
                  <label>Reason<input value={item.reason} onChange={(event) => updateExtraMiss(item.key, { reason: event.target.value })} maxLength={2000} placeholder="Why?" /></label>
                  <button className="text-button danger-text" type="button" onClick={() => setExtraMisses((current) => current.filter((miss) => miss.key !== item.key))}>Remove</button>
                </div>
              ))}
              <button className="text-button add-miss-button" type="button" onClick={() => setExtraMisses((current) => [...current, { key: globalThis.crypto.randomUUID(), activity: '', reason: '' }])}>+ Add another activity</button>
            </div>
          </fieldset>

          <div className="journal-actions"><p>Past check-ins stay attached to their original date. Skipped routines never become tasks.</p><button className="button primary" type="submit" disabled={!isToday || busy || loading || loadedDate !== localDate}>{busy ? 'Saving…' : 'Review and finish day'}</button></div>
        </form>
      )}

      {confirmOpen && <div className="modal-backdrop"><section className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="finish-confirm-title">
        <p className="eyebrow">One last check</p><h3 id="finish-confirm-title">Finish this day?</h3>
        <p>Save your reflection and these outcomes for {formatDate(localDate)}?</p>
        <div className="confirm-counts"><span>{selectedCompleted.length} completed</span><span>{selectedLate.length} late</span><span>{selectedMissed.length} missed</span></div>
        {selectedLate.length > 0 && <p className="confirm-late-list">Late: {selectedLate.map((item) => item.activity).join(', ')}</p>}
        {selectedMissed.length > 0 && <p className="confirm-missed-list">Missed: {selectedMissed.map((item) => item.activity).join(', ')}</p>}
        <div className="confirm-actions"><button className="button" type="button" disabled={busy} onClick={() => setConfirmOpen(false)}>Go back</button><button className="button primary" type="button" disabled={busy} onClick={() => void confirmFinishDay()}>{busy ? 'Saving…' : 'Confirm and finish day'}</button></div>
      </section></div>}
    </section>
  );
}
