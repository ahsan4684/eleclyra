/**
 * Shared pieces of the offline analyses: circuit preparation, net names, the settled DC operating point and the
 * rules that say which parts an analysis can and cannot model. Pure (no DOM), runs in the analysis worker and Vitest.
 */
import { getComponentDef } from '../engine/catalog.ts';
import { expandCustomSubcircuits } from '../engine/customIc/expand.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import { isMcuComponentType } from '../engine/mcu/registry.ts';
import { MnaSolver, type MnaSolveResult } from '../engine/mna/mnaSolver.ts';
import { countComponentBranches } from '../engine/mna/parametricStamp.ts';
import { isBuiltinAnalogDevice } from '../engine/models/builtinAnalogDevices.ts';
import { isBuiltinDigitalDevice } from '../engine/models/builtinDigitalDevices.ts';
import { compileNetlist } from '../engine/netlist.ts';
import { controlledModel } from '../engine/sources/stamp.ts';
import type { CircuitDocument, CompiledNetlist, ComponentType, PlacedComponent } from '../engine/types.ts';

/** Largest MNA matrix an analysis will build (dense solver: cost grows with the cube of this). */
export const MAX_UNKNOWNS = 400;

export interface Prepared {
  doc: CircuitDocument;
  /** Circuit with sub-circuit / SPICE custom ICs expanded, as the simulator solves it */
  flat: PlacedComponent[];
  netlist: CompiledNetlist;
  customIcs: Record<string, CustomIcDefinition>;
}

export function prepareCircuit(doc: CircuitDocument): Prepared {
  if (doc.components.length === 0) throw new Error('The board is empty. Place some components first.');
  const customIcs = doc.customIcs ?? {};
  const flat = expandCustomSubcircuits(doc.components, doc.wires, customIcs).flatComponents;
  const netlist = compileNetlist(doc.components, doc.wires, customIcs);
  const unknowns = netlist.nodeCount - 1 + flat.reduce((n, c) => n + countComponentBranches(c.type), 0);
  if (unknowns > MAX_UNKNOWNS) {
    throw new Error(`This circuit is too large to analyse (${unknowns} unknowns, limit ${MAX_UNKNOWNS}).`);
  }
  return { doc, flat, netlist, customIcs };
}

/** True for the internal parts of an expanded custom IC (they have no label the user would recognise). */
const isInternal = (id: string): boolean => id.includes('__ic__') || id.includes('__sp__');

export function nodeOf(p: Prepared, compId: string, pinId: string): number {
  return p.netlist.pinToNode[`${compId}:${pinId}`] ?? 0;
}

/** A pin counts as wired when its net also reaches another part (or ground). */
export function isPinWired(p: Prepared, compId: string, pinId: string): boolean {
  const node = p.netlist.pinToNode[`${compId}:${pinId}`];
  if (node === undefined) return false;
  if (node === 0) return true;
  return (p.netlist.nodePins[node] ?? []).some((key) => key.slice(0, key.lastIndexOf(':')) !== compId);
}

export interface NetInfo {
  node: number;
  /** e.g. "R1.2, C1.+" */
  label: string;
  /** One "componentId:pinId" on this net (stable handle for the transient run) */
  pinKey: string;
  /** Scope probe label sitting on this net, when there is one */
  probe?: string;
}

