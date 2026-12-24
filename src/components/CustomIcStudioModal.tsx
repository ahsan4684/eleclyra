import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useReturnFocus } from './useReturnFocus';
import {
  AlertCircle,
  Boxes,
  CheckCircle2,
  Code2,
  Cpu,
  Download,
  FileCode2,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  buildCustomIcSvg,
  buildPackageLayout,
  getBrainAccentColor,
  type DraftPinInput,
} from '../engine/customIc/packages.ts';
import {
  packageSelectionIntoSubcircuit,
  parseCustomIcFile,
  serializeCustomIcFile,
} from '../engine/customIc/packager.ts';
import {
  compileBehavioralScript,
  DEFAULT_SPICE_SUBCKT_TEMPLATE,
  DEFAULT_VERILOG_IC_TEMPLATE,
  DHT22_SCRIPT_TEMPLATE,
  HC_SR04_SCRIPT_TEMPLATE,
} from '../engine/customIc/scriptEngine.ts';
import { inspectSpiceSource } from '../engine/customIc/spiceParser.ts';
import { LIMITS } from '../security/limits.ts';
import { useBenchStore } from '../workbench/benchStore.ts';
import type {
  CustomIcBrainMode,
  CustomIcDefinition,
  CustomIcPackageType,
  CustomIcPinSide,
  SubcircuitPortBinding,
} from '../engine/customIc/types.ts';
import { expandVerilogPorts } from '../engine/fpga/boards.ts';
import { compileVerilog } from '../engine/fpga/verilog.ts';
import { useCircuitStore } from '../store/circuitStore.ts';

const DEFAULT_CUSTOM_PINS: DraftPinInput[] = [
  { label: 'VCC', domain: 'power', direction: 'in', side: 'left' },
  { label: 'TRIG', domain: 'mixed', direction: 'in', side: 'left' },
  { label: 'ECHO', domain: 'mixed', direction: 'out', side: 'right' },
  { label: 'GND', domain: 'power', direction: 'bidir', side: 'right' },
];

