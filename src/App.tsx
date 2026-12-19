import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Maximize2, Upload, ZoomIn, ZoomOut } from 'lucide-react';
import { AiAssistantPanel } from './components/AiAssistantPanel.tsx';
import { BottomInstrumentsDock } from './components/BottomInstrumentsDock.tsx';
import { ComponentPalette } from './components/ComponentPalette.tsx';
import { CustomIcStudioModal } from './components/CustomIcStudioModal.tsx';
import { DemoLauncherModal } from './components/DemoLauncherModal.tsx';
import { CanvasTools } from './components/CanvasTools.tsx';
import { DiagnosticsToasts } from './components/DiagnosticsToasts.tsx';
import { HintBar } from './components/HintBar.tsx';
import { PropertyInspector } from './components/PropertyInspector.tsx';
import { RegisterInspector } from './components/RegisterInspector.tsx';
import { SchematicArea, type SchematicAreaHandle } from './components/SchematicArea.tsx';
import { ShortcutsDialog } from './components/ShortcutsDialog.tsx';
import { TopToolbar } from './components/TopToolbar.tsx';
import { parseCustomIcFile } from './engine/customIc/packager.ts';
import { useCircuitStore } from './store/circuitStore.ts';
import { LEGACY_IC_SCHEMA } from './store/legacyName.ts';
import { LIMITS } from './security/limits.ts';
import { parseJsonSafe } from './security/safeJson.ts';
import { parseCircuitFile } from './types/circuit.ts';
import type { View3DHandle } from './view3d/View3D.tsx';
import { useBenchStore } from './workbench/benchStore.ts';
import { WorkbenchHost } from './workbench/WorkbenchHost.tsx';

const CodeStudioPanel = lazy(() => import('./components/CodeStudioPanel.tsx'));
// three.js + react-three-fiber are only downloaded the first time the user opens the 3D view
const View3D = lazy(() => import('./view3d/View3D.tsx'));

