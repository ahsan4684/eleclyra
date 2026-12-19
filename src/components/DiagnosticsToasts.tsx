import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertOctagon, AlertTriangle, Flame, X } from 'lucide-react';
import { useCircuitStore } from '../store/circuitStore.ts';

interface DiagnosticsToastsProps {
  modalOpen: boolean;
}

const GRACE_AFTER_LOAD_MS = 5000;
const WARN_DELAY_MS = 2500;
const WARN_TTL_MS = 8000;
const ERROR_DELAY_MS = 600;
const MAX_VISIBLE = 3;

interface ToastEntry {
  id: string;
  severity: 'error' | 'warn';
  title: string;
  message: string;
  kind: 'short' | 'burnout' | 'convergence' | 'ground' | 'script' | 'compile';
}

export function DiagnosticsToasts({ modalOpen }: DiagnosticsToastsProps) {
  const diagnostics = useCircuitStore((s) => s.diagnostics);
  const converged = useCircuitStore((s) => s.converged);
  const running = useCircuitStore((s) => s.running);
  const componentTelemetry = useCircuitStore((s) => s.componentTelemetry);
  const mcuStates = useCircuitStore((s) => s.mcuStates);
  const fpgaStates = useCircuitStore((s) => s.fpgaStates);
  const components = useCircuitStore((s) => s.document.components);
  const activePresetId = useCircuitStore((s) => s.activePresetId);

  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [liveMessage, setLiveMessage] = useState('');
  const trayRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const announcedRef = useRef<Set<string>>(new Set());
  const priorFocusRef = useRef<HTMLElement | null>(null);

  // Reset dismissed notifications when switching preset or editing circuit netlist topology cleanly
  const compCount = components.length;
  useEffect(() => {
    setDismissedIds([]);
    announcedRef.current.clear();
  }, [activePresetId, compCount]);

  const rawToasts = useMemo<ToastEntry[]>(() => {
    const items: ToastEntry[] = [];
    const labelById = new Map(components.map((c) => [c.id, c.label]));

    // 1. Netlist errors & warnings (skip low-importance routine info messages)
    for (const d of diagnostics) {
      if (d.severity === 'info') continue;
      items.push({
        id: `diag:${d.severity}:${d.message}`,
        severity: d.severity,
        title: d.severity === 'error' ? 'Short-Circuit / Netlist Error' : 'Reference Ground Warning',
        message: d.message,
        kind: d.severity === 'error' ? 'short' : 'ground',
      });
    }

    // 2. Thermal burnout / failure alerts
    const overloadedNames: string[] = [];
    const failureMsgs: string[] = [];
    const scriptErrList: Array<{ label: string; err: string }> = [];
    for (const [compId, tel] of Object.entries(componentTelemetry)) {
      const label = labelById.get(compId) ?? compId;
      if (tel.failureReason) failureMsgs.push(tel.failureReason);
      if (tel.overloaded || tel.burnedOut) overloadedNames.push(label);
      if (tel.scriptError) scriptErrList.push({ label, err: tel.scriptError });
    }
    if (overloadedNames.length > 0) {
      const joined = overloadedNames.slice(0, 4).join(', ');
      items.push({
        id: `burnout:${overloadedNames.join(',')}`,
        severity: 'error',
        title: failureMsgs.length > 0 ? 'Component Failure Alert' : 'Thermal Overload Alert',
        message:
          failureMsgs.length > 0
            ? failureMsgs.slice(0, 2).join(' · ')
            : `Power rating exceeded on ${joined}${overloadedNames.length > 4 ? '…' : ''}. Add current limiting or adjust supply.`,
        kind: 'burnout',
      });
    }
    for (const se of scriptErrList.slice(0, 2)) {
      items.push({
        id: `script:${se.label}:${se.err}`,
        severity: 'error',
        title: `Script Error (${se.label})`,
        message: se.err,
        kind: 'script',
      });
    }

    // Firmware (C / assembly) and Verilog compile errors: otherwise they only show inside the Code panel
    const codeErrors: Array<{ label: string; what: string; list: Array<{ line: number; col: number; message: string }> }> = [];
    for (const [compId, tel] of Object.entries(mcuStates)) {
      if (tel.compileErrors.length > 0) codeErrors.push({ label: labelById.get(compId) ?? compId, what: 'Firmware', list: tel.compileErrors });
    }
    for (const [compId, tel] of Object.entries(fpgaStates)) {
      if (tel.compileErrors.length > 0) codeErrors.push({ label: labelById.get(compId) ?? compId, what: 'Verilog', list: tel.compileErrors });
    }
    for (const ce of codeErrors.slice(0, 2)) {
      const first = ce.list[0]!;
      const more = ce.list.length > 1 ? ` (+${ce.list.length - 1} more)` : '';
      items.push({
        id: `compile:${ce.label}:${ce.what}:${first.line}:${first.message}`,
        severity: 'error',
        title: `${ce.what} compile error (${ce.label})`,
        message: `Line ${first.line}: ${first.message}${more}. Open Code to see them all.`,
        kind: 'compile',
      });
    }

    // 3. MNA convergence failure (only raise toast while solver actively ran)
    if (!converged && components.length > 0 && running) {
      items.push({
        id: 'mna:nonconverged',
        severity: 'warn',
        title: 'MNA Solver Warning',
        message: 'Nonlinear Newton-Raphson loop clamped — check feedback loops or add a GND reference.',
        kind: 'convergence',
      });
    }

    return items;
  }, [diagnostics, componentTelemetry, components, converged, running, mcuStates, fpgaStates]);

  // Prune dismissed IDs that disappeared so future occurrences re-notify cleanly
  useEffect(() => {
    const activeSet = new Set(rawToasts.map((t) => t.id));
    setDismissedIds((prev) => {
      const next = prev.filter((id) => activeSet.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [rawToasts]);

  // Calm notifications: nothing flashes up for transient states while building or right after a demo loads.
  //  - warnings must persist WARN_DELAY_MS before they show, fade away after WARN_TTL_MS and never show during
  //    the grace period that follows loading a preset (the solver is still settling);
  //  - errors show after a short debounce and stay until dismissed;
  //  - at most MAX_VISIBLE toasts are on screen (errors first).
  const [now, setNow] = useState(() => Date.now());
  const [graceUntil, setGraceUntil] = useState(() => Date.now() + GRACE_AFTER_LOAD_MS);
  useEffect(() => {
    setGraceUntil(Date.now() + GRACE_AFTER_LOAD_MS);
  }, [activePresetId]);
  const firstSeenRef = useRef<Map<string, number>>(new Map());
  // `rawToasts` is rebuilt on every simulation frame (telemetry objects are new each time), so the timer must follow
  // the *set of toast ids*; keyed on the array itself it would be restarted every frame and never fire.
  const toastKey = rawToasts.map((t) => t.id).join('\u0000');
  useEffect(() => {
    const ids = new Set(toastKey ? toastKey.split('\u0000') : []);
    for (const id of [...firstSeenRef.current.keys()]) if (!ids.has(id)) firstSeenRef.current.delete(id);
    if (ids.size === 0) return;
    setNow(Date.now());
    const h = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(h);
  }, [toastKey]);

  const visibleToasts = useMemo(() => {
    if (modalOpen) return [];
    const seen = firstSeenRef.current;
    const out: ToastEntry[] = [];
    for (const t of rawToasts) {
      if (dismissedIds.includes(t.id)) continue;
      if (!seen.has(t.id)) seen.set(t.id, now);
      const age = now - seen.get(t.id)!;
      if (t.severity === 'warn') {
        if (now < graceUntil || age < WARN_DELAY_MS || age > WARN_DELAY_MS + WARN_TTL_MS) continue;
      } else if (age < ERROR_DELAY_MS) {
        continue;
      }
      out.push(t);
    }
    out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
    return out.slice(0, MAX_VISIBLE);
  }, [modalOpen, rawToasts, dismissedIds, now, graceUntil]);

  // Manage popover="manual" visibility without stealing focus
  useEffect(() => {
    const tray = trayRef.current;
    if (!tray) return;

    const hasPopoverApi = 'popover' in HTMLElement.prototype && typeof tray.showPopover === 'function';
    if (visibleToasts.length > 0) {
      if (document.activeElement instanceof HTMLElement && !tray.contains(document.activeElement)) {
        priorFocusRef.current = document.activeElement;
      }
      if (hasPopoverApi) {
        try {
          if (!tray.matches(':popover-open')) {
            tray.showPopover();
          }
        } catch {
          tray.classList.add(':popover-open');
        }
      } else {
        tray.classList.add(':popover-open');
      }
    } else {
      if (hasPopoverApi) {
        try {
          if (tray.matches(':popover-open')) {
            tray.hidePopover();
          }
        } catch {
          tray.classList.remove(':popover-open');
        }
      } else {
        tray.classList.remove(':popover-open');
      }
    }
  }, [visibleToasts.length]);

  // Announce newly surfaced toast content via ariaNotify() with polite ARIA live fallback
  useEffect(() => {
    if (modalOpen) return;
    for (const toast of visibleToasts) {
      if (!announcedRef.current.has(toast.id)) {
        announcedRef.current.add(toast.id);
        const announcement = `${toast.title}: ${toast.message}`;
        const docWithNotify = document as unknown as {
          ariaNotify?: (text: string, opts?: { priority?: 'normal' | 'high' }) => void;
        };
        if (typeof docWithNotify.ariaNotify === 'function') {
          docWithNotify.ariaNotify(announcement, {
            priority: toast.severity === 'error' ? 'high' : 'normal',
          });
        } else {
          setLiveMessage(announcement);
        }
      }
    }
  }, [visibleToasts, modalOpen]);

  const handleDismiss = (toastId: string, index: number) => {
    const activeEl = document.activeElement;
    const isFocusedHere =
      activeEl instanceof HTMLElement && buttonRefs.current.get(toastId) === activeEl;

    const remaining = visibleToasts.filter((t) => t.id !== toastId);
    setDismissedIds((prev) => (prev.includes(toastId) ? prev : [...prev, toastId]));

    if (isFocusedHere) {
      requestAnimationFrame(() => {
        const nextToast = remaining[index] ?? remaining[index - 1];
        if (nextToast) {
          buttonRefs.current.get(nextToast.id)?.focus();
        } else if (priorFocusRef.current?.isConnected) {
          priorFocusRef.current.focus();
        }
      });
    }
  };

  return (
    <div role="region" aria-label="Circuit diagnostics notifications" className="pointer-events-none">
      {liveMessage && !modalOpen && (
        <>
          <p className="sr-only">Circuit notification announcements</p>
          <div id="eleclyra-toast-live" aria-live="polite" className="sr-only">
            {liveMessage}
          </div>
        </>
      )}

      <div
        ref={trayRef}
        {...({ popover: 'manual' } as Record<string, string>)}
        className="eleclyra-toast-tray pointer-events-none"
      >
        {visibleToasts.map((toast, idx) => {
          const isError = toast.severity === 'error';
          return (
            <div
              key={toast.id}
              className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3 py-2.5 shadow-2xl backdrop-blur-md ${
                isError
                  ? 'border-rose-500/50 bg-slate-950/92 text-rose-100 shadow-[0_8px_28px_rgba(244,63,94,0.22)]'
                  : 'border-amber-400/45 bg-slate-950/92 text-amber-100 shadow-[0_8px_24px_rgba(245,158,11,0.16)]'
              }`}
            >
              <span
                aria-hidden="true"
                className={`mt-0.5 shrink-0 ${isError ? 'text-rose-400' : 'text-amber-400'}`}
              >
                {toast.kind === 'burnout' ? (
                  <Flame className="h-4 w-4" />
                ) : isError ? (
                  <AlertOctagon className="h-4 w-4" />
                ) : (
                  <AlertTriangle className="h-4 w-4" />
                )}
              </span>

              <div className="min-w-0 flex-1 text-xs leading-snug">
                <div className={`font-semibold ${isError ? 'text-rose-200' : 'text-amber-200'}`}>
                  {toast.title}
                </div>
                <p className="mt-0.5 break-words text-[11px] text-slate-300">{toast.message}</p>
              </div>

              <button
                ref={(el) => {
                  if (el) buttonRefs.current.set(toast.id, el);
                  else buttonRefs.current.delete(toast.id);
                }}
                type="button"
                aria-label={`Close ${toast.title}`}
                onClick={() => handleDismiss(toast.id, idx)}
                className="shrink-0 rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
