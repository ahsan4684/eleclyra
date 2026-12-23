import type { PlacedComponent } from '../types.ts';
import type { StampEnv, TelemetryEnv } from '../mna/parametricStamp.ts';
import { compileExpression, type Expr } from './expression.ts';
import { mainsValue, noiseValue, shapeValue } from './waveforms.ts';

/** Sense resistance of the current-controlled sources' control input. */
const SENSE_OHMS = 1e-3;
const MAX_OUTPUT = 1e4;

const deviceOf = (c: PlacedComponent): string => (typeof c.props.deviceId === 'string' ? c.props.deviceId : '');
const num = (c: PlacedComponent, key: string, fallback: number): number => {
  const v = Number(c.props[key] ?? fallback);
  return Number.isFinite(v) ? v : fallback;
};

export interface ControlledModel {
  /** Output is a voltage (branch) or a current delivered out of `pos` */
  output: 'voltage' | 'current';
  /** output = k · (V(cp) − V(cn)) */
  k: number;
  /** Conductance between the control pins */
  gIn: number;
}

/** Linear model of the four dependent sources (valid for DC, transient and AC small-signal). */
export function controlledModel(comp: PlacedComponent): ControlledModel | null {
  switch (deviceOf(comp)) {
    case 'src_vcvs':
      return { output: 'voltage', k: num(comp, 'gain', 10), gIn: 1e-9 };
    case 'src_vccs':
      return { output: 'current', k: num(comp, 'gm', 0.001), gIn: 1e-9 };
    case 'src_ccvs':
      return { output: 'voltage', k: num(comp, 'r', 1000) / SENSE_OHMS, gIn: 1 / SENSE_OHMS };
    case 'src_cccs':
      return { output: 'current', k: num(comp, 'gain', 100) / SENSE_OHMS, gIn: 1 / SENSE_OHMS };
    default:
      return null;
  }
}

/** Matrix branches needed by a source device, or undefined when the part is not one. */
export function sourceDeviceBranches(comp: PlacedComponent): number | undefined {
  const id = deviceOf(comp);
  if (id === 'src_mains' || id === 'src_noise' || id === 'src_behavioral') return 1;
  const model = controlledModel(comp);
  if (model) return model.output === 'voltage' ? 1 : 0;
  return undefined;
}

const expressions = new Map<string, Expr | string>();

/** Compiled formula, or the error message. */
export function behaviouralExpr(comp: PlacedComponent): Expr | string {
  const text = String(comp.props.expr ?? '');
  let hit = expressions.get(text);
  if (hit === undefined) {
    try {
      hit = compileExpression(text);
    } catch (e) {
      hit = e instanceof Error ? e.message : 'Invalid formula';
    }
    if (expressions.size >= 64) expressions.clear();
    expressions.set(text, hit);
  }
  return hit;
}

const isWaveCurrent = (c: PlacedComponent): boolean =>
  c.type === 'current_source' && !deviceOf(c) && String(c.props.waveform ?? 'dc') !== 'dc';

/** Current of a waveform current source; at the DC operating point (dt = 0) only the offset flows. */
function currentAt(c: PlacedComponent, t: number, dt: number): number {
  const offset = num(c, 'current', 0.01);
  return dt > 0 ? shapeValue(c, t, num(c, 'amplitude', 0.01), offset) : offset;
}

/** Voltage of the two-terminal sources handled here, or null. */
function voltageAt(c: PlacedComponent, t: number): number | null {
  const id = deviceOf(c);
  if (id === 'src_mains') return mainsValue(c, t);
  if (id === 'src_noise') return noiseValue(c, t);
  // The plain function generator only needs this path for the features the basic stamp lacks
  if (c.type === 'func_gen' && !id && (c.props.waveform === 'pwl' || num(c, 'phase', 0) !== 0)) {
    return shapeValue(c, t, num(c, 'amplitude', 5), num(c, 'offset', 0));
  }
  return null;
}

/** Couples branch `b` to the output pins and writes `V(pos) − V(neg) − rSeries·i` into its row. */
function stampOutputBranch(env: StampEnv, b: number, iPos: number, iNeg: number, rSeries: number): void {
  if (iPos >= 0) {
    env.sys.addMatrix(iPos, b, 1);
    env.sys.addMatrix(b, iPos, 1);
  }
  if (iNeg >= 0) {
    env.sys.addMatrix(iNeg, b, -1);
    env.sys.addMatrix(b, iNeg, -1);
  }
  env.sys.addMatrix(b, b, -Math.max(1e-6, rSeries));
}

