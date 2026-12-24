/**
 * Read-only electrical picture of a schematic used by the rule checks: who is on which net, which nets have a known
 * DC voltage, and which nets can be fed by a source at all. No simulation is run.
 */
import { getComponentDef } from '../engine/catalog.ts';
import { compileNetlist } from '../engine/netlist.ts';
import type {
  CircuitDocument,
  ComponentDefinition,
  ComponentType,
  PinDef,
  PlacedComponent,
} from '../engine/types.ts';

/** Differences smaller than this are not treated as two sources disagreeing */
export const VOLT_TOLERANCE = 0.25;

export interface Part {
  comp: PlacedComponent;
  def: ComponentDefinition;
  deviceId: string;
}

export interface PinRef {
  part: Part;
  pin: PinDef;
  node: number;
}

export interface VoltageEdge {
  /** V(to) - V(from) = volts */
  from: number;
  to: number;
  volts: number;
  compId: string;
  kind: 'switch' | 'source' | 'battery' | 'rail';
}

export interface VoltageConflict {
  edge: VoltageEdge;
  /** Parts on the already known path between the two nets of `edge` (empty when they are the same net) */
  pathIds: string[];
}

/** Parts that only pass current from one of their pins to another; they are followed when looking for a source */
const CONDUCTORS: ReadonlySet<ComponentType> = new Set<ComponentType>([
  'resistor', 'res_array', 'potentiometer', 'inductor', 'coupled_inductor', 'transformer', 'transformer_ct',
  'switch_spst', 'pushbutton', 'dip_switch4', 'rotary_switch', 'relay', 'fuse', 'ptc_fuse', 'breaker',
  'diode', 'led', 'zener', 'tvs_diode', 'tunnel_diode', 'photodiode', 'varactor', 'bridge_rectifier',
  'npn_bjt', 'pnp_bjt', 'darlington_npn', 'nmos', 'pmos', 'nmos_depletion', 'jfet_n', 'igbt', 'scr', 'triac',
  'diac', 'varistor', 'thermistor', 'ldr', 'digipot', 'optocoupler', 'solenoid',
]);

const SOURCE_TYPES: ReadonlySet<ComponentType> = new Set<ComponentType>([
  'dc_source', 'battery', 'solar_cell', 'func_gen', 'current_source',
]);

export const isSourceType = (type: ComponentType): boolean => SOURCE_TYPES.has(type);
export const isMcuType = (type: ComponentType): boolean =>
  type === 'mcu_rv32' || type === 'mcu_avr' || type === 'mcu_rp2040';

/** Parts whose behaviour is defined by the user or by HDL: nothing is assumed about their pins */
export const isOpaque = (part: Part): boolean => part.comp.type === 'custom_ic' || part.comp.type === 'fpga';

/** A primitive catalog part (not a named device with its own pinout) */
export const isPrimitive = (part: Part, ...types: ComponentType[]): boolean =>
  !part.deviceId && types.includes(part.comp.type);

export function boardRailVolts(pinId: string): number | null {
  if (/^3v3\d*$/.test(pinId)) return 3.3;
  if (/^5v\d*$/.test(pinId)) return 5;
  return null;
}

/** Union-find that also stores each node's voltage relative to its group root */
class VoltageGroups {
  private parent: number[];
  private offset: number[];
  private links = new Map<number, Array<{ to: number; compId: string }>>();

  constructor(n: number) {
    this.parent = Array.from({ length: n }, (_, i) => i);
    this.offset = new Array<number>(n).fill(0);
  }

  find(node: number): { root: number; v: number } {
    let root = node;
    let v = 0;
    while (this.parent[root] !== root) {
      v += this.offset[root]!;
      root = this.parent[root]!;
    }
    return { root, v };
  }

