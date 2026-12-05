import type { Auth, User } from 'firebase/auth';
import type { DocumentData, Firestore, QueryDocumentSnapshot } from 'firebase/firestore';
import type { ZodTypeAny } from 'zod';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { entitySchemas, type EntityByStore, type StoreName } from './domain';
import { localDatabaseChangedEvent, openDatabase, storeNames, type SyncStateRecord } from './database';
import { exportBackupData } from './backup';

const syncAccountChangedEvent = 'softly-forward:sync-account-changed';
const syncAccountStorageKey = 'softly-forward-sync-owner';
export const cloudSyncStatusEvent = 'softly-forward:cloud-sync-status';
export const cloudSyncDataAppliedEvent = 'softly-forward:cloud-sync-data-applied';

export type CloudSyncStatus = {
  phase: 'not-configured' | 'signed-out' | 'waiting' | 'syncing' | 'synced' | 'offline' | 'error';
  message: string;
  lastSyncedAt?: string;
  uploaded?: number;
  downloaded?: number;
  conflicts?: number;
};

export type SyncAccount = { uid: string; email: string; displayName: string };

type FirebaseConfig = {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
};

type CloudRecord = {
  id: string;
  store: StoreName;
  updatedAt: string;
  deleted: boolean;
  data?: unknown;
};

type LiveRecord = CloudRecord & { deleted: false; data: EntityByStore[StoreName] };

const firebaseConfig: FirebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY ?? '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ?? '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID ?? '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID ?? '',
};

const emptyStatus: CloudSyncStatus = {
  phase: isFirebaseConfigured() ? 'signed-out' : 'not-configured',
  message: isFirebaseConfigured() ? 'Sign in with Google to sync your workspace.' : 'Firebase project settings are needed before sync can be turned on.',
};

let status: CloudSyncStatus = emptyStatus;
let remoteRecords = new Map<string, CloudRecord>();
let stopManager: (() => void) | undefined;
let managerUsers = 0;
let syncInFlight: Promise<void> | undefined;
let requestedAgain = false;
let localChangeVersion = 0;
let currentAccount: SyncAccount | null = null;
let managerGeneration = 0;
let remoteReady = false;
let remoteOwnerUid = '';

type FirebaseServices = {
  auth: Auth;
  firestore: Firestore;
  authSdk: typeof import('firebase/auth');
  firestoreSdk: typeof import('firebase/firestore');
};

let servicesPromise: Promise<FirebaseServices> | undefined;

function accountMatchesThisDevice(uid: string): boolean {
  try {
    const owner = window.localStorage.getItem(syncAccountStorageKey);
    return !owner || owner === uid;
  } catch { return true; }
}

function publishStatus(next: CloudSyncStatus): void {
  status = next;
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<CloudSyncStatus>(cloudSyncStatusEvent, { detail: next }));
}

export function getCloudSyncStatus(): CloudSyncStatus {
  return status;
}

export function isFirebaseConfigured(): boolean {
  return Boolean(firebaseConfig.apiKey && firebaseConfig.authDomain && firebaseConfig.projectId && firebaseConfig.appId);
}

function getFirebaseServices(): Promise<FirebaseServices> {
  if (!isFirebaseConfigured()) throw new Error('Add the Firebase project settings before connecting sync.');
  if (!servicesPromise) {
    servicesPromise = Promise.all([import('firebase/app'), import('firebase/auth'), import('firebase/firestore')]).then(([appSdk, authSdk, firestoreSdk]) => {
      const app = appSdk.getApps().length ? appSdk.getApp() : appSdk.initializeApp(firebaseConfig);
      return { auth: authSdk.getAuth(app), firestore: firestoreSdk.getFirestore(app), authSdk, firestoreSdk };
    }).catch((error: unknown) => {
      servicesPromise = undefined;
      throw error;
    });
  }
  return servicesPromise;
}

function asSyncAccount(user: User | null): SyncAccount | null {
  return user ? { uid: user.uid, email: user.email ?? '', displayName: user.displayName ?? user.email ?? 'Google account' } : null;
}

export function getSyncAccount(): SyncAccount | null {
  return currentAccount;
}

