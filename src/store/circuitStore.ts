import { attachDebugger } from '../debugger/store.ts';
import { create } from 'zustand';
import { keepBackup, reportSave } from './storageStatus.ts';
import { applyDmmProbe, moveDmmRedLeadToJack } from '../canvas/dmmProbe.ts';
import type { SimRenderData } from '../canvas/renderer.ts';
import { getComponentBounds, remapWires, snapPoint } from '../canvas/router.ts';
import { disableScripts, protectLocalIcs } from '../share/sharedSafety.ts';
import { askToRunScripts, hasUnknownScripts, scriptsOf, trustScripts } from '../share/scriptTrust.ts';
import { parseCircuitFile } from '../types/circuit.ts';
import type { ViewportTool } from '../canvas/SchematicViewport.ts';
import { autoDetectChannelMapping } from '../engine/analyzer/protocolDecoder.ts';
import { getAllWorldPins, getComponentDef, getWorldPinPosition } from '../engine/catalog.ts';
import { parseCustomIcFile } from '../engine/customIc/packager.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import { isMcuComponentType } from '../engine/mcu/registry.ts';
import type { FirmwareBinaryPayload } from '../engine/mcu/virtualMcu.ts';
import { PRESET_CIRCUITS } from '../engine/presets.ts';
import { isPointOnSegment } from '../engine/netlist.ts';
import { LIMITS } from '../security/limits.ts';
import { isValidWorkerOutMessage } from '../security/workerMessages.ts';
import type {
  CircuitDocument,
  ComponentTelemetry,
  ComponentType,
  FpgaTelemetry,
  LogicChannelMapping,
  LogicChannelMeta,
  LogicSampleEvent,
  McuTelemetry,
  NetDiagnostic,
  PlacedComponent,
  Point,
  ProbeSampleFrame,
  PropValue,
  WireSegment,
} from '../engine/types.ts';
import type { SerializedSimSnapshot, WorkerInMessage, WorkerOutMessage } from '../engine/worker/protocol.ts';

/**
 * High-frequency simulation buffers kept outside React state so Canvas 2D and
 * Oscilloscope render at 60fps with zero React re-render overhead.
 */
export const liveSimRef: { current: SimRenderData | null } = { current: null };

export class ScopeRingBuffer {
  public frames: ProbeSampleFrame[] = [];
  private maxLen = 12000;

  pushBatch(batch: ProbeSampleFrame[]): void {
    if (batch.length === 0) return;
    for (let i = 0; i < batch.length; i++) {
      this.frames.push(batch[i]!);
    }
    if (this.frames.length > this.maxLen) {
      this.frames.splice(0, this.frames.length - this.maxLen);
    }
  }

  clear(): void {
    this.frames = [];
  }
}

export const scopeBufferRef = new ScopeRingBuffer();

export class LogicCaptureBuffer {
  public channels: LogicChannelMeta[] = [];
  public samples: LogicSampleEvent[] = [];
  private channelSig = '';
  private maxLen = 16000;

  pushBatch(channels: LogicChannelMeta[], batch: LogicSampleEvent[]): boolean {
    const sig = channels.map((c) => `${c.key}@${c.node}`).join('|');
    const changedSchema = sig !== this.channelSig;
    if (changedSchema) {
      this.channelSig = sig;
      this.channels = channels;
      this.samples = [];
    }
    if (batch.length > 0) {
      for (let i = 0; i < batch.length; i++) {
        this.samples.push(batch[i]!);
      }
      if (this.samples.length > this.maxLen) {
        this.samples.splice(0, this.samples.length - this.maxLen);
      }
    }
    return changedSchema;
  }

  clear(): void {
    this.samples = [];
  }
}

export const logicBufferRef = new LogicCaptureBuffer();

const EMPTY_LOGIC_MAPPING: LogicChannelMapping = {
  uartTx: null,
  uartRx: null,
  uartBaud: 0,
  i2cScl: null,
  i2cSda: null,
  spiClk: null,
  spiMosi: null,
  spiMiso: null,
  spiCs: null,
  spiCpol: 0,
  spiCpha: 0,
};

let simWorker: Worker | null = null;
let lastUiSyncMs = 0;
let pendingSnapshot: SerializedSimSnapshot | null = null;
let uiSyncTimer: ReturnType<typeof setTimeout> | null = null;

function postWorker(msg: WorkerInMessage): void {
  simWorker?.postMessage(msg);
}

function makeId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
}

function nextComponentLabel(type: ComponentType, existing: PlacedComponent[]): string {
  const prefixMap: Partial<Record<ComponentType, string>> = {
    resistor: 'R',
    capacitor: 'C',
    inductor: 'L',
    diode: 'D',
    led: 'LED',
    zener: 'DZ',
    npn_bjt: 'Q',
    nmos: 'M',
    opamp: 'OP',
    dc_source: 'V',
    func_gen: 'GEN',
    ground: 'GND',
    potentiometer: 'POT',
    switch_spst: 'SW',
    pushbutton: 'BTN',
    relay: 'K',
    pnp_bjt: 'Q',
    pmos: 'M',
    clock: 'CLK',
    logic_in: 'IN',
    logic_probe: 'PRB',
    jkff: 'FF',
    counter4: 'CNT',
    mux4: 'MUX',
    seven_seg: 'HEX',
    lcd_16x2: 'LCD',
    fpga: 'FPGA',
    mcu_rv32: 'MCU',
    mcu_avr: 'AVR',
    mcu_rp2040: 'PICO',
    battery: 'BAT',
    solar_cell: 'PV',
    current_source: 'I',
    fuse: 'F',
    ptc_fuse: 'PTC',
    breaker: 'CB',
    tvs_diode: 'TVS',
    ldr: 'LDR',
    thermistor: 'TH',
    varistor: 'MOV',
    res_array: 'RN',
    transformer: 'T',
    transformer_ct: 'T',
    coupled_inductor: 'L',
    solenoid: 'SOL',
    photodiode: 'PD',
    varactor: 'VC',
    tunnel_diode: 'TD',
    bridge_rectifier: 'BR',
    darlington_npn: 'Q',
    nmos_depletion: 'M',
    jfet_n: 'J',
    igbt: 'Q',
    scr: 'SCR',
    triac: 'TR',
    diac: 'DB',
    comparator: 'CMP',
    inamp: 'INA',
    timer_555: 'U555',
    ldo_reg: 'REG',
    buck_conv: 'BUCK',
    boost_conv: 'BST',
    charge_pump: 'CP',
    adc_ic: 'ADC',
    dac_ic: 'DAC',
    digipot: 'DPOT',
    xtal_osc: 'Y',
    pll: 'PLL',
    dip_switch4: 'SW',
    rotary_switch: 'SW',
    keypad_4x4: 'KEY',
    pull_bus: 'RN',
    level_shifter: 'LVL',
    buffer_tristate: 'BUF',
    optocoupler: 'ISO',
    transceiver_bus: 'XCVR',
    usb_uart: 'USB',
    dc_motor: 'M',
    stepper_motor: 'M',
    servo_motor: 'SRV',
  };
  const p = prefixMap[type] ?? 'U';
  let idx = 1;
  const used = new Set(existing.map((c) => c.label));
  while (used.has(`${p}${idx}`)) idx++;
  return `${p}${idx}`;
}

export type RightTab = 'inspector' | 'code' | 'ai' | 'regs';

/** Parts and the wires between them, as duplicated or copied */
export interface CircuitClip {
  components: PlacedComponent[];
  wires: WireSegment[];
  customIcs?: CircuitDocument['customIcs'];
}