  /** Adds an edge; returns a conflict when the two nets are already held at another difference */
  add(edge: VoltageEdge): VoltageConflict | null {
    const a = this.find(edge.from);
    const b = this.find(edge.to);
    if (a.root === b.root) {
      if (Math.abs(b.v - a.v - edge.volts) <= VOLT_TOLERANCE) {
        this.link(edge);
        return null;
      }
      return { edge, pathIds: this.path(edge.from, edge.to) };
    }
    this.parent[b.root] = a.root;
    this.offset[b.root] = a.v + edge.volts - b.v;
    this.link(edge);
    return null;
  }

  private link(edge: VoltageEdge): void {
    for (const [x, y] of [[edge.from, edge.to], [edge.to, edge.from]] as const) {
      let list = this.links.get(x);
      if (!list) this.links.set(x, (list = []));
      list.push({ to: y, compId: edge.compId });
    }
  }

  private path(from: number, to: number): string[] {
    if (from === to) return [];
    const prev = new Map<number, { node: number; compId: string }>();
    const queue = [from];
    const seen = new Set([from]);
    while (queue.length > 0) {
      const n = queue.shift()!;
      for (const l of this.links.get(n) ?? []) {
        if (seen.has(l.to)) continue;
        seen.add(l.to);
        prev.set(l.to, { node: n, compId: l.compId });
        queue.push(l.to);
      }
    }
    const ids: string[] = [];
    for (let n = to; n !== from; ) {
      const step = prev.get(n);
      if (!step) break;
      ids.push(step.compId);
      n = step.node;
    }
    return [...new Set(ids)];
  }
}

export interface ErcModel {
  parts: Part[];
  byId: Map<string, Part>;
  hasGround: boolean;
  /** Pins of top-level parts on each net */
  nets: Map<number, PinRef[]>;
  pinsOf: (part: Part) => PinRef[];
  pin: (part: Part, pinId: string) => PinRef | undefined;
  /** Is this pin joined to anything else? (A bare wire end does not count) */
  connected: (ref: PinRef) => boolean;
  /** Voltage of net `a` minus net `b`, when ideal sources and closed switches fix it */
  diff: (a: number, b: number) => number | null;
  /** Voltage of a net against ground, when fixed */
  volts: (node: number) => number | null;
  conflicts: VoltageConflict[];
  /** Can anything feed this net: a source, a board pin, a regulator or output, possibly through passives? */
  fed: (node: number) => boolean;
}