export async function signInWithGoogle(): Promise<void> {
  const { auth, authSdk } = await getFirebaseServices();
  const provider = new authSdk.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  await authSdk.setPersistence(auth, authSdk.browserLocalPersistence);
  if (isTauri() && /Android/i.test(navigator.userAgent)) {
    const nativeCredential = await invoke<{ idToken: string }>('plugin:google-auth|get_google_id_token', {
      payload: { webClientId: import.meta.env.VITE_FIREBASE_WEB_CLIENT_ID ?? '' },
    });
    if (!nativeCredential.idToken) throw new Error('Google did not return a sign-in token.');
    const credential = authSdk.GoogleAuthProvider.credential(nativeCredential.idToken);
    await authSdk.signInWithCredential(auth, credential);
    return;
  }
  if (isTauri()) {
    const sessionId = await invoke<string>('start_external_google_auth', { config: firebaseConfig });
    const deadline = Date.now() + 5 * 60 * 1000;
    while (Date.now() < deadline) {
      const result = await invoke<{ status: 'pending' | 'complete' | 'expired'; idToken?: string }>(
        'poll_external_google_auth',
        { sessionId },
      );
      if (result.status === 'expired') throw new Error('Google sign-in timed out. You can try again when ready.');
      if (result.status === 'complete') {
        if (!result.idToken) throw new Error('Google did not return a sign-in token.');
        const credential = authSdk.GoogleAuthProvider.credential(result.idToken);
        await authSdk.signInWithCredential(auth, credential);
        return;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 500));
    }
    throw new Error('Google sign-in timed out. You can try again when ready.');
  }
  await authSdk.signInWithPopup(auth, provider);
}

export async function signOutFromSync(): Promise<void> {
  if (!isFirebaseConfigured()) return;
  const { auth, authSdk } = await getFirebaseServices();
  await authSdk.signOut(auth);
}

function recordKey(store: StoreName, id: string): string {
  return `${store}--${encodeURIComponent(id)}`;
}

function metadataKey(store: StoreName, id: string): string {
  return `${store}:${id}`;
}

function syncStateKey(uid: string, key: string): string {
  return `${uid}::${key}`;
}

function normalizeForCloud(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeForCloud);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, normalizeForCloud(item)]));
}

async function fingerprint(value: unknown): Promise<string> {
  const serialized = JSON.stringify(normalizeForCloud(value));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(serialized));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function storeIsValid(value: unknown): value is StoreName {
  return typeof value === 'string' && storeNames.includes(value as StoreName);
}

function parseCloudRecord(document: QueryDocumentSnapshot<DocumentData>): CloudRecord {
  const value = document.data() as Partial<CloudRecord>;
  if (!storeIsValid(value.store) || typeof value.id !== 'string' || !value.id || typeof value.updatedAt !== 'string' || typeof value.deleted !== 'boolean') {
    throw new Error('A cloud record has an invalid shape. Your local data has not been changed.');
  }
  if (document.id !== recordKey(value.store, value.id)) throw new Error('A cloud record has an invalid identifier. Your local data has not been changed.');
  if (value.deleted) return { id: value.id, store: value.store, updatedAt: value.updatedAt, deleted: true };
  const schema = entitySchemas[value.store] as ZodTypeAny;
  const data = schema.parse(value.data) as EntityByStore[StoreName];
  if (data.id !== value.id || data.updatedAt !== value.updatedAt) throw new Error('A cloud record does not match its saved version. Your local data has not been changed.');
  return { id: value.id, store: value.store, updatedAt: value.updatedAt, deleted: false, data };
}

function isEditing(): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  return active.isContentEditable || active.matches('input, textarea, select');
}