export function App() {
  const schematicRef = useRef<SchematicAreaHandle>(null);
  const view3dRef = useRef<View3DHandle>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [dragOverFile, setDragOverFile] = useState(false);

  const viewMode = useCircuitStore((s) => s.viewMode);
  const showCodeStudio = useCircuitStore((s) => s.showCodeStudio);
  const showAiAssistant = useCircuitStore((s) => s.showAiAssistant);
  const showCustomIcStudio = useCircuitStore((s) => s.showCustomIcStudio);
  const showDemoLauncher = useCircuitStore((s) => s.showDemoLauncher);
  const initWorker = useCircuitStore((s) => s.initWorker);
  const importDocument = useCircuitStore((s) => s.importDocument);

  // Initialize background simulation Web Worker once on mount
  useEffect(() => {
    initWorker();
  }, [initWorker]);

  // View-aware viewport commands (2D canvas vs 3D scene)
  const fitView = () => {
    if (useCircuitStore.getState().viewMode === '3d') view3dRef.current?.fitToScreen();
    else schematicRef.current?.fitToScreen();
  };
  const zoomInView = () => {
    if (useCircuitStore.getState().viewMode === '3d') view3dRef.current?.zoomIn();
    else schematicRef.current?.zoomIn();
  };
  const zoomOutView = () => {
    if (useCircuitStore.getState().viewMode === '3d') view3dRef.current?.zoomOut();
    else schematicRef.current?.zoomOut();
  };
  const rotatePlacementView = () => {
    if (useCircuitStore.getState().viewMode === '3d') view3dRef.current?.rotatePlacement();
    else schematicRef.current?.rotatePlacement();
  };

  // Global keyboard shortcuts (disabled when typing inside Monaco, inputs, textareas, selects, or open modal)
  useEffect(() => {
    let spacePanUsed = false;

    const isEditableTarget = (target: HTMLElement | null) =>
      Boolean(
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'BUTTON' ||
          target.isContentEditable ||
          target.closest('.monaco-editor') ||
          target.closest('dialog[open]')),
      );

    const onPointerDown = () => {
      spacePanUsed = true;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (isEditableTarget(target)) return;

      const st = useCircuitStore.getState();
      if (st.showDemoLauncher || st.showCustomIcStudio || useBenchStore.getState().open) return;

      if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat) spacePanUsed = false;
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) st.redo();
        else st.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        st.redo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        st.duplicateSelected();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        st.selectItems(
          st.document.components.map((c) => c.id),
          st.document.wires.map((w) => w.id),
        );
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        st.deleteSelected();
      } else if (e.key.toLowerCase() === 'r') {
        e.preventDefault();
        if (st.tool === 'place') {
          if (st.viewMode === '3d') view3dRef.current?.rotatePlacement();
          else schematicRef.current?.rotatePlacement();
        } else st.rotateSelected();
      } else if (e.key.toLowerCase() === 'w') {
        st.setTool('wire');
      } else if (e.key.toLowerCase() === 'v') {
        st.setTool('select');
      } else if (e.key.toLowerCase() === 'h') {
        st.setTool('pan');
      } else if (e.key.toLowerCase() === 'p') {
        st.setTool('probe');
      } else if (e.key.toLowerCase() === 'd') {
        st.setViewMode('2d');
        st.setTool('dmm');
      } else if (e.key.toLowerCase() === 'f') {
        if (st.viewMode === '3d') view3dRef.current?.fitToScreen();
        else schematicRef.current?.fitToScreen();
      } else if (e.key === '2') {
        st.setViewMode('2d');
      } else if (e.key === '3') {
        st.setViewMode('3d');
      } else if (e.key.toLowerCase() === 'g') {
        st.setShowRegisterInspector(!st.showRegisterInspector);
      } else if (e.key.toLowerCase() === 's') {
        st.setShowInstrumentsDock(!st.showInstrumentsDock);
      } else if (e.key.toLowerCase() === 'i') {
        st.setShowCodeStudio(!st.showCodeStudio);
      } else if (e.key.toLowerCase() === 'm') {
        st.setShowDemoLauncher(true);
      } else if (e.key === '?' || e.key === 'F1') {
        e.preventDefault();
        setShortcutsOpen(true);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const target = e.target as HTMLElement | null;
      if (isEditableTarget(target)) return;
      const st = useCircuitStore.getState();
      if (st.showDemoLauncher || st.showCustomIcStudio || useBenchStore.getState().open) return;
      if (!spacePanUsed) {
        st.setRunning(!st.running);
      }
      spacePanUsed = false;
    };

    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  const handleDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (!dragOverFile) setDragOverFile(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget === e.target) {
      setDragOverFile(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOverFile(false);
    const file = e.dataTransfer?.files?.[0];
    if (!file || file.size > LIMITS.maxFileBytes) return;
    try {
      const text = await file.text();
      const rawObj = parseJsonSafe(text) as Record<string, unknown>;
      if (file.name.endsWith('.ic.json') || rawObj.schema === 'eleclyra.ic.v1' || rawObj.schema === LEGACY_IC_SCHEMA) {
        const ic = parseCustomIcFile(text);
        const st = useCircuitStore.getState();
        st.registerCustomIc(ic);
        st.setTool('place', 'custom_ic', ic.id);
        return;
      }
      const parsed = parseCircuitFile(text);
      importDocument(parsed.document);
      if (parsed.camera) {
        requestAnimationFrame(() => schematicRef.current?.setCamera(parsed.camera!));
      } else {
        requestAnimationFrame(() => schematicRef.current?.fitToScreen());
      }
      if (useCircuitStore.getState().viewMode === '3d') {
        requestAnimationFrame(() => view3dRef.current?.fitToScreen());
      }
    } catch {
      // Ignore invalid drop payload
    }
  };

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="relative h-screen w-screen overflow-hidden bg-[#05080f] text-slate-100"
    >
      {/* Full-bleed 60fps Infinite Canvas Layer */}
      <SchematicArea ref={schematicRef} />

      {/* Interactive 3D board view (lazy: three.js loads on first use) */}
      {viewMode === '3d' && (
        <Suspense
          fallback={
            <div className="absolute inset-0 z-0 flex items-center justify-center bg-[#05080f] text-xs text-slate-400">
              Loading 3D engine…
            </div>
          }
        >
          <View3D ref={view3dRef} />
        </Suspense>
      )}

      {/* Translucent Glassmorphic Floating Workbench Layer */}
      <div className="pointer-events-none relative z-10 flex h-full w-full flex-col gap-2.5 p-2.5">
        <div className="pointer-events-auto">
          <TopToolbar
            onOpenShortcuts={() => setShortcutsOpen(true)}
            getCamera={() => schematicRef.current?.getCamera()}
            setCamera={(cam) => schematicRef.current?.setCamera(cam)}
          />
        </div>

        <div className="flex min-h-0 flex-1 gap-2.5">
          {/* Left Floating Component Library */}
          <div className="pointer-events-auto flex min-h-0">
            <ComponentPalette />
          </div>

          {/* Center Transparent Canvas Aperture + Bottom Floating Oscilloscope & Zoom HUD */}
          <div data-canvas-aperture className="flex min-w-0 flex-1 flex-col gap-2">
            <CanvasTools onRotatePlacement={rotatePlacementView} onFitView={fitView} />
            <div className="flex-1" />
            <HintBar />
            <div className="flex items-end justify-end">
              <div className="glass-panel pointer-events-auto flex flex-col gap-1 rounded-xl border border-cyan-500/20 p-1 shadow-lg">
                <button
                  type="button"
                  onClick={zoomInView}
                  title="Zoom In"
                  className="rounded p-1.5 text-slate-300 hover:bg-slate-800 hover:text-cyan-300"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={zoomOutView}
                  title="Zoom Out"
                  className="rounded p-1.5 text-slate-300 hover:bg-slate-800 hover:text-cyan-300"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={fitView}
                  title="Fit Schematic (F)"
                  className="rounded p-1.5 text-slate-300 hover:bg-slate-800 hover:text-cyan-300"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="pointer-events-auto">
              <BottomInstrumentsDock />
            </div>
          </div>

          {/* Right Floating Inspector & Code Studio */}
          <div className="pointer-events-auto flex min-h-0 gap-2.5">
            <RegisterInspector />
            <PropertyInspector />
            {showAiAssistant && <AiAssistantPanel onApplied={() => requestAnimationFrame(() => schematicRef.current?.fitToScreen())} />}
            {showCodeStudio && (
              <Suspense
                fallback={
                  <aside className="glass-panel flex w-[410px] shrink-0 items-center justify-center rounded-xl border border-purple-500/25 text-xs text-slate-400">
                    Loading Monaco Code Studio...
                  </aside>
                }
              >
                <CodeStudioPanel />
              </Suspense>
            )}
          </div>
        </div>
      </div>

      {/* Drag-and-Drop .circuit.json Overlay */}
      {dragOverFile && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-md">
          <div className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-cyan-400 bg-slate-900/90 px-10 py-8 shadow-[0_0_40px_rgba(0,240,255,0.28)]">
            <Upload className="h-10 w-10 text-cyan-400" />
            <div className="text-sm font-bold tracking-wide text-cyan-200">
              Drop <span className="font-mono">.circuit.json</span> or{' '}
              <span className="font-mono">.ic.json</span> to Import
            </div>
          </div>
        </div>
      )}

      <DiagnosticsToasts modalOpen={showDemoLauncher || showCustomIcStudio || shortcutsOpen} />
      <DemoLauncherModal onLoadedPreset={() => schematicRef.current?.fitToScreen()} />
      <CustomIcStudioModal />
      <WorkbenchHost />
      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}

export default App;
