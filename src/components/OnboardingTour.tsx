import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { trapTab } from '../help/a11y.ts';
import { markTourDone, placeCard, shouldAutoStartTour, TOUR_STEPS, type Box } from '../help/tour.ts';
import { useCircuitStore } from '../store/circuitStore.ts';

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function targetBox(selector: string | undefined): Box | null {
  const r = selector ? document.querySelector(selector)?.getBoundingClientRect() : undefined;
  return r && r.width > 0 && r.height > 0 ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
}

/** First-visit tour. `request` > 0 and changing restarts it on demand. */
export function OnboardingTour({ request = 0 }: { request?: number }) {
  const demosOpen = useCircuitStore((s) => s.showDemoLauncher);
  const [auto] = useState(() =>
    shouldAutoStartTour({ search: window.location.search, webdriver: navigator.webdriver, storage: storage() }),
  );
  const [step, setStep] = useState<number | null>(auto ? 0 : null);
  const [layout, setLayout] = useState<{ box: Box | null; left: number; top: number }>({ box: null, left: 8, top: 8 });
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (request > 0) setStep(0);
  }, [request]);

  // wait for the demo picker to close before covering the board
  const current = step === null || demosOpen ? undefined : TOUR_STEPS[step];

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!current || !dialog) return;
    if (!dialog.open) dialog.showModal();
    const place = () => {
      const card = cardRef.current;
      if (!card) return;
      const box = targetBox(current.selector);
      const view = { width: window.innerWidth, height: window.innerHeight };
      setLayout({ box, ...placeCard(box, { width: card.offsetWidth, height: card.offsetHeight }, view) });
    };
    place();
    nextRef.current?.focus();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [current]);

  if (step === null || !current) return null;

  const finish = () => {
    markTourDone(storage());
    setStep(null);
  };
  const last = step === TOUR_STEPS.length - 1;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="tour-title" aria-modal="true"
      aria-describedby="tour-text"
      onCancel={finish}
      onKeyDown={trapTab}
      className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none overflow-hidden border-0 bg-transparent p-0 text-slate-100 backdrop:bg-transparent"
    >
      {/* dims everything except the highlighted control */}
      <div
        aria-hidden
        className={`pointer-events-none fixed rounded-lg shadow-[0_0_0_9999px_rgba(2,6,23,0.72)] ${layout.box ? 'border-2 border-cyan-300' : ''}`}
        style={layout.box ?? { left: '50%', top: '50%', width: 0, height: 0 }}
      />
      <div
        ref={cardRef}
        className="fixed w-72 max-w-[calc(100vw-16px)] space-y-2 rounded-xl border border-cyan-500/50 bg-slate-900 p-4 text-xs shadow-2xl"
        style={{ left: layout.left, top: layout.top }}
      >
        <div className="text-[10px] text-slate-400">
          Step {step + 1} of {TOUR_STEPS.length}
        </div>
        <h2 id="tour-title" className="text-sm font-bold text-cyan-200">
          {current.title}
        </h2>
        <p id="tour-text" className="leading-relaxed text-slate-200">
          {current.text}
        </p>
        <div className="flex items-center justify-between gap-2 pt-1">
          <button type="button" onClick={finish} className="rounded px-2 py-1 text-slate-300 hover:bg-slate-800">
            Skip tour
          </button>
          <span className="flex gap-2">
            {step > 0 && (
              <button type="button" onClick={() => setStep(step - 1)} className="rounded-md border border-slate-600 px-2 py-1 hover:border-cyan-400">
                Back
              </button>
            )}
            <button
              ref={nextRef}
              type="button"
              onClick={() => (last ? finish() : setStep(step + 1))}
              className="rounded-md bg-cyan-400 px-3 py-1 font-bold text-slate-950 hover:bg-cyan-300"
            >
              {last ? 'Done' : 'Next'}
            </button>
          </span>
        </div>
      </div>
    </dialog>
  );
}
