import { useEffect, useState, type FormEvent } from 'react';
import type { ActiveTimer, Project, Task, TaskSchedule } from '../data/domain';
import {
  habitLogsRepository,
  habitsRepository,
  activeTimersRepository,
  lifeAreasRepository,
  projectsRepository,
  scheduleRulesRepository,
  tasksRepository,
  timeEntriesRepository,
  ActiveTimerNotRunningError,
} from '../data/repositories';
import { exportBackup, restoreBackup } from '../data/backup';
import { JournalPanel, SchedulePanel, TodayPanel, type FinishReason } from './DailyPanels';
import { ArchivePanel, LifeAreasPanel } from './AreasAndArchive';
import { EventCalendarPanel } from './EventCalendarPanel';
import { startReminderScheduler } from '../native/reminderScheduler';
import { refreshFlowReminders } from '../native/desktop';

type Section = 'today' | 'areas' | 'schedule' | 'calendar' | 'habits' | 'projects' | 'journal' | 'archive' | 'backup';
const sectionTitles: Record<Section, string> = {
  today: 'Today', areas: 'Life Areas', schedule: 'Routines', calendar: 'Calendar',
  habits: 'Habits', projects: 'Tasks', journal: 'Journal', archive: 'Archive', backup: 'Backups',
};
function localDateToday(): string {
  const date = new Date();
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'An unexpected error occurred. Please try again.';
}

