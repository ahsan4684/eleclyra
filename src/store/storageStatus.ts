/** What the browser could not store, so the user is told instead of losing work silently. */
import { create } from 'zustand';

export type StorageSource = 'circuit' | 'breadboard' | 'bench' | 'parts';

interface StorageStatus {
  /** Work that is currently not being saved */
  failing: StorageSource[];
  /** Keys of saved work that could not be read and was set aside */
  backups: string[];
  dismissBackups: () => void;
}

export const useStorageStatus = create<StorageStatus>((set) => ({
  failing: [],
  backups: [],
  dismissBackups: () => set({ backups: [] }),
}));

export function reportSave(source: StorageSource, ok: boolean): void {
  const { failing } = useStorageStatus.getState();
  if (failing.includes(source) !== ok) return;
  useStorageStatus.setState({ failing: ok ? failing.filter((s) => s !== source) : [...failing, source] });
}

export const backupKey = (key: string) => `${key}.corrupt`;

/** Copies unreadable saved text aside before anything overwrites it */
export function keepBackup(storage: Pick<Storage, 'setItem'>, key: string, raw: string): boolean {
  try {
    storage.setItem(backupKey(key), raw);
  } catch {
    return false;
  }
  const { backups } = useStorageStatus.getState();
  if (!backups.includes(backupKey(key))) useStorageStatus.setState({ backups: [...backups, backupKey(key)] });
  return true;
}
