/**
 * AC small-signal analysis. The circuit is solved for its DC operating point with the simulator's MNA solver, every
 * part is replaced by its linear equivalent at that point (same equations and device models as the transient
 * solver), and the complex MNA system is solved once per frequency with a unit stimulus on one source.
 */
import { getComponentDef } from '../engine/catalog.ts';
import { isMcuComponentType } from '../engine/mcu/registry.ts';
import {
  evaluateDiode,
  evaluateNmos,
  evaluateNpnBjt,
  evaluatePmos,
  evaluatePnpBjt,
  G_MIN,
  getLedVf,
  type BjtEval,
} from '../engine/mna/devices.ts';
import { evaluateInAmpTransfer, evaluateDigipotResistances, evaluateLdoRegulator } from '../engine/models/analogIcs.ts';
import { getDmmRuntime, planDmm } from '../engine/models/dmm.ts';
import { buildTransformerWindings, evaluateInductorParams } from '../engine/models/magnetics.ts';
import {
  computeLdrResistance,
  computeThermistorResistance,
  evaluateCapacitorModel,
  evaluateVaristor,
} from '../engine/models/passives.ts';
import { evaluateBatteryModel, evaluateSolarCell } from '../engine/models/powerProtection.ts';
import {
  evaluateDarlingtonNpn,
  evaluateDepletionOrJfet,
  evaluateIgbt,
  evaluatePhotodiode,
  evaluateTunnelDiode,
  evaluateVaractorCapacitance,
  evaluateVaractorConduction,
} from '../engine/models/semiconductors.ts';
import { behaviouralExpr, controlledModel } from '../engine/sources/stamp.ts';
import type { CircuitDocument, PlacedComponent } from '../engine/types.ts';
import { ComplexSystem } from './complex.ts';
import {
  acUnsupportedParts,
  asDcComponent,
  listNets,
  netlistWarnings,
  netName,
  nodeOf,
  prepareCircuit,
  solveDc,
  type DcSolution,
  type Prepared,
} from './common.ts';

export const MAX_AC_POINTS = 2000;

export interface AcRequest {
  doc: CircuitDocument;
  sourceId: string;
  outNode: number;
  fStart: number;
  fStop: number;
  pointsPerDecade: number;
}

export interface AcCorner {
  freq: number;
  phaseDeg: number;
}

export interface AcResult {
  freq: number[];
  gainDb: number[];
  /** Unwrapped, degrees */
  phaseDeg: number[];
  /** 'dB' for V/V, 'dBΩ' when the stimulus is a current source */
  gainUnit: 'dB' | 'dBΩ';
  peak: { freq: number; gainDb: number; phaseDeg: number };
  /** -3 dB points below / above the peak, null when the response does not drop 3 dB inside the range */
  lowCorner: AcCorner | null;
  highCorner: AcCorner | null;
  /** Frequency where the gain falls through 0 dB above the peak */
  unityFreq: number | null;
  sourceName: string;
  outputName: string;
  warnings: string[];
}

/** Sources an AC sweep can drive. */
export function isStimulusType(c: PlacedComponent): boolean {
  return c.type === 'func_gen' || c.type === 'dc_source' || c.type === 'current_source' || c.type === 'battery';
}

/** Branch equation: v(a) - v(b) + Σ coeff·v(node) - Σ (r + jωl)·i[j] = e. The branch current flows a → b. */
interface Branch {
  a: number;
  b: number;
  e: number;
  terms: Array<{ j: number; r: number; l: number }>;
  controls: Array<{ node: number; coeff: number }>;
}

export interface LinearModel {
  nodeCount: number;
  /** Real entries of the admittance matrix (node numbers, 0 = ground) */
  g: Array<{ row: number; col: number; g: number }>;
  /** Capacitances between two nodes, with series resistance */
  c: Array<{ a: number; b: number; c: number; esr: number }>;
  branches: Branch[];
  /** Current injected into a node by the stimulus */
  injections: Array<{ node: number; i: number }>;
  warnings: string[];
}

