/** UI state of the workbench: the document with undo / redo, autosaved to localStorage. */
import { create } from 'zustand';
import { keepBackup, reportSave } from '../store/storageStatus.ts';
import { addBoard, type OpResult } from './model.ts';
import { parseBench, serializeBench } from './serialize.ts';
import { type BenchDoc, emptyBenchDoc } from './types.ts';

const STORAGE_KEY = 'eleclyra.bench.v1';
const MAX_HISTORY = 80;

function freshDoc(): BenchDoc {
  const r = addBoard(emptyBenchDoc('My Bench'), { kind: 'stripboard' });
  return r.ok ? r.doc : emptyBenchDoc('My Bench');
}

function restore(): BenchDoc {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = parseBench(raw);
      if ('doc' in parsed) return parsed.doc;
      keepBackup(localStorage, STORAGE_KEY, raw);
    }
  } catch {
    // storage unavailable
  }
  return freshDoc();
}

function persist(doc: BenchDoc): void {
  try {
    localStorage.setItem(STORAGE_KEY, serializeBench(doc));
    reportSave('bench', true);
  } catch {
    // storage unavailable or full: the bench just will not survive a reload
    reportSave('bench', false);
  }
}

interface BenchState {
  open: boolean;
  doc: BenchDoc;
  past: BenchDoc[];
  future: BenchDoc[];
  message: string;
  setOpen: (open: boolean) => void;
  /** Commits a model operation; returns whether it succeeded. */
  apply: (result: OpResult) => boolean;
  replace: (doc: BenchDoc) => void;
  clear: () => void;
  undo: () => void;
  redo: () => void;
  say: (message: string) => void;
}

export const useBenchStore = create<BenchState>((set, get) => {
  const commit = (doc: BenchDoc, message = '') => {
    const { doc: prev, past } = get();
    persist(doc);
    set({ doc, past: [...past.slice(-MAX_HISTORY + 1), prev], future: [], message });
  };
  let restored = false;
  return {
    open: false,
    doc: emptyBenchDoc(),
    past: [],
    future: [],
    message: '',
    setOpen: (open) => {
      if (open && !restored) {
        restored = true;
        set({ doc: restore() });
      }
      set({ open });
    },
    apply: (result) => {
      if (!result.ok) {
        set({ message: result.error });
        return false;
      }
      if (result.doc !== get().doc) commit(result.doc, result.note ?? '');
      return true;
    },
    replace: (doc) => commit(doc),
    clear: () => commit(freshDoc()),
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
