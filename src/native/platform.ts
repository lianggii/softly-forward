import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  channels,
  createChannel,
  Importance,
  isPermissionGranted,
  requestPermission,
  sendNotification,
  Visibility,
} from '@tauri-apps/plugin-notification';
import { isAndroidApp, notificationSoundResource, playSoundCue, type SoundCue } from '../ui/soundCues';

export type AppNotificationPermission = NotificationPermission | 'unsupported';

export const reminderSettingsChangedEvent = 'softly-forward:reminder-settings-changed';

const preparedNotificationChannels = new Set<string>();

async function ensureAndroidSoundChannel(soundResource: string): Promise<string> {
  const id = `softly-forward-${soundResource}`;
  if (preparedNotificationChannels.has(id)) return id;
  const existing = await channels();
  if (!existing.some((channel) => channel.id === id)) {
    await createChannel({
      id,
      name: 'Softly Forward alerts',
      description: 'Task, habit, timer, and reminder sounds',
      importance: Importance.Default,
      visibility: Visibility.Private,
      sound: soundResource,
    });
  }
  preparedNotificationChannels.add(id);
  return id;
}

export function refreshAppReminders(): void {
  window.dispatchEvent(new Event(reminderSettingsChangedEvent));
}

export function isNativeApp(): boolean {
  return isTauri();
}

export async function readLocalWorkflowProfile(): Promise<string | null> {
  if (!isNativeApp()) return null;
  return invoke<string | null>('read_local_workflow_profile');
}

export async function saveLocalWorkflowProfileReport(report: string): Promise<void> {
  if (!isNativeApp()) return;
  await invoke('save_local_workflow_profile_report', { contents: report });
}

export async function getAppNotificationPermission(): Promise<AppNotificationPermission> {
  if (!isNativeApp()) {
    return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
  }
  return await isPermissionGranted() ? 'granted' : 'default';
}

export async function requestAppNotificationPermission(): Promise<AppNotificationPermission> {
  if (!isNativeApp()) {
    if (typeof Notification === 'undefined') return 'unsupported';
    return Notification.requestPermission();
  }
  if (await isPermissionGranted()) return 'granted';
  const permission = await requestPermission();
  return permission === 'granted' ? 'granted' : permission === 'denied' ? 'denied' : 'default';
}

export async function showAppNotification(title: string, body: string, tag?: string, cue: SoundCue = 'reminder'): Promise<void> {
  if (isNativeApp()) {
    const sound = await notificationSoundResource(cue);
    if (isAndroidApp()) {
      const channelId = await ensureAndroidSoundChannel(sound ?? 'silent');
      await sendNotification({ title, body, channelId });
    } else {
      await sendNotification({ title, body, ...(sound ? { sound } : {}) });
    }
    return;
  }
  if (!isAndroidApp()) playSoundCue(cue);
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    new Notification(title, { body, ...(tag ? { tag } : {}) });
  }
}
