import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Maximize2, PanelLeftOpen, Upload, ZoomIn, ZoomOut } from 'lucide-react';
import { ComponentPalette } from './components/ComponentPalette.tsx';
import { CanvasTools } from './components/CanvasTools.tsx';
import { DiagnosticsToasts } from './components/DiagnosticsToasts.tsx';
import { HintBar } from './components/HintBar.tsx';
import { RightDock } from './components/RightDock.tsx';
import { COMPACT_QUERY, useMediaQuery } from './components/useMediaQuery.ts';
import { SchematicArea, type SchematicAreaHandle } from './components/SchematicArea.tsx';
import { ShortcutsDialog } from './components/ShortcutsDialog.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { PanelBoundary } from './components/PanelBoundary.tsx';
import { StorageWarning } from './components/StorageWarning.tsx';
import { HelpHost } from './components/HelpHost.tsx';
import { openHelp } from './help/events.ts';
import { useLessons } from './lessons/lessonsStore.ts';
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
import { SharedLinkPrompt } from './share/SharedLinkPrompt.tsx';

const ZOOM_BTN = 'rounded-lg p-1.5 text-slate-300 transition hover:bg-slate-800 hover:text-cyan-300';

// three.js + react-three-fiber are only downloaded the first time the user opens the 3D view
const BreadboardView = lazy(() => import('./components/BreadboardView.tsx'));
const View3D = lazy(() => import('./view3d/View3D.tsx'));
// Dialogs and panels download on first open, then stay mounted so their drafts survive
const CustomIcStudioModal = lazy(() =>
  import('./components/CustomIcStudioModal.tsx').then((m) => ({ default: m.CustomIcStudioModal })),
);
const DemoLauncherModal = lazy(() =>
  import('./components/DemoLauncherModal.tsx').then((m) => ({ default: m.DemoLauncherModal })),
);
const BottomInstrumentsDock = lazy(() =>
  import('./components/BottomInstrumentsDock.tsx').then((m) => ({ default: m.BottomInstrumentsDock })),
);
const LessonsPanel = lazy(() => import('./components/LessonsPanel.tsx').then((m) => ({ default: m.LessonsPanel })));

function useOnceTrue(flag: boolean): boolean {
  const [seen, setSeen] = useState(flag);
  if (flag && !seen) setSeen(true);
  return seen || flag;
}

