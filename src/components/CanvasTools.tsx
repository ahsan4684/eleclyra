import { Activity, Gauge, Hand, Maximize2, MousePointer2, Redo2, RotateCw, Trash2, Undo2, Waypoints } from 'lucide-react';
import { useCircuitStore } from '../store/circuitStore.ts';

interface CanvasToolsProps {
  onRotatePlacement: () => void;
  onFitView: () => void;
}

/** The drawing tools, with names, sitting on the board where they are used */
export function CanvasTools({ onRotatePlacement, onFitView }: CanvasToolsProps) {
  const tool = useCircuitStore((s) => s.tool);
  const setTool = useCircuitStore((s) => s.setTool);
  const rotateSelected = useCircuitStore((s) => s.rotateSelected);
  const deleteSelected = useCircuitStore((s) => s.deleteSelected);
  const undo = useCircuitStore((s) => s.undo);
  const redo = useCircuitStore((s) => s.redo);
  const hasSelection = useCircuitStore((s) => s.selectedCompIds.length + s.selectedWireIds.length > 0);
  const canUndo = useCircuitStore((s) => s.undoStack.length > 0);
  const canRedo = useCircuitStore((s) => s.redoStack.length > 0);

  const item = (
    label: string,
    title: string,
    Icon: typeof Hand,
    onClick: () => void,
    options: { active?: boolean; disabled?: boolean; ariaLabel?: string } = {},
  ) => (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={options.ariaLabel}
      disabled={options.disabled}
      className={`flex shrink-0 flex-col items-center gap-0.5 rounded-lg px-1.5 py-1.5 text-[11px] font-medium whitespace-nowrap transition disabled:opacity-35 @min-[35rem]:min-w-12 @min-[35rem]:py-1 ${
        options.active ? 'bg-cyan-500/25 text-cyan-200' : 'text-slate-300 hover:bg-slate-800 hover:text-cyan-200'
      }`}
    >
      <Icon className="h-4 w-4" />
      <span className="sr-only @min-[35rem]:not-sr-only">{label}</span>
    </button>
  );

  return (
    <div
      role="toolbar"
      aria-label="Drawing tools"
      className="glass-panel pointer-events-auto flex max-w-full shrink-0 gap-0.5 self-center overflow-x-auto rounded-xl border border-cyan-500/20 p-1 shadow-lg [scrollbar-width:none]"
    >
      {item('Select', 'Select / Drag / Box-Select (V)', MousePointer2, () => setTool('select'), { active: tool === 'select' })}
      {item('Move view', 'Pan Viewport (H or Space+Drag)', Hand, () => setTool('pan'), { active: tool === 'pan' })}
      {item('Wire', 'Draw Wire (W)', Waypoints, () => setTool('wire'), { active: tool === 'wire' })}
      {item(
        'Meter',
        'Probe with DMM (D)',
        Gauge,
        () => {
          useCircuitStore.getState().setViewMode('2d');
          setTool('dmm');
        },
        { active: tool === 'dmm', ariaLabel: 'Probe with DMM' },
      )}
      {item('Graph', 'Attach Oscilloscope Probe (P)', Activity, () => setTool('probe'), { active: tool === 'probe' })}
      {item('Turn', 'Rotate 90° (R)', RotateCw, () => (tool === 'place' ? onRotatePlacement() : rotateSelected()))}
      {item('Delete', 'Delete Selected (Del)', Trash2, deleteSelected, { disabled: !hasSelection })}
      {item('Undo', 'Undo (Ctrl+Z)', Undo2, undo, { disabled: !canUndo })}
      {item('Redo', 'Redo (Ctrl+Y)', Redo2, redo, { disabled: !canRedo })}
      {item('Show all', 'Fit Circuit to Viewport (F)', Maximize2, onFitView)}
    </div>
  );
}