/**
 * The selected parts, the selected wires, and every wire that only links selected parts
 * (directly or through junctions on other such wires).
 */
function collectClip(doc: CircuitDocument, compIds: string[], wireIds: string[]): CircuitClip {
  const sel = new Set(compIds);
  const selPins = new Set<string>();
  const otherPins = new Set<string>();
  for (const c of doc.components) {
    for (const p of getAllWorldPins(c, doc.customIcs)) (sel.has(c.id) ? selPins : otherPins).add(`${p.x},${p.y}`);
  }
  const taken = new Set(wireIds);
  let grew = sel.size > 0;
  while (grew) {
    grew = false;
    for (const w of doc.wires) {
      if (taken.has(w.id) || w.points.length < 2) continue;
      const linked = [w.points[0]!, w.points[w.points.length - 1]!].every((end) => {
        const key = `${end.x},${end.y}`;
        if (selPins.has(key)) return true;
        if (otherPins.has(key)) return false;
        return doc.wires.some(
          (o) => taken.has(o.id) && o.points.some((a, i) => i > 0 && isPointOnSegment(end, o.points[i - 1]!, a)),
        );
      });
      if (linked) {
        taken.add(w.id);
        grew = true;
      }
    }
  }
  return structuredClone({
    components: doc.components.filter((c) => sel.has(c.id)),
    wires: doc.wires.filter((w) => taken.has(w.id)),
    customIcs: doc.customIcs,
  });
}

/** Nearest offset at which pasted parts and wires connect to nothing already on the board */
function freeOffset(doc: CircuitDocument, clip: CircuitClip): Point {
  const customIcs = { ...doc.customIcs, ...clip.customIcs };
  const pinsOf = (comps: PlacedComponent[]) => comps.flatMap((c) => getAllWorldPins(c, customIcs));
  const pins = pinsOf(doc.components);
  const clipPins = pinsOf(clip.components);
  const touches = (points: Point[], wires: WireSegment[]) =>
    points.some((p) => wires.some((w) => w.points.some((b, i) => i > 0 && isPointOnSegment(p, w.points[i - 1]!, b))));
  const collides = (dx: number, dy: number) => {
    const shift = (p: Point) => ({ x: p.x + dx, y: p.y + dy });
    const newPins = clipPins.map(shift);
    const newWires = clip.wires.map((w) => ({ ...w, points: w.points.map(shift) }));
    const newEnds = newWires.flatMap((w) => [w.points[0]!, w.points[w.points.length - 1]!]);
    const ends = doc.wires.flatMap((w) => [w.points[0]!, w.points[w.points.length - 1]!]);
    return (
      newPins.some((a) => pins.some((b) => a.x === b.x && a.y === b.y)) ||
      touches([...newPins, ...newEnds], doc.wires) ||
      touches([...pins, ...ends], newWires)
    );
  };
  for (let k = 0; k < 40; k++) {
    if (!collides(40, 40 + 40 * k)) return { x: 40, y: 40 + 40 * k };
    if (k > 0 && !collides(40 + 40 * k, 40)) return { x: 40 + 40 * k, y: 40 };
  }
  return { x: 40, y: 40 };
}

export interface CircuitStoreState {
  document: CircuitDocument;
  activePresetId: string;
  undoStack: CircuitDocument[];
  redoStack: CircuitDocument[];

  tool: ViewportTool;
  placingType: ComponentType | null;
  placingCustomIcId: string | null;
  placingPresetProps: Record<string, PropValue> | null;
  placingPartLabel: string | null;
  selectedCompIds: string[];
  selectedWireIds: string[];
  activeProbeIndex: number;

  /** "Probe with DMM" tool: which test lead the next click attaches, and to which meter */
  dmmStep: 'red' | 'black';
  dmmMeterId: string | null;
  probeDmm: (target: Point) => void;
  moveDmmRedLead: (compId: string) => void;

  /** Workbench projection: classic 2D schematic canvas or interactive 3D board view */
  viewMode: '2d' | '3d';
  showRegisterInspector: boolean;

  showCodeStudio: boolean;
  showAiAssistant: boolean;
  /** Which tab of the right-hand dock is in front (Inspector, Code, AI and Regs share one slot) */
  rightTab: RightTab;
  /** Below 1024px the right dock is a drawer / bottom sheet that has to be opened */
  rightDrawerOpen: boolean;
  /** Component library visible (a drawer below 1024px) */
  showPalette: boolean;
  setRightTab: (tab: RightTab) => void;
  setRightDrawerOpen: (open: boolean) => void;
  setShowPalette: (open: boolean) => void;
  /** Toolbar/keyboard toggle: opens the panel, brings it to the front, or closes it if it already is */
  togglePanel: (panel: Exclude<RightTab, 'inspector'>) => void;
  showCustomIcStudio: boolean;
  editingCustomIcId: string | null;
  customIcLibrary: CustomIcDefinition[];
  showOscilloscope: boolean;
  showInstrumentsDock: boolean;
  activeInstrumentTab: 'oscilloscope' | 'analyzer' | 'split';
  instrumentDockHeight: 'compact' | 'tall';
  activeCodeTargetId: string | null;
  compilerEndpoint: string;

  logicChannels: LogicChannelMeta[];
  logicMapping: LogicChannelMapping;
  logicMappingManual: boolean;

  running: boolean;
  workerReady: boolean;
  speed: number;
  simTime: number;
  stepCount: number;
  stepsPerSec: number;
  workerLoadPct: number;
  /** Simulation speed actually delivered (≤ `speed`) */
  achievedSpeed: number;
  converged: boolean;
  nrIterations: number;
  fps: number;
  showDemoLauncher: boolean;
  diagnostics: NetDiagnostic[];
  componentTelemetry: Record<string, ComponentTelemetry>;
  mcuStates: Record<string, McuTelemetry>;
  fpgaStates: Record<string, FpgaTelemetry>;

  initWorker: () => void;
  setFps: (fps: number) => void;
  setViewMode: (mode: '2d' | '3d') => void;
  setShowRegisterInspector: (open: boolean) => void;
  setShowDemoLauncher: (open: boolean) => void;
  setTool: (
    tool: ViewportTool,
    placingType?: ComponentType | null,
    placingCustomIcId?: string | null,
    placingPresetProps?: Record<string, PropValue> | null,
    placingPartLabel?: string | null,
  ) => void;
  selectItems: (compIds: string[], wireIds: string[]) => void;
  setRunning: (running: boolean) => void;
  setSpeed: (speed: number) => void;
  stepOnce: () => void;
  resetSim: () => void;
  loadPreset: (presetId: string) => void;
  /** Asks before running unknown scripts and never overwrites a different local chip with the same id */
  importDocument: (doc: CircuitDocument, opts?: { scriptsApproved?: boolean }) => void;
  /** For chips read from a file (same protections); returns the id it was stored under */
  importCustomIc: (ic: CustomIcDefinition) => string;

  setShowCustomIcStudio: (open: boolean, editingCustomIcId?: string | null) => void;
  registerCustomIc: (ic: CustomIcDefinition) => void;
  deleteCustomIc: (icId: string) => void;
  replaceSelectionWithCustomIc: (
    selectedCompIds: string[],
    ic: CustomIcDefinition,
    centerX: number,
    centerY: number,
  ) => void;

