const legacyStoragePrefix = 'flow-';
const currentStoragePrefix = 'softly-forward-';

function migrateStorage(storage: Storage): void {
  const oldKeys = Array.from({ length: storage.length }, (_, index) => storage.key(index))
    .filter((key): key is string => key?.startsWith(legacyStoragePrefix) ?? false);

  for (const oldKey of oldKeys) {
    const newKey = `${currentStoragePrefix}${oldKey.slice(legacyStoragePrefix.length)}`;
    try {
      if (storage.getItem(newKey) === null) {
        const oldValue = storage.getItem(oldKey);
        if (oldValue !== null) storage.setItem(newKey, oldValue);
      }
    } catch {
      // Keep the old value intact if browser storage is temporarily unavailable.
    }
  }
}

/** Copies existing Flow preferences into the new namespace without deleting the originals. */
export function migrateLegacyBrandStorage(): void {
  if (typeof window === 'undefined') return;
  try { migrateStorage(window.localStorage); } catch { /* Storage can be disabled by the host. */ }
  try { migrateStorage(window.sessionStorage); } catch { /* Storage can be disabled by the host. */ }
}
