import { isTauri } from '@tauri-apps/api/core';
import { resolveResource } from '@tauri-apps/api/path';

export type SoundCue = 'task' | 'habit' | 'routine' | 'timer' | 'reminder';
export type SoundChoice = 'soft-bell' | 'bright-chime' | 'warm-wood';

export type SoundSettings = {
  enabled: boolean;
  choice: SoundChoice;
  volume: number;
  cues: Record<SoundCue, boolean>;
};

export const soundSettingsKey = 'softly-forward-sound-settings';
export const soundChoices: Array<{ id: SoundChoice; label: string; description: string }> = [
  { id: 'soft-bell', label: 'Soft bell', description: 'A low, gentle bell with a short natural ring' },
  { id: 'bright-chime', label: 'Bright chime', description: 'A clear chime phrase, trimmed to stay brief' },
  { id: 'warm-wood', label: 'Warm wood', description: 'A quiet wooden tap with a soft finish' },
];

export const defaultSoundSettings: SoundSettings = {
  enabled: true,
  choice: 'soft-bell',
  volume: 55,
  cues: { task: true, habit: true, routine: true, timer: true, reminder: true },
};

export function readSoundSettings(storage: Pick<Storage, 'getItem'> = window.localStorage): SoundSettings {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(soundSettingsKey) ?? 'null');
    if (!parsed || typeof parsed !== 'object') return defaultSoundSettings;
    const value = parsed as Partial<SoundSettings>;
    return {
      enabled: value.enabled !== false,
      choice: soundChoices.some(({ id }) => id === value.choice) ? value.choice! : defaultSoundSettings.choice,
      volume: Number.isFinite(value.volume) ? Math.min(100, Math.max(0, Math.round(value.volume!))) : defaultSoundSettings.volume,
      cues: {
        task: value.cues?.task !== false,
        habit: value.cues?.habit !== false,
        routine: value.cues?.routine !== false,
        timer: value.cues?.timer !== false,
        reminder: value.cues?.reminder !== false,
      },
    };
  } catch { return defaultSoundSettings; }
}

export function saveSoundSettings(settings: SoundSettings, storage: Pick<Storage, 'setItem'> = window.localStorage): void {
  storage.setItem(soundSettingsKey, JSON.stringify(settings));
  window.dispatchEvent(new Event('softly-forward:sound-settings-changed'));
}

export function playSoundCue(cue: SoundCue, choice = readSoundSettings().choice, volume = readSoundSettings().volume): void {
  const settings = readSoundSettings();
  if (typeof Audio === 'undefined' || !settings.enabled || !settings.cues[cue] || volume <= 0) return;
  const audio = new Audio(`/sounds/${choice}.wav`);
  audio.volume = Math.min(1, Math.max(0, volume / 100));
  void audio.play().catch(() => undefined);
}

export function playSelectedSoundPreview(choice: SoundChoice, volume = readSoundSettings().volume): void {
  if (typeof Audio === 'undefined') return;
  const audio = new Audio(`/sounds/${choice}.wav`);
  audio.volume = Math.min(1, Math.max(0, volume / 100));
  void audio.play().catch(() => undefined);
}

export function isAndroidApp(): boolean {
  return isTauri() && /Android/i.test(navigator.userAgent);
}

export async function notificationSoundResource(cue: SoundCue): Promise<string | undefined> {
  const settings = readSoundSettings();
  const selected = settings.enabled && settings.cues[cue] ? settings.choice : 'silent';
  if (isAndroidApp()) return selected.replaceAll('-', '_');
  return resolveResource(`sounds/${selected}.wav`).catch(() => undefined);
}
