import { useEffect, useRef, useState } from 'react';
import { useReturnFocus } from './useReturnFocus';
import { Activity, Binary, Cpu, Microchip, Play, Sparkles, Waves, X } from 'lucide-react';
import { FEATURED_DEMOS } from '../engine/presets.ts';
import { useCircuitStore } from '../store/circuitStore.ts';

const HIDE_STARTUP_DEMOS_KEY = 'eleclyra.hideStartupDemos.v1';

interface DemoLauncherModalProps {
  onLoadedPreset?: () => void;
}

export function DemoLauncherModal({ onLoadedPreset }: DemoLauncherModalProps) {
  const showDemoLauncher = useCircuitStore((s) => s.showDemoLauncher);
  const setShowDemoLauncher = useCircuitStore((s) => s.setShowDemoLauncher);
  const activePresetId = useCircuitStore((s) => s.activePresetId);
  const loadPreset = useCircuitStore((s) => s.loadPreset);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const [dontShowAgain, setDontShowAgain] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage?.getItem(HIDE_STARTUP_DEMOS_KEY) === '1';
    } catch {
      return false;
    }
  });

  useReturnFocus(showDemoLauncher);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (showDemoLauncher && !dialog.open) {
      dialog.showModal();
    } else if (!showDemoLauncher && dialog.open) {
      dialog.close();
    }
  }, [showDemoLauncher]);

  // Progressive enhancement fallback for light dismiss where `closedby` is unsupported
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = outside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && outside(e)) dialog.close();
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  const persistPreference = (hide: boolean) => {
    setDontShowAgain(hide);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        if (hide) window.localStorage.setItem(HIDE_STARTUP_DEMOS_KEY, '1');
        else window.localStorage.removeItem(HIDE_STARTUP_DEMOS_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  };

  const handleSelectDemo = (presetId: string) => {
    loadPreset(presetId);
    setShowDemoLauncher(false);
    requestAnimationFrame(() => onLoadedPreset?.());
  };

  const getDemoIcon = (id: string) => {
    if (id === 'avr-led-pwm-demo') return <Cpu className="h-5 w-5 text-cyan-300" />;
    if (id === 'fpga-verilog-counter') return <Microchip className="h-5 w-5 text-purple-300" />;
    if (id === 'mcu-fpga-spi-demo') return <Binary className="h-5 w-5 text-emerald-300" />;
    return <Waves className="h-5 w-5 text-amber-300" />;
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="demo-launcher-title" aria-modal="true"
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        setShowDemoLauncher(false);
        // The launcher greets a first-time visitor once; closing it (any way) means it never nags again at startup.
        // It stays one click away behind the "Demos" button, and the checkbox below can re-enable it.
        persistPreference(true);
      }}
      className="m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-3xl flex-col overflow-hidden rounded-2xl border open:flex border-cyan-500/35 bg-slate-950/95 p-0 text-slate-100 shadow-[0_0_60px_rgba(0,240,255,0.2)]"
    >
      <div className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-800/90 px-6 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-cyan-400/40 bg-cyan-500/10 text-cyan-300 shadow-[0_0_18px_rgba(0,240,255,0.2)]">
            <Sparkles className="h-5 w-5" />
          </div>
          <div>
            <h1 id="demo-launcher-title" className="text-base font-bold tracking-wide text-slate-100">
              Load Demo Circuit — Interactive Physics Workbench
            </h1>
            <p className="mt-0.5 text-xs text-slate-400">
              Real MNA analog physics, WebAssembly MCUs, synthesized Verilog FPGA RTL &amp; live bus decoding.
            </p>
          </div>
        </div>

        <form method="dialog">
          <button
            type="submit"
            value="close"
            autoFocus
            aria-label="Close demo launcher"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </form>
      </div>

      <div className="scroller grid min-h-0 grid-cols-1 gap-3 overflow-y-auto p-4 sm:grid-cols-2 sm:p-6">
        {FEATURED_DEMOS.map((demo) => {
          const isCurrent = activePresetId === demo.id;
          return (
            <button
              key={demo.id}
              type="button"
              onClick={() => handleSelectDemo(demo.id)}
              className={`group flex flex-col justify-between rounded-xl border p-4 text-left transition ${
                isCurrent
                  ? 'border-cyan-400/70 bg-cyan-500/10 shadow-[0_0_24px_rgba(0,240,255,0.16)]'
                  : 'border-slate-800 bg-slate-900/70 hover:border-cyan-400/50 hover:bg-slate-900'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-700/80 bg-slate-950/80">
                    {getDemoIcon(demo.id)}
                  </span>
                  <span className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-cyan-200">
                    {demo.badge}
                  </span>
                </div>

                <h2 className="mt-3 text-sm font-bold text-slate-100 group-hover:text-cyan-200">
                  {demo.title}
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">{demo.summary}</p>
              </div>

              <div className="mt-4 flex items-center justify-between border-t border-slate-800/80 pt-2.5 text-[11px]">
                <span className="inline-flex items-center gap-1 font-mono text-slate-400">
                  {demo.instrumentLabel === 'Logic Analyzer' ? (
                    <Binary className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Activity className="h-3.5 w-3.5 text-cyan-400" />
                  )}
                  {demo.instrumentLabel}
                </span>
                <span className="inline-flex items-center gap-1 font-semibold text-cyan-300 group-hover:translate-x-0.5 transition">
                  <Play className="h-3 w-3 fill-current" />
                  Launch Demo
                </span>
              </div>
            </button>
          );
        })}
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-800/90 bg-slate-900/40 px-6 py-3.5 text-xs">
        <label className="flex cursor-pointer items-center gap-2 text-slate-400 hover:text-slate-200">
          <input
            type="checkbox"
            checked={dontShowAgain}
            onChange={(e) => persistPreference(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900 accent-cyan-400"
          />
          <span>Don&apos;t show launcher automatically on startup</span>
        </label>

        <form method="dialog">
          <button
            type="submit"
            value="dismiss"
            className="rounded-lg border border-slate-700/80 bg-slate-900 px-3 py-1.5 font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100"
          >
            Continue to Current Workbench
          </button>
        </form>
      </div>
    </dialog>
  );
}
