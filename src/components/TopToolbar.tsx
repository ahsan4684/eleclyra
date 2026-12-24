import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ProblemsButton } from './ProblemsPanel.tsx';
import { openHelp } from '../help/events.ts';
import { useLessons } from '../lessons/lessonsStore.ts';

const ImportNetlistModal = lazy(() => import('./ImportNetlistModal.tsx').then((m) => ({ default: m.ImportNetlistModal })));
const AnalysisPanel = lazy(() => import('./AnalysisPanel.tsx').then((m) => ({ default: m.AnalysisPanel })));
const ExportShareModal = lazy(() => import('./ExportShareModal.tsx').then((m) => ({ default: m.ExportShareModal })));
import {
  Activity,
  Binary,
  CircuitBoard,
  Code2,
  Cpu,
  Cuboid,
  Download,
  FolderOpen,
  Grid2x2,
  HelpCircle,
  MoreHorizontal,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Sparkles,
  TableProperties,
  Upload,
  type LucideIcon,
} from 'lucide-react';
import { compileNetlist } from '../engine/netlist.ts';
import { PRESET_CIRCUITS } from '../engine/presets.ts';
import { clockHz } from '../engine/clockFreq.ts';
import { FilesModal } from './FilesModal.tsx';
import { downloadBlob, exportFileName } from '../export/download.ts';
import { useMediaQuery } from './useMediaQuery.ts';
import { useCircuitStore } from '../store/circuitStore.ts';
import { useBenchStore } from '../workbench/benchStore.ts';
import { LIMITS } from '../security/limits.ts';
import { parseCircuitFile, serializeCircuitFile, type CircuitCameraSchema } from '../types/circuit.ts';

interface TopToolbarProps {
  onOpenShortcuts: () => void;
  onOpenBreadboard: () => void;
  getCamera: () => CircuitCameraSchema | undefined;
  setCamera: (cam: CircuitCameraSchema) => void;
}

const SPEED_OPTIONS = [
  { label: '0.005× (5ms/s)', value: 0.005 },
  { label: '0.02× (20ms/s)', value: 0.02 },
  { label: '0.05× (50ms/s)', value: 0.05 },
  { label: '0.25× (250ms/s)', value: 0.25 },
  { label: '1.0× Real-Time', value: 1.0 },
  { label: '2.5× Turbo', value: 2.5 },
];

const IDLE = 'border-slate-700/80 bg-slate-900/70 text-slate-300 hover:text-slate-100';
/** Label beside the icon on wide screens, screen-reader only otherwise */
const LABEL = 'sr-only 2xl:not-sr-only';
const GROUP = 'flex items-center gap-0.5 rounded-lg border border-slate-700/70 bg-slate-900/75 p-0.5';
const ICON_BTN = 'rounded-md p-1.5 text-slate-300 transition hover:bg-slate-800';