/** Returns true when the part was fully stamped here. */
export function stampSourceDevice(comp: PlacedComponent, t: number, env: StampEnv): boolean {
  const { sys, matIdx, getPinNode, nodeV, stampG, stampI } = env;
  const node = (p: string) => getPinNode(comp.id, p);
  const add = (row: number, col: number, v: number) => {
    if (row >= 0 && col >= 0) sys.addMatrix(row, col, v);
  };

  if (isWaveCurrent(comp)) {
    stampI(node('neg'), node('pos'), currentAt(comp, t, env.dt));
    stampG(node('pos'), node('neg'), 1e-8);
    return true;
  }

  const volts = voltageAt(comp, t);
  if (volts !== null) {
    const b = env.branchIndex.get(comp.id)!;
    stampOutputBranch(env, b, matIdx(node('pos')), matIdx(node('neg')), num(comp, 'rSource', 0));
    sys.addRhs(b, volts);
    return true;
  }

  const model = controlledModel(comp);
  if (model) {
    const [p, n, cp, cn] = [matIdx(node('pos')), matIdx(node('neg')), matIdx(node('cp')), matIdx(node('cn'))];
    stampG(node('cp'), node('cn'), model.gIn);
    if (model.output === 'voltage') {
      const b = env.branchIndex.get(comp.id)!;
      stampOutputBranch(env, b, p, n, 0);
      add(b, cp, -model.k);
      add(b, cn, model.k);
    } else {
      stampG(node('pos'), node('neg'), 1e-8);
      add(p, cp, -model.k);
      add(p, cn, model.k);
      add(n, cp, model.k);
      add(n, cn, -model.k);
    }
    return true;
  }

  if (deviceOf(comp) === 'src_behavioral') {
    const b = env.branchIndex.get(comp.id)!;
    const [nPos, nNeg, n1, n2] = [node('pos'), node('neg'), node('in1'), node('in2')];
    const [p, n, i1, i2] = [matIdx(nPos), matIdx(nNeg), matIdx(n1), matIdx(n2)];
    const fn = behaviouralExpr(comp);
    const v1 = nodeV(n1) - nodeV(nNeg);
    const v2 = nodeV(n2) - nodeV(nNeg);
    const f = (a: number, c: number): number => {
      const y = typeof fn === 'string' ? 0 : fn(a, c, t);
      return Number.isFinite(y) ? Math.max(-MAX_OUTPUT, Math.min(MAX_OUTPUT, y)) : 0;
    };
    // Newton step: linearise the formula around the present input voltages
    const h = 1e-6;
    const f0 = f(v1, v2);
    const d1 = (f(v1 + h, v2) - f(v1 - h, v2)) / (2 * h);
    const d2 = (f(v1, v2 + h) - f(v1, v2 - h)) / (2 * h);
    const rest = f0 - d1 * v1 - d2 * v2;
    if (comp.props.output === 'current') {
      // branch current enters `pos`, so it is minus the delivered current
      if (p >= 0) sys.addMatrix(p, b, 1);
      if (n >= 0) sys.addMatrix(n, b, -1);
      sys.addMatrix(b, b, 1);
      add(b, i1, d1);
      add(b, i2, d2);
      add(b, n, -(d1 + d2));
      sys.addRhs(b, -rest);
      stampG(nPos, nNeg, 1e-8);
    } else {
      stampOutputBranch(env, b, p, n, 0);
      add(b, i1, -d1);
      add(b, i2, -d2);
      add(b, n, d1 + d2);
      sys.addRhs(b, rest);
    }
    return true;
  }
  return false;
}

/** Fills pin currents (positive = into the part, in catalog pin order) and power for parts stamped above. */
export function sourceDeviceTelemetry(comp: PlacedComponent, t: number, env: TelemetryEnv): boolean {
  const v = (p: string) => env.nodeVoltages[env.getPinNode(comp.id, p)]!;
  const branch = () => env.xPrev[env.branchIndex.get(comp.id)!]!;
  const id = deviceOf(comp);

  if (isWaveCurrent(comp)) {
    const i = currentAt(comp, t, env.dt);
    env.pinCurrentsByComp[comp.id] = [-i, i];
    env.powerByComp[comp.id] = Math.abs((v('pos') - v('neg')) * i);
    return true;
  }
  if (voltageAt(comp, t) !== null) {
    const i = branch();
    env.pinCurrentsByComp[comp.id] = [i, -i];
    env.powerByComp[comp.id] = (v('pos') - v('neg')) * i;
    return true;
  }
  const model = controlledModel(comp);
  if (model) {
    const vc = v('cp') - v('cn');
    const iIn = vc * model.gIn;
    const iPos = model.output === 'voltage' ? branch() : -model.k * vc;
    env.pinCurrentsByComp[comp.id] = [iIn, -iIn, iPos, -iPos];
    env.powerByComp[comp.id] = Math.abs((v('pos') - v('neg')) * iPos) + vc * iIn;
    return true;
  }
  if (id === 'src_behavioral') {
    const i = branch();
    env.pinCurrentsByComp[comp.id] = [0, 0, i, -i];
    env.powerByComp[comp.id] = Math.abs((v('pos') - v('neg')) * i);
    const fn = behaviouralExpr(comp);
    if (typeof fn === 'string') env.failureReasonByComp[comp.id] = `Formula error: ${fn}`;
    return true;
  }
  return false;
}
