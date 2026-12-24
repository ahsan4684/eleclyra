import { useEffect } from 'react';
import { recoveryFileName, recoveryJson } from '../help/recovery.ts';
import { useCircuitStore } from '../store/circuitStore.ts';
import { useStorageStatus, type StorageSource } from '../store/storageStatus.ts';

const NAMES: Record<StorageSource, string> = {
  circuit: 'the circuit',
  breadboard: 'the breadboard',
  bench: 'the workbench',
  parts: 'your custom parts',
};

const BTN = 'rounded-md border border-slate-600 bg-slate-900 px-2 py-1 text-xs text-slate-100 hover:border-cyan-400';

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = window.document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function StorageWarning() {
  const failing = useStorageStatus((s) => s.failing);
  const backups = useStorageStatus((s) => s.backups);
  const unsaved = failing.length > 0;

  // ask before leaving while something exists only in this tab
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  if (!unsaved && backups.length === 0) return null;
  return (
    <div
      role="alert"
      className="glass-panel fixed top-16 left-1/2 z-40 w-96 max-w-[90vw] -translate-x-1/2 space-y-2 rounded-xl border border-amber-500/60 bg-slate-950 p-3 text-xs text-amber-100"
    >
      {unsaved && (
        <>
          <p>
            Not saved: the browser could not store {failing.map((s) => NAMES[s]).join(', ')} (storage full or blocked). Save a
            copy to disk before closing.
          </p>
          <button
            type="button"
            className={BTN}
            onClick={() => {
              const doc = useCircuitStore.getState().document;
              download(recoveryFileName(doc.name), recoveryJson(doc));
            }}
          >
            Download circuit
          </button>
        </>
      )}
      {backups.length > 0 && (
        <>
          <p>Some saved work could not be read. A copy of it was kept.</p>
          <div className="flex gap-2">
            <button
              type="button"
              className={BTN}
              onClick={() => backups.forEach((key) => download(`${key}.json`, window.localStorage.getItem(key) ?? ''))}
            >
              Download the copy
            </button>
            <button type="button" className={BTN} onClick={() => useStorageStatus.getState().dismissBackups()}>
              Dismiss
            </button>
          </div>
        </>
      )}
    </div>
  );
}
