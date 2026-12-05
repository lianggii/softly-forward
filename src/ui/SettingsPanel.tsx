import { useEffect, useState, type CSSProperties } from 'react';
import {
  getAppNotificationPermission,
  reminderSettingsChangedEvent,
  requestAppNotificationPermission,
} from '../native/platform';
import { paletteOptions, type AppearanceSettings, type PaletteId } from './appearance';
import { TimeSelect } from './TimeSelect';
import { playSelectedSoundPreview, readSoundSettings, saveSoundSettings, soundChoices, type SoundCue, type SoundSettings } from './soundCues';
import {
  cloudSyncStatusEvent,
  getCloudSyncStatus,
  getSyncAccount,
  isFirebaseConfigured,
  signInWithGoogle,
  signOutFromSync,
  subscribeToSyncAccount,
  syncNow,
  type CloudSyncStatus,
  type SyncAccount,
} from '../data/firebaseSync';

type Props = {
  appearance: AppearanceSettings;
  onAppearanceChange: (settings: AppearanceSettings) => void;
  androidPhoneUX: boolean;
  androidBlurEnabled: boolean;
  onAndroidBlurChange: (enabled: boolean) => void;
  motionPreference: 'system' | 'reduced';
  onMotionPreferenceChange: (preference: 'system' | 'reduced') => void;
  onOpenBackups: () => void;
  onResetSidebarLayout: () => void;
  onError: (error: unknown) => void;
  onNotice: (message: string) => void;
};

function PaletteChoice({
  scheme,
  value,
  selected,
  onSelect,
}: {
  scheme: 'light' | 'dark';
  value: typeof paletteOptions[number];
  selected: boolean;
  onSelect: () => void;
}) {
  const color = scheme === 'light' ? value.light : value.dark;
  return <button className={`palette-choice ${selected ? 'selected' : ''}`} type="button" aria-pressed={selected} onClick={onSelect}>
    <span className="palette-preview" aria-hidden="true" style={{ '--swatch': color } as CSSProperties}><i /><i /><i /></span>
    <span>{value.name}</span>
  </button>;
}

