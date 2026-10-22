import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb';
import type { EntityByStore, StoreName } from './domain';

export const DATABASE_NAME = 'flow-data';
export const DATABASE_VERSION = 9;

interface FlowDB extends DBSchema {
  lifeAreas: {
    key: string;
    value: EntityByStore['lifeAreas'];
  };
  scheduleRules: {
    key: string;
    value: EntityByStore['scheduleRules'];
    indexes: { 'by-habitId': string };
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
  tasks: {
    key: string;
    value: EntityByStore['tasks'];
    indexes: { 'by-projectId': string };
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
}

export type FlowDatabase = IDBPDatabase<FlowDB>;

function createVersionOneStores(database: FlowDatabase): void {
  database.createObjectStore('scheduleRules', { keyPath: 'id' });
  database.createObjectStore('habits', { keyPath: 'id' });
  database.createObjectStore('habitLogs', { keyPath: 'id' });
  database.createObjectStore('projects', { keyPath: 'id' });
  database.createObjectStore('tasks', { keyPath: 'id' });
  database.createObjectStore('timeEntries', { keyPath: 'id' });
  database.createObjectStore('dayReviews', { keyPath: 'id' });
}

function migrateToVersionTwo(transaction: IDBPTransaction<FlowDB, StoreName[], 'versionchange'>): void {
  const habitLogs = transaction.objectStore('habitLogs');
  habitLogs.createIndex('by-habit-date', ['habitId', 'localDate'], { unique: true });
  habitLogs.createIndex('by-habitId', 'habitId');

  transaction.objectStore('tasks').createIndex('by-projectId', 'projectId');
  transaction.objectStore('timeEntries').createIndex('by-taskId', 'taskId');
  transaction.objectStore('dayReviews').createIndex('by-localDate', 'localDate', { unique: true });
}

function migrateToVersionThree(transaction: IDBPTransaction<FlowDB, StoreName[], 'versionchange'>): void {
  transaction.objectStore('scheduleRules').createIndex('by-habitId', 'habitId', { unique: true });
}

function migrateToVersionFour(database: FlowDatabase, transaction: IDBPTransaction<FlowDB, StoreName[], 'versionchange'>): void {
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

function migrateToVersionFive(transaction: IDBPTransaction<FlowDB, StoreName[], 'versionchange'>): void {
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

function migrateToVersionSix(database: FlowDatabase): void {
  const events = database.createObjectStore('calendarEvents', { keyPath: 'id' });
  events.createIndex('by-localDate', 'localDate');
}

// Version 7 adds optional completion timestamps and review outcome fields to validated records.
// IndexedDB stores remain unchanged; existing records are read with backward-compatible defaults.
function migrateToVersionSeven(): void {}

// Version 8 adds optional end dates to calendar events. Existing events remain single-day events.
function migrateToVersionEight(): void {}

// Version 9 adds a single persisted running timer. Existing time entries are preserved.
function migrateToVersionNine(database: FlowDatabase): void {
  const timers = database.createObjectStore('activeTimers', { keyPath: 'id' });
  timers.createIndex('by-taskId', 'taskId', { unique: true });
}

const connections = new Map<string, Promise<FlowDatabase>>();

export function openDatabase(name = DATABASE_NAME): Promise<FlowDatabase> {
  const cached = connections.get(name);
  if (cached) return cached;

  const connection = openDB<FlowDB>(name, DATABASE_VERSION, {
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
  'habits',
  'habitLogs',
  'projects',
  'tasks',
  'taskOccurrences',
  'timeEntries',
  'activeTimers',
  'dayReviews',
  'calendarEvents',
];
