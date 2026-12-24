import { Lightbulb } from 'lucide-react';
import { useCircuitStore } from '../store/circuitStore.ts';

/** One plain sentence saying what to do next, following whatever the user is doing right now */
export function HintBar() {
  const tool = useCircuitStore((s) => s.tool);
  const viewMode = useCircuitStore((s) => s.viewMode);
  const running = useCircuitStore((s) => s.running);
  const partCount = useCircuitStore((s) => s.document.components.length);
  const wireCount = useCircuitStore((s) => s.document.wires.length);
  const selected = useCircuitStore((s) =>
    s.selectedCompIds.length === 1 ? s.document.components.find((c) => c.id === s.selectedCompIds[0])?.label : undefined,
  );
  const selectedWires = useCircuitStore((s) => s.selectedWireIds.length);
  const selectedParts = useCircuitStore((s) => s.selectedCompIds.length);
  const dmmStep = useCircuitStore((s) => s.dmmStep);

  let hint: string;
  if (tool === 'place') hint = 'Click the board to put the part down. R turns it, right-click or Esc stops placing.';
  else if (tool === 'wire') hint = 'Click a pin (the small circle) to start the wire, then click the pin it should reach. Esc cancels.';
  else if (tool === 'probe') hint = 'Click a wire or pin to draw its voltage on the graph below.';
  else if (tool === 'dmm')
    hint =
      dmmStep === 'red'
        ? 'Meter: click a pin or wire for the RED lead. Esc cancels.'
        : 'Meter: now click a pin or wire for the BLACK (COM) lead. Esc stops.';
  else if (tool === 'pan') hint = 'Drag to move around. Scroll to zoom. Press V to go back to selecting.';
  else if (selectedParts + selectedWires > 1 && selectedParts > 0)
    hint = `${selectedParts} parts and ${selectedWires} wires selected: drag a part to move them, Ctrl+D copies, Delete removes.`;
  else if (selected) hint = `${selected} selected: drag to move it, R turns it, Delete removes it. Change its values in the Inspector.`;
  else if (selectedWires > 0)
    hint = selectedWires > 1 ? `${selectedWires} wires selected: press Delete to remove them.` : 'Wire selected: press Delete to remove it.';
  else if (partCount === 0) hint = 'Start here: pick a part from the library, then click the board.';
  else if (wireCount === 0) hint = 'Connect parts: click a pin, then click another pin. Every circuit needs a Ground.';
  else if (!running) hint = 'Paused. Press Run (or Space) to power the circuit.';
  else if (viewMode === '3d') hint = '3D: drag to look around, scroll to zoom, click a part to see its readings.';
  else hint = 'Running. Click any part to see its voltage and current, or pick a new part from the library.';

  return (
    <div
      data-testid="hint-bar"
      className="glass-panel pointer-events-none flex max-w-full items-center gap-2 rounded-xl border border-amber-400/30 px-3 py-1.5 text-xs text-slate-100 shadow-lg @max-[22rem]:hidden"
    >
      <Lightbulb className="h-3.5 w-3.5 shrink-0 text-amber-300" />
      <span>{hint}</span>
    </div>
  );
}