function formatTimerClock(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function App() {
  const [section, setSection] = useState<Section>('today');
  const [theme, setTheme] = useState<'light' | 'dark'>(() => window.localStorage.getItem('flow-theme') === 'dark' ? 'dark' : 'light');
  const [selectedDate, setSelectedDate] = useState(localDateToday());
  const [finishReason, setFinishReason] = useState<FinishReason>('manual');
  const [refreshKey, setRefreshKey] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [activeTimer, setActiveTimer] = useState<ActiveTimer>();
  const [activeTimerTaskTitle, setActiveTimerTaskTitle] = useState('');
  const [timerNow, setTimerNow] = useState(() => new Date());

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem('flow-theme', theme);
  }, [theme]);

  useEffect(() => startReminderScheduler(reportError), []);

  useEffect(() => {
    let disposed = false;
    const refreshActiveTimer = async () => {
      let timer = await activeTimersRepository.get();
      if (timer && Date.now() - Date.parse(timer.heartbeatAt) > 90_000) {
        try {
          await activeTimersRepository.stop(new Date(timer.heartbeatAt));
          if (!disposed) reportNotice('The timer was saved through Flow’s last active moment.');
        } catch (cause) {
          if (!(cause instanceof ActiveTimerNotRunningError)) throw cause;
        }
        timer = undefined;
      }
      if (disposed) return;
      setActiveTimer(timer);
      if (!timer) {
        setActiveTimerTaskTitle('');
        return;
      }
      const task = await tasksRepository.get(timer.taskId);
      if (!disposed) setActiveTimerTaskTitle(task?.title ?? 'Task');
    };
    const handleChange = () => { void refreshActiveTimer().catch(reportError); };
    const ticker = window.setInterval(() => setTimerNow(new Date()), 1000);
    window.addEventListener('flow:active-timer-changed', handleChange);
    void refreshActiveTimer().catch(reportError);
    return () => {
      disposed = true;
      window.clearInterval(ticker);
      window.removeEventListener('flow:active-timer-changed', handleChange);
    };
  }, []);

  useEffect(() => {
    if (!activeTimer) return;
    const heartbeat = window.setInterval(() => {
      void activeTimersRepository.heartbeat().catch(reportError);
    }, 15_000);
    return () => window.clearInterval(heartbeat);
  }, [activeTimer?.taskId]);

  function reportError(cause: unknown) {
    setNotice('');
    setError(errorMessage(cause));
  }

  function reportNotice(message: string) {
    setError('');
    setNotice(message);
  }

  function switchSection(next: Section) {
    setSection(next);
    setError('');
    setNotice('');
  }

  async function startTaskTimer(task: Task) {
    try {
      const timer = await activeTimersRepository.start(task.id);
      setActiveTimer(timer);
      setActiveTimerTaskTitle(task.title);
      setTimerNow(new Date());
      window.dispatchEvent(new Event('flow:active-timer-changed'));
      reportNotice(`Timer started for ${task.title}.`);
    } catch (cause) { reportError(cause); }
  }

  async function stopTaskTimer() {
    try {
      const entries = await activeTimersRepository.stop();
      const minutes = entries.reduce((total, entry) => total + entry.durationMinutes, 0);
      setActiveTimer(undefined);
      setActiveTimerTaskTitle('');
      window.dispatchEvent(new Event('flow:active-timer-changed'));
      setRefreshKey((value) => value + 1);
      reportNotice(`Timer stopped. ${formatDuration(minutes)} added to ${activeTimerTaskTitle || 'the task'}.`);
    } catch (cause) { reportError(cause); }
  }

  const timerElapsedSeconds = activeTimer ? Math.max(0, Math.floor((timerNow.getTime() - Date.parse(activeTimer.startedAt)) / 1000)) : 0;

  const primarySections: Array<{ id: Section; label: string; icon: string }> = [
    { id: 'today', label: 'Today', icon: '◷' },
    { id: 'calendar', label: 'Calendar', icon: '▦' },
    { id: 'areas', label: 'Life Areas', icon: '◇' },
    { id: 'projects', label: 'Tasks', icon: '☷' },
    { id: 'schedule', label: 'Routines', icon: '↻' },
    { id: 'habits', label: 'Habits', icon: '✳' },
    { id: 'journal', label: 'Journal', icon: '▤' },
  ];

  return (
    <div className="app-frame">
      <aside className="app-sidebar" aria-label="Flow navigation">
        <a className="wordmark" href="#home" onClick={(event) => { event.preventDefault(); switchSection('today'); }} aria-label="Flow home">
          <span className="brand-mark" aria-hidden="true">f</span><span>flow</span>
        </a>
        <p className="sidebar-caption">Workspace</p>
        <nav className="section-nav" aria-label="Flow sections">
          {primarySections.map((item) => <button key={item.id} className={section === item.id ? 'nav-button active' : 'nav-button'} onClick={() => switchSection(item.id)} aria-current={section === item.id ? 'page' : undefined}><span className="nav-icon" aria-hidden="true">{item.icon}</span><span>{item.label}</span></button>)}
        </nav>
        <div className="sidebar-bottom">
          <details className="sidebar-more" open={section === 'archive' || section === 'backup'}>
            <summary><span className="nav-icon" aria-hidden="true">···</span><span>More</span></summary>
            <button className={section === 'archive' ? 'nav-button active' : 'nav-button'} onClick={() => switchSection('archive')} aria-current={section === 'archive' ? 'page' : undefined}><span className="nav-icon" aria-hidden="true">▧</span><span>Archive</span></button>
            <button className={section === 'backup' ? 'nav-button active' : 'nav-button'} onClick={() => switchSection('backup')} aria-current={section === 'backup' ? 'page' : undefined}><span className="nav-icon" aria-hidden="true">↥</span><span>Backups</span></button>
          </details>
          <button className="nav-button theme-toggle" type="button" onClick={() => setTheme((current) => current === 'dark' ? 'light' : 'dark')} aria-pressed={theme === 'dark'}><span className="nav-icon" aria-hidden="true">{theme === 'dark' ? '☼' : '☾'}</span><span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span></button>
          <div className="privacy-note"><span aria-hidden="true">●</span><span>Private on this device</span></div>
        </div>
      </aside>

      <main className="app-main">
        <header className="app-topbar">
          <h1 className="sr-only">{sectionTitles[section]}</h1>
          <span className="workspace-label"><span aria-hidden="true">◉</span> Personal workspace</span>
          {activeTimer && <div className="running-timer" role="status"><span><span className="running-indicator" aria-hidden="true">●</span>{activeTimerTaskTitle} · {formatTimerClock(timerElapsedSeconds)}</span><button className="button small" type="button" onClick={() => void stopTaskTimer()}>Stop timer</button></div>}
          <span className="offline-chip"><span aria-hidden="true">●</span> Offline by design</span>
        </header>
        <div className="main-content">
          {error && <p className="feedback error" role="alert">{error}</p>}
          {notice && <p className="feedback success" role="status">{notice}</p>}
          {section === 'today' && <TodayPanel key={`today-${refreshKey}`} localDate={selectedDate} onDateChange={setSelectedDate} onError={reportError} onNotice={reportNotice} onOpenSchedule={() => switchSection('schedule')} onOpenJournal={(reason) => { setFinishReason(reason); switchSection('journal'); }} onOpenProjects={() => switchSection('projects')} onOpenCalendar={() => switchSection('calendar')} />}
          {section === 'calendar' && <EventCalendarPanel key={`calendar-${refreshKey}`} onError={reportError} onNotice={reportNotice} />}
          {section === 'areas' && <LifeAreasPanel key={`areas-${refreshKey}`} onError={reportError} onNotice={reportNotice} />}
          {section === 'schedule' && <SchedulePanel key={`schedule-${refreshKey}`} onError={reportError} onNotice={reportNotice} />}
          {section === 'habits' && <HabitsPanel key={`habits-${refreshKey}`} localDate={selectedDate} onError={reportError} onNotice={reportNotice} onOpenToday={() => { setSelectedDate(localDateToday()); switchSection('today'); }} />}
          {section === 'projects' && <ProjectsPanel key={`projects-${refreshKey}`} onError={reportError} onNotice={reportNotice} activeTimer={activeTimer} timerElapsedSeconds={timerElapsedSeconds} onStartTimer={startTaskTimer} onStopTimer={stopTaskTimer} />}
          {section === 'journal' && <JournalPanel key={`journal-${refreshKey}`} localDate={selectedDate} onDateChange={setSelectedDate} finishReason={finishReason} onError={reportError} onNotice={reportNotice} onBackToToday={() => { setSelectedDate(localDateToday()); switchSection('today'); }} />}
          {section === 'archive' && <ArchivePanel key={`archive-${refreshKey}`} onError={reportError} onNotice={reportNotice} />}
          {section === 'backup' && <BackupPanel onError={reportError} onNotice={reportNotice} onRestored={() => setRefreshKey((value) => value + 1)} />}
        </div>
        <footer className="app-footer">Your Flow stays on this device <span aria-hidden="true">·</span> Nothing leaves this device</footer>
      </main>
    </div>
  );
}

