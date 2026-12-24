import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useReturnFocus } from './useReturnFocus';

interface ShortcutsDialogProps {
  open: boolean;
  onClose: () => void;
}

export function ShortcutsDialog({ open, onClose }: ShortcutsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useReturnFocus(open);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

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

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="shortcuts-dialog-title" aria-modal="true"
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
      className="m-auto w-full max-w-lg rounded-xl border border-cyan-500/30 bg-slate-950/95 p-0 text-slate-100 shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
        <h1 id="shortcuts-dialog-title" className="text-sm font-bold tracking-wide text-cyan-300">
          Eleclyra Workbench Guide
        </h1>
        <form method="dialog">
          <button
            type="submit"
            value="close"
            autoFocus
            aria-label="Close guide"
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </form>
      </div>

      <div className="space-y-4 p-5 text-xs leading-relaxed text-slate-300">
        <div>
          <h2 className="mb-1.5 font-semibold text-slate-100">Physics &amp; Compute Kernels</h2>
          <ul className="list-disc space-y-1 pl-4 text-slate-400">
            <li>
              <strong className="text-slate-200">MNA Analog Solver:</strong> Newton-Raphson + LU
              factorization with Backward-Euler reactive models, Shockley LEDs/Diodes, Ebers-Moll
              BJTs, Shichman-Hodges MOSFETs, and Op-Amps.
            </li>
            <li>
              <strong className="text-slate-200">WASM RISC-V MCU:</strong> Real RV32IM binary
              WebAssembly core running compiled Arduino-C or RISC-V assembly with MMIO GPIO,
              hardware PWM, 10-bit ADC, timers, and UART.
            </li>
            <li>
              <strong className="text-slate-200">Event-Driven FPGA:</strong> Behavioral Verilog
              synthesizer compiling combinational LUTs and edge-triggered DFFs into mixed-signal
              CMOS drivers.
            </li>
          </ul>
        </div>

        <div>
          <h2 className="mb-1.5 font-semibold text-slate-100">Keyboard &amp; Canvas Controls</h2>
          <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
            <div className="rounded bg-slate-900 px-2 py-1">
              <kbd className="text-cyan-300">Click Pin</kbd> Start / Finish Wire
            </div>
            <div className="rounded bg-slate-900 px-2 py-1">
              <kbd className="text-cyan-300">Drag / Wheel</kbd> Pan &amp; Zoom
            </div>
            <div className="rounded bg-slate-900 px-2 py-1">
              <kbd className="text-cyan-300">Shift + Drag</kbd> Box Select
            </div>
            <div className="rounded bg-slate-900 px-2 py-1">
              <kbd className="text-cyan-300">R</kbd> Rotate Selected / Ghost
            </div>
            <div className="rounded bg-slate-900 px-2 py-1">
              <kbd className="text-cyan-300">Ctrl+D</kbd> Duplicate Selected
            </div>
            <div className="rounded bg-slate-900 px-2 py-1">
              <kbd className="text-cyan-300">Ctrl+Z / Y</kbd> Undo / Redo
            </div>
            <div className="rounded bg-slate-900 px-2 py-1">
              <kbd className="text-cyan-300">W / P / V / H</kbd> Wire / Probe / Select / Pan
            </div>
            <div className="rounded bg-slate-900 px-2 py-1">
              <kbd className="text-cyan-300">D</kbd> Probe with DMM (red, then black)
            </div>
            <div className="rounded bg-slate-900 px-2 py-1">
              <kbd className="text-cyan-300">Space (tap)</kbd> Run / Pause Simulation
            </div>
            <div className="rounded bg-slate-900 px-2 py-1">
              <kbd className="text-cyan-300">Space + Drag</kbd> Infinite Canvas Pan
            </div>
            <div className="rounded bg-slate-900 px-2 py-1">
              <kbd className="text-cyan-300">F</kbd> Fit Schematic to Screen
            </div>
            <div className="rounded bg-slate-900 px-2 py-1">
              <kbd className="text-cyan-300">S / I / M / ?</kbd> Scope / IDE / Demos / Help
            </div>
            <div className="rounded bg-slate-900 px-2 py-1">
              <kbd className="text-cyan-300">2 / 3</kbd> 2D Schematic / 3D Board View
            </div>
            <div className="rounded bg-slate-900 px-2 py-1">
              <kbd className="text-cyan-300">G</kbd> MCU Register Inspector
            </div>
            <div className="rounded bg-slate-900 px-2 py-1">
              <kbd className="text-cyan-300">Esc</kbd> Cancel Active Tool / Wire
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
}
