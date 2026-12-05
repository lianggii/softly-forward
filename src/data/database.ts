import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb';
import type { EntityByStore, StoreName } from './domain';

// Keep the original IndexedDB name so existing local records survive the brand change.
export const DATABASE_NAME = 'flow-data';
export const DATABASE_VERSION = 13;

export const localDatabaseChangedEvent = 'softly-forward:local-database-changed';
type DatabaseStoreName = StoreName | 'syncState';

export function notifyLocalDatabaseChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(localDatabaseChangedEvent));
}

export type SyncStateRecord = {
  id: string;
  remoteUpdatedAt: string;
  localHash: string | null;
};

export interface SoftlyForwardDB extends DBSchema {
  syncState: {
    key: string;
    value: SyncStateRecord;
  };
  lifeAreas: {
    key: string;
    value: EntityByStore['lifeAreas'];
  };
  scheduleRules: {
    key: string;
    value: EntityByStore['scheduleRules'];
    indexes: { 'by-habitId': string };
  };
  routineBlocks: {
    key: string;
    value: EntityByStore['routineBlocks'];
  };
  habits: {
    key: string;
    value: EntityByStore['habits'];
  };
  habitLogs: {
    key: string;
    value: EntityByStore['habitLogs'];
    indexes: {
      'by-habit-date': [string, string];
      'by-habitId': string;
    };
  };
  projects: {
    key: string;
    value: EntityByStore['projects'];
  };
  milestones: {
    key: string;
    value: EntityByStore['milestones'];
    indexes: { 'by-projectId': string };
  };
  tasks: {
    key: string;
    value: EntityByStore['tasks'];
    indexes: { 'by-projectId': string; 'by-milestoneId': string; 'by-lifeAreaId': string };
  };
  taskRevisions: {
    key: string;
    value: EntityByStore['taskRevisions'];
    indexes: { 'by-taskId': string };
  };
  taskOccurrences: {
    key: string;
    value: EntityByStore['taskOccurrences'];
    indexes: {
      'by-task-date': [string, string];
      'by-taskId': string;
    };
  };
  timeEntries: {
    key: string;
    value: EntityByStore['timeEntries'];
    indexes: { 'by-taskId': string };
  };
  activeTimers: {
    key: string;
    value: EntityByStore['activeTimers'];
    indexes: { 'by-taskId': string };
  };
  dayReviews: {
    key: string;
    value: EntityByStore['dayReviews'];
    indexes: { 'by-localDate': string };
  };
  calendarEvents: {
    key: string;
    value: EntityByStore['calendarEvents'];
    indexes: { 'by-localDate': string };
  };
  notebooks: {
    key: string;
    value: EntityByStore['notebooks'];
  };
  notes: {
    key: string;
    value: EntityByStore['notes'];
    indexes: { 'by-notebookId': string };
  };
}

export type SoftlyForwardDatabase = IDBPDatabase<SoftlyForwardDB>;

function createVersionOneStores(database: SoftlyForwardDatabase): void {
  database.createObjectStore('scheduleRules', { keyPath: 'id' });
  database.createObjectStore('habits', { keyPath: 'id' });
  database.createObjectStore('habitLogs', { keyPath: 'id' });
  database.createObjectStore('projects', { keyPath: 'id' });
  database.createObjectStore('tasks', { keyPath: 'id' });
  database.createObjectStore('timeEntries', { keyPath: 'id' });
  database.createObjectStore('dayReviews', { keyPath: 'id' });
}

function migrateToVersionTwo(transaction: IDBPTransaction<SoftlyForwardDB, DatabaseStoreName[], 'versionchange'>): void {
  const habitLogs = transaction.objectStore('habitLogs');
  habitLogs.createIndex('by-habit-date', ['habitId', 'localDate'], { unique: true });
  habitLogs.createIndex('by-habitId', 'habitId');

  transaction.objectStore('tasks').createIndex('by-projectId', 'projectId');
  transaction.objectStore('timeEntries').createIndex('by-taskId', 'taskId');
  transaction.objectStore('dayReviews').createIndex('by-localDate', 'localDate', { unique: true });
}

function migrateToVersionThree(transaction: IDBPTransaction<SoftlyForwardDB, DatabaseStoreName[], 'versionchange'>): void {
  transaction.objectStore('scheduleRules').createIndex('by-habitId', 'habitId', { unique: true });
}

function migrateToVersionFour(database: SoftlyForwardDatabase, transaction: IDBPTransaction<SoftlyForwardDB, DatabaseStoreName[], 'versionchange'>): void {
  database.createObjectStore('lifeAreas', { keyPath: 'id' });
  const occurrences = database.createObjectStore('taskOccurrences', { keyPath: 'id' });
  occurrences.createIndex('by-task-date', ['taskId', 'localDate'], { unique: true });
  occurrences.createIndex('by-taskId', 'taskId');

  // Existing scheduled records are routines; unscheduled records are standalone habits.
  void Promise.all([
    transaction.objectStore('scheduleRules').getAll(),
    transaction.objectStore('habits').getAll(),
  ]).then(([rules, habits]) => {
    const scheduledIds = new Set(rules.flatMap(({ habitId }) => habitId ? [habitId] : []));
    for (const habit of habits as Array<EntityByStore['habits'] & { kind?: 'routine' | 'habit' }>) {
      if (!habit.kind) {
        transaction.objectStore('habits').put({
          ...habit,
          kind: scheduledIds.has(habit.id) ? 'routine' : 'habit',
        });
      }
    }
  });
}

