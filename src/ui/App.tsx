import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import type { ActiveTimer, Habit, HabitLog, Project, Task, TaskSchedule } from '../data/domain';
import { openDatabase, storeNames } from '../data/database';
import {
  habitLogsRepository,
  habitsRepository,
  activeTimersRepository,
  lifeAreasRepository,
  milestonesRepository,
  projectsRepository,
  scheduleRulesRepository,
  tasksRepository,
  taskRevisionsRepository,
  timeEntriesRepository,
  notesRepository,
  notebooksRepository,
  ActiveTimerNotRunningError,
} from '../data/repositories';
import { exportBackup, restoreBackup } from '../data/backup';
import { cloudSyncDataAppliedEvent, startFirebaseSyncMonitor } from '../data/firebaseSync';
import type { FinishReason } from './DailyPanels';
const TodayPanel = lazy(() => import('./DailyPanels').then((module) => ({ default: module.TodayPanel })));
const SchedulePanel = lazy(() => import('./DailyPanels').then((module) => ({ default: module.SchedulePanel })));
const JournalPanel = lazy(() => import('./DailyPanels').then((module) => ({ default: module.JournalPanel })));
const ArchivePanel = lazy(() => import('./AreasAndArchive').then((module) => ({ default: module.ArchivePanel })));
const LifeAreasPanel = lazy(() => import('./AreasAndArchive').then((module) => ({ default: module.LifeAreasPanel })));
const EventCalendarPanel = lazy(() => import('./EventCalendarPanel').then((module) => ({ default: module.EventCalendarPanel })));
const SettingsPanel = lazy(() => import('./SettingsPanel').then((module) => ({ default: module.SettingsPanel })));
import { habitCollectionChangedEvent, habitLogChangedEvent } from './QuickHabitAccess';
import { habitIconLabel } from './habitIcons';
import { HabitIcon, HabitIconPicker } from './HabitIcon';
import { TimeSelect } from './TimeSelect';
import { appearanceStorageKey, readAppearanceSettings, resolvePalette, resolveTheme, type AppearanceSettings } from './appearance';
import { startReminderScheduler } from '../native/reminderScheduler';
import { refreshAppReminders } from '../native/platform';
import { MarkdownEditor } from './MarkdownEditor';
import { RichMarkdownEditor, RichMarkdownToolbar } from './RichMarkdownEditor';
import { Onboarding } from './Onboarding';
const NotesPanel = lazy(() => import('./NotesPanel').then((module) => ({ default: module.NotesPanel })));
const JournalWorkspace = lazy(() => import('./JournalWorkspace').then((module) => ({ default: module.JournalWorkspace })));
import { MoodTracker } from './MoodTracker';
import { AppIcon } from './AppIcon';
import { SidebarResizeHandle } from './SidebarResizeHandle';
import { FocusWorkspace } from './FocusWorkspace';
import { isAndroidApp, playSoundCue } from './soundCues';
import { TaskStepsInline } from './TaskStepsInline';
import './android.css';
import { shouldUseAndroidPhoneUX } from './androidPresentation';

type Section = 'today' | 'inbox' | 'areas' | 'area-detail' | 'schedule' | 'calendar' | 'habits' | 'projects' | 'journal' | 'archive' | 'backup' | 'settings' | 'notes';
type AppTab = 'tasks' | 'notes' | 'habits' | 'journal';
const AREA_UNASSIGNED_ID = '__area_unassigned__';
const appSidebarWidthKey = 'softly-forward-app-sidebar-width';
const notesSidebarWidthKey = 'softly-forward-notes-sidebar-width';
const journalSidebarWidthKey = 'softly-forward-journal-sidebar-width';
const motionPreferenceKey = 'softly-forward-motion-preference';
const androidBlurPreferenceKey = 'softly-forward-android-soft-blur';
function readSidebarWidth(key: string, fallback: number, min: number, max: number): number {
  const saved = Number(window.localStorage.getItem(key));
  return Number.isFinite(saved) && saved > 0 ? Math.min(max, Math.max(min, saved)) : fallback;
}
function readAppSidebarWidth(): number {
  const saved = Number(window.localStorage.getItem(appSidebarWidthKey));
  if (!Number.isFinite(saved) || saved <= 0) return 246;
  // A saved width at the previous minimum means the user had already made
  // the icon-only sidebar as narrow as the old layout allowed.
  if (saved <= 184) return 88;
  return Math.min(360, Math.max(80, saved));
}
type SearchResult = { kind: 'Task' | 'Project' | 'Life Area' | 'Note'; title: string; detail: string; section: 'projects' | 'areas' | 'notes'; text: string; areaId?: string; projectId?: string; noteId?: string };
const sectionTitles: Record<Section, string> = {
  today: 'Today', inbox: 'Inbox', areas: 'Life Areas', 'area-detail': 'Life Area', schedule: 'Routines', calendar: 'Agenda',
  habits: 'Habits', projects: 'All tasks', journal: 'Journal', archive: 'Logbook', backup: 'Backups', settings: 'Settings',
  notes: 'Notes',
};

function tabForSection(section: Section): AppTab {
  if (section === 'notes') return 'notes';
  if (section === 'habits') return 'habits';
  if (section === 'journal') return 'journal';
  return 'tasks';
}

function preloadSection(section: Section): Promise<void> {
  switch (section) {
    case 'today':
    case 'schedule':
      return import('./DailyPanels').then(() => undefined);
    case 'areas':
    case 'area-detail':
    case 'archive':
      return import('./AreasAndArchive').then(() => undefined);
    case 'calendar':
      return import('./EventCalendarPanel').then(() => undefined);
    case 'settings':
      return import('./SettingsPanel').then(() => undefined);
    case 'notes':
      return import('./NotesPanel').then(() => undefined);
    case 'journal':
      return import('./JournalWorkspace').then(() => undefined);
    default:
      return Promise.resolve();
  }
}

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

function LiveTimer({ startedAt }: { startedAt: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const ticker = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(ticker);
  }, []);
  const seconds = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
  return <>{formatTimerClock(seconds)}</>;
}

function GlobalSearch({ query, onQueryChange, onSelect, onError }: {
  query: string;
  onQueryChange: (value: string) => void;
  onSelect: (result: SearchResult, query: string) => void;
  onError: (error: unknown) => void;
}) {
  const [index, setIndex] = useState<SearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [draftQuery, setDraftQuery] = useState(query);
  const draftQueryRef = useRef(query);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    draftQueryRef.current = query;
    setDraftQuery(query);
  }, [query]);

  function closeSearch(syncQuery = true) {
    if (syncQuery) onQueryChange(draftQueryRef.current);
    setOpen(false);
  }

  async function refreshIndex() {
    try {
      const [tasks, projects, areas, notes, notebooks] = await Promise.all([tasksRepository.list(), projectsRepository.list(), lifeAreasRepository.list(), notesRepository.list(), notebooksRepository.list()]);
      const projectsById = new Map(projects.map((project) => [project.id, project]));
      const notebooksById = new Map(notebooks.map((notebook) => [notebook.id, notebook]));
      setIndex([
        ...tasks.filter((task) => !task.deletedAt).map((task) => {
          const project = task.projectId ? projectsById.get(task.projectId) : undefined;
          const areaId = task.lifeAreaId ?? project?.lifeAreaId;
          return { kind: 'Task' as const, title: task.title, detail: areaId ? areas.find((area) => area.id === areaId)?.name ?? 'Life Area' : project?.name ?? 'Inbox', section: 'projects' as const, text: `${task.title} ${task.description ?? ''} ${project?.name ?? ''} ${areas.find((area) => area.id === areaId)?.name ?? ''}`, areaId, projectId: task.projectId };
        }),
        ...projects.map((project) => ({ kind: 'Project' as const, title: project.name, detail: project.goal ?? 'Goal', section: 'projects' as const, text: `${project.name} ${project.goal ?? ''} ${project.description ?? ''}`, areaId: project.lifeAreaId, projectId: project.id })),
        ...areas.map((area) => ({ kind: 'Life Area' as const, title: area.name, detail: area.description ?? 'Life Area', section: 'areas' as const, text: `${area.name} ${area.description ?? ''}`, areaId: area.id })),
        ...notes.map((note) => ({ kind: 'Note' as const, title: note.title, detail: notebooksById.get(note.notebookId)?.name ?? 'Note', section: 'notes' as const, noteId: note.id, text: `${note.title} ${note.markdown} ${(note.tags ?? []).join(' ')} ${note.id} softly-forward://notes/${note.id}` })),
      ]);
    } catch (cause) { onError(cause); }
  }

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') closeSearch(); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [open]);

  const normalized = draftQuery.trim().toLocaleLowerCase();
  const results = normalized.length < 2 ? [] : index.filter((item) => item.text.toLocaleLowerCase().includes(normalized)).slice(0, 8);
  return <div className="global-search">
    <button className="global-action-button" type="button" title="Search" aria-label="Search Softly Forward" aria-haspopup="dialog" aria-expanded={open} onClick={() => { setOpen(true); void refreshIndex(); }}>
      <AppIcon name="search" size={19} />
    </button>
    {open && <div className="search-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closeSearch(); }}>
      <section className="search-modal" role="dialog" aria-modal="true" aria-label="Search Softly Forward">
        <div className="search-modal-field"><AppIcon name="search" size={19} />
          <label className="sr-only" htmlFor="global-search-input">Search tasks, projects, Life Areas, and notes</label>
          <input ref={inputRef} id="global-search-input" type="search" value={draftQuery} placeholder="Type to search…" onChange={(event) => { const next = event.target.value; draftQueryRef.current = next; setDraftQuery(next); }} onKeyDown={(event) => { if (event.key === 'Enter' && results[0]) { onSelect(results[0], draftQueryRef.current); closeSearch(false); } }} />
          <button className="search-close-button" type="button" aria-label="Close search" onClick={() => closeSearch()}>Esc</button>
        </div>
        {normalized.length >= 2 && <div className="global-search-results" role="listbox" aria-label="Search results">{results.length ? results.map((result, idx) => <button type="button" role="option" aria-selected="false" key={`${result.kind}-${result.title}-${idx}`} onClick={() => { onSelect(result, draftQueryRef.current); closeSearch(false); }}><span className="search-result-kind">{result.kind}</span><strong>{result.title}</strong><span>{result.detail}</span></button>) : <p>No matching tasks, projects, Life Areas, or notes.</p>}</div>}
        {normalized.length < 2 && <p className="search-modal-hint">Search tasks, Life Areas, goals, and notes</p>}
      </section>
    </div>}
  </div>;
}

