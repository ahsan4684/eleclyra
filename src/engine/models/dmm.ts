import type { DmmTelemetry, PlacedComponent } from '../types.ts';

/**
 * Digital multimeter physics + display logic.
 *
 * The meter is a three-jack instrument (`vp` = VΩ jack, `com`, `ma` = mA/A jack) with an isolated
 * floating input. How each function loads / drives the circuit under test:
 *
 *  - DC / AC volts, frequency : 10 MΩ input impedance between vp and com (real meters: 10 MΩ).
 *  - DC / AC amps            : the red lead is in the `ma` jack; a series shunt (1 Ω on the mA ranges,
 *                              0.1 Ω on the 10 A range) between `ma` and `com` creates the real ammeter
 *                              burden. The internal fuse (400 mA on the mA ranges, 10 A on the A range) melts
 *                              on an I²t basis; once blown the jack is an open circuit until reset.
 *  - Resistance              : Thevenin test source (1.2 V open-circuit behind the range resistor, i.e. a
 *                              Norton current source with a ~1.2 V clamp) drives vp -> DUT -> com; the meter
 *                              computes R = Rref * Vm / (Voc - Vm). On a powered circuit the extra voltage
 *                              corrupts the reading exactly like a real meter does.
 *  - Continuity              : same as resistance on the 600 Ω scale, beeper flag below 30 Ω (40 Ω release).
 *  - Diode test              : 3 V source behind 2.4 kΩ (~1 mA at a silicon forward drop); shows Vf or OL.
 *  - Capacitance             : relaxation / charge-time method. Cycle: (1) discharge the DUT through 10 Ω
 *                              (up to 0.3 s), (2) charge it from a 1 V source through a range resistor Rs
 *                              (1 Ω .. 10 MΩ, auto-picked so the time constant is near 20 ms), (3) detect the
 *                              moment V crosses 63.2 % of the source and compute C = t / (Rs * ln((Voc-V0)/
 *                              (Voc-Vth))). It responds to the real capacitance (and leakage / resistance in
 *                              parallel causes OL when the DUT never charges to 63.2 %). Accuracy is limited
 *                              to roughly one simulator time step per time constant.
 *  - True-RMS AC             : AC-coupled RMS integrated over one full signal cycle (cycle boundaries come
 *                              from a Schmitt trigger with interpolated crossing instants), falling back to a
 *                              100 ms sliding window when no periodic signal is detected. DC component and
 *                              frequency / duty (zero-crossing counter) are available as secondary readings.
 *
 * Everything is numerically defensive: no NaN / Infinity can leave this module.
 *
 * CONTRACT for other modules (workbench, UI):
 *  - archetype `dmm`, pins `vp` (red, VΩ), `com` (black), `ma` (red, mA/A)
 *  - props: mode (DmmMode), range ('auto' | '1'..'7'), hold, rel, minMax ('off'|'max'|'min'), sound,
 *    fuseBlown, fuseReset (increment to replace the fuse)
 *  - snapshot.componentTelemetry[id].dmm (`DmmTelemetry`): mode, label, value + baseUnit (SI), raw,
 *    text + unit (LCD), range, rangeIdx, auto, overload ('OL'), beeping, fuseBlown, hold, rel,
 *    minMax, secondary, frequency, duty
 */

export type DmmMode =
  | 'dcv'
  | 'acv'
  | 'dca'
  | 'aca'
  | 'ohms'
  | 'continuity'
  | 'diode'
  | 'capacitance'
  | 'frequency';

export const DMM_MODE_LIST: DmmMode[] = [
  'dcv',
  'acv',
  'dca',
  'aca',
  'ohms',
  'continuity',
  'diode',
  'capacitance',
  'frequency',
];

export const DMM_MODE_LABEL: Record<DmmMode, string> = {
  dcv: 'DC V',
  acv: 'AC V',
  dca: 'DC A',
  aca: 'AC A',
  ohms: 'Ω',
  continuity: 'CONT',
  diode: 'DIODE',
  capacitance: 'CAP',
  frequency: 'Hz',
};