function slope(f: (v: number) => number, v: number): number {
  const h = 1e-6;
  return (f(v + h) - f(v - h)) / (2 * h);
}

/** Builds the small-signal equivalent of every part at the operating point `op`. */
export function linearise(p: Prepared, op: DcSolution, sourceId: string): LinearModel {
  const model: LinearModel = { nodeCount: p.netlist.nodeCount, g: [], c: [], branches: [], injections: [], warnings: [] };
  const V = op.res.nodeVoltages;
  let idealOpamp = false;

  const addJ = (row: number, col: number, g: number) => {
    if (row > 0 && col > 0 && g !== 0) model.g.push({ row, col, g });
  };
  const G = (a: number, b: number, g: number) => {
    addJ(a, a, g);
    addJ(b, b, g);
    addJ(a, b, -g);
    addJ(b, a, -g);
  };
  const branch = (a: number, b: number, e: number, r: number, l = 0): Branch => {
    const br: Branch = { a, b, e, terms: [{ j: model.branches.length, r, l }], controls: [] };
    model.branches.push(br);
    return br;
  };

  for (const comp of p.flat) {
    const id = comp.id;
    const n = (pin: string) => nodeOf(p, id, pin);
    const v = (pin: string) => V[n(pin)] ?? 0;
    const num = (key: string, fallback: number) => Number(comp.props[key] ?? fallback);
    const stimulus = id === sourceId ? 1 : 0;
    const diode = (a: string, k: string, params: Parameters<typeof evaluateDiode>[1]) =>
      G(n(a), n(k), evaluateDiode(v(a) - v(k), params).gd);
    const resistor = (a: string, b: string, ohms: number) => G(n(a), n(b), 1 / ohms);
    const bjt = (ev: BjtEval) => {
      const [b, c, e] = [n('b'), n('c'), n('e')];
      addJ(b, b, ev.gbb);
      addJ(b, c, ev.gbc);
      addJ(b, e, ev.gbe);
      addJ(c, b, ev.gcb);
      addJ(c, c, ev.gcc);
      addJ(c, e, ev.gce);
      addJ(e, b, ev.geb);
      addJ(e, c, ev.gec);
      addJ(e, e, ev.gee);
    };
    /** Three-terminal transistor whose output current flows drain → source */
    const fet = (gate: string, drain: string, source: string, current: (vg: number, vd: number, vs: number) => number) => {
      const [vg, vd, vs] = [v(gate), v(drain), v(source)];
      const partial = [
        [n(gate), slope((x) => current(x, vd, vs), vg)],
        [n(drain), slope((x) => current(vg, x, vs), vd)],
        [n(source), slope((x) => current(vg, vd, x), vs)],
      ] as const;
      for (const [col, g] of partial) {
        addJ(n(drain), col, g);
        addJ(n(source), col, -g);
      }
    };

    const controlled = controlledModel(comp);
    if (controlled) {
      const { k, gIn, output } = controlled;
      const [pos, neg, cp, cn] = [n('pos'), n('neg'), n('cp'), n('cn')];
      G(cp, cn, gIn);
      if (output === 'voltage') {
        branch(pos, neg, 0, 0).controls.push({ node: cp, coeff: -k }, { node: cn, coeff: k });
      } else {
        G(pos, neg, 1e-8);
        addJ(pos, cp, -k);
        addJ(pos, cn, k);
        addJ(neg, cp, k);
        addJ(neg, cn, -k);
      }
      continue;
    }
    if (comp.props.deviceId === 'src_behavioral') {
      // Partial derivatives of the formula around the operating point
      const [pos, neg, in1, in2] = [n('pos'), n('neg'), n('in1'), n('in2')];
      const fn = behaviouralExpr(comp);
      const f = (a: number, b: number) => {
        const y = typeof fn === 'string' ? 0 : fn(a, b, 0);
        return Number.isFinite(y) ? y : 0;
      };
      const [v1, v2] = [v('in1') - v('neg'), v('in2') - v('neg')];
      const d1 = slope((x) => f(x, v2), v1);
      const d2 = slope((x) => f(v1, x), v2);
      const controls = [
        { node: in1, coeff: -d1 },
        { node: in2, coeff: -d2 },
        { node: neg, coeff: d1 + d2 },
      ];
      if (comp.props.output === 'current') {
        G(pos, neg, 1e-8);
        for (const c of controls) {
          addJ(pos, c.node, c.coeff);
          addJ(neg, c.node, -c.coeff);
        }
      } else {
        branch(pos, neg, 0, 1e-6).controls.push(...controls);
      }
      continue;
    }

    switch (comp.type) {
      case 'resistor':
        resistor('a', 'b', Math.max(0.01, num('resistance', 220)));
        break;
      case 'potentiometer': {
        const total = Math.max(1, num('resistance', 10000));
        const w = Math.max(0.005, Math.min(0.995, num('wiper', 0.5)));
        resistor('a', 'w', w * total);
        resistor('w', 'b', (1 - w) * total);
        break;
      }
      case 'capacitor': {
        const m = evaluateCapacitorModel(comp, 1, 0, v('a') - v('b'), Boolean(op.res.burnedOutByComp[id]));
        if (m.reverseFault || m.overvoltageFault || op.res.burnedOutByComp[id]) {
          G(n('a'), n('b'), m.gEff);
          model.warnings.push(`${comp.label} is damaged at the operating point (reverse or over-voltage) and acts as a resistor.`);
        } else {
          G(n('a'), n('b'), m.gLeak);
          model.c.push({ a: n('a'), b: n('b'), c: m.capacitance, esr: m.esr });
        }
        break;
      }
      case 'varactor':
        G(n('a'), n('k'), 1e-9 + evaluateVaractorConduction(comp, v('a') - v('k')).gd);
        model.c.push({ a: n('a'), b: n('k'), c: evaluateVaractorCapacitance(comp, v('a') - v('k')), esr: 0 });
        break;
      case 'inductor':
      case 'solenoid': {
        const current = op.res.pinCurrentsByComp[id]?.[0] ?? 0;
        const { lEff, rDcr } = evaluateInductorParams(comp, current);
        branch(n('a'), n('b'), 0, rDcr, lEff);
        break;
      }
      case 'transformer':
      case 'coupled_inductor':
      case 'transformer_ct': {
        const base = model.branches.length;
        const spec = buildTransformerWindings(comp, nodeOf.bind(null, p), base, []);
        spec.windings.forEach((w, row) => {
          const br = branch(w.nA, w.nB, 0, w.rWinding, spec.mutualMatrix[row]![row]!);
          spec.mutualMatrix[row]!.forEach((l, col) => {
            if (col !== row && l !== 0) br.terms.push({ j: base + col, r: 0, l });
          });
        });
        break;
      }
      case 'dc_source':
      case 'func_gen':
        branch(n('pos'), n('neg'), stimulus, 1e-6);
        break;
      case 'battery':
        branch(n('pos'), n('neg'), stimulus, evaluateBatteryModel(comp, num('socPct', 100) / 100).rInt);
        break;
      case 'current_source':
        G(n('pos'), n('neg'), 1e-8);
        if (stimulus) model.injections.push({ node: n('pos'), i: 1 }, { node: n('neg'), i: -1 });
        break;
      case 'solar_cell':
        G(n('pos'), n('neg'), slope((x) => evaluateSolarCell(comp, x).iNetIntoPos, v('pos') - v('neg')));
        break;
      case 'ldr':
        resistor('a', 'b', computeLdrResistance(comp));
        break;
      case 'thermistor': {
        const rise = Math.min(85, (op.res.powerByComp[id] ?? 0) * num('rThermal', 40));
        resistor('a', 'b', computeThermistorResistance(comp, rise));
        break;
      }
      case 'varistor':
        G(n('a'), n('b'), slope((x) => evaluateVaristor(x, num('vClamp', 18), num('alpha', 14)).id, v('a') - v('b')));
        break;
      case 'res_array':
        for (let k = 1; k <= 4; k++) resistor(`a${k}`, `b${k}`, Math.max(0.1, num('resistance', 10000)));
        break;
      case 'switch_spst':
        G(n('a'), n('b'), comp.props.closed ? 100 : 1e-8);
        break;
      case 'pushbutton':
        G(n('a'), n('b'), comp.props.pressed ? 100 : 1e-8);
        break;
      case 'relay': {
        const on = op.res.relayClosedByComp[id] ?? false;
        resistor('coil_a', 'coil_b', Math.max(5, num('coilResistance', 120)));
        G(n('com'), n('no'), on ? 50 : 1e-8);
        G(n('com'), n('nc'), on ? 1e-8 : 50);
        break;
      }
      case 'dip_switch4':
        for (let k = 0; k < 4; k++) G(n(`a${k}`), n(`b${k}`), comp.props[`sw${k}`] ? 100 : 1e-8);
        break;
      case 'rotary_switch': {
        const pos = Math.max(0, Math.min(3, Math.round(num('position', 0))));
        for (let k = 0; k < 4; k++) G(n('com'), n(`p${k}`), k === pos ? 100 : 1e-8);
        break;
      }
      case 'keypad_4x4': {
        const key = num('pressedKey', -1);
        for (let r = 0; r < 4; r++) {
          for (let c = 0; c < 4; c++) G(n(`r${r}`), n(`c${c}`), key === r * 4 + c ? 50 : 1e-8);
        }
        break;
      }
      case 'pull_bus':
        for (let k = 0; k < 4; k++) resistor('vdd', `d${k}`, Math.max(100, num('resistance', 10000)));
        break;
      case 'fuse':
      case 'ptc_fuse':
      case 'breaker': {
        const tripped = op.res.burnedOutByComp[id] || (comp.type === 'breaker' && comp.props.tripped);
        G(n('a'), n('b'), tripped ? 1e-8 : 1 / Math.max(0.01, num('resistance', 0.05)));
        break;
      }
      case 'diode':
      case 'led':
      case 'zener':
        diode('a', 'k', {
          vf: comp.type === 'led' ? getLedVf(String(comp.props.color ?? 'cyan')) : comp.type === 'diode' ? num('vf', 0.7) : 0.7,
          rs: comp.type === 'led' ? 4.0 : 1.5,
          n: 1.8,
          isZener: comp.type === 'zener',
          vz: num('vz', 3.3),
        });
        break;
      case 'seven_seg': {
        const vf = getLedVf(String(comp.props.color ?? 'cyan'));
        for (const seg of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) diode(seg, 'com', { vf, rs: 4.5, n: 1.8, isZener: false, vz: 0 });
        break;
      }
      case 'bridge_rectifier': {
        const params = { vf: num('vf', 0.7), rs: 0.4, n: 1.7, isZener: false, vz: 0 };
        diode('ac1', 'pos', params);
        diode('ac2', 'pos', params);
        diode('neg', 'ac1', params);
        diode('neg', 'ac2', params);
        break;
      }
      case 'tvs_diode': {
        const vz = Math.max(1.8, num('vBreakdown', 15));
        if (comp.props.bidirectional ?? true) G(n('a'), n('k'), Math.abs(v('a') - v('k')) > vz ? 2 : 1e-7);
        else diode('a', 'k', { vf: 0.7, rs: 0.5, n: 1.5, isZener: true, vz });
        break;
      }
      case 'photodiode':
        G(n('a'), n('k'), evaluatePhotodiode(comp, v('a') - v('k')).gd);
        break;
      case 'tunnel_diode':
        G(n('a'), n('k'), evaluateTunnelDiode(v('a') - v('k'), num('iPeak', 0.01), num('vPeak', 0.065)).gd);
        break;
      case 'npn_bjt':
        bjt(evaluateNpnBjt(v('b') - v('e'), v('b') - v('c'), Math.max(5, num('beta', 150))));
        break;
      case 'pnp_bjt':
        bjt(evaluatePnpBjt(v('e') - v('b'), v('c') - v('b'), Math.max(5, num('beta', 150))));
        break;
      case 'darlington_npn':
        bjt(evaluateDarlingtonNpn(v('b') - v('e'), v('b') - v('c'), num('beta', 2500)));
        break;
      case 'nmos':
      case 'pmos': {
        const evaluate = comp.type === 'pmos' ? evaluatePmos : evaluateNmos;
        const vth = Math.abs(num('vth', 1.8));
        const kp = Math.max(1e-4, num('kp', 0.25));
        addJ(n('g'), n('g'), 1e-8);
        fet('g', 'd', 's', (vg, vd, vs) => evaluate(vg, vd, vs, vth, kp).id);
        break;
      }
      case 'nmos_depletion':
      case 'jfet_n': {
        const type = comp.type;
        if (type === 'jfet_n') diode('g', 's', { vf: 0.7, rs: 5, n: 1.5, isZener: false, vz: 0 });
        else G(n('g'), n('s'), 1e-8);
        fet('g', 'd', 's', (vg, vd, vs) => evaluateDepletionOrJfet(type, vg, vd, vs, comp).id);
        break;
      }
      case 'igbt':
        G(n('g'), n('e'), 1e-8);
        fet('g', 'c', 'e', (vg, vc, ve) => evaluateIgbt(vg, vc, ve, comp).id);
        break;
      case 'opamp': {
        const gain = Math.max(10, num('gain', 100000));
        const rail = Math.max(1, num('railV', 12));
        const th = Math.tanh(Math.max(-20, Math.min(20, (gain * (v('inp') - v('inn'))) / rail)));
        const gm = gain * (1 - th * th);
        if (Math.abs(th) > 0.98) model.warnings.push(`${comp.label} is saturated at the operating point, so it has almost no AC gain.`);
        idealOpamp = true;
        G(n('inp'), n('inn'), 1e-7);
        // Same row as the transient solver: v(out) + 1 Ω·i = gm·(v+ - v-)
        branch(n('out'), 0, 0, -1).controls.push({ node: n('inp'), coeff: -gm }, { node: n('inn'), coeff: gm });
        break;
      }
      case 'inamp': {
        const rail = Math.max(2, num('railV', 12));
        const gain = num('gain', 10);
        const [vp, vn, vr] = [v('inp'), v('inn'), v('ref')];
        const out = (a: number, b: number, r: number) => evaluateInAmpTransfer(a, b, r, rail, -rail, gain);
        G(n('inp'), n('inn'), 1e-7);
        idealOpamp = true;
        branch(n('out'), 0, 0, 1).controls.push(
          { node: n('inp'), coeff: -slope((x) => out(x, vn, vr), vp) },
          { node: n('inn'), coeff: -slope((x) => out(vp, x, vr), vn) },
          { node: n('ref'), coeff: -slope((x) => out(vp, vn, x), vr) },
        );
        break;
      }
      case 'ldo_reg': {
        const [vIn, gnd] = [v('in'), v('gnd')];
        const en = n('en') > 0 ? v('en') : null;
        const out = (i: number, g: number) =>
          evaluateLdoRegulator(i, g, en, num('vOut', 3.3), num('vDropout', 0.35));
        const gOut = 1 / out(vIn, gnd).rOut;
        G(n('in'), n('gnd'), 1 / 20000);
        addJ(n('out'), n('out'), gOut);
        addJ(n('out'), n('in'), -gOut * slope((x) => out(x, gnd).vOut, vIn));
        addJ(n('out'), n('gnd'), -gOut * slope((x) => out(vIn, x).vOut, gnd));
        break;
      }
      case 'digipot': {
        const r = evaluateDigipotResistances(comp);
        resistor('a', 'w', r.rTop);
        resistor('w', 'b', r.rBottom);
        break;
      }
      case 'lcd_16x2':
        resistor('vdd', 'vss', 3300);
        for (const pin of ['rs', 'e', 'd4', 'd5', 'd6', 'd7']) addJ(n(pin), n(pin), 1e-7);
        break;
      case 'dmm': {
        const plan = planDmm(comp, getDmmRuntime(new Map(), comp));
        G(n('vp'), n('com'), plan.gVpCom);
        G(n('ma'), n('com'), plan.gMaCom);
        break;
      }
      default:
        if (isMcuComponentType(comp.type)) {
          // Regulated board rails are AC ground behind 50 mΩ
          for (const pin of getComponentDef(comp, p.customIcs).pins) {
            if (/^(3v3|5v)\d*$/.test(pin.id)) addJ(n(pin.id), n(pin.id), 20);
          }
        }
    }
  }
  if (idealOpamp) model.warnings.push('Op-amps and in-amps are modelled without a bandwidth or slew limit.');
  return model;
}

