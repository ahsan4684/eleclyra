import { useRef, useState } from 'react';
import {
  Activity,
  Binary,
  Code2,
  Cpu,
  Cuboid,
  Download,
  FolderOpen,
  Grid2x2,
  HelpCircle,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Sparkles,
  TableProperties,
  Upload,
} from 'lucide-react';
import { compileNetlist } from '../engine/netlist.ts';
import { PRESET_CIRCUITS } from '../engine/presets.ts';
import { CircuitBoard } from 'lucide-react';
import { clockHz } from '../engine/clockFreq.ts';
import { FilesModal } from './FilesModal.tsx';
import { useCircuitStore } from '../store/circuitStore.ts';
import { useBenchStore } from '../workbench/benchStore.ts';
import { LIMITS } from '../security/limits.ts';
import { parseCircuitFile, serializeCircuitFile, type CircuitCameraSchema } from '../types/circuit.ts';

interface TopToolbarProps {
  onOpenShortcuts: () => void;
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

export function TopToolbar({
  onOpenShortcuts,
  getCamera,
  setCamera,
}: TopToolbarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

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
  const setShowDemoLauncher = useCircuitStore((s) => s.setShowDemoLauncher);
  const selectedCompCount = useCircuitStore((s) => s.selectedCompIds.length);
  const setShowCustomIcStudio = useCircuitStore((s) => s.setShowCustomIcStudio);
  const showCodeStudio = useCircuitStore((s) => s.showCodeStudio);
  const showInstrumentsDock = useCircuitStore((s) => s.showInstrumentsDock);
  const activeInstrumentTab = useCircuitStore((s) => s.activeInstrumentTab);
  const viewMode = useCircuitStore((s) => s.viewMode);
  const setViewMode = useCircuitStore((s) => s.setViewMode);
  const showRegisterInspector = useCircuitStore((s) => s.showRegisterInspector);
  const setShowRegisterInspector = useCircuitStore((s) => s.setShowRegisterInspector);

  const setRunning = useCircuitStore((s) => s.setRunning);
  const setSpeed = useCircuitStore((s) => s.setSpeed);
  const stepOnce = useCircuitStore((s) => s.stepOnce);
  const resetSim = useCircuitStore((s) => s.resetSim);
  const loadPreset = useCircuitStore((s) => s.loadPreset);
  const importDocument = useCircuitStore((s) => s.importDocument);
  const setShowCodeStudio = useCircuitStore((s) => s.setShowCodeStudio);
  const setShowInstrumentsDock = useCircuitStore((s) => s.setShowInstrumentsDock);
  const setActiveInstrumentTab = useCircuitStore((s) => s.setActiveInstrumentTab);

  const handleExport = () => {
    const netlist = compileNetlist(document.components, document.wires, document.customIcs);
    const payload = serializeCircuitFile(document, netlist, getCamera());
    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = window.document.createElement('a');
    a.href = url;
    a.download = `${document.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.circuit.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const [filesOpen, setFilesOpen] = useState(false);
  const showAiAssistant = useCircuitStore((s) => s.showAiAssistant);
  const setShowAiAssistant = useCircuitStore((s) => s.setShowAiAssistant);

  const currentJson = () => {
    const netlist = compileNetlist(document.components, document.wires, document.customIcs);
    return JSON.stringify(serializeCircuitFile(document, netlist, getCamera()), null, 2);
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
    if (!file || file.size > LIMITS.maxFileBytes) return;
    file.text().then((txt) => {
      try {
        const parsed = parseCircuitFile(txt);
        importDocument(parsed.document);
        if (parsed.camera) {
          requestAnimationFrame(() => setCamera(parsed.camera!));
        }
      } catch {
        // Ignore malformed JSON
      }
    });
    e.target.value = '';
  };

  const formatSimTime = (t: number): string => {
    if (t < 1e-3) return `${(t * 1e6).toFixed(1)} µs`;
    if (t < 1) return `${(t * 1e3).toFixed(2)} ms`;
    return `${t.toFixed(3)} s`;
  };

  return (
    <header className="glass-panel relative z-20 flex h-12 shrink-0 items-center justify-between gap-2 rounded-xl border border-cyan-500/25 px-3 shadow-[0_8px_32px_rgba(0,0,0,0.6)]">
      {/* Left: Brand & Preset Loader */}
      <div className="flex items-center gap-2.5">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-cyan-400/40 bg-cyan-500/10 text-cyan-300 shadow-[0_0_14px_rgba(0,240,255,0.22)]">
            <Cpu className="h-4 w-4" />
          </div>
          <div className="leading-tight">
            <div className="flex items-center gap-1.5 text-xs font-bold tracking-wider text-slate-100">
              <span>
                ELEC<span className="text-cyan-400">LYRA</span>
              </span>
            </div>
          </div>
        </div>

        <div className="mx-1 h-5 w-px bg-slate-700/70" />

        <label className="flex items-center gap-1.5 text-xs text-slate-300">
          <Sparkles className="h-3.5 w-3.5 text-cyan-400" />
          <select
            aria-label="Load Preset Circuit"
            value={activePresetId}
            onChange={(e) => loadPreset(e.target.value)}
            className="max-w-[240px] truncate rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-1 text-xs font-medium text-slate-100 outline-none focus:border-cyan-400"
          >
            {PRESET_CIRCUITS.map((p) => (
              <option key={p.id} value={p.id}>
                [{p.badge}] {p.name}
              </option>
            ))}
            {activePresetId === 'custom' && <option value="custom">Custom Schematic</option>}
          </select>
        </label>

        <button
          type="button"
          onClick={() => setShowDemoLauncher(true)}
          title="Open Interactive Demo Circuit Launcher"
          className="flex items-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2 py-1 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/25"
        >
          <Sparkles className="h-3 w-3" />
          <span className="hidden md:inline">Demos</span>
        </button>
      </div>

      {/* Center: Simulation Transport & Schematic Tools */}
      <div className="flex items-center gap-1.5">
        <div className="flex items-center gap-1 rounded-lg border border-slate-700/70 bg-slate-900/75 p-0.5">
          <button
            type="button"
            onClick={() => setRunning(!running)}
            title={running ? 'Pause Simulation (Space)' : 'Run Simulation (Space)'}
            className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition ${running
              ? 'bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30'
              : 'bg-cyan-500/20 text-cyan-300 hover:bg-cyan-500/30'
              }`}
          >
            {running ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            <span>{running ? 'Pause' : 'Run'}</span>
          </button>
          <button
            type="button"
            onClick={stepOnce}
            title="Single Simulation Step"
            className="rounded-md p-1.5 text-slate-300 hover:bg-slate-800 hover:text-cyan-300"
          >
            <SkipForward className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={resetSim}
            title="Reset Simulation Time & State"
            className="rounded-md p-1.5 text-slate-300 hover:bg-slate-800 hover:text-amber-300"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <select
            aria-label="Simulation Speed"
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
            className="rounded bg-transparent px-1.5 py-1 text-[11px] font-mono text-slate-300 outline-none hover:text-cyan-300"
          >
            {SPEED_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value} className="bg-slate-900 text-slate-100">
                {opt.label}
              </option>
            ))}
          </select>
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
              className="cursor-help rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] text-amber-300"
            >
              ⚠ {achievedSpeed < 0.1 ? achievedSpeed.toFixed(3) : achievedSpeed.toFixed(2)}× slowed
            </span>
          )}
        </div>

        <div className="mx-0.5 h-5 w-px bg-slate-700/70" />

        {/* 2D schematic / 3D board projection switch */}
        <div
          role="group"
          aria-label="View mode"
          className="flex items-center gap-0.5 rounded-lg border border-slate-700/70 bg-slate-900/75 p-0.5"
        >
          <button
            type="button"
            onClick={() => setViewMode('2d')}
            aria-pressed={viewMode === '2d'}
            data-testid="view-2d"
            title="2D Schematic View (2)"
            className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold transition ${viewMode === '2d'
              ? 'bg-cyan-500/25 text-cyan-200'
              : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
          >
            <Grid2x2 className="h-3.5 w-3.5" />
            <span>2D</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode('3d')}
            aria-pressed={viewMode === '3d'}
            data-testid="view-3d"
            title="3D Board View (3)"
            className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold transition ${viewMode === '3d'
              ? 'bg-violet-500/25 text-violet-200'
              : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
          >
            <Cuboid className="h-3.5 w-3.5" />
            <span>3D</span>
          </button>
        </div>

      </div>

      {/* Right: Telemetry Pill, Drawers, Import/Export */}
      <div className="flex items-center gap-2">
        {/* Live Performance & Physics Telemetry Pill */}
        <div
          title="Whether the circuit solves cleanly, and how much circuit time has passed"
          className="hidden items-center gap-2.5 rounded-lg border border-slate-700/70 bg-slate-950/75 px-2.5 py-1 font-mono text-[11px] whitespace-nowrap tabular-nums min-[1760px]:flex"
        >
          <span
            className={`inline-flex items-center gap-1 font-semibold ${converged ? 'text-emerald-400' : 'text-amber-400'
              }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${converged ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
            />
            {converged ? 'Circuit OK' : 'Check circuit'}
          </span>
          <span className="text-slate-400">
            t=<span className="text-cyan-300">{formatSimTime(simTime)}</span>
          </span>
        </div>

        {/* Drawer Toggles */}
        <button
          type="button"
          onClick={() => {
            if (showInstrumentsDock && activeInstrumentTab === 'oscilloscope') {
              setShowInstrumentsDock(false);
            } else {
              setActiveInstrumentTab('oscilloscope');
            }
          }}
          className={`flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition ${showInstrumentsDock && activeInstrumentTab !== 'analyzer'
            ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
            : 'border-slate-700/80 bg-slate-900/70 text-slate-400 hover:text-slate-200'
            }`}
          title="Toggle Multi-Channel Oscilloscope Dock"
        >
          <Activity className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Scope</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (showInstrumentsDock && activeInstrumentTab === 'analyzer') {
              setShowInstrumentsDock(false);
            } else {
              setActiveInstrumentTab('analyzer');
            }
          }}
          className={`flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition ${showInstrumentsDock && (activeInstrumentTab === 'analyzer' || activeInstrumentTab === 'split')
            ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200'
            : 'border-slate-700/80 bg-slate-900/70 text-slate-400 hover:text-slate-200'
            }`}
          title="Toggle Protocol Logic Analyzer Dock (UART/I2C/SPI + VCD)"
        >
          <Binary className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Logic</span>
        </button>

        <button
          type="button"
          onClick={() => setShowCodeStudio(!showCodeStudio)}
          className={`flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition ${showCodeStudio
            ? 'border-purple-400/50 bg-purple-500/15 text-purple-200'
            : 'border-slate-700/80 bg-slate-900/70 text-slate-400 hover:text-slate-200'
            }`}
        >
          <Code2 className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Code</span>
          {codeErrorCount > 0 && (
            <span
              role="status"
              data-testid="code-error-badge"
              title={`${codeErrorCount} compile error${codeErrorCount > 1 ? 's' : ''} in your firmware or Verilog: open Code to see them`}
              className="rounded-full bg-rose-500 px-1.5 text-[10px] leading-4 font-bold text-white"
            >
              {codeErrorCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setShowRegisterInspector(!showRegisterInspector)}
          aria-pressed={showRegisterInspector}
          data-testid="toggle-registers"
          title="Microcontroller Register Inspector (G) — live SFRs, peripherals, core registers"
          className={`flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition ${showRegisterInspector
            ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
            : 'border-slate-700/80 bg-slate-900/70 text-slate-400 hover:text-slate-200'
            }`}
        >
          <TableProperties className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Regs</span>
        </button>

        <button
          type="button"
          onClick={() =>
            setShowCustomIcStudio(
              true,
              selectedCompCount >= 2 ? '__package_selection__' : null,
            )
          }
          title={
            selectedCompCount >= 2
              ? `Package ${selectedCompCount} selected parts into a Custom IC`
              : 'Open Custom IC Studio & SPICE Importer'
          }
          className="flex items-center gap-1 rounded-md border border-cyan-500/35 bg-cyan-500/10 px-2 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20"
        >
          <Sparkles className="h-3.5 w-3.5" />
          <span className="hidden md:inline">
            {selectedCompCount >= 2 ? 'Package IC' : 'Custom IC'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => useBenchStore.getState().setOpen(true)}
          aria-label="Workbench"
          title="Workbench: solder real packages onto boards and probe them"
          className="flex items-center gap-1 rounded-md border border-cyan-500/35 bg-cyan-500/10 px-1.5 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20"
        >
          <CircuitBoard className="h-3.5 w-3.5" />
          <span className="hidden 2xl:inline">Bench</span>
        </button>

        <button
          type="button"
          onClick={() => setShowAiAssistant(!showAiAssistant)}
          aria-pressed={showAiAssistant}
          title="AI assistant: describe a circuit or a program and let the AI build it"
          className={`flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition ${showAiAssistant
            ? 'border-fuchsia-400/50 bg-fuchsia-500/15 text-fuchsia-200'
            : 'border-slate-700/80 bg-slate-900/70 text-slate-400 hover:text-slate-200'
            }`}
        >
          <Sparkles className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">AI</span>
        </button>

        {/* Export / Import / Help */}
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setFilesOpen(true)}
            title="Files: save, open, import, export and delete circuits"
            className="flex items-center gap-1 rounded-md border border-slate-700/80 bg-slate-900/70 px-2 py-1 text-xs font-medium text-slate-300 hover:text-cyan-200"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Files</span>
          </button>
          <button
            type="button"
            onClick={handleExport}
            title="Save / Download .circuit.json"
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <Download className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Load .circuit.json (or drag & drop onto canvas)"
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <Upload className="h-3.5 w-3.5" />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".circuit.json,.json,application/json"
            aria-label="Upload .circuit.json file"
            className="hidden"
            onChange={handleImportFile}
          />
          <button
            type="button"
            onClick={onOpenShortcuts}
            title="Shortcuts & Engine Guide"
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-cyan-300"
          >
            <HelpCircle className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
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