type FeedbackProps = { onError: (error: unknown) => void; onNotice: (message: string) => void };

function HabitsPanel({ localDate, onError, onNotice, onOpenToday }: FeedbackProps & { localDate: string; onOpenToday: () => void }) {
  const [habits, setHabits] = useState<Awaited<ReturnType<typeof habitsRepository.list>>>([]);
  const [rules, setRules] = useState<Awaited<ReturnType<typeof scheduleRulesRepository.list>>>([]);
  const [logs, setLogs] = useState<Awaited<ReturnType<typeof habitLogsRepository.list>>>([]);
  const [name, setName] = useState('');
  const [trackingMode, setTrackingMode] = useState<'count' | 'time' | 'both'>('both');
  const [minutesDrafts, setMinutesDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const isToday = localDate === localDateToday();
  const [year, month, day] = localDate.split('-').map(Number);
  const selectedDate = new Date(0);
  selectedDate.setFullYear(year!, month! - 1, day!);
  selectedDate.setHours(12, 0, 0, 0);
  const dateLabel = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(selectedDate);

  async function refresh() {
    const [nextHabits, nextLogs, nextRules] = await Promise.all([habitsRepository.list(), habitLogsRepository.list(), scheduleRulesRepository.list()]);
    setHabits(nextHabits);
    setLogs(nextLogs);
    setRules(nextRules);
    setLoading(false);
  }

  useEffect(() => {
    void refresh().catch((cause: unknown) => { setLoading(false); onError(cause); });
  }, []);

  async function addHabit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      await habitsRepository.create({ name: name.trim(), kind: 'habit', trackingMode });
      setName('');
      await refresh();
      onNotice('Habit saved.');
    } catch (cause) {
      onError(cause);
    }
  }

  async function updateCount(habitId: string) {
    if (!isToday) return;
    try {
      const current = logs.find((log) => log.habitId === habitId && log.localDate === localDate);
      await habitLogsRepository.upsert({ habitId, localDate, status: 'completed', count: (current?.count ?? 0) + 1, durationMinutes: current?.durationMinutes ?? 0 });
      await refresh();
      onNotice('Habit count updated.');
    } catch (cause) {
      onError(cause);
    }
  }

  async function addHabitTime(event: FormEvent<HTMLFormElement>, habitId: string) {
    event.preventDefault();
    if (!isToday) return;
    const minutes = Number(minutesDrafts[habitId]);
    const current = logs.find((log) => log.habitId === habitId && log.localDate === localDate);
    if (!Number.isInteger(minutes) || minutes < 1 || (current?.durationMinutes ?? 0) + minutes > 1440) {
      onError(new Error('Enter minutes that keep the daily total at or below 1,440.'));
      return;
    }
    try {
      await habitLogsRepository.upsert({ habitId, localDate, status: 'completed', count: current?.count ?? 0, durationMinutes: (current?.durationMinutes ?? 0) + minutes });
      setMinutesDrafts((drafts) => ({ ...drafts, [habitId]: '' }));
      await refresh();
      onNotice('Habit time saved.');
    } catch (cause) { onError(cause); }
  }

  async function deleteHabit(id: string, habitName: string) {
    if (!window.confirm(`Delete “${habitName}”? Historical logs prevent deletion.`)) return;
    try {
      await habitsRepository.delete(id);
      await refresh();
      onNotice('Habit deleted.');
    } catch (cause) {
      onError(cause);
    }
  }

  const scheduledHabitIds = new Set(rules.flatMap((rule) => rule.habitId ? [rule.habitId] : []));
  const trackedHabits = habits.filter((habit) => habit.kind !== 'routine' && !scheduledHabitIds.has(habit.id)).sort((left, right) => left.name.localeCompare(right.name));
  const dateLogs = new Map(logs.filter((log) => log.localDate === localDate).map((log) => [log.habitId, log]));

  return (
    <section className="content-section" aria-labelledby="habits-heading">
      <div className="section-heading">
        <div>
          <p className="eyebrow">No schedule required</p>
          <h2 id="habits-heading">Habits</h2>
        </div>
        <time className="date-chip" dateTime={localDate}>{dateLabel}</time>
      </div>

      {!isToday && <div className="inline-note read-only-note" role="note">Habit history for {dateLabel} is read-only. Log a count or time from today’s tracker.<button className="text-button" type="button" onClick={onOpenToday}>Go to Today →</button></div>}

      <form className="create-row" onSubmit={addHabit}>
        <label className="sr-only" htmlFor="new-habit">New habit</label>
        <input id="new-habit" value={name} onChange={(event) => setName(event.target.value)} maxLength={160} placeholder="Add a habit to care for…" required />
        <label className="sr-only" htmlFor="habit-tracking-mode">Tracking style</label><select id="habit-tracking-mode" value={trackingMode} onChange={(event) => setTrackingMode(event.target.value as 'count' | 'time' | 'both')}><option value="both">Count + time</option><option value="count">Count only</option><option value="time">Time only</option></select>
        <button className="button primary" type="submit">Add habit</button>
      </form>

      {loading ? <p className="empty-state">Loading habits…</p> : trackedHabits.length === 0 ? (
        <div className="empty-state"><span className="empty-icon" aria-hidden="true">✳</span><h3>No habits yet</h3><p>Add a habit above to track it independently from routines and tasks.</p></div>
      ) : (
        <div className="card-list">
          {trackedHabits.map((habit) => {
            const log = dateLogs.get(habit.id);
            const mode = habit.trackingMode ?? 'both';
            return (
              <article className="habit-card" key={habit.id}>
                <div className="habit-main">
                  <div className="habit-title-row">
                    <span className={`status-dot ${log?.status ?? 'unlogged'}`} aria-hidden="true" />
                    <h3>{habit.name}</h3>
                  </div>
                  <p className="muted">Independent habit · no scheduled occurrence</p>
                  <div className="habit-tracking-values"><span>{log?.count ?? 0} count today</span><span>{log?.durationMinutes ?? 0} min today</span></div>
                  <div className="status-actions">{mode !== 'time' && <button disabled={!isToday} className="choice" onClick={() => void updateCount(habit.id)}>+1 count</button>}
                    {mode !== 'count' && <form className="habit-time-form" onSubmit={(event) => void addHabitTime(event, habit.id)}><label className="sr-only" htmlFor={`habit-minutes-${habit.id}`}>Minutes spent on {habit.name}</label><input disabled={!isToday} id={`habit-minutes-${habit.id}`} type="number" min="1" max="1440" value={minutesDrafts[habit.id] ?? ''} onChange={(event) => setMinutesDrafts((drafts) => ({ ...drafts, [habit.id]: event.target.value }))} placeholder="min" required /><button disabled={!isToday} className="choice" type="submit">Add time</button></form>}
                  </div>
                </div>
                <button className="text-button danger-text" onClick={() => void deleteHabit(habit.id, habit.name)}>Delete</button>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

type TaskDraft = { repeat: 'none' | 'once' | 'daily' | 'weekdays' | 'weekend' | 'custom'; date: string; time: string; duration: string; weekdays: number[] };
const shortWeekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function createTaskDraft(): TaskDraft {
  return { repeat: 'none', date: localDateToday(), time: '', duration: '', weekdays: [] };
}

function taskScheduleSummary(task: Task): string {
  const schedule = task.schedule;
  if (!schedule) return 'Backlog · no date';
  if (schedule.kind === 'once') return `Due ${schedule.date}${task.timeOfDay ? ` at ${task.timeOfDay}` : ''}`;
  const days = schedule.weekdays;
  const pattern = days.length === 7 ? 'Every day' : days.length === 5 && !days.includes(0) && !days.includes(6) ? 'Weekdays' : days.length === 2 && days.includes(0) && days.includes(6) ? 'Weekends' : days.map((day) => shortWeekdays[day]).join(', ');
  return `${pattern}${task.timeOfDay ? ` · ${task.timeOfDay}` : ''}`;
}

function TaskScheduleFields({ projectId, draft, onChange }: { projectId: string; draft: TaskDraft; onChange: (changes: Partial<TaskDraft>) => void }) {
  function toggleWeekday(day: number) {
    onChange({ weekdays: draft.weekdays.includes(day) ? draft.weekdays.filter((value) => value !== day) : [...draft.weekdays, day].sort((left, right) => left - right) });
  }
  return <details className="advanced-details task-schedule-details">
    <summary>Schedule <span>optional</span></summary>
    <div className="task-schedule-fields">
    <label className="sr-only" htmlFor={`task-repeat-${projectId}`}>Task schedule</label>
    <select id={`task-repeat-${projectId}`} value={draft.repeat} onChange={(event) => onChange({ repeat: event.target.value as TaskDraft['repeat'] })}>
      <option value="none">No schedule</option><option value="once">Specific date</option><option value="daily">Every day</option><option value="weekdays">Weekdays</option><option value="weekend">Weekend</option><option value="custom">Choose days</option>
    </select>
    {draft.repeat === 'once' && <label className="sr-only" htmlFor={`task-date-${projectId}`}>Task date</label>}
    {draft.repeat === 'once' && <input id={`task-date-${projectId}`} type="date" value={draft.date} onChange={(event) => onChange({ date: event.target.value })} required />}
    {draft.repeat === 'custom' && <div className="weekday-options task-weekday-options">{shortWeekdays.map((day, index) => <label key={day}><input type="checkbox" checked={draft.weekdays.includes(index)} onChange={() => toggleWeekday(index)} />{day}</label>)}</div>}
    {draft.repeat !== 'none' && <><label className="sr-only" htmlFor={`task-time-${projectId}`}>Reminder time</label><input id={`task-time-${projectId}`} type="time" value={draft.time} onChange={(event) => onChange({ time: event.target.value })} /><label className="sr-only" htmlFor={`task-duration-${projectId}`}>Planned duration</label><input id={`task-duration-${projectId}`} type="number" min="1" max="1440" value={draft.duration} onChange={(event) => onChange({ duration: event.target.value })} placeholder="min" /></>}
    </div>
  </details>;
}

function ProjectsPanel({ onError, onNotice, activeTimer, timerElapsedSeconds, onStartTimer, onStopTimer }: FeedbackProps & {
  activeTimer?: ActiveTimer;
  timerElapsedSeconds: number;
  onStartTimer: (task: Task) => Promise<void>;
  onStopTimer: () => Promise<void>;
}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [areas, setAreas] = useState<Awaited<ReturnType<typeof lifeAreasRepository.list>>>([]);
  const [entries, setEntries] = useState<Awaited<ReturnType<typeof timeEntriesRepository.list>>>([]);
  const [projectName, setProjectName] = useState('');
  const [projectGoal, setProjectGoal] = useState('');
  const [projectAreaId, setProjectAreaId] = useState('');
  const [taskTitles, setTaskTitles] = useState<Record<string, string>>({});
  const [taskDrafts, setTaskDrafts] = useState<Record<string, TaskDraft>>({});
  const [minutesDrafts, setMinutesDrafts] = useState<Record<string, string>>({});
  const [notesDrafts, setNotesDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);

  async function refresh() {
    const [nextProjects, nextTasks, nextEntries, nextAreas] = await Promise.all([
      projectsRepository.list(), tasksRepository.list(), timeEntriesRepository.list(), lifeAreasRepository.list(),
    ]);
    setProjects(nextProjects);
    setTasks(nextTasks);
    setEntries(nextEntries);
    setAreas(nextAreas);
    setLoading(false);
  }

  useEffect(() => {
    void refresh().catch((cause: unknown) => { setLoading(false); onError(cause); });
  }, []);

  async function addProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      await projectsRepository.create({ name: projectName.trim(), status: 'active', ...(projectGoal.trim() ? { goal: projectGoal.trim() } : {}), ...(projectAreaId ? { lifeAreaId: projectAreaId } : {}) });
      setProjectName('');
      setProjectGoal('');
      await refresh();
      onNotice('Project saved.');
    } catch (cause) {
      onError(cause);
    }
  }

  async function addTask(event: FormEvent<HTMLFormElement>, projectId: string) {
    event.preventDefault();
    const title = (taskTitles[projectId] ?? '').trim();
    if (!title) return;
    const draft = taskDrafts[projectId] ?? createTaskDraft();
    let schedule: TaskSchedule | undefined;
    if (draft.repeat === 'once') schedule = { kind: 'once', date: draft.date };
    if (draft.repeat === 'daily') schedule = { kind: 'weekdays', weekdays: [0, 1, 2, 3, 4, 5, 6] };
    if (draft.repeat === 'weekdays') schedule = { kind: 'weekdays', weekdays: [1, 2, 3, 4, 5] };
    if (draft.repeat === 'weekend') schedule = { kind: 'weekdays', weekdays: [0, 6] };
    if (draft.repeat === 'custom') {
      if (!draft.weekdays.length) { onError(new Error('Choose at least one day for this recurring task.')); return; }
      schedule = { kind: 'weekdays', weekdays: draft.weekdays };
    }
    const duration = draft.duration ? Number(draft.duration) : undefined;
    if (duration !== undefined && (!Number.isInteger(duration) || duration < 1 || duration > 1440)) { onError(new Error('Planned duration must be between 1 and 1,440 minutes.')); return; }
    try {
      await tasksRepository.create({ projectId, title, status: 'todo', ...(schedule ? { schedule } : {}), ...(draft.time ? { timeOfDay: draft.time, reminderEnabled: true } : {}), ...(duration ? { durationMinutes: duration } : {}) });
      refreshFlowReminders();
      setTaskTitles((current) => ({ ...current, [projectId]: '' }));
      setTaskDrafts((current) => ({ ...current, [projectId]: createTaskDraft() }));
      await refresh();
      onNotice('Task saved.');
    } catch (cause) {
      onError(cause);
    }
  }

  async function updateProjectStatus(project: Project, status: Project['status']) {
    try {
      await projectsRepository.update(project.id, { status });
      await refresh();
      onNotice('Project status saved.');
    } catch (cause) {
      onError(cause);
    }
  }

  async function updateTaskStatus(task: Task, status: Task['status']) {
    try {
      await tasksRepository.update(task.id, { status });
      refreshFlowReminders();
      await refresh();
      onNotice('Task status saved.');
    } catch (cause) {
      onError(cause);
    }
  }

  function updateTaskDraft(projectId: string, changes: Partial<TaskDraft>) {
    setTaskDrafts((current) => ({ ...current, [projectId]: { ...(current[projectId] ?? createTaskDraft()), ...changes } }));
  }

  async function addTime(event: FormEvent<HTMLFormElement>, taskId: string) {
    event.preventDefault();
    const durationMinutes = Number(minutesDrafts[taskId]);
    if (!Number.isInteger(durationMinutes) || durationMinutes <= 0) {
      onError(new Error('Enter a whole number of minutes greater than zero.'));
      return;
    }
    try {
      await timeEntriesRepository.create({ taskId, localDate: localDateToday(), durationMinutes, ...(notesDrafts[taskId]?.trim() ? { note: notesDrafts[taskId].trim() } : {}) });
      setMinutesDrafts((current) => ({ ...current, [taskId]: '' }));
      setNotesDrafts((current) => ({ ...current, [taskId]: '' }));
      await refresh();
      onNotice('Time entry saved.');
    } catch (cause) {
      onError(cause);
    }
  }

  async function deleteProject(project: Project) {
    if (!window.confirm(`Delete “${project.name}”? Projects with tasks are kept to protect their history.`)) return;
    try {
      await projectsRepository.delete(project.id);
      await refresh();
      onNotice('Project deleted.');
    } catch (cause) {
      onError(cause);
    }
  }

  async function deleteTask(task: Task) {
    if (!window.confirm(`Delete “${task.title}”? Tasks with tracked time or scheduled history are kept to protect their records.`)) return;
    try {
      await tasksRepository.delete(task.id);
      refreshFlowReminders();
      await refresh();
      onNotice('Task deleted.');
    } catch (cause) {
      onError(cause);
    }
  }

  return (
    <section className="content-section" aria-labelledby="projects-heading">
      <div className="section-heading">
        <div><p className="eyebrow">Work with an end</p><h2 id="projects-heading">Tasks</h2></div>
        <span className="date-chip">Concrete work, at your pace</span>
      </div>
      <p className="section-intro">Tasks are concrete work with an outcome. Their project connects them to a Life Area; routines stay separate.</p>
      <form className="create-row project-create-row" onSubmit={addProject}>
        <label className="sr-only" htmlFor="new-project">New project</label>
        <input id="new-project" value={projectName} onChange={(event) => setProjectName(event.target.value)} maxLength={160} placeholder="Name a project…" required />
        <details className="advanced-details project-create-details">
          <summary>Goal and Life Area <span>optional</span></summary>
          <label className="sr-only" htmlFor="new-project-goal">Project goal</label><input id="new-project-goal" value={projectGoal} onChange={(event) => setProjectGoal(event.target.value)} maxLength={1000} placeholder="Main goal…" />
          <label className="sr-only" htmlFor="new-project-area">Life Area</label><select id="new-project-area" value={projectAreaId} onChange={(event) => setProjectAreaId(event.target.value)}><option value="">Unassigned area</option>{areas.map((area) => <option value={area.id} key={area.id}>{area.name}</option>)}</select>
        </details>
        <button className="button primary" type="submit">Add project</button>
      </form>

      {loading ? <p className="empty-state">Loading projects…</p> : projects.length === 0 ? (
        <div className="empty-state"><span className="empty-icon" aria-hidden="true">◇</span><h3>Nothing on the board yet</h3><p>Create a project to give your next task a home.</p></div>
      ) : (
        <div className="project-list">
          {[...projects].sort((left, right) => left.name.localeCompare(right.name)).map((project) => {
            const projectTasks = tasks.filter((task) => task.projectId === project.id).sort((left, right) => left.title.localeCompare(right.title));
            return (
              <article className="project-card" key={project.id}>
                <header className="project-header">
                  <div><p className="eyebrow">{areas.find((area) => area.id === project.lifeAreaId)?.name ?? 'Unassigned area'}</p><h3>{project.name}</h3>{project.goal && <p className="muted">Goal: {project.goal}</p>}</div>
                  <div className="project-controls">
                    <label className="sr-only" htmlFor={`project-status-${project.id}`}>Status for {project.name}</label>
                    <select id={`project-status-${project.id}`} value={project.status} onChange={(event) => void updateProjectStatus(project, event.target.value as Project['status'])}>
                      <option value="active">Active</option><option value="completed">Completed</option><option value="archived">Archived</option>
                    </select>
                    <button className="text-button danger-text" onClick={() => void deleteProject(project)}>Delete project</button>
                  </div>
                </header>
                <div className="task-list">
                  {projectTasks.map((task) => {
                    const totalMinutes = entries.filter((entry) => entry.taskId === task.id).reduce((total, entry) => total + entry.durationMinutes, 0);
                    return (
                      <div className="task-row" key={task.id}>
                        <div className="task-title"><span className={`task-marker ${task.status}`} aria-hidden="true" /><div><h4>{task.title}</h4><p className="muted">{taskScheduleSummary(task)}{totalMinutes ? ` · ${formatDuration(totalMinutes)} tracked` : ' · No time tracked yet'}</p></div></div>
                        <div className="task-controls">
                          <label className="sr-only" htmlFor={`task-status-${task.id}`}>Status for {task.title}</label>
                          <select id={`task-status-${task.id}`} value={task.status} onChange={(event) => void updateTaskStatus(task, event.target.value as Task['status'])}>
                            <option value="todo">To do</option><option value="in_progress">In progress</option><option value="done">Done</option><option value="cancelled">Cancelled</option>
                          </select>
                          {activeTimer?.taskId === task.id
                            ? <button className="button small timer-stop-button" type="button" onClick={() => void onStopTimer()}>Stop · {formatTimerClock(timerElapsedSeconds)}</button>
                            : <button className="button small" type="button" disabled={Boolean(activeTimer)} title={activeTimer ? 'Stop the running timer first' : undefined} onClick={() => void onStartTimer(task)}>Start timer</button>}
                          <details className="advanced-details time-entry-details"><summary>Add past time</summary><form className="time-form" onSubmit={(event) => void addTime(event, task.id)}>
                            <label className="sr-only" htmlFor={`minutes-${task.id}`}>Minutes spent on {task.title}</label>
                            <input id={`minutes-${task.id}`} inputMode="numeric" type="number" min="1" max="1440" step="1" required placeholder="min" value={minutesDrafts[task.id] ?? ''} onChange={(event) => setMinutesDrafts((current) => ({ ...current, [task.id]: event.target.value }))} />
                            <label className="sr-only" htmlFor={`note-${task.id}`}>Time entry note for {task.title}</label>
                            <input id={`note-${task.id}`} className="time-note" maxLength={2000} placeholder="Note (optional)" value={notesDrafts[task.id] ?? ''} onChange={(event) => setNotesDrafts((current) => ({ ...current, [task.id]: event.target.value }))} />
                            <button className="button small" type="submit">Save</button>
                          </form></details>
                          <button className="text-button danger-text" onClick={() => void deleteTask(task)}>Delete task</button>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <form className="add-task-row" onSubmit={(event) => void addTask(event, project.id)}>
                  <label className="sr-only" htmlFor={`new-task-${project.id}`}>New task for {project.name}</label>
                  <input id={`new-task-${project.id}`} value={taskTitles[project.id] ?? ''} onChange={(event) => setTaskTitles((current) => ({ ...current, [project.id]: event.target.value }))} maxLength={240} placeholder="Add a concrete task…" required />
                  <TaskScheduleFields projectId={project.id} draft={taskDrafts[project.id] ?? createTaskDraft()} onChange={(changes) => updateTaskDraft(project.id, changes)} />
                  <button className="button small" type="submit">Add task</button>
                </form>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

function formatDuration(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (!hours) return `${minutes} min`;
  return minutes ? `${hours} hr ${minutes} min` : `${hours} hr`;
}

type BackupPanelProps = FeedbackProps & { onRestored: () => void };

function BackupPanel({ onError, onNotice, onRestored }: BackupPanelProps) {
  const [busy, setBusy] = useState(false);

  async function downloadBackup() {
    setBusy(true);
    try {
      const contents = await exportBackup();
      const blobUrl = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = `flow-backup-${localDateToday()}.json`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      onNotice('Backup exported. Store the file somewhere safe.');
    } catch (cause) {
      onError(cause);
    } finally {
      setBusy(false);
    }
  }

  async function importBackup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fileInput = form.elements.namedItem('backup-file');
    if (!(fileInput instanceof HTMLInputElement) || !fileInput.files?.[0]) {
      onError(new Error('Choose a Flow backup file to restore.'));
      return;
    }
    if (!window.confirm('Restore this backup? It will replace all Flow data currently stored on this device.')) return;

    setBusy(true);
    try {
      const contents = await fileInput.files[0].text();
      await restoreBackup(contents);
      refreshFlowReminders();
      form.reset();
      onRestored();
      onNotice('Backup restored. Your Flow data has been refreshed.');
    } catch (cause) {
      onError(cause);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="content-section" aria-labelledby="backup-heading">
      <div className="section-heading"><div><p className="eyebrow">Your data, in your hands</p><h2 id="backup-heading">Backup &amp; restore</h2></div></div>
      <div className="backup-grid">
        <article className="backup-card">
          <span className="backup-icon" aria-hidden="true">↓</span>
          <h3>Save a copy</h3>
          <p>Export your Life Areas, routines, habits, logs, projects, tasks, time entries, and reviews to JSON.</p>
          <button className="button primary" onClick={() => void downloadBackup()} disabled={busy}>{busy ? 'Working…' : 'Export backup'}</button>
        </article>
        <article className="backup-card">
          <span className="backup-icon" aria-hidden="true">↑</span>
          <h3>Restore your data</h3>
          <p>Choose a Flow backup file. Flow checks the full file before replacing local data.</p>
          <form className="restore-form" onSubmit={(event) => void importBackup(event)}>
            <label htmlFor="backup-file">Backup file</label>
            <input id="backup-file" name="backup-file" type="file" accept="application/json,.json" required />
            <button className="button" type="submit" disabled={busy}>{busy ? 'Working…' : 'Restore backup'}</button>
          </form>
        </article>
      </div>
      <p className="backup-note">Backups are not uploaded anywhere. Keep a copy in a safe place outside this browser.</p>
    </section>
  );
}

export default App;