/** Every net except ground that at least one visible pin belongs to, named after the pins on it. */
export function listNets(p: Prepared): NetInfo[] {
  const byId = new Map(p.doc.components.map((c) => [c.id, c]));
  const nets: NetInfo[] = [];
  for (let node = 1; node < p.netlist.nodeCount; node++) {
    const names: string[] = [];
    let pinKey = '';
    for (const key of p.netlist.nodePins[node] ?? []) {
      const cut = key.lastIndexOf(':');
      const comp = byId.get(key.slice(0, cut));
      if (!comp || isInternal(comp.id)) continue;
      const pin = getComponentDef(comp, p.customIcs).pins.find((q) => q.id === key.slice(cut + 1));
      if (!pin) continue;
      pinKey ||= key;
      names.push(`${comp.label}.${pin.label}`);
    }
    if (names.length === 0) continue;
    const probe = p.doc.probes.find((pr) => {
      if (!pr.targetKey) return false;
      const n = pr.targetKey.startsWith('wire:')
        ? p.netlist.wireToNode[pr.targetKey.slice(5)]
        : p.netlist.pinToNode[pr.targetKey];
      return n === node;
    });
    const shown = names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '');
    nets.push({ node, pinKey, label: shown, probe: probe?.label });
  }
  return nets;
}

export function netName(n: NetInfo): string {
  return n.probe ? `${n.probe} (${n.label})` : n.label;
}

// ---------------------------------------------------------------------------------------------------------------
// What can be modelled

const DIGITAL_TYPES = new Set<ComponentType>([
  'clock', 'logic_in', 'xtal_osc', 'pll', 'buffer_tristate', 'level_shifter', 'adc_ic', 'transceiver_bus',
  'usb_uart', 'gate_and', 'gate_nand', 'gate_or', 'gate_nor', 'gate_xor', 'gate_not', 'dff', 'jkff',
  'counter4', 'mux4', 'fpga',
]);

/** Part types with a linear small-signal model in `ac.ts`. Anything else makes the AC analysis refuse to run. */
export const AC_SUPPORTED_TYPES = new Set<ComponentType>([
  'ground', 'logic_probe', 'custom_ic', 'resistor', 'potentiometer', 'capacitor', 'inductor', 'solenoid',
  'transformer', 'transformer_ct', 'coupled_inductor', 'dc_source', 'func_gen', 'current_source', 'battery',
  'solar_cell', 'ldr', 'thermistor', 'varistor', 'res_array', 'switch_spst', 'pushbutton', 'relay',
  'dip_switch4', 'rotary_switch', 'keypad_4x4', 'pull_bus', 'fuse', 'ptc_fuse', 'breaker', 'tvs_diode', 'diode',
  'led', 'zener', 'photodiode', 'varactor', 'tunnel_diode', 'bridge_rectifier', 'seven_seg', 'npn_bjt',
  'pnp_bjt', 'darlington_npn', 'nmos', 'pmos', 'nmos_depletion', 'jfet_n', 'igbt', 'opamp', 'inamp', 'ldo_reg',
  'digipot', 'lcd_16x2', 'dmm', 'mcu_rv32', 'mcu_avr', 'mcu_rp2040',
]);

export interface PartNote {
  label: string;
  reason: string;
}

const deviceIdOf = (c: PlacedComponent): string => (typeof c.props.deviceId === 'string' ? c.props.deviceId : '');

/** Custom ICs whose behaviour is code (script / Verilog) rather than a circuit that can be expanded. */
export function isCodeCustomIc(p: Prepared, c: PlacedComponent): boolean {
  if (c.type !== 'custom_ic') return false;
  const ic = p.customIcs[String(c.props.customIcId ?? '')];
  return !ic || (ic.brainMode !== 'subcircuit' && ic.brainMode !== 'spice');
}

function firmwarePinWired(p: Prepared, c: PlacedComponent): boolean {
  return getComponentDef(c, p.customIcs).pins.some(
    (pin) => !/^(3v3|5v|gnd)\d*$/.test(pin.id) && isPinWired(p, c.id, pin.id),
  );
}

