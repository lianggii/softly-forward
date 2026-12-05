import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { Task } from '../data/domain';
import { tasksRepository } from '../data/repositories';
import { playSoundCue } from './soundCues';
import { AppIcon } from './AppIcon';
import {
  defaultPomodoroTemplates,
  elapsedSeconds,
  flowmodoroBreakSeconds,
  focusSessionStorageKey,
  focusTemplateStorageKey,
  formatClock,
  isOpenEndedFocusStage,
  readFocusSession,
  readPomodoroTemplates,
  remainingSeconds,
  type AmbientSound,
  type FocusMode,
  type FocusSession,
  type PomodoroTemplate,
} from './focusModel';
import { showAppNotification } from '../native/platform';

type Props = {
  launchTask?: Task;
  onLaunchDismiss: () => void;
  activeTimerTaskId?: string;
  timerReady: boolean;
  onStartTracking: (taskId: string) => Promise<void>;
  onStopTracking: () => Promise<void>;
  onError: (error: unknown) => void;
  onNotice: (message: string) => void;
};

const modeOptions: Array<{ id: FocusMode; label: string; description: string }> = [
  { id: 'timer', label: 'Timer', description: 'Count down from a time you choose' },
  { id: 'pomodoro', label: 'Pomodoro', description: 'Focus and break in repeatable rounds' },
  { id: 'flowmodoro', label: 'Flowmodoro', description: 'Work freely, then rest for one fifth' },
  { id: 'count-up', label: 'Count up', description: 'Track time without a set finish' },
];

const ambientOptions: Array<{ id: AmbientSound; label: string }> = [
  { id: 'none', label: 'Off' }, { id: 'rain', label: 'Rain' }, { id: 'forest', label: 'Forest' }, { id: 'cafe', label: 'Café' },
];

function selectedDuration(hours: string, minutes: string, seconds: string): number {
  const h = Number(hours || 0); const m = Number(minutes || 0); const s = Number(seconds || 0);
  if (![h, m, s].every(Number.isInteger) || h < 0 || h > 24 || m < 0 || m > 59 || s < 0 || s > 59) return 0;
  return h * 3600 + m * 60 + s;
}

function makeFocusSession(task: Task, mode: FocusMode, focusDurationSeconds: number, breakDurationSeconds: number, ambient: AmbientSound): FocusSession {
  return {
    taskId: task.id,
    taskTitle: task.title,
    mode,
    phase: 'focus',
    stage: 'focus',
    stageStartedAt: Date.now(),
    stageElapsedSeconds: 0,
    focusDurationSeconds,
    breakDurationSeconds,
    cycle: 1,
    ambient,
    minimized: false,
  };
}

function FocusTaskSteps({ task, onError }: { task: Task; onError: (error: unknown) => void }) {
  const [items, setItems] = useState(task.subtasks ?? []);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setItems(task.subtasks ?? []); }, [task.id, task.updatedAt, task.subtasks]);

  async function save(next: NonNullable<Task['subtasks']>, cue: boolean) {
    setItems(next);
    setBusy(true);
    try {
      await tasksRepository.update(task.id, { subtasks: next });
      window.dispatchEvent(new Event('softly-forward:project-data-changed'));
      if (cue) playSoundCue('task');
    } catch (error) { setItems(task.subtasks ?? []); onError(error); }
    finally { setBusy(false); }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = draft.trim();
    if (!title || busy) return;
    const next = [...items, { id: globalThis.crypto.randomUUID(), title, completed: false }];
    setDraft('');
    void save(next, false);
  }

  return <section className="focus-steps" aria-labelledby="focus-steps-heading">
    <div className="focus-steps-heading"><h3 id="focus-steps-heading">Next small steps</h3><span>{items.filter((item) => item.completed).length}/{items.length}</span></div>
    {items.length > 0 && <div className="focus-steps-list">{items.map((item) => <label className={`focus-step${item.completed ? ' is-complete' : ''}`} key={item.id}>
      <input type="checkbox" checked={item.completed} disabled={busy} onChange={(event) => {
        const next = items.map((current) => current.id === item.id ? { ...current, completed: event.target.checked } : current);
        void save(next, event.target.checked);
      }} />
      <span>{item.title}</span>
    </label>)}</div>}
    <form className="focus-step-add" onSubmit={add}>
      <label className="sr-only" htmlFor="focus-new-subtask">Add a task step</label>
      <input id="focus-new-subtask" value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={240} placeholder="Add one small step…" disabled={busy} />
      <button type="submit" className="text-button" disabled={busy || !draft.trim()}><AppIcon name="plus" size={15} /><span>Add step</span></button>
    </form>
  </section>;
}