  addComponent: (type: ComponentType, x: number, y: number, rotation: 0 | 90 | 180 | 270) => void;
  moveComponents: (moves: Array<{ id: string; x: number; y: number }>, commitHistory: boolean) => void;
  rotateSelected: () => void;
  duplicateSelected: () => void;
  clipboard: CircuitClip | null;
  copySelected: () => void;
  pasteClipboard: () => void;
  deleteSelected: () => void;
  addWire: (points: Point[]) => void;
  updateComponentProp: (compId: string, key: string, value: PropValue, resetSimState?: boolean) => void;
  updateComponentLabel: (compId: string, label: string) => void;

  flashMcuCode: (compId: string, code: string, mode: 'c' | 'asm') => void;
  flashMcuBinary: (compId: string, firmware: FirmwareBinaryPayload) => void;
  compileFpgaCode: (compId: string, verilog: string) => void;
  sendSerial: (compId: string, text: string) => void;
  setCompilerEndpoint: (url: string) => void;

  attachProbe: (channelIdx: number, targetKey: string) => void;
  updateProbe: (channelIdx: number, patch: Partial<CircuitDocument['probes'][number]>) => void;
  setActiveProbeIndex: (idx: number) => void;

  setShowCodeStudio: (open: boolean, targetCompId?: string | null) => void;
  setShowAiAssistant: (open: boolean) => void;
  setShowOscilloscope: (open: boolean) => void;
  setShowInstrumentsDock: (open: boolean) => void;
  setActiveInstrumentTab: (tab: 'oscilloscope' | 'analyzer' | 'split') => void;
  setInstrumentDockHeight: (height: 'compact' | 'tall') => void;
  setLogicMapping: (patch: Partial<LogicChannelMapping>) => void;
  autoDetectLogicMapping: () => void;

  undo: () => void;
  redo: () => void;
}

const DEFAULT_COMPILER_ENDPOINT = 'http://localhost:4000/compile';
const CUSTOM_ICS_STORAGE_KEY = 'eleclyra.customIcs.v1';
const HIDE_STARTUP_DEMOS_KEY = 'eleclyra.hideStartupDemos.v1';

function readHideStartupDemos(): boolean {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(HIDE_STARTUP_DEMOS_KEY) === '1';
    }
  } catch {
    // Ignore storage access errors
  }
  return false;
}

const VIEW_MODE_STORAGE_KEY = 'eleclyra.viewMode';

/** True when the window is narrower than `px` (false outside a browser, e.g. unit tests) */
function isNarrowerThan(px: number): boolean {
  return typeof window !== 'undefined' && window.innerWidth < px;
}

function readStoredViewMode(): '2d' | '3d' {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(VIEW_MODE_STORAGE_KEY) === '3d' ? '3d' : '2d';
    }
  } catch {
    // Ignore storage access errors
  }
  return '2d';
}

function readStoredCompilerEndpoint(): string {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem('eleclyra.compilerEndpoint') || DEFAULT_COMPILER_ENDPOINT;
    }
  } catch {
    // Ignore storage access errors
  }
  return DEFAULT_COMPILER_ENDPOINT;
}

function loadStoredCustomIcs(): CustomIcDefinition[] {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(CUSTOM_ICS_STORAGE_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw) as unknown[];
      if (!Array.isArray(arr)) return [];
      const out: CustomIcDefinition[] = [];
      for (const item of arr) {
        try {
          out.push(parseCustomIcFile(JSON.stringify(item)));
        } catch {
          // skip the corrupted entry, but keep the text: the next save would drop it
          keepBackup(window.localStorage, CUSTOM_ICS_STORAGE_KEY, raw);
        }
      }
      return out;
    }
  } catch {
    // Ignore storage access errors
  }
  return [];
}

function persistCustomIcs(list: CustomIcDefinition[]): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(CUSTOM_ICS_STORAGE_KEY, JSON.stringify(list));
      reportSave('parts', true);
    }
  } catch {
    reportSave('parts', false);
  }
}

const AUTOSAVE_KEY = 'eleclyra.autosave.v1';
const AUTOSAVE_DELAY_MS = 500;
/** Bigger documents (large firmware images) are not autosaved: localStorage holds only a few MB */
const AUTOSAVE_MAX_CHARS = 2_000_000;

interface Autosave {
  document: CircuitDocument;
  presetId: string;
  speed: number | null;
}

function readAutosave(): Autosave | null {
  let raw: string | null = null;
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    raw = window.localStorage.getItem(AUTOSAVE_KEY);
    if (!raw || raw.length > AUTOSAVE_MAX_CHARS) return null;
    const { document } = parseCircuitFile(raw);
    const extra = JSON.parse(raw) as { activePresetId?: unknown; speed?: unknown };
    const speed = Number(extra.speed);
    return {
      document,
      presetId: PRESET_CIRCUITS.find((p) => p.id === extra.activePresetId)?.id ?? 'custom',
      speed: Number.isFinite(speed) && speed > 0 && speed <= 100 ? speed : null,
    };
  } catch {
    // corrupted or unreadable: set it aside and start from the default demo
    if (raw) keepBackup(window.localStorage, AUTOSAVE_KEY, raw);
    return null;
  }
}

/** Keeps the last good save when the document is too big, unreadable or over quota */
function writeAutosave(doc: CircuitDocument, activePresetId: string, speed: number): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const json = JSON.stringify({
      schema: 'eleclyra.circuit.v1',
      version: 1,
      name: doc.name,
      components: doc.components,
      wires: doc.wires,
      probes: doc.probes,
      customIcs: doc.customIcs,
      activePresetId,
      speed,
    });
    if (json.length > AUTOSAVE_MAX_CHARS) return reportSave('circuit', false);
    const check = parseCircuitFile(json).document;
    if (check.components.length !== doc.components.length || check.wires.length !== doc.wires.length) {
      return reportSave('circuit', false);
    }
    window.localStorage.setItem(AUTOSAVE_KEY, json);
    reportSave('circuit', true);
  } catch {
    // quota exceeded or storage blocked
    reportSave('circuit', false);
  }
}

/** Tells the canvas to drop a half-drawn wire (tool changed, or the board under it did) */
function cancelDraftWire(): void {
  if (typeof window !== 'undefined') window.dispatchEvent?.(new Event('eleclyra:cancel-draft'));
}

const initialPreset = PRESET_CIRCUITS[0]!;
const restored = readAutosave();
const initialDoc = restored?.document ?? structuredClone(initialPreset.document);
const initialProg = initialDoc.components.find((c) => isMcuComponentType(c.type) || c.type === 'fpga');

