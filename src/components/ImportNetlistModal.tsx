import { useEffect, useRef, useState } from 'react';
import { Download, Upload, X } from 'lucide-react';
import type { CircuitDocument } from '../engine/types.ts';
import { exportKicadNetlist } from '../interchange/kicadExport.ts';
import type { ImportResult } from '../interchange/layout.ts';
import { importSpiceNetlist } from '../interchange/spiceImport.ts';
import { importWokwiDiagram } from '../interchange/wokwiImport.ts';
import { sanitizeFileStem } from '../security/safeJson.ts';

interface ImportNetlistModalProps {
  open: boolean;
  onClose: () => void;
  /** Puts the imported circuit on the board */
  onImport: (doc: CircuitDocument) => void;
  /** The circuit on the board, for the KiCad export */
  getDocument: () => CircuitDocument;
}

const MAX_FILE_BYTES = 1024 * 1024;

const SEVERITY = {
  skipped: { label: 'Left out', style: 'text-rose-300' },
  approx: { label: 'Approximated', style: 'text-amber-300' },
  note: { label: 'Note', style: 'text-slate-400' },
} as const;

const button = 'flex items-center gap-1 rounded-md border border-slate-600 bg-slate-900 px-3 py-1.5 text-slate-200 hover:border-cyan-400 disabled:opacity-40';

export function ImportNetlistModal({ open, onClose, onImport, getDocument }: ImportNetlistModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  const edit = (value: string) => {
    setText(value);
    setResult(null);
    setError('');
  };

  const check = () => {
    setResult(null);
    setError('');
    try {
      setResult(text.trimStart().startsWith('{') ? importWokwiDiagram(text) : importSpiceNetlist(text));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'This could not be read.');
    }
  };

  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) return setError(`${file.name} is too large (limit 1 MB).`);
    void file.text().then(edit, () => setError(`${file.name} could not be read.`));
  };

  const exportKicad = () => {
    const doc = getDocument();
    const url = URL.createObjectURL(new Blob([exportKicadNetlist(doc).text], { type: 'text/plain' }));
    const a = window.document.createElement('a');
    a.href = url;
    a.download = `${sanitizeFileStem(doc.name, 'circuit')}.net`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="netlist-dialog-title"
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={onClose}
      className="m-auto w-full max-w-2xl rounded-xl border border-cyan-500/30 bg-slate-950/95 p-0 text-slate-100 shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
        <h1 id="netlist-dialog-title" className="text-sm font-bold tracking-wide text-cyan-300">
          Import a netlist or Wokwi diagram
        </h1>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="space-y-3 p-5 text-xs">
        <p className="text-slate-400">
          Paste a SPICE netlist or a Wokwi <code>diagram.json</code>. Parts are placed and wired automatically.
        </p>
        <textarea
          value={text}
          onChange={(e) => edit(e.target.value)}
          aria-label="Netlist or diagram text"
          spellCheck={false}
          placeholder={'RC low-pass\nV1 in 0 SIN(0 5 100)\nR1 in out 1k\nC1 out 0 1u'}
          className="scroller h-44 w-full resize-y rounded border border-slate-700 bg-slate-900 p-2 font-mono text-[11px] text-slate-100 outline-none focus:border-cyan-400"
        />
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => pickerRef.current?.click()} className={button}>
            <Upload className="h-3.5 w-3.5" /> Choose file
          </button>
          <input ref={pickerRef} type="file" accept=".cir,.net,.sp,.spi,.spice,.ckt,.txt,.json" aria-label="Choose netlist file" className="hidden" onChange={pick} />
          <button type="button" onClick={check} disabled={!text.trim()} className={button}>
            Check
          </button>
          <button
            type="button"
            disabled={!result || result.partCount === 0}
            onClick={() => {
              if (!result) return;
              onImport(result.document);
              onClose();
            }}
            className="rounded-md border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40"
          >
            Replace board with {result?.partCount ?? 0} parts
          </button>
          <button type="button" onClick={exportKicad} className={`${button} ml-auto`}>
            <Download className="h-3.5 w-3.5" /> Export KiCad netlist
          </button>
        </div>

        {error && (
          <p role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-200">
            {error}
          </p>
        )}
        {result && (
          <ul role="status" aria-label="Import report" className="scroller max-h-48 space-y-1 overflow-y-auto rounded-md border border-slate-800 bg-slate-900/60 p-3">
            {result.issues.length === 0 && <li className="text-emerald-300">Everything was read without problems.</li>}
            {result.issues.map((issue, i) => (
              <li key={i} className="text-slate-300">
                <span className={`font-semibold ${SEVERITY[issue.severity].style}`}>{SEVERITY[issue.severity].label}</span>
                {issue.line !== undefined && <span className="text-slate-500"> line {issue.line}</span>}: {issue.message}
              </li>
            ))}
          </ul>
        )}
      </div>
    </dialog>
  );
}
