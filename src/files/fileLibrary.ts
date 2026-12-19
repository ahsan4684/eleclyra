import { LIMITS } from '../security/limits.ts';

/**
 * Circuits saved inside the browser ("Files" panel). Each entry holds the complete `.circuit.json` text, so opening
 * one goes through the same hardened importer as a file from disk.
 */
export interface SavedFile {
  id: string;
  name: string;
  /** ISO time of the last save */
  savedAt: string;
  json: string;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const KEY = 'eleclyra.files.v1';
export const MAX_SAVED_FILES = 60;
/** Browsers give localStorage about 5 MB; stay clear of the limit so other settings can still be written */
export const MAX_LIBRARY_CHARS = 3_500_000;

function isSavedFile(v: unknown): v is SavedFile {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.id === 'string' &&
    typeof o.name === 'string' &&
    typeof o.savedAt === 'string' &&
    typeof o.json === 'string' &&
    o.json.length <= LIMITS.maxCircuitFileChars
  );
}

export function listFiles(storage: StorageLike): SavedFile[] {
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isSavedFile).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  } catch {
    return [];
  }
}

function write(storage: StorageLike, files: SavedFile[]): string | null {
  const text = JSON.stringify(files);
  if (text.length > MAX_LIBRARY_CHARS) {
    return 'The browser storage for saved circuits is full. Delete some files or export them to disk first.';
  }
  try {
    storage.setItem(KEY, text);
    return null;
  } catch {
    return 'The browser refused to store the file (storage full or blocked). Export it to disk instead.';
  }
}

export function cleanFileName(name: string): string {
  const n = name.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, LIMITS.maxLabelChars);
  return n.length > 0 ? n : 'Untitled circuit';
}

/** Saves under `name`; an existing file with the same name is replaced */
export function saveFile(
  storage: StorageLike,
  name: string,
  json: string,
  now: () => Date = () => new Date(),
): { ok: true; file: SavedFile } | { ok: false; error: string } {
  const files = listFiles(storage);
  const clean = cleanFileName(name);
  const existing = files.find((f) => f.name.toLowerCase() === clean.toLowerCase());
  if (!existing && files.length >= MAX_SAVED_FILES) {
    return { ok: false, error: `You can keep ${MAX_SAVED_FILES} saved circuits. Delete one first.` };
  }
  const file: SavedFile = {
    id: existing?.id ?? `f${now().getTime().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    name: clean,
    savedAt: now().toISOString(),
    json,
  };
  const error = write(storage, [file, ...files.filter((f) => f.id !== file.id)]);
  return error ? { ok: false, error } : { ok: true, file };
}

export function deleteFile(storage: StorageLike, id: string): boolean {
  const files = listFiles(storage);
  const next = files.filter((f) => f.id !== id);
  if (next.length === files.length) return false;
  return write(storage, next) === null;
}

export function renameFile(storage: StorageLike, id: string, name: string): boolean {
  const files = listFiles(storage);
  const clean = cleanFileName(name);
  if (files.some((f) => f.id !== id && f.name.toLowerCase() === clean.toLowerCase())) return false;
  const next = files.map((f) => (f.id === id ? { ...f, name: clean } : f));
  return write(storage, next) === null;
}