function App({ bootstrapError, bootstrapNotice }: { bootstrapError?: string; bootstrapNotice?: string } = {}) {
  const androidPhoneUXRequested = shouldUseAndroidPhoneUX(isAndroidApp(), window.location.search);
  const [androidPhoneUX, setAndroidPhoneUX] = useState(() => shouldUseAndroidPhoneUX(androidPhoneUXRequested, '', window.matchMedia('(max-width: 700px)').matches));
  const [androidBlurEnabled, setAndroidBlurEnabled] = useState(() => window.localStorage.getItem(androidBlurPreferenceKey) !== 'false');
  const [androidKeyboardOpen, setAndroidKeyboardOpen] = useState(false);
  const [section, setSection] = useState<Section>('today');
  const [journalFinishReason, setJournalFinishReason] = useState<FinishReason | null>(null);
  const [activeTab, setActiveTab] = useState<AppTab>('tasks');
  const [appearance, setAppearance] = useState<AppearanceSettings>(readAppearanceSettings);
  const [motionPreference, setMotionPreference] = useState<'system' | 'reduced'>(() => window.localStorage.getItem(motionPreferenceKey) === 'reduced' ? 'reduced' : 'system');
  const [todayRoutinesOpen, setTodayRoutinesOpen] = useState(() => window.localStorage.getItem('softly-forward-page-today-routines-open') !== 'false');
  const [planClosedTasksOpen, setPlanClosedTasksOpen] = useState(() => window.localStorage.getItem('softly-forward-page-plan-closed-open') === 'true');
  const [agendaWeekStartsOn, setAgendaWeekStartsOn] = useState<'sunday' | 'monday'>(() => window.localStorage.getItem('softly-forward-page-agenda-week-start') === 'monday' ? 'monday' : 'sunday');
  const [habitHistoryOpen, setHabitHistoryOpen] = useState(() => window.localStorage.getItem('softly-forward-page-habits-history-open') === 'true');
  const [journalStatsVisible, setJournalStatsVisible] = useState(() => window.localStorage.getItem('softly-forward-page-journal-stats') !== 'false');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => window.localStorage.getItem('softly-forward-sidebar-collapsed') === 'true');
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const [appSidebarWidth, setAppSidebarWidth] = useState(readAppSidebarWidth);
  const [notesSidebarWidth, setNotesSidebarWidth] = useState(() => readSidebarWidth(notesSidebarWidthKey, 285, 210, 400));
  const [journalSidebarWidth, setJournalSidebarWidth] = useState(() => readSidebarWidth(journalSidebarWidthKey, 255, 210, 360));
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false);
  const [selectedDate, setSelectedDate] = useState(localDateToday());
  const observedTodayRef = useRef(localDateToday());
  const [refreshKey, setRefreshKey] = useState(0);
  const [error, setError] = useState(bootstrapError ?? '');
  const [notice, setNotice] = useState(bootstrapNotice ?? '');
  const [quickTaskOpen, setQuickTaskOpen] = useState(false);
  const [quickTaskTitle, setQuickTaskTitle] = useState('');
  const [quickTaskAreaId, setQuickTaskAreaId] = useState('');
  const [quickTaskGoalId, setQuickTaskGoalId] = useState('');
  const [quickGoalOpen, setQuickGoalOpen] = useState(false);
  const [quickGoalName, setQuickGoalName] = useState('');
  const [quickGoalAreaId, setQuickGoalAreaId] = useState('');
  const [mobileNotebookDialogOpen, setMobileNotebookDialogOpen] = useState(false);
  const [mobileNotebookDraft, setMobileNotebookDraft] = useState('');
  const [activeTimer, setActiveTimer] = useState<ActiveTimer>();
  const [activeTimerTaskTitle, setActiveTimerTaskTitle] = useState('');
  const [activeTimerReady, setActiveTimerReady] = useState(false);
  const [focusLaunchTask, setFocusLaunchTask] = useState<Task>();
  const [globalSearchQuery, setGlobalSearchQuery] = useState('');
  const [inboxCount, setInboxCount] = useState(0);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [sidebarAreas, setSidebarAreas] = useState<Awaited<ReturnType<typeof lifeAreasRepository.list>>>([]);
  const [sidebarGoals, setSidebarGoals] = useState<Project[]>([]);
  const [sidebarNotebooks, setSidebarNotebooks] = useState<Awaited<ReturnType<typeof notebooksRepository.list>>>([]);
  const [sidebarNotes, setSidebarNotes] = useState<Awaited<ReturnType<typeof notesRepository.list>>>([]);
  const [sidebarSelectedNotebookId, setSidebarSelectedNotebookId] = useState(() => window.localStorage.getItem('softly-forward-notes-notebook') ?? '');
  const [sidebarSelectedNoteId, setSidebarSelectedNoteId] = useState(() => window.localStorage.getItem('softly-forward-notes-selected-note') ?? '');
  const [selectedAreaId, setSelectedAreaId] = useState('');
  const [selectedGoalId, setSelectedGoalId] = useState('');
  const [routineFilter, setRoutineFilter] = useState('');

  const [sidebarHabits, setSidebarHabits] = useState<Awaited<ReturnType<typeof habitsRepository.list>>>([]);
  const [sidebarHabitLogs, setSidebarHabitLogs] = useState<HabitLog[]>([]);
  const [notesPinnedOnly, setNotesPinnedOnly] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [globalMenuOpen, setGlobalMenuOpen] = useState(false);
  const quickAddRef = useRef<HTMLDivElement>(null);
  const mobileQuickAddRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!androidPhoneUXRequested) return;
    const phoneViewport = window.matchMedia('(max-width: 700px)');
    const updatePresentation = () => setAndroidPhoneUX(phoneViewport.matches);
    updatePresentation();
    phoneViewport.addEventListener('change', updatePresentation);
    return () => phoneViewport.removeEventListener('change', updatePresentation);
  }, [androidPhoneUXRequested]);

  useEffect(() => {
    document.body.classList.toggle('android-phone-ux', androidPhoneUX);
    return () => document.body.classList.remove('android-phone-ux');
  }, [androidPhoneUX]);

  useEffect(() => {
    document.body.classList.toggle('android-soft-blur-enabled', androidPhoneUX && androidBlurEnabled);
    return () => document.body.classList.remove('android-soft-blur-enabled');
  }, [androidPhoneUX, androidBlurEnabled]);

  useEffect(() => {
    if (!androidPhoneUX) return;
    const viewport = window.visualViewport;
    if (!viewport) return;
    const updateKeyboardState = () => setAndroidKeyboardOpen(window.innerHeight - viewport.height > 140);
    viewport.addEventListener('resize', updateKeyboardState);
    viewport.addEventListener('scroll', updateKeyboardState);
    updateKeyboardState();
    return () => {
      viewport.removeEventListener('resize', updateKeyboardState);
      viewport.removeEventListener('scroll', updateKeyboardState);
    };
  }, [androidPhoneUX]);
  const globalMenuRef = useRef<HTMLDivElement>(null);
  const sectionNavigationRef = useRef(0);

  useEffect(() => {
    const followCalendarDay = () => {
      const currentToday = localDateToday();
      const previousToday = observedTodayRef.current;
      if (currentToday === previousToday) return;
      observedTodayRef.current = currentToday;
      setSelectedDate((selected) => selected === previousToday ? currentToday : selected);
    };
    const timer = window.setInterval(followCalendarDay, 15_000);
    window.addEventListener('focus', followCalendarDay);
    document.addEventListener('visibilitychange', followCalendarDay);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', followCalendarDay);
      document.removeEventListener('visibilitychange', followCalendarDay);
    };
  }, []);

  useEffect(() => startFirebaseSyncMonitor(), []);

  useEffect(() => {
    const refreshAfterCloudChanges = () => setRefreshKey((value) => value + 1);
    window.addEventListener(cloudSyncDataAppliedEvent, refreshAfterCloudChanges);
    return () => window.removeEventListener(cloudSyncDataAppliedEvent, refreshAfterCloudChanges);
  }, []);

  useEffect(() => {
    const actionMenuSelector = '.task-more-actions[open], .all-task-options[open], .project-actions[open]';
    const closeOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      document.querySelectorAll<HTMLDetailsElement>(actionMenuSelector).forEach((menu) => {
        if (!menu.contains(target)) menu.open = false;
      });
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      document.querySelectorAll<HTMLDetailsElement>(actionMenuSelector).forEach((menu) => { menu.open = false; });
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, []);

  useEffect(() => {
    if (section === 'today') window.scrollTo(0, 0);
  }, [section]);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(''), 4200);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  useEffect(() => {
    if (!quickTaskOpen && !quickGoalOpen && !mobileNotebookDialogOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setQuickTaskOpen(false); setQuickGoalOpen(false); setMobileNotebookDialogOpen(false); setMobileNotebookDraft(''); }
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [quickTaskOpen, quickGoalOpen, mobileNotebookDialogOpen]);

  useEffect(() => {
    const openMobileNotebook = () => {
      if (!window.matchMedia('(max-width:620px)').matches) return;
      setMobileNotebookDraft('');
      setMobileNotebookDialogOpen(true);
      setMobileNavigationOpen(false);
    };
    window.addEventListener('softly-forward:notes-new-notebook', openMobileNotebook);
    return () => window.removeEventListener('softly-forward:notes-new-notebook', openMobileNotebook);
  }, []);

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!media) return;
    const update = () => setSystemDark(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    let disposed = false;
    const refreshSidebar = async () => {
      let [areas, habits, rules, goals, notebooks, notes] = await Promise.all([lifeAreasRepository.list(), habitsRepository.list(), scheduleRulesRepository.list(), projectsRepository.list(), notebooksRepository.list(), notesRepository.list()]);
      const previousAreaName = areas.find((area) => area.name === 'Art & Digital Art');
      if (previousAreaName) {
        await lifeAreasRepository.update(previousAreaName.id, { name: 'Digital Art' });
        areas = await lifeAreasRepository.list();
        window.dispatchEvent(new Event('softly-forward:life-areas-changed'));
      }
      if (disposed) return;
      setSidebarAreas(areas.filter((area) => !area.name.startsWith('__')).sort((a, b) => a.name.localeCompare(b.name)));
      setSidebarGoals(goals.filter((goal) => goal.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name)));
      setSidebarNotebooks(notebooks.sort((a, b) => a.name.localeCompare(b.name)));
      setSidebarNotes(notes.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt.localeCompare(a.updatedAt)));
      const scheduledIds = new Set(rules.flatMap((rule) => rule.habitId ? [rule.habitId] : []));
      setSidebarHabits(habits.filter((habit) => habit.kind !== 'routine' && !scheduledIds.has(habit.id)).sort((a, b) => a.name.localeCompare(b.name)));
    };
    const refresh = () => { void refreshSidebar().catch(reportError); };
    const handleNotesFilter = (event: Event) => setNotesPinnedOnly(Boolean((event as CustomEvent<boolean>).detail));
    const handleNotesSelection = (event: Event) => {
      const detail = (event as CustomEvent<{ notebookId?: string; noteId?: string }>).detail;
      setSidebarSelectedNotebookId(detail?.notebookId ?? '');
      setSidebarSelectedNoteId(detail?.noteId ?? '');
    };
    refresh();
    window.addEventListener(habitCollectionChangedEvent, refresh);
    window.addEventListener('softly-forward:life-areas-changed', refresh);
    window.addEventListener('softly-forward:project-data-changed', refresh);
    window.addEventListener('softly-forward:notes-filter', handleNotesFilter);
    window.addEventListener('softly-forward:notes-data-changed', refresh);
    window.addEventListener('softly-forward:notes-selection-changed', handleNotesSelection);
    return () => {
      disposed = true;
      window.removeEventListener(habitCollectionChangedEvent, refresh);
      window.removeEventListener('softly-forward:life-areas-changed', refresh);
      window.removeEventListener('softly-forward:project-data-changed', refresh);
      window.removeEventListener('softly-forward:notes-filter', handleNotesFilter);
      window.removeEventListener('softly-forward:notes-data-changed', refresh);
      window.removeEventListener('softly-forward:notes-selection-changed', handleNotesSelection);
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    const refreshHabitLogs = async () => {
      const today = localDateToday();
      const logs = await habitLogsRepository.listForHabitsOnDate(sidebarHabits.map((habit) => habit.id), today);
      if (!disposed) setSidebarHabitLogs(logs);
    };
    const handleLogChange = () => { void refreshHabitLogs().catch(reportError); };
    void refreshHabitLogs().catch(reportError);
    window.addEventListener(habitLogChangedEvent, handleLogChange);
    window.addEventListener('focus', handleLogChange);
    return () => {
      disposed = true;
      window.removeEventListener(habitLogChangedEvent, handleLogChange);
      window.removeEventListener('focus', handleLogChange);
    };
  }, [sidebarHabits]);

  useEffect(() => {
    const theme = resolveTheme(appearance, systemDark);
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.palette = resolvePalette(appearance, theme);
    window.localStorage.setItem(appearanceStorageKey, JSON.stringify(appearance));
  }, [appearance, systemDark]);

  useEffect(() => {
    if (motionPreference === 'reduced') document.documentElement.dataset.motion = 'reduced';
    else delete document.documentElement.dataset.motion;
    window.localStorage.setItem(motionPreferenceKey, motionPreference);
  }, [motionPreference]);

  useEffect(() => {
    window.localStorage.setItem('softly-forward-sidebar-collapsed', String(sidebarCollapsed));
  }, [sidebarCollapsed]);
  useEffect(() => { window.localStorage.setItem(appSidebarWidthKey, String(appSidebarWidth)); }, [appSidebarWidth]);
  useEffect(() => { window.localStorage.setItem(notesSidebarWidthKey, String(notesSidebarWidth)); }, [notesSidebarWidth]);
  useEffect(() => { window.localStorage.setItem(journalSidebarWidthKey, String(journalSidebarWidth)); }, [journalSidebarWidth]);

  useEffect(() => {
    if (!addMenuOpen && !globalMenuOpen && !mobileNavigationOpen) return;
    const dismissOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (addMenuOpen && !quickAddRef.current?.contains(target) && !mobileQuickAddRef.current?.contains(target)) setAddMenuOpen(false);
      if (globalMenuOpen && !globalMenuRef.current?.contains(target)) setGlobalMenuOpen(false);
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setAddMenuOpen(false); setGlobalMenuOpen(false); setMobileNavigationOpen(false); }
    };
    document.addEventListener('pointerdown', dismissOutside);
    window.addEventListener('keydown', dismissOnEscape);
    return () => { document.removeEventListener('pointerdown', dismissOutside); window.removeEventListener('keydown', dismissOnEscape); };
  }, [addMenuOpen, globalMenuOpen, mobileNavigationOpen]);

  useEffect(() => {
    let disposed = false;
    const refreshInboxCount = async () => {
      const tasks = await tasksRepository.list();
      if (!disposed) setInboxCount(tasks.filter((task) => !task.projectId && !task.lifeAreaId && !task.archivedAt && !task.deletedAt).length);
    };
    const handleInboxChange = () => { void refreshInboxCount().catch(reportError); };
    window.addEventListener('softly-forward:inbox-changed', handleInboxChange);
    void refreshInboxCount().catch(reportError);
    return () => {
      disposed = true;
      window.removeEventListener('softly-forward:inbox-changed', handleInboxChange);
    };
  }, []);

  useEffect(() => {
    if (window.localStorage.getItem('softly-forward-onboarding-complete') === 'true') return;
    let disposed = false;
    void (async () => {
      const database = await openDatabase();
      const counts = await Promise.all(storeNames.map((store) => database.count(store)));
      if (disposed) return;
      if (counts.every((count) => count === 0)) setOnboardingOpen(true);
      else window.localStorage.setItem('softly-forward-onboarding-complete', 'true');
    })().catch(reportError);
    return () => { disposed = true; };
  }, []);

  useEffect(() => startReminderScheduler(reportError), []);

  useEffect(() => {
    let disposed = false;
    const refreshActiveTimer = async () => {
      let timer = await activeTimersRepository.get();
      if (timer && Date.now() - Date.parse(timer.heartbeatAt) > 90_000) {
        try {
          await activeTimersRepository.stop(new Date(timer.heartbeatAt));
          if (!disposed) reportNotice('The timer was saved through Softly Forward’s last active moment.');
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
    window.addEventListener('softly-forward:active-timer-changed', handleChange);
    void refreshActiveTimer().catch(reportError).finally(() => setActiveTimerReady(true));
    return () => {
      disposed = true;
      window.removeEventListener('softly-forward:active-timer-changed', handleChange);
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

  async function createMobileNotebook(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = mobileNotebookDraft.trim();
    if (!name) return;
    try {
      const notebook = await notebooksRepository.create({ name });
      setSidebarNotebooks((current) => [...current, notebook].sort((left, right) => left.name.localeCompare(right.name)));
      setSidebarSelectedNotebookId(notebook.id);
      setSidebarSelectedNoteId('');
      setNotesPinnedOnly(false);
      setMobileNotebookDialogOpen(false);
      setMobileNotebookDraft('');
      window.dispatchEvent(new Event('softly-forward:notes-data-changed'));
      window.dispatchEvent(new CustomEvent('softly-forward:select-notebook', { detail: notebook.id }));
      await switchSection('notes');
      reportNotice('Notebook created.');
    } catch (cause) { reportError(cause); }
  }

  function openQuickTask() {
    const inArea = activeTab === 'tasks' && section === 'area-detail' && sidebarAreas.some((area) => area.id === selectedAreaId);
    const goal = inArea && selectedGoalId !== AREA_UNASSIGNED_ID ? sidebarGoals.find((item) => item.id === selectedGoalId) : undefined;
    setQuickTaskTitle('');
    setQuickTaskAreaId(inArea ? selectedAreaId : '');
    setQuickTaskGoalId(goal?.id ?? '');
    setQuickTaskOpen(true);
    window.setTimeout(() => document.getElementById('quick-task-title')?.focus(), 0);
  }

  function openQuickGoal() {
    const areaId = activeTab === 'tasks' && section === 'area-detail' && sidebarAreas.some((area) => area.id === selectedAreaId)
      ? selectedAreaId
      : sidebarAreas.length === 1 ? sidebarAreas[0].id : '';
    setQuickGoalName('');
    setQuickGoalAreaId(areaId);
    setQuickGoalOpen(true);
    window.setTimeout(() => document.getElementById('quick-goal-name')?.focus(), 0);
  }

  async function createQuickTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = quickTaskTitle.trim();
    if (!title) return;
    try {
      await tasksRepository.create({ title, status: 'todo', ...(quickTaskAreaId ? { lifeAreaId: quickTaskAreaId } : {}), ...(quickTaskGoalId ? { projectId: quickTaskGoalId } : {}) });
      setQuickTaskOpen(false);
      setQuickTaskTitle('');
      window.dispatchEvent(new Event('softly-forward:project-data-changed'));
      window.dispatchEvent(new Event('softly-forward:inbox-changed'));
      reportNotice(quickTaskGoalId
        ? `Task added to ${sidebarGoals.find((goal) => goal.id === quickTaskGoalId)?.name ?? 'goal'}.`
        : quickTaskAreaId
          ? `Task added to ${sidebarAreas.find((area) => area.id === quickTaskAreaId)?.name ?? 'Life Area'}.`
          : 'Task captured in Inbox.');
    } catch (cause) { reportError(cause); }
  }

  async function createQuickGoal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = quickGoalName.trim();
    if (!name || !quickGoalAreaId) return;
    try {
      await projectsRepository.create({ name, status: 'active', lifeAreaId: quickGoalAreaId });
      setQuickGoalOpen(false);
      setQuickGoalName('');
      window.dispatchEvent(new Event('softly-forward:project-data-changed'));
      reportNotice('Goal created.');
    } catch (cause) { reportError(cause); }
  }

  function dismissFeedback() {
    setError('');
    setNotice('');
  }

  function reportNotice(message: string) {
    setError('');
    setNotice(message);
    window.dispatchEvent(new Event('softly-forward:inbox-changed'));
  }

  function completeOnboarding() {
    window.localStorage.setItem('softly-forward-onboarding-complete', 'true');
    setOnboardingOpen(false);
    setRefreshKey((value) => value + 1);
  }

  async function switchSection(next: Section) {
    const navigationRequest = ++sectionNavigationRef.current;
    try {
      await preloadSection(next);
    } catch (cause) {
      if (navigationRequest === sectionNavigationRef.current) {
        reportError(cause);
      }
      return;
    }
    if (navigationRequest !== sectionNavigationRef.current) return;
    const commitSection = () => {
      setSection(next);
      setActiveTab(tabForSection(next));
      setJournalFinishReason(null);
      setError('');
      setNotice('');
      setAddMenuOpen(false);
      setGlobalMenuOpen(false);
    };
    commitSection();
  }

  async function openFinishDay(reason: FinishReason) {
    setSelectedDate(localDateToday());
    await switchSection('journal');
    setJournalFinishReason(reason);
  }

  function switchTab(tab: AppTab) {
    setGlobalSearchQuery('');
    if (tab === 'tasks') switchSection('projects');
    else if (tab === 'notes') switchSection('notes');
    else if (tab === 'habits') { setNotesPinnedOnly(false); switchSection('habits'); }
    else switchSection('journal');
  }

  function updatePagePreference<T extends string | boolean>(key: string, value: T, update: (next: T) => void) {
    window.localStorage.setItem(key, String(value));
    update(value);
  }

  async function startTaskTimerRecord(task: Task) {
    const timer = await activeTimersRepository.start(task.id);
    setActiveTimer(timer);
    setActiveTimerTaskTitle(task.title);
    window.dispatchEvent(new Event('softly-forward:active-timer-changed'));
    reportNotice(`Timer started for ${task.title}.`);
  }

  async function startTaskTimer(task: Task) {
    try {
      await startTaskTimerRecord(task);
    } catch (cause) { reportError(cause); }
  }

  async function startFocusTracking(taskId: string) {
    if (activeTimer) {
      if (activeTimer.taskId === taskId) return;
      throw new Error('Stop the other running task timer before starting focus.');
    }
    const task = await tasksRepository.get(taskId);
    if (!task) throw new Error('This task is no longer available.');
    await startTaskTimerRecord(task);
  }

  async function stopTaskTimerRecord() {
    const entries = await activeTimersRepository.stop();
    const minutes = entries.reduce((total, entry) => total + entry.durationMinutes, 0);
    setActiveTimer(undefined);
    setActiveTimerTaskTitle('');
    window.dispatchEvent(new Event('softly-forward:active-timer-changed'));
    window.dispatchEvent(new Event('softly-forward:project-data-changed'));
    reportNotice(`Timer stopped. ${formatDuration(minutes)} added to ${activeTimerTaskTitle || 'the task'}.`);
  }

  async function stopTaskTimer() {
    try { await stopTaskTimerRecord(); }
    catch (cause) { reportError(cause); }
  }

  const tabItems: Array<{ id: AppTab; label: string }> = [
    { id: 'tasks', label: 'Plan' }, { id: 'notes', label: 'Notes' }, { id: 'habits', label: 'Habits' },
    { id: 'journal', label: 'Journal' },
  ];
  const sidebarItems: Array<{ id: string; label: string; icon?: ReactNode; section?: Section; action?: () => void; count?: number; kind?: 'heading'; active?: boolean; nested?: boolean }> = activeTab === 'tasks'
    ? [
      { id: 'all-tasks', label: 'All tasks', icon: <AppIcon name="list" />, section: 'projects' },
      { id: 'inbox', label: 'Inbox', icon: <AppIcon name="inbox" />, section: 'inbox', count: inboxCount },
      { id: 'agenda', label: 'Agenda', icon: <AppIcon name="calendar" />, section: 'calendar' },
      { id: 'routines', label: 'Routines', icon: <AppIcon name="clock" />, active: section === 'schedule', action: () => { setRoutineFilter(''); switchSection('schedule'); } },
      { id: 'areas-heading', label: 'Areas of life', icon: '', kind: 'heading' },
      ...sidebarAreas.flatMap((area) => {
        const areaIsOpen = section === 'area-detail' && selectedAreaId === area.id;
        return [
          { id: `area-${area.id}`, label: area.name, icon: <AppIcon name="home" />, active: areaIsOpen && !selectedGoalId, action: () => { setGlobalSearchQuery(''); setSelectedAreaId(area.id); setSelectedGoalId(''); setRoutineFilter(''); switchSection('area-detail'); } },
          ...(areaIsOpen ? [
            ...sidebarGoals.filter((goal) => goal.lifeAreaId === area.id).map((goal) => ({ id: `goal-${goal.id}`, label: goal.name, icon: <AppIcon name="target" />, nested: true, active: selectedGoalId === goal.id, action: () => { setSelectedGoalId(goal.id); setGlobalSearchQuery(''); switchSection('area-detail'); } })),
            { id: `area-unassigned-${area.id}`, label: 'Unassigned', icon: <AppIcon name="list" />, nested: true, active: selectedGoalId === AREA_UNASSIGNED_ID, action: () => { setSelectedGoalId(AREA_UNASSIGNED_ID); setGlobalSearchQuery(''); switchSection('area-detail'); } },
          ] : []),
        ];
      }),
    ]
    : activeTab === 'notes'
      ? [
        { id: 'notebooks-heading', label: 'Notebooks', kind: 'heading' },
        ...sidebarNotebooks.map((notebook) => ({ id: `notebook-${notebook.id}`, label: notebook.name, icon: <AppIcon name="book" />, section: 'notes' as Section, active: sidebarSelectedNotebookId === notebook.id, action: () => { setNotesPinnedOnly(false); setSidebarSelectedNotebookId(notebook.id); setSidebarSelectedNoteId(''); window.dispatchEvent(new CustomEvent('softly-forward:select-notebook', { detail: notebook.id })); switchSection('notes'); } })),
        { id: 'new-notebook', label: 'New notebook', icon: <AppIcon name="plus" />, section: 'notes' as Section, action: () => { openNotebookCreator(); switchSection('notes'); } },
        { id: 'notes-heading', label: 'Notes', kind: 'heading' },
        ...sidebarNotes.map((note) => ({ id: `note-${note.id}`, label: note.title, icon: <AppIcon name={note.pinned ? 'pin' : 'notes'} />, section: 'notes' as Section, active: sidebarSelectedNoteId === note.id, action: () => { setNotesPinnedOnly(false); setSidebarSelectedNoteId(note.id); setSidebarSelectedNotebookId(''); window.dispatchEvent(new CustomEvent('softly-forward:open-note', { detail: note.id })); switchSection('notes'); } })),
      ]
      : activeTab === 'habits'
        ? [
          { id: 'habit-tracker', label: 'Tracker', icon: <AppIcon name="habit" />, section: 'habits', active: section === 'habits' && !globalSearchQuery.trim(), action: () => { setGlobalSearchQuery(''); switchSection('habits'); } },
          ...sidebarHabits.map((habit) => ({ id: `habit-${habit.id}`, label: habit.name, icon: <HabitIcon icon={habit.icon} size={18} />, section: 'habits' as Section, active: section === 'habits' && globalSearchQuery.trim() === habit.name, action: () => { setGlobalSearchQuery(habit.name); switchSection('habits'); } })),
        ]
        : activeTab === 'journal'
          ? [
            { id: 'journal-today', label: 'Today', icon: <AppIcon name="journal" />, section: 'journal' },
            { id: 'journal-history', label: 'Past entries', icon: <AppIcon name="clock" />, section: 'archive' },
          ]
          : [];

  const addActions: Array<{ label: string; description: string; run: () => void }> = activeTab === 'tasks'
    ? section === 'schedule'
      ? [
        { label: 'Routine', description: 'Add an activity to your schedule', run: () => { document.getElementById('new-routine')?.focus(); setAddMenuOpen(false); } },
        { label: 'Routine block', description: 'Create a time window for routines', run: () => { document.getElementById('create-routine-block')?.click(); setAddMenuOpen(false); } },
      ]
      : section === 'calendar'
        ? [{ label: 'Agenda event', description: 'Add an appointment or outing', run: () => { const button = document.querySelector('.event-calendar-section .section-heading .button.primary'); if (button instanceof HTMLButtonElement) button.click(); setAddMenuOpen(false); } }]
        : [
          { label: 'Task', description: 'Add a task to Inbox, a Life Area, or a goal', run: openQuickTask },
          { label: 'Goal', description: 'Choose a Life Area for this goal', run: openQuickGoal },
          { label: 'Life Area', description: 'Create a space for an area of your life', run: () => { switchSection('areas'); window.setTimeout(() => document.getElementById('new-area-name')?.focus(), 0); } },
        ]
    : activeTab === 'notes'
      ? [{ label: 'Note', description: 'Capture a thought in this notebook', run: () => { window.dispatchEvent(new Event('softly-forward:notes-new')); setAddMenuOpen(false); } }, { label: 'Notebook', description: 'Create a place for related notes', run: () => { openNotebookCreator(); setAddMenuOpen(false); } }]
      : activeTab === 'habits'
        ? [{ label: 'Habit', description: 'Add one small activity to track', run: () => { window.dispatchEvent(new Event('softly-forward:habits-new')); setAddMenuOpen(false); } }]
        : [{ label: 'Journal entry', description: 'Write today’s reflection', run: () => { setSelectedDate(localDateToday()); switchSection('journal'); } }];

  const sidebarHeading = activeTab === 'tasks' ? 'Workspace' : activeTab === 'notes' ? 'Library' : activeTab === 'habits' ? 'Your habits' : 'Journal';
  const openNotebookCreator = () => {
    setNotesPinnedOnly(false);
    if (window.matchMedia('(max-width:620px)').matches) {
      setMobileNotebookDraft('');
      setMobileNotebookDialogOpen(true);
      setMobileNavigationOpen(false);
      return;
    }
    window.dispatchEvent(new Event('softly-forward:notes-new-notebook'));
  };
  const pendingHabitCount = useMemo(() => {
    const habitLogsById = new Map(sidebarHabitLogs.map((log) => [log.habitId, log]));
    return sidebarHabits.reduce((count, habit) => {
      const status = habitLogsById.get(habit.id)?.status;
      return count + (status === 'completed' || status === 'skipped' ? 0 : 1);
    }, 0);
  }, [sidebarHabitLogs, sidebarHabits]);
  const pendingHabitBadge = pendingHabitCount > 0
    ? <span className="tab-badge" aria-label={`${pendingHabitCount} habits not logged today`}>{pendingHabitCount}</span>
    : undefined;
  const mainNavItems: Array<{ id: string; label: string; active: boolean; onClick: () => void; badge?: ReactNode }> = [
    { id: 'today', label: 'Today', active: activeTab === 'tasks' && section === 'today', onClick: () => switchSection('today') },
    { id: 'tasks', label: 'Plan', active: activeTab === 'tasks' && ['inbox', 'areas', 'area-detail', 'projects', 'schedule', 'calendar', 'archive'].includes(section), onClick: () => switchTab('tasks'), badge: pendingHabitBadge },
    ...tabItems.filter((item) => item.id !== 'tasks').map((item) => ({
      id: item.id,
      label: item.label,
      active: activeTab === item.id,
      onClick: () => switchTab(item.id),
      ...(item.id === 'habits' && pendingHabitBadge ? { badge: pendingHabitBadge } : {}),
    })),
  ];
  const isTaskFocusPage = activeTab === 'tasks' && section === 'today';
  const isSettingsPage = section === 'settings';
  const activeSidebarCollapsed = sidebarCollapsed && activeTab !== 'journal';
  const mobilePageTitle = section === 'projects' ? 'All tasks'
    : section === 'area-detail' ? sidebarAreas.find((area) => area.id === selectedAreaId)?.name ?? sectionTitles[section]
      : sectionTitles[section];
  const quickAddControl = <div className={`quick-add-anchor${isTaskFocusPage ? ' topbar-quick-add-anchor' : ''}${addMenuOpen ? ' is-open' : ''}`} ref={quickAddRef}>
    {addMenuOpen && <div className="quick-add-backdrop" aria-hidden="true" onMouseDown={() => setAddMenuOpen(false)} />}
    {addMenuOpen && <div className="quick-add-menu" role="menu" aria-label={`Add to ${activeTab}`}>
      <p className="quick-add-caption">{activeTab === 'tasks' ? 'WHAT SHOULD I ADD?' : `ADD TO ${activeTab.toUpperCase()}`}</p>
      {addActions.map((action) => <button key={action.label} type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); action.run(); }}><strong>{action.label}</strong><span>{action.description}</span></button>)}
    </div>}
    <button type="button" className="quick-add-button" aria-label="Add to current tab" aria-expanded={addMenuOpen} onClick={() => setAddMenuOpen((open) => !open)}><AppIcon name="plus" size={21} /></button>
  </div>;
  const mobileQuickAddControl = <div className={`quick-add-anchor ${androidPhoneUX ? 'android-topbar-quick-add-anchor' : 'mobile-quick-add-anchor'}${addMenuOpen ? ' is-open' : ''}`} ref={mobileQuickAddRef} style={androidPhoneUX ? { position: 'relative', inset: 'auto', margin: 0 } : undefined}>
    {addMenuOpen && <div className="quick-add-backdrop" aria-hidden="true" onMouseDown={() => setAddMenuOpen(false)} />}
    {addMenuOpen && <div className="quick-add-menu" role="menu" aria-label={`Add to ${activeTab}`}>
      <p className="quick-add-caption">{activeTab === 'tasks' ? 'WHAT SHOULD I ADD?' : `ADD TO ${activeTab.toUpperCase()}`}</p>
      {addActions.map((action) => <button key={action.label} type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); action.run(); }}><strong>{action.label}</strong><span>{action.description}</span></button>)}
    </div>}
    <button type="button" className="quick-add-button" aria-label="Add to current tab" aria-expanded={addMenuOpen} onClick={() => setAddMenuOpen((open) => !open)}><AppIcon name="plus" size={21} /></button>
  </div>;

  return (
    <div className={`app-frame${androidPhoneUX ? ' android-phone-ux' : ''}${androidKeyboardOpen ? ' android-keyboard-open' : ''}${activeSidebarCollapsed ? ' sidebar-collapsed' : ''}${mobileNavigationOpen ? ' mobile-navigation-open' : ''}${activeTab === 'journal' ? ' journal-active' : ''}${activeTab === 'habits' ? ' habits-active' : ''}${activeTab === 'notes' ? ' notes-active' : ''}${isTaskFocusPage ? ' task-focus-mode' : ''}${isSettingsPage ? ' settings-active' : ''}`} style={{ '--softly-forward-sidebar-width': `${appSidebarWidth}px` } as CSSProperties}>
      {mobileNavigationOpen && <button className="mobile-navigation-backdrop" type="button" aria-label="Close navigation" onClick={() => setMobileNavigationOpen(false)} />}
      {!isSettingsPage && <aside className={`app-sidebar${activeSidebarCollapsed ? ' is-collapsed' : ''} sidebar-${activeTab}`} aria-label={`${tabItems.find((item) => item.id === activeTab)?.label} navigation`} aria-modal={mobileNavigationOpen ? true : undefined}>
        <SidebarResizeHandle value={appSidebarWidth} min={80} max={360} label="navigation sidebar" cssVariable="--softly-forward-sidebar-width" variableTarget=".app-frame" onChange={setAppSidebarWidth} />
        {['tasks', 'habits'].includes(activeTab) && <div className="sidebar-brand-row sidebar-title-row">
          <p className="sidebar-caption">{sidebarHeading}</p>
          <button className="sidebar-collapse-toggle" type="button" aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-pressed={sidebarCollapsed} onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}>
            <span aria-hidden="true">{sidebarCollapsed ? '›' : '‹'}</span>
          </button>
        </div>}
        {!['tasks', 'habits'].includes(activeTab) && <div className="sidebar-brand-row sidebar-title-row phone-sidebar-brand-row"><p className="sidebar-caption">{sidebarHeading}</p></div>}
        <nav className="section-nav" aria-label="Softly Forward sections">
          {sidebarItems.map((item) => item.kind === 'heading'
            ? <p className="sidebar-list-heading" key={item.id}>{item.label}</p>
            : <button key={item.id} title={sidebarCollapsed ? item.label : undefined} aria-label={sidebarCollapsed ? item.label : undefined} className={`nav-button${item.active || (!item.action && item.section === section) ? ' active' : ''}${item.nested ? ' goal-nav-button' : ''}`} onClick={() => { if (item.action) item.action(); else if (item.section) void switchSection(item.section); setMobileNavigationOpen(false); }} aria-current={item.active || (!item.action && item.section === section) ? 'page' : undefined}><span className="nav-icon">{item.icon}</span><span className="nav-label">{item.label}</span>{item.count ? <span className="nav-count">{item.count}</span> : null}</button>)}
        </nav>
        <div className="sidebar-bottom">
          {activeTab === 'tasks' && <button type="button" className={`nav-button sidebar-logbook-button${section === 'archive' ? ' active' : ''}`} title={sidebarCollapsed ? 'Logbook' : undefined} aria-current={section === 'archive' ? 'page' : undefined} onClick={() => switchSection('archive')}><span className="nav-icon"><AppIcon name="archive" /></span><span className="nav-label">Logbook</span></button>}
          {quickAddControl}
        </div>
      </aside>}

      <main className="app-main">
        <header className="app-topbar">
          <h1 className="sr-only">{sectionTitles[section]}</h1>
          <button type="button" className="mobile-workspace-trigger" aria-label={`Open ${activeTab} navigation`} aria-expanded={mobileNavigationOpen} onClick={() => setMobileNavigationOpen((open) => !open)}>
            <span className="mobile-menu-glyph" aria-hidden="true"><i /><i /><i /></span>
            <span className="mobile-workspace-title">{mobilePageTitle}</span>
            <AppIcon name="chevron-down" size={15} />
          </button>
          <div className="header-tools" aria-label="Quick tools">
            <GlobalSearch query={globalSearchQuery} onQueryChange={setGlobalSearchQuery} onError={reportError} onSelect={(nextSection, query) => {
              if (nextSection.kind === 'Note' && nextSection.noteId) { window.localStorage.setItem('softly-forward-notes-selected-note', nextSection.noteId); setGlobalSearchQuery(''); switchSection('notes'); }
              else if (nextSection.kind === 'Life Area' && nextSection.areaId) { setGlobalSearchQuery(''); setSelectedAreaId(nextSection.areaId); setSelectedGoalId(''); switchSection('area-detail'); }
              else if (nextSection.areaId) { setGlobalSearchQuery(''); setSelectedAreaId(nextSection.areaId); setSelectedGoalId(nextSection.projectId ?? ''); switchSection('area-detail'); }
              else { setGlobalSearchQuery(query); switchSection(nextSection.section); }
            }} />
            <MoodTracker onError={reportError} />
            <button type="button" className="global-action-button header-settings-button" title="Settings · Ctrl+," aria-label="Open settings" onClick={() => switchSection('settings')}><AppIcon name="settings" size={19} /></button>
            {androidPhoneUX && !isSettingsPage && activeTab !== 'journal' && mobileQuickAddControl}
            {activeSidebarCollapsed && !isTaskFocusPage && !isSettingsPage && <button type="button" className="global-action-button sidebar-restore-button" title="Show sidebar" aria-label="Show sidebar" onClick={() => setSidebarCollapsed(false)}><AppIcon name="chevron-right" size={18} /></button>}
          </div>
          <nav className="global-tab-nav" aria-label="Main tabs">
            {mainNavItems.map((item) => <button key={item.id} className={item.active ? 'global-tab active' : 'global-tab'} type="button" onClick={() => { item.onClick(); setMobileNavigationOpen(false); }} aria-current={item.active ? 'page' : undefined}><span className="mobile-tab-icon"><AppIcon name={item.id === 'today' ? 'today' : item.id === 'tasks' ? 'list' : item.id === 'notes' ? 'notes' : item.id === 'habits' ? 'habit' : 'journal'} size={19} /></span><span className="mobile-tab-label">{item.label}</span>{item.badge}</button>)}
          </nav>
          {activeTimer && <div className="running-timer" role="status"><span><span className="running-indicator" aria-hidden="true">●</span>{activeTimerTaskTitle} · <LiveTimer startedAt={activeTimer.startedAt} /></span><button className="button small" type="button" onClick={() => void stopTaskTimer()}>Stop timer</button></div>}
          <div id="softly-forward-tab-actions" className="topbar-actions">
            {activeTab !== 'notes' && <>
              <div className="global-menu-anchor" ref={globalMenuRef}>
                <button type="button" className={`global-action-button${globalMenuOpen ? ' active' : ''}`} title="Page options" aria-label="Open page options" aria-expanded={globalMenuOpen} onClick={() => setGlobalMenuOpen((open) => !open)}><AppIcon name="more" size={19} /></button>
                {globalMenuOpen && <div className="global-menu page-options-menu" role="menu" aria-label={`${section === 'today' ? 'Today' : section === 'calendar' ? 'Agenda' : activeTab === 'habits' ? 'Habits' : activeTab === 'journal' ? 'Journal' : ['inbox', 'areas', 'area-detail', 'projects', 'schedule', 'archive'].includes(section) ? 'Plan' : 'Workspace'} options`}>
                  <p className="quick-add-caption">{section === 'today' ? 'TODAY' : section === 'calendar' ? 'AGENDA' : activeTab === 'habits' ? 'HABITS' : activeTab === 'journal' ? 'JOURNAL' : ['inbox', 'areas', 'area-detail', 'projects', 'schedule', 'archive'].includes(section) ? 'PLAN' : 'WORKSPACE'}</p>
                  {section === 'today' && <button type="button" role="menuitemcheckbox" aria-checked={todayRoutinesOpen} onClick={() => updatePagePreference('softly-forward-page-today-routines-open', !todayRoutinesOpen, setTodayRoutinesOpen)}><span>Keep routine section open</span><span className={`page-menu-checkbox${todayRoutinesOpen ? ' checked' : ''}`} aria-hidden="true">{todayRoutinesOpen && <AppIcon name="check" size={12} />}</span></button>}
                  {activeTab === 'tasks' && ['inbox', 'areas', 'area-detail', 'projects', 'schedule', 'archive'].includes(section) && <button type="button" role="menuitemcheckbox" aria-checked={planClosedTasksOpen} onClick={() => updatePagePreference('softly-forward-page-plan-closed-open', !planClosedTasksOpen, setPlanClosedTasksOpen)}><span>Keep closed tasks open in All tasks</span><span className={`page-menu-checkbox${planClosedTasksOpen ? ' checked' : ''}`} aria-hidden="true">{planClosedTasksOpen && <AppIcon name="check" size={12} />}</span></button>}
                  {section === 'calendar' && <>
                    <div className="global-menu-setting"><span>Week starts on</span><div role="group" aria-label="First day of the week">
                      <button type="button" role="radio" aria-checked={agendaWeekStartsOn === 'sunday'} className={agendaWeekStartsOn === 'sunday' ? 'selected' : ''} onClick={() => updatePagePreference('softly-forward-page-agenda-week-start', 'sunday', setAgendaWeekStartsOn)}>Sunday</button>
                      <button type="button" role="radio" aria-checked={agendaWeekStartsOn === 'monday'} className={agendaWeekStartsOn === 'monday' ? 'selected' : ''} onClick={() => updatePagePreference('softly-forward-page-agenda-week-start', 'monday', setAgendaWeekStartsOn)}>Monday</button>
                    </div></div>
                    <button type="button" role="menuitem" onClick={() => { window.dispatchEvent(new Event('softly-forward:agenda-today')); setGlobalMenuOpen(false); }}>Jump to today</button>
                  </>}
                  {section === 'habits' && <button type="button" role="menuitemcheckbox" aria-checked={habitHistoryOpen} onClick={() => updatePagePreference('softly-forward-page-habits-history-open', !habitHistoryOpen, setHabitHistoryOpen)}><span>Keep recent activity open</span><span className={`page-menu-checkbox${habitHistoryOpen ? ' checked' : ''}`} aria-hidden="true">{habitHistoryOpen && <AppIcon name="check" size={12} />}</span></button>}
                  {section === 'journal' && <>
                    <button type="button" role="menuitemcheckbox" aria-checked={journalStatsVisible} onClick={() => updatePagePreference('softly-forward-page-journal-stats', !journalStatsVisible, setJournalStatsVisible)}><span>Show journal statistics</span><span className={`page-menu-checkbox${journalStatsVisible ? ' checked' : ''}`} aria-hidden="true">{journalStatsVisible && <AppIcon name="check" size={12} />}</span></button>
                    <button type="button" role="menuitem" onClick={() => { window.dispatchEvent(new Event('softly-forward:journal-edit-template')); setGlobalMenuOpen(false); }}>Edit journal template</button>
                  </>}
                  <div className="global-menu-divider" />
                  <p className="quick-add-caption">WORKSPACE</p>
                  <button type="button" role="menuitem" onClick={() => switchSection('backup')}>Backups</button>
                </div>}
              </div>
            </>}
          </div>
        </header>
        <div className="main-content" data-tab={activeTab}>
          <div key={section === 'area-detail' ? `${section}-${selectedAreaId}-${selectedGoalId}` : section} className="workspace-page-enter">
          <Suspense fallback={null}>
          {section === 'today' && <TodayPanel key={`today-${refreshKey}`} localDate={selectedDate} onDateChange={setSelectedDate} onError={reportError} onNotice={reportNotice} onOpenSchedule={() => switchSection('schedule')} onOpenJournal={openFinishDay} onOpenProjects={() => switchSection(selectedAreaId ? 'area-detail' : 'areas')} onOpenCalendar={() => switchSection('calendar')} onFocusTask={setFocusLaunchTask} routinesOpen={todayRoutinesOpen} onRoutinesOpenChange={(open) => updatePagePreference('softly-forward-page-today-routines-open', open, setTodayRoutinesOpen)} />}
          {section === 'calendar' && <EventCalendarPanel key={`calendar-${refreshKey}`} onError={reportError} onNotice={reportNotice} weekStartsOn={agendaWeekStartsOn} />}
          {section === 'inbox' && <ProjectsPanel key={`inbox-${refreshKey}`} inboxOnly searchQuery={globalSearchQuery} onError={reportError} onNotice={reportNotice} onStartTimer={startTaskTimer} onStopTimer={stopTaskTimer} />}
          {section === 'areas' && <LifeAreasPanel key={`areas-${refreshKey}`} searchQuery={globalSearchQuery} onError={reportError} onNotice={reportNotice} onOpenArea={(areaId) => { setSelectedAreaId(areaId); setSelectedGoalId(''); setGlobalSearchQuery(''); switchSection('area-detail'); }} />}
          {section === 'area-detail' && sidebarAreas.some((area) => area.id === selectedAreaId) && <AreaWorkspacePanel key={`area-${selectedAreaId}-${refreshKey}`} areaId={selectedAreaId} selectedGoalId={selectedGoalId} activeTimer={activeTimer} onStartTimer={startTaskTimer} onStopTimer={stopTaskTimer} onError={reportError} onNotice={reportNotice} />}
          {section === 'schedule' && <SchedulePanel key={`schedule-${refreshKey}-${routineFilter}`} initialRoutineSearch={routineFilter} onError={reportError} onNotice={reportNotice} />}
          {section === 'habits' && <HabitsPanel key={`habits-${refreshKey}`} localDate={selectedDate} onError={reportError} onNotice={reportNotice} searchQuery={globalSearchQuery} onOpenToday={() => { setSelectedDate(localDateToday()); switchSection('today'); }} historyOpen={habitHistoryOpen} onHistoryOpenChange={(open) => updatePagePreference('softly-forward-page-habits-history-open', open, setHabitHistoryOpen)} />}
          {section === 'projects' && <AllTasksPanel key={`all-tasks-${refreshKey}`} searchQuery={globalSearchQuery} onError={reportError} onNotice={reportNotice} activeTimer={activeTimer} onStartTimer={startTaskTimer} onStopTimer={stopTaskTimer} onFocusTask={setFocusLaunchTask} showClosed={planClosedTasksOpen} onShowClosedChange={(open) => updatePagePreference('softly-forward-page-plan-closed-open', open, setPlanClosedTasksOpen)} />}
          {section === 'journal' && (journalFinishReason
            ? <JournalPanel key={`journal-review-${refreshKey}`} localDate={selectedDate} onDateChange={setSelectedDate} finishReason={journalFinishReason} onError={reportError} onNotice={reportNotice} onBackToToday={() => { setSelectedDate(localDateToday()); void switchSection('today'); }} />
            : <JournalWorkspace key={`journal-${refreshKey}`} localDate={selectedDate} onDateChange={setSelectedDate} onError={reportError} onNotice={reportNotice} sidebarWidth={journalSidebarWidth} onSidebarWidthChange={setJournalSidebarWidth} showStats={journalStatsVisible} />)}
          {section === 'archive' && <ArchivePanel key={`archive-${refreshKey}`} onError={reportError} onNotice={reportNotice} />}
          {section === 'backup' && <BackupPanel onError={reportError} onNotice={reportNotice} onRestored={() => { window.dispatchEvent(new Event(habitCollectionChangedEvent)); setRefreshKey((value) => value + 1); }} />}
          {section === 'settings' && <SettingsPanel
            appearance={appearance}
            onAppearanceChange={setAppearance}
            androidPhoneUX={androidPhoneUX}
            androidBlurEnabled={androidBlurEnabled}
            onAndroidBlurChange={(enabled) => {
              setAndroidBlurEnabled(enabled);
              window.localStorage.setItem(androidBlurPreferenceKey, String(enabled));
              reportNotice(enabled ? 'Soft background blur is on.' : 'Soft background blur is off.');
            }}
            motionPreference={motionPreference}
            onMotionPreferenceChange={setMotionPreference}
            onOpenBackups={() => { void switchSection('backup'); }}
            onResetSidebarLayout={() => {
              setSidebarCollapsed(false);
              setAppSidebarWidth(246);
              setNotesSidebarWidth(285);
              setJournalSidebarWidth(255);
            }}
            onError={reportError}
            onNotice={reportNotice}
          />}
          {section === 'notes' && <NotesPanel key={`notes-${refreshKey}`} onError={reportError} onNotice={reportNotice} searchQuery={globalSearchQuery} pinnedOnly={notesPinnedOnly} sidebarCollapsed={sidebarCollapsed} sidebarWidth={notesSidebarWidth} onSidebarWidthChange={setNotesSidebarWidth} onToggleSidebar={() => setSidebarCollapsed((collapsed) => !collapsed)} />}
          </Suspense>
          </div>
        </div>
      </main>
      {!androidPhoneUX && mobileQuickAddControl}
      <FocusWorkspace
        launchTask={focusLaunchTask}
        onLaunchDismiss={() => setFocusLaunchTask(undefined)}
        activeTimerTaskId={activeTimer?.taskId}
        timerReady={activeTimerReady}
        onStartTracking={startFocusTracking}
        onStopTracking={stopTaskTimerRecord}
        onError={reportError}
        onNotice={reportNotice}
      />
      {(error || notice) && <div className="feedback-toast-region">
        <div className={`feedback-toast ${error ? 'error' : 'success'}`} role={error ? 'alert' : 'status'}>
          <span>{error || notice}</span>
          <button type="button" aria-label="Dismiss notification" onClick={dismissFeedback}>×</button>
        </div>
      </div>}
      {mobileNotebookDialogOpen && <div className="modal-backdrop quick-create-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) { setMobileNotebookDialogOpen(false); setMobileNotebookDraft(''); } }}>
        <section className="quick-create-dialog" role="dialog" aria-modal="true" aria-labelledby="mobile-notebook-heading">
          <div className="form-heading"><div><p className="eyebrow">Notes</p><h3 id="mobile-notebook-heading">New notebook</h3></div><button className="routine-close-button" type="button" aria-label="Close new notebook form" onClick={() => { setMobileNotebookDialogOpen(false); setMobileNotebookDraft(''); }}>×</button></div>
          <form onSubmit={(event) => void createMobileNotebook(event)}>
            <label htmlFor="mobile-notebook-name">Notebook name<input id="mobile-notebook-name" value={mobileNotebookDraft} onChange={(event) => setMobileNotebookDraft(event.target.value)} placeholder="e.g. Reading list" maxLength={120} required autoFocus /></label>
            <div className="form-actions"><button className="button" type="button" onClick={() => { setMobileNotebookDialogOpen(false); setMobileNotebookDraft(''); }}>Cancel</button><button className="button primary" type="submit">Create notebook</button></div>
          </form>
        </section>
      </div>}
      {quickTaskOpen && <div className="modal-backdrop quick-create-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setQuickTaskOpen(false); }}>
        <section className="quick-create-dialog" role="dialog" aria-modal="true" aria-labelledby="quick-task-heading">
          <div className="form-heading"><div><p className="eyebrow">New task</p><h3 id="quick-task-heading">What needs to be done?</h3></div><button className="routine-close-button" type="button" aria-label="Close task form" onClick={() => setQuickTaskOpen(false)}>×</button></div>
          <form onSubmit={(event) => void createQuickTask(event)}>
            <label htmlFor="quick-task-title">Task<input id="quick-task-title" value={quickTaskTitle} onChange={(event) => setQuickTaskTitle(event.target.value)} maxLength={240} placeholder="Write one clear next step" required /></label>
            <div className="quick-create-field-grid">
              <label htmlFor="quick-task-area">Life Area<select id="quick-task-area" value={quickTaskAreaId} onChange={(event) => { const areaId = event.target.value; setQuickTaskAreaId(areaId); if (quickTaskGoalId && !sidebarGoals.some((goal) => goal.id === quickTaskGoalId && goal.lifeAreaId === areaId)) setQuickTaskGoalId(''); }}><option value="">Inbox / unassigned</option>{sidebarAreas.map((area) => <option key={area.id} value={area.id}>{area.name}</option>)}</select></label>
              <label htmlFor="quick-task-goal">Goal<select id="quick-task-goal" value={quickTaskGoalId} onChange={(event) => { const goalId = event.target.value; const goal = sidebarGoals.find((item) => item.id === goalId); setQuickTaskGoalId(goalId); if (goal?.lifeAreaId) setQuickTaskAreaId(goal.lifeAreaId); }}><option value="">No goal</option>{sidebarGoals.filter((goal) => !quickTaskAreaId || goal.lifeAreaId === quickTaskAreaId).map((goal) => <option key={goal.id} value={goal.id}>{goal.name}</option>)}</select></label>
            </div>
            <div className="form-actions"><button className="button" type="button" onClick={() => setQuickTaskOpen(false)}>Cancel</button><button className="button primary" type="submit">Add task</button></div>
          </form>
        </section>
      </div>}
      {quickGoalOpen && <div className="modal-backdrop quick-create-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setQuickGoalOpen(false); }}>
        <section className="quick-create-dialog" role="dialog" aria-modal="true" aria-labelledby="quick-goal-heading">
          <div className="form-heading"><div><p className="eyebrow">New goal</p><h3 id="quick-goal-heading">What do you want to achieve?</h3></div><button className="routine-close-button" type="button" aria-label="Close goal form" onClick={() => setQuickGoalOpen(false)}>×</button></div>
          <form onSubmit={(event) => void createQuickGoal(event)}>
            <label htmlFor="quick-goal-name">Goal<input id="quick-goal-name" value={quickGoalName} onChange={(event) => setQuickGoalName(event.target.value)} maxLength={160} placeholder="Name the outcome" required /></label>
            <label htmlFor="quick-goal-area">Life Area<select id="quick-goal-area" value={quickGoalAreaId} onChange={(event) => setQuickGoalAreaId(event.target.value)} required><option value="" disabled>Choose a Life Area</option>{sidebarAreas.map((area) => <option key={area.id} value={area.id}>{area.name}</option>)}</select></label>
            {!sidebarAreas.length && <p className="quick-create-hint">Create a Life Area first, then add a goal to it.</p>}
            <div className="form-actions"><button className="button" type="button" onClick={() => setQuickGoalOpen(false)}>Cancel</button><button className="button primary" type="submit" disabled={!sidebarAreas.length}>Add goal</button></div>
          </form>
        </section>
      </div>}
      {onboardingOpen && <Onboarding localDate={localDateToday()} onComplete={completeOnboarding} onError={reportError} onNotice={reportNotice} />}
    </div>
  );
}

