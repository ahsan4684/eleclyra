/**
 * The app used to be called AetherCircuit. Work saved under that name (browser storage and
 * exported files) must keep opening. Importing this module copies the old storage keys once,
 * so it has to be imported before any store reads them.
 */
const OLD_PREFIX = 'aethercircuit.';
const NEW_PREFIX = 'eleclyra.';

const STORAGE_KEYS = ['customIcs.v1', 'hideStartupDemos.v1', 'viewMode', 'compilerEndpoint', 'bench.v1'];

export const LEGACY_IC_SCHEMA = `${OLD_PREFIX}ic.v1`;
export const LEGACY_BENCH_SCHEMA = `${OLD_PREFIX}bench.v1`;

export function migrateLegacyStorage(storage: Pick<Storage, 'getItem' | 'setItem'>): void {
  for (const key of STORAGE_KEYS) {
    const old = storage.getItem(OLD_PREFIX + key);
    // Never overwrite newer data; the old entry is left in place.
    if (old !== null && storage.getItem(NEW_PREFIX + key) === null) {
      storage.setItem(NEW_PREFIX + key, old);
    }
  }
}

try {
  if (typeof window !== 'undefined' && window.localStorage) migrateLegacyStorage(window.localStorage);
} catch {
  // Storage can be blocked or full; the app still starts with defaults.
}