export function CustomIcStudioModal() {
  const uid = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const importIcRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  /** Library id the form currently represents (edited or imported); null means a new chip. */
  const loadedIdRef = useRef<string | null>(null);
  /** Pins cut off by lowering the pin count, so typing a new count does not lose them. */
  const trimmedPinsRef = useRef<DraftPinInput[]>([]);

  const open = useCircuitStore((s) => s.showCustomIcStudio);
  const editingCustomIcId = useCircuitStore((s) => s.editingCustomIcId);
  const customIcLibrary = useCircuitStore((s) => s.customIcLibrary);
  const document = useCircuitStore((s) => s.document);
  const selectedCompIds = useCircuitStore((s) => s.selectedCompIds);

  const setShowCustomIcStudio = useCircuitStore((s) => s.setShowCustomIcStudio);
  const registerCustomIc = useCircuitStore((s) => s.registerCustomIc);
  const replaceSelectionWithCustomIc = useCircuitStore((s) => s.replaceSelectionWithCustomIc);
  const setTool = useCircuitStore((s) => s.setTool);

  const [name, setName] = useState('HC-SR04 Ultrasonic');
  const [shortName, setShortName] = useState('SR04');
  const [description, setDescription] = useState('Behavioral Custom IC');
  const [packageType, setPackageType] = useState<CustomIcPackageType>('dip');
  const [brainMode, setBrainMode] = useState<CustomIcBrainMode>('script');
  const [pins, setPins] = useState<DraftPinInput[]>(DEFAULT_CUSTOM_PINS);
  const [scriptSource, setScriptSource] = useState(HC_SR04_SCRIPT_TEMPLATE);
  const [distanceParam, setDistanceParam] = useState(25);
  const [verilogSource, setVerilogSource] = useState(DEFAULT_VERILOG_IC_TEMPLATE);
  const [spiceSource, setSpiceSource] = useState(DEFAULT_SPICE_SUBCKT_TEMPLATE);
  const [subcircuitBindings, setSubcircuitBindings] = useState<SubcircuitPortBinding[]>([]);
  const [subcircuitDraft, setSubcircuitDraft] = useState<{
    components: CustomIcDefinition['subcircuit'] extends infer T ? (T extends { components: infer C } ? C : never) : never;
    wires: CustomIcDefinition['subcircuit'] extends infer T ? (T extends { wires: infer W } ? W : never) : never;
    centerX: number;
    centerY: number;
  } | null>(null);
  const [replaceSelected, setReplaceSelected] = useState(true);
  const [nameTouched, setNameTouched] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>('');

  useReturnFocus(open);

  // Sync dialog open/close state cleanly with native modal showModal()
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

  // Hydrate modal fields when opened for editing or packaging selection
  useEffect(() => {
    if (!open) return;
    setNameTouched(false);
    setSubmitAttempted(false);
    setStatusMessage('');
    loadedIdRef.current = null;
    trimmedPinsRef.current = [];

    if (editingCustomIcId === '__package_selection__' && selectedCompIds.length > 0) {
      const pkg = packageSelectionIntoSubcircuit(
        selectedCompIds,
        document.components,
        document.wires,
        document.customIcs,
      );
      if (pkg) {
        setName(`SubCircuit_${selectedCompIds.length}P`);
        setShortName(`SUB${selectedCompIds.length}`);
        setDescription(`Encapsulated subcircuit (${pkg.internalComponents.length} parts, ${pkg.internalWires.length} wires).`);
        setPackageType('dip');
        setBrainMode('subcircuit');
        setPins(pkg.pins.length > 0 ? pkg.pins : DEFAULT_CUSTOM_PINS.slice(0, 2));
        setSubcircuitBindings(pkg.portBindings);
        setSubcircuitDraft({
          components: pkg.internalComponents,
          wires: pkg.internalWires,
          centerX: pkg.centerX,
          centerY: pkg.centerY,
        });
        setReplaceSelected(true);
        return;
      }
    }

    if (editingCustomIcId && editingCustomIcId !== '__package_selection__') {
      const existing =
        customIcLibrary.find((ic) => ic.id === editingCustomIcId) ??
        document.customIcs?.[editingCustomIcId];
      if (existing) {
        loadedIdRef.current = existing.id;
        setName(existing.name);
        setShortName(existing.shortName);
        setDescription(existing.description);
        setPackageType(existing.packageType);
        setBrainMode(existing.brainMode);
        setPins(
          existing.pins.map((p) => ({
            id: p.id,
            label: p.label,
            domain: p.domain,
            direction: p.direction,
            side: p.side,
          })),
        );
        if (existing.script) {
          setScriptSource(existing.script.source);
          setDistanceParam(Number(existing.script.defaultParams?.distanceCm ?? 25));
        }
        if (existing.verilog) setVerilogSource(existing.verilog.source);
        if (existing.spice) setSpiceSource(existing.spice.source);
        if (existing.subcircuit) {
          setSubcircuitBindings(existing.subcircuit.portBindings);
          setSubcircuitDraft({
            components: existing.subcircuit.components,
            wires: existing.subcircuit.wires,
            centerX: 0,
            centerY: 0,
          });
        }
        return;
      }
    }
  }, [open, editingCustomIcId]);

  const layout = useMemo(() => buildPackageLayout(packageType, pins), [packageType, pins]);

  const brainCheck = useMemo(() => {
    if (brainMode === 'script') {
      const res = compileBehavioralScript(scriptSource);
      return res.error
        ? { ok: false, summary: `Script Syntax Error: ${res.error}` }
        : { ok: true, summary: 'Sandboxed Worker JS/TS tick function compiled cleanly.' };
    }
    if (brainMode === 'verilog') {
      const res = compileVerilog(verilogSource);
      return res.errors.length > 0
        ? { ok: false, summary: `Line ${res.errors[0]!.line}: ${res.errors[0]!.message}` }
        : { ok: true, summary: `${res.moduleName}: ${res.lutCount} LUTs · ${res.ffCount} DFFs · ${res.ports.length} ports.` };
    }
    if (brainMode === 'spice') {
      const res = inspectSpiceSource(spiceSource);
      return res.errors.length > 0
        ? { ok: false, summary: `Line ${res.errors[0]!.line}: ${res.errors[0]!.message}` }
        : { ok: true, summary: `${res.name}: ${res.elementCount} primitives, ${res.models.length} .model cards, ${res.ports.length} pins.` };
    }
    return {
      ok: Boolean(subcircuitDraft && subcircuitDraft.components.length > 0),
      summary: subcircuitDraft
        ? `${subcircuitDraft.components.length} components encapsulated · ${subcircuitBindings.length} external port bindings.`
        : 'Select components on canvas and click Capture Selection.',
    };
  }, [brainMode, scriptSource, verilogSource, spiceSource, subcircuitDraft, subcircuitBindings]);

  const cleanShortName =
    shortName.trim().slice(0, 10) ||
    name.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) ||
    'CUSTOM';

  const previewSvg = useMemo(
    () =>
      buildCustomIcSvg({
        shortName: cleanShortName,
        packageType,
        width: layout.width,
        height: layout.height,
        pins: layout.pins,
        brainMode,
        accentColor: getBrainAccentColor(brainMode),
      }),
    [cleanShortName, packageType, layout, brainMode],
  );

  const previewDataUri = useMemo(
    () => `data:image/svg+xml;utf8,${encodeURIComponent(previewSvg)}`,
    [previewSvg],
  );

  const nameInvalid = (nameTouched || submitAttempted) && name.trim().length < 2;

  const buildDefinition = (): CustomIcDefinition => {
    const icId = loadedIdRef.current ?? `ic_${cleanShortName.toLowerCase()}_${Date.now().toString(36)}`;

    const def: CustomIcDefinition = {
      schema: 'eleclyra.ic.v1',
      version: 1,
      id: icId,
      name: name.trim(),
      shortName: cleanShortName,
      description: description.trim() || `${packageType.toUpperCase()} Custom IC (${brainMode})`,
      packageType,
      width: layout.width,
      height: layout.height,
      pins: layout.pins,
      brainMode,
      accentColor: getBrainAccentColor(brainMode),
      symbolSvg: previewSvg,
      createdAt: new Date().toISOString(),
    };

    if (brainMode === 'script') {
      const hasDistance = /\bdistanceCm\b/.test(scriptSource);
      def.script = {
        source: scriptSource,
        defaultParams: hasDistance ? { distanceCm: distanceParam } : undefined,
        paramSchemas: hasDistance
          ? [{ key: 'distanceCm', label: 'Simulated Target Distance', kind: 'number', unit: 'cm', min: 2, max: 400, step: 1 }]
          : undefined,
      };
    } else if (brainMode === 'verilog') {
      def.verilog = { source: verilogSource, vdd: 5.0 };
    } else if (brainMode === 'spice') {
      def.spice = { source: spiceSource };
    } else if (subcircuitDraft) {
      def.subcircuit = {
        components: subcircuitDraft.components,
        wires: subcircuitDraft.wires,
        portBindings: subcircuitBindings.filter((b) => layout.pins.some((p) => p.id === b.externalPinId)),
      };
    }

    return def;
  };

  const handleSave = (placeOnCanvas: boolean) => {
    setSubmitAttempted(true);
    if (name.trim().length < 2) {
      nameInputRef.current?.focus();
      return;
    }
    if (!brainCheck.ok) {
      setStatusMessage(brainCheck.summary);
      return;
    }

    const ic = buildDefinition();
    registerCustomIc(ic);
    loadedIdRef.current = ic.id;

    if (
      placeOnCanvas &&
      brainMode === 'subcircuit' &&
      replaceSelected &&
      editingCustomIcId === '__package_selection__' &&
      subcircuitDraft &&
      selectedCompIds.length > 0
    ) {
      replaceSelectionWithCustomIc(selectedCompIds, ic, subcircuitDraft.centerX, subcircuitDraft.centerY);
    } else if (placeOnCanvas) {
      setTool('place', 'custom_ic', ic.id);
    }

    setShowCustomIcStudio(false);
  };

  const handleExportIcJson = () => {
    setSubmitAttempted(true);
    if (name.trim().length < 2) {
      nameInputRef.current?.focus();
      return;
    }
    const ic = buildDefinition();
    const json = serializeCustomIcFile(ic);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = window.document.createElement('a');
    a.href = url;
    a.download = `${ic.shortName.toLowerCase()}.ic.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMessage(`Exported ${ic.shortName.toLowerCase()}.ic.json`);
  };

  const handleImportIcJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > LIMITS.maxFileBytes) {
      setStatusMessage(`${file.name} is too large to import.`);
      e.target.value = '';
      return;
    }
    try {
      const txt = await file.text();
      // import through the store so an unknown script is asked about first; show what was stored
      const id = useCircuitStore.getState().importCustomIc(parseCustomIcFile(txt));
      const ic = useCircuitStore.getState().customIcLibrary.find((i) => i.id === id);
      if (!ic) return;
      loadedIdRef.current = ic.id;
      trimmedPinsRef.current = [];
      setName(ic.name);
      setShortName(ic.shortName);
      setDescription(ic.description);
      setPackageType(ic.packageType);
      setBrainMode(ic.brainMode);
      setPins(
        ic.pins.map((p) => ({
          id: p.id,
          label: p.label,
          domain: p.domain,
          direction: p.direction,
          side: p.side,
        })),
      );
      if (ic.script) {
        setScriptSource(ic.script.source);
        setDistanceParam(Number(ic.script.defaultParams?.distanceCm ?? 25));
      }
      if (ic.verilog) setVerilogSource(ic.verilog.source);
      if (ic.spice) setSpiceSource(ic.spice.source);
      if (ic.subcircuit) {
        setSubcircuitBindings(ic.subcircuit.portBindings);
        setSubcircuitDraft({
          components: ic.subcircuit.components,
          wires: ic.subcircuit.wires,
          centerX: 0,
          centerY: 0,
        });
      }
      setStatusMessage(`Loaded ${ic.name} into studio & component library.`);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Invalid .ic.json file');
    }
    e.target.value = '';
  };

  const applyPinCount = (targetCount: number) => {
    const count = Math.max(1, Math.min(32, targetCount));
    setPins((prev) => {
      if (prev.length === count) return prev;
      if (prev.length > count) {
        trimmedPinsRef.current = [...prev.slice(count), ...trimmedPinsRef.current];
        return prev.slice(0, count);
      }
      const next = [...prev, ...trimmedPinsRef.current.slice(0, count - prev.length)];
      trimmedPinsRef.current = trimmedPinsRef.current.slice(next.length - prev.length);
      while (next.length < count) {
        const i = next.length;
        next.push({
          label: `IO${i + 1}`,
          domain: 'mixed',
          direction: 'bidir',
          side: i % 2 === 0 ? 'left' : 'right',
        });
      }
      return next;
    });
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="custom-ic-studio-title" aria-modal="true"
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        setShowCustomIcStudio(false);
      }}
      className="m-auto w-[96vw] max-w-5xl rounded-2xl border border-cyan-500/35 bg-slate-950/95 p-0 text-slate-100 shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-cyan-400/40 bg-cyan-500/15 text-cyan-300">
            <Cpu className="h-4 w-4" />
          </div>
          <div>
            <h1 id="custom-ic-studio-title" className="text-sm font-bold tracking-wide text-cyan-300">
              Custom IC Studio &amp; SPICE Importer
            </h1>
            <p className="text-[11px] text-slate-400">
              Package subcircuits, run sandboxed TS/JS sensors, synthesize Verilog HDL, or import SPICE `.model`/`.subckt`.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setShowCustomIcStudio(false);
              useBenchStore.getState().setOpen(true);
            }}
            title="Place and solder real parts on a board, then package them as a Custom IC"
            className="flex items-center gap-1 rounded-md border border-cyan-400/50 bg-cyan-500/15 px-2.5 py-1 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
          >
            <Boxes className="h-3.5 w-3.5" /> Build on workbench
          </button>
          <button
            type="button"
            onClick={() => importIcRef.current?.click()}
            className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-200 hover:border-cyan-400/50 hover:text-cyan-300"
          >
            <Upload className="h-3.5 w-3.5" /> Import .ic.json
          </button>
          <input
            ref={importIcRef}
            type="file"
            accept=".ic.json,.json,application/json"
            aria-label="Import Custom IC JSON file"
            className="hidden"
            onChange={handleImportIcJson}
          />
          <form method="dialog">
            <button
              type="submit"
              value="close"
              aria-label="Close Custom IC Studio"
              className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </form>
        </div>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSave(true);
        }}
        noValidate
        onChange={() => setStatusMessage('')}
        className="flex max-h-[82vh] flex-col"
      >
        <div className="scroller grid flex-1 grid-cols-1 gap-4 overflow-y-auto p-5 lg:grid-cols-12">
          {/* Left Column: Package, Identity & Pinout */}
          <div className="space-y-4 lg:col-span-5">
            <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
              <div>
                <label htmlFor={`${uid}-ic-name`} className="mb-1 block text-xs font-medium text-slate-200">
                  Chip Name <span aria-hidden="true" className="text-rose-400">*</span>
                </label>
                <span id={`${uid}-ic-name-hint`} className="mb-1 block text-[10px] text-slate-400">
                  Descriptive model name shown in Component Library (min 2 chars).
                </span>
                <input
                  ref={nameInputRef}
                  id={`${uid}-ic-name`}
                  name="chipName"
                  type="text"
                  required
                  minLength={2}
                  autoFocus
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={name}
                  aria-invalid={nameInvalid}
                  aria-describedby={nameInvalid ? `${uid}-ic-name-hint ${uid}-ic-name-err` : `${uid}-ic-name-hint`}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={() => setNameTouched(true)}
                  className="eleclyra-url-input w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-400"
                />
                {nameInvalid && (
                  <p id={`${uid}-ic-name-err`} className="mt-1 text-[11px] text-rose-300">
                    Error: Enter a chip name of at least 2 characters.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor={`${uid}-ic-short`} className="mb-1 block text-[11px] font-medium text-slate-300">
                    Symbol Mark
                  </label>
                  <input
                    id={`${uid}-ic-short`}
                    name="shortName"
                    type="text"
                    maxLength={10}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={shortName}
                    onChange={(e) => setShortName(e.target.value)}
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-cyan-200 outline-none focus:border-cyan-400"
                  />
                </div>
                <div>
                  <label htmlFor={`${uid}-ic-pincount`} className="mb-1 block text-[11px] font-medium text-slate-300">
                    Pin Count
                  </label>
                  <input
                    id={`${uid}-ic-pincount`}
                    name="pinCount"
                    type="number"
                    min={1}
                    max={32}
                    value={pins.length}
                    onChange={(e) => {
                      // an emptied box is someone mid-typing, not a request for two pins
                      if (e.target.value) applyPinCount(Number(e.target.value));
                    }}
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-cyan-200 tabular-nums outline-none focus:border-cyan-400"
                  />
                </div>
              </div>

              <fieldset className="space-y-1">
                <legend className="text-[11px] font-medium text-slate-300">Package Type</legend>
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      { id: 'dip', label: 'DIP' },
                      { id: 'qfp', label: 'QFP' },
                      { id: 'bga', label: 'BGA' },
                      { id: 'custom', label: 'Custom' },
                    ] as const
                  ).map((pkg) => (
                    <label
                      key={pkg.id}
                      className={`flex cursor-pointer items-center justify-center gap-1.5 rounded border px-2 py-1 text-xs transition ${
                        packageType === pkg.id
                          ? 'border-cyan-400/70 bg-cyan-500/20 font-semibold text-cyan-200'
                          : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <input
                        type="radio"
                        name="packageType"
                        value={pkg.id}
                        checked={packageType === pkg.id}
                        onChange={() => setPackageType(pkg.id)}
                        className="sr-only"
                      />
                      {pkg.label}
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>

            {/* Live Standalone SVG Footprint Preview */}
            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/50 p-3">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-[11px] font-semibold text-slate-200">SVG Symbol Preview</div>
                <div className="font-mono text-[10px] text-slate-400">
                  {packageType.toUpperCase()}-{layout.pins.length} · {layout.width}×{layout.height}px grid
                </div>
              </div>
              <img
                src={previewDataUri}
                alt={`${name || 'Custom IC'} symbol preview`}
                className="h-24 w-36 shrink-0 rounded-lg border border-slate-800 bg-[#05080f] object-contain p-1"
              />
            </div>

            {/* Pin Definition Table */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-bold tracking-wider text-slate-300 uppercase">
                  Pinout Configuration
                </span>
                <button
                  type="button"
                  onClick={() => applyPinCount(pins.length + 1)}
                  className="flex items-center gap-1 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-cyan-300 hover:border-cyan-400"
                >
                  <Plus className="h-3 w-3" /> Add Pin
                </button>
              </div>
              <div className="max-h-48 overflow-auto">
                <table className="w-full border-collapse text-left text-[11px] font-mono">
                  <thead>
                    <tr className="border-b border-slate-800 text-[10px] text-slate-500">
                      <th scope="col" className="py-1 pr-1.5">#</th>
                      <th scope="col" className="py-1 pr-1.5">Name</th>
                      <th scope="col" className="py-1 pr-1.5">Domain</th>
                      <th scope="col" className="py-1 pr-1.5">Dir</th>
                      {packageType === 'custom' && <th scope="col" className="py-1 pr-1.5">Side</th>}
                      <th scope="col" className="py-1 text-right">Del</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {pins.map((p, idx) => (
                      <tr key={idx}>
                        <td className="py-1 pr-1.5 text-slate-500 tabular-nums">{idx + 1}</td>
                        <td className="py-1 pr-1.5">
                          <input
                            type="text"
                            aria-label={`Pin ${idx + 1} label`}
                            value={p.label}
                            maxLength={10}
                            onChange={(e) =>
                              setPins((prev) =>
                                prev.map((item, k) => (k === idx ? { ...item, label: e.target.value, id: brainMode === 'subcircuit' ? item.id : undefined } : item)),
                              )
                            }
                            className="w-16 rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] text-slate-100"
                          />
                        </td>
                        <td className="py-1 pr-1.5">
                          <select
                            aria-label={`Pin ${idx + 1} domain`}
                            value={p.domain}
                            onChange={(e) =>
                              setPins((prev) =>
                                prev.map((item, k) =>
                                  k === idx ? { ...item, domain: e.target.value as DraftPinInput['domain'] } : item,
                                ),
                              )
                            }
                            className="rounded border border-slate-700 bg-slate-950 px-1 py-0.5 text-[10px] text-slate-200"
                          >
                            <option value="analog">analog</option>
                            <option value="digital">digital</option>
                            <option value="power">power</option>
                            <option value="mixed">mixed</option>
                          </select>
                        </td>
                        <td className="py-1 pr-1.5">
                          <select
                            aria-label={`Pin ${idx + 1} direction`}
                            value={p.direction}
                            onChange={(e) =>
                              setPins((prev) =>
                                prev.map((item, k) =>
                                  k === idx ? { ...item, direction: e.target.value as DraftPinInput['direction'] } : item,
                                ),
                              )
                            }
                            className="rounded border border-slate-700 bg-slate-950 px-1 py-0.5 text-[10px] text-slate-200"
                          >
                            <option value="in">in</option>
                            <option value="out">out</option>
                            <option value="bidir">bidir</option>
                          </select>
                        </td>
                        {packageType === 'custom' && (
                          <td className="py-1 pr-1.5">
                            <select
                              aria-label={`Pin ${idx + 1} side`}
                              value={p.side ?? 'left'}
                              onChange={(e) =>
                                setPins((prev) =>
                                  prev.map((item, k) =>
                                    k === idx ? { ...item, side: e.target.value as CustomIcPinSide } : item,
                                  ),
                                )
                              }
                              className="rounded border border-slate-700 bg-slate-950 px-1 py-0.5 text-[10px] text-slate-200"
                            >
                              <option value="left">left</option>
                              <option value="right">right</option>
                              <option value="top">top</option>
                              <option value="bottom">bottom</option>
                            </select>
                          </td>
                        )}
                        <td className="py-1 text-right">
                          <button
                            type="button"
                            disabled={pins.length <= 1}
                            aria-label={`Remove pin ${idx + 1}`}
                            onClick={() => setPins((prev) => prev.filter((_, k) => k !== idx))}
                            className="rounded p-1 text-slate-500 hover:text-rose-400 disabled:opacity-30"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Right Column: Internal Brain Selector & Code/Netlist/SPICE Workspace */}
          <div className="flex flex-col space-y-3 lg:col-span-7">
            <fieldset className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
              <legend className="px-1 text-[11px] font-bold tracking-wider text-slate-300 uppercase">
                Internal Brain Mode
              </legend>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                {(
                  [
                    { id: 'script', label: 'TS/JS Script', icon: Code2 },
                    { id: 'subcircuit', label: 'Sub-Circuit', icon: Boxes },
                    { id: 'verilog', label: 'Verilog HDL', icon: Cpu },
                    { id: 'spice', label: 'SPICE Model', icon: Sparkles },
                  ] as const
                ).map((m) => {
                  const Icon = m.icon;
                  return (
                    <label
                      key={m.id}
                      className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition ${
                        brainMode === m.id
                          ? 'border-cyan-400/70 bg-cyan-500/20 text-cyan-200'
                          : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <input
                        type="radio"
                        name="brainMode"
                        value={m.id}
                        checked={brainMode === m.id}
                        onChange={() => setBrainMode(m.id)}
                        className="sr-only"
                      />
                      <Icon className="h-3.5 w-3.5" />
                      {m.label}
                    </label>
                  );
                })}
              </div>
            </fieldset>

            {/* Mode (b): Sandboxed Behavioral Script */}
            {brainMode === 'script' && (
              <div className="flex flex-1 flex-col space-y-2 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor={`${uid}-script-src`} className="text-xs font-semibold text-emerald-300">
                    onTick(pins, dt, state) Worker Script
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setName('HC-SR04 Ultrasonic');
                        setShortName('SR04');
                        setPins([
                          { label: 'VCC', domain: 'power', direction: 'in', side: 'left' },
                          { label: 'TRIG', domain: 'mixed', direction: 'in', side: 'left' },
                          { label: 'ECHO', domain: 'mixed', direction: 'out', side: 'right' },
                          { label: 'GND', domain: 'power', direction: 'bidir', side: 'right' },
                        ]);
                        setScriptSource(HC_SR04_SCRIPT_TEMPLATE);
                        setStatusMessage('');
                      }}
                      className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[10px] text-emerald-300 hover:border-emerald-400"
                    >
                      HC-SR04 Sensor
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setName('DHT22 Temp Sensor');
                        setShortName('DHT22');
                        setPins([
                          { label: 'VDD', domain: 'power', direction: 'in', side: 'left' },
                          { label: 'DATA', domain: 'mixed', direction: 'bidir', side: 'right' },
                          { label: 'GND', domain: 'power', direction: 'bidir', side: 'right' },
                        ]);
                        setScriptSource(DHT22_SCRIPT_TEMPLATE);
                        setStatusMessage('');
                      }}
                      className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[10px] text-emerald-300 hover:border-emerald-400"
                    >
                      DHT22 1-Wire
                    </button>
                  </div>
                </div>
                <textarea
                  id={`${uid}-script-src`}
                  value={scriptSource}
                  onChange={(e) => setScriptSource(e.target.value)}
                  spellCheck={false}
                  rows={12}
                  className="scroller min-h-56 w-full flex-1 rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-emerald-200 outline-none focus:border-emerald-400"
                />
              </div>
            )}

            {/* Mode (a): Sub-Circuit Packaging */}
            {brainMode === 'subcircuit' && (
              <div className="flex flex-1 flex-col justify-between space-y-3 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-cyan-300">
                      Canvas Selection Encapsulation
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const pkg = packageSelectionIntoSubcircuit(
                          selectedCompIds,
                          document.components,
                          document.wires,
                          document.customIcs,
                        );
                        if (!pkg) {
                          setStatusMessage('Select 1+ components on the schematic first.');
                          return;
                        }
                        setPins(pkg.pins.length > 0 ? pkg.pins : DEFAULT_CUSTOM_PINS.slice(0, 2));
                        setSubcircuitBindings(pkg.portBindings);
                        setSubcircuitDraft({
                          components: pkg.internalComponents,
                          wires: pkg.internalWires,
                          centerX: pkg.centerX,
                          centerY: pkg.centerY,
                        });
                        setStatusMessage(`Captured ${pkg.internalComponents.length} selected components.`);
                      }}
                      className="rounded border border-cyan-500/50 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/25"
                    >
                      Capture Selection ({selectedCompIds.length})
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Internal primitives and wires are flattened directly into the MNA solver matrix &amp; event queue at zero overhead.
                  </p>
                  {subcircuitDraft && (
                    <div className="max-h-40 space-y-1 overflow-y-auto rounded border border-slate-800 bg-slate-950 p-2 font-mono text-[10px]">
                      {subcircuitBindings.map((b, idx) => (
                        <div key={idx} className="flex justify-between text-slate-300">
                          <span className="text-cyan-300">
                            PIN {pins.find((p) => p.id === b.externalPinId)?.label ?? `${b.externalPinId} (removed)`}
                          </span>
                          <span className="text-slate-500">
                            ↔ {b.internalCompId}.{b.internalPinId}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                {editingCustomIcId === '__package_selection__' && (
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-200">
                    <input
                      type="checkbox"
                      checked={replaceSelected}
                      onChange={(e) => setReplaceSelected(e.target.checked)}
                    />
                    <span>Replace selected canvas components with packaged IC chip</span>
                  </label>
                )}
              </div>
            )}

            {/* Mode (c): Verilog HDL Module */}
            {brainMode === 'verilog' && (
              <div className="flex flex-1 flex-col space-y-2 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
                <div className="flex items-center justify-between">
                  <label htmlFor={`${uid}-verilog-src`} className="text-xs font-semibold text-purple-300">
                    Synthesizable Verilog RTL Module
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      const comp = compileVerilog(verilogSource);
                      if (comp.errors.length === 0 && comp.ports.length > 0) {
                        const expanded = expandVerilogPorts(comp.ports);
                        setName(comp.moduleName);
                        setShortName(comp.moduleName.toUpperCase().slice(0, 6));
                        setPins(
                          expanded.map((p) => ({
                            id: p.flatName,
                            label: p.flatName.toUpperCase(),
                            domain: 'digital',
                            direction: p.direction === 'input' ? 'in' : p.direction === 'output' ? 'out' : 'bidir',
                            side: p.direction === 'input' ? 'left' : 'right',
                          })),
                        );
                        setStatusMessage(`Synced ${expanded.length} Verilog port pins.`);
                      }
                    }}
                    className="rounded border border-purple-500/40 bg-purple-500/15 px-2 py-0.5 text-[10px] text-purple-200 hover:bg-purple-500/25"
                  >
                    Sync Pins from Ports
                  </button>
                </div>
                <textarea
                  id={`${uid}-verilog-src`}
                  value={verilogSource}
                  onChange={(e) => setVerilogSource(e.target.value)}
                  spellCheck={false}
                  rows={12}
                  className="scroller min-h-56 w-full flex-1 rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-purple-200 outline-none focus:border-purple-400"
                />
              </div>
            )}

            {/* Mode (d): SPICE .model / .subckt */}
            {brainMode === 'spice' && (
              <div className="flex flex-1 flex-col space-y-2 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor={`${uid}-spice-src`} className="text-xs font-semibold text-amber-300">
                    SPICE `.model` / `.subckt` Netlist
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const parsed = inspectSpiceSource(spiceSource);
                        if (parsed.ports.length > 0) {
                          setName(parsed.name);
                          setShortName(parsed.name.toUpperCase().slice(0, 6));
                          setPins(
                            parsed.ports.map((pname, i) => ({
                              id: pname.toLowerCase(),
                              label: pname.toUpperCase(),
                              domain: 'analog',
                              direction: 'bidir',
                              side: i < Math.ceil(parsed.ports.length / 2) ? 'left' : 'right',
                            })),
                          );
                          setStatusMessage(`Extracted ${parsed.ports.length} ports from SPICE.`);
                        }
                      }}
                      className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-200 hover:bg-amber-500/25"
                    >
                      Extract Pins
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSpiceSource(`.model Q2N2222 NPN(BF=220)\nQ1 C B E Q2N2222\n.ends`);
                        setPins(
                          ['C', 'B', 'E'].map((label, i) => ({
                            label,
                            domain: 'analog',
                            direction: 'bidir',
                            side: i < 2 ? 'left' : 'right',
                          })),
                        );
                        setStatusMessage('');
                      }}
                      className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[10px] text-slate-300 hover:text-amber-200"
                    >
                      .model NPN Ex
                    </button>
                  </div>
                </div>
                <textarea
                  id={`${uid}-spice-src`}
                  value={spiceSource}
                  onChange={(e) => setSpiceSource(e.target.value)}
                  spellCheck={false}
                  rows={12}
                  className="scroller min-h-56 w-full flex-1 rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-amber-200 outline-none focus:border-amber-400"
                />
              </div>
            )}

            {/* Live Brain Diagnostics Banner */}
            <div
              aria-live="polite"
              className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 font-mono text-[11px] ${
                brainCheck.ok
                  ? 'border-emerald-500/30 bg-emerald-950/25 text-emerald-300'
                  : 'border-rose-500/40 bg-rose-950/35 text-rose-200'
              }`}
            >
              <span className="flex items-center gap-1.5 truncate">
                {brainCheck.ok ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                )}
                {statusMessage || brainCheck.summary}
              </span>
            </div>
          </div>
        </div>

        {/* Footer Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 px-5 py-3">
          <button
            type="button"
            onClick={handleExportIcJson}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-400/50 hover:text-cyan-300"
          >
            <Download className="h-3.5 w-3.5" /> Export .ic.json
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleSave(false)}
              className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-cyan-400/50"
            >
              <FileCode2 className="h-3.5 w-3.5" /> Save to Library
            </button>
            <button
              type="submit"
              className="rounded-lg bg-cyan-500/25 px-4 py-1.5 text-xs font-bold text-cyan-200 ring-1 ring-cyan-400/50 hover:bg-cyan-500/35"
            >
              {brainMode === 'subcircuit' && replaceSelected && editingCustomIcId === '__package_selection__'
                ? 'Package & Replace'
                : 'Save & Place on Canvas'}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}