type FeedbackProps = { onError: (error: unknown) => void; onNotice: (message: string) => void };

function HabitsPanel({ localDate, onError, onNotice, onOpenToday, searchQuery = '', historyOpen, onHistoryOpenChange }: FeedbackProps & { localDate: string; onOpenToday: () => void; searchQuery?: string; historyOpen: boolean; onHistoryOpenChange: (open: boolean) => void }) {
  const [habits, setHabits] = useState<Awaited<ReturnType<typeof habitsRepository.list>>>([]);
  const [rules, setRules] = useState<Awaited<ReturnType<typeof scheduleRulesRepository.list>>>([]);
  const [logs, setLogs] = useState<Awaited<ReturnType<typeof habitLogsRepository.list>>>([]);
  const [name, setName] = useState('');
  const [trackingMode, setTrackingMode] = useState<'count' | 'time' | 'both'>('count');
  const [icon, setIcon] = useState<string>('spark');
  const [createHabitOpen, setCreateHabitOpen] = useState(false);
  const [timeLoggingHabitId, setTimeLoggingHabitId] = useState<string>();
  const [editingHabitId, setEditingHabitId] = useState<string>();
  const [habitNameDraft, setHabitNameDraft] = useState('');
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

  useEffect(() => {
    const openCreateHabit = () => setCreateHabitOpen(true);
    window.addEventListener('softly-forward:habits-new', openCreateHabit);
    return () => window.removeEventListener('softly-forward:habits-new', openCreateHabit);
  }, []);

  async function addHabit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      await habitsRepository.create({ name: name.trim(), kind: 'habit', trackingMode, icon });
      window.dispatchEvent(new Event(habitCollectionChangedEvent));
      setName('');
      setTrackingMode('count');
      setIcon('spark');
      setCreateHabitOpen(false);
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
      playSoundCue('habit');
      window.dispatchEvent(new Event(habitLogChangedEvent));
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
      playSoundCue('habit');
      window.dispatchEvent(new Event(habitLogChangedEvent));
      setMinutesDrafts((drafts) => ({ ...drafts, [habitId]: '' }));
      setTimeLoggingHabitId(undefined);
      await refresh();
      onNotice('Habit time saved.');
    } catch (cause) { onError(cause); }
  }

  async function deleteHabit(id: string, habitName: string) {
    if (!window.confirm(`Delete “${habitName}”? Historical logs prevent deletion.`)) return;
    try {
      await habitsRepository.delete(id);
      window.dispatchEvent(new Event(habitCollectionChangedEvent));
      await refresh();
      onNotice('Habit deleted.');
    } catch (cause) {
      onError(cause);
    }
  }

  async function renameHabit(habit: Habit) {
    const nextName = habitNameDraft.trim();
    if (!nextName) { onError(new Error('Habit name cannot be empty.')); return; }
    try {
      await habitsRepository.update(habit.id, { name: nextName });
      window.dispatchEvent(new Event(habitCollectionChangedEvent));
      setEditingHabitId(undefined);
      await refresh();
      onNotice('Habit name updated.');
    } catch (cause) { onError(cause); }
  }

  async function updateHabitIcon(habit: Habit, nextIcon: string) {
    try {
      await habitsRepository.update(habit.id, { icon: nextIcon });
      window.dispatchEvent(new Event(habitCollectionChangedEvent));
      await refresh();
      onNotice(`${habit.name} icon updated.`);
    } catch (cause) { onError(cause); }
  }

  const scheduledHabitIds = new Set(rules.flatMap((rule) => rule.habitId ? [rule.habitId] : []));
  const trackedHabits = habits.filter((habit) => habit.kind !== 'routine' && !scheduledHabitIds.has(habit.id) && (!searchQuery.trim() || habit.name.toLocaleLowerCase().includes(searchQuery.trim().toLocaleLowerCase()))).sort((left, right) => left.name.localeCompare(right.name));
  const habitLogsByDate = useMemo(() => new Map(logs.map((log) => [`${log.habitId}\u0000${log.localDate}`, log])), [logs]);
  const dateLogs = new Map(trackedHabits.flatMap((habit) => {
    const log = habitLogsByDate.get(`${habit.id}\u0000${localDate}`);
    return log ? [[habit.id, log] as const] : [];
  }));
  const trackerDates = Array.from({ length: 14 }, (_, index) => {
    const date = new Date(selectedDate.getTime());
    date.setDate(date.getDate() - (13 - index));
    return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  });
  const completedCount = trackedHabits.filter((habit) => dateLogs.get(habit.id)?.status === 'completed').length;

  return (
    <section className="content-section" aria-labelledby="habits-heading">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Small steps count</p>
          <h2 id="habits-heading">Habits</h2>
        </div>
        <time className="date-chip" dateTime={localDate}>{dateLabel}</time>
      </div>

      <p className="section-intro habit-intro">A simple place to notice what you did. No streaks to keep up with.</p>
      {!isToday && <div className="inline-note read-only-note" role="note">Habit history for {dateLabel} is read-only. Log a count or time from today’s tracker.<button className="text-button" type="button" onClick={onOpenToday}>Go to Today →</button></div>}

      {loading ? <p className="empty-state">Loading habits…</p> : trackedHabits.length === 0 ? (
        <div className="empty-state habit-empty"><span className="empty-icon" aria-hidden="true"><AppIcon name="habit" size={22} /></span><h3>{searchQuery.trim() ? 'No matching habits' : 'Start with one small habit'}</h3><p>{searchQuery.trim() ? 'Clear your search to see all habits.' : 'Use the plus button to add one activity. You can change how it is tracked later.'}</p></div>
      ) : (
        <>
          <div className="habit-day-summary"><strong>{completedCount} of {trackedHabits.length} logged</strong><span>{isToday ? 'today' : `on ${dateLabel}`}</span></div>
          <div className="habit-focus-list" aria-label="Habits">
            {trackedHabits.map((habit) => {
              const log = dateLogs.get(habit.id);
              const mode = habit.trackingMode ?? 'both';
              const trackedValues = [
                (log?.count ?? 0) > 0 ? `${log?.count} ${log?.count === 1 ? 'time' : 'times'}` : '',
                (log?.durationMinutes ?? 0) > 0 ? `${log?.durationMinutes} min` : '',
              ].filter(Boolean).join(' · ');
              return <article className={`habit-focus-row${log?.status === 'completed' ? ' is-logged' : ''}`} key={habit.id}>
                <div className="habit-focus-main">
                  <span className="habit-tracker-icon" aria-hidden="true"><HabitIcon icon={habit.icon} size={17} /></span>
                  <div className="habit-focus-copy">
                    {editingHabitId === habit.id
                      ? <form className="inline-rename-form" onSubmit={(event) => { event.preventDefault(); void renameHabit(habit); }}><label className="sr-only" htmlFor={`rename-habit-${habit.id}`}>New name for {habit.name}</label><input id={`rename-habit-${habit.id}`} value={habitNameDraft} onChange={(event) => setHabitNameDraft(event.target.value)} maxLength={160} required autoFocus /><button className="button small primary" type="submit">Save</button><button className="button small" type="button" onClick={() => setEditingHabitId(undefined)}>Cancel</button></form>
                      : <h3>{habit.name}</h3>}
                    <p>{trackedValues || (log?.status === 'skipped' ? 'Skipped for this date' : isToday ? 'Not logged today' : 'No entry for this date')}</p>
                  </div>
                  <details className="habit-row-menu"><summary aria-label={`More for ${habit.name}`}>···</summary><div><button type="button" onClick={() => { setEditingHabitId(habit.id); setHabitNameDraft(habit.name); }}>Rename</button><HabitIconPicker value={habit.icon} onChange={(nextIcon) => void updateHabitIcon(habit, nextIcon)} label={`Change ${habit.name} icon`} /><button type="button" className="danger-text" onClick={() => void deleteHabit(habit.id, habit.name)}>Delete</button></div></details>
                </div>
                <div className="habit-focus-actions">
                  {mode !== 'time' && <button disabled={!isToday} className="habit-log-button" type="button" title={`Log one ${habit.name}`} aria-label={`Log one ${habit.name}`} onClick={() => void updateCount(habit.id)}>+1</button>}
                  {mode !== 'count' && <button disabled={!isToday} className="habit-time-toggle" type="button" aria-expanded={timeLoggingHabitId === habit.id} onClick={() => setTimeLoggingHabitId((current) => current === habit.id ? undefined : habit.id)}>Log time</button>}
                </div>
                {timeLoggingHabitId === habit.id && mode !== 'count' && <form className="habit-time-entry" onSubmit={(event) => void addHabitTime(event, habit.id)}><label htmlFor={`habit-minutes-${habit.id}`}>Minutes</label><input disabled={!isToday} id={`habit-minutes-${habit.id}`} type="number" min="1" max="1440" value={minutesDrafts[habit.id] ?? ''} onChange={(event) => setMinutesDrafts((drafts) => ({ ...drafts, [habit.id]: event.target.value }))} placeholder="10" required /><button disabled={!isToday} className="button small primary" type="submit">Save</button><button className="text-button" type="button" onClick={() => setTimeLoggingHabitId(undefined)}>Cancel</button></form>}
              </article>;
            })}
          </div>
          <details className="habit-history-disclosure" open={historyOpen} onToggle={(event) => {
            if (event.target === event.currentTarget) onHistoryOpenChange(event.currentTarget.open);
          }}>
            <summary><strong>Recent activity</strong><span>Last 14 days</span></summary>
            <div className="habit-history-content">
              <div className="habit-tracker-wrap">
                <div className="habit-tracker-summary"><span>Last 14 days</span><span>{trackedHabits.length} habits</span><span>{dateLabel}</span></div>
                <div className="habit-tracker-scroll" role="region" aria-label={`Habit history for the 14 days around ${dateLabel}`} tabIndex={0}>
                  <div className="habit-tracker-grid">
                    <div className="habit-tracker-row habit-tracker-header"><div className="habit-tracker-name">Habit</div>{trackerDates.map((date) => <div className={`habit-tracker-date${date === localDateToday() ? ' today' : ''}`} key={date} title={date}>{new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(new Date(`${date}T12:00:00`))}<strong>{Number(date.slice(-2))}</strong></div>)}<div className="habit-tracker-actions-head">{isToday ? 'Today' : 'Selected day'}</div></div>
                    {trackedHabits.map((habit) => {
                      const log = dateLogs.get(habit.id);
                      return <div className="habit-tracker-row" key={habit.id}>
                        <div className="habit-tracker-name"><span className="habit-tracker-icon" title={habitIconLabel(habit.icon)}><HabitIcon icon={habit.icon} size={17} /></span><strong>{habit.name}</strong></div>
                        {trackerDates.map((date) => {
                          const dayLog = habitLogsByDate.get(`${habit.id}\u0000${date}`);
                          const logged = Boolean(dayLog && ((dayLog.count ?? 0) > 0 || (dayLog.durationMinutes ?? 0) > 0 || dayLog.status === 'completed'));
                          const title = dayLog?.status === 'skipped' ? 'Skipped' : logged ? `${dayLog?.count ?? 0} count · ${dayLog?.durationMinutes ?? 0} minutes` : 'No log';
                          return <span key={date} title={`${habit.name} · ${date} · ${title}`} aria-label={`${habit.name} · ${date} · ${title}`} className={`habit-tracker-cell${logged ? ' logged' : ''}${dayLog?.status === 'skipped' ? ' skipped' : ''}${date === localDateToday() ? ' today' : ''}`} />;
                        })}
                        <div className="habit-tracker-actions"><span className="habit-today-total">{log?.count ?? 0}× · {log?.durationMinutes ?? 0}m</span></div>
                      </div>;
                    })}
                  </div>
                </div>
                <p className="habit-tracker-legend"><span><i className="logged" /> Activity logged</span><span><i /> No entry</span><span>History stays here without streak pressure.</span></p>
              </div>
            </div>
          </details>
        </>
      )}

      {createHabitOpen && <div className="modal-backdrop quick-create-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setCreateHabitOpen(false); }}>
        <section className="quick-create-dialog habit-create-dialog" role="dialog" aria-modal="true" aria-labelledby="new-habit-heading">
          <div className="form-heading"><div><p className="eyebrow">One small step</p><h3 id="new-habit-heading">Add a habit</h3></div><button className="routine-close-button" type="button" aria-label="Close habit form" onClick={() => setCreateHabitOpen(false)}>×</button></div>
          <form onSubmit={(event) => void addHabit(event)}>
            <label htmlFor="new-habit">Name<input id="new-habit" autoFocus value={name} onChange={(event) => setName(event.target.value)} maxLength={160} placeholder="For example, take a short walk" required /></label>
            <div className="habit-create-options"><div className="habit-icon-field"><span>Icon</span><HabitIconPicker value={icon} onChange={setIcon} label="Choose a habit icon" /></div><label htmlFor="habit-tracking-mode">Track by<select id="habit-tracking-mode" value={trackingMode} onChange={(event) => setTrackingMode(event.target.value as 'count' | 'time' | 'both')}><option value="both">Count and time</option><option value="count">Count</option><option value="time">Time</option></select></label></div>
            <p className="form-help">You can keep this simple and change it later.</p>
            <div className="form-actions"><button className="button" type="button" onClick={() => setCreateHabitOpen(false)}>Cancel</button><button className="button primary" type="submit">Add habit</button></div>
          </form>
        </section>
      </div>}
    </section>
  );
}

