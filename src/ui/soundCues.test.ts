import { describe, expect, it } from 'vitest';
import { defaultSoundSettings, readSoundSettings, soundSettingsKey, soundChoices } from './soundCues';

function memoryStorage(value?: string): Storage {
  return {
    getItem: () => value ?? null,
    setItem: () => undefined,
    removeItem: () => undefined,
    clear: () => undefined,
    key: () => null,
    length: value ? 1 : 0,
  };
}

describe('sound cue preferences', () => {
  it('starts with all five cue types active and offers three selectable sounds', () => {
    expect(defaultSoundSettings.enabled).toBe(true);
    expect(Object.values(defaultSoundSettings.cues)).toEqual([true, true, true, true, true]);
    expect(soundChoices).toHaveLength(3);
  });

  it('loads saved choices and bounds volume to a usable range', () => {
    const storage = memoryStorage(JSON.stringify({
      enabled: false, choice: 'warm-wood', volume: 140,
      cues: { task: false, reminder: true },
    }));
    expect(readSoundSettings(storage)).toEqual({
      enabled: false, choice: 'warm-wood', volume: 100,
      cues: { task: false, habit: true, routine: true, timer: true, reminder: true },
    });
  });

  it('falls back to defaults for invalid saved data', () => {
    expect(readSoundSettings(memoryStorage('not json'))).toEqual(defaultSoundSettings);
    expect(soundSettingsKey).toContain('sound-settings');
  });
});
