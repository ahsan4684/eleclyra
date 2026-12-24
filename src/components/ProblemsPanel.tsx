import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertOctagon, AlertTriangle, CircleCheck, Info, ListChecks, X } from 'lucide-react';
import { countIssues, runErc, type ErcProblem, type ErcSeverity } from '../erc/index.ts';
import { useCircuitStore } from '../store/circuitStore.ts';

/** Electrical rules check of the open circuit; recomputed only when the schematic itself changes */
export function useErcProblems(): ErcProblem[] {
  const document = useDeferredValue(useCircuitStore((s) => s.document));
  const { components, wires, customIcs } = document;
  return useMemo(
    () => runErc({ version: 1, name: '', probes: [], components, wires, customIcs }),
    [components, wires, customIcs],
  );
}

const LOOK: Record<ErcSeverity, { icon: typeof Info; colour: string; word: string }> = {
  error: { icon: AlertOctagon, colour: 'text-rose-400', word: 'Error' },
  warn: { icon: AlertTriangle, colour: 'text-amber-400', word: 'Warning' },
  info: { icon: Info, colour: 'text-sky-400', word: 'Hint' },
};

interface ProblemsPanelProps {
  problems: ErcProblem[];
  onClose: () => void;
  className?: string;
  style?: React.CSSProperties;
}

export function ProblemsPanel({ problems, onClose, className = '', style }: ProblemsPanelProps) {
  const selectedCompIds = useCircuitStore((s) => s.selectedCompIds);
  const selectItems = useCircuitStore((s) => s.selectItems);

  return (
    <div
      role="dialog"
      aria-label="Circuit problems"
      data-testid="problems-panel"
      style={style}
      className={`glass-panel flex max-h-[60vh] w-[340px] flex-col rounded-xl border border-cyan-500/25 bg-slate-950/95 text-slate-200 shadow-2xl ${className}`}
    >
      <div className="flex items-center justify-between border-b border-slate-700/70 px-3 py-2">
        <span className="text-xs font-bold tracking-wide">Circuit check</span>
        <button type="button" onClick={onClose} aria-label="Close circuit check" className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {problems.length === 0 ? (
        <p className="flex items-center gap-2 px-3 py-3 text-xs text-emerald-300">
          <CircleCheck className="h-4 w-4 shrink-0" />
          No problems found.
        </p>
      ) : (
        <ul className="min-h-0 overflow-y-auto p-1.5">
          {problems.map((problem) => {
            const { icon: Icon, colour, word } = LOOK[problem.severity];
            const active = problem.componentIds.some((id) => selectedCompIds.includes(id));
            return (
              <li key={problem.id}>
                <button
                  type="button"
                  onClick={() => selectItems(problem.componentIds, [])}
                  title="Select the part"
                  className={`flex w-full gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-800/80 ${active ? 'bg-slate-800/60' : ''}`}
                >
                  <Icon aria-label={word} className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${colour}`} />
                  <span className="min-w-0 text-[11px] leading-snug break-words">
                    <span className="block text-slate-100">{problem.message}</span>
                    <span className="mt-0.5 block text-slate-400">Fix: {problem.fix}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Toolbar button with a count badge; opens the problems panel under itself */
export function ProblemsButton() {
  const problems = useErcProblems();
  const { errors, warnings } = countIssues(problems);
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const count = errors + warnings;

  useEffect(() => {
    if (!anchor) return;
    // Move focus into the panel when it opens
    document.querySelector<HTMLElement>('[data-testid="problems-panel"] button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setAnchor(null);
      // Return focus to the toolbar button that opened the panel
      buttonRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [anchor]);

  const toggle = () => {
    const box = buttonRef.current?.getBoundingClientRect();
    setAnchor(anchor || !box ? null : { top: box.bottom + 10, right: Math.max(8, window.innerWidth - box.right) });
  };

  const summary = count === 0 ? 'no problems found' : `${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        aria-expanded={anchor !== null}
        aria-label={`Circuit check: ${summary}`}
        title={`Circuit check: ${summary}`}
        data-testid="problems-button"
        className={`flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition ${anchor
          ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
          : 'border-slate-700/80 bg-slate-900/70 text-slate-400 hover:text-slate-200'
          }`}
      >
        <ListChecks className="h-3.5 w-3.5" />
        <span className="hidden 2xl:inline">Check</span>
        {count > 0 && (
          <span
            data-testid="problems-badge"
            className={`rounded-full px-1.5 text-[10px] leading-4 font-bold ${errors > 0 ? 'bg-rose-500 text-white' : 'bg-amber-400 text-slate-950'}`}
          >
            {count}
          </span>
        )}
      </button>
      {/* portal: the toolbar's backdrop blur would otherwise trap a fixed-position child */}
      {anchor &&
        createPortal(
          <ProblemsPanel problems={problems} onClose={() => setAnchor(null)} className="fixed z-40" style={anchor} />,
          window.document.body,
        )}
    </>
  );
}