type TaskDraft = {
  repeat: 'none' | 'once' | 'daily' | 'weekdays' | 'weekend' | 'custom' | 'interval' | 'monthly';
  date: string;
  startDate: string;
  endDate: string;
  time: string;
  duration: string;
  weekdays: number[];
  interval: string;
  intervalUnit: 'days' | 'weeks';
  monthlyDays: string;
};
const shortWeekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function createTaskDraft(): TaskDraft {
  const today = localDateToday();
  return { repeat: 'none', date: today, startDate: today, endDate: '', time: '', duration: '', weekdays: [], interval: '2', intervalUnit: 'days', monthlyDays: String(Number(today.slice(-2))) };
}

function taskScheduleFromDraft(draft: TaskDraft): TaskSchedule | undefined {
  if (draft.repeat === 'none') return undefined;
  if (draft.repeat === 'once') {
    if (!draft.date) throw new Error('Choose a date for this task.');
    return { kind: 'once', date: draft.date };
  }
  if (draft.repeat === 'interval') {
    const every = Number(draft.interval);
    if (!Number.isInteger(every) || every < 1 || every > 366 || !draft.startDate) throw new Error('Set an interval from 1 to 366 and choose a start date.');
    if (draft.intervalUnit === 'weeks' && !draft.weekdays.length) throw new Error('Choose at least one weekday for this weekly interval.');
    return { kind: 'interval', every, unit: draft.intervalUnit, startDate: draft.startDate, ...(draft.endDate ? { endDate: draft.endDate } : {}), ...(draft.intervalUnit === 'weeks' ? { weekdays: draft.weekdays } : {}) };
  }
  if (draft.repeat === 'monthly') {
    const days = draft.monthlyDays.split(',').map((value) => Number(value.trim()));
    if (!days.length || days.some((day) => !Number.isInteger(day) || day < 1 || day > 31) || new Set(days).size !== days.length) throw new Error('Enter different calendar dates from 1 to 31.');
    return { kind: 'monthly', days: days.sort((left, right) => left - right), ...(draft.startDate ? { startDate: draft.startDate } : {}), ...(draft.endDate ? { endDate: draft.endDate } : {}) };
  }
  const weekdays = draft.repeat === 'daily' ? [0, 1, 2, 3, 4, 5, 6]
    : draft.repeat === 'weekdays' ? [1, 2, 3, 4, 5]
      : draft.repeat === 'weekend' ? [0, 6] : draft.weekdays;
  if (!weekdays.length) throw new Error('Choose at least one weekday for this recurring task.');
  return { kind: 'weekdays', weekdays, ...(draft.startDate ? { startDate: draft.startDate } : {}), ...(draft.endDate ? { endDate: draft.endDate } : {}) };
}