async function reconcileWorkspace(uid: string): Promise<void> {
  if (getSyncAccount()?.uid !== uid) return;
  if (!accountMatchesThisDevice(uid)) {
    publishStatus({ phase: 'error', message: 'This device has local data linked to another Google account. Sign in with that account to sync it.' });
    return;
  }
  if (syncInFlight) {
    requestedAgain = true;
    return syncInFlight;
  }
  const { firestore, firestoreSdk } = await getFirebaseServices();
  if (!remoteReady || remoteOwnerUid !== uid) {
    publishStatus({ phase: 'waiting', message: 'Checking your cloud workspace before syncing…' });
    return;
  }
  const startingChangeVersion = localChangeVersion;
  const promise = (async () => {
    if (!navigator.onLine) {
      publishStatus({ phase: 'offline', message: 'Offline. Your changes are staying on this device until you reconnect.' });
      return;
    }
    if (isEditing()) {
      publishStatus({ phase: 'waiting', message: 'Sync will continue after you finish editing.' });
      return;
    }
    publishStatus({ phase: 'syncing', message: 'Syncing this workspace…' });

    const [backup, database] = await Promise.all([exportBackupData(), openDatabase()]);
    const local = new Map<string, LiveRecord>();
    for (const store of storeNames) {
      for (const entity of backup.entities[store] as Array<{ id: string; updatedAt: string }>) {
        const key = metadataKey(store, entity.id);
        const data = normalizeForCloud(entity) as EntityByStore[StoreName];
        local.set(key, { id: entity.id, store, updatedAt: entity.updatedAt, deleted: false, data });
      }
    }

    const localHashes = new Map<string, string>();
    await Promise.all([...local.entries()].map(async ([key, value]) => localHashes.set(key, await fingerprint(value.data))));
    const stateTransaction = database.transaction('syncState', 'readonly');
    const savedStates = await stateTransaction.store.getAll();
    await stateTransaction.done;
    const statePrefix = `${uid}::`;
    const saved = new Map(savedStates.filter((item) => item.id.startsWith(statePrefix)).map((item) => [item.id.slice(statePrefix.length), item]));
    const mergedLocal = new Map(local);
    const mergedRemote = new Map(remoteRecords);
    const changedRemote = new Map<string, CloudRecord>();
    let pushed = 0;
    let pulled = 0;
    let conflicts = 0;
    const keys = new Set([...local.keys(), ...remoteRecords.keys(), ...saved.keys()]);

    const pushLive = (key: string, value: LiveRecord) => {
      const next = { ...value, data: normalizeForCloud(value.data) } as LiveRecord;
      mergedRemote.set(key, next);
      changedRemote.set(key, next);
      pushed += 1;
    };
    const pushDelete = (key: string, store: StoreName, id: string) => {
      const next: CloudRecord = { id, store, updatedAt: new Date().toISOString(), deleted: true };
      mergedLocal.delete(metadataKey(store, id));
      mergedRemote.set(key, next);
      changedRemote.set(key, next);
      pushed += 1;
    };
    const pullLive = (key: string, value: LiveRecord) => {
      mergedLocal.set(key, value);
      pulled += 1;
    };
    const pullDelete = (key: string) => {
      mergedLocal.delete(key);
      pulled += 1;
    };

    for (const key of keys) {
      const localRecord = local.get(key);
      const cloudRecord = remoteRecords.get(key);
      const checkpoint = saved.get(key);
      if (!localRecord && !cloudRecord) continue;

      if (!cloudRecord && localRecord) {
        // A missing cloud record may be a manually removed document; restoring the
        // local copy is safer than treating that as a workspace deletion.
        pushLive(key, localRecord);
        continue;
      }

      if (cloudRecord && !localRecord) {
        if (cloudRecord.deleted) continue;
        const localWasDeleted = checkpoint?.localHash !== undefined
          && checkpoint.localHash !== null
          && checkpoint.remoteUpdatedAt === cloudRecord.updatedAt;
        if (localWasDeleted) pushDelete(key, cloudRecord.store, cloudRecord.id);
        else pullLive(key, cloudRecord as LiveRecord);
        continue;
      }

      if (!localRecord || !cloudRecord) continue;
      const localHash = localHashes.get(key) ?? await fingerprint(localRecord.data);
      const checkpointKnown = Boolean(checkpoint);
      const localChanged = !checkpointKnown || localHash !== checkpoint?.localHash;
      const cloudChanged = !checkpointKnown || cloudRecord.updatedAt !== checkpoint?.remoteUpdatedAt;

      if (cloudRecord.deleted) {
        if (localChanged) pushLive(key, localRecord);
        else pullDelete(key);
        continue;
      }

      const cloudHash = await fingerprint(cloudRecord.data);
      if (localHash === cloudHash) continue;
      if (localChanged && !cloudChanged) {
        pushLive(key, localRecord);
      } else if (!localChanged && cloudChanged) {
        pullLive(key, cloudRecord as LiveRecord);
      } else if (localRecord.store === 'notes') {
        // Notes are prose: keep the cloud copy at its original ID and preserve
        // the offline edit as a separate note so neither version disappears.
        pullLive(key, cloudRecord as LiveRecord);
        const localNote = localRecord.data as EntityByStore['notes'];
        const now = new Date().toISOString();
        const conflictCopy = entitySchemas.notes.parse({
          ...localNote,
          id: globalThis.crypto.randomUUID(),
          title: `${localNote.title} (conflict copy)`.slice(0, 240),
          createdAt: now,
          updatedAt: now,
        }) as EntityByStore['notes'];
        const copyKey = metadataKey('notes', conflictCopy.id);
        const copy = { id: conflictCopy.id, store: 'notes', updatedAt: now, deleted: false, data: conflictCopy } as LiveRecord;
        mergedLocal.set(copyKey, copy);
        pushLive(copyKey, copy);
        conflicts += 1;
      } else if (Date.parse(localRecord.updatedAt) >= Date.parse(cloudRecord.updatedAt)) {
        pushLive(key, localRecord);
      } else {
        pullLive(key, cloudRecord as LiveRecord);
      }
    }

    if (getSyncAccount()?.uid !== uid || startingChangeVersion !== localChangeVersion || isEditing()) {
      requestedAgain = true;
      publishStatus({ phase: 'waiting', message: 'Sync will continue after the current edit is saved.' });
      return;
    }

    const records = [...changedRemote.entries()];
    for (let offset = 0; offset < records.length; offset += 400) {
      const batch = firestoreSdk.writeBatch(firestore);
      for (const [, value] of records.slice(offset, offset + 400)) {
        batch.set(firestoreSdk.doc(firestore, 'users', uid, 'records', recordKey(value.store, value.id)), value);
      }
      await batch.commit();
    }

    const localChanges: Array<{ key: string; before?: LiveRecord; after?: LiveRecord }> = [];
    for (const key of new Set([...local.keys(), ...mergedLocal.keys()])) {
      const before = local.get(key);
      const after = mergedLocal.get(key);
      if (before?.data === after?.data) continue;
      if (before && after && (localHashes.get(key) === await fingerprint(after.data))) continue;
      if (!before && !after) continue;
      localChanges.push({ key, ...(before ? { before } : {}), ...(after ? { after } : {}) });
    }

    if (getSyncAccount()?.uid !== uid || startingChangeVersion !== localChangeVersion || isEditing()) {
      requestedAgain = true;
      publishStatus({ phase: 'waiting', message: 'Cloud changes are ready and will apply after the current edit is saved.' });
      return;
    }

    if (localChanges.length) {
      const transaction = database.transaction([...storeNames], 'readwrite');
      for (const change of localChanges) {
        const store = change.after?.store ?? change.before!.store;
        const id = change.after?.id ?? change.before!.id;
        const objectStore = transaction.objectStore(store);
        if (change.after) await objectStore.put(change.after.data as never);
        else await objectStore.delete(id);
      }
      await transaction.done;
    }

    const finalKeys = new Set([...mergedLocal.keys(), ...mergedRemote.keys()]);
    const nextStates: SyncStateRecord[] = [];
    for (const key of finalKeys) {
      const remote = mergedRemote.get(key);
      if (!remote) continue;
      const localRecord = mergedLocal.get(key);
      nextStates.push({
        id: syncStateKey(uid, key),
        remoteUpdatedAt: remote.updatedAt,
        localHash: localRecord ? await fingerprint(localRecord.data) : null,
      });
    }
    const writeState = database.transaction('syncState', 'readwrite');
    for (const [key, record] of saved) if (!finalKeys.has(key)) await writeState.store.delete(record.id);
    for (const record of nextStates) await writeState.store.put(record);
    await writeState.done;

    if (localChanges.length) window.dispatchEvent(new Event(cloudSyncDataAppliedEvent));
    try { window.localStorage.setItem(syncAccountStorageKey, uid); } catch { /* Sync still works if browser preferences are unavailable. */ }
    publishStatus({
      phase: 'synced',
      message: pushed || pulled ? 'Your workspace is up to date.' : 'Your workspace is up to date.',
      lastSyncedAt: new Date().toISOString(),
      uploaded: pushed,
      downloaded: pulled,
      conflicts,
    });
  })();

  syncInFlight = promise;
  try {
    await promise;
  } finally {
    syncInFlight = undefined;
    if (requestedAgain) {
      requestedAgain = false;
      window.setTimeout(() => { void reconcileWorkspace(uid).catch(reportSyncError); }, 500);
    }
  }
}