function applySnapshotToStore(
  snap: SerializedSimSnapshot,
  set: (partial: Partial<CircuitStoreState>) => void,
  get: () => CircuitStoreState,
): void {
  const nodeVoltages = new Float64Array(snap.nodeVoltages);
  const wireCurrents = new Float64Array(snap.wireCurrents);

  liveSimRef.current = {
    nodeVoltages,
    wireCurrents,
    pinToNode: snap.pinToNode,
    wireToNode: snap.wireToNode,
    junctions: snap.junctions,
    componentTelemetry: snap.componentTelemetry,
    mcuStates: snap.mcuStates,
    fpgaStates: snap.fpgaStates,
  };

  scopeBufferRef.pushBatch(snap.probeFrames);
  const schemaChanged = logicBufferRef.pushBatch(snap.logicChannels, snap.logicSamples);
  const st = get();
  if (
    !st.logicMappingManual &&
    (schemaChanged || (snap.logicSamples.length > 0 && logicBufferRef.samples.length <= 260))
  ) {
    const detected = autoDetectChannelMapping(snap.logicChannels, logicBufferRef.samples);
    const cur = st.logicMapping;
    const mappingChanged =
      schemaChanged ||
      detected.uartTx !== cur.uartTx ||
      detected.i2cScl !== cur.i2cScl ||
      detected.spiClk !== cur.spiClk ||
      detected.spiMosi !== cur.spiMosi;
    if (mappingChanged) {
      set({ logicChannels: snap.logicChannels, logicMapping: detected });
    }
  }

  // Throttle React telemetry sync (~12Hz) so React UI stays silky while Canvas runs at 60fps
  pendingSnapshot = snap;
  const now = performance.now();
  const commit = () => {
    const latest = pendingSnapshot;
    if (!latest) return;
    pendingSnapshot = null;
    lastUiSyncMs = performance.now();
    set({
      simTime: latest.simTime,
      stepCount: latest.stepCount,
      stepsPerSec: latest.stepsPerSec,
      workerLoadPct: latest.workerLoadPct,
      achievedSpeed: latest.achievedSpeed,
      converged: latest.converged,
      nrIterations: latest.nrIterations,
      diagnostics: latest.diagnostics,
      componentTelemetry: latest.componentTelemetry,
      mcuStates: latest.mcuStates,
      fpgaStates: latest.fpgaStates,
    });
  };

  if (now - lastUiSyncMs >= 75) {
    if (uiSyncTimer !== null) {
      clearTimeout(uiSyncTimer);
      uiSyncTimer = null;
    }
    commit();
  } else if (uiSyncTimer === null) {
    uiSyncTimer = setTimeout(() => {
      uiSyncTimer = null;
      commit();
    }, 75);
  }
}

