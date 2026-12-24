import { create } from 'zustand';

export const PROGRESS_KEY = 'eleclyra.lessons.v1';

/** Stored progress is untrusted: keep only a short list of short strings. */
export function parseProgress(raw: string | null): string[] {
  try {
    const data = JSON.parse(raw ?? '') as { done?: unknown };
    if (!Array.isArray(data.done)) return [];
    return [...new Set(data.done.filter((x): x is string => typeof x === 'string' && x.length < 64))].slice(0, 500);
  } catch {
    return [];
  }
}

function readDone(): string[] {
  try {
    return parseProgress(localStorage.getItem(PROGRESS_KEY));
  } catch {
    return [];
  }
}

interface LessonsState {
  open: boolean;
  activeId: string | null;
  done: string[];
  setOpen: (open: boolean) => void;
  select: (id: string | null) => void;
  setDone: (id: string, done: boolean) => void;
}

export const useLessons = create<LessonsState>((set, get) => ({
  open: false,
  activeId: null,
  done: readDone(),
  setOpen: (open) => set({ open }),
  select: (activeId) => set({ activeId }),
  setDone: (id, done) => {
    const next = done ? [...new Set([...get().done, id])] : get().done.filter((x) => x !== id);
    set({ done: next });
    try {
      localStorage.setItem(PROGRESS_KEY, JSON.stringify({ done: next }));
    } catch {
      // storage may be blocked: progress just lasts for this visit
    }
  },
}));