function taskDraftFrom(task: Task): TaskDraft {
  const draft = createTaskDraft();
  draft.time = task.timeOfDay ?? '';
  draft.duration = task.durationMinutes ? String(task.durationMinutes) : '';
  if (!task.schedule) return draft;
  if (task.schedule.kind === 'once') return { ...draft, repeat: 'once', date: task.schedule.date };
  if (task.schedule.kind === 'interval') return { ...draft, repeat: 'interval', interval: String(task.schedule.every), intervalUnit: task.schedule.unit, startDate: task.schedule.startDate, endDate: task.schedule.endDate ?? '', weekdays: task.schedule.weekdays ?? [] };
  if (task.schedule.kind === 'monthly') return { ...draft, repeat: 'monthly', startDate: task.schedule.startDate ?? '', endDate: task.schedule.endDate ?? '', monthlyDays: task.schedule.days.join(', ') };
  return { ...draft, repeat: 'custom', weekdays: task.schedule.weekdays, startDate: task.schedule.startDate ?? '', endDate: task.schedule.endDate ?? '' };
}

function taskScheduleSummary(task: Task): string {
  const schedule = task.schedule;
  if (!schedule) return 'Backlog · no date';
  if (schedule.kind === 'once') return `Due ${schedule.date}${task.timeOfDay ? ` at ${task.timeOfDay}` : ''}`;
  if (schedule.kind === 'interval') return `Every ${schedule.every} ${schedule.unit}${schedule.unit === 'weeks' ? ` · ${(schedule.weekdays ?? []).map((day) => shortWeekdays[day]).join(', ')}` : ''} from ${schedule.startDate}${schedule.endDate ? ` to ${schedule.endDate}` : ''}${task.timeOfDay ? ` · ${task.timeOfDay}` : ''}`;
  if (schedule.kind === 'monthly') return `Monthly on ${schedule.days.join(', ')}${schedule.startDate ? ` from ${schedule.startDate}` : ''}${schedule.endDate ? ` to ${schedule.endDate}` : ''}${task.timeOfDay ? ` · ${task.timeOfDay}` : ''}`;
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
      <option value="none">No schedule</option><option value="once">Specific date</option><option value="daily">Every day</option><option value="weekdays">Weekdays</option><option value="weekend">Weekend</option><option value="custom">Choose days</option><option value="interval">Every N days or weeks</option><option value="monthly">Monthly dates</option>
    </select>
    {draft.repeat === 'once' && <label className="sr-only" htmlFor={`task-date-${projectId}`}>Task date</label>}
    {draft.repeat === 'once' && <input id={`task-date-${projectId}`} type="date" value={draft.date} onChange={(event) => onChange({ date: event.target.value })} required />}
    {draft.repeat === 'custom' && <div className="weekday-options task-weekday-options">{shortWeekdays.map((day, index) => <label key={day}><input type="checkbox" checked={draft.weekdays.includes(index)} onChange={() => toggleWeekday(index)} />{day}</label>)}</div>}
    {draft.repeat === 'interval' && <><label className="sr-only" htmlFor={`task-interval-${projectId}`}>Repeat interval</label><input id={`task-interval-${projectId}`} type="number" min="1" max="366" value={draft.interval} onChange={(event) => onChange({ interval: event.target.value })} /><select aria-label="Repeat unit" value={draft.intervalUnit} onChange={(event) => onChange({ intervalUnit: event.target.value as TaskDraft['intervalUnit'] })}><option value="days">days</option><option value="weeks">weeks</option></select></>}
    {draft.repeat === 'monthly' && <><label className="sr-only" htmlFor={`task-monthly-days-${projectId}`}>Monthly calendar dates</label><input id={`task-monthly-days-${projectId}`} value={draft.monthlyDays} onChange={(event) => onChange({ monthlyDays: event.target.value })} placeholder="1, 15, 28" /></>}
    {draft.repeat !== 'none' && draft.repeat !== 'once' && <><label className="sr-only" htmlFor={`task-start-${projectId}`}>Recurrence starts on</label><input id={`task-start-${projectId}`} type="date" value={draft.startDate} onChange={(event) => onChange({ startDate: event.target.value })} /><label className="sr-only" htmlFor={`task-end-${projectId}`}>Recurrence ends on</label><input id={`task-end-${projectId}`} type="date" value={draft.endDate} onChange={(event) => onChange({ endDate: event.target.value })} />{draft.repeat === 'interval' && draft.intervalUnit === 'weeks' && <div className="weekday-options task-weekday-options">{shortWeekdays.map((day, index) => <label key={day}><input type="checkbox" checked={draft.weekdays.includes(index)} onChange={() => toggleWeekday(index)} />{day}</label>)}</div>}</>}
    {draft.repeat !== 'none' && <><TimeSelect label="Reminder time" value={draft.time} onChange={(time) => onChange({ time })} /><label className="sr-only" htmlFor={`task-duration-${projectId}`}>Planned duration</label><input id={`task-duration-${projectId}`} type="number" min="1" max="1440" value={draft.duration} onChange={(event) => onChange({ duration: event.target.value })} placeholder="min" /></>}
    </div>
  </details>;
}