function reportSyncError(error: unknown): void {
  const message = error instanceof Error ? error.message : 'Sync could not finish. Your local changes are safe.';
  if (!navigator.onLine) publishStatus({ phase: 'offline', message: 'Offline. Your changes are staying on this device until you reconnect.' });
  else publishStatus({ phase: 'error', message: `${message} Your local changes are safe.` });
}

export async function syncNow(): Promise<void> {
  const account = getSyncAccount();
  if (!account) throw new Error('Sign in with Google before syncing.');
  if (!accountMatchesThisDevice(account.uid)) throw new Error('This device has local data linked to another Google account. Sign in with that account to sync it.');
  const { firestore, firestoreSdk } = await getFirebaseServices();
  const snapshot = await firestoreSdk.getDocsFromServer(firestoreSdk.collection(firestore, 'users', account.uid, 'records'));
  remoteRecords = new Map(snapshot.docs.map((item) => {
    const value = parseCloudRecord(item);
    return [metadataKey(value.store, value.id), value];
  }));
  remoteReady = true;
  remoteOwnerUid = account.uid;
  await reconcileWorkspace(account.uid);
}

export function startFirebaseSyncMonitor(): () => void {
  managerUsers += 1;
  if (managerUsers === 1 && isFirebaseConfigured()) {
    managerGeneration += 1;
    void startSyncMonitor(managerGeneration).catch(reportSyncError);
  }
  return () => {
    managerUsers = Math.max(0, managerUsers - 1);
    if (managerUsers === 0) {
      managerGeneration += 1;
      stopManager?.();
      stopManager = undefined;
    }
  };
}

