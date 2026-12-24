import { useState } from 'react';
import { ArrowLeft, Check, CheckCircle2, Circle, Code2, GraduationCap, Play, X, XCircle } from 'lucide-react';
import { LESSONS, LEVELS, searchLessons, type Lesson } from '../lessons/index.ts';
import { buildLessonDocument } from '../lessons/layout.ts';
import { useLessons } from '../lessons/lessonsStore.ts';
import { checkLesson, type CheckReport } from '../lessons/runCheck.ts';
import { useCircuitStore } from '../store/circuitStore.ts';

export function LessonsPanel({ onLoaded }: { onLoaded?: () => void }) {
  const { open, activeId, done, setOpen, select } = useLessons();
  const [query, setQuery] = useState('');
  if (!open) return null;

  const active = LESSONS.find((l) => l.id === activeId);
  const found = searchLessons(query);

  return (
    <aside
      aria-label="Lessons"
      className="glass-panel pointer-events-auto flex min-h-0 w-[340px] shrink-0 flex-col overflow-hidden rounded-xl border border-emerald-500/30 max-lg:absolute max-lg:inset-x-2 max-lg:top-16 max-lg:bottom-2 max-lg:z-30 max-lg:w-auto max-lg:bg-slate-950/95"
    >
      <div className="flex items-center justify-between border-b border-slate-800/80 px-3 py-2">
        <div className="flex items-center gap-1.5 text-xs font-bold tracking-wide text-emerald-200">
          <GraduationCap className="h-4 w-4" /> Lessons
          <span className="font-normal text-slate-400">
            {done.filter((id) => LESSONS.some((l) => l.id === id)).length} / {LESSONS.length}
          </span>
        </div>
        <button type="button" onClick={() => setOpen(false)} aria-label="Close lessons" className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100">
          <X className="h-4 w-4" />
        </button>
      </div>

      {active ? (
        <LessonDetail key={active.id} lesson={active} onLoaded={onLoaded} onBack={() => select(null)} />
      ) : (
        <>
          <div className="p-2">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search lessons (LED, 555, sensor...)"
              aria-label="Search lessons"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-emerald-400"
            />
          </div>
          <div className="scroller min-h-0 flex-1 space-y-3 overflow-y-auto px-2 pb-3">
            {found.length === 0 && <p className="px-1 text-xs text-slate-400">No lesson matches that search.</p>}
            {LEVELS.map((level) => {
              const items = found.filter((l) => l.level === level.id);
              if (items.length === 0) return null;
              return (
                <section key={level.id}>
                  <h2 className="mb-1 px-1 text-[10px] font-bold tracking-widest text-slate-500 uppercase">{level.title}</h2>
                  {items.map((l) => (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => select(l.id)}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-800/80"
                    >
                      {done.includes(l.id) ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-label="Done" />
                      ) : (
                        <Circle className="h-4 w-4 shrink-0 text-slate-600" aria-hidden />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-semibold text-slate-200">{l.title}</span>
                        <span className="block truncate text-[11px] text-slate-500">{l.topic}</span>
                      </span>
                    </button>
                  ))}
                </section>
              );
            })}
          </div>
        </>
      )}
    </aside>
  );
}

const BUTTON = 'flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold disabled:opacity-50';

function LessonDetail({ lesson, onBack, onLoaded }: { lesson: Lesson; onBack: () => void; onLoaded?: () => void }) {
  const done = useLessons((s) => s.done.includes(lesson.id));
  const setDone = useLessons((s) => s.setDone);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CheckReport | null>(null);
  const mcu = lesson.parts.find((p) => p.type === 'mcu_rv32');

  const openCircuit = () => {
    const st = useCircuitStore.getState();
    st.importDocument(buildLessonDocument(lesson));
    st.selectItems([], []);
    st.setShowCodeStudio(false);
    st.setSpeed(lesson.speed);
    if (lesson.probes) {
      st.setActiveInstrumentTab('oscilloscope');
      st.setShowInstrumentsDock(true);
    }
    st.setRunning(true);
    setResult(null);
    requestAnimationFrame(() => onLoaded?.());
  };

  const runCheck = async () => {
    setBusy(true);
    setResult(null);
    try {
      const report = await checkLesson(lesson, useCircuitStore.getState().document);
      setResult(report);
      if (report.passed) setDone(lesson.id, true);
    } catch {
      setResult({ passed: false, items: [{ label: 'Check could not run', ok: false, detail: 'Open the circuit again and retry.' }] });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="scroller min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-xs leading-relaxed text-slate-300">
      <button type="button" onClick={onBack} className="flex items-center gap-1 text-slate-400 hover:text-slate-100">
        <ArrowLeft className="h-3.5 w-3.5" /> All lessons
      </button>
      <h2 className="text-sm font-bold text-slate-100">{lesson.title}</h2>
      <p>{lesson.goal}</p>

      <button type="button" onClick={openCircuit} className={`${BUTTON} w-full border-emerald-400/60 bg-emerald-500/15 text-emerald-100 hover:bg-emerald-500/25`}>
        <Play className="h-3.5 w-3.5" /> Open circuit
      </button>
      <p className="text-[11px] text-slate-500">This replaces what is on the canvas.</p>

      <div>
        <h3 className="font-bold text-slate-200">Steps</h3>
        <ol className="list-decimal space-y-1 pl-4">
          {lesson.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      </div>
      <div>
        <h3 className="font-bold text-slate-200">What to observe</h3>
        <ul className="list-disc space-y-1 pl-4">
          {lesson.observe.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      </div>

      <div className="flex gap-2">
        <button type="button" onClick={() => void runCheck()} disabled={busy} className={`${BUTTON} flex-1 border-cyan-500/50 text-cyan-100 hover:bg-cyan-500/15`}>
          <Check className="h-3.5 w-3.5" /> {busy ? 'Checking...' : 'Check my circuit'}
        </button>
        {mcu && (
          <button type="button" onClick={() => useCircuitStore.getState().setShowCodeStudio(true, mcu.id)} className={`${BUTTON} border-purple-500/50 text-purple-100 hover:bg-purple-500/15`}>
            <Code2 className="h-3.5 w-3.5" /> Show code
          </button>
        )}
      </div>

      <div role="status" aria-live="polite">
        {result && (
          <div className={`space-y-1 rounded-lg border p-2 ${result.passed ? 'border-emerald-500/50' : 'border-amber-500/50'}`}>
            <p className={`font-bold ${result.passed ? 'text-emerald-300' : 'text-amber-300'}`}>
              {result.passed ? 'It works. Well done.' : 'Not yet. See below.'}
            </p>
            {result.items.map((i, k) => (
              <div key={k} className="flex gap-1.5">
                {i.ok ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" aria-label="Passed" /> : <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" aria-label="Failed" />}
                <span>
                  {i.label}
                  {i.detail && <span className="text-slate-500"> ({i.detail})</span>}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <button type="button" onClick={() => setDone(lesson.id, !done)} className="text-slate-400 underline hover:text-slate-100">
        {done ? 'Mark as not done' : 'Mark as done'}
      </button>
    </div>
  );
}