/** Returns a function giving the complex voltage of `outNode` at frequency f (Hz). */
export function transferFunction(model: LinearModel, outNode: number): (f: number) => { re: number; im: number } {
  const nv = model.nodeCount - 1;
  const sys = new ComplexSystem(nv + model.branches.length);
  return (f: number) => {
    const w = 2 * Math.PI * f;
    sys.clear();
    for (let i = 0; i < nv; i++) sys.add(i, i, G_MIN);
    for (const e of model.g) sys.add(e.row - 1, e.col - 1, e.g);
    for (const cap of model.c) {
      // y = jωC / (1 + jω·esr·C)
      const x = w * cap.c;
      const d = 1 + (x * cap.esr) ** 2;
      const re = (x * x * cap.esr) / d;
      const im = x / d;
      const a = cap.a - 1;
      const b = cap.b - 1;
      sys.add(a, a, re, im);
      sys.add(b, b, re, im);
      sys.add(a, b, -re, -im);
      sys.add(b, a, -re, -im);
    }
    model.branches.forEach((br, k) => {
      const row = nv + k;
      if (br.a > 0) {
        sys.add(br.a - 1, row, 1);
        sys.add(row, br.a - 1, 1);
      }
      if (br.b > 0) {
        sys.add(br.b - 1, row, -1);
        sys.add(row, br.b - 1, -1);
      }
      for (const t of br.terms) sys.add(row, nv + t.j, -t.r, -w * t.l);
      for (const c of br.controls) sys.add(row, c.node - 1, c.coeff);
      if (br.e !== 0) sys.addRhs(row, br.e);
    });
    for (const inj of model.injections) sys.addRhs(inj.node - 1, inj.i);
    if (!sys.solve()) throw new Error(`The AC equations are singular at ${f.toPrecision(3)} Hz (check for shorted sources).`);
    return { re: sys.re[outNode - 1] ?? 0, im: sys.im[outNode - 1] ?? 0 };
  };
}

