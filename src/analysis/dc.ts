/** DC operating point table and DC sweep, both solved with the simulator's MNA solver. */
import { getComponentDef } from '../engine/catalog.ts';
import { MnaSolver } from '../engine/mna/mnaSolver.ts';
import type { CircuitDocument, ComponentType, PlacedComponent } from '../engine/types.ts';
import {
  asDcComponent,
  isPinWired,
  listNets,
  netlistWarnings,
  netName,
  nodeOf,
  notDrivenParts,
  prepareCircuit,
  solveDc,
  type Prepared,
} from './common.ts';

export interface OpNet {
  node: number;
  name: string;
  voltage: number;
}

export interface OpPart {
  id: string;
  label: string;
  type: ComponentType;
  /** First pin minus second pin, for two-pin parts */
  vAcross: number | null;
  /** Current flowing into each wired pin (A) */
  pins: Array<{ label: string; current: number }>;
  power: number;
}

export interface OpResult {
  nets: OpNet[];
  parts: OpPart[];
  warnings: string[];
}

function dcWarnings(p: Prepared): string[] {
  const warnings = netlistWarnings(p);
  for (const n of notDrivenParts(p)) warnings.push(`${n.label}: ${n.reason}. Values on its nets may differ from the live simulation.`);
  if (p.doc.components.some((c) => c.type === 'func_gen')) warnings.push('Signal generators are held at their offset (DC) value.');
  return warnings;
}

export function operatingPoint(doc: CircuitDocument): OpResult {
  const p = prepareCircuit(doc);
  const { res, converged, settled } = solveDc(p, p.flat.map(asDcComponent));
  if (!converged) throw new Error('The DC solver did not converge for this circuit.');
  const warnings = dcWarnings(p);
  if (!settled) warnings.unshift('No stable DC state (oscillator or latching circuit). The values are one snapshot.');
  for (const reason of Object.values(res.failureReasonByComp)) warnings.push(reason);

  const nets = listNets(p).map((n) => ({ node: n.node, name: netName(n), voltage: res.nodeVoltages[n.node] ?? 0 }));
  const parts: OpPart[] = [];
  for (const c of p.doc.components) {
    if (c.type === 'ground') continue;
    const def = getComponentDef(c, p.customIcs);
    const currents = res.pinCurrentsByComp[c.id];
    const pins = def.pins.flatMap((pin, i) =>
      currents?.[i] !== undefined && isPinWired(p, c.id, pin.id) ? [{ label: pin.label, current: currents[i]! }] : [],
    );
    if (pins.length === 0) continue;
    const v = (i: number) => res.nodeVoltages[nodeOf(p, c.id, def.pins[i]!.id)] ?? 0;
    parts.push({
      id: c.id,
      label: c.label,
      type: c.type,
      vAcross: def.pins.length === 2 ? v(0) - v(1) : null,
      pins,
      power: res.powerByComp[c.id] ?? 0,
    });
  }
  return { nets, parts, warnings };
}

// ---------------------------------------------------------------------------------------------------------------
// Sweep

export interface SweepParam {
  key: string;
  label: string;
  unit: string;
}

const SWEEPABLE: Partial<Record<ComponentType, SweepParam>> = {
  dc_source: { key: 'voltage', label: 'Voltage', unit: 'V' },
  func_gen: { key: 'offset', label: 'DC offset', unit: 'V' },
  current_source: { key: 'current', label: 'Current', unit: 'A' },
  resistor: { key: 'resistance', label: 'Resistance', unit: 'Ω' },
  potentiometer: { key: 'wiper', label: 'Wiper position', unit: '' },
  ldr: { key: 'lux', label: 'Light', unit: 'lx' },
  thermistor: { key: 'temperatureC', label: 'Temperature', unit: '°C' },
};

export function sweepParamOf(c: PlacedComponent): SweepParam | null {
  return (typeof c.props.deviceId !== 'string' && SWEEPABLE[c.type]) || null;
}

export const MAX_SWEEP_POINTS = 1001;
export const MAX_SWEEP_TRACES = 4;

export interface SweepRequest {
  doc: CircuitDocument;
  compId: string;
  start: number;
  stop: number;
  points: number;
  log: boolean;
  /** Net nodes to plot (up to 4) */
  nodes: number[];
  /** Also record the current into the first pin of this part */
  currentOf?: string;
}

export interface SweepResult {
  param: SweepParam & { component: string };
  x: number[];
  voltages: Array<{ name: string; y: number[] }>;
  current: { name: string; y: number[] } | null;
  log: boolean;
  warnings: string[];
}

export function sweepValues(start: number, stop: number, points: number, log: boolean): number[] {
  const n = Math.max(2, Math.min(MAX_SWEEP_POINTS, Math.round(points)));
  if (!Number.isFinite(start) || !Number.isFinite(stop) || start === stop) {
    throw new Error('Enter two different start and stop values.');
  }
  if (log && (start <= 0 || stop <= 0)) throw new Error('A logarithmic sweep needs start and stop above zero.');
  return Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    return log ? start * (stop / start) ** t : start + (stop - start) * t;
  });
}

export function dcSweep(req: SweepRequest, onProgress?: (done: number) => void): SweepResult {
  const p = prepareCircuit(req.doc);
  const target = p.doc.components.find((c) => c.id === req.compId);
  const param = target && sweepParamOf(target);
  if (!target || !param) throw new Error('Pick a source or resistor to sweep.');
  const x = sweepValues(req.start, req.stop, req.points, req.log);
  if (param.key === 'resistance' && x.some((v) => v <= 0)) throw new Error('Resistance must stay above zero.');
  if (param.key === 'wiper' && x.some((v) => v < 0 || v > 1)) throw new Error('Wiper position runs from 0 to 1.');

  const nets = listNets(p);
  const nodes = req.nodes.slice(0, MAX_SWEEP_TRACES);
  const voltages = nodes.map((node) => {
    const net = nets.find((n) => n.node === node);
    return { name: net ? netName(net) : `node ${node}`, y: [] as number[] };
  });
  const probe = req.currentOf ? p.doc.components.find((c) => c.id === req.currentOf) : undefined;
  const current = probe
    ? { name: `${probe.label} current into pin ${getComponentDef(probe, p.customIcs).pins[0]?.label ?? '1'}`, y: [] as number[] }
    : null;

  const mna = new MnaSolver();
  let failed = 0;
  let unsettled = 0;
  for (let i = 0; i < x.length; i++) {
    const list = p.flat.map((c) =>
      asDcComponent(c.id === target.id ? { ...c, props: { ...c.props, [param.key]: x[i]! } } : c),
    );
    const { res, converged, settled } = solveDc(p, list, mna);
    if (!converged) {
      failed++;
      mna.resetState();
    } else if (!settled) unsettled++;
    nodes.forEach((node, k) => voltages[k]!.y.push(converged ? (res.nodeVoltages[node] ?? 0) : NaN));
    if (current && probe) current.y.push(converged ? (res.pinCurrentsByComp[probe.id]?.[0] ?? NaN) : NaN);
    if (i % 10 === 9) onProgress?.((i + 1) / x.length);
  }
  const warnings = dcWarnings(p);
  if (failed > 0) warnings.unshift(`${failed} of ${x.length} points did not converge and are left as gaps.`);
  if (unsettled > 0) warnings.unshift(`${unsettled} of ${x.length} points have no stable DC state.`);
  return { param: { ...param, component: target.label }, x, voltages, current, log: req.log, warnings };
}