/** Parts whose outputs the analog-only DC solver does not drive (digital logic, firmware pins, code ICs). */
export function notDrivenParts(p: Prepared): PartNote[] {
  const out: PartNote[] = [];
  for (const c of p.flat) {
    if (!getComponentDef(c, p.customIcs).pins.some((pin) => isPinWired(p, c.id, pin.id))) continue;
    if (isMcuComponentType(c.type)) {
      if (firmwarePinWired(p, c)) out.push({ label: c.label, reason: 'firmware does not run, only the power rails are on' });
    } else if (DIGITAL_TYPES.has(c.type) || isBuiltinDigitalDevice(deviceIdOf(c))) {
      out.push({ label: c.label, reason: 'digital logic is not simulated, its outputs are not driven' });
    } else if (isCodeCustomIc(p, c)) {
      out.push({ label: c.label, reason: 'script / Verilog behaviour is not simulated' });
    }
  }
  return out;
}

/** Wired parts that have no small-signal model. An empty list means the AC result covers the whole circuit. */
export function acUnsupportedParts(p: Prepared): PartNote[] {
  const out: PartNote[] = [];
  for (const c of p.flat) {
    const def = getComponentDef(c, p.customIcs);
    if (!def.pins.some((pin) => isPinWired(p, c.id, pin.id))) continue;
    const devId = deviceIdOf(c);
    let reason = '';
    if (isMcuComponentType(c.type)) {
      if (firmwarePinWired(p, c)) reason = 'microcontroller pins are driven by firmware';
    } else if (DIGITAL_TYPES.has(c.type) || isBuiltinDigitalDevice(devId)) {
      reason = 'digital part, no small-signal model';
    } else if (isCodeCustomIc(p, c)) {
      reason = 'script / Verilog custom IC, no small-signal model';
    } else if (controlledModel(c) || devId === 'src_behavioral') {
      reason = '';
    } else if (devId && isBuiltinAnalogDevice(devId)) {
      reason = 'named module or IC with behavioural model only';
    } else if (!AC_SUPPORTED_TYPES.has(c.type)) {
      reason = `no small-signal model for ${def.name}`;
    }
    if (reason) out.push({ label: c.label, reason });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// DC operating point

/** Signal generators have no single DC value: analyses that need one use the offset. */
export function asDcComponent(c: PlacedComponent): PlacedComponent {
  if (c.type !== 'func_gen') return c;
  return { ...c, type: 'dc_source', props: { voltage: Number(c.props.offset ?? 0) } };
}

export interface DcSolution {
  res: MnaSolveResult;
  converged: boolean;
  /** False when repeated solves keep changing (oscillator / latch without a stable state) */
  settled: boolean;
}

function scaleSources(components: PlacedComponent[], k: number): PlacedComponent[] {
  return components.map((c) => {
    if (c.type === 'dc_source') return { ...c, props: { ...c.props, voltage: k * Number(c.props.voltage ?? 5) } };
    if (c.type === 'current_source') return { ...c, props: { ...c.props, current: k * Number(c.props.current ?? 0.01) } };
    return c;
  });
}

/**
 * Solves the DC point with the simulator's own MNA solver (dt = 0: capacitors open, inductors shorted), repeating
 * until latching parts (relays, thyristors, comparators) stop changing. Reusing `mna` between calls warm-starts it.
 */
export function solveDc(p: Prepared, components: PlacedComponent[], mna = new MnaSolver()): DcSolution {
  const run = (list: PlacedComponent[]) => mna.step(list, p.netlist, 0, 0, [], 0, p.customIcs);
  let res = run(components);
  if (!res.converged) {
    // Source stepping: walk the supplies up from 5 % so each solve starts close to its answer
    mna.resetState();
    for (let k = 1; k <= 20; k++) run(scaleSources(components, k / 20));
    res = run(components);
  }
  let settled = false;
  for (let i = 0; i < 12 && res.converged; i++) {
    const before = res.nodeVoltages;
    res = run(components);
    settled = res.converged && res.nodeVoltages.every((v, n) => Math.abs(v - (before[n] ?? 0)) < 1e-6);
    if (settled) break;
  }
  return { res, converged: res.converged, settled };
}

export function netlistWarnings(p: Prepared): string[] {
  return p.netlist.diagnostics.filter((d) => d.severity !== 'info').map((d) => d.message);
}
