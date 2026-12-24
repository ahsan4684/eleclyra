import { useEffect, useImperativeHandle, useRef, forwardRef } from 'react';
import { SchematicViewport } from '../canvas/SchematicViewport.ts';
import { liveSimRef, useCircuitStore } from '../store/circuitStore.ts';
import { registerTestViewport, unregisterTestViewport } from '../test/testHook.ts';
import type { CircuitCameraSchema } from '../types/circuit.ts';

export interface SchematicAreaHandle {
  fitToScreen: () => void;
  rotatePlacement: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  getCamera: () => CircuitCameraSchema | undefined;
  setCamera: (cam: CircuitCameraSchema) => void;
}

export const SchematicArea = forwardRef<SchematicAreaHandle>(function SchematicArea(_props, ref) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewportRef = useRef<SchematicViewport | null>(null);
  const activePresetId = useCircuitStore((s) => s.activePresetId);
  const tool = useCircuitStore((s) => s.tool);
  const viewMode = useCircuitStore((s) => s.viewMode);

  // Stop the 2D render loop while the 3D view is showing (camera/interaction state is preserved)
  useEffect(() => {
    viewportRef.current?.setPaused(viewMode === '3d');
  }, [viewMode]);

  useImperativeHandle(ref, () => ({
    fitToScreen: () => viewportRef.current?.fitToScreen(),
    rotatePlacement: () => viewportRef.current?.rotatePlacement(),
    zoomIn: () => viewportRef.current?.zoomBy(1.2),
    zoomOut: () => viewportRef.current?.zoomBy(1 / 1.2),
    getCamera: () => viewportRef.current?.getCamera(),
    setCamera: (cam: CircuitCameraSchema) => viewportRef.current?.setCamera(cam),
  }));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const vp = new SchematicViewport(canvas, {
      getDocument: () => useCircuitStore.getState().document,
      getSimData: () => liveSimRef.current,
      getTool: () => useCircuitStore.getState().tool,
      getPlacingType: () => useCircuitStore.getState().placingType,
      getPlacingCustomIc: () => {
        const st = useCircuitStore.getState();
        return st.placingCustomIcId
          ? st.customIcLibrary.find((ic) => ic.id === st.placingCustomIcId) ?? null
          : null;
      },
      getSelectedIds: () => new Set(useCircuitStore.getState().selectedCompIds),
      getSelectedWireIds: () => new Set(useCircuitStore.getState().selectedWireIds),
      getActiveProbeIndex: () => useCircuitStore.getState().activeProbeIndex,
      onSelect: (cIds, wIds) => useCircuitStore.getState().selectItems(cIds, wIds),
      onAddComponent: (type, x, y, rot) =>
        useCircuitStore.getState().addComponent(type, x, y, rot),
      onMoveComponents: (moves, commit) =>
        useCircuitStore.getState().moveComponents(moves, commit),
      onAddWire: (points) => useCircuitStore.getState().addWire(points),
      onToggleInteractiveProp: (id, key, val) =>
        useCircuitStore.getState().updateComponentProp(id, key, val, false),
      onAttachProbe: (ch, targetKey) =>
        useCircuitStore.getState().attachProbe(ch, targetKey),
      onCancelTool: () => useCircuitStore.getState().setTool('select'),
      onDmmProbe: (target) => useCircuitStore.getState().probeDmm(target),
      onFpsUpdate: (fps) => useCircuitStore.getState().setFps(fps),
    });

    viewportRef.current = vp;
    vp.setPaused(useCircuitStore.getState().viewMode === '3d');
    registerTestViewport(canvas, () => vp.getCamera());
    requestAnimationFrame(() => vp.fitToScreen());

    return () => {
      unregisterTestViewport(canvas);
      vp.destroy();
      viewportRef.current = null;
    };
  }, []);

  // Auto-fit view whenever a new preset is loaded
  useEffect(() => {
    const id = requestAnimationFrame(() => viewportRef.current?.fitToScreen());
    return () => cancelAnimationFrame(id);
  }, [activePresetId]);

  const cursorClass =
    tool === 'wire' || tool === 'place' || tool === 'probe' || tool === 'dmm'
      ? 'cursor-crosshair'
      : tool === 'pan'
        ? 'cursor-grab active:cursor-grabbing'
        : 'cursor-default';

  return (
    <div
      className={`absolute inset-0 z-0 overflow-clip bg-[#05080f] ${viewMode === '3d' ? 'pointer-events-none invisible' : ''}`}
      aria-hidden={viewMode === '3d'}
    >
      <canvas
        ref={canvasRef}
        tabIndex={0}
        aria-label="Schematic Circuit Viewport"
        className={`block h-full w-full outline-none ${cursorClass}`}
      />
    </div>
  );
});
