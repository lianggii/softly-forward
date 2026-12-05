export type FocusMode = 'timer' | 'pomodoro' | 'flowmodoro' | 'count-up';
export type FocusPhase = 'focus' | 'break' | 'paused' | 'ready' | 'finished';
export type FocusStage = 'focus' | 'break';
export type AmbientSound = 'none' | 'rain' | 'forest' | 'cafe';

export type FocusSession = {
  taskId: string;
  taskTitle: string;
  mode: FocusMode;
  phase: FocusPhase;
  stage: FocusStage;
  stageStartedAt?: number;
  stageElapsedSeconds: number;
  focusDurationSeconds: number;
  breakDurationSeconds: number;
  cycle: number;
  ambient: AmbientSound;
  minimized: boolean;
};

export type PomodoroTemplate = { id: string; name: string; focusMinutes: number; breakMinutes: number; custom?: boolean };

export const focusSessionStorageKey = 'softly-forward-focus-session';
export const focusTemplateStorageKey = 'softly-forward-focus-templates';

export const defaultPomodoroTemplates: PomodoroTemplate[] = [
  { id: 'classic-25-5', name: '25 / 5', focusMinutes: 25, breakMinutes: 5 },
  { id: 'gentle-35-5', name: '35 / 5', focusMinutes: 35, breakMinutes: 5 },
  { id: 'deep-50-10', name: '50 / 10', focusMinutes: 50, breakMinutes: 10 },
];

export function readFocusSession(storage: Pick<Storage, 'getItem'> = window.localStorage): FocusSession | undefined {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(focusSessionStorageKey) ?? 'null');
    if (!parsed || typeof parsed !== 'object') return undefined;
    const value = parsed as Partial<FocusSession>;
    if (typeof value.taskId !== 'string' || typeof value.taskTitle !== 'string') return undefined;
    if (!['timer', 'pomodoro', 'flowmodoro', 'count-up'].includes(value.mode ?? '')) return undefined;
    if (!['focus', 'break', 'paused', 'ready', 'finished'].includes(value.phase ?? '')) return undefined;
    if (!['focus', 'break'].includes(value.stage ?? '')) return undefined;
    if (!Number.isFinite(value.stageElapsedSeconds) || !Number.isFinite(value.focusDurationSeconds) || !Number.isFinite(value.breakDurationSeconds)) return undefined;
    if (!Number.isInteger(value.cycle) || !Number.isFinite(value.stageStartedAt ?? 0)) return undefined;
    return {
      taskId: value.taskId,
      taskTitle: value.taskTitle,
      mode: value.mode as FocusMode,
      phase: value.phase as FocusPhase,
      stage: value.stage as FocusStage,
      stageStartedAt: value.stageStartedAt,
      stageElapsedSeconds: Math.max(0, Math.floor(value.stageElapsedSeconds!)),
      focusDurationSeconds: Math.max(0, Math.floor(value.focusDurationSeconds!)),
      breakDurationSeconds: Math.max(0, Math.floor(value.breakDurationSeconds!)),
      cycle: Math.max(1, Math.floor(value.cycle!)),
      ambient: ['none', 'rain', 'forest', 'cafe'].includes(value.ambient ?? '') ? value.ambient as AmbientSound : 'none',
      minimized: Boolean(value.minimized),
    };
  } catch { return undefined; }
}

export function elapsedSeconds(session: FocusSession, now = Date.now()): number {
  const running = session.phase === session.stage && session.stageStartedAt !== undefined
    ? Math.max(0, Math.floor((now - session.stageStartedAt) / 1000))
    : 0;
  return Math.max(0, session.stageElapsedSeconds + running);
}

export function remainingSeconds(session: FocusSession, now = Date.now()): number {
  const duration = session.stage === 'focus' ? session.focusDurationSeconds : session.breakDurationSeconds;
  return Math.max(0, duration - elapsedSeconds(session, now));
}

export function isOpenEndedFocusStage(session: FocusSession): boolean {
  return session.mode === 'count-up' || (session.mode === 'flowmodoro' && session.stage === 'focus');
}

export function flowmodoroBreakSeconds(focusSeconds: number): number {
  return Math.max(1, Math.floor(Math.max(0, focusSeconds) / 5));
}

export function formatClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return hours
    ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
}

export function readPomodoroTemplates(storage: Pick<Storage, 'getItem'> = window.localStorage): PomodoroTemplate[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(focusTemplateStorageKey) ?? '[]');
    if (!Array.isArray(value)) return defaultPomodoroTemplates;
    const custom = value.filter((item): item is PomodoroTemplate => Boolean(item)
      && typeof item === 'object'
      && typeof item.id === 'string'
      && typeof item.name === 'string'
      && Number.isInteger(item.focusMinutes)
      && item.focusMinutes >= 1 && item.focusMinutes <= 1440
      && Number.isInteger(item.breakMinutes)
      && item.breakMinutes >= 0 && item.breakMinutes <= 240).map((item) => ({ ...item, custom: true }));
    return [...defaultPomodoroTemplates, ...custom];
  } catch { return defaultPomodoroTemplates; }
}
