import { describe, expect, it } from 'vitest';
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
  type FocusSession,
} from './focusModel';

function memoryStorage(values: Record<string, string> = {}): Storage {
  return {
    getItem: (key) => values[key] ?? null,
    setItem: (key, value) => { values[key] = value; },
    removeItem: (key) => { delete values[key]; },
    clear: () => { for (const key of Object.keys(values)) delete values[key]; },
    key: () => null,
    get length() { return Object.keys(values).length; },
  };
}

const session: FocusSession = {
  taskId: 'task-1', taskTitle: 'Write a paragraph', mode: 'timer', phase: 'focus', stage: 'focus',
  stageStartedAt: 10_000, stageElapsedSeconds: 0, focusDurationSeconds: 90, breakDurationSeconds: 0,
  cycle: 1, ambient: 'rain', minimized: false,
};

describe('focus timer model', () => {
  it('counts elapsed and remaining time from a stable start timestamp', () => {
    expect(elapsedSeconds(session, 35_000)).toBe(25);
    expect(remainingSeconds(session, 35_000)).toBe(65);
    expect(remainingSeconds(session, 120_000)).toBe(0);
  });

  it('calculates Flowmodoro rest as one fifth of the work time', () => {
    expect(flowmodoroBreakSeconds(25 * 60)).toBe(5 * 60);
    expect(flowmodoroBreakSeconds(35 * 60)).toBe(7 * 60);
    expect(flowmodoroBreakSeconds(0)).toBe(1);
  });

  it('keeps Flowmodoro focus open-ended while still counting down its rest phase', () => {
    expect(isOpenEndedFocusStage({ ...session, mode: 'flowmodoro', focusDurationSeconds: 0 })).toBe(true);
    expect(isOpenEndedFocusStage({ ...session, mode: 'flowmodoro', stage: 'break' })).toBe(false);
    expect(isOpenEndedFocusStage({ ...session, mode: 'count-up' })).toBe(true);
    expect(isOpenEndedFocusStage({ ...session, mode: 'pomodoro' })).toBe(false);
  });

  it('formats minute, hour, and second durations without overflowing', () => {
    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(65)).toBe('01:05');
    expect(formatClock(3_661)).toBe('01:01:01');
  });

  it('restores a valid session and ignores malformed data', () => {
    const storage = memoryStorage({ [focusSessionStorageKey]: JSON.stringify(session) });
    expect(readFocusSession(storage)).toMatchObject({ taskId: 'task-1', mode: 'timer', ambient: 'rain' });
    storage.setItem(focusSessionStorageKey, '{bad json');
    expect(readFocusSession(storage)).toBeUndefined();
  });

  it('provides the requested Pomodoro presets and retains only valid custom templates', () => {
    expect(defaultPomodoroTemplates.map(({ focusMinutes, breakMinutes }) => [focusMinutes, breakMinutes])).toEqual([[25, 5], [35, 5], [50, 10]]);
    const storage = memoryStorage({ [focusTemplateStorageKey]: JSON.stringify([
      { id: 'custom-1', name: 'Gentle start', focusMinutes: 15, breakMinutes: 3 },
      { id: 'invalid', name: 'Too long', focusMinutes: 2000, breakMinutes: 3 },
    ]) });
    expect(readPomodoroTemplates(storage).map(({ name }) => name)).toEqual(['25 / 5', '35 / 5', '50 / 10', 'Gentle start']);
  });
});
