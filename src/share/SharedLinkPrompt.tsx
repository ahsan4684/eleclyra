import { useEffect, useRef, useState } from 'react';
import { compileNetlist } from '../engine/netlist.ts';
import type { CircuitDocument } from '../engine/types.ts';
import { saveFile } from '../files/fileLibrary.ts';
import { useCircuitStore } from '../store/circuitStore.ts';
import { serializeCircuitFile } from '../types/circuit.ts';
import { disableScripts, protectLocalIcs, summarizeShared, type SharedSummary } from './sharedSafety.ts';
import { decodeSharePayload, readSharePayload } from './shareLink.ts';

type Pending = { kind: 'ready'; doc: CircuitDocument; summary: SharedSummary } | { kind: 'error'; text: string };

function clearFragment(): void {
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
}

/** Saves the circuit on the board into the Files panel before it gets replaced. Returns an error message or null. */
function keepCurrentCircuit(): string | null {
  const doc = useCircuitStore.getState().document;
  try {
    const json = JSON.stringify(serializeCircuitFile(doc, compileNetlist(doc.components, doc.wires, doc.customIcs)));
    const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const res = saveFile(window.localStorage, `${doc.name.slice(0, 36)} (before link ${stamp})`, json);
    return res.ok ? null : res.error;
  } catch {
    return 'This browser blocks saving.';
  }
}

/**
 * Watches the URL for a shared circuit (`#c=…`), at startup and when a link is pasted into the address bar, and asks
 * before replacing the circuit on the board.
 */
export function SharedLinkPrompt({ onLoaded }: { onLoaded?: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [allowScripts, setAllowScripts] = useState(false);
  const [keep, setKeep] = useState(true);
  const [keepError, setKeepError] = useState<string | null>(null);

  useEffect(() => {
    let latest = 0;
    const check = () => {
      const payload = readSharePayload(window.location.hash);
      if (payload === null) return;
      const ticket = ++latest;
      const show = (next: Pending) => {
        if (ticket !== latest) return;
        useCircuitStore.getState().setShowDemoLauncher(false);
        setAllowScripts(false);
        setKeep(true);
        setKeepError(null);
        setPending(next);
      };
      decodeSharePayload(payload).then(
        (doc) => show({ kind: 'ready', doc, summary: summarizeShared(doc) }),
        (e: unknown) => show({ kind: 'error', text: e instanceof Error ? e.message : 'The link could not be read.' }),
      );
    };
    check();
    window.addEventListener('hashchange', check);
    return () => {
      latest++;
      window.removeEventListener('hashchange', check);
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && pending && !dialog.open) dialog.showModal();
  }, [pending]);

  if (!pending) return null;

  const close = () => {
    clearFragment();
    setPending(null);
  };

  const load = () => {
    if (pending.kind !== 'ready') return;
    if (keep) {
      const error = keepCurrentCircuit();
      if (error) {
        setKeepError(error);
        return;
      }
    }
    const st = useCircuitStore.getState();
    const safe = protectLocalIcs(allowScripts ? pending.doc : disableScripts(pending.doc), st.customIcLibrary);
    st.setRunning(false);
    // the choice about scripts was made in this dialog
    st.importDocument(safe, { scriptsApproved: true });
    close();
    if (onLoaded) requestAnimationFrame(onLoaded);
  };

  const s = pending.kind === 'ready' ? pending.summary : null;
  const carries = s
    ? [
        s.programs > 0 && `${s.programs} microcontroller program${s.programs > 1 ? 's' : ''}`,
        s.firmware > 0 && `${s.firmware} firmware image${s.firmware > 1 ? 's' : ''}`,
        s.verilog > 0 && `${s.verilog} Verilog design${s.verilog > 1 ? 's' : ''}`,
        s.customIcs > 0 && `${s.customIcs} custom IC${s.customIcs > 1 ? 's' : ''} (added to your library)`,
      ].filter(Boolean)
    : [];

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="shared-link-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      className="m-auto w-full max-w-md rounded-xl border border-cyan-500/30 bg-slate-950/95 p-5 text-xs text-slate-200 shadow-2xl"
    >
      <h1 id="shared-link-title" className="mb-3 text-sm font-bold tracking-wide text-cyan-300">
        {pending.kind === 'ready' ? 'Open the shared circuit?' : 'This link could not be opened'}
      </h1>

      {pending.kind === 'error' ? (
        <p role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-200">
          {pending.text}
        </p>
      ) : (
        <div className="space-y-3">
          <p>
            <span className="font-semibold break-words text-slate-100">{pending.doc.name}</span>: {s!.parts} parts,{' '}
            {s!.wires} wires. It replaces the circuit on the board and starts paused.
          </p>
          {carries.length > 0 && <p className="text-slate-400">Contains {carries.join(', ')}. Only run circuits from people you trust.</p>}
          {s!.scripts > 0 && (
            <label className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-200">
              <input type="checkbox" checked={allowScripts} onChange={(e) => setAllowScripts(e.target.checked)} className="mt-0.5" />
              <span>
                Allow the scripts. This circuit carries JavaScript written by the sender. Left unticked, the scripts are
                removed and those chips do nothing.
              </span>
            </label>
          )}
          <label className="flex items-center gap-2 text-slate-300">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
            Save a copy of my current circuit in Files first
          </label>
          {keepError && (
            <p role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-200">
              {keepError} Untick the box to open the link without saving.
            </p>
          )}
        </div>
      )}

      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={close} className="rounded-md border border-slate-600 bg-slate-900 px-3 py-1.5 text-slate-200 hover:border-cyan-400">
          {pending.kind === 'ready' ? 'Keep my circuit' : 'Close'}
        </button>
        {pending.kind === 'ready' && (
          <button type="button" onClick={load} className="rounded-md border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 font-semibold text-cyan-200 hover:bg-cyan-500/25">
            Open shared circuit
          </button>
        )}
      </div>
    </dialog>
  );
}