export function TopToolbar({ onOpenShortcuts, onOpenBreadboard, getCamera, setCamera }: TopToolbarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [tool, setTool] = useState<'analysis' | 'share' | 'netlist' | null>(null);

  // Below 1280px Logic and Files move into "More"; below 640px so do most other buttons
  const roomy = useMediaQuery('(min-width: 1280px)');
  const phone = useMediaQuery('(max-width: 639.98px)');

  const document = useCircuitStore((s) => s.document);
  const activePresetId = useCircuitStore((s) => s.activePresetId);
  const running = useCircuitStore((s) => s.running);
  const speed = useCircuitStore((s) => s.speed);
  const achievedSpeed = useCircuitStore((s) => s.achievedSpeed);
  const codeErrorCount = useCircuitStore(
    (s) =>
      Object.values(s.mcuStates).reduce((n, m) => n + m.compileErrors.length, 0) +
      Object.values(s.fpgaStates).reduce((n, f) => n + f.compileErrors.length, 0),
  );
  const fastestClockHz = Math.max(0, ...document.components.filter((c) => c.type === 'clock').map((c) => clockHz(c.props)));
  const simTime = useCircuitStore((s) => s.simTime);
  const converged = useCircuitStore((s) => s.converged);
  const selectedCompCount = useCircuitStore((s) => s.selectedCompIds.length);
  const rightTab = useCircuitStore((s) => s.rightTab);
  const showCodeStudio = useCircuitStore((s) => s.showCodeStudio);
  const showAiAssistant = useCircuitStore((s) => s.showAiAssistant);
  const showRegisterInspector = useCircuitStore((s) => s.showRegisterInspector);
  const showInstrumentsDock = useCircuitStore((s) => s.showInstrumentsDock);
  const activeInstrumentTab = useCircuitStore((s) => s.activeInstrumentTab);
  const viewMode = useCircuitStore((s) => s.viewMode);

  const setViewMode = useCircuitStore((s) => s.setViewMode);
  const setShowDemoLauncher = useCircuitStore((s) => s.setShowDemoLauncher);
  const setShowCustomIcStudio = useCircuitStore((s) => s.setShowCustomIcStudio);
  const setRunning = useCircuitStore((s) => s.setRunning);
  const setSpeed = useCircuitStore((s) => s.setSpeed);
  const stepOnce = useCircuitStore((s) => s.stepOnce);
  const resetSim = useCircuitStore((s) => s.resetSim);
  const loadPreset = useCircuitStore((s) => s.loadPreset);
  const importDocument = useCircuitStore((s) => s.importDocument);
  const togglePanel = useCircuitStore((s) => s.togglePanel);
  const setShowInstrumentsDock = useCircuitStore((s) => s.setShowInstrumentsDock);
  const setActiveInstrumentTab = useCircuitStore((s) => s.setActiveInstrumentTab);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setMenuOpen(false);
      menuButtonRef.current?.focus();
    };
    // Move focus into the menu when it opens
    menuRef.current?.querySelector<HTMLElement>('button:not([disabled])')?.focus();
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const currentJson = () => {
    const netlist = compileNetlist(document.components, document.wires, document.customIcs);
    return JSON.stringify(serializeCircuitFile(document, netlist, getCamera()), null, 2);
  };
  const handleExport = () => {
    downloadBlob(exportFileName(document.name, '.circuit.json'), new Blob([currentJson()], { type: 'application/json' }));
  };
  const openJson = (txt: string) => {
    const parsed = parseCircuitFile(txt);
    importDocument(parsed.document);
    if (parsed.camera) requestAnimationFrame(() => setCamera(parsed.camera!));
  };
  const newBlank = () =>
    importDocument({
      version: 1,
      name: 'Untitled circuit',
      components: [],
      wires: [],
      probes: parseCircuitFile(JSON.stringify({ components: [], wires: [] })).document.probes,
    });

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > LIMITS.maxFileBytes) return window.alert(`${file.name} is too large to import.`);
    file.text().then((txt) => {
      try {
        openJson(txt);
      } catch (err) {
        window.alert(`Could not import ${file.name}: ${err instanceof Error ? err.message : 'not a circuit file'}`);
      }
    });
  };

  const formatSimTime = (t: number): string => {
    if (t < 1e-3) return `${(t * 1e6).toFixed(1)} µs`;
    if (t < 1) return `${(t * 1e3).toFixed(2)} ms`;
    return `${t.toFixed(3)} s`;
  };

  const scopeOn = showInstrumentsDock && activeInstrumentTab !== 'analyzer';
  const logicOn = showInstrumentsDock && activeInstrumentTab !== 'oscilloscope';
  const codeOn = showCodeStudio && rightTab === 'code';
  const aiOn = showAiAssistant && rightTab === 'ai';
  const regsOn = showRegisterInspector && rightTab === 'regs';

  const toggleInstrument = (tab: 'oscilloscope' | 'analyzer') => {
    if (showInstrumentsDock && activeInstrumentTab === tab) setShowInstrumentsDock(false);
    else setActiveInstrumentTab(tab);
  };

  const errorBadge = codeErrorCount > 0 && (
    <span
      role="status"
      data-testid="code-error-badge"
      title={`${codeErrorCount} compile error${codeErrorCount > 1 ? 's' : ''} in your firmware or Verilog: open Code to see them`}
      className="rounded-full bg-rose-500 px-1.5 text-[11px] leading-4 font-bold text-white"
    >
      {codeErrorCount}
    </span>
  );

  const speedSelect = (
    <select
      aria-label="Simulation Speed"
      title="Simulation Speed"
      value={speed}
      onChange={(e) => setSpeed(Number(e.target.value))}
      className="rounded bg-transparent px-1 py-1 font-mono text-[11px] text-slate-300 outline-none hover:text-cyan-300"
    >
      {SPEED_OPTIONS.map((opt) => (
        <option key={opt.value} value={opt.value} className="bg-slate-900 text-slate-100">
          {roomy || phone ? opt.label : `${opt.value}×`}
        </option>
      ))}
    </select>
  );

  const stepReset = (
    <>
      <button type="button" onClick={stepOnce} title="Single Simulation Step" aria-label="Single Simulation Step" className={`${ICON_BTN} hover:text-cyan-300`}>
        <SkipForward className="h-3.5 w-3.5" />
      </button>
      <button type="button" onClick={resetSim} title="Reset Simulation Time & State" aria-label="Reset Simulation Time & State" className={`${ICON_BTN} hover:text-amber-300`}>
        <RotateCcw className="h-3.5 w-3.5" />
      </button>
    </>
  );

  const toggle = (opts: {
    name: string;
    Icon: LucideIcon;
    on: boolean;
    onClass: string;
    onClick: () => void;
    title?: string;
    badge?: React.ReactNode;
  }) => (
    <button
      type="button"
      onClick={opts.onClick}
      title={opts.title}
      aria-pressed={opts.on}
      className={`eleclyra-btn ${opts.on ? opts.onClass : IDLE}`}
    >
      <opts.Icon className="h-3.5 w-3.5" />
      <span className={LABEL}>{opts.name}</span>
      {opts.badge}
    </button>
  );

  /** One row of the "More" menu. New features (Analyze, Share / Export, Problems …) get a row each. */
  const item = (
    name: string,
    Icon: LucideIcon,
    onClick: () => void,
    extra: React.ButtonHTMLAttributes<HTMLButtonElement> & { 'data-testid'?: string } = {},
    badge?: React.ReactNode,
  ) => (
    <button
      type="button"
      {...extra}
      onClick={() => {
        setMenuOpen(false);
        onClick();
      }}
      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition hover:bg-slate-800 ${
        extra['aria-pressed'] ? 'bg-cyan-500/15 text-cyan-200' : 'text-slate-200'
      }`}
    >
      <Icon className="h-4 w-4 shrink-0 text-cyan-300" />
      <span className="flex-1">{name}</span>
      {badge}
    </button>
  );

  const codeButton = toggle({
    name: 'Code',
    Icon: Code2,
    on: codeOn,
    onClass: 'border-purple-400/50 bg-purple-500/15 text-purple-200',
    onClick: () => togglePanel('code'),
    title: 'Code: firmware and Verilog editor (I)',
    badge: errorBadge,
  });
  const scopeButton = toggle({
    name: 'Scope',
    Icon: Activity,
    on: scopeOn,
    onClass: 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200',
    onClick: () => toggleInstrument('oscilloscope'),
    title: 'Toggle Multi-Channel Oscilloscope Dock',
  });
  const logicTitle = 'Toggle Protocol Logic Analyzer Dock (UART/I2C/SPI + VCD)';
  const aiTitle = 'AI assistant: describe a circuit or a program and let the AI build it';
  const filesTitle = 'Files: save, open, import, export and delete circuits';

  return (
    <header className="glass-panel relative z-40 flex h-12 shrink-0 items-center justify-between gap-1.5 rounded-xl border border-cyan-500/25 px-2 shadow-[0_8px_32px_rgba(0,0,0,0.6)] sm:gap-2 sm:px-3">
      {/* Left: brand and demo loader */}
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <div className="flex shrink-0 items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-cyan-400/40 bg-cyan-500/10 text-cyan-300 shadow-[0_0_14px_rgba(0,240,255,0.22)]">
            <Cpu className="h-4 w-4" />
          </div>
          <span className="hidden text-xs font-bold tracking-wider text-slate-100 xl:inline">
            ELEC<span className="text-cyan-400">LYRA</span>
          </span>
        </div>

        <div className="flex h-[1.875rem] min-w-0 items-stretch overflow-clip rounded-lg border border-slate-700/80 bg-slate-900/90 focus-within:border-cyan-400">
          <select
            aria-label="Load Preset Circuit"
            value={activePresetId}
            onChange={(e) => loadPreset(e.target.value)}
            className="w-full max-w-[13.75rem] min-w-0 truncate bg-slate-900 px-2 text-xs font-medium text-slate-100 outline-none md:w-36 lg:w-48 xl:w-56"
          >
            {PRESET_CIRCUITS.map((p) => (
              <option key={p.id} value={p.id}>
                [{p.badge}] {p.name}
              </option>
            ))}
            {activePresetId === 'custom' && <option value="custom">Custom Schematic</option>}
          </select>
          {!phone && (
            <button
              type="button"
              onClick={() => setShowDemoLauncher(true)}
              title="Open Interactive Demo Circuit Launcher"
              aria-label="Demos"
              className="shrink-0 border-l border-slate-700/80 bg-cyan-500/15 px-2 text-cyan-200 transition hover:bg-cyan-500/30"
            >
              <Sparkles className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Centre: simulation transport and view */}
      <div className="flex shrink-0 items-center gap-1.5">
        <div className={GROUP}>
          <button
            type="button"
            onClick={() => setRunning(!running)}
            title={running ? 'Pause Simulation (Space)' : 'Run Simulation (Space)'}
            className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold transition sm:px-2.5 ${
              running
                ? 'bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30'
                : 'bg-cyan-500/20 text-cyan-300 hover:bg-cyan-500/30'
            }`}
          >
            {running ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            <span className="sr-only sm:not-sr-only">{running ? 'Pause' : 'Run'}</span>
          </button>
          {!phone && stepReset}
          {!phone && speedSelect}
          {running && achievedSpeed < speed * 0.85 && (
            <span
              role="status"
              data-testid="speed-warning"
              title={`Slowed down to keep the FPGA clock and the other fast signals accurate. The simulation cannot keep up at ${speed}×, so it runs at about ${achievedSpeed.toFixed(3)}× and results stay correct. ${
                fastestClockHz > 5000
                  ? `A clock runs at ${Math.round(fastestClockHz)} Hz: pick a lower speed, or raise Slow-down on the Clock part.`
                  : 'Pick a lower speed.'
              }`}
              aria-label={`Slowed down to keep the simulation accurate: running at ${achievedSpeed.toFixed(3)} times real time`}
              className="cursor-help rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[11px] whitespace-nowrap text-amber-300"
            >
              ⚠<span className="hidden 2xl:inline"> {achievedSpeed < 0.1 ? achievedSpeed.toFixed(3) : achievedSpeed.toFixed(2)}× slowed</span>
            </span>
          )}
        </div>

        <div role="group" aria-label="View mode" className={GROUP}>
          {(
            [
              ['2d', '2D', Grid2x2, '2D Schematic View (2)', 'bg-cyan-500/25 text-cyan-200'],
              ['3d', '3D', Cuboid, '3D Board View (3)', 'bg-violet-500/25 text-violet-200'],
            ] as const
          ).map(([mode, name, Icon, title, onClass]) => (
            <button
              key={mode}
              type="button"
              onClick={() => setViewMode(mode)}
              aria-pressed={viewMode === mode}
              data-testid={`view-${mode}`}
              title={title}
              className={`flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-semibold transition sm:px-2 ${
                viewMode === mode ? onClass : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
            >
              <Icon className="hidden h-3.5 w-3.5 xl:block" />
              <span>{name}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Right: instruments, panels, files and everything else */}
      <div className="flex shrink-0 items-center justify-end gap-1.5 md:flex-1">
        <div
          title="Whether the circuit solves cleanly, and how much circuit time has passed"
          className="hidden items-center gap-2.5 rounded-lg border border-slate-700/70 bg-slate-950/75 px-2.5 py-1 font-mono text-[11px] whitespace-nowrap tabular-nums min-[1840px]:flex"
        >
          <span className={`inline-flex items-center gap-1 font-semibold ${converged ? 'text-emerald-400' : 'text-amber-400'}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${converged ? 'bg-emerald-400' : 'bg-amber-400'}`} />
            {converged ? 'Circuit OK' : 'Check circuit'}
          </span>
          <span className="text-slate-400">
            t=<span className="text-cyan-300">{formatSimTime(simTime)}</span>
          </span>
        </div>

        {!phone && scopeButton}
        {roomy &&
          toggle({
            name: 'Logic',
            Icon: Binary,
            on: logicOn,
            onClass: 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200',
            onClick: () => toggleInstrument('analyzer'),
            title: logicTitle,
          })}
        {!phone && codeButton}
        {!phone &&
          toggle({
            name: 'AI',
            Icon: Sparkles,
            on: aiOn,
            onClass: 'border-fuchsia-400/50 bg-fuchsia-500/15 text-fuchsia-200',
            onClick: () => togglePanel('ai'),
            title: aiTitle,
          })}
        {roomy && (
          <button type="button" onClick={() => setFilesOpen(true)} title={filesTitle} className={`eleclyra-btn ${IDLE}`}>
            <FolderOpen className="h-3.5 w-3.5" />
            <span className={LABEL}>Files</span>
          </button>
        )}

        {!phone && <ProblemsButton />}

        <div ref={menuRef} className="relative">
          <button
            ref={menuButtonRef}
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            title="More tools"
            aria-expanded={menuOpen}
            data-testid="more-menu"
            className={`eleclyra-btn ${menuOpen || regsOn ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200' : IDLE}`}
          >
            <MoreHorizontal className="h-4 w-4" />
            <span className={LABEL}>More</span>
            {phone && errorBadge}
          </button>
          {menuOpen && (
            <div
              aria-label="More tools"
              role="group"
              className="scroller absolute top-full right-0 z-50 mt-2.5 max-h-[calc(100dvh-5rem)] w-64 overflow-y-auto rounded-xl border border-cyan-500/30 bg-slate-950 p-1.5 shadow-2xl"
            >
              {phone && (
                <>
                  <div className="mb-1 flex items-center justify-between gap-1 border-b border-slate-800 pb-1.5">
                    <div className={GROUP}>{stepReset}</div>
                    <div className={GROUP}>{speedSelect}</div>
                  </div>
                  {item('Demo circuits', Sparkles, () => setShowDemoLauncher(true), {
                    title: 'Open Interactive Demo Circuit Launcher',
                  })}
                  {item('Oscilloscope', Activity, () => toggleInstrument('oscilloscope'), {
                    title: 'Toggle Multi-Channel Oscilloscope Dock',
                    'aria-pressed': scopeOn,
                  })}
                  {item('Code', Code2, () => togglePanel('code'), { 'aria-pressed': codeOn }, errorBadge)}
                  {item('AI assistant', Sparkles, () => togglePanel('ai'), { title: aiTitle, 'aria-pressed': aiOn })}
                </>
              )}
              {!roomy && (
                <>
                  {item('Logic analyzer', Binary, () => toggleInstrument('analyzer'), {
                    title: logicTitle,
                    'aria-pressed': logicOn,
                  })}
                  {item('Files', FolderOpen, () => setFilesOpen(true), { title: filesTitle })}
                </>
              )}
              {item('Register inspector (G)', TableProperties, () => togglePanel('regs'), {
                title: 'Microcontroller Register Inspector (G) — live SFRs, peripherals, core registers',
                'data-testid': 'toggle-registers',
                'aria-pressed': regsOn,
              })}
              {item(
                selectedCompCount >= 2 ? `Package ${selectedCompCount} parts as IC` : 'Custom IC studio',
                Cpu,
                () => setShowCustomIcStudio(true, selectedCompCount >= 2 ? '__package_selection__' : null),
              )}
              {item('Workbench', CircuitBoard, () => useBenchStore.getState().setOpen(true), {
                'aria-label': 'Workbench',
                title: 'Workbench: solder real packages onto boards and probe them',
              })}
              {item('Breadboard view', CircuitBoard, onOpenBreadboard, {
                title: 'See this circuit built on a breadboard',
              })}
              {item('Lessons', HelpCircle, () => useLessons.getState().setOpen(true), {
                title: 'Guided example circuits',
              })}
              {item('Analyze circuit', Activity, () => setTool('analysis'), {
                title: 'DC operating point, sweeps, frequency response and spectrum',
              })}
              {item('Share & export', Download, () => setTool('share'), {
                title: 'Share link, parts list, SPICE netlist and schematic image',
              })}
              {item('Import netlist', Upload, () => setTool('netlist'), {
                title: 'Import SPICE or Wokwi files, export to KiCad',
              })}
              <div className="my-1 border-t border-slate-800" />
              {item('Download .circuit.json', Download, handleExport, { title: 'Save / Download .circuit.json' })}
              {item('Load .circuit.json', Upload, () => fileInputRef.current?.click(), {
                title: 'Load .circuit.json (or drag & drop onto canvas)',
              })}
              {item('User guide', HelpCircle, () => openHelp(), { title: 'User guide (F1)' })}
              {item('Shortcuts & help', HelpCircle, onOpenShortcuts, { title: 'Shortcuts & Engine Guide' })}
            </div>
          )}
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept=".circuit.json,.json,application/json"
          aria-label="Upload .circuit.json file"
          className="hidden"
          onChange={handleImportFile}
        />
      </div>
      <Suspense fallback={null}>
        {tool === 'analysis' && <AnalysisPanel open onClose={() => setTool(null)} />}
        {tool === 'share' && <ExportShareModal open onClose={() => setTool(null)} />}
        {tool === 'netlist' && (
          <ImportNetlistModal
            open
            onClose={() => setTool(null)}
            onImport={importDocument}
            getDocument={() => useCircuitStore.getState().document}
          />
        )}
      </Suspense>
      <FilesModal
        open={filesOpen}
        onClose={() => setFilesOpen(false)}
        currentName={document.name}
        getJson={currentJson}
        openJson={openJson}
        onNewBlank={newBlank}
      />
    </header>
  );
}