export const useCircuitStore = create<CircuitStoreState>((set, get) => {
  // Every demo / file / blank load starts a new "project"; history entries remember theirs
  const snapshotMeta = new WeakMap<CircuitDocument, { project: number; presetId: string; speed: number }>();
  let projectSeq = 0;
  let activeProject = 0;
  /** Last typed/dragged property, so one burst of typing is one undo step */
  let lastEdit: { key: string; at: number; doc: CircuitDocument } | null = null;
  /** Document as it was when the current drag started */
  let dragBase: { base: CircuitDocument; last: CircuitDocument } | null = null;
  /** Pivot of the last group rotation, so that four turns return to the start */
  let groupPivot: { doc: CircuitDocument; ids: string; center: Point } | null = null;

  const snapshot = (doc: CircuitDocument): CircuitDocument => {
    const copy = structuredClone(doc);
    snapshotMeta.set(copy, { project: activeProject, presetId: get().activePresetId, speed: get().speed });
    return copy;
  };

  const pushUndo = (doc: CircuitDocument): CircuitDocument[] => {
    const stack = [...get().undoStack, snapshot(doc)];
    if (stack.length > 40) stack.shift();
    return stack;
  };

  const syncDocToWorker = (doc: CircuitDocument, resetState: boolean) => {
    postWorker({ type: 'load_circuit', document: doc, resetState });
  };

  /** History entry for an inspector edit or a canvas toggle; repeated typing on one field coalesces */
  const recordEdit = (key: string | null, nextDoc: CircuitDocument) => {
    const st = get();
    const now = Date.now();
    const merge = key !== null && lastEdit?.key === key && lastEdit.doc === st.document && now - lastEdit.at < 1000;
    if (!merge) set({ undoStack: pushUndo(st.document), redoStack: [] });
    lastEdit = key === null ? null : { key, at: now, doc: nextDoc };
  };

  /** Makes a history entry current. Probes are view settings, so they survive undo within one project. */
  const restore = (target: CircuitDocument, stacks: Pick<CircuitStoreState, 'undoStack' | 'redoStack'>) => {
    const st = get();
    const meta = snapshotMeta.get(target);
    const crossing = meta !== undefined && meta.project !== activeProject;
    const doc = crossing ? target : { ...target, probes: st.document.probes };
    const validComps = new Set(doc.components.map((c) => c.id));
    const validWires = new Set(doc.wires.map((w) => w.id));
    cancelDraftWire();
    lastEdit = null;
    set({
      ...stacks,
      document: doc,
      selectedCompIds: st.selectedCompIds.filter((id) => validComps.has(id)),
      selectedWireIds: st.selectedWireIds.filter((id) => validWires.has(id)),
    });
    if (crossing) {
      activeProject = meta.project;
      scopeBufferRef.clear();
      logicBufferRef.clear();
      set({
        activePresetId: meta.presetId,
        speed: meta.speed,
        logicChannels: [],
        logicMapping: EMPTY_LOGIC_MAPPING,
        logicMappingManual: false,
      });
      postWorker({ type: 'set_speed', speed: meta.speed });
    }
    syncDocToWorker(doc, crossing);
  };

  /** Adds a copy of `clip` beside what is there, as one undo step, and selects it */
  const placeClip = (clip: CircuitClip) => {
    if (clip.components.length === 0 && clip.wires.length === 0) return;
    const st = get();
    const offset = freeOffset(st.document, clip);
    const undoStack = pushUndo(st.document);
    const allComps = [...st.document.components];
    const clones = clip.components.map((c) => {
      const clone: PlacedComponent = {
        ...structuredClone(c),
        id: makeId(c.type),
        label: nextComponentLabel(c.type, allComps),
        x: c.x + offset.x,
        y: c.y + offset.y,
      };
      allComps.push(clone);
      return clone;
    });
    const wires = clip.wires.map((w) => ({
      id: makeId('w'),
      points: w.points.map((p) => ({ x: p.x + offset.x, y: p.y + offset.y })),
    }));
    const nextDoc: CircuitDocument = {
      ...st.document,
      components: allComps,
      wires: [...st.document.wires, ...wires],
      customIcs: clip.customIcs ? { ...clip.customIcs, ...st.document.customIcs } : st.document.customIcs,
    };
    set({
      document: nextDoc,
      undoStack,
      redoStack: [],
      selectedCompIds: clones.map((c) => c.id),
      selectedWireIds: wires.map((w) => w.id),
    });
    syncDocToWorker(nextDoc, false);
  };

  return {
    clipboard: null,
    document: initialDoc,
    activePresetId: restored ? restored.presetId : initialPreset.id,
    undoStack: [],
    redoStack: [],

    tool: 'select',
    placingType: null,
    placingCustomIcId: null,
    placingPresetProps: null,
    placingPartLabel: null,
    dmmStep: 'red',
    dmmMeterId: null,
    selectedCompIds: [],
    selectedWireIds: [],
    activeProbeIndex: 0,

    viewMode: readStoredViewMode(),
    showRegisterInspector: false,

    showCodeStudio: false,
    showAiAssistant: false,
    rightTab: 'inspector',
    rightDrawerOpen: false,
    showPalette: !isNarrowerThan(1024),
    showCustomIcStudio: false,
    editingCustomIcId: null,
    customIcLibrary: loadStoredCustomIcs(),
    showOscilloscope: true,
    showInstrumentsDock: false,
    activeInstrumentTab: 'oscilloscope',
    instrumentDockHeight: 'compact',
    activeCodeTargetId: initialProg?.id ?? null,
    compilerEndpoint: readStoredCompilerEndpoint(),

    logicChannels: [],
    logicMapping: EMPTY_LOGIC_MAPPING,
    logicMappingManual: false,

    running: true,
    workerReady: false,
    speed: restored?.speed ?? initialPreset.recommendedSpeed,
    simTime: 0,
    stepCount: 0,
    stepsPerSec: 0,
    workerLoadPct: 0,
    achievedSpeed: 1,
    converged: true,
    nrIterations: 1,
    fps: 60,
    showDemoLauncher: !readHideStartupDemos(),
    diagnostics: [],
    componentTelemetry: {},
    mcuStates: {},
    fpgaStates: {},

    initWorker: () => {
      if (simWorker) return;
      simWorker = new Worker(new URL('../engine/worker.ts', import.meta.url), {
        type: 'module',
      });
      attachDebugger(simWorker, (running) => set(running ? { running } : { running, workerLoadPct: 0, stepsPerSec: 0 }));
      simWorker.onmessage = (event: MessageEvent<WorkerOutMessage>) => {
        const msg = event.data;
        // custom IC scripts share the worker realm, so never trust the shape of what comes back
        if (!isValidWorkerOutMessage(msg)) return;
        if (msg.type === 'ready') {
          set({ workerReady: true });
          const st = get();
          postWorker({ type: 'set_speed', speed: st.speed });
          postWorker({ type: 'load_circuit', document: st.document, resetState: true });
          postWorker({ type: 'set_running', running: st.running });
        } else if (msg.type === 'snapshot') {
          applySnapshotToStore(msg.payload, set, get);
        }
      };
    },

    setFps: (fps) => set({ fps }),

    setViewMode: (mode) => {
      try {
        localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
      } catch {
        // storage unavailable (private mode) — view mode just won't persist
      }
      set({ viewMode: mode });
      // The DMM lead tool exists on the 2D canvas only
      if (mode === '3d' && get().tool === 'dmm') set({ tool: 'select', dmmStep: 'red' });
    },

    setShowRegisterInspector: (open) =>
      set(open ? { showRegisterInspector: true, rightTab: 'regs', rightDrawerOpen: true } : { showRegisterInspector: false }),

    setRightTab: (tab) => set({ rightTab: tab, rightDrawerOpen: true }),
    setRightDrawerOpen: (open) => set({ rightDrawerOpen: open }),
    setShowPalette: (open) => set({ showPalette: open }),
    togglePanel: (panel) => {
      const st = get();
      const isOpen =
        panel === 'code' ? st.showCodeStudio : panel === 'ai' ? st.showAiAssistant : st.showRegisterInspector;
      const inFront = st.rightTab === panel && (st.rightDrawerOpen || !isNarrowerThan(1024));
      const open = !(isOpen && inFront);
      if (panel === 'code') st.setShowCodeStudio(open);
      else if (panel === 'ai') st.setShowAiAssistant(open);
      else st.setShowRegisterInspector(open);
    },

    setShowDemoLauncher: (open) => set({ showDemoLauncher: open }),

    setTool: (
      tool,
      placingType = null,
      placingCustomIcId = null,
      placingPresetProps = null,
      placingPartLabel = null,
    ) => {
      cancelDraftWire();
      set({ tool, placingType, placingCustomIcId, placingPresetProps, placingPartLabel, dmmStep: 'red' });
    },

    probeDmm: (target) => {
      const st = get();
      const preferred = st.dmmStep === 'red' ? st.selectedCompIds : [];
      const res = applyDmmProbe(st.document, {
        step: st.dmmStep,
        target,
        preferredIds: st.dmmMeterId
          ? st.dmmStep === 'red' ? [...preferred, st.dmmMeterId] : [st.dmmMeterId]
          : preferred,
        makeId,
        newLabel: (components) => nextComponentLabel('dmm', components),
      });
      if (!res) return;
      set({
        document: res.doc,
        undoStack: pushUndo(st.document),
        redoStack: [],
        dmmMeterId: res.meterId,
        dmmStep: st.dmmStep === 'red' ? 'black' : 'red',
        tool: st.dmmStep === 'red' ? 'dmm' : 'select',
        selectedCompIds: [res.meterId],
        selectedWireIds: [],
      });
      syncDocToWorker(res.doc, false);
    },

    moveDmmRedLead: (compId) => {
      const st = get();
      const nextDoc = moveDmmRedLeadToJack(st.document, compId);
      if (!nextDoc) return;
      set({ document: nextDoc, undoStack: pushUndo(st.document), redoStack: [] });
      syncDocToWorker(nextDoc, false);
    },

    setShowCustomIcStudio: (open, editingCustomIcId = null) =>
      set({ showCustomIcStudio: open, editingCustomIcId }),

    importCustomIc: (ic) => {
      const st = get();
      let doc: CircuitDocument = { ...st.document, components: [], wires: [], customIcs: { [ic.id]: ic } };
      if (hasUnknownScripts(doc, st.customIcLibrary, st.document) && !askToRunScripts(ic.name)) doc = disableScripts(doc);
      const safe = Object.values(protectLocalIcs(doc, st.customIcLibrary).customIcs!)[0]!;
      get().registerCustomIc(safe);
      return safe.id;
    },

    registerCustomIc: (ic) => {
      const st = get();
      // versions already in the library stay trusted, so files saved with them reopen without a question
      trustScripts(scriptsOf([ic, ...st.customIcLibrary]));
      const idx = st.customIcLibrary.findIndex((item) => item.id === ic.id);
      const nextLib =
        idx >= 0
          ? st.customIcLibrary.map((item, k) => (k === idx ? ic : item))
          : [ic, ...st.customIcLibrary];
      persistCustomIcs(nextLib);

      const usedInDoc = st.document.components.some(
        (c) => c.type === 'custom_ic' && c.props.customIcId === ic.id,
      );
      if (usedInDoc) {
        const nextDoc: CircuitDocument = {
          ...st.document,
          customIcs: { ...(st.document.customIcs ?? {}), [ic.id]: structuredClone(ic) },
        };
        set({ customIcLibrary: nextLib, document: nextDoc });
        syncDocToWorker(nextDoc, false);
      } else {
        set({ customIcLibrary: nextLib });
      }
    },

    deleteCustomIc: (icId) => {
      const st = get();
      trustScripts(scriptsOf(st.customIcLibrary));
      const nextLib = st.customIcLibrary.filter((ic) => ic.id !== icId);
      persistCustomIcs(nextLib);
      set({
        customIcLibrary: nextLib,
        placingCustomIcId: st.placingCustomIcId === icId ? null : st.placingCustomIcId,
        placingType: st.placingCustomIcId === icId ? null : st.placingType,
        tool: st.placingCustomIcId === icId ? 'select' : st.tool,
      });
    },

    replaceSelectionWithCustomIc: (selectedIds, ic, centerX, centerY) => {
      const st = get();
      const selSet = new Set(selectedIds);
      const internalWireIds = new Set(
        (ic.subcircuit?.wires ?? []).map((w) => w.id),
      );
      const icMap = { ...(st.document.customIcs ?? {}), [ic.id]: structuredClone(ic) };

      const newComp: PlacedComponent = {
        id: makeId('ic'),
        type: 'custom_ic',
        label: nextComponentLabel('custom_ic', st.document.components.filter((c) => !selSet.has(c.id))),
        x: centerX,
        y: centerY,
        rotation: 0,
        props: {
          ...getComponentDef({ id: '', type: 'custom_ic', label: '', x: 0, y: 0, rotation: 0, props: { customIcId: ic.id } }, icMap).defaultProps,
          customIcId: ic.id,
        },
      };

      // Map old internal bound pin coordinates -> new chip external pin world coordinates to preserve outside wires
      const oldToNewPinPos = new Map<string, Point>();
      for (const bind of ic.subcircuit?.portBindings ?? []) {
        const oldComp = st.document.components.find((c) => c.id === bind.internalCompId);
        if (!oldComp) continue;
        const oldPt = getWorldPinPosition(oldComp, bind.internalPinId, st.document.customIcs);
        const newPt = getWorldPinPosition(newComp, bind.externalPinId, icMap);
        if (oldPt && newPt) {
          oldToNewPinPos.set(`${Math.round(oldPt.x)},${Math.round(oldPt.y)}`, newPt);
        }
      }

      const nextWires = st.document.wires
        .filter((w) => !internalWireIds.has(w.id))
        .map((w) => {
          if (w.points.length < 2) return w;
          const nextPts = [...w.points];
          const first = nextPts[0]!;
          const last = nextPts[nextPts.length - 1]!;
          const repFirst = oldToNewPinPos.get(`${Math.round(first.x)},${Math.round(first.y)}`);
          const repLast = oldToNewPinPos.get(`${Math.round(last.x)},${Math.round(last.y)}`);
          if (repFirst) {
            nextPts.unshift({ x: first.x, y: repFirst.y });
            nextPts.unshift(repFirst);
          }
          if (repLast) {
            nextPts.push({ x: repLast.x, y: last.y });
            nextPts.push(repLast);
          }
          return repFirst || repLast ? { ...w, points: nextPts } : w;
        });

      const undoStack = pushUndo(st.document);
      const nextDoc: CircuitDocument = {
        ...st.document,
        components: [...st.document.components.filter((c) => !selSet.has(c.id)), newComp],
        wires: nextWires,
        customIcs: icMap,
      };

      set({
        document: nextDoc,
        undoStack,
        redoStack: [],
        selectedCompIds: [newComp.id],
        selectedWireIds: [],
        tool: 'select',
        placingType: null,
        placingCustomIcId: null,
      });
      syncDocToWorker(nextDoc, false);
    },

    selectItems: (compIds, wireIds) => {
      const st = get();
      let codeTarget = st.activeCodeTargetId;
      let rightTab = st.rightTab;
      if (compIds.length === 1) {
        const comp = st.document.components.find((c) => c.id === compIds[0]);
        const programmable = Boolean(comp && (isMcuComponentType(comp.type) || comp.type === 'fpga'));
        // Picking a chip only re-targets Code/Regs; the Firmware button in the Inspector opens the editor.
        if (comp && programmable) codeTarget = comp.id;
        const newPick = st.selectedCompIds.length !== 1 || st.selectedCompIds[0] !== compIds[0];
        if (comp && newPick && !programmable) rightTab = 'inspector';
      }
      set({
        selectedCompIds: compIds,
        selectedWireIds: wireIds,
        activeCodeTargetId: codeTarget,
        rightTab,
      });
    },

    setRunning: (running) => {
      set(running ? { running } : { running, workerLoadPct: 0, stepsPerSec: 0 });
      postWorker({ type: 'set_running', running });
    },

    setSpeed: (speed) => {
      set({ speed });
      postWorker({ type: 'set_speed', speed });
    },

    stepOnce: () => {
      set({ running: false, workerLoadPct: 0, stepsPerSec: 0 });
      postWorker({ type: 'step_once' });
    },

    resetSim: () => {
      scopeBufferRef.clear();
      logicBufferRef.clear();
      set({ simTime: 0, stepCount: 0, workerLoadPct: 0, stepsPerSec: 0 });
      postWorker({ type: 'reset_sim' });
    },

    loadPreset: (presetId) => {
      const preset = PRESET_CIRCUITS.find((p) => p.id === presetId);
      if (!preset) return;
      const doc = structuredClone(preset.document);
      scopeBufferRef.clear();
      logicBufferRef.clear();
      const prog = doc.components.find((c) => isMcuComponentType(c.type) || c.type === 'fpga');
      const nextTab = preset.preferredInstrumentTab ?? 'oscilloscope';
      // loading over the current circuit is undoable
      const undoStack = pushUndo(get().document);
      activeProject = ++projectSeq;
      lastEdit = null;
      cancelDraftWire();
      set({
        document: doc,
        activePresetId: presetId,
        undoStack,
        redoStack: [],
        selectedCompIds: [],
        selectedWireIds: [],
        activeCodeTargetId: prog ? prog.id : null,
        rightDrawerOpen: false,
        // on a phone the dock would cover most of the circuit the demo just loaded
        showInstrumentsDock: !isNarrowerThan(768),
        activeInstrumentTab: nextTab,
        speed: preset.recommendedSpeed,
        simTime: 0,
        stepCount: 0,
        workerLoadPct: 0,
        stepsPerSec: 0,
        logicChannels: [],
        logicMapping: EMPTY_LOGIC_MAPPING,
        logicMappingManual: false,
      });
      postWorker({ type: 'set_speed', speed: preset.recommendedSpeed });
      syncDocToWorker(doc, true);
    },

    importDocument: (doc, opts) => {
      const before = get();
      const allowed =
        opts?.scriptsApproved ||
        !hasUnknownScripts(doc, before.customIcLibrary, before.document) ||
        askToRunScripts(doc.name);
      if (allowed) trustScripts(scriptsOf([], doc));
      const clean = structuredClone(protectLocalIcs(allowed ? doc : disableScripts(doc), before.customIcLibrary));
      scopeBufferRef.clear();
      logicBufferRef.clear();

      // Auto-register any bundled Custom ICs into local library so shared `.circuit.json` parts work seamlessly
      const st = get();
      let nextLib = st.customIcLibrary;
      if (clean.customIcs) {
        const libMap = new Map(nextLib.map((ic) => [ic.id, ic]));
        for (const ic of Object.values(clean.customIcs)) {
          libMap.set(ic.id, structuredClone(ic));
        }
        nextLib = Array.from(libMap.values());
        persistCustomIcs(nextLib);
      }

      const prog = clean.components.find((c) => isMcuComponentType(c.type) || c.type === 'fpga');
      const undoStack = pushUndo(st.document);
      activeProject = ++projectSeq;
      lastEdit = null;
      cancelDraftWire();
      set({
        document: clean,
        customIcLibrary: nextLib,
        activePresetId: 'custom',
        undoStack,
        redoStack: [],
        selectedCompIds: [],
        selectedWireIds: [],
        activeCodeTargetId: prog ? prog.id : null,
        logicChannels: [],
        logicMapping: EMPTY_LOGIC_MAPPING,
        logicMappingManual: false,
      });
      syncDocToWorker(clean, true);
    },

    addComponent: (type, x, y, rotation) => {
      const st = get();
      const placingIc =
        type === 'custom_ic' && st.placingCustomIcId
          ? st.customIcLibrary.find((ic) => ic.id === st.placingCustomIcId) ?? null
          : null;
      const customMap = placingIc
        ? { ...(st.document.customIcs ?? {}), [placingIc.id]: structuredClone(placingIc) }
        : st.document.customIcs;

      const stub: PlacedComponent = {
        id: '',
        type,
        label: '',
        x,
        y,
        rotation,
        props: placingIc ? { customIcId: placingIc.id } : { ...(st.placingPresetProps ?? {}) },
      };
      const def = getComponentDef(stub, customMap);
      let label: string;
      if (placingIc) {
        label =
          placingIc.shortName.slice(0, 6) +
          (st.document.components.filter((c) => c.type === 'custom_ic').length + 1);
      } else if (st.placingPartLabel) {
        const used = new Set(st.document.components.map((c) => c.label));
        if (!used.has(st.placingPartLabel)) {
          label = st.placingPartLabel;
        } else {
          let n = 2;
          while (used.has(`${st.placingPartLabel}_${n}`)) n++;
          label = `${st.placingPartLabel}_${n}`;
        }
      } else {
        label = nextComponentLabel(type, st.document.components);
      }
      const comp: PlacedComponent = {
        id: makeId(type),
        type,
        label,
        x,
        y,
        rotation,
        props: { ...def.defaultProps, ...(st.placingPresetProps ?? {}) },
      };
      const undoStack = pushUndo(st.document);
      const nextDoc: CircuitDocument = {
        ...st.document,
        components: [...st.document.components, comp],
        customIcs: customMap,
      };
      const isProg = isMcuComponentType(type) || type === 'fpga';
      set({
        document: nextDoc,
        undoStack,
        redoStack: [],
        selectedCompIds: [comp.id],
        selectedWireIds: [],
        activeCodeTargetId: isProg ? comp.id : st.activeCodeTargetId,
      });
      syncDocToWorker(nextDoc, false);
    },

    moveComponents: (moves, commitHistory) => {
      const st = get();
      const undoStack = commitHistory ? pushUndo(st.document) : st.undoStack;
      // Wires are re-attached from the board as it was when the drag began, so a part passing over a
      // loose wire end never picks it up and the route does not collect a kink per mouse step
      if (commitHistory || dragBase?.last !== st.document) dragBase = { base: st.document, last: st.document };
      const base = dragBase.base;
      const moveMap = new Map(moves.map((m) => [m.id, m]));

      const nextComps = st.document.components.map((c) => {
        const m = moveMap.get(c.id);
        return !m || (m.x === c.x && m.y === c.y) ? c : { ...c, x: m.x, y: m.y };
      });

      const nextDoc: CircuitDocument = {
        ...st.document,
        components: nextComps,
        wires: remapWires(base.wires, base.components, nextComps, st.document.customIcs),
      };
      dragBase.last = nextDoc;
      set({ document: nextDoc, undoStack, redoStack: commitHistory ? [] : st.redoStack });
      syncDocToWorker(nextDoc, false);
    },

    rotateSelected: () => {
      const st = get();
      if (st.selectedCompIds.length === 0) return;
      const sel = new Set(st.selectedCompIds);
      const picked = st.document.components.filter((c) => sel.has(c.id));
      if (picked.length === 0) return;
      const undoStack = pushUndo(st.document);
      const icMap = st.document.customIcs;

      // One part turns in place; a selection turns as a group about its middle
      const ids = [...sel].sort().join(',');
      let center: Point = { x: picked[0]!.x, y: picked[0]!.y };
      if (picked.length > 1) {
        if (groupPivot?.doc === st.document && groupPivot.ids === ids) {
          center = groupPivot.center;
        } else {
          const boxes = picked.map((c) => getComponentBounds(c, icMap));
          center = snapPoint({
            x: (Math.min(...boxes.map((b) => b.left)) + Math.max(...boxes.map((b) => b.right))) / 2,
            y: (Math.min(...boxes.map((b) => b.top)) + Math.max(...boxes.map((b) => b.bottom))) / 2,
          });
        }
      }
      const turn = (p: Point): Point => ({ x: center.x - (p.y - center.y), y: center.y + (p.x - center.x) });
      const components = st.document.components.map((c) =>
        sel.has(c.id)
          ? { ...c, ...turn(c), rotation: (((c.rotation + 90) % 360) as 0 | 90 | 180 | 270) }
          : c,
      );

      // Wires lying wholly inside the selection turn with it; the others are re-attached
      const pinSet = (comps: PlacedComponent[]) =>
        new Set(comps.flatMap((c) => getAllWorldPins(c, icMap).map((p) => `${p.x},${p.y}`)));
      const selPins = pinSet(picked);
      const otherPins = pinSet(st.document.components.filter((c) => !sel.has(c.id)));
      const inside = new Set(
        st.document.wires
          .filter((w) => {
            const ends = [w.points[0]!, w.points[w.points.length - 1]!].map((p) => `${p.x},${p.y}`);
            if (ends.some((e) => otherPins.has(e))) return false;
            return ends.every((e) => selPins.has(e)) || (picked.length > 1 && st.selectedWireIds.includes(w.id));
          })
          .map((w) => w.id),
      );
      const outside = st.document.wires.filter((w) => !inside.has(w.id));
      const remapped = new Map(remapWires(outside, st.document.components, components, icMap).map((w) => [w.id, w]));
      const wires = st.document.wires.map((w) =>
        inside.has(w.id) ? { ...w, points: w.points.map(turn) } : remapped.get(w.id)!,
      );

      const nextDoc: CircuitDocument = { ...st.document, components, wires };
      groupPivot = { doc: nextDoc, ids, center };
      set({ document: nextDoc, undoStack, redoStack: [] });
      syncDocToWorker(nextDoc, false);
    },

    duplicateSelected: () => {
      const st = get();
      placeClip(collectClip(st.document, st.selectedCompIds, st.selectedWireIds));
    },

    copySelected: () => {
      const st = get();
      const clip = collectClip(st.document, st.selectedCompIds, st.selectedWireIds);
      if (clip.components.length > 0 || clip.wires.length > 0) set({ clipboard: clip });
    },

    pasteClipboard: () => {
      const clip = get().clipboard;
      if (clip) placeClip(clip);
    },

    deleteSelected: () => {
      const st = get();
      if (st.selectedCompIds.length === 0 && st.selectedWireIds.length === 0) return;
      const compSet = new Set(st.selectedCompIds);
      const wireSet = new Set(st.selectedWireIds);
      const undoStack = pushUndo(st.document);
      cancelDraftWire();
      const nextDoc: CircuitDocument = {
        ...st.document,
        components: st.document.components.filter((c) => !compSet.has(c.id)),
        wires: st.document.wires.filter((w) => !wireSet.has(w.id)),
      };
      set({
        document: nextDoc,
        undoStack,
        redoStack: [],
        selectedCompIds: [],
        selectedWireIds: [],
      });
      syncDocToWorker(nextDoc, false);
    },

    addWire: (points) => {
      const st = get();
      const undoStack = pushUndo(st.document);
      const nextDoc: CircuitDocument = {
        ...st.document,
        wires: [...st.document.wires, { id: makeId('w'), points }],
      };
      set({ document: nextDoc, undoStack, redoStack: [] });
      syncDocToWorker(nextDoc, false);
    },

    updateComponentProp: (compId, key, value, resetSimState = false) => {
      const st = get();
      const comp = st.document.components.find((c) => c.id === compId);
      if (!comp || (comp.props[key] === value && !resetSimState)) return;
      const nextDoc: CircuitDocument = {
        ...st.document,
        components: st.document.components.map((c) =>
          c.id === compId ? { ...c, props: { ...c.props, [key]: value } } : c,
        ),
      };
      // a held pushbutton is momentary, not an edit
      if (key !== 'pressed') recordEdit(typeof value === 'boolean' ? null : `${compId}:${key}`, nextDoc);
      set({ document: nextDoc });
      syncDocToWorker(nextDoc, resetSimState);
    },

    updateComponentLabel: (compId, label) => {
      const st = get();
      const next = label.slice(0, LIMITS.maxLabelChars);
      const comp = st.document.components.find((c) => c.id === compId);
      if (!comp || comp.label === next) return;
      const nextDoc: CircuitDocument = {
        ...st.document,
        components: st.document.components.map((c) =>
          c.id === compId ? { ...c, label: next } : c,
        ),
      };
      recordEdit(`${compId}:label`, nextDoc);
      set({ document: nextDoc });
    },

    flashMcuCode: (compId, code, mode) => {
      const st = get();
      const comp = st.document.components.find((c) => c.id === compId);
      const clockHz = Number(comp?.props.clockHz ?? 1_000_000);
      const nextDoc: CircuitDocument = {
        ...st.document,
        components: st.document.components.map((c) => {
          if (c.id !== compId) return c;
          const nextProps: Record<string, PropValue> = { ...c.props, code, mode };
          delete nextProps.firmwareData;
          delete nextProps.firmwareFormat;
          delete nextProps.firmwareName;
          return { ...c, props: nextProps };
        }),
      };
      set({ document: nextDoc });
      postWorker({ type: 'flash_mcu', componentId: compId, code, mode, clockHz });
    },

    flashMcuBinary: (compId, firmware) => {
      const st = get();
      const comp = st.document.components.find((c) => c.id === compId);
      const defaultHz =
        comp?.type === 'mcu_avr' ? 16_000_000 : comp?.type === 'mcu_rp2040' ? 12_000_000 : 1_000_000;
      const clockHz = Number(comp?.props.clockHz ?? defaultHz);
      const nextDoc: CircuitDocument = {
        ...st.document,
        components: st.document.components.map((c) =>
          c.id === compId
            ? {
              ...c,
              props: {
                ...c.props,
                mode: firmware.format,
                firmwareData: firmware.data,
                firmwareFormat: firmware.format,
                firmwareName: firmware.fileName ?? `${firmware.format}_firmware`,
              },
            }
            : c,
        ),
      };
      set({ document: nextDoc });
      postWorker({ type: 'flash_mcu_binary', componentId: compId, firmware, clockHz });
    },

    setCompilerEndpoint: (url) => {
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem('eleclyra.compilerEndpoint', url);
        }
      } catch {
        // Ignore storage access errors
      }
      set({ compilerEndpoint: url });
    },

    sendSerial: (componentId, text) => postWorker({ type: 'serial_write', componentId, text }),

    compileFpgaCode: (compId, verilog) => {
      const st = get();
      const nextDoc: CircuitDocument = {
        ...st.document,
        components: st.document.components.map((c) =>
          c.id === compId ? { ...c, props: { ...c.props, verilog } } : c,
        ),
      };
      set({ document: nextDoc });
      postWorker({ type: 'compile_fpga', componentId: compId, verilog });
    },

    attachProbe: (channelIdx, targetKey) => {
      const st = get();
      let friendlyLabel = st.document.probes[channelIdx]?.label ?? `CH${channelIdx + 1}`;
      if (targetKey.startsWith('wire:')) {
        const wireId = targetKey.slice(5);
        const wIdx = st.document.wires.findIndex((w) => w.id === wireId);
        friendlyLabel = wIdx >= 0 ? `Wire #${wIdx + 1}` : `Wire`;
      } else {
        const sep = targetKey.indexOf(':');
        if (sep > 0) {
          const comp = st.document.components.find((c) => c.id === targetKey.slice(0, sep));
          const pin = comp
            ? getComponentDef(comp, st.document.customIcs).pins.find(
              (p) => p.id === targetKey.slice(sep + 1),
            )
            : undefined;
          if (comp && pin) friendlyLabel = `${comp.label}.${pin.label}`;
        }
      }
      const probes = st.document.probes.map((p, idx) =>
        idx === channelIdx ? { ...p, targetKey, label: friendlyLabel, enabled: true } : p,
      );
      const nextDoc = { ...st.document, probes };
      set({
        document: nextDoc,
        showOscilloscope: true,
        showInstrumentsDock: true,
        activeInstrumentTab:
          st.activeInstrumentTab === 'analyzer' ? 'oscilloscope' : st.activeInstrumentTab,
        tool: 'select',
      });
      syncDocToWorker(nextDoc, false);
    },

    updateProbe: (channelIdx, patch) => {
      const st = get();
      const probes = st.document.probes.map((p, idx) =>
        idx === channelIdx ? { ...p, ...patch } : p,
      );
      const nextDoc = { ...st.document, probes };
      set({ document: nextDoc });
      syncDocToWorker(nextDoc, false);
    },

    setActiveProbeIndex: (idx) => set({ activeProbeIndex: idx }),

    setShowCodeStudio: (open, targetCompId) =>
      set((st) => ({
        showCodeStudio: open,
        activeCodeTargetId: targetCompId !== undefined ? targetCompId : st.activeCodeTargetId,
        ...(open ? { rightTab: 'code' as const, rightDrawerOpen: true } : null),
      })),

    setShowAiAssistant: (open) =>
      set(open ? { showAiAssistant: true, rightTab: 'ai', rightDrawerOpen: true } : { showAiAssistant: false }),

    setShowOscilloscope: (open) =>
      set((st) => ({
        showOscilloscope: open,
        showInstrumentsDock: open,
        activeInstrumentTab: open && st.activeInstrumentTab === 'analyzer'
          ? 'oscilloscope'
          : st.activeInstrumentTab,
      })),

    setShowInstrumentsDock: (open) =>
      set({ showInstrumentsDock: open, showOscilloscope: open }),

    setActiveInstrumentTab: (tab) =>
      set({
        activeInstrumentTab: tab,
        showInstrumentsDock: true,
        showOscilloscope: true,
      }),

    setInstrumentDockHeight: (height) => set({ instrumentDockHeight: height }),

    setLogicMapping: (patch) =>
      set((st) => ({
        logicMapping: { ...st.logicMapping, ...patch },
        logicMappingManual: true,
      })),

    autoDetectLogicMapping: () =>
      set({
        logicMapping: autoDetectChannelMapping(
          logicBufferRef.channels,
          logicBufferRef.samples,
        ),
        logicMappingManual: false,
      }),

    undo: () => {
      const st = get();
      if (st.undoStack.length === 0) return;
      const prev = st.undoStack[st.undoStack.length - 1]!;
      restore(prev, {
        undoStack: st.undoStack.slice(0, -1),
        redoStack: [...st.redoStack, snapshot(st.document)],
      });
    },

    redo: () => {
      const st = get();
      if (st.redoStack.length === 0) return;
      const next = st.redoStack[st.redoStack.length - 1]!;
      restore(next, {
        redoStack: st.redoStack.slice(0, -1),
        undoStack: pushUndo(st.document),
      });
    },
  };
});

let autosaveTimer: ReturnType<typeof setTimeout> | null = null;

/** Writes the pending autosave now */
function flushAutosave(): void {
  if (autosaveTimer === null) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  const st = useCircuitStore.getState();
  writeAutosave(st.document, st.activePresetId, st.speed);
}

useCircuitStore.subscribe((state, prev) => {
  if (state.document === prev.document) return;
  if (autosaveTimer !== null) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(flushAutosave, AUTOSAVE_DELAY_MS);
});

if (typeof window !== 'undefined') {
  window.addEventListener?.('pagehide', flushAutosave);
  // phones may kill a background tab without ever firing pagehide
  window.document?.addEventListener?.('visibilitychange', () => {
    if (window.document.visibilityState === 'hidden') flushAutosave();
  });
}
