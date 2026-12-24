/** Small form and layout pieces shared by the analysis tabs. */
import type { ReactNode } from 'react';
import { Download, Play, Square } from 'lucide-react';

export const inputClass =
  'rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100 outline-none focus:border-cyan-400';

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-slate-400">
      {label}
      {children}
    </label>
  );
}

export function RunBar(props: { running: boolean; progress: number; disabled?: boolean; onRun: () => void; onCancel: () => void }) {
  return (
    <div className="flex items-center gap-3">
      {props.running ? (
        <button type="button" onClick={props.onCancel} className="flex items-center gap-1.5 rounded-md border border-rose-500/50 bg-rose-500/15 px-4 py-1.5 font-semibold text-rose-200">
          <Square className="h-3.5 w-3.5" /> Cancel
        </button>
      ) : (
        <button
          type="button"
          onClick={props.onRun}
          disabled={props.disabled}
          className="flex items-center gap-1.5 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-4 py-1.5 font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Play className="h-3.5 w-3.5" /> Run
        </button>
      )}
      {props.running && <progress aria-label="Analysis progress" className="h-1.5 w-40" max={1} value={props.progress || undefined} />}
    </div>
  );
}

export function Notices({ error, warnings, stale }: { error: string | null; warnings?: string[]; stale?: boolean }) {
  return (
    <>
      {error && (
        <p role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-200">
          {error}
        </p>
      )}
      {stale && (
        <p role="status" className="rounded-md border border-slate-600 bg-slate-800/60 px-3 py-2 text-slate-200">
          The circuit has changed since this result. Press Run again.
        </p>
      )}
      {warnings && warnings.length > 0 && (
        <ul className="space-y-0.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-amber-200">
          {warnings.slice(0, 8).map((w, i) => (
            <li key={i}>⚠ {w}</li>
          ))}
          {warnings.length > 8 && <li>… and {warnings.length - 8} more.</li>}
        </ul>
      )}
    </>
  );
}

export function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="min-w-36 flex-1 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2">
      <div className="text-[10px] uppercase tracking-wide text-slate-500">{label}</div>
      <div className="text-base font-semibold text-slate-100">{value}</div>
      {note && <div className="text-[11px] text-slate-400">{note}</div>}
    </div>
  );
}

export function CsvButton({ onClick, label = 'Export CSV' }: { onClick: () => void; label?: string }) {
  return (
    <button type="button" onClick={onClick} className="flex items-center gap-1.5 rounded-md border border-slate-600 bg-slate-900 px-3 py-1.5 text-slate-200 hover:border-cyan-400">
      <Download className="h-3.5 w-3.5" /> {label}
    </button>
  );
}

export function DataTable({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="eleclyra-table-wrap scroller rounded-lg border border-slate-800">
      <table className="w-full text-left tabular-nums">
        <thead className="bg-slate-900 text-slate-400">
          <tr>
            {head.map((h) => (
              <th key={h} className="px-3 py-1.5 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-t border-slate-800/80 hover:bg-slate-900/60">
              {row.map((cell, j) => (
                <td key={j} className="px-3 py-1 align-top text-slate-200">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