export function SettingsPanel({ appearance, onAppearanceChange, androidPhoneUX, androidBlurEnabled, onAndroidBlurChange, motionPreference, onMotionPreferenceChange, onOpenBackups, onResetSidebarLayout, onError, onNotice }: Props) {
  const [bedtime, setBedtime] = useState(() => window.localStorage.getItem('softly-forward-bedtime') ?? '22:00');
  const [remindersEnabled, setRemindersEnabled] = useState(() => window.localStorage.getItem('softly-forward-reminders-enabled') === 'true');
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>('default');
  const [soundSettings, setSoundSettings] = useState<SoundSettings>(() => readSoundSettings());
  const [syncAccount, setSyncAccount] = useState<SyncAccount | null>(() => getSyncAccount());
  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus>(() => getCloudSyncStatus());
  const [syncBusy, setSyncBusy] = useState(false);

  useEffect(() => {
    let current = true;
    void getAppNotificationPermission().then((value) => { if (current) setPermission(value); }).catch(onError);
    return () => { current = false; };
  }, [onError]);

  useEffect(() => {
    const unsubscribe = subscribeToSyncAccount(setSyncAccount);
    const updateSyncStatus = (event: Event) => setSyncStatus((event as CustomEvent<CloudSyncStatus>).detail);
    window.addEventListener(cloudSyncStatusEvent, updateSyncStatus);
    return () => {
      unsubscribe();
      window.removeEventListener(cloudSyncStatusEvent, updateSyncStatus);
    };
  }, []);

  function updateAppearance(changes: Partial<AppearanceSettings>) {
    onAppearanceChange({ ...appearance, ...changes });
    onNotice('Appearance settings saved.');
  }

  function updateSounds(changes: Partial<SoundSettings>) {
    const next = { ...soundSettings, ...changes, cues: { ...soundSettings.cues, ...changes.cues } };
    setSoundSettings(next);
    saveSoundSettings(next);
  }

  function updateBedtime(value: string) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return;
    setBedtime(value);
    window.localStorage.setItem('softly-forward-bedtime', value);
    window.dispatchEvent(new Event(reminderSettingsChangedEvent));
    onNotice('Finish Day time saved.');
  }

  async function enableReminders() {
    try {
      const nextPermission = await requestAppNotificationPermission();
      setPermission(nextPermission);
      if (nextPermission === 'granted') {
        window.localStorage.setItem('softly-forward-reminders-enabled', 'true');
        setRemindersEnabled(true);
        window.dispatchEvent(new Event(reminderSettingsChangedEvent));
        onNotice(androidPhoneUX ? 'Device reminders are enabled.' : 'Desktop reminders are enabled.');
      } else {
        onNotice('Notification permission was not granted. You can change it in system settings.');
      }
    } catch (error) { onError(error); }
  }

  function disableReminders() {
    window.localStorage.setItem('softly-forward-reminders-enabled', 'false');
    setRemindersEnabled(false);
    window.dispatchEvent(new Event(reminderSettingsChangedEvent));
    onNotice(androidPhoneUX ? 'Device reminders are turned off.' : 'Desktop reminders are turned off.');
  }

  async function connectGoogleAccount() {
    setSyncBusy(true);
    try {
      await signInWithGoogle();
      onNotice('Google account connected. Softly Forward will sync your workspace.');
    } catch (error) { onError(error); }
    finally { setSyncBusy(false); }
  }

  async function syncWorkspace() {
    setSyncBusy(true);
    try {
      await syncNow();
      onNotice('Workspace sync finished.');
    } catch (error) { onError(error); }
    finally { setSyncBusy(false); }
  }

  async function disconnectGoogleAccount() {
    setSyncBusy(true);
    try {
      await signOutFromSync();
      onNotice('Signed out. Your local data stays on this device.');
    } catch (error) { onError(error); }
    finally { setSyncBusy(false); }
  }

  return <section className="content-section settings-section" aria-labelledby="settings-heading">
    <div className="section-heading"><div><p className="eyebrow">Make Softly Forward yours</p><h2 id="settings-heading">Settings</h2></div></div>
    <p className="section-intro">Preferences stay on this device and can be changed any time.</p>

    <section className="settings-card" aria-labelledby="sound-settings-heading">
      <div className="settings-card-heading"><div><h3 id="sound-settings-heading">Sounds</h3><p>Short, gentle recordings help mark progress. They are on by default and can be changed whenever you want.</p></div>
        <label className="settings-switch"><input type="checkbox" checked={soundSettings.enabled} onChange={(event) => updateSounds({ enabled: event.target.checked })} /><span>{soundSettings.enabled ? 'On' : 'Off'}</span><span className="sr-only">Enable app sounds</span></label>
      </div>
      <div className="settings-field">
        <span className="settings-label">Cue sound</span>
        <div className="sound-choice-list" role="group" aria-label="Choose app sound">
          {soundChoices.map((choice) => <button key={choice.id} type="button" className={`sound-choice${soundSettings.choice === choice.id ? ' selected' : ''}`} aria-pressed={soundSettings.choice === choice.id} onClick={() => updateSounds({ choice: choice.id })}>
            <span><strong>{choice.label}</strong><small>{choice.description}</small></span><span className="sound-choice-check" aria-hidden="true">{soundSettings.choice === choice.id ? '✓' : ''}</span>
          </button>)}
        </div>
        <div className="sound-preview-row"><label className="settings-range-field"><span>Volume</span><input type="range" min="0" max="100" value={soundSettings.volume} onChange={(event) => updateSounds({ volume: Number(event.target.value) })} /><output>{soundSettings.volume}%</output></label>
          <button className="button" type="button" disabled={!soundSettings.enabled || soundSettings.volume === 0} onClick={() => playSelectedSoundPreview(soundSettings.choice, soundSettings.volume)}>Preview</button>
        </div>
      </div>
      <div className="settings-field">
        <span className="settings-label">Play a cue for</span>
        <div className="sound-cue-toggles">
          {([
            ['task', 'Task completed'], ['habit', 'Habit logged'], ['routine', 'Routine completed'], ['timer', 'Focus timer'], ['reminder', 'Reminders'],
          ] as Array<[SoundCue, string]>).map(([cue, label]) => <label key={cue}><input type="checkbox" checked={soundSettings.cues[cue]} disabled={!soundSettings.enabled} onChange={(event) => updateSounds({ cues: { [cue]: event.target.checked } as SoundSettings['cues'] })} /><span>{label}</span></label>)}
        </div>
        <p className="settings-hint">The installed desktop and Android apps use this sound for notifications. Browser notifications follow your device’s sound settings.</p>
      </div>
    </section>

    <section className="settings-card" aria-labelledby="appearance-heading">
      <div className="settings-card-heading"><div><h3 id="appearance-heading">Appearance</h3><p>Choose how Softly Forward follows your system and which colors it uses.</p></div></div>
      <div className="settings-field">
        <span className="settings-label">Theme behavior</span>
        <div className="segmented-control" role="group" aria-label="Theme behavior">
          <button type="button" className={appearance.mode === 'system' ? 'selected' : ''} aria-pressed={appearance.mode === 'system'} onClick={() => updateAppearance({ mode: 'system' })}>Follow system</button>
          <button type="button" className={appearance.mode === 'custom' ? 'selected' : ''} aria-pressed={appearance.mode === 'custom'} onClick={() => updateAppearance({ mode: 'custom' })}>Custom</button>
        </div>
      </div>

      {appearance.mode === 'custom' && <div className="settings-field">
        <span className="settings-label">Custom theme</span>
        <div className="theme-options" role="group" aria-label="Custom theme">
          {(['light', 'dark', 'dracula'] as const).map((theme) => <button key={theme} type="button" className={`theme-option theme-option-${theme} ${appearance.customTheme === theme ? 'selected' : ''}`} aria-pressed={appearance.customTheme === theme} onClick={() => updateAppearance({ customTheme: theme })}>
            <span className="theme-preview" aria-hidden="true"><i /><i /><i /></span><span>{theme === 'dracula' ? 'Dracula' : theme === 'light' ? 'Light mode' : 'Dark mode'}</span>
          </button>)}
        </div>
      </div>}

      {appearance.mode === 'system' && <p className="settings-hint">Softly Forward will switch between light and dark with your system. Choose a palette for each appearance below.</p>}
      {appearance.customTheme !== 'dracula' && <>
        <div className="settings-field">
          <span className="settings-label">Light palette</span>
          <div className="palette-options" role="group" aria-label="Light color palette">
            {paletteOptions.map((palette) => <PaletteChoice key={palette.id} scheme="light" value={palette} selected={appearance.lightPalette === palette.id} onSelect={() => updateAppearance({ lightPalette: palette.id as PaletteId })} />)}
          </div>
        </div>
        <div className="settings-field">
          <span className="settings-label">Dark palette</span>
          <div className="palette-options" role="group" aria-label="Dark color palette">
            {paletteOptions.map((palette) => <PaletteChoice key={palette.id} scheme="dark" value={palette} selected={appearance.darkPalette === palette.id} onSelect={() => updateAppearance({ darkPalette: palette.id as PaletteId })} />)}
          </div>
        </div>
      </>}
      {appearance.customTheme === 'dracula' && <p className="settings-hint">Dracula uses its own fixed color palette.</p>}
    </section>

    {androidPhoneUX && <section className="settings-card android-effects-card" aria-labelledby="android-effects-heading">
      <div className="settings-card-heading">
        <div><h3 id="android-effects-heading">Soft background blur</h3><p>A little depth behind navigation and open panels.</p></div>
        <label className="settings-switch"><input type="checkbox" aria-label="Soft background blur" checked={androidBlurEnabled} onChange={(event) => onAndroidBlurChange(event.target.checked)} /><span>{androidBlurEnabled ? 'On' : 'Off'}</span></label>
      </div>
      <p className="settings-hint">A subtle blur sits behind the top bar, bottom tabs, navigation, and menus. It leaves task cards crisp. Turn it off if your phone feels slower.</p>
    </section>}

    <section className="settings-card" aria-labelledby="schedule-settings-heading">
      <div className="settings-card-heading"><div><h3 id="schedule-settings-heading">Reminders and Finish Day</h3><p>{androidPhoneUX ? 'Device reminders run while Softly Forward is open. The finish time controls the daily reminder.' : 'Desktop reminders work while Softly Forward is open. The finish time controls the daily reminder.'}</p></div></div>
      <div className="settings-row">
        <div><strong>{androidPhoneUX ? 'Device notifications' : 'Desktop notifications'}</strong><p className="settings-hint">Permission: {permission === 'unsupported' ? 'not available' : permission}</p></div>
        {remindersEnabled
          ? <button className="button" type="button" onClick={disableReminders}>Turn off</button>
          : <button className="button primary" type="button" onClick={() => void enableReminders()} disabled={permission === 'denied'}>{permission === 'denied' ? 'Allow in system settings' : androidPhoneUX ? 'Enable device reminders' : 'Enable reminders'}</button>}
      </div>
      <label className="settings-field settings-time-field"><span className="settings-label">Finish Day reminder</span><TimeSelect label="Finish Day reminder" value={bedtime} onChange={updateBedtime} required /></label>
    </section>

    <section className="settings-card" aria-labelledby="accessibility-settings-heading">
      <div className="settings-card-heading"><div><h3 id="accessibility-settings-heading">Motion and accessibility</h3><p>Keep transitions comfortable across every page.</p></div></div>
      <div className="settings-field">
        <span className="settings-label">Motion</span>
        <div className="segmented-control" role="group" aria-label="Motion preference">
          <button type="button" className={motionPreference === 'system' ? 'selected' : ''} aria-pressed={motionPreference === 'system'} onClick={() => { onMotionPreferenceChange('system'); onNotice('Motion preference follows your device setting.'); }}>Follow device</button>
          <button type="button" className={motionPreference === 'reduced' ? 'selected' : ''} aria-pressed={motionPreference === 'reduced'} onClick={() => { onMotionPreferenceChange('reduced'); onNotice('Reduced motion is enabled.'); }}>Reduce motion</button>
        </div>
        <p className="settings-hint">Reduced motion turns off page transitions and most interface movement.</p>
      </div>
    </section>

    <section className="settings-card" aria-labelledby="workspace-settings-heading">
      <div className="settings-card-heading"><div><h3 id="workspace-settings-heading">Workspace</h3><p>Sidebar sizes are saved automatically when you drag their edge.</p></div></div>
      <div className="settings-row settings-action-row">
        <div><strong>Sidebar sizes</strong><p className="settings-hint">Restore the default width on Plan and Habits, Notes, and Journal.</p></div>
        <button className="button" type="button" onClick={() => { onResetSidebarLayout(); onNotice('Sidebar widths restored to their defaults.'); }}>Reset widths</button>
      </div>
    </section>

    <section className="settings-card" aria-labelledby="sync-settings-heading">
      <div className="settings-card-heading"><div><h3 id="sync-settings-heading">Sync across devices</h3><p>Keep your workspace on this device and sync it with your Google account when online.</p></div></div>
      {!isFirebaseConfigured()
        ? <div className="sync-setup-message"><span className="sync-status-dot" aria-hidden="true" /><div><strong>Firebase setup is not connected yet</strong><p className="settings-hint">Your data remains local. Add the Firebase project settings to this build before connecting a Google account.</p></div></div>
        : syncAccount
          ? <>
            <div className="sync-account-row"><div><strong>{syncAccount.displayName}</strong><p className="settings-hint">{syncAccount.email || 'Google account'}</p></div><span className={`sync-status-indicator sync-status-${syncStatus.phase}`}><i aria-hidden="true" />{syncStatus.message}</span></div>
            {syncStatus.lastSyncedAt && <p className="settings-hint">Last synced at {new Date(syncStatus.lastSyncedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}{syncStatus.conflicts ? ` · ${syncStatus.conflicts} note conflict saved as a copy` : ''}</p>}
            <div className="sync-action-row"><button className="button primary" type="button" onClick={() => void syncWorkspace()} disabled={syncBusy || syncStatus.phase === 'syncing'}>{syncBusy || syncStatus.phase === 'syncing' ? 'Syncing…' : 'Sync now'}</button><button className="text-button" type="button" onClick={() => void disconnectGoogleAccount()} disabled={syncBusy}>Sign out</button></div>
          </>
          : <div className="sync-connect-row"><p className="settings-hint">Your notes, tasks, agenda, and routines remain local until you choose to connect. Device permissions and sound settings stay on this device.</p><button className="button primary" type="button" onClick={() => void connectGoogleAccount()} disabled={syncBusy}>{syncBusy ? 'Connecting…' : 'Continue with Google'}</button></div>}
    </section>

    <section className="settings-card" aria-labelledby="data-settings-heading">
      <div className="settings-card-heading"><div><h3 id="data-settings-heading">Data and privacy</h3><p>Your workspace stays local unless you connect sync. Backups are created only when you export them.</p></div></div>
      <div className="settings-row settings-action-row">
        <div><strong>Backup and restore</strong><p className="settings-hint">Save a copy before moving to another device or browser.</p></div>
        <button className="button primary" type="button" onClick={onOpenBackups}>Open backups</button>
      </div>
    </section>
  </section>;
}
