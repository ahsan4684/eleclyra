/**
 * Turns a physical bench (boards, parts, solder) into the schematic form the simulation engine already
 * understands: PlacedComponent[] + WireSegment[]. Connectivity is solved here with a union-find over pad
 * copper and part leads; the schematic layout is only a carrier and is routed so no two nets ever touch.
 */
import { getAllWorldPins, getComponentDef } from '../engine/catalog.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import { isMcuComponentType } from '../engine/mcu/registry.ts';
import { isPointOnSegment } from '../engine/netlist.ts';
import type { PlacedComponent, Point, WireSegment } from '../engine/types.ts';
import { boardPad, padGroup } from './boards.ts';
import { resolvePartFootprint } from './footprints.ts';
import { boardOf, padUnderPin, parsePinEndpoint } from './model.ts';
import { type BenchDiagnostic, type BenchDoc, COLD_JOINT_OHMS, pinKeyOf, splitPadKey } from './types.ts';

/** Which meter function the two bench probes are set to. */
export type MeterMode = 'dcv' | 'acv' | 'dca' | 'ohms' | 'continuity' | 'diode';

export interface BenchMeter {
  /** Endpoints: pad key or `@partId.pin` */
  red: string | null;
  black: string | null;
  mode: MeterMode;
}

export const METER_ID = 'x_dmm';
export const REF_GROUND_ID = 'x_gnd';

export interface PinRef {
  compId: string;
  pinId: string;
  /** Index into the component definition's pins (= telemetry pinCurrents index) */
  index: number;
}

export interface SyntheticResistor {
  compId: string;
  netA: number;
  netB: number;
  /** Part that owns it (cold joint), if any */
  partId?: string;
}

export interface CompiledBench {
  components: PlacedComponent[];
  wires: WireSegment[];
  /** Net index -> electrical pin keys `compId:pinId` */
  nets: string[][];
  /** `partId.padIndex` -> net of the lead */
  leadNet: Map<string, number>;
  /** pad copper group -> net */
  groupNet: Map<string, number>;
  /** `partId.padIndex` -> electrical pin */
  pinRefs: Map<string, PinRef>;
  resistors: SyntheticResistor[];
  diagnostics: BenchDiagnostic[];
}

/** Net index of a pad key or `@part.pin` lead endpoint. */
export function endpointNet(doc: BenchDoc, compiled: CompiledBench, ep: string): number | undefined {
  const pin = parsePinEndpoint(ep);
  if (pin) return compiled.leadNet.get(pinKeyOf(pin.partId, pin.pin));
  const sp = splitPadKey(ep);
  const board = sp ? boardOf(doc, sp.boardId) : undefined;
  if (!sp || !board || !boardPad(board, sp.padId)) return undefined;
  return compiled.groupNet.get(padGroup(board, sp.padId));
}

class Sets {
  private parent = new Map<string, string>();