export function FocusWorkspace({ launchTask, onLaunchDismiss, activeTimerTaskId, timerReady, onStartTracking, onStopTracking, onError, onNotice }: Props) {
  const [session, setSession] = useState<FocusSession | undefined>(() => readFocusSession());
  const [task, setTask] = useState<Task>();
  const [mode, setMode] = useState<FocusMode>('pomodoro');
  const [timerHours, setTimerHours] = useState('0');
  const [timerMinutes, setTimerMinutes] = useState('25');
  const [timerSeconds, setTimerSeconds] = useState('0');
  const [templates, setTemplates] = useState<PomodoroTemplate[]>(() => readPomodoroTemplates());
  const [templateId, setTemplateId] = useState(defaultPomodoroTemplates[0]!.id);
  const [focusMinutes, setFocusMinutes] = useState(25);
  const [breakMinutes, setBreakMinutes] = useState(5);
  const [templateName, setTemplateName] = useState('');
  const [ambient, setAmbient] = useState<AmbientSound>('none');
  const [tick, setTick] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [ambientVolume, setAmbientVolume] = useState(35);
  const ambientAudioRef = useRef<HTMLAudioElement | undefined>(undefined);
  const transitionLock = useRef(false);

  useEffect(() => {
    if (launchTask) {
      setTask(launchTask);
      setMode('pomodoro');
      setFocusMinutes(25);
      setBreakMinutes(5);
      setTemplateId(defaultPomodoroTemplates[0]!.id);
      setAmbient('none');
    }
  }, [launchTask?.id]);

  useEffect(() => {
    if (!launchTask || !session) return;
    setSession((current) => current ? { ...current, minimized: false } : current);
    onLaunchDismiss();
    if (session.taskId !== launchTask.id) onNotice(`You already have a focus session for ${session.taskTitle}. Finish it before starting another task.`);
  }, [launchTask?.id, session?.taskId]);

  useEffect(() => {
    if (!session) { setTask(launchTask); return; }
    let current = true;
    void tasksRepository.get(session.taskId).then((value) => { if (current) setTask(value); }).catch(onError);
    return () => { current = false; };
  }, [session?.taskId, launchTask?.id]);

  useEffect(() => {
    if (session) window.localStorage.setItem(focusSessionStorageKey, JSON.stringify(session));
    else window.localStorage.removeItem(focusSessionStorageKey);
    window.dispatchEvent(new Event('softly-forward:focus-session-changed'));
  }, [session]);

  useEffect(() => {
    if (!session || !['focus', 'break'].includes(session.phase)) return;
    const interval = window.setInterval(() => setTick(Date.now()), 250);
    return () => window.clearInterval(interval);
  }, [session?.phase, session?.stageStartedAt]);

  useEffect(() => {
    if (!session || session.ambient === 'none' || ['finished', 'paused', 'ready'].includes(session.phase)) {
      ambientAudioRef.current?.pause();
      ambientAudioRef.current = undefined;
      return;
    }
    const audio = new Audio(`/sounds/ambience/${session.ambient}.ogg`);
    audio.loop = true;
    audio.volume = ambientVolume / 100;
    ambientAudioRef.current?.pause();
    ambientAudioRef.current = audio;
    void audio.play().catch(() => undefined);
    return () => { audio.pause(); if (ambientAudioRef.current === audio) ambientAudioRef.current = undefined; };
  }, [session?.ambient, session?.phase, ambientVolume]);

  useEffect(() => {
    if (!session || session.phase !== 'focus' || !timerReady || activeTimerTaskId === session.taskId) return;
    const elapsed = elapsedSeconds(session);
    setSession({ ...session, phase: 'paused', stageStartedAt: undefined, stageElapsedSeconds: elapsed });
    onNotice('Your focus timer is paused and ready to resume.');
  }, [timerReady, activeTimerTaskId, session?.phase, session?.taskId]);

  const currentElapsed = useMemo(() => session ? elapsedSeconds(session, tick) : 0, [session, tick]);
  const currentRemaining = useMemo(() => session ? remainingSeconds(session, tick) : 0, [session, tick]);

  async function stopWorkTracking() {
    if (activeTimerTaskId === session?.taskId) await onStopTracking();
  }

  function notifyTimer(title: string, body: string) {
    void showAppNotification(title, body, undefined, 'timer').catch(onError);
  }

  async function endFocusStage(current: FocusSession) {
    if (transitionLock.current) return;
    transitionLock.current = true;
    setBusy(true);
    try {
      await stopWorkTracking();
      if (current.mode === 'pomodoro') {
        if (current.breakDurationSeconds > 0) {
          const next: FocusSession = { ...current, phase: 'break', stage: 'break', stageStartedAt: Date.now(), stageElapsedSeconds: 0 };
          setSession(next);
          notifyTimer('Focus interval complete', `A ${formatClock(next.breakDurationSeconds)} break is ready.`);
        } else {
          setSession({ ...current, phase: 'ready', stage: 'focus', stageStartedAt: undefined, stageElapsedSeconds: 0 });
          notifyTimer('Focus interval complete', 'You can start another focus round or finish for now.');
        }
      } else if (current.mode === 'flowmodoro') {
        const focused = elapsedSeconds(current);
        const rest = flowmodoroBreakSeconds(focused);
        const next: FocusSession = { ...current, phase: 'break', stage: 'break', stageStartedAt: Date.now(), stageElapsedSeconds: 0, focusDurationSeconds: focused, breakDurationSeconds: rest };
        setSession(next);
        notifyTimer('Focus time complete', `You focused for ${formatClock(focused)}. Your suggested break is ${formatClock(rest)}.`);
      } else {
        setSession({ ...current, phase: 'finished', stageStartedAt: undefined, stageElapsedSeconds: elapsedSeconds(current) });
        notifyTimer('Focus session complete', `You spent ${formatClock(elapsedSeconds(current))} with ${current.taskTitle}.`);
      }
    } catch (error) { onError(error); }
    finally { setBusy(false); transitionLock.current = false; }
  }

  async function finishBreak(current: FocusSession) {
    if (transitionLock.current) return;
    transitionLock.current = true;
    const next = { ...current, phase: 'ready' as const, stage: 'focus' as const, stageStartedAt: undefined, stageElapsedSeconds: 0, cycle: current.cycle };
    setSession(next);
    notifyTimer('Break complete', 'You can start another focus round or finish for now.');
    transitionLock.current = false;
  }

  useEffect(() => {
    if (!session || !['focus', 'break'].includes(session.phase) || transitionLock.current) return;
    if (!isOpenEndedFocusStage(session) && remainingSeconds(session, tick) <= 0) {
      if (session.stage === 'focus') void endFocusStage(session);
      else void finishBreak(session);
    }
  }, [session, tick]);

  async function startFocus() {
    if (!launchTask || busy) return;
    let duration = 0;
    if (mode === 'timer') duration = selectedDuration(timerHours, timerMinutes, timerSeconds);
    else if (mode === 'pomodoro') duration = focusMinutes * 60;
    if ((mode === 'timer' && (duration <= 0 || duration > 24 * 3600)) || (mode === 'pomodoro' && duration <= 0)) {
      onError(new Error(mode === 'timer' ? 'Set a countdown time of at least one second.' : 'Choose a focus duration of at least one minute.'));
      return;
    }
    if (mode === 'pomodoro' && (!Number.isInteger(focusMinutes) || focusMinutes > 1440 || breakMinutes < 0 || breakMinutes > 240 || !Number.isInteger(breakMinutes))) {
      onError(new Error('Focus time must be at most 24 hours and break time at most 4 hours.'));
      return;
    }
    setBusy(true);
    try {
      await onStartTracking(launchTask.id);
      const next = makeFocusSession(launchTask, mode, duration, mode === 'pomodoro' ? breakMinutes * 60 : 0, ambient);
      setSession(next);
      setTask(launchTask);
      onLaunchDismiss();
      onNotice(`Focus started for ${launchTask.title}.`);
    } catch (error) { onError(error); }
    finally { setBusy(false); }
  }

  async function pauseOrResume() {
    if (!session || busy) return;
    setBusy(true);
    try {
      if (session.phase === 'focus' || session.phase === 'break') {
        const elapsed = elapsedSeconds(session);
        if (session.stage === 'focus') await stopWorkTracking();
        setSession({ ...session, phase: 'paused', stageStartedAt: undefined, stageElapsedSeconds: elapsed });
      } else if (session.phase === 'paused') {
        if (session.stage === 'focus') await onStartTracking(session.taskId);
        setSession({ ...session, phase: session.stage, stageStartedAt: Date.now() });
      }
    } catch (error) { onError(error); }
    finally { setBusy(false); }
  }

  async function takeFlowBreak() {
    if (!session || session.mode !== 'flowmodoro' || session.phase !== 'focus' || busy) return;
    setBusy(true);
    try {
      const focused = elapsedSeconds(session);
      await stopWorkTracking();
      const rest = flowmodoroBreakSeconds(focused);
      setSession({ ...session, phase: 'break', stage: 'break', stageStartedAt: Date.now(), stageElapsedSeconds: 0, focusDurationSeconds: focused, breakDurationSeconds: rest, minimized: false });
      notifyTimer('Break ready', `After ${formatClock(focused)} of focus, take ${formatClock(rest)} if that feels right.`);
    } catch (error) { onError(error); }
    finally { setBusy(false); }
  }

  async function stopSession() {
    if (!session || busy) return;
    setBusy(true);
    try {
      await stopWorkTracking();
      const elapsed = session.phase === 'focus' ? elapsedSeconds(session) : session.stage === 'break' ? session.focusDurationSeconds : session.stageElapsedSeconds;
      setSession({ ...session, phase: 'finished', stageStartedAt: undefined, stageElapsedSeconds: elapsed, minimized: false });
      playSoundCue('timer');
      onNotice(`Focus session saved for ${session.taskTitle}.`);
    } catch (error) { onError(error); }
    finally { setBusy(false); }
  }

  async function startNextRound() {
    if (!session || busy) return;
    setBusy(true);
    try {
      await onStartTracking(session.taskId);
      setSession({ ...session, phase: 'focus', stage: 'focus', stageStartedAt: Date.now(), stageElapsedSeconds: 0, cycle: session.cycle + 1, minimized: false });
      playSoundCue('timer');
    } catch (error) { onError(error); }
    finally { setBusy(false); }
  }

  function closeFinished() {
    setSession(undefined);
    setTask(undefined);
    onLaunchDismiss();
  }

  function saveTemplate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = templateName.trim();
    if (!name || !Number.isInteger(focusMinutes) || focusMinutes < 1 || focusMinutes > 1440 || !Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes > 240) return;
    const next = [...templates.filter((item) => !item.custom), ...templates.filter((item) => item.custom), {
      id: `custom-${globalThis.crypto.randomUUID()}`, name, focusMinutes, breakMinutes, custom: true,
    }];
    setTemplates(next);
    window.localStorage.setItem(focusTemplateStorageKey, JSON.stringify(next.filter((item) => item.custom)));
    setTemplateId(next.at(-1)!.id);
    setTemplateName('');
  }

  function deleteTemplate(template: PomodoroTemplate) {
    const next = templates.filter((item) => item.id !== template.id);
    setTemplates(next);
    window.localStorage.setItem(focusTemplateStorageKey, JSON.stringify(next.filter((item) => item.custom)));
    if (templateId === template.id) setTemplateId(defaultPomodoroTemplates[0]!.id);
  }

  if (!launchTask && !session) return null;

  if (session?.minimized) return <aside className="focus-mini-widget" aria-label="Current focus session">
    <button type="button" className="focus-mini-main" onClick={() => setSession({ ...session, minimized: false })}>
      <span className={`focus-mini-dot ${session.stage}`} aria-hidden="true" />
      <span><strong>{session.taskTitle}</strong><small>{session.phase === 'break' ? `Break · ${formatClock(currentRemaining)}` : session.phase === 'ready' ? 'Ready for another round' : session.phase === 'finished' ? 'Session finished' : `${modeOptions.find((item) => item.id === session.mode)?.label} · ${session.mode === 'count-up' || session.mode === 'flowmodoro' ? formatClock(currentElapsed) : formatClock(currentRemaining)}`}</small></span>
    </button>
    {(session.phase === 'focus' || session.phase === 'break' || session.phase === 'paused') && <button className="focus-mini-control" type="button" aria-label={session.phase === 'paused' ? 'Resume focus' : 'Pause focus'} onClick={() => void pauseOrResume()}>{session.phase === 'paused' ? '▶' : 'Ⅱ'}</button>}
    <button className="focus-mini-control" type="button" aria-label="Open focus session" onClick={() => setSession({ ...session, minimized: false })}><AppIcon name="expand" size={15} /></button>
  </aside>;

  if (!session && !launchTask) return null;
  const isLaunch = !session;
  const isBreak = session?.phase === 'break';
  const timerValue = !session ? '' : isBreak
    ? formatClock(currentRemaining)
    : session.mode === 'count-up' || session.mode === 'flowmodoro'
      ? formatClock(currentElapsed)
      : formatClock(currentRemaining);
  const stageLabel = !session ? 'Get ready' : isBreak ? 'Rest' : session.phase === 'ready' ? 'Break complete' : session.phase === 'finished' ? 'Session complete' : session.phase === 'paused' ? 'Paused' : session.stage === 'focus' ? 'Focus' : 'Rest';

  return <div className="focus-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && isLaunch) onLaunchDismiss(); }}>
    <section className={`focus-workspace${session ? ' is-running' : ' is-launch'}`} role="dialog" aria-modal="true" aria-labelledby="focus-heading">
      <header className="focus-workspace-header">
        <div><p className="eyebrow">{session ? 'FOCUS SESSION' : 'FOCUS NOW'}</p><h2 id="focus-heading">{session?.taskTitle ?? launchTask?.title}</h2></div>
        {session ? <div className="focus-heading-actions">
          <span className="focus-mode-chip">{modeOptions.find((item) => item.id === session.mode)?.label}{session.mode === 'pomodoro' ? ` · round ${session.cycle}` : ''}</span>
          <button className="icon-button" type="button" aria-label="Minimize focus session" title="Minimize to floating timer" onClick={() => setSession({ ...session, minimized: true })}><AppIcon name="chevron-down" size={17} /></button>
        </div> : <button className="icon-button" type="button" aria-label="Close focus setup" onClick={onLaunchDismiss}><AppIcon name="close" size={17} /></button>}
      </header>

      {task && <FocusTaskSteps task={task} onError={onError} />}

      {!session && launchTask && <div className="focus-setup">
        <fieldset className="focus-mode-picker"><legend>Choose a timer</legend><div className="focus-mode-options">
          {modeOptions.map((item) => <button key={item.id} type="button" className={mode === item.id ? 'selected' : ''} aria-pressed={mode === item.id} onClick={() => setMode(item.id)}><strong>{item.label}</strong><span>{item.description}</span></button>)}
        </div></fieldset>

        {mode === 'timer' && <div className="focus-duration-fields" aria-label="Countdown duration">
          <label><span>Hours</span><input aria-label="Timer hours" type="number" min="0" max="24" value={timerHours} onChange={(event) => setTimerHours(event.target.value)} /></label>
          <span aria-hidden="true">:</span>
          <label><span>Minutes</span><input aria-label="Timer minutes" type="number" min="0" max="59" value={timerMinutes} onChange={(event) => setTimerMinutes(event.target.value)} /></label>
          <span aria-hidden="true">:</span>
          <label><span>Seconds</span><input aria-label="Timer seconds" type="number" min="0" max="59" value={timerSeconds} onChange={(event) => setTimerSeconds(event.target.value)} /></label>
        </div>}

        {mode === 'pomodoro' && <div className="focus-pomodoro-settings">
          <div className="focus-template-list" role="group" aria-label="Pomodoro templates">{templates.map((item) => <div className="focus-template-entry" key={item.id}>
            <button type="button" className={templateId === item.id ? 'selected' : ''} aria-pressed={templateId === item.id} onClick={() => { setTemplateId(item.id); setFocusMinutes(item.focusMinutes); setBreakMinutes(item.breakMinutes); }}>{item.name}</button>
            {item.custom && <button className="focus-template-remove" type="button" aria-label={`Delete ${item.name} template`} onClick={() => deleteTemplate(item)}>×</button>}
          </div>)}</div>
          <div className="focus-duration-pair">
            <label><span>Focus minutes</span><input type="number" min="1" max="1440" step="1" value={focusMinutes} onChange={(event) => { setFocusMinutes(Number(event.target.value)); setTemplateId('custom'); }} /></label>
            <label><span>Break minutes</span><input type="number" min="0" max="240" step="1" value={breakMinutes} onChange={(event) => { setBreakMinutes(Number(event.target.value)); setTemplateId('custom'); }} /></label>
          </div>
          <form className="focus-save-template" onSubmit={saveTemplate}>
            <label className="sr-only" htmlFor="focus-template-name">Name this timer template</label>
            <input id="focus-template-name" value={templateName} onChange={(event) => setTemplateName(event.target.value)} placeholder="Name this timer setup" maxLength={32} />
            <button className="text-button" type="submit" disabled={!templateName.trim() || !Number.isInteger(focusMinutes) || focusMinutes < 1 || focusMinutes > 1440 || !Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes > 240}>Save template</button>
          </form>
        </div>}

        {mode === 'flowmodoro' && <p className="focus-mode-note">The timer counts up. When you take a break, rest time is calculated as focus time ÷ 5.</p>}
        {mode === 'count-up' && <p className="focus-mode-note">The timer counts up until you choose to pause or finish.</p>}

        <fieldset className="focus-ambient-picker"><legend>Ambient sound <span>Optional</span></legend><div role="group" aria-label="Choose ambient sound">{ambientOptions.map((item) => <button key={item.id} type="button" className={ambient === item.id ? 'selected' : ''} aria-pressed={ambient === item.id} onClick={() => setAmbient(item.id)}>{item.label}</button>)}</div></fieldset>
        {ambient !== 'none' && <label className="focus-volume-setting"><span>Ambient volume</span><input type="range" min="0" max="100" value={ambientVolume} onChange={(event) => setAmbientVolume(Number(event.target.value))} /></label>}
        <div className="focus-launch-footer"><span>One task. One small next step.</span><button className="button primary" type="button" disabled={busy} onClick={() => void startFocus()}>{busy ? 'Starting…' : 'Start focus'} <AppIcon name="arrow-right" size={15} /></button></div>
      </div>}

      {session && <div className="focus-active-body">
        <section className={`focus-clock-pane${isBreak ? ' is-break' : ''}`} aria-live="polite">
          <p>{stageLabel}</p>
          <div className="focus-clock-value">{timerValue}</div>
          <span>{session.mode === 'flowmodoro' && isBreak ? `Suggested rest · ${formatClock(session.focusDurationSeconds)} ÷ 5` : session.mode === 'pomodoro' ? `${formatClock(session.focusDurationSeconds)} focus · ${formatClock(session.breakDurationSeconds)} rest` : modeOptions.find((item) => item.id === session.mode)?.label}</span>
        </section>
        {session.ambient !== 'none' && <div className="focus-ambient-now"><span aria-hidden="true">♫</span><span>{ambientOptions.find((item) => item.id === session.ambient)?.label} ambience</span><label className="sr-only" htmlFor="focus-active-volume">Ambient volume</label><input id="focus-active-volume" aria-label="Ambient volume" type="range" min="0" max="100" value={ambientVolume} onChange={(event) => setAmbientVolume(Number(event.target.value))} /></div>}
        <div className="focus-session-actions">
          {session.phase === 'focus' && <>
            <button className="button" type="button" disabled={busy} onClick={() => void pauseOrResume()}>Pause</button>
            {session.mode === 'flowmodoro' && <button className="button primary" type="button" disabled={busy} onClick={() => void takeFlowBreak()}>Take break</button>}
            <button className="text-button" type="button" disabled={busy} onClick={() => void stopSession()}>Finish for now</button>
          </>}
          {session.phase === 'break' && <>
            <button className="button" type="button" disabled={busy} onClick={() => void pauseOrResume()}>Pause break</button>
            <button className="button primary" type="button" disabled={busy} onClick={() => void finishBreak(session)}>Skip break</button>
            <button className="text-button" type="button" disabled={busy} onClick={() => void stopSession()}>Finish for now</button>
          </>}
          {session.phase === 'paused' && <>
            <button className="button primary" type="button" disabled={busy} onClick={() => void pauseOrResume()}>Resume {session.stage}</button>
            {session.mode === 'flowmodoro' && session.stage === 'focus' && <button className="button" type="button" disabled={busy} onClick={() => void takeFlowBreak()}>Take break</button>}
            <button className="text-button" type="button" disabled={busy} onClick={() => void stopSession()}>Finish for now</button>
          </>}
          {session.phase === 'ready' && <>
            <button className="button primary" type="button" disabled={busy} onClick={() => void startNextRound()}>Start next focus</button>
            <button className="text-button" type="button" onClick={closeFinished}>Finish for now</button>
          </>}
          {session.phase === 'finished' && <>
            <p className="focus-finished-copy">You showed up for {formatClock(session.stageElapsedSeconds)}. That counts.</p>
            <button className="button primary" type="button" onClick={closeFinished}>Back to Plan</button>
          </>}
        </div>
      </div>}
    </section>
  </div>;
}
