/** Breadboard document with undo / redo, autosaved to localStorage. Files are workbench `.json` documents. */
import { create } from 'zustand';
import { keepBackup, reportSave } from '../store/storageStatus.ts';
import type { OpResult } from '../workbench/model.ts';
import { MAX_BENCH_BYTES, parseBench, serializeBench } from '../workbench/serialize.ts';
import type { BenchDoc } from '../workbench/types.ts';
import { isBreadboardDoc, newBreadboard } from './model.ts';

const STORAGE_KEY = 'eleclyra.breadboard.v1';
const MAX_HISTORY = 80;

export { MAX_BENCH_BYTES as MAX_BREADBOARD_BYTES, serializeBench as serializeBreadboard };

export function loadBreadboard(json: string): { doc: BenchDoc } | { error: string } {
  const r = parseBench(json);
  if ('error' in r) return r;
  return isBreadboardDoc(r.doc) ? r : { error: 'That file is a soldering-bench project, not a breadboard' };
}

function restore(): BenchDoc {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const r = loadBreadboard(raw);
      if ('doc' in r) return r.doc;
      keepBackup(localStorage, STORAGE_KEY, raw);
    }
  } catch {
    // storage unavailable
  }
  return newBreadboard();
}

function persist(doc: BenchDoc): void {
  try {
    localStorage.setItem(STORAGE_KEY, serializeBench(doc));
    reportSave('breadboard', true);
  } catch {
    // storage unavailable or full: the board just will not survive a reload
    reportSave('breadboard', false);
  }
}

interface BreadboardState {
  doc: BenchDoc;
  past: BenchDoc[];
  future: BenchDoc[];
  message: string;
  /** Commits a model operation; returns whether it succeeded. */
  apply: (result: OpResult) => boolean;
  /** Momentary state (a held push button): shown and simulated, but neither saved nor undoable. */
  hold: (result: OpResult) => void;
  replace: (doc: BenchDoc, message?: string) => void;
  undo: () => void;
  redo: () => void;
  say: (message: string) => void;
}

export const useBreadboardStore = create<BreadboardState>((set, get) => {
  const commit = (doc: BenchDoc, message = '') => {
    const { doc: prev, past } = get();
    persist(doc);
    set({ doc, past: [...past.slice(-MAX_HISTORY + 1), prev], future: [], message });
  };
  return {
    doc: restore(),
    past: [],
    future: [],
    message: '',
    apply: (result) => {
      if (!result.ok) {
        set({ message: result.error });
        return false;
      }
      if (result.doc !== get().doc) commit(result.doc, result.note ?? '');
      return true;
    },
    hold: (result) => {
      if (result.ok) set({ doc: result.doc });
    },
    replace: commit,
    undo: () => {
      const { past, doc, future } = get();
      const prev = past[past.length - 1];
      if (!prev) return;
      persist(prev);
      set({ doc: prev, past: past.slice(0, -1), future: [doc, ...future], message: '' });
    },
    redo: () => {
      const { past, doc, future } = get();
      const next = future[0];
      if (!next) return;
      persist(next);
      set({ doc: next, past: [...past, doc], future: future.slice(1), message: '' });
    },
    say: (message) => set({ message }),
  };
});