  find(k: string): string {
    let root = k;
    for (;;) {
      const p = this.parent.get(root);
      if (p === undefined) {
        this.parent.set(root, root);
        break;
      }
      if (p === root) break;
      root = p;
    }
    let cur = k;
    while (cur !== root) {
      const next = this.parent.get(cur)!;
      this.parent.set(cur, root);
      cur = next;
    }
    return root;
  }

  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

export function compileBench(
  doc: BenchDoc,
  customIcs: Record<string, CustomIcDefinition> = {},
  opts: { meter?: BenchMeter } = {},
): CompiledBench {
  const sets = new Sets();
  const diagnostics: BenchDiagnostic[] = [];
  const components: PlacedComponent[] = [];
  const leads: string[] = [];
  const groups = new Set<string>();
  const pinRefs = new Map<string, PinRef>();
  const compPinNode: Array<{ key: string; node: string }> = [];
  const resistorEdges: Array<{ a: string; b: string; ohms: number; partId?: string }> = [];

  const groupNode = (padKey: string): string | null => {
    const sp = splitPadKey(padKey);
    const board = sp ? boardOf(doc, sp.boardId) : undefined;
    if (!sp || !board || !boardPad(board, sp.padId)) return null;
    const g = padGroup(board, sp.padId);
    groups.add(g);
    return `G:${g}`;
  };
  const endpointNode = (ep: string): string | null => {
    const pin = parsePinEndpoint(ep);
    if (!pin) return groupNode(ep);
    const key = pinKeyOf(pin.partId, pin.pin);
    return leads.includes(key) ? `L:${key}` : null;
  };
  const link = (a: string, b: string, ohms: number, partId?: string) => {
    if (ohms > 0) resistorEdges.push({ a, b, ohms, partId });
    else sets.union(a, b);
  };

  const joints = new Map(doc.joints.map((j) => [pinKeyOf(j.partId, j.pin), j.quality]));

  for (const part of doc.parts) {
    const comp: PlacedComponent = {
      id: part.id,
      type: part.type,
      label: part.label,
      x: 0,
      y: 0,
      rotation: 0,
      props: structuredClone(part.props),
    };
    if (part.type === 'custom_ic' && !customIcs[String(part.props.customIcId ?? '')]) {
      diagnostics.push({ severity: 'error', code: 'missing-ic', message: `${part.label}: its Custom IC is not in your library`, partId: part.id });
      continue;
    }
    const def = getComponentDef(comp, customIcs);
    const res = resolvePartFootprint(part.footprintId, def.pins.map((p) => p.id), { type: part.type });
    if ('error' in res) {
      diagnostics.push({ severity: 'error', code: 'footprint', message: `${part.label}: ${res.error}`, partId: part.id });
      continue;
    }
    components.push(comp);
    let open = 0;
    for (let i = 0; i < res.footprint.pinCount; i++) {
      const key = pinKeyOf(part.id, i);
      leads.push(key);
      const node = `L:${key}`;
      sets.find(node);
      const pinId = res.pinIds[i] ?? null;
      if (pinId !== null) {
        pinRefs.set(key, { compId: part.id, pinId, index: def.pins.findIndex((p) => p.id === pinId) });
        compPinNode.push({ key: `${part.id}:${pinId}`, node });
      }
      const pad = padUnderPin(doc, part, i);
      if (!pad) {
        if (pinId !== null) open++;
        continue;
      }
      const g = groupNode(pad.key);
      if (!g) continue;
      const quality = joints.get(key);
      if (pad.solderless || quality === 'good') sets.union(node, g);
      else if (quality === 'cold') {
        resistorEdges.push({ a: node, b: g, ohms: COLD_JOINT_OHMS, partId: part.id });
        diagnostics.push({ severity: 'warn', code: 'cold-joint', message: `${part.label} pin ${i + 1}: cold solder joint`, partId: part.id, pin: i });
      } else if (pinId !== null) open++;
    }
    if (open > 0) {
      diagnostics.push({ severity: 'info', code: 'open-pins', message: `${part.label}: ${open} pin${open > 1 ? 's' : ''} not soldered`, partId: part.id });
    }
  }

  for (const b of doc.bridges) {
    const a = groupNode(b.a);
    const c = groupNode(b.b);
    if (a && c) sets.union(a, c);
  }
  for (const w of [...doc.wires, ...doc.traces]) {
    const a = endpointNode(w.a);
    const b = endpointNode(w.b);
    if (a && b) link(a, b, w.ohms);
  }

  // Number the nets
  const netOfRoot = new Map<string, number>();
  const nets: string[][] = [];
  const netOf = (node: string): number => {
    const root = sets.find(node);
    let n = netOfRoot.get(root);
    if (n === undefined) {
      n = nets.length;
      nets.push([]);
      netOfRoot.set(root, n);
    }
    return n;
  };
  for (const p of compPinNode) nets[netOf(p.node)]!.push(p.key);
  const leadNet = new Map(leads.map((k) => [k, netOf(`L:${k}`)]));
  // every pad (not only occupied ones) resolves to a net so probes work anywhere on the same copper
  const meter = opts.meter;
  const meterNodes = [meter?.red, meter?.black].map((ep) => (ep ? endpointNode(ep) : null));
  const groupNet = new Map<string, number>();
  for (const g of groups) groupNet.set(g, netOf(`G:${g}`));

  const addSynthetic = (comp: PlacedComponent, pins: Array<[string, number]>) => {
    components.push(comp);
    for (const [pinId, net] of pins) nets[net]!.push(`${comp.id}:${pinId}`);
  };
  const synth = (id: string, type: PlacedComponent['type'], label: string, props: PlacedComponent['props']): PlacedComponent => ({
    id,
    type,
    label,
    x: 0,
    y: 0,
    rotation: 0,
    props,
  });

  const resistors: SyntheticResistor[] = [];
  resistorEdges.forEach((e, i) => {
    const netA = netOf(e.a);
    const netB = netOf(e.b);
    if (netA === netB) return;
    const compId = `x_r${i + 1}`;
    addSynthetic(synth(compId, 'resistor', `Rj${i + 1}`, { resistance: e.ohms, maxPower: 100 }), [
      ['a', netA],
      ['b', netB],
    ]);
    resistors.push({ compId, netA, netB, partId: e.partId });
  });

  // 0 V reference: without a GND part, the negative terminal of the first source is ground
  const hasGround = components.some((c) => c.type === 'ground' || isMcuComponentType(c.type));
  if (!hasGround) {
    for (const part of components) {
      if (part.type !== 'battery' && part.type !== 'dc_source' && part.type !== 'func_gen' && part.type !== 'solar_cell') continue;
      const key = `${part.id}:neg`;
      const net = nets.findIndex((n) => n.includes(key));
      if (net < 0) continue;
      addSynthetic(synth(REF_GROUND_ID, 'ground', 'REF', {}), [['gnd', net]]);
      break;
    }
  }

  const [redNode, blackNode] = meterNodes;
  if (meter && redNode && blackNode) {
    const redJack = meter.mode === 'dca' ? 'ma' : 'vp';
    addSynthetic(synth(METER_ID, 'dmm', 'METER', { ...getComponentDef(synth(METER_ID, 'dmm', '', {})).defaultProps, mode: meter.mode }), [
      [redJack, netOf(redNode)],
      ['com', netOf(blackNode)],
    ]);
  }

  const wires = layoutAndRoute(components, nets, customIcs);
  return { components, wires, nets, leadNet, groupNet, pinRefs, resistors, diagnostics };
}

// ---------------------------------------------------------------------------------------------
// Carrier schematic: stack the parts and route every net on its own trunk columns
// ---------------------------------------------------------------------------------------------

interface Drawn {
  net: number;
  points: Point[];
}

/** Assigns schematic positions (mutates `components`) and returns wires realising exactly `nets`. */
export function layoutAndRoute(
  components: PlacedComponent[],
  nets: string[][],
  customIcs: Record<string, CustomIcDefinition> = {},
): WireSegment[] {
  let cursor = 0;
  for (const comp of components) {
    const def = getComponentDef(comp, customIcs);
    const half = Math.max(def.height / 2, ...def.pins.map((p) => Math.abs(p.dy)));
    comp.x = 0;
    comp.y = Math.ceil((cursor + half) / 20) * 20;
    cursor = comp.y + half + 60;
  }

  const netOfPin = new Map<string, number>();
  nets.forEach((keys, i) => keys.forEach((k) => netOfPin.set(k, i)));

  const pins: Array<Point & { key: string; net: number }> = [];
  let reach = 0;
  let minY = 0;
  for (const comp of components) {
    getAllWorldPins(comp, customIcs).forEach((wp) => {
      const key = `${comp.id}:${wp.pinId}`;
      // unconnected pins get a private negative "net" so nothing is ever routed through them
      const net = netOfPin.get(key) ?? -1 - pins.length;
      pins.push({ x: Math.round(wp.x), y: Math.round(wp.y), key, net });
      reach = Math.max(reach, Math.abs(wp.x));
      minY = Math.min(minY, wp.y);
    });
  }
  const byKey = new Map(pins.map((p) => [p.key, p]));

  const drawn: Drawn[] = [];
  const clean = (net: number, points: Point[]): boolean => {
    for (let s = 0; s < points.length - 1; s++) {
      const a = points[s]!;
      const b = points[s + 1]!;
      for (const p of pins) if (p.net !== net && isPointOnSegment(p, a, b)) return false;
      for (const d of drawn) if (d.net !== net && d.points.some((p) => isPointOnSegment(p, a, b))) return false;
    }
    for (const d of drawn) {
      if (d.net === net) continue;
      for (let s = 0; s < d.points.length - 1; s++) {
        if (points.some((p) => isPointOnSegment(p, d.points[s]!, d.points[s + 1]!))) return false;
      }
    }
    return true;
  };

  let trunk = 0;
  nets.forEach((keys, net) => {
    const members = keys.map((k) => byKey.get(k)).filter((p): p is NonNullable<typeof p> => Boolean(p));
    if (members.length < 2) return;
    const k = trunk++;
    const xL = -(Math.ceil(reach / 20) * 20) - 40 - 20 * k;
    const xR = -xL;
    const left: Point[] = [];
    const right: Point[] = [];
    for (const pin of members) {
      const sides = pin.x < 0 ? [xL, xR] : [xR, xL];
      let found: Point[] | null = null;
      for (let i = 0; i < 200 && !found; i++) {
        const dy = i === 0 ? 0 : (i % 2 === 1 ? 1 : -1) * (3 + 3 * Math.floor((i - 1) / 2));
        for (const col of sides) {
          const points =
            dy === 0
              ? [{ x: pin.x, y: pin.y }, { x: col, y: pin.y }]
              : [{ x: pin.x, y: pin.y }, { x: pin.x, y: pin.y + dy }, { x: col, y: pin.y + dy }];
          if (clean(net, points)) {
            found = points;
            break;
          }
        }
      }
      if (!found) continue;
      drawn.push({ net, points: found });
      const end = found[found.length - 1]!;
      (end.x === xL ? left : right).push(end);
    }
    const column = (pts: Point[]): Point | null => {
      if (pts.length === 0) return null;
      const ys = pts.map((p) => p.y);
      const top = { x: pts[0]!.x, y: Math.min(...ys) };
      const bottom = { x: top.x, y: Math.max(...ys) };
      if (top.y !== bottom.y) drawn.push({ net, points: [top, bottom] });
      return top;
    };
    const l = column(left);
    const r = column(right);
    if (l && r) {
      const busY = minY - 40 - 20 * k;
      drawn.push({ net, points: [l, { x: l.x, y: busY }, { x: r.x, y: busY }, r] });
    }
  });

  return drawn.map((d, i) => ({ id: `bw${i}`, points: d.points.map((p) => ({ x: p.x, y: p.y })) }));
}