async function startSyncMonitor(generation: number): Promise<void> {
  const { auth, firestore, authSdk, firestoreSdk } = await getFirebaseServices();
  if (managerUsers === 0 || managerGeneration !== generation) return;
  let stopSnapshot: (() => void) | undefined;
  let debounceTimer: number | undefined;
  const schedule = (delay = 1200, uid = auth.currentUser?.uid) => {
    if (!uid) return;
    if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => { void reconcileWorkspace(uid).catch(reportSyncError); }, delay);
  };
  const onLocalChange = () => { localChangeVersion += 1; schedule(); };
  const onOnline = () => schedule(250);
  const onFocus = () => schedule(250);
  const onFocusOut = () => schedule(1800);
  const unsubscribeAuth = authSdk.onAuthStateChanged(auth, (user) => {
    stopSnapshot?.();
    stopSnapshot = undefined;
    remoteRecords = new Map();
    remoteReady = false;
    remoteOwnerUid = '';
    currentAccount = asSyncAccount(user);
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<SyncAccount | null>(syncAccountChangedEvent, { detail: currentAccount }));
    if (!user) {
      publishStatus({ phase: 'signed-out', message: 'Sign in with Google to sync your workspace.' });
      return;
    }

    if (!accountMatchesThisDevice(user.uid)) {
      publishStatus({ phase: 'error', message: 'This device has local data linked to another Google account. Sign in with that account to sync it.' });
      return;
    }

    publishStatus({ phase: 'waiting', message: 'Connecting to your workspace…' });
    stopSnapshot = firestoreSdk.onSnapshot(firestoreSdk.collection(firestore, 'users', user.uid, 'records'), { includeMetadataChanges: true }, (snapshot) => {
      if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) {
        publishStatus({ phase: navigator.onLine ? 'waiting' : 'offline', message: navigator.onLine ? 'Checking for the latest changes…' : 'Offline. Your changes are staying on this device until you reconnect.' });
        return;
      }
      try {
        remoteRecords = new Map(snapshot.docs.map((item) => {
          const value = parseCloudRecord(item);
          return [metadataKey(value.store, value.id), value];
        }));
        remoteReady = true;
        remoteOwnerUid = user.uid;
        schedule(200, user.uid);
      } catch (error) { reportSyncError(error); }
    }, reportSyncError);
  });

  window.addEventListener(localDatabaseChangedEvent, onLocalChange);
  window.addEventListener('online', onOnline);
  window.addEventListener('focus', onFocus);
  window.addEventListener('focusout', onFocusOut, true);
  document.addEventListener('visibilitychange', onFocus);
  stopManager = () => {
    if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
    stopSnapshot?.();
    unsubscribeAuth();
    window.removeEventListener(localDatabaseChangedEvent, onLocalChange);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('focusout', onFocusOut, true);
    document.removeEventListener('visibilitychange', onFocus);
  };
}

export function subscribeToSyncAccount(callback: (account: SyncAccount | null) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const listener = (event: Event) => callback((event as CustomEvent<SyncAccount | null>).detail);
  window.addEventListener(syncAccountChangedEvent, listener);
  callback(getSyncAccount());
  return () => window.removeEventListener(syncAccountChangedEvent, listener);
}