export function App() {
  const schematicRef = useRef<SchematicAreaHandle>(null);
  const view3dRef = useRef<View3DHandle>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [breadboardOpen, setBreadboardOpen] = useState(false);
  const [dragOverFile, setDragOverFile] = useState(false);

  const viewMode = useCircuitStore((s) => s.viewMode);
  const showPalette = useCircuitStore((s) => s.showPalette);
  const rightDrawerOpen = useCircuitStore((s) => s.rightDrawerOpen);
  const tool = useCircuitStore((s) => s.tool);
  const placingKey = useCircuitStore((s) => `${s.placingType}|${s.placingPartLabel}|${s.placingCustomIcId}`);
  const compact = useMediaQuery(COMPACT_QUERY);
  const showCustomIcStudio = useCircuitStore((s) => s.showCustomIcStudio);
  const showDemoLauncher = useCircuitStore((s) => s.showDemoLauncher);
  const studioUsed = useOnceTrue(showCustomIcStudio);
  const demosUsed = useOnceTrue(showDemoLauncher);
  const lessonsUsed = useOnceTrue(useLessons((s) => s.open));
  const dockUsed = useOnceTrue(useCircuitStore((s) => s.showInstrumentsDock));
  const initWorker = useCircuitStore((s) => s.initWorker);
  const importDocument = useCircuitStore((s) => s.importDocument);

  // Initialize background simulation Web Worker once on mount
  useEffect(() => {
    initWorker();
  }, [initWorker]);

  // Below 1024px the library is a drawer: closed by default, and it gets out of the way of the board
  useEffect(() => {
    useCircuitStore.getState().setShowPalette(!compact);
  }, [compact]);
  useEffect(() => {
    if (compact && (rightDrawerOpen || tool === 'place')) useCircuitStore.getState().setShowPalette(false);
  }, [compact, rightDrawerOpen, tool, placingKey]);

  // Notifications sit just above the hint row, centred on the board, so they never cover a panel header
  useEffect(() => {
    const free = window.document.querySelector('[data-canvas-free]');
    if (!free) return;
    const place = () => {
      const r = free.getBoundingClientRect();
      const root = window.document.documentElement.style;
      root.setProperty('--toast-bottom', `${Math.max(12, window.innerHeight - r.bottom + 4)}px`);
      root.setProperty('--toast-x', `${r.left + r.width / 2}px`);
    };
    const observer = new ResizeObserver(place);
    observer.observe(free);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
    };
  }, []);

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
          target.isContentEditable ||
          target.closest('.monaco-editor') ||
          target.closest('dialog[open]')),
      );

    // a focused button keeps Space / Enter for itself; every other shortcut still reaches the board
    const isButtonActivation = (e: KeyboardEvent) =>
      (e.code === 'Space' || e.key === 'Enter') && (e.target as HTMLElement | null)?.tagName === 'BUTTON';

    const onPointerDown = () => {
      spacePanUsed = true;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (isEditableTarget(target) || isButtonActivation(e)) return;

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
      if (e.ctrlKey || e.metaKey) {
        const key = e.key.toLowerCase();
        const picked = st.selectedCompIds.length + st.selectedWireIds.length > 0;
        // text highlighted on the page is still copied by the browser
        if ((key === 'c' || key === 'x') && picked && !window.getSelection()?.toString()) {
          e.preventDefault();
          st.copySelected();
          if (key === 'x') st.deleteSelected();
        } else if (key === 'v' && st.clipboard) {
          e.preventDefault();
          st.pasteClipboard();
        }
        // other Ctrl / Cmd chords belong to the browser, never to the single-letter tools
        return;
      }
      if (e.altKey) return;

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
        st.togglePanel('regs');
      } else if (e.key.toLowerCase() === 's') {
        st.setShowInstrumentsDock(!st.showInstrumentsDock);
      } else if (e.key.toLowerCase() === 'i') {
        st.togglePanel('code');
      } else if (e.key.toLowerCase() === 'm') {
        st.setShowDemoLauncher(true);
      } else if (e.key === 'F1') {
        e.preventDefault();
        openHelp();
      } else if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen(true);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const target = e.target as HTMLElement | null;
      if (isEditableTarget(target) || isButtonActivation(e)) return;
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
    if (!file) return;
    if (file.size > LIMITS.maxFileBytes) return window.alert(`${file.name} is too large to import.`);
    try {
      const text = await file.text();
      const rawObj = parseJsonSafe(text) as Record<string, unknown>;
      if (file.name.endsWith('.ic.json') || rawObj.schema === 'eleclyra.ic.v1' || rawObj.schema === LEGACY_IC_SCHEMA) {
        const ic = parseCustomIcFile(text);
        const st = useCircuitStore.getState();
        st.setTool('place', 'custom_ic', st.importCustomIc(ic));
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
    } catch (err) {
      window.alert(`Could not open ${file.name}: ${err instanceof Error ? err.message : 'not a circuit file'}`);
    }
  };

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="relative h-dvh w-screen overflow-clip bg-[#05080f] text-slate-100"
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
          <ErrorBoundary variant="view3d">
            <View3D ref={view3dRef} />
          </ErrorBoundary>
        </Suspense>
      )}

      {/* Translucent Glassmorphic Floating Workbench Layer */}
      <div className="pointer-events-none relative z-10 flex h-full w-full flex-col gap-2.5 p-2.5">
        <div className="pointer-events-auto">
          <TopToolbar
            onOpenShortcuts={() => setShortcutsOpen(true)}
            onOpenBreadboard={() => setBreadboardOpen(true)}
            getCamera={() => schematicRef.current?.getCamera()}
            setCamera={(cam) => schematicRef.current?.setCamera(cam)}
          />
        </div>

        <div className="relative flex min-h-0 flex-1 gap-2.5">
          {/* Left: component library (a drawer below 1024px). Stays mounted when hidden so search state survives */}
          <div className={`eleclyra-left pointer-events-auto min-h-0 ${showPalette ? 'flex' : 'hidden'}`}>
            <PanelBoundary name="Part library">
              <ComponentPalette />
            </PanelBoundary>
          </div>

          {/* Centre: drawing tools, free board, hint + zoom row, instruments dock */}
          <div data-canvas-aperture className="@container flex min-w-0 flex-1 flex-col gap-2">
            <PanelBoundary name="Drawing tools">
              <CanvasTools onRotatePlacement={rotatePlacementView} onFitView={fitView} />
            </PanelBoundary>
            <div data-canvas-free className="relative min-h-0 flex-1">
              {!showPalette && (
                <button
                  type="button"
                  data-testid="open-palette"
                  onClick={() => {
                    useCircuitStore.getState().setRightDrawerOpen(false);
                    useCircuitStore.getState().setShowPalette(true);
                  }}
                  title="Show the component library"
                  className="eleclyra-btn pointer-events-auto absolute top-0 left-0 border-cyan-500/40 bg-slate-950/90 text-cyan-200 shadow-lg"
                >
                  <PanelLeftOpen className="h-3.5 w-3.5" />
                  Parts
                </button>
              )}
            </div>
            <div className="flex items-end gap-2">
              <div className="flex min-w-0 flex-1 justify-center">
                <HintBar />
              </div>
              <div className="glass-panel pointer-events-auto flex shrink-0 gap-0.5 rounded-xl border border-cyan-500/20 p-1 shadow-lg">
                <button type="button" onClick={zoomInView} title="Zoom In" className={ZOOM_BTN}>
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <button type="button" onClick={zoomOutView} title="Zoom Out" className={ZOOM_BTN}>
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <button type="button" onClick={fitView} title="Fit Schematic (F)" className={ZOOM_BTN}>
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="pointer-events-auto">
              <PanelBoundary name="Instruments" onClose={() => useCircuitStore.getState().setShowInstrumentsDock(false)}>
                {dockUsed && (
                  <Suspense fallback={null}>
                    <BottomInstrumentsDock />
                  </Suspense>
                )}
              </PanelBoundary>
            </div>
          </div>

          {/* Right: one slot for Inspector / Code / AI / Regs */}
          <PanelBoundary name="Lessons">
            {lessonsUsed && (
              <Suspense fallback={null}>
                <LessonsPanel onLoaded={() => schematicRef.current?.fitToScreen()} />
              </Suspense>
            )}
          </PanelBoundary>
          <RightDock onAiApplied={() => requestAnimationFrame(() => schematicRef.current?.fitToScreen())} />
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

      <StorageWarning />
      <DiagnosticsToasts modalOpen={showDemoLauncher || showCustomIcStudio || shortcutsOpen} />
      <PanelBoundary name="Demo launcher" floating onClose={() => useCircuitStore.getState().setShowDemoLauncher(false)}>
        {demosUsed && (
          <Suspense fallback={null}>
            <DemoLauncherModal onLoadedPreset={() => schematicRef.current?.fitToScreen()} />
          </Suspense>
        )}
      </PanelBoundary>
      <PanelBoundary name="Custom IC studio" floating onClose={() => useCircuitStore.getState().setShowCustomIcStudio(false)}>
        {studioUsed && (
          <Suspense fallback={null}>
            <CustomIcStudioModal />
          </Suspense>
        )}
      </PanelBoundary>
      <PanelBoundary name="Workbench" floating onClose={() => useBenchStore.getState().setOpen(false)}>
        <WorkbenchHost />
      </PanelBoundary>
      <PanelBoundary name="Shortcuts" floating onClose={() => setShortcutsOpen(false)}>
        <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      </PanelBoundary>
      <PanelBoundary name="Help" floating>
        <HelpHost />
      </PanelBoundary>
      <PanelBoundary name="Breadboard" floating onClose={() => setBreadboardOpen(false)}>
        {breadboardOpen && (
          <Suspense fallback={null}>
            <BreadboardView open onClose={() => setBreadboardOpen(false)} />
          </Suspense>
        )}
      </PanelBoundary>
      <PanelBoundary name="Shared link" floating>
        <SharedLinkPrompt
          onLoaded={() => schematicRef.current?.fitToScreen()} />
      </PanelBoundary>
    </div>
  );
}

export default App;