function ProjectsPanel({ onError, onNotice, activeTimer, onStartTimer, onStopTimer, searchQuery = '', inboxOnly = false }: FeedbackProps & {
  activeTimer?: ActiveTimer;
  onStartTimer: (task: Task) => Promise<void>;
  onStopTimer: () => Promise<void>;
  searchQuery?: string;
  inboxOnly?: boolean;
}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [areas, setAreas] = useState<Awaited<ReturnType<typeof lifeAreasRepository.list>>>([]);
  const [entries, setEntries] = useState<Awaited<ReturnType<typeof timeEntriesRepository.list>>>([]);
  const [projectName, setProjectName] = useState('');
  const [expandedProjectIds, setExpandedProjectIds] = useState<Set<string>>(() => new Set());
  const [projectGoal, setProjectGoal] = useState('');
  const [projectAreaId, setProjectAreaId] = useState('');
  const [projectTargetDate, setProjectTargetDate] = useState('');
  const [editingProjectId, setEditingProjectId] = useState<string>();
  const [projectNameDraft, setProjectNameDraft] = useState('');
  const [editingTaskId, setEditingTaskId] = useState<string>();
  const [taskNameDraft, setTaskNameDraft] = useState('');
  const [taskTitles, setTaskTitles] = useState<Record<string, string>>({});
  const [taskDrafts, setTaskDrafts] = useState<Record<string, TaskDraft>>({});
  const [taskEstimates, setTaskEstimates] = useState<Record<string, string>>({});
  const [taskDescriptions, setTaskDescriptions] = useState<Record<string, string>>({});
  const [searchFilter, setSearchFilter] = useState(searchQuery);
  const [taskFilter, setTaskFilter] = useState('all');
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
    const handleProjectDataChanged = () => { void refresh().catch(onError); };
    void refresh().catch((cause: unknown) => { setLoading(false); onError(cause); });
    window.addEventListener('softly-forward:project-data-changed', handleProjectDataChanged);
    return () => window.removeEventListener('softly-forward:project-data-changed', handleProjectDataChanged);
  }, []);

  useEffect(() => { setSearchFilter(searchQuery); }, [searchQuery]);

  async function addProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const project = await projectsRepository.create({ name: projectName.trim(), status: 'active', ...(projectGoal.trim() ? { goal: projectGoal.trim() } : {}), ...(projectTargetDate ? { goalTargetDate: projectTargetDate } : {}), ...(projectAreaId ? { lifeAreaId: projectAreaId } : {}) });
      setExpandedProjectIds((current) => new Set(current).add(project.id));
      setProjectName('');
      setProjectGoal('');
      setProjectTargetDate('');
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
    const duration = draft.duration ? Number(draft.duration) : undefined;
    if (duration !== undefined && (!Number.isInteger(duration) || duration < 1 || duration > 1440)) { onError(new Error('Planned duration must be between 1 and 1,440 minutes.')); return; }
    const estimate = taskEstimates[projectId] ? Number(taskEstimates[projectId]) : undefined;
    if (estimate !== undefined && (!Number.isInteger(estimate) || estimate < 1 || estimate > 10080)) { onError(new Error('Estimate must be between 1 and 10,080 minutes.')); return; }
    try {
      const schedule = taskScheduleFromDraft(draft);
      await tasksRepository.create({ projectId, title, status: 'todo', ...(taskDescriptions[projectId]?.trim() ? { description: taskDescriptions[projectId].trim() } : {}), ...(estimate ? { estimateMinutes: estimate } : {}), ...(schedule ? { schedule } : {}), ...(draft.time ? { timeOfDay: draft.time, reminderEnabled: true } : {}), ...(duration ? { durationMinutes: duration } : {}) });
      refreshAppReminders();
      setTaskTitles((current) => ({ ...current, [projectId]: '' }));
      setTaskDrafts((current) => ({ ...current, [projectId]: createTaskDraft() }));
      setTaskEstimates((current) => ({ ...current, [projectId]: '' }));
      setTaskDescriptions((current) => ({ ...current, [projectId]: '' }));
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

  async function renameProject(project: Project) {
    const nextName = projectNameDraft.trim();
    if (!nextName) { onError(new Error('Project name cannot be empty.')); return; }
    try {
      await projectsRepository.update(project.id, { name: nextName });
      setEditingProjectId(undefined);
      await refresh();
      onNotice('Project name updated.');
    } catch (cause) { onError(cause); }
  }

  async function renameTask(task: Task) {
    const nextName = taskNameDraft.trim();
    if (!nextName) { onError(new Error('Task name cannot be empty.')); return; }
    try {
      await tasksRepository.update(task.id, { title: nextName });
      setEditingTaskId(undefined);
      await refresh();
      onNotice('Task name updated.');
    } catch (cause) { onError(cause); }
  }

  async function updateTaskStatus(task: Task, status: Task['status']) {
    try {
      await tasksRepository.update(task.id, { status });
      if (status === 'done' && task.status !== 'done') playSoundCue('task');
      refreshAppReminders();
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
    if (!window.confirm(`Move “${task.title}” to Trash? You can restore it later.`)) return;
    try {
      await tasksRepository.delete(task.id);
      refreshAppReminders();
      await refresh();
      onNotice('Task moved to Trash. Its time entries and history are still saved.');
    } catch (cause) {
      onError(cause);
    }
  }

  async function archiveTask(task: Task) {
    try {
      await tasksRepository.archive(task.id);
      refreshAppReminders();
      await refresh();
      onNotice('Task archived. You can restore it below.');
    } catch (cause) { onError(cause); }
  }

  async function restoreTask(task: Task) {
    try {
      await tasksRepository.restore(task.id);
      await refresh();
      onNotice('Task restored.');
    } catch (cause) { onError(cause); }
  }

  const normalizedSearch = searchFilter.trim().toLocaleLowerCase();
  const visibleTasks = tasks.filter((task) => !task.archivedAt && !task.deletedAt);
  const inboxTasks = visibleTasks.filter((task) => !task.projectId && !task.lifeAreaId);
  const projectMatchesFilter = (project: Project) => taskFilter === 'all'
    || (taskFilter.startsWith('area:') && project.lifeAreaId === taskFilter.slice(5));
  const projectMatchesSearch = (project: Project) => !normalizedSearch
    || [project.name, project.goal, project.description, areas.find((area) => area.id === project.lifeAreaId)?.name].some((value) => value?.toLocaleLowerCase().includes(normalizedSearch));
  const taskMatchesSearch = (task: Task) => !normalizedSearch || [task.title, task.description, projects.find((project) => project.id === task.projectId)?.name, areas.find((area) => area.id === projects.find((project) => project.id === task.projectId)?.lifeAreaId)?.name].some((value) => value?.toLocaleLowerCase().includes(normalizedSearch));

  if (inboxOnly) {
    const matchingInboxTasks = inboxTasks.filter(taskMatchesSearch);
    return <section className="content-section inbox-page" aria-labelledby="inbox-heading">
      <div className="section-heading"><div><p className="eyebrow">Capture first, sort later</p><h2 id="inbox-heading">Inbox</h2></div><span className="date-chip">{inboxTasks.length} waiting</span></div>
      <p className="section-intro">Use + to capture an idea here. Decide where it belongs when you have the headspace.</p>
      {loading ? <p className="empty-state">Loading your Inbox…</p> : matchingInboxTasks.length === 0
        ? <div className="inbox-empty-state"><span aria-hidden="true">✓</span><h3>{normalizedSearch ? 'No matches' : 'Nothing waiting here'}</h3><p>{normalizedSearch ? 'Try another search.' : 'Your ideas are captured. You can leave them here until you are ready to sort them.'}</p></div>
        : <div className="inbox-page-list">{matchingInboxTasks.map((task) => <article className="inbox-page-row" key={task.id}><div className="inbox-page-task"><span className={`task-marker ${task.status}`} aria-hidden="true" /><div><strong>{task.title}</strong><span>{task.status === 'in_progress' ? 'In progress' : 'Unsorted'}{task.schedule?.kind === 'once' ? ` · ${task.schedule.date}` : ''}</span></div></div><div className="inbox-page-actions"><TaskDetailsEditor task={task} projects={projects} onError={onError} onNotice={onNotice} onSaved={refresh} /><details className="advanced-details task-more-actions"><summary aria-label={`More actions for ${task.title}`}><AppIcon name="more" size={16} /></summary><div><button className="text-button" type="button" onClick={() => void archiveTask(task)}>Archive</button><button className="text-button danger-text" type="button" onClick={() => void deleteTask(task)}>Move to Trash</button></div></details></div></article>)}</div>}
    </section>;
  }

  return (
    <section className="content-section" aria-labelledby="projects-heading">
      <div className="section-heading">
        <div><p className="eyebrow">Work with an end</p><h2 id="projects-heading">Tasks</h2></div>
        <span className="date-chip">Concrete work, at your pace</span>
      </div>
      <p className="section-intro">Tasks are concrete work with an outcome. Their project connects them to a Life Area; routines stay separate.</p>
      <div className="task-work-tools">
        <label className="sr-only" htmlFor="task-search">Search tasks, projects, areas, or notes</label><input id="task-search" type="search" value={searchFilter} onChange={(event) => setSearchFilter(event.target.value)} placeholder="Search tasks, projects, areas, notes…" />
        <label className="sr-only" htmlFor="task-area-filter">Filter tasks by Life Area</label><select id="task-area-filter" value={taskFilter} onChange={(event) => setTaskFilter(event.target.value)}><option value="all">All work</option>{areas.map((area) => <option value={`area:${area.id}`} key={area.id}>{area.name}</option>)}</select>
      </div>
      <form className="create-row project-create-row" onSubmit={addProject}>
        <label className="sr-only" htmlFor="new-project">New project</label>
        <input id="new-project" value={projectName} onChange={(event) => setProjectName(event.target.value)} maxLength={160} placeholder="Name a project…" required />
        <details className="advanced-details project-create-details">
          <summary>Goal, target date, and Life Area <span>optional</span></summary>
          <label className="sr-only" htmlFor="new-project-goal">Project goal</label><input id="new-project-goal" value={projectGoal} onChange={(event) => setProjectGoal(event.target.value)} maxLength={1000} placeholder="Main goal…" />
          <label className="sr-only" htmlFor="new-project-target-date">Goal target date</label><input id="new-project-target-date" type="date" value={projectTargetDate} onChange={(event) => setProjectTargetDate(event.target.value)} />
          <label className="sr-only" htmlFor="new-project-area">Life Area</label><select id="new-project-area" value={projectAreaId} onChange={(event) => setProjectAreaId(event.target.value)}><option value="">Unassigned area</option>{areas.map((area) => <option value={area.id} key={area.id}>{area.name}</option>)}</select>
        </details>
        <button className="button primary" type="submit">Add project</button>
      </form>

      {loading ? <p className="empty-state">Loading projects…</p> : projects.filter(projectMatchesFilter).length === 0 ? (
        <div className="empty-state"><span className="empty-icon" aria-hidden="true">◇</span><h3>Nothing on the board yet</h3><p>Create a project to give your next task a home.</p></div>
      ) : (
        <div className="project-list">
          {[...projects].filter(projectMatchesFilter).sort((left, right) => left.name.localeCompare(right.name)).map((project) => {
            const projectTasks = visibleTasks.filter((task) => task.projectId === project.id && taskMatchesSearch(task)).sort((left, right) => left.title.localeCompare(right.title));
            const projectAllTasks = tasks.filter((task) => task.projectId === project.id && !task.deletedAt && !task.archivedAt);
            const completedTasks = projectAllTasks.filter((task) => task.status === 'done').length;
            if (normalizedSearch && !projectMatchesSearch(project) && projectTasks.length === 0) return null;
            return (
              <article className="project-card" key={project.id}>
                <header className="project-header">
                  <div className="project-overview"><p className="eyebrow">{areas.find((area) => area.id === project.lifeAreaId)?.name ?? 'Unassigned area'}</p>{editingProjectId === project.id
                    ? <form className="inline-rename-form" onSubmit={(event) => { event.preventDefault(); void renameProject(project); }}><label className="sr-only" htmlFor={`rename-project-${project.id}`}>New name for {project.name}</label><input id={`rename-project-${project.id}`} value={projectNameDraft} onChange={(event) => setProjectNameDraft(event.target.value)} maxLength={160} required autoFocus /><button className="button small primary" type="submit">Save</button><button className="button small" type="button" onClick={() => setEditingProjectId(undefined)}>Cancel</button></form>
                    : <h3>{project.name}</h3>}
                    <div className="project-progress-line"><span>{completedTasks}/{projectAllTasks.length} complete</span><progress className="project-progress" max={Math.max(1, projectAllTasks.length)} value={completedTasks} aria-label={`${completedTasks} of ${projectAllTasks.length} tasks complete`} /></div>
                    <details className="advanced-details project-details"><summary>Project details</summary><div className="project-detail-body">{project.goal && <p className="muted">Goal: {project.goal}{project.goalTargetDate ? ` · target ${project.goalTargetDate}` : ''}</p>}<ProjectNotesEditor project={project} areas={areas} onSaved={refresh} onError={onError} onNotice={onNotice} /></div></details>
                  </div>
                  <details className="advanced-details project-actions"><summary aria-label={`Project options for ${project.name}`}><span aria-hidden="true">⋯</span></summary><div className="project-actions-menu">
                    {editingProjectId !== project.id && <button className="text-button" type="button" onClick={() => { setEditingProjectId(project.id); setProjectNameDraft(project.name); }}>Rename project</button>}
                    <label htmlFor={`project-status-${project.id}`}>Status<select id={`project-status-${project.id}`} value={project.status} onChange={(event) => void updateProjectStatus(project, event.target.value as Project['status'])}><option value="active">Active</option><option value="completed">Completed</option><option value="archived">Archived</option></select></label>
                    <button className="text-button danger-text" type="button" onClick={() => void deleteProject(project)}>Delete project</button>
                  </div></details>
                </header>
                <details className="project-work-details" open={Boolean(normalizedSearch) || expandedProjectIds.has(project.id)} onToggle={(event) => {
                  if (normalizedSearch) return;
                  const opened = event.currentTarget.open;
                  setExpandedProjectIds((current) => {
                    if (current.has(project.id) === opened) return current;
                    const next = new Set(current);
                    if (opened) next.add(project.id);
                    else next.delete(project.id);
                    return next;
                  });
                }}>
                  <summary><strong>Project work</strong><span>{projectTasks.length} tasks</span><span className="project-work-chevron" aria-hidden="true">⌄</span></summary>
                <div className="task-list">
                  {projectTasks.map((task) => {
                    const totalMinutes = entries.filter((entry) => entry.taskId === task.id).reduce((total, entry) => total + entry.durationMinutes, 0);
                    const doneSubtasks = task.subtasks?.filter((item) => item.completed).length ?? 0;
                    return (
                      <div className="task-row-group" key={task.id}><div className="task-row">
                        <div className="task-title"><span className={`task-marker ${task.status}`} aria-hidden="true" /><div>{editingTaskId === task.id
                          ? <form className="inline-rename-form task-rename-form" onSubmit={(event) => { event.preventDefault(); void renameTask(task); }}><label className="sr-only" htmlFor={`rename-task-${task.id}`}>New name for {task.title}</label><input id={`rename-task-${task.id}`} value={taskNameDraft} onChange={(event) => setTaskNameDraft(event.target.value)} maxLength={240} required autoFocus /><button className="button small primary" type="submit">Save</button><button className="button small" type="button" onClick={() => setEditingTaskId(undefined)}>Cancel</button></form>
                          : <div className="task-name-row"><h4>{task.title}</h4><button className="text-button" type="button" onClick={() => { setEditingTaskId(task.id); setTaskNameDraft(task.title); }}>Rename</button></div>}<p className="muted">{taskScheduleSummary(task)}{task.estimateMinutes ? ` · ${formatDuration(Math.max(0, task.estimateMinutes - totalMinutes))} estimated left` : ''}{totalMinutes ? ` · ${formatDuration(totalMinutes)} tracked` : ' · No time tracked yet'}{task.subtasks?.length ? ` · ${doneSubtasks}/${task.subtasks.length} checklist` : ''}</p></div></div>
                        <div className="task-controls">
                          <label className="sr-only" htmlFor={`task-status-${task.id}`}>Status for {task.title}</label>
                          <select id={`task-status-${task.id}`} value={task.status} onChange={(event) => void updateTaskStatus(task, event.target.value as Task['status'])}>
                            <option value="todo">To do</option><option value="in_progress">In progress</option><option value="done">Done</option><option value="cancelled">Cancelled</option>
                          </select>
                          {activeTimer?.taskId === task.id
                            ? <button className="button small timer-stop-button" type="button" onClick={() => void onStopTimer()}>Stop · <LiveTimer startedAt={activeTimer.startedAt} /></button>
                            : <button className="button small" type="button" disabled={Boolean(activeTimer)} title={activeTimer ? 'Stop the running timer first' : undefined} onClick={() => void onStartTimer(task)}>Start timer</button>}
                          <details className="advanced-details time-entry-details"><summary>Add past time</summary><form className="time-form" onSubmit={(event) => void addTime(event, task.id)}>
                            <label className="sr-only" htmlFor={`minutes-${task.id}`}>Minutes spent on {task.title}</label>
                            <input id={`minutes-${task.id}`} inputMode="numeric" type="number" min="1" max="1440" step="1" required placeholder="min" value={minutesDrafts[task.id] ?? ''} onChange={(event) => setMinutesDrafts((current) => ({ ...current, [task.id]: event.target.value }))} />
                            <label className="sr-only" htmlFor={`note-${task.id}`}>Time entry note for {task.title}</label>
                            <input id={`note-${task.id}`} className="time-note" maxLength={2000} placeholder="Note (optional)" value={notesDrafts[task.id] ?? ''} onChange={(event) => setNotesDrafts((current) => ({ ...current, [task.id]: event.target.value }))} />
                            <button className="button small" type="submit">Save</button>
                          </form></details>
                          <details className="advanced-details task-more-actions"><summary aria-label={`More actions for ${task.title}`}><AppIcon name="more" size={16} /></summary><div><button className="text-button" type="button" onClick={() => void archiveTask(task)}>Archive</button><button className="text-button danger-text" type="button" onClick={() => void deleteTask(task)}>Move to Trash</button></div></details>
                        </div>
                      </div><TaskDetailsEditor task={task} projects={projects} onError={onError} onNotice={onNotice} onSaved={refresh} /></div>
                    );
                  })}
                </div>
                <form className="add-task-row" onSubmit={(event) => void addTask(event, project.id)}>
                  <label className="sr-only" htmlFor={`new-task-${project.id}`}>New task for {project.name}</label>
                  <input id={`new-task-${project.id}`} value={taskTitles[project.id] ?? ''} onChange={(event) => setTaskTitles((current) => ({ ...current, [project.id]: event.target.value }))} maxLength={240} placeholder="Add a concrete task…" required />
                  <TaskScheduleFields projectId={project.id} draft={taskDrafts[project.id] ?? createTaskDraft()} onChange={(changes) => updateTaskDraft(project.id, changes)} />
                  <details className="advanced-details task-create-details"><summary>Estimate and notes <span>optional</span></summary>
                    <label>Effort estimate (minutes)<input type="number" min="1" max="10080" value={taskEstimates[project.id] ?? ''} onChange={(event) => setTaskEstimates((current) => ({ ...current, [project.id]: event.target.value }))} placeholder="e.g. 90" /></label>
                    <TaskNotesEditor editorId={`new-task-notes-${project.id}`} value={taskDescriptions[project.id] ?? ''} onChange={(value) => setTaskDescriptions((current) => ({ ...current, [project.id]: value }))} />
                  </details>
                  <button className="button small" type="submit">Add task</button>
                </form>
                </details>
              </article>
            );
          })}
        </div>
      )}
      <details className="advanced-details task-recovery-section"><summary>Archived and deleted tasks <span>{tasks.filter((task) => task.archivedAt || task.deletedAt).length}</span></summary>
        {tasks.filter((task) => (task.archivedAt || task.deletedAt) && taskMatchesSearch(task)).map((task) => <div className="inbox-task-row" key={task.id}><div><strong>{task.title}</strong><p className="muted">{task.deletedAt ? 'In Trash' : 'Archived'} · {taskScheduleSummary(task)}</p></div><button className="button small" type="button" onClick={() => void restoreTask(task)}>Restore</button></div>)}
      </details>
    </section>
  );
}

function AllTasksPanel({ onError, onNotice, activeTimer, onStartTimer, onStopTimer, onFocusTask, searchQuery = '', showClosed, onShowClosedChange }: FeedbackProps & {
  activeTimer?: ActiveTimer;
  onStartTimer: (task: Task) => Promise<void>;
  onStopTimer: () => Promise<void>;
  onFocusTask: (task: Task) => void;
  searchQuery?: string;
  showClosed: boolean;
  onShowClosedChange: (open: boolean) => void;
}) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [areas, setAreas] = useState<Awaited<ReturnType<typeof lifeAreasRepository.list>>>([]);
  const [loading, setLoading] = useState(true);
  const [searchFilter, setSearchFilter] = useState(searchQuery);
  const [editingTaskId, setEditingTaskId] = useState('');
  const [taskTitleDraft, setTaskTitleDraft] = useState('');
  const [contextMenu, setContextMenu] = useState<{ task: Task; x: number; y: number }>();
  const contextMenuRef = useRef<HTMLDivElement>(null);

  async function refresh() {
    const [nextTasks, nextProjects, nextAreas] = await Promise.all([
      tasksRepository.list(), projectsRepository.list(), lifeAreasRepository.list(),
    ]);
    setTasks(nextTasks);
    setProjects(nextProjects);
    setAreas(nextAreas);
    setLoading(false);
  }

  useEffect(() => {
    const handleChanged = () => { void refresh().catch(onError); };
    void refresh().catch((cause: unknown) => { setLoading(false); onError(cause); });
    window.addEventListener('softly-forward:project-data-changed', handleChanged);
    window.addEventListener('softly-forward:inbox-changed', handleChanged);
    window.addEventListener('softly-forward:life-areas-changed', handleChanged);
    return () => {
      window.removeEventListener('softly-forward:project-data-changed', handleChanged);
      window.removeEventListener('softly-forward:inbox-changed', handleChanged);
      window.removeEventListener('softly-forward:life-areas-changed', handleChanged);
    };
  }, []);

  useEffect(() => { setSearchFilter(searchQuery); }, [searchQuery]);

  useEffect(() => {
    if (!contextMenu) return;
    const closeOutside = (event: PointerEvent) => {
      if (!contextMenuRef.current?.contains(event.target as Node)) setContextMenu(undefined);
    };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setContextMenu(undefined); };
    document.addEventListener('pointerdown', closeOutside);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [contextMenu]);

  function announceTaskChange() {
    window.dispatchEvent(new Event('softly-forward:project-data-changed'));
    window.dispatchEvent(new Event('softly-forward:inbox-changed'));
  }

  async function updateStatus(task: Task, status: Task['status']) {
    try {
      await tasksRepository.update(task.id, { status });
      await refresh();
      announceTaskChange();
      if (status === 'done' && task.status !== 'done') playSoundCue('task');
      onNotice(status === 'done' ? 'Task completed.' : 'Task reopened.');
    } catch (cause) { onError(cause); }
  }

  async function renameTask(task: Task) {
    const title = taskTitleDraft.trim();
    if (!title) { onError(new Error('Task name cannot be empty.')); return; }
    try {
      await tasksRepository.update(task.id, { title });
      setEditingTaskId('');
      await refresh();
      announceTaskChange();
      onNotice('Task name updated.');
    } catch (cause) { onError(cause); }
  }

  async function archiveTask(task: Task) {
    try {
      await tasksRepository.archive(task.id);
      await refresh();
      announceTaskChange();
      onNotice('Task archived.');
    } catch (cause) { onError(cause); }
  }

  async function restoreTask(task: Task) {
    try {
      await tasksRepository.restore(task.id);
      await refresh();
      announceTaskChange();
      onNotice('Task restored.');
    } catch (cause) { onError(cause); }
  }

  async function deleteTask(task: Task) {
    if (!window.confirm(`Move “${task.title}” to Trash? You can restore it later.`)) return;
    try {
      await tasksRepository.delete(task.id);
      await refresh();
      announceTaskChange();
      onNotice('Task moved to Trash.');
    } catch (cause) { onError(cause); }
  }

  const normalizedSearch = searchFilter.trim().toLocaleLowerCase();
  const liveTasks = tasks.filter((task) => !task.archivedAt && !task.deletedAt);
  const matchesSearch = (task: Task) => !normalizedSearch || [
    task.title,
    task.description,
    projects.find((project) => project.id === task.projectId)?.name,
    areas.find((area) => area.id === (task.lifeAreaId ?? projects.find((project) => project.id === task.projectId)?.lifeAreaId))?.name,
  ].some((value) => value?.toLocaleLowerCase().includes(normalizedSearch));
  const openTasks = liveTasks.filter((task) => task.status === 'todo' || task.status === 'in_progress').filter(matchesSearch);
  const closedTasks = liveTasks.filter((task) => task.status === 'done' || task.status === 'cancelled').filter(matchesSearch);
  const groupedOpenTasks = new Map<string, { name: string; areaId?: string; tasks: Task[] }>();
  for (const task of openTasks) {
    const project = projects.find((item) => item.id === task.projectId);
    const areaId = task.lifeAreaId ?? project?.lifeAreaId;
    const area = areas.find((item) => item.id === areaId);
    const key = areaId ?? (project ? '__unassigned-area__' : '__inbox__');
    const name = area?.name ?? (project ? 'Goals without a Life Area' : 'Inbox');
    const group = groupedOpenTasks.get(key) ?? { name, ...(areaId ? { areaId } : {}), tasks: [] };
    group.tasks.push(task);
    groupedOpenTasks.set(key, group);
  }
  const taskGroups = [...groupedOpenTasks.entries()].sort(([leftKey, left], [rightKey, right]) => {
    const order = (key: string) => key === '__inbox__' ? 0 : key === '__unassigned-area__' ? 1 : 2;
    return order(leftKey) - order(rightKey) || left.name.localeCompare(right.name);
  });
  const sortTasks = (items: Task[]) => [...items].sort((left, right) => {
    const statusOrder = (task: Task) => task.status === 'in_progress' ? 0 : 1;
    return statusOrder(left) - statusOrder(right) || left.title.localeCompare(right.title);
  });

  function renderTaskRow(task: Task, closed = false) {
    const goal = projects.find((item) => item.id === task.projectId);
    const area = areas.find((item) => item.id === (task.lifeAreaId ?? goal?.lifeAreaId));
    const date = task.schedule?.kind === 'once'
      ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(`${task.schedule.date}T12:00:00`))
      : '';
    const currentlyComplete = task.status === 'done';
    return <article className={`all-task-row${closed ? ' is-closed' : ''}`} key={task.id} onContextMenu={(event) => {
      if (closed || (event.target as HTMLElement).closest('button, input, textarea, select, summary, a')) return;
      event.preventDefault();
      setContextMenu({ task, x: Math.max(8, Math.min(event.clientX, window.innerWidth - 210)), y: Math.max(8, Math.min(event.clientY, window.innerHeight - 170)) });
    }}>
      <button className={`all-task-check${currentlyComplete ? ' is-complete' : ''}`} type="button" aria-label={closed ? `Reopen ${task.title}` : `Complete ${task.title}`} aria-pressed={currentlyComplete} onClick={() => void updateStatus(task, closed ? 'todo' : 'done')}><span aria-hidden="true">{currentlyComplete ? '✓' : ''}</span></button>
      <div className="all-task-main">
        {editingTaskId === task.id
          ? <form className="inline-rename-form all-task-rename" onSubmit={(event) => { event.preventDefault(); void renameTask(task); }}><label className="sr-only" htmlFor={`all-task-name-${task.id}`}>Task name</label><input id={`all-task-name-${task.id}`} value={taskTitleDraft} onChange={(event) => setTaskTitleDraft(event.target.value)} maxLength={240} required autoFocus /><button className="button small primary" type="submit">Save</button><button className="button small" type="button" onClick={() => setEditingTaskId('')}>Cancel</button></form>
          : <h3>{task.title}</h3>}
        <p className="all-task-meta"><span>{goal ? `Goal · ${goal.name}` : area ? 'No goal' : 'Unsorted'}</span>{task.status === 'in_progress' && <span>In progress</span>}{date && <span>Due {date}</span>}</p>
        {!closed && <TaskStepsInline task={task} onError={onError} />}
        {!closed && <TaskDetailsEditor task={task} projects={projects.filter((item) => item.status !== 'archived')} compact onSaved={async () => { await refresh(); announceTaskChange(); }} onError={onError} onNotice={onNotice} />}
      </div>
      <details className="advanced-details all-task-options"><summary aria-label={`Actions for ${task.title}`}><AppIcon name="more" size={16} /></summary><div>
        {!closed && <button type="button" onClick={() => { setEditingTaskId(task.id); setTaskTitleDraft(task.title); }}>Rename</button>}
        {!closed && <button type="button" disabled={Boolean(activeTimer && activeTimer.taskId !== task.id)} title={activeTimer && activeTimer.taskId !== task.id ? 'Stop the running timer first' : undefined} onClick={(event) => { event.currentTarget.closest('details')?.removeAttribute('open'); onFocusTask(task); }}>Focus now</button>}
        {activeTimer?.taskId === task.id
          ? <button type="button" onClick={() => void onStopTimer()}>Stop timer</button>
          : !closed && <button type="button" disabled={Boolean(activeTimer)} title={activeTimer ? 'Stop the running timer first' : undefined} onClick={() => void onStartTimer(task)}>Start timer</button>}
        {!closed && <button type="button" onClick={() => void archiveTask(task)}>Archive</button>}
        <button type="button" className="danger-text" onClick={() => void deleteTask(task)}>Move to Trash</button>
      </div></details>
    </article>;
  }

  return <section className="all-tasks-page" aria-labelledby="all-tasks-heading">
    <header className="all-tasks-heading">
      <div><p className="eyebrow">YOUR WORK</p><h2 id="all-tasks-heading">All tasks</h2><p>Keep your next steps clear. Goals live in their Life Areas.</p></div>
      <span className="all-tasks-count">{openTasks.length} open</span>
    </header>
    {loading ? <p className="all-tasks-empty">Loading tasks…</p> : taskGroups.length === 0
      ? <div className="all-tasks-empty"><span aria-hidden="true">✓</span><h3>{normalizedSearch ? 'No matching tasks' : 'No open tasks'}</h3><p>{normalizedSearch ? 'Try a different search.' : 'Use + to add a task, goal, or Life Area.'}</p></div>
      : <div className="all-tasks-list" aria-label="Open tasks">
        {taskGroups.map(([key, group]) => <section className="all-task-group" key={key} aria-labelledby={`all-task-group-${key}`}>
          <header><h3 id={`all-task-group-${key}`}>{group.name}</h3><span>{group.tasks.length}</span></header>
          <div>{sortTasks(group.tasks).map((task) => renderTaskRow(task))}</div>
        </section>)}
      </div>}
    {!loading && <details className="all-tasks-closed" open={showClosed} onToggle={(event) => onShowClosedChange(event.currentTarget.open)}>
      <summary><span className="all-task-disclosure-title">Completed and cancelled</span><span className="all-task-disclosure-trailing"><span>{closedTasks.length}</span><AppIcon name="chevron-down" size={15} /></span></summary>
      {closedTasks.length > 0 ? <div>{sortTasks(closedTasks).map((task) => renderTaskRow(task, true))}</div> : <p>No closed tasks.</p>}
    </details>}
    {!loading && tasks.some((task) => task.archivedAt || task.deletedAt) && <details className="all-tasks-recovery">
      <summary><span className="all-task-disclosure-title">Archived and deleted</span><span className="all-task-disclosure-trailing"><span>{tasks.filter((task) => task.archivedAt || task.deletedAt).length}</span><AppIcon name="chevron-down" size={15} /></span></summary>
      <div>{tasks.filter((task) => (task.archivedAt || task.deletedAt) && matchesSearch(task)).map((task) => <div className="all-task-recovery-row" key={task.id}><div><strong>{task.title}</strong><span>{task.deletedAt ? 'In Trash' : 'Archived'}</span></div><button className="text-button" type="button" onClick={() => void restoreTask(task)}>Restore</button></div>)}</div>
    </details>}
    {contextMenu && <div ref={contextMenuRef} className="plan-task-context-menu" role="menu" aria-label={`Actions for ${contextMenu.task.title}`} style={{ left: contextMenu.x, top: contextMenu.y }}>
      <strong>{contextMenu.task.title}</strong>
      <button type="button" role="menuitem" disabled={Boolean(activeTimer && activeTimer.taskId !== contextMenu.task.id)} onClick={() => { onFocusTask(contextMenu.task); setContextMenu(undefined); }}>Focus now</button>
      {activeTimer?.taskId === contextMenu.task.id
        ? <button type="button" role="menuitem" onClick={() => { void onStopTimer(); setContextMenu(undefined); }}>Stop timer</button>
        : <button type="button" role="menuitem" disabled={Boolean(activeTimer)} onClick={() => { void onStartTimer(contextMenu.task); setContextMenu(undefined); }}>Start timer</button>}
    </div>}
  </section>;
}

