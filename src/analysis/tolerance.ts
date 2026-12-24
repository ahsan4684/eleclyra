/** Monte Carlo tolerance analysis: the DC point of many builds whose resistors are each off by a random amount. */
import { MnaSolver } from '../engine/mna/mnaSolver.ts';
import type { CircuitDocument } from '../engine/types.ts';
import { asDcComponent, listNets, netlistWarnings, netName, prepareCircuit, solveDc } from './common.ts';

export const MAX_TOLERANCE_RUNS = 2000;

export interface ToleranceRequest {
  doc: CircuitDocument;
  /** Resistor tolerance in percent; values are spread evenly over ± this */
  percent: number;
  runs: number;
  seed?: number;
}

export interface ToleranceNet {
  name: string;
  nominal: number;
  min: number;
  mean: number;
  max: number;
  stdDev: number;
}

export interface ToleranceResult {
  nets: ToleranceNet[];
  runs: number;
  resistors: number;
  warnings: string[];
}

/** Small seeded generator (mulberry32), so a run can be repeated exactly. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function toleranceAnalysis(req: ToleranceRequest, onProgress?: (done: number) => void): ToleranceResult {
  if (!(req.percent > 0 && req.percent < 100)) throw new Error('Enter a tolerance above 0 and below 100 percent.');
  const runs = Math.max(2, Math.min(MAX_TOLERANCE_RUNS, Math.round(req.runs) || 200));
  const p = prepareCircuit(req.doc);
  const isResistor = (c: (typeof p.flat)[number]) => c.type === 'resistor' && typeof c.props.deviceId !== 'string';
  const resistors = p.flat.filter(isResistor).length;
  if (resistors === 0) throw new Error('Add a resistor: tolerance analysis varies resistor values.');

  const mna = new MnaSolver();
  const nominal = solveDc(p, p.flat.map(asDcComponent), mna);
  if (!nominal.converged) throw new Error('The DC solver did not converge for this circuit.');
  const nets = listNets(p).map((n) => {
    const v = nominal.res.nodeVoltages[n.node] ?? 0;
    return { node: n.node, name: netName(n), nominal: v, min: Infinity, max: -Infinity, mean: 0, m2: 0 };
  });

  const next = random(req.seed ?? 1);
  let done = 0;
  for (let i = 0; i < runs; i++) {
    const list = p.flat.map((c) => {
      if (!isResistor(c)) return asDcComponent(c);
      const factor = 1 + (req.percent / 100) * (2 * next() - 1);
      return asDcComponent({ ...c, props: { ...c.props, resistance: Number(c.props.resistance) * factor } });
    });
    const { res, converged } = solveDc(p, list, mna);
    if (!converged) mna.resetState();
    else {
      done++;
      for (const n of nets) {
        const v = res.nodeVoltages[n.node] ?? 0;
        n.min = Math.min(n.min, v);
        n.max = Math.max(n.max, v);
        // Welford's running mean and variance
        const delta = v - n.mean;
        n.mean += delta / done;
        n.m2 += delta * (v - n.mean);
      }
    }
    if (i % 10 === 9) onProgress?.((i + 1) / runs);
  }
  if (done === 0) throw new Error('No tolerance run converged for this circuit.');
  const warnings = netlistWarnings(p);
  if (done < runs) warnings.unshift(`${runs - done} of ${runs} runs did not converge and are left out.`);
  return {
    nets: nets.map(({ name, nominal, min, mean, max, m2 }) => ({ name, nominal, min, mean, max, stdDev: Math.sqrt(m2 / done) })),
    runs: done,
    resistors,
    warnings,
  };
}