export const DMM_BASE_UNIT: Record<DmmMode, string> = {
  dcv: 'V',
  acv: 'V',
  dca: 'A',
  aca: 'A',
  ohms: 'Ω',
  continuity: 'Ω',
  diode: 'V',
  capacitance: 'F',
  frequency: 'Hz',
};

/** Full-scale values of the selectable ranges per function (lowest to highest). */
export const DMM_RANGES: Record<DmmMode, number[]> = {
  dcv: [0.6, 6, 60, 600, 1000],
  acv: [0.6, 6, 60, 600, 750],
  dca: [6e-3, 60e-3, 400e-3, 10],
  aca: [6e-3, 60e-3, 400e-3, 10],
  ohms: [600, 6e3, 60e3, 600e3, 6e6, 60e6],
  continuity: [600],
  diode: [3],
  capacitance: [6e-9, 60e-9, 600e-9, 6e-6, 60e-6, 600e-6, 6e-3],
  frequency: [600, 6e3, 60e3, 600e3, 6e6, 60e6],
};

/** Voltage-input impedance (10 MΩ). */
export const DMM_INPUT_G = 1e-7;
const LEAK_G = 1e-9;
const SHUNT_MA_OHMS = 1.0;
const SHUNT_A_OHMS = 0.1;
export const DMM_FUSE_MA_AMPS = 0.4;
export const DMM_FUSE_A_AMPS = 10;
/** Accumulated (I/Irated)^2 - 1 overload "seconds" before the fuse melts. */
const FUSE_MELT_BUDGET = 0.02;
const OHMS_VOC = 1.2;
const DIODE_VOC = 3.0;
const DIODE_RS = 2400;
const CONT_RS = 600;
const CONT_BEEP_ON_OHMS = 30;
const CONT_BEEP_OFF_OHMS = 40;
const CAP_VOC = 1.0;
const CAP_DISCHARGE_G = 0.1;
const CAP_RS = [1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7];
const CAP_TAU_TARGET = 0.02;
const CAP_THRESHOLD = 0.632 * CAP_VOC;
const WINDOW_SEC = 0.1;

interface CycleStats {
  rmsAc: number;
  mean: number;
  duration: number;
  end: number;
}

/** Per-meter runtime state, kept inside the solver state (cleared on simulation reset). */
export interface DmmRuntime {
  mode: DmmMode | '';
  t: number;
  // Sliding window of recent samples (value, dt)
  wv: number[];
  wdt: number[];
  whead: number;
  wT: number;
  wS1: number;
  wS2: number;
  scanCount: number;
  level: number;
  pkpk: number;
  // Edge / cycle tracking
  havePrev: boolean;
  prevV: number;
  hi: boolean;
  lastRise: number;
  fallT: number;
  periods: number[];
  duty: number;
  cycOn: boolean;
  cycT: number;
  cycS1: number;
  cycS2: number;
  cyc: CycleStats | null;
  // Fuse
  heat: number;
  blown: boolean;
  fuseResetSeen: number;
  propBlownSeen: boolean;
  // Range / beeper
  rangeIdx: number;
  beeping: boolean;
  // Capacitance relaxation measurement
  capPhase: 'dis' | 'chg';
  capT: number;
  capRsIdx: number;
  capV0: number;
  capPrevV: number;
  capValue: number;
  capValid: boolean;
  // Display state
  held: DmmTelemetry | null;
  relRef: number | null;
  mmMax: number;
  mmMin: number;
}

