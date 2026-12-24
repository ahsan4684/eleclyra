import { LIMITS } from '../security/limits.ts';
import { keepBackup } from '../store/storageStatus.ts';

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

function isReadable(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every(isSavedFile);
  } catch {
    return false;
  }
}

function write(storage: StorageLike, files: SavedFile[]): string | null {
  const text = JSON.stringify(files);
  if (text.length > MAX_LIBRARY_CHARS) {
    return 'The browser storage for saved circuits is full. Delete some files or export them to disk first.';
  }
  try {
    // never overwrite a library (or entries of it) that could not be read without keeping a copy
    const old = storage.getItem(KEY);
    if (old && !isReadable(old) && !keepBackup(storage, KEY, old)) {
      return 'The saved circuits could not be read, and there is no room to back them up. Export this one to disk.';
    }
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

/** The circuit text carries its own name; keep it equal to the saved file's name so reopening does not change it */
function withName(json: string, name: string): string {
  try {
    const doc: unknown = JSON.parse(json);
    if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return json;
    const old = (doc as { name?: unknown }).name;
    if (typeof old !== 'string' || old === name) return json; // nothing to correct
    return JSON.stringify({ ...doc, name }, null, 2);
  } catch {
    return json;
  }
}

/** `name`, or `name (2)`, `name (3)`... whichever no saved file uses yet */
export function freeFileName(storage: StorageLike, name: string): string {
  const taken = new Set(listFiles(storage).map((f) => f.name.toLowerCase()));
  const clean = cleanFileName(name);
  let out = clean;
  for (let i = 2; taken.has(out.toLowerCase()); i++) {
    const suffix = ` (${i})`;
    out = clean.slice(0, LIMITS.maxLabelChars - suffix.length) + suffix;
  }
  return out;
}

export function duplicateFile(storage: StorageLike, id: string): ReturnType<typeof saveFile> {
  const f = listFiles(storage).find((x) => x.id === id);
  if (!f) return { ok: false, error: 'That file no longer exists.' };
  return saveFile(storage, freeFileName(storage, `${f.name} copy`), f.json);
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
    json: withName(json, clean),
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
  const next = files.map((f) => (f.id === id ? { ...f, name: clean, json: withName(f.json, clean) } : f));
  return write(storage, next) === null;
}