const toDb = (re: number, im: number): number => 20 * Math.log10(Math.max(1e-20, Math.hypot(re, im)));
const toDeg = (re: number, im: number): number => (Math.atan2(im, re) * 180) / Math.PI;

export function frequencyPoints(fStart: number, fStop: number, perDecade: number): number[] {
  if (!(fStart > 0) || !(fStop > fStart) || !Number.isFinite(fStop)) {
    throw new Error('Start frequency must be above 0 Hz and below the stop frequency.');
  }
  const decades = Math.log10(fStop / fStart);
  const n = Math.max(2, Math.min(MAX_AC_POINTS, Math.ceil(decades * Math.max(1, perDecade)) + 1));
  return Array.from({ length: n }, (_, i) => fStart * (fStop / fStart) ** (i / (n - 1)));
}

export function acAnalysis(req: AcRequest, onProgress?: (done: number) => void): AcResult {
  const p = prepareCircuit(req.doc);
  const unsupported = acUnsupportedParts(p);
  if (unsupported.length > 0) {
    throw new Error(`AC analysis cannot model: ${unsupported.map((u) => `${u.label} (${u.reason})`).join('; ')}.`);
  }
  const source = p.doc.components.find((c) => c.id === req.sourceId);
  if (!source || !isStimulusType(source)) throw new Error('Pick a source to drive the sweep.');
  if (!(req.outNode > 0 && req.outNode < p.netlist.nodeCount)) throw new Error('Pick an output net.');
  if (nodeOf(p, source.id, 'pos') === nodeOf(p, source.id, 'neg')) {
    throw new Error(`${source.label} has both terminals on the same net.`);
  }
  const freq = frequencyPoints(req.fStart, req.fStop, req.pointsPerDecade);

  const op = solveDc(p, p.flat.map(asDcComponent));
  if (!op.converged) throw new Error('The DC operating point did not converge, so there is nothing to linearise around.');
  const model = linearise(p, op, source.id);
  const h = transferFunction(model, req.outNode);

  const gainDb: number[] = [];
  const phaseDeg: number[] = [];
  let prevPhase = 0;
  for (let i = 0; i < freq.length; i++) {
    const { re, im } = h(freq[i]!);
    gainDb.push(toDb(re, im));
    let phase = toDeg(re, im);
    if (i > 0) phase -= 360 * Math.round((phase - prevPhase) / 360);
    phaseDeg.push(phase);
    prevPhase = phase;
    if (i % 25 === 24) onProgress?.((i + 1) / freq.length);
  }

  let peakIdx = 0;
  for (let i = 1; i < gainDb.length; i++) if (gainDb[i]! > gainDb[peakIdx]! + 1e-9) peakIdx = i;

  /** Exact crossing of `level` between samples i and j (bisection on log frequency). */
  const crossing = (i: number, j: number, level: number): AcCorner => {
    let lo = freq[i]!;
    let hi = freq[j]!;
    const loAbove = gainDb[i]! >= level;
    for (let k = 0; k < 40; k++) {
      const mid = Math.sqrt(lo * hi);
      const { re, im } = h(mid);
      if (toDb(re, im) >= level === loAbove) lo = mid;
      else hi = mid;
    }
    const f = Math.sqrt(lo * hi);
    const { re, im } = h(f);
    let phase = toDeg(re, im);
    phase -= 360 * Math.round((phase - phaseDeg[i]!) / 360);
    return { freq: f, phaseDeg: phase };
  };

  const level = gainDb[peakIdx]! - 10 * Math.log10(2);
  let lowCorner: AcCorner | null = null;
  let highCorner: AcCorner | null = null;
  for (let i = peakIdx - 1; i >= 0; i--) {
    if (gainDb[i]! < level) {
      lowCorner = crossing(i, i + 1, level);
      break;
    }
  }
  for (let i = peakIdx + 1; i < gainDb.length; i++) {
    if (gainDb[i]! < level) {
      highCorner = crossing(i - 1, i, level);
      break;
    }
  }
  let unityFreq: number | null = null;
  for (let i = peakIdx + 1; i < gainDb.length; i++) {
    if (gainDb[i - 1]! > 0 && gainDb[i]! <= 0) {
      unityFreq = crossing(i - 1, i, 0).freq;
      break;
    }
  }

  const net = listNets(p).find((x) => x.node === req.outNode);
  const warnings = [...netlistWarnings(p), ...model.warnings];
  if (!op.settled) warnings.unshift('No stable DC state: the circuit oscillates, so this linear response may be meaningless.');
  if (gainDb[peakIdx]! < -300) warnings.unshift('The stimulus does not reach the output net.');
  return {
    freq,
    gainDb,
    phaseDeg,
    gainUnit: source.type === 'current_source' ? 'dBΩ' : 'dB',
    peak: { freq: freq[peakIdx]!, gainDb: gainDb[peakIdx]!, phaseDeg: phaseDeg[peakIdx]! },
    lowCorner,
    highCorner,
    unityFreq,
    sourceName: source.label,
    outputName: net ? netName(net) : `node ${req.outNode}`,
    warnings,
  };
}