function AreaWorkspacePanel({ areaId, selectedGoalId, activeTimer, onStartTimer, onStopTimer, onError, onNotice }: FeedbackProps & {
  areaId: string;
  selectedGoalId: string;
  activeTimer?: ActiveTimer;
  onStartTimer: (task: Task) => Promise<void>;
  onStopTimer: () => Promise<void>;
}) {
  const [area, setArea] = useState<Awaited<ReturnType<typeof lifeAreasRepository.get>>>();
  const [goals, setGoals] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [milestones, setMilestones] = useState<Awaited<ReturnType<typeof milestonesRepository.list>>>([]);
  const [entries, setEntries] = useState<Awaited<ReturnType<typeof timeEntriesRepository.list>>>([]);
  const [renamingGoalId, setRenamingGoalId] = useState('');
  const [goalNameDraft, setGoalNameDraft] = useState('');
  const [taskTitleDrafts, setTaskTitleDrafts] = useState<Record<string, string>>({});
  const [milestoneTitles, setMilestoneTitles] = useState<Record<string, string>>({});
  const [milestoneDates, setMilestoneDates] = useState<Record<string, string>>({});
  const [editingArea, setEditingArea] = useState(false);
  const [areaNameDraft, setAreaNameDraft] = useState('');
  const [areaDescriptionDraft, setAreaDescriptionDraft] = useState('');
  const [loading, setLoading] = useState(true);

  async function refresh() {
    const [areas, nextGoals, nextTasks, nextMilestones, nextEntries] = await Promise.all([
      lifeAreasRepository.list(), projectsRepository.list(), tasksRepository.list(), milestonesRepository.list(), timeEntriesRepository.list(),
    ]);
    setArea(areas.find((item) => item.id === areaId));
    setGoals(nextGoals.filter((goal) => goal.lifeAreaId === areaId && goal.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name)));
    setTasks(nextTasks.filter((task) => !task.archivedAt && !task.deletedAt));
    setMilestones(nextMilestones);
    setEntries(nextEntries);
    setLoading(false);
  }

  useEffect(() => {
    const handleChanged = () => { void refresh().catch(onError); };
    void refresh().catch((cause: unknown) => { setLoading(false); onError(cause); });
    window.addEventListener('softly-forward:project-data-changed', handleChanged);
    window.addEventListener('softly-forward:life-areas-changed', handleChanged);
    return () => {
      window.removeEventListener('softly-forward:project-data-changed', handleChanged);
      window.removeEventListener('softly-forward:life-areas-changed', handleChanged);
    };
  }, [areaId]);

  const goalIds = new Set(goals.map((goal) => goal.id));
  const areaTasks = tasks.filter((task) => task.lifeAreaId === areaId || (task.projectId && goalIds.has(task.projectId)));
  const isUnassignedSelected = selectedGoalId === AREA_UNASSIGNED_ID;
  const selectedGoal = goals.find((goal) => goal.id === selectedGoalId);
  const visibleTasks = isUnassignedSelected
    ? areaTasks.filter((task) => !task.projectId)
    : selectedGoal
      ? areaTasks.filter((task) => task.projectId === selectedGoal.id)
      : areaTasks;
  const unfinishedTasks = visibleTasks.filter((task) => task.status !== 'done' && task.status !== 'cancelled').sort((a, b) => a.title.localeCompare(b.title));
  const finishedTasks = visibleTasks.filter((task) => task.status === 'done' || task.status === 'cancelled').sort((a, b) => a.title.localeCompare(b.title));
  const areaMilestones = milestones.filter((milestone) => goalIds.has(milestone.projectId));

  async function updateTaskStatus(task: Task, status: Task['status']) {
    try {
      await tasksRepository.update(task.id, { status });
      if (status === 'done' && task.status !== 'done') playSoundCue('task');
      await refresh();
      window.dispatchEvent(new Event('softly-forward:project-data-changed'));
      onNotice(status === 'done' ? 'Task completed.' : 'Task updated.');
    } catch (cause) { onError(cause); }
  }

  async function renameTask(task: Task) {
    const title = (taskTitleDrafts[task.id] ?? '').trim();
    if (!title) { onError(new Error('Task name cannot be empty.')); return; }
    try {
      await tasksRepository.update(task.id, { title });
      setTaskTitleDrafts((drafts) => { const next = { ...drafts }; delete next[task.id]; return next; });
      await refresh();
      onNotice('Task name updated.');
    } catch (cause) { onError(cause); }
  }

  async function renameGoal(goal: Project) {
    const name = goalNameDraft.trim();
    if (!name) { onError(new Error('Goal name cannot be empty.')); return; }
    try {
      await projectsRepository.update(goal.id, { name });
      setRenamingGoalId('');
      await refresh();
      window.dispatchEvent(new Event('softly-forward:project-data-changed'));
      onNotice('Goal name updated.');
    } catch (cause) { onError(cause); }
  }

  async function saveAreaDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!area) return;
    const name = areaNameDraft.trim();
    if (!name) { onError(new Error('Life Area name cannot be empty.')); return; }
    try {
      await lifeAreasRepository.update(area.id, { name, description: areaDescriptionDraft.trim() || undefined });
      setEditingArea(false);
      await refresh();
      window.dispatchEvent(new Event('softly-forward:life-areas-changed'));
      onNotice('Life Area updated.');
    } catch (cause) { onError(cause); }
  }

  async function addMilestone(event: FormEvent<HTMLFormElement>, goal: Project) {
    event.preventDefault();
    const title = (milestoneTitles[goal.id] ?? '').trim();
    if (!title) return;
    try {
      await milestonesRepository.create({ projectId: goal.id, title, position: areaMilestones.filter((milestone) => milestone.projectId === goal.id).length, ...(milestoneDates[goal.id] ? { targetDate: milestoneDates[goal.id] } : {}) });
      setMilestoneTitles((current) => ({ ...current, [goal.id]: '' }));
      setMilestoneDates((current) => ({ ...current, [goal.id]: '' }));
      await refresh();
      onNotice('Milestone saved.');
    } catch (cause) { onError(cause); }
  }

  if (loading) return <section className="area-workspace"><p className="empty-state">Loading area…</p></section>;
  if (!area) return <section className="area-workspace"><div className="empty-state"><h3>Life Area not found</h3><p>It may have been removed.</p></div></section>;

  return <section className="area-workspace" aria-labelledby="area-workspace-title">
    <header className="area-workspace-heading">
      <div className="area-workspace-heading-copy">{editingArea && !selectedGoal && !isUnassignedSelected
        ? <form className="area-workspace-edit" onSubmit={(event) => void saveAreaDetails(event)}>
          <label><span>Area name</span><input value={areaNameDraft} onChange={(event) => setAreaNameDraft(event.target.value)} maxLength={100} required autoFocus /></label>
          <label><span>Description</span><textarea value={areaDescriptionDraft} onChange={(event) => setAreaDescriptionDraft(event.target.value)} maxLength={1000} rows={3} placeholder="A short note about this area…" /></label>
          <div><button className="button small primary" type="submit">Save</button><button className="text-button" type="button" onClick={() => setEditingArea(false)}>Cancel</button></div>
        </form>
        : <><p className="eyebrow">{selectedGoal ? `Goal · ${area.name}` : isUnassignedSelected ? `Life Area · ${area.name}` : 'Area of life'}</p><h2 id="area-workspace-title">{selectedGoal?.name ?? (isUnassignedSelected ? 'Unassigned' : area.name)}</h2>{selectedGoal?.goal ? <p className="area-workspace-description">{selectedGoal.goal}</p> : !selectedGoal && !isUnassignedSelected && area.description ? <p className="area-workspace-description">{area.description}</p> : null}</>}</div>
      <div className="area-heading-actions"><span className="area-workspace-count">{unfinishedTasks.length} open</span>
        {!selectedGoal && !isUnassignedSelected && !editingArea && <button className="text-button area-edit-trigger" type="button" onClick={() => { setAreaNameDraft(area.name); setAreaDescriptionDraft(area.description ?? ''); setEditingArea(true); }}>Edit area</button>}
        {selectedGoal && <details className="area-goal-details"><summary>Goal details</summary><div>
          <p>{selectedGoal.goal || 'Add an objective to keep this goal clear.'}</p>
          {selectedGoal.goalTargetDate && <small>Target · {selectedGoal.goalTargetDate}</small>}
          <div className="area-milestones">{areaMilestones.filter((milestone) => milestone.projectId === selectedGoal.id).map((milestone) => <MilestoneProgress key={milestone.id} milestone={milestone} tasks={areaTasks.filter((task) => task.milestoneId === milestone.id)} onSaved={refresh} onError={onError} onNotice={onNotice} />)}</div>
          <details className="advanced-details area-milestone-add"><summary>Milestones</summary><form onSubmit={(event) => void addMilestone(event, selectedGoal)}><label className="sr-only" htmlFor={`new-area-milestone-${selectedGoal.id}`}>Milestone name</label><input id={`new-area-milestone-${selectedGoal.id}`} value={milestoneTitles[selectedGoal.id] ?? ''} onChange={(event) => setMilestoneTitles((current) => ({ ...current, [selectedGoal.id]: event.target.value }))} placeholder="Add a milestone…" required /><label className="sr-only" htmlFor={`new-area-milestone-date-${selectedGoal.id}`}>Milestone target date</label><input id={`new-area-milestone-date-${selectedGoal.id}`} type="date" value={milestoneDates[selectedGoal.id] ?? ''} onChange={(event) => setMilestoneDates((current) => ({ ...current, [selectedGoal.id]: event.target.value }))} /><button className="button small" type="submit">Add milestone</button></form></details>
          <div className="area-goal-detail-actions">{renamingGoalId === selectedGoal.id ? <form onSubmit={(event) => { event.preventDefault(); void renameGoal(selectedGoal); }}><label className="sr-only" htmlFor={`goal-name-${selectedGoal.id}`}>Goal name</label><input id={`goal-name-${selectedGoal.id}`} value={goalNameDraft} onChange={(event) => setGoalNameDraft(event.target.value)} required autoFocus /><button className="button small" type="submit">Save</button><button type="button" className="text-button" onClick={() => setRenamingGoalId('')}>Cancel</button></form> : <button type="button" className="text-button" onClick={() => { setRenamingGoalId(selectedGoal.id); setGoalNameDraft(selectedGoal.name); }}>Rename goal</button>}
            <ProjectNotesEditor project={selectedGoal} areas={[area]} onSaved={refresh} onError={onError} onNotice={onNotice} />
          </div>
        </div></details>}
      </div>
    </header>

    <section className="area-task-section" aria-labelledby="area-tasks-heading">
      <div className="area-subheading"><h3 id="area-tasks-heading">{selectedGoal ? `Tasks · ${selectedGoal.name}` : isUnassignedSelected ? 'Unassigned tasks' : 'Tasks'}</h3><span>{unfinishedTasks.length} open</span></div>
      {visibleTasks.length === 0 ? <div className="area-empty-tasks"><span aria-hidden="true">○</span><p>{selectedGoal ? 'No tasks in this goal yet. Use + to add one.' : isUnassignedSelected ? 'No tasks without a goal yet. Use + to add one.' : 'No tasks in this area yet. Use + to add one.'}</p></div> : <div className="area-task-list">
        {unfinishedTasks.map((task) => {
          const tracked = entries.filter((entry) => entry.taskId === task.id).reduce((total, entry) => total + entry.durationMinutes, 0);
          const goal = goals.find((item) => item.id === task.projectId);
          return <article className="area-task-row" key={task.id}>
            <button className={`area-task-check ${task.status === 'in_progress' ? 'in-progress' : ''}`} type="button" aria-label={`Complete ${task.title}`} title="Complete task" onClick={() => void updateTaskStatus(task, 'done')}><span aria-hidden="true">{task.status === 'in_progress' ? '·' : ''}</span></button>
            <div className="area-task-main">
              {taskTitleDrafts[task.id] !== undefined ? <form className="inline-rename-form" onSubmit={(event) => { event.preventDefault(); void renameTask(task); }}><label className="sr-only" htmlFor={`area-task-name-${task.id}`}>Task name</label><input id={`area-task-name-${task.id}`} value={taskTitleDrafts[task.id]} onChange={(event) => setTaskTitleDrafts((drafts) => ({ ...drafts, [task.id]: event.target.value }))} required autoFocus /><button className="button small" type="submit">Save</button><button className="text-button" type="button" onClick={() => setTaskTitleDrafts((drafts) => { const next = { ...drafts }; delete next[task.id]; return next; })}>Cancel</button></form> : <strong>{task.title}</strong>}
              <span className="area-task-meta">{goal ? `${goal.name} · ` : ''}{task.status === 'in_progress' ? 'In progress' : 'To do'}{task.schedule?.kind === 'once' ? ` · ${task.schedule.date}` : ''}{task.estimateMinutes ? ` · ${formatDuration(Math.max(0, task.estimateMinutes - tracked))} left` : ''}{tracked ? ` · ${formatDuration(tracked)} tracked` : ''}</span>
              <TaskDetailsEditor task={task} projects={goals} compact onSaved={refresh} onError={onError} onNotice={onNotice} />
            </div>
            <div className="area-task-actions">{activeTimer?.taskId === task.id ? <button className="button small timer-stop-button" type="button" onClick={() => void onStopTimer()}>Stop · <LiveTimer startedAt={activeTimer.startedAt} /></button> : <button className="text-button" disabled={Boolean(activeTimer)} title={activeTimer ? 'Stop the running timer first' : 'Track time on this task'} type="button" onClick={() => void onStartTimer(task)}>Start timer</button>}<details className="advanced-details"><summary aria-label={`Task options for ${task.title}`}>···</summary><div><button type="button" onClick={() => setTaskTitleDrafts((drafts) => ({ ...drafts, [task.id]: task.title }))}>Rename</button><button type="button" onClick={() => void tasksRepository.archive(task.id).then(refresh).then(() => onNotice('Task archived.')).catch(onError)}>Archive</button><button type="button" className="danger-text" onClick={() => void tasksRepository.delete(task.id).then(refresh).then(() => onNotice('Task moved to Trash.')).catch(onError)}>Move to Trash</button></div></details></div>
          </article>;
        })}
        {finishedTasks.length > 0 && <details className="area-finished-tasks"><summary>Completed · {finishedTasks.length}</summary>{finishedTasks.map((task) => <div className="area-finished-row" key={task.id}><button type="button" aria-label={`Reopen ${task.title}`} title="Reopen task" onClick={() => void updateTaskStatus(task, 'todo')}>✓</button><span>{task.title}</span><button className="text-button" type="button" onClick={() => setTaskTitleDrafts((drafts) => ({ ...drafts, [task.id]: task.title }))}>Rename</button></div>)}</details>}
      </div>}
    </section>
  </section>;
}

