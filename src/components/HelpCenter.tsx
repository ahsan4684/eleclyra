import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { trapTab } from '../help/a11y.ts';
import { HELP_SECTIONS } from '../help/content.ts';
import { searchHelp } from '../help/search.ts';
import { useReturnFocus } from './useReturnFocus';

interface HelpCenterProps {
  initialSectionId?: string;
  onClose: () => void;
  onStartTour: () => void;
}

export function HelpCenter({ initialSectionId, onClose, onStartTour }: HelpCenterProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState(initialSectionId ?? HELP_SECTIONS[0]!.id);
  const results = searchHelp(HELP_SECTIONS, query);
  const active = results.find((s) => s.id === activeId) ?? results[0];
  // Mounted only while open: restores focus to the opener on unmount.
  useReturnFocus(true);

  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby="help-title" aria-modal="true"
      onClose={onClose}
      onKeyDown={trapTab}
      className="m-auto h-[min(36rem,90vh)] w-[min(52rem,94vw)] flex-col rounded-xl border border-cyan-500/30 bg-slate-950 p-0 text-slate-100 shadow-2xl open:flex"
    >
      <div className="flex items-center gap-3 border-b border-slate-800 px-4 py-3">
        <h1 id="help-title" className="text-sm font-bold text-cyan-300">
          User guide
        </h1>
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-slate-600 bg-slate-900 px-2 py-1 focus-within:border-cyan-400">
          <Search className="h-3.5 w-3.5 text-slate-400" aria-hidden />
          <input
            autoFocus
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search the guide"
            placeholder="Search the guide"
            className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-slate-400"
          />
        </label>
        <button type="button" onClick={onStartTour} className="rounded-md border border-slate-600 px-2 py-1 text-xs text-slate-200 hover:border-cyan-400">
          Take the tour
        </button>
        <button type="button" onClick={() => ref.current?.close()} aria-label="Close guide" className="rounded-md p-1 text-slate-300 hover:bg-slate-800">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        <nav aria-label="Guide sections" className="scroller max-h-32 shrink-0 overflow-y-auto border-b border-slate-800 p-2 sm:max-h-none sm:w-56 sm:border-r sm:border-b-0">
          {results.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-current={s.id === active?.id ? 'true' : undefined}
              onClick={() => setActiveId(s.id)}
              className={`block w-full rounded px-2 py-1 text-left text-xs ${s.id === active?.id ? 'bg-cyan-500/20 text-cyan-100' : 'text-slate-300 hover:bg-slate-800'}`}
            >
              {s.title}
            </button>
          ))}
        </nav>
        <article tabIndex={0} aria-live="polite" className="scroller min-h-0 flex-1 space-y-2 overflow-y-auto p-4 text-[13px] leading-relaxed text-slate-200">
          {active ? (
            <>
              <h2 className="text-base font-semibold text-slate-50">{active.title}</h2>
              {active.body.map((line) =>
                line.startsWith('- ') ? (
                  <p key={line} className="relative pl-4 before:absolute before:left-1 before:content-['•']">
                    {line.slice(2)}
                  </p>
                ) : (
                  <p key={line}>{line}</p>
                ),
              )}
            </>
          ) : (
            <p>Nothing matches. Try a shorter word.</p>
          )}
        </article>
      </div>
    </dialog>
  );
}
