import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PanelBoundary } from '../../src/components/PanelBoundary.tsx';
import { listFiles, saveFile } from '../../src/files/fileLibrary.ts';
import { useStorageStatus } from '../../src/store/storageStatus.ts';

const data = new Map<string, string>();
let full = false;
const storage = {
  getItem: (k: string) => data.get(k) ?? null,
  setItem: (k: string, v: string) => {
    if (full) throw new Error('QuotaExceededError');
    data.set(k, v);
  },
};

beforeEach(() => {
  data.clear();
  full = false;
  useStorageStatus.setState({ failing: [], backups: [] });
});

describe('saved circuits', () => {
  it('keeps a copy of an unreadable library before writing over it', () => {
    data.set('eleclyra.files.v1', '{broken');
    expect(saveFile(storage, 'a', '{}').ok).toBe(true);
    expect(data.get('eleclyra.files.v1.corrupt')).toBe('{broken');
    expect(listFiles(storage)).toHaveLength(1);
  });

  it('refuses and leaves the old text when there is no room for the copy', () => {
    data.set('eleclyra.files.v1', '{broken');
    full = true;
    expect(saveFile(storage, 'a', '{}').ok).toBe(false);
    expect(data.get('eleclyra.files.v1')).toBe('{broken');
  });
});

describe('autosave', () => {
  async function load() {
    vi.resetModules();
    vi.stubGlobal('window', { localStorage: storage, innerWidth: 1200 });
    vi.stubGlobal('localStorage', storage);
    const { useCircuitStore } = await import('../../src/store/circuitStore.ts');
    const status = (await import('../../src/store/storageStatus.ts')).useStorageStatus;
    return { useCircuitStore, status };
  }

  it('sets a corrupted autosave aside', async () => {
    data.set('eleclyra.autosave.v1', '{broken');
    const { status } = await load();
    expect(data.get('eleclyra.autosave.v1.corrupt')).toBe('{broken');
    expect(status.getState().backups).toHaveLength(1);
    vi.unstubAllGlobals();
  });

  it('reports a full storage and clears the report once saving works', async () => {
    vi.useFakeTimers();
    const { useCircuitStore, status } = await load();
    const edit = () => {
      useCircuitStore.setState((s) => ({ document: { ...s.document, name: `${s.document.name}!` } }));
      vi.advanceTimersByTime(600);
    };
    full = true;
    edit();
    expect(status.getState().failing).toEqual(['circuit']);
    full = false;
    edit();
    expect(status.getState().failing).toEqual([]);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
});

describe('PanelBoundary', () => {
  it('shows children until something throws', () => {
    const b = new PanelBoundary({ name: 'Code panel', children: 'ok' });
    expect(b.render()).toBe('ok');
    b.state = PanelBoundary.getDerivedStateFromError('boom');
    expect(JSON.stringify(b.render())).toContain('stopped working');
  });
});