function migrateToVersionFive(transaction: IDBPTransaction<SoftlyForwardDB, DatabaseStoreName[], 'versionchange'>): void {
  const habits = transaction.objectStore('habits');
  void Promise.all([
    transaction.objectStore('scheduleRules').getAll(),
    habits.getAll(),
  ]).then(([rules, records]) => {
    const scheduledIds = new Set(rules.flatMap(({ habitId }) => habitId ? [habitId] : []));
    return Promise.all(records.map((record) => {
      const existingKind = (record as { kind?: string }).kind;
      const kind = existingKind === 'routine' || scheduledIds.has(record.id) ? 'routine' : 'habit';
      const migrated = { ...record, kind } as typeof record & { lifeAreaId?: string };
      if (kind === 'habit') delete migrated.lifeAreaId;
      if (existingKind === kind && (kind === 'routine' || !('lifeAreaId' in record))) return undefined;
      return habits.put(migrated);
    }));
  });
}

function migrateToVersionSix(database: SoftlyForwardDatabase): void {
  const events = database.createObjectStore('calendarEvents', { keyPath: 'id' });
  events.createIndex('by-localDate', 'localDate');
}

// Version 7 adds optional completion timestamps and review outcome fields to validated records.
// IndexedDB stores remain unchanged; existing records are read with backward-compatible defaults.
function migrateToVersionSeven(): void {}

// Version 8 adds optional end dates to calendar events. Existing events remain single-day events.
function migrateToVersionEight(): void {}

// Version 9 adds a single persisted running timer. Existing time entries are preserved.
function migrateToVersionNine(database: SoftlyForwardDatabase): void {
  const timers = database.createObjectStore('activeTimers', { keyPath: 'id' });
  timers.createIndex('by-taskId', 'taskId', { unique: true });
}

function migrateToVersionTen(database: SoftlyForwardDatabase, transaction: IDBPTransaction<SoftlyForwardDB, DatabaseStoreName[], 'versionchange'>): void {
  database.createObjectStore('routineBlocks', { keyPath: 'id' });
  const milestones = database.createObjectStore('milestones', { keyPath: 'id' });
  milestones.createIndex('by-projectId', 'projectId');
  const tasks = transaction.objectStore('tasks');
  tasks.createIndex('by-milestoneId', 'milestoneId');
  const revisions = database.createObjectStore('taskRevisions', { keyPath: 'id' });
  revisions.createIndex('by-taskId', 'taskId');
}

function migrateToVersionEleven(database: SoftlyForwardDatabase): void {
  database.createObjectStore('notebooks', { keyPath: 'id' });
  const notes = database.createObjectStore('notes', { keyPath: 'id' });
  notes.createIndex('by-notebookId', 'notebookId');
}

// Version 12 adds a direct Life Area link for tasks. Existing project tasks remain
// attached to their projects and can still be grouped under the project's goal.
function migrateToVersionTwelve(transaction: IDBPTransaction<SoftlyForwardDB, DatabaseStoreName[], 'versionchange'>): void {
  transaction.objectStore('tasks').createIndex('by-lifeAreaId', 'lifeAreaId');
}

function migrateToVersionThirteen(database: SoftlyForwardDatabase): void {
  database.createObjectStore('syncState', { keyPath: 'id' });
}

const connections = new Map<string, Promise<SoftlyForwardDatabase>>();

export function openDatabase(name = DATABASE_NAME): Promise<SoftlyForwardDatabase> {
  const cached = connections.get(name);
  if (cached) return cached;

  const connection = openDB<SoftlyForwardDB>(name, DATABASE_VERSION, {
    upgrade(database, oldVersion, _newVersion, transaction) {
      if (oldVersion < 1) createVersionOneStores(database);
      if (oldVersion < 2) migrateToVersionTwo(transaction);
      if (oldVersion < 3) migrateToVersionThree(transaction);
      if (oldVersion < 4) migrateToVersionFour(database, transaction);
      if (oldVersion < 5) migrateToVersionFive(transaction);
      if (oldVersion < 6) migrateToVersionSix(database);
      if (oldVersion < 7) migrateToVersionSeven();
      if (oldVersion < 8) migrateToVersionEight();
      if (oldVersion < 9) migrateToVersionNine(database);
      if (oldVersion < 10) migrateToVersionTen(database, transaction);
      if (oldVersion < 11) migrateToVersionEleven(database);
      if (oldVersion < 12) migrateToVersionTwelve(transaction);
      if (oldVersion < 13) migrateToVersionThirteen(database);
    },
  });
  connections.set(name, connection);
  connection.catch(() => connections.delete(name));
  return connection;
}

export async function closeDatabase(name = DATABASE_NAME): Promise<void> {
  const connection = connections.get(name);
  if (!connection) return;
  connections.delete(name);
  try {
    (await connection).close();
  } catch {
    // A failed open has no connection to close.
  }
}

export async function deleteDatabase(name: string): Promise<void> {
  await closeDatabase(name);
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('Unable to delete IndexedDB database'));
    request.onblocked = () => reject(new Error(`Deleting database "${name}" was blocked by another open connection`));
  });
}

export const storeNames: readonly StoreName[] = [
  'lifeAreas',
  'scheduleRules',
  'routineBlocks',
  'habits',
  'habitLogs',
  'projects',
  'milestones',
  'tasks',
  'taskRevisions',
  'taskOccurrences',
  'timeEntries',
  'activeTimers',
  'dayReviews',
  'calendarEvents',
  'notebooks',
  'notes',
];