export function buildModel(doc: CircuitDocument): ErcModel {
  const customIcs = doc.customIcs ?? {};
  const netlist = compileNetlist(doc.components, doc.wires, customIcs);
  const parts: Part[] = doc.components.map((comp) => ({
    comp,
    def: getComponentDef(comp, customIcs),
    deviceId: typeof comp.props.deviceId === 'string' ? comp.props.deviceId : '',
  }));
  const byId = new Map(parts.map((p) => [p.comp.id, p]));

  const nets = new Map<number, PinRef[]>();
  const partPins = new Map<string, PinRef[]>();
  for (const part of parts) {
    const list: PinRef[] = [];
    for (const pin of part.def.pins) {
      const node = netlist.pinToNode[`${part.comp.id}:${pin.id}`];
      if (node === undefined) continue;
      const ref: PinRef = { part, pin, node };
      list.push(ref);
      let net = nets.get(node);
      if (!net) nets.set(node, (net = []));
      net.push(ref);
    }
    partPins.set(part.comp.id, list);
  }

  const pinsOf = (part: Part): PinRef[] => partPins.get(part.comp.id) ?? [];
  const pin = (part: Part, pinId: string): PinRef | undefined => pinsOf(part).find((p) => p.pin.id === pinId);
  const connected = (ref: PinRef): boolean => {
    const net = nets.get(ref.node) ?? [];
    // every GND pin of a board is on net 0 even with nothing wired to it, so its own pins do not count there
    return net.some((o) => o !== ref && o.part.comp.type !== 'dmm' && (o.part !== ref.part || ref.node !== 0));
  };

  const groups = new VoltageGroups(Math.max(1, netlist.nodeCount));
  const edges: VoltageEdge[] = [];
  const edge = (from: PinRef | number | undefined, to: PinRef | undefined, volts: number, compId: string, kind: VoltageEdge['kind']) => {
    if (from === undefined || !to || !Number.isFinite(volts)) return;
    edges.push({ from: typeof from === 'number' ? from : from.node, to: to.node, volts, compId, kind });
  };
  for (const part of parts) {
    const { comp } = part;
    if (isPrimitive(part, 'switch_spst') && comp.props.closed) {
      edge(pin(part, 'a'), pin(part, 'b'), 0, comp.id, 'switch');
    } else if (isPrimitive(part, 'dc_source')) {
      edge(pin(part, 'neg'), pin(part, 'pos'), Number(comp.props.voltage ?? 5), comp.id, 'source');
    } else if (isPrimitive(part, 'battery')) {
      const volts = Number(comp.props.voltage ?? comp.props.nominalV ?? 3.7);
      edge(pin(part, 'neg'), pin(part, 'pos'), volts, comp.id, 'battery');
    } else if (part.deviceId === 'psu_usb' || part.deviceId === 'psu_adapter') {
      const volts = part.deviceId === 'psu_usb' ? 5 : Number(comp.props.volts ?? 12);
      edge(pin(part, 'gnd'), pin(part, 'out'), volts, comp.id, 'source');
    } else if (isMcuType(comp.type)) {
      for (const ref of pinsOf(part)) {
        const rail = boardRailVolts(ref.pin.id);
        if (rail !== null) edge(0, ref, rail, comp.id, 'rail');
      }
    }
  }
  const order: Record<VoltageEdge['kind'], number> = { switch: 0, rail: 1, source: 2, battery: 3 };
  edges.sort((a, b) => order[a.kind] - order[b.kind]);
  const conflicts: VoltageConflict[] = [];
  for (const e of edges) {
    const c = groups.add(e);
    if (c) conflicts.push(c);
  }

  const diff = (a: number, b: number): number | null => {
    const ga = groups.find(a);
    const gb = groups.find(b);
    return ga.root === gb.root ? ga.v - gb.v : null;
  };
  const volts = (node: number): number | null => diff(node, 0);

  const sourcePin = (ref: PinRef): boolean => {
    const { part, pin: p } = ref;
    const type = part.comp.type;
    if (type === 'ground' || type === 'dmm') return false;
    if (isSourceType(type) && !part.deviceId) return true;
    if (isMcuType(type)) return !/^(gnd\d*|vdd)$/.test(p.id);
    if (isOpaque(part)) return true;
    if (p.domain === 'power') return p.direction === 'out';
    if (p.direction === 'out') return true;
    // bidirectional signal pins (connectors, bus transceivers, I/O expanders) may bring power in from outside
    return p.direction === 'bidir' && !CONDUCTORS.has(type);
  };

  const fedCache = new Map<number, boolean>();
  const fed = (start: number): boolean => {
    const known = fedCache.get(start);
    if (known !== undefined) return known;
    const seen = new Set([start]);
    const queue = [start];
    let result = false;
    while (queue.length > 0 && !result) {
      const node = queue.pop()!;
      if (node !== 0 && volts(node) !== null) {
        result = true;
        break;
      }
      for (const ref of nets.get(node) ?? []) {
        if (sourcePin(ref)) {
          result = true;
          break;
        }
        if (ref.part.deviceId || !CONDUCTORS.has(ref.part.comp.type)) continue;
        for (const other of pinsOf(ref.part)) {
          if (other.node !== 0 && !seen.has(other.node)) {
            seen.add(other.node);
            queue.push(other.node);
          }
        }
      }
    }
    fedCache.set(start, result);
    return result;
  };

  return { parts, byId, hasGround: netlist.hasGround, nets, pinsOf, pin, connected, diff, volts, conflicts, fed };
}
