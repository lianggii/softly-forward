import { isTauri } from '@tauri-apps/api/core';
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from '@tauri-apps/plugin-notification';

export type FlowNotificationPermission = NotificationPermission | 'unsupported';

export const reminderSettingsChangedEvent = 'flow:reminder-settings-changed';

export function refreshFlowReminders(): void {
  window.dispatchEvent(new Event(reminderSettingsChangedEvent));
}

export function isNativeDesktop(): boolean {
  return isTauri();
}

export async function getFlowNotificationPermission(): Promise<FlowNotificationPermission> {
  if (!isNativeDesktop()) {
    return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
  }
  return await isPermissionGranted() ? 'granted' : 'default';
}

export async function requestFlowNotificationPermission(): Promise<FlowNotificationPermission> {
  if (!isNativeDesktop()) {
    if (typeof Notification === 'undefined') return 'unsupported';
    return Notification.requestPermission();
  }
  if (await isPermissionGranted()) return 'granted';
  const permission = await requestPermission();
  return permission === 'granted' ? 'granted' : permission === 'denied' ? 'denied' : 'default';
}

export async function showFlowNotification(title: string, body: string, tag?: string): Promise<void> {
  if (isNativeDesktop()) {
    await sendNotification({ title, body });
    return;
  }
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    new Notification(title, { body, ...(tag ? { tag } : {}) });
  }
}