function MilestoneProgress({ milestone, tasks, onSaved, onError, onNotice }: {
  milestone: Awaited<ReturnType<typeof milestonesRepository.list>>[number];
  tasks: Task[];
  onSaved: () => Promise<void>;
  onError: (error: unknown) => void;
  onNotice: (message: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(milestone.title);
  const [targetDate, setTargetDate] = useState(milestone.targetDate ?? '');
  const [busy, setBusy] = useState(false);
  const complete = tasks.filter((task) => task.status === 'done').length;

  useEffect(() => { setTitle(milestone.title); setTargetDate(milestone.targetDate ?? ''); }, [milestone]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true);
    try {
      await milestonesRepository.update(milestone.id, { title: title.trim(), targetDate: targetDate || undefined });
      setEditing(false); await onSaved(); onNotice('Milestone updated.');
    } catch (cause) { onError(cause); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!window.confirm(`Delete milestone “${milestone.title}”?`)) return;
    try { await milestonesRepository.delete(milestone.id); await onSaved(); onNotice('Milestone deleted.'); }
    catch (cause) { onError(cause); }
  }

  return <div className="milestone-row">
    {editing ? <form className="milestone-edit-row" onSubmit={(event) => void save(event)}><label className="sr-only" htmlFor={`edit-milestone-${milestone.id}`}>Milestone name</label><input id={`edit-milestone-${milestone.id}`} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} required /><label className="sr-only" htmlFor={`edit-milestone-date-${milestone.id}`}>Milestone target date</label><input id={`edit-milestone-date-${milestone.id}`} type="date" value={targetDate} onChange={(event) => setTargetDate(event.target.value)} /><button className="button small" type="submit" disabled={busy}>Save</button><button className="text-button" type="button" onClick={() => setEditing(false)}>Cancel</button></form>
      : <div><strong>{milestone.title}</strong>{milestone.targetDate && <span className="muted"> · target {milestone.targetDate}</span>}<p className="muted">{complete}/{tasks.length} tasks complete</p></div>}
    {!editing && <div className="milestone-controls"><progress max={Math.max(1, tasks.length)} value={complete} aria-label={`${complete} of ${tasks.length} milestone tasks complete`} /><button className="text-button" type="button" onClick={() => setEditing(true)}>Edit</button><button className="text-button danger-text" type="button" onClick={() => void remove()}>Delete</button></div>}
  </div>;
}

function ProjectNotesEditor({ project, areas, onSaved, onError, onNotice }: {
  project: Project;
  areas: Awaited<ReturnType<typeof lifeAreasRepository.list>>;
  onSaved: () => Promise<void>;
  onError: (error: unknown) => void;
  onNotice: (message: string) => void;
}) {
  const [description, setDescription] = useState(project.description ?? '');
  const [goal, setGoal] = useState(project.goal ?? '');
  const [targetDate, setTargetDate] = useState(project.goalTargetDate ?? '');
  const [lifeAreaId, setLifeAreaId] = useState(project.lifeAreaId ?? '');
  const [busy, setBusy] = useState(false);
  return <details className="advanced-details project-notes-editor">
    <summary>Goal, notes, and target date</summary>
    <form onSubmit={(event) => {
      event.preventDefault(); setBusy(true);
      void projectsRepository.update(project.id, { goal: goal || undefined, description: description || undefined, goalTargetDate: targetDate || undefined, lifeAreaId: lifeAreaId || undefined })
        .then(async () => { await onSaved(); onNotice('Project details saved.'); })
        .catch(onError).finally(() => setBusy(false));
    }}>
      <label>Main goal<input value={goal} onChange={(event) => setGoal(event.target.value)} maxLength={1000} /></label>
      <label>Target date<input type="date" value={targetDate} onChange={(event) => setTargetDate(event.target.value)} /></label>
      <label>Life Area<select value={lifeAreaId} onChange={(event) => setLifeAreaId(event.target.value)}><option value="">Unassigned</option>{areas.map((area) => <option key={area.id} value={area.id}>{area.name}</option>)}</select></label>
      <MarkdownEditor label="Project notes" value={description} onChange={setDescription} />
      <button className="button small" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save project details'}</button>
    </form>
  </details>;
}

function TaskDetailsEditor({ task, projects, onSaved, onError, onNotice, compact = false }: {
  task: Task;
  projects: Project[];
  compact?: boolean;
  onSaved: () => Promise<void>;
  onError: (error: unknown) => void;
  onNotice: (message: string) => void;
}) {
  const [opened, setOpened] = useState(false);
  const [description, setDescription] = useState(task.description ?? '');
  const [estimate, setEstimate] = useState(task.estimateMinutes ? String(task.estimateMinutes) : '');
  const [projectId, setProjectId] = useState(task.projectId ?? '');
  const [lifeAreaId, setLifeAreaId] = useState(task.lifeAreaId ?? '');
  const [areas, setAreas] = useState<Awaited<ReturnType<typeof lifeAreasRepository.list>>>([]);
  const [subtasks, setSubtasks] = useState<NonNullable<Task['subtasks']>>(task.subtasks ?? []);
  const [newSubtask, setNewSubtask] = useState('');
  const [schedule, setSchedule] = useState<TaskDraft>(() => taskDraftFrom(task));
  const [revisions, setRevisions] = useState<Awaited<ReturnType<typeof taskRevisionsRepository.listForTask>>>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDescription(task.description ?? '');
    setEstimate(task.estimateMinutes ? String(task.estimateMinutes) : '');
    setProjectId(task.projectId ?? '');
    setLifeAreaId(task.lifeAreaId ?? '');
    setSubtasks(task.subtasks ?? []);
    setSchedule(taskDraftFrom(task));
  }, [task]);

  async function loadRevisions() {
    try {
      const [nextRevisions, nextAreas] = await Promise.all([taskRevisionsRepository.listForTask(task.id), lifeAreasRepository.list()]);
      setRevisions(nextRevisions); setAreas(nextAreas);
    }
    catch (cause) { onError(cause); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const estimateMinutes = estimate ? Number(estimate) : undefined;
    if (estimateMinutes !== undefined && (!Number.isInteger(estimateMinutes) || estimateMinutes < 1 || estimateMinutes > 10080)) { onError(new Error('Estimate must be between 1 and 10,080 minutes.')); return; }
    const durationMinutes = schedule.duration ? Number(schedule.duration) : undefined;
    if (durationMinutes !== undefined && (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440)) { onError(new Error('Planned duration must be between 1 and 1,440 minutes.')); return; }
    setBusy(true);
    try {
      await tasksRepository.update(task.id, {
        projectId: projectId || undefined,
        lifeAreaId: lifeAreaId || undefined,
        description: description || undefined,
        estimateMinutes,
        subtasks,
        schedule: taskScheduleFromDraft(schedule),
        timeOfDay: schedule.repeat !== 'none' ? (schedule.time || undefined) : undefined,
        durationMinutes: schedule.repeat !== 'none' ? durationMinutes : undefined,
        reminderEnabled: schedule.repeat !== 'none' && Boolean(schedule.time),
      });
      await onSaved();
      await loadRevisions();
      onNotice('Task details saved.');
    } catch (cause) { onError(cause); }
    finally { setBusy(false); }
  }

  async function restoreVersion(revisionId: string) {
    setBusy(true);
    try {
      await tasksRepository.restoreRevision(task.id, revisionId);
      await onSaved();
      await loadRevisions();
      onNotice('Previous task version restored.');
    } catch (cause) { onError(cause); }
    finally { setBusy(false); }
  }

  return <details className="advanced-details task-details-editor" onToggle={(event) => {
    const isOpen = event.currentTarget.open;
    setOpened(isOpen);
    if (isOpen) void loadRevisions();
  }}>
    <summary>{compact ? 'Details' : 'Task details'}</summary>
    {opened && <form onSubmit={(event) => void save(event)}>
      <div className="task-detail-grid">
        <label>Life Area<select value={lifeAreaId} onChange={(event) => setLifeAreaId(event.target.value)}><option value="">Inbox / unassigned</option>{areas.map((area) => <option key={area.id} value={area.id}>{area.name}</option>)}</select></label>
        <label>Goal<select value={projectId} onChange={(event) => { const nextProjectId = event.target.value; setProjectId(nextProjectId); const project = projects.find((item) => item.id === nextProjectId); if (project?.lifeAreaId) setLifeAreaId(project.lifeAreaId); }}><option value="">No goal</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
        <label>Effort estimate in minutes<input type="number" min="1" max="10080" value={estimate} onChange={(event) => setEstimate(event.target.value)} placeholder="e.g. 90" /></label>
      </div>
      <TaskScheduleFields projectId={`edit-${task.id}`} draft={schedule} onChange={(changes) => setSchedule((current) => ({ ...current, ...changes }))} />
      <fieldset className="task-checklist"><legend>Checklist / subtasks</legend>
        {subtasks.map((subtask) => <div className="subtask-row" key={subtask.id}><label><input type="checkbox" checked={subtask.completed} onChange={(event) => setSubtasks((current) => current.map((item) => item.id === subtask.id ? { ...item, completed: event.target.checked } : item))} />{subtask.title}</label><button className="text-button danger-text" type="button" onClick={() => setSubtasks((current) => current.filter((item) => item.id !== subtask.id))}>Remove</button></div>)}
        <div className="subtask-add-row"><label className="sr-only" htmlFor={`new-subtask-${task.id}`}>New checklist item</label><input id={`new-subtask-${task.id}`} value={newSubtask} onChange={(event) => setNewSubtask(event.target.value)} maxLength={240} placeholder="Add a checklist item…" /><button className="button small" type="button" onClick={() => { const title = newSubtask.trim(); if (!title) return; setSubtasks((current) => [...current, { id: globalThis.crypto.randomUUID(), title, completed: false }]); setNewSubtask(''); }}>Add</button></div>
      </fieldset>
      <TaskNotesEditor editorId={`task-notes-${task.id}`} value={description} onChange={setDescription} />
      <button className="button small primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save task details'}</button>
      {revisions.length > 0 && <details className="advanced-details task-versions"><summary>Previous versions ({revisions.length})</summary>{revisions.map((revision) => <div className="task-version-row" key={revision.id}><span>{new Date(revision.createdAt).toLocaleString()} · {revision.operation}</span><button className="text-button" type="button" disabled={busy} onClick={() => void restoreVersion(revision.id)}>Restore</button></div>)}</details>}
    </form>}
  </details>;
}

function TaskNotesEditor({ editorId, value, onChange }: { editorId: string; value: string; onChange: (value: string) => void }) {
  const editorRef = useRef<HTMLDivElement>(null);
  return <section className="task-notes-field" aria-label="Task notes">
    <span>Task notes</span>
    <div className="task-notes-editor">
      <RichMarkdownEditor id={editorId} ariaLabel="Task note content" editorRef={editorRef} value={value} onChange={onChange} placeholder="Add a note if it helps…" />
      <RichMarkdownToolbar editorRef={editorRef} compact label="Task note formatting" />
    </div>
  </section>;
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
      link.download = `softly-forward-backup-${localDateToday()}.json`;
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
      onError(new Error('Choose a Softly Forward backup file to restore.'));
      return;
    }
    if (!window.confirm('Restore this backup? It will replace all Softly Forward data currently stored on this device.')) return;

    setBusy(true);
    try {
      const contents = await fileInput.files[0].text();
      await restoreBackup(contents);
      refreshAppReminders();
      form.reset();
      onRestored();
      onNotice('Backup restored. Your Softly Forward data has been refreshed.');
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
          <p>Choose a Softly Forward backup file. Softly Forward checks the full file before replacing local data.</p>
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
