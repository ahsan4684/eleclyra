import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { listNets, prepareCircuit } from '../analysis/common.ts';
import { AcTab, FftTab, OperatingPointTab, SweepTab, ToleranceTab, type TabProps } from '../analysis/tabs.tsx';
import { useCircuitStore } from '../store/circuitStore.ts';
import { useReturnFocus } from './useReturnFocus';

interface AnalysisPanelProps {
  open: boolean;
  onClose: () => void;
}

const TABS = [
  { id: 'op', label: 'DC operating point', Body: OperatingPointTab },
  { id: 'sweep', label: 'DC sweep', Body: SweepTab },
  { id: 'ac', label: 'AC response (Bode)', Body: AcTab },
  { id: 'fft', label: 'Spectrum (FFT)', Body: FftTab },
  { id: 'tolerance', label: 'Tolerance (Monte Carlo)', Body: ToleranceTab },
] as const;

function AnalysisBody() {
  const doc = useCircuitStore((s) => s.document);
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('op');
  const circuit = useMemo((): TabProps | string => {
    try {
      const prepared = prepareCircuit(doc);
      return { doc, prepared, nets: listNets(prepared) };
    } catch (e) {
      return e instanceof Error ? e.message : 'This circuit cannot be analysed.';
    }
  }, [doc]);

  return (
    <>
      <div role="tablist" aria-label="Analysis type" className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-800 px-4">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`analysis-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`analysis-panel-${t.id}`}
            onClick={() => setTab(t.id)}
            className={`eleclyra-tab px-3 py-2 text-xs font-medium ${tab === t.id ? 'text-cyan-200' : 'text-slate-400 hover:text-slate-200'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="scroller min-h-0 flex-1 overflow-y-auto p-4 text-xs">
        {typeof circuit === 'string' ? (
          <p className="text-slate-400">{circuit}</p>
        ) : (
          // All tabs stay mounted so switching keeps each result
          TABS.map(({ id, Body }) => (
            <div key={id} role="tabpanel" id={`analysis-panel-${id}`} aria-labelledby={`analysis-tab-${id}`} hidden={tab !== id}>
              <Body {...circuit} />
            </div>
          ))
        )}
      </div>
    </>
  );
}

export function AnalysisPanel({ open, onClose }: AnalysisPanelProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useReturnFocus(open);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="analysis-dialog-title"
      onClose={onClose}
      // Keys typed here (Delete, R, arrows …) must not reach the board shortcuts
      onKeyDown={(e) => e.stopPropagation()}
      className="m-auto h-[88vh] w-[min(1100px,96vw)] max-w-none rounded-xl border border-cyan-500/30 bg-slate-950/95 p-0 text-slate-100 shadow-2xl"
    >
      {open && (
        <div className="flex h-full flex-col">
          <div className="flex shrink-0 items-center justify-between px-5 py-3">
            <h1 id="analysis-dialog-title" className="text-sm font-bold tracking-wide text-cyan-300">
              Circuit analysis
            </h1>
            <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100">
              <X className="h-4 w-4" />
            </button>
          </div>
          <AnalysisBody />
        </div>
      )}
    </dialog>
  );
}