export function createDmmRuntime(comp: PlacedComponent): DmmRuntime {
  return {
    mode: '',
    t: 0,
    wv: [],
    wdt: [],
    whead: 0,
    wT: 0,
    wS1: 0,
    wS2: 0,
    scanCount: 0,
    level: 0,
    pkpk: 0,
    havePrev: false,
    prevV: 0,
    hi: false,
    lastRise: Number.NaN,
    fallT: Number.NaN,
    periods: [],
    duty: 0,
    cycOn: false,
    cycT: 0,
    cycS1: 0,
    cycS2: 0,
    cyc: null,
    heat: 0,
    blown: false,
    fuseResetSeen: Number(comp.props.fuseReset ?? 0) || 0,
    propBlownSeen: Boolean(comp.props.fuseBlown),
    rangeIdx: 0,
    beeping: false,
    capPhase: 'dis',
    capT: 0,
    capRsIdx: 4,
    capV0: 0,
    capPrevV: 0,
    capValue: 0,
    capValid: false,
    held: null,
    relRef: null,
    mmMax: Number.NEGATIVE_INFINITY,
    mmMin: Number.POSITIVE_INFINITY,
  };
}

export function getDmmRuntime(map: Map<string, DmmRuntime>, comp: PlacedComponent): DmmRuntime {
  let rt = map.get(comp.id);
  if (!rt) {
    rt = createDmmRuntime(comp);
    map.set(comp.id, rt);
  }
  return rt;
}

export function readDmmMode(comp: PlacedComponent): DmmMode {
  const m = comp.props.mode;
  return typeof m === 'string' && (DMM_MODE_LIST as string[]).includes(m) ? (m as DmmMode) : 'dcv';
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function fin(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

function resetForMode(rt: DmmRuntime, mode: DmmMode): void {
  rt.mode = mode;
  rt.wv = [];
  rt.wdt = [];
  rt.whead = 0;
  rt.wT = 0;
  rt.wS1 = 0;
  rt.wS2 = 0;
  rt.scanCount = 0;
  rt.level = 0;
  rt.pkpk = 0;
  rt.havePrev = false;
  rt.hi = false;
  rt.lastRise = Number.NaN;
  rt.fallT = Number.NaN;
  rt.periods = [];
  rt.duty = 0;
  rt.cycOn = false;
  rt.cycT = 0;
  rt.cycS1 = 0;
  rt.cycS2 = 0;
  rt.cyc = null;
  rt.heat = 0;
  rt.rangeIdx = mode === 'ohms' ? DMM_RANGES.ohms.length - 1 : 0;
  rt.beeping = false;
  rt.capPhase = 'dis';
  rt.capT = 0;
  rt.capRsIdx = 4;
  rt.capValid = false;
  rt.capValue = 0;
  rt.held = null;
  rt.relRef = null;
  rt.mmMax = Number.NEGATIVE_INFINITY;
  rt.mmMin = Number.POSITIVE_INFINITY;
}

/** Idempotent: applies mode changes, fuse reset / manual fuse-blown prop edits. Safe to call from stamp + telemetry. */
function syncState(comp: PlacedComponent, rt: DmmRuntime, mode: DmmMode): void {
  if (rt.mode !== mode) resetForMode(rt, mode);
  const resetCount = Number(comp.props.fuseReset ?? 0) || 0;
  if (resetCount !== rt.fuseResetSeen) {
    rt.fuseResetSeen = resetCount;
    rt.blown = false;
    rt.heat = 0;
  }
  const propBlown = Boolean(comp.props.fuseBlown);
  if (rt.propBlownSeen && !propBlown) {
    rt.blown = false;
    rt.heat = 0;
  }
  rt.propBlownSeen = propBlown;
}

function shuntOhms(idx: number): number {
  return idx >= 3 ? SHUNT_A_OHMS : SHUNT_MA_OHMS;
}

export interface DmmPlan {
  mode: DmmMode;
  rangeIdx: number;
  auto: boolean;
  /** Conductance stamped vp <-> com */
  gVpCom: number;
  /** Conductance stamped ma <-> com */
  gMaCom: number;
  /** Thevenin source (injects vSrc*gSrc into vp, returned through com) */
  vSrc: number;
  gSrc: number;
  /** Source resistance for ohms / continuity / diode / capacitance charge phase */
  rs: number;
  blown: boolean;
}

/** Describes what the meter stamps into the matrix this step (identical in the stamp and the telemetry pass). */
export function planDmm(comp: PlacedComponent, rt: DmmRuntime): DmmPlan {
  const mode = readDmmMode(comp);
  syncState(comp, rt, mode);
  const list = DMM_RANGES[mode];
  const rangeProp = String(comp.props.range ?? 'auto');
  const auto = rangeProp === 'auto' || list.length === 1;
  const idx = auto
    ? clamp(Math.round(rt.rangeIdx), 0, list.length - 1)
    : clamp((parseInt(rangeProp, 10) || 1) - 1, 0, list.length - 1);
  const blown = rt.blown || Boolean(comp.props.fuseBlown);
  const plan: DmmPlan = {
    mode,
    rangeIdx: idx,
    auto,
    gVpCom: LEAK_G,
    gMaCom: LEAK_G,
    vSrc: 0,
    gSrc: 0,
    rs: 0,
    blown,
  };
  switch (mode) {
    case 'dcv':
    case 'acv':
    case 'frequency':
      plan.gVpCom = DMM_INPUT_G;
      break;
    case 'dca':
    case 'aca':
      plan.gMaCom = blown ? 1e-8 : 1 / shuntOhms(idx);
      break;
    case 'ohms':
    case 'continuity':
    case 'diode': {
      plan.rs = mode === 'ohms' ? list[idx]! : mode === 'continuity' ? CONT_RS : DIODE_RS;
      plan.vSrc = mode === 'diode' ? DIODE_VOC : OHMS_VOC;
      plan.gSrc = 1 / plan.rs;
      plan.gVpCom = plan.gSrc;
      break;
    }
    case 'capacitance': {
      if (rt.capPhase === 'dis') {
        plan.gVpCom = CAP_DISCHARGE_G;
      } else {
        plan.rs = CAP_RS[clamp(rt.capRsIdx, 0, CAP_RS.length - 1)]!;
        plan.gSrc = 1 / plan.rs;
        plan.vSrc = CAP_VOC;
        plan.gVpCom = plan.gSrc;
      }
      break;
    }
  }
  return plan;
}

// ---------------------------------------------------------------------------------------------
// Signal processing
// ---------------------------------------------------------------------------------------------

function addCycle(rt: DmmRuntime, v: number, d: number): void {
  if (!rt.cycOn || d <= 0) return;
  rt.cycS1 += v * d;
  rt.cycS2 += v * v * d;
  rt.cycT += d;
}

function pushSample(rt: DmmRuntime, v: number, dt: number, minPk: number): void {
  rt.wv.push(v);
  rt.wdt.push(dt);
  rt.wT += dt;
  rt.wS1 += v * dt;
  rt.wS2 += v * v * dt;
  while (rt.wT > WINDOW_SEC + 1e-12 && rt.wv.length - rt.whead > 1) {
    const o = rt.whead++;
    const ov = rt.wv[o]!;
    const od = rt.wdt[o]!;
    rt.wT -= od;
    rt.wS1 -= ov * od;
    rt.wS2 -= ov * ov * od;
  }
  if (rt.whead > 2048) {
    rt.wv.splice(0, rt.whead);
    rt.wdt.splice(0, rt.whead);
    rt.whead = 0;
    // re-sum to cancel accumulated floating-point drift
    let t = 0;
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < rt.wv.length; i++) {
      const x = rt.wv[i]!;
      const d = rt.wdt[i]!;
      t += d;
      s1 += x * d;
      s2 += x * x * d;
    }
    rt.wT = t;
    rt.wS1 = s1;
    rt.wS2 = s2;
  }

  // Re-level the Schmitt trigger from the window extremes every few samples
  rt.scanCount++;
  if (rt.scanCount >= 8 || rt.wv.length - rt.whead < 2) {
    rt.scanCount = 0;
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (let i = rt.whead; i < rt.wv.length; i++) {
      const x = rt.wv[i]!;
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }
    if (Number.isFinite(lo) && Number.isFinite(hi)) {
      rt.pkpk = hi - lo;
      rt.level = 0.5 * (hi + lo);
    }
  }

  // Zero-crossing / comparator-style edge detection with interpolated crossing instants
  const tNow = rt.t;
  const tPrev = tNow - dt;
  if (rt.pkpk < minPk || !Number.isFinite(rt.pkpk)) {
    rt.hi = v >= rt.level;
    addCycle(rt, v, dt);
    rt.prevV = v;
    rt.havePrev = true;
    return;
  }
  const hy = 0.04 * rt.pkpk;
  const up = rt.level + hy;
  const dn = rt.level - hy;
  const dv = v - rt.prevV;
  if (!rt.havePrev) {
    rt.hi = v >= rt.level;
    rt.havePrev = true;
    rt.prevV = v;
    return;
  }
  if (!rt.hi && v >= up) {
    const frac = dv > 1e-15 ? clamp((up - rt.prevV) / dv, 0, 1) : 1;
    const tc = tPrev + dt * frac;
    rt.hi = true;
    // The portion of this sample before the crossing belongs to the old cycle
    addCycle(rt, v, tc - tPrev);
    if (rt.cycOn && rt.cycT > 0) {
      const mean = rt.cycS1 / rt.cycT;
      const ms = rt.cycS2 / rt.cycT;
      rt.cyc = { rmsAc: Math.sqrt(Math.max(0, ms - mean * mean)), mean, duration: rt.cycT, end: tc };
    }
    if (Number.isFinite(rt.lastRise)) {
      const period = tc - rt.lastRise;
      if (period > 0) {
        rt.periods.push(period);
        if (rt.periods.length > 3) rt.periods.shift();
        if (Number.isFinite(rt.fallT) && rt.fallT > rt.lastRise && rt.fallT < tc) {
          rt.duty = clamp((rt.fallT - rt.lastRise) / period, 0, 1);
        }
      }
    }
    rt.lastRise = tc;
    rt.cycOn = true;
    rt.cycT = 0;
    rt.cycS1 = 0;
    rt.cycS2 = 0;
    addCycle(rt, v, tNow - tc);
  } else {
    if (rt.hi && v <= dn) {
      rt.hi = false;
      const frac = dv < -1e-15 ? clamp((dn - rt.prevV) / dv, 0, 1) : 1;
      rt.fallT = tPrev + dt * frac;
    }
    addCycle(rt, v, dt);
  }
  rt.prevV = v;
}

function windowMean(rt: DmmRuntime, fallback: number): number {
  return rt.wT > 0 ? rt.wS1 / rt.wT : fallback;
}

function windowAcRms(rt: DmmRuntime): number {
  if (rt.wT <= 0) return 0;
  const mean = rt.wS1 / rt.wT;
  return Math.sqrt(Math.max(0, rt.wS2 / rt.wT - mean * mean));
}

function averagePeriod(rt: DmmRuntime): number {
  if (rt.periods.length === 0) return 0;
  let s = 0;
  for (const p of rt.periods) s += p;
  return s / rt.periods.length;
}

function frequencyOf(rt: DmmRuntime): number {
  const p = averagePeriod(rt);
  if (p <= 0 || !Number.isFinite(rt.lastRise)) return 0;
  if (rt.t - rt.lastRise > 2.5 * p + 1e-3) return 0;
  return 1 / p;
}

function freshCycle(rt: DmmRuntime): CycleStats | null {
  const c = rt.cyc;
  if (!c) return null;
  if (rt.t - c.end > 2.5 * c.duration + 1e-3) return null;
  return c;
}

function updateFuse(rt: DmmRuntime, plan: DmmPlan, absI: number, dt: number): void {
  if (rt.blown || plan.blown) return;
  const rating = plan.rangeIdx >= 3 ? DMM_FUSE_A_AMPS : DMM_FUSE_MA_AMPS;
  if (absI > rating) {
    const k = absI / rating;
    rt.heat += (k * k - 1) * dt;
    if (rt.heat >= FUSE_MELT_BUDGET) {
      rt.blown = true;
    }
  } else {
    rt.heat = Math.max(0, rt.heat - 2 * dt);
  }
}

function stepCapacitance(rt: DmmRuntime, vm: number, dt: number): void {
  rt.capT += dt;
  if (rt.capPhase === 'dis') {
    if ((rt.capT >= 2e-4 && Math.abs(vm) < 0.02) || rt.capT >= 0.3) {
      rt.capPhase = 'chg';
      rt.capT = 0;
      rt.capV0 = vm;
      rt.capPrevV = vm;
    }
    return;
  }
  const rs = CAP_RS[clamp(rt.capRsIdx, 0, CAP_RS.length - 1)]!;
  if (vm >= CAP_THRESHOLD) {
    const dv = vm - rt.capPrevV;
    const frac = dv > 1e-12 ? clamp((CAP_THRESHOLD - rt.capPrevV) / dv, 0, 1) : 1;
    const tCross = Math.max(1e-12, rt.capT - dt + dt * frac);
    const v0 = clamp(rt.capV0, -0.5, CAP_THRESHOLD * 0.9);
    const lnArg = (CAP_VOC - v0) / (CAP_VOC - CAP_THRESHOLD);
    const tau = tCross / Math.max(1e-6, Math.log(lnArg));
    const c = fin(tau / rs, 0);
    rt.capValue = Math.max(0, c);
    rt.capValid = true;
    // Auto-select the next charge resistor so that tau lands near CAP_TAU_TARGET
    const want = c > 1e-15 ? CAP_TAU_TARGET / c : CAP_RS[CAP_RS.length - 1]!;
    let best = 0;
    let bestErr = Number.POSITIVE_INFINITY;
    for (let i = 0; i < CAP_RS.length; i++) {
      const err = Math.abs(Math.log(CAP_RS[i]! / want));
      if (err < bestErr) {
        bestErr = err;
        best = i;
      }
    }
    rt.capRsIdx = best;
    rt.capPhase = 'dis';
    rt.capT = 0;
    return;
  }
  rt.capPrevV = vm;
  if (rt.capT >= 0.6) {
    // Never reached 63.2 %: the DUT leaks (or is huge). Try a faster charge resistor, else report OL.
    if (rt.capRsIdx > 0) {
      rt.capRsIdx -= 1;
    } else {
      rt.capValid = false;
    }
    rt.capPhase = 'dis';
    rt.capT = 0;
  }
}

function theveninResistance(vm: number, voc: number, rs: number): number {
  const den = voc - vm;
  if (den <= 1e-7 * Math.max(1, voc)) return 1e15;
  if (vm <= 0) return 0;
  return fin((rs * vm) / den, 1e15);
}

function autoPick(list: number[], absVal: number, cur: number): number {
  let idx = clamp(cur, 0, list.length - 1);
  while (idx < list.length - 1 && absVal > list[idx]!) idx++;
  while (idx > 0 && absVal < 0.9 * list[idx - 1]!) idx--;
  return idx;
}

// ---------------------------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------------------------

const PREFIXES: Array<[number, string]> = [
  [1e9, 'G'],
  [1e6, 'M'],
  [1e3, 'k'],
  [1, ''],
  [1e-3, 'm'],
  [1e-6, 'µ'],
  [1e-9, 'n'],
  [1e-12, 'p'],
];

function prefixFor(fs: number): [number, string] {
  for (const [scale, sym] of PREFIXES) {
    if (fs / scale > 1.0001) return [scale, sym];
  }
  return [1e-12, 'p'];
}

/** Formats a value like a 4-digit meter display: `text` = LCD digits, `unit` = prefix + base unit. */
export function formatDmmValue(
  value: number,
  fullScale: number,
  baseUnit: string,
): { text: string; unit: string } {
  const [scale, sym] = prefixFor(fullScale);
  const fsScaled = fullScale / scale;
  const decimals = clamp(3 - Math.floor(Math.log10(Math.max(1e-9, fsScaled))), 0, 4);
  let text = (fin(value) / scale).toFixed(decimals);
  if (/^-0(\.0+)?$/.test(text)) text = text.slice(1);
  return { text, unit: `${sym}${baseUnit}` };
}

/** Compact engineering string for secondary lines and range labels ("4.7 kΩ"). */
export function dmmEng(val: number, baseUnit: string): string {
  const a = Math.abs(fin(val));
  if (a === 0) return `0 ${baseUnit}`;
  let scale = 1e-12;
  let sym = 'p';
  for (const [s, p] of PREFIXES) {
    if (a >= s * 0.9999) {
      scale = s;
      sym = p;
      break;
    }
  }
  return `${+(val / scale).toPrecision(4)} ${sym}${baseUnit}`;
}

// ---------------------------------------------------------------------------------------------
// Per-step update + display pipeline
// ---------------------------------------------------------------------------------------------

export interface DmmStepInput {
  /** V(vp) - V(com) */
  vm: number;
  /** Current through the ma->com shunt (positive = entering the ma jack) */
  iA: number;
  dt: number;
  /** true only for a converged, time-advancing step (state may be mutated) */
  advance: boolean;
}

export function stepDmm(comp: PlacedComponent, rt: DmmRuntime, plan: DmmPlan, inp: DmmStepInput): DmmTelemetry {
  const mode = plan.mode;
  const list = DMM_RANGES[mode];
  const baseUnit = DMM_BASE_UNIT[mode];
  const isCurrent = mode === 'dca' || mode === 'aca';
  const vm = fin(inp.vm);
  const iA = fin(inp.iA);
  const dt = fin(inp.dt);
  const adv = inp.advance && dt > 0;
  const sig = isCurrent ? iA : vm;

  if (adv) {
    rt.t += dt;
    if (isCurrent) updateFuse(rt, plan, Math.abs(iA), dt);
    if (mode === 'dcv' || mode === 'acv' || mode === 'dca' || mode === 'aca' || mode === 'frequency') {
      const minPk = mode === 'dca' || mode === 'aca' ? 1e-5 : mode === 'frequency' ? 0.05 : 0.01;
      pushSample(rt, sig, dt, minPk);
    } else if (mode === 'capacitance') {
      stepCapacitance(rt, vm, dt);
    }
  }

  // --- raw measurement in base units --------------------------------------------------------
  let raw = 0;
  let dcPart = 0;
  let freq = 0;
  switch (mode) {
    case 'dcv':
    case 'dca':
      raw = windowMean(rt, sig);
      dcPart = raw;
      freq = frequencyOf(rt);
      break;
    case 'acv':
    case 'aca': {
      const c = freshCycle(rt);
      raw = c ? c.rmsAc : windowAcRms(rt);
      dcPart = c ? c.mean : windowMean(rt, sig);
      freq = frequencyOf(rt);
      break;
    }
    case 'frequency':
      raw = frequencyOf(rt);
      freq = raw;
      dcPart = windowMean(rt, sig);
      break;
    case 'ohms':
    case 'continuity':
      raw = theveninResistance(vm, OHMS_VOC, plan.rs);
      break;
    case 'diode':
      raw = Math.max(0, vm);
      break;
    case 'capacitance':
      raw = rt.capValid ? rt.capValue : Number.POSITIVE_INFINITY;
      break;
  }
  if (isCurrent && plan.blown) {
    raw = 0;
    dcPart = 0;
  }
  raw = Number.isNaN(raw) ? 0 : raw;

  // --- ranging / overload ------------------------------------------------------------------
  if (plan.auto && list.length > 1 && adv) {
    rt.rangeIdx = autoPick(list, Math.abs(raw), rt.rangeIdx);
  }
  const idx = plan.auto ? clamp(rt.rangeIdx, 0, list.length - 1) : plan.rangeIdx;
  const fs = list[idx]!;
  let overload: boolean;
  if (mode === 'diode') overload = raw >= DIODE_VOC * 0.985;
  else if (mode === 'continuity') overload = raw > 600;
  else overload = !Number.isFinite(raw) || Math.abs(raw) > fs * 1.0;

  // Continuity beeper with hysteresis
  let beeping = rt.beeping;
  if (mode === 'continuity') {
    beeping = overload ? false : raw < (rt.beeping ? CONT_BEEP_OFF_OHMS : CONT_BEEP_ON_OHMS);
    if (adv) rt.beeping = beeping;
  } else {
    beeping = false;
    if (adv) rt.beeping = false;
  }

  // --- REL / MIN-MAX ------------------------------------------------------------------------
  let shown = overload ? 0 : raw;
  const relOn = Boolean(comp.props.rel) && mode !== 'continuity';
  if (!relOn) {
    rt.relRef = null;
  } else if (rt.relRef === null && !overload) {
    rt.relRef = raw;
  }
  if (relOn && rt.relRef !== null && !overload) shown = raw - rt.relRef;

  const mmProp = comp.props.minMax === 'max' || comp.props.minMax === 'min' ? comp.props.minMax : 'off';
  let secondary = '';
  if (mmProp === 'off') {
    rt.mmMax = Number.NEGATIVE_INFINITY;
    rt.mmMin = Number.POSITIVE_INFINITY;
  } else if (!overload) {
    if (shown > rt.mmMax) rt.mmMax = shown;
    if (shown < rt.mmMin) rt.mmMin = shown;
    shown = mmProp === 'max' ? rt.mmMax : rt.mmMin;
    secondary = `${mmProp.toUpperCase()} ${dmmEng(shown, baseUnit)}`;
  }

  if (!secondary) {
    switch (mode) {
      case 'acv':
      case 'aca':
        secondary = `DC ${dmmEng(dcPart, baseUnit)}${freq > 0 ? `  ${dmmEng(freq, 'Hz')}` : ''}`;
        break;
      case 'dca':
        secondary = `burden ${dmmEng(Math.abs(iA) * shuntOhms(idx), 'V')}`;
        break;
      case 'frequency':
        secondary = freq > 0 ? `duty ${(rt.duty * 100).toFixed(1)} %` : '';
        break;
      case 'ohms':
        secondary = '';
        break;
      default:
        break;
    }
  }

  const fmt = formatDmmValue(shown, fs, baseUnit);
  const tel: DmmTelemetry = {
    mode,
    label: DMM_MODE_LABEL[mode],
    value: fin(shown),
    baseUnit,
    text: overload ? 'OL' : fmt.text,
    unit: fmt.unit,
    range: dmmEng(fs, baseUnit),
    rangeIdx: idx,
    auto: plan.auto,
    overload,
    beeping,
    fuseBlown: plan.blown || rt.blown,
    hold: false,
    rel: relOn && rt.relRef !== null,
    minMax: mmProp,
    secondary,
    raw: Number.isFinite(raw) ? raw : 0,
    frequency: fin(freq),
    duty: fin(rt.duty),
  };

  // --- HOLD ------------------------------------------------------------------------------
  if (Boolean(comp.props.hold)) {
    if (!rt.held) rt.held = tel;
    return { ...rt.held, hold: true, beeping: tel.beeping, fuseBlown: tel.fuseBlown };
  }
  rt.held = null;
  return tel;
}
