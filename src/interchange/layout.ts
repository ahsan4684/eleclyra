/**
 * Turns a list of parts plus their electrical nets (what netlist and diagram importers produce) into a placed and
 * wired schematic. The result goes through the hardened `parseCircuitFile` importer and is then compiled, so a
 * layout that would join or split a net is rejected instead of silently loading a different circuit.
 */
import { routeNets, type NetSpec } from '../engine/autoWire.ts';
import { getComponentDef } from '../engine/catalog.ts';
import { isMcuComponentType } from '../engine/mcu/registry.ts';
import { compileNetlist } from '../engine/netlist.ts';
import type { CircuitDocument, ComponentType, PlacedComponent, PropValue } from '../engine/types.ts';
import { parseCircuitFile } from '../types/circuit.ts';

export interface ImportIssue {
  /** Source line, when the input has lines */
  line?: number;
  /** skipped: left out of the circuit. approx: imported, but simulates differently. note: for information. */
  severity: 'skipped' | 'approx' | 'note';
  message: string;
}

export interface ImportResult {
  document: CircuitDocument;
  issues: ImportIssue[];
  /** Parts taken from the input (the added ground symbol is not counted) */
  partCount: number;
}

export const IMPORT_LIMITS = { maxParts: 400, maxIssues: 100, maxNetPins: 4000 } as const;

export class IssueList {
  readonly items: ImportIssue[] = [];
  private dropped = 0;

  add(severity: ImportIssue['severity'], message: string, line?: number): void {
    const text = message.length > 200 ? `${message.slice(0, 200)}…` : message;
    if (this.items.some((i) => i.severity === severity && i.message === text && i.line === line)) return;
    if (this.items.length >= IMPORT_LIMITS.maxIssues) this.dropped++;
    else this.items.push({ severity, message: text, line });
  }

  list(): ImportIssue[] {
    if (this.dropped === 0) return this.items;
    return [...this.items, { severity: 'note', message: `${this.dropped} more messages not shown.` }];
  }
}

export interface PartSpec {
  id: string;
  type: ComponentType;
  label: string;
  props: Record<string, PropValue>;
}

export type PinRef = readonly [partId: string, pinId: string];

export interface DesignNet {
  pins: PinRef[];
  ground?: boolean;
}

const snap = (v: number) => Math.round(v / 20) * 20;
const GROUND_ID = 'gnd_ref';
const COLUMN_HEIGHT = 900;
const WIRE_MARGIN = 60;

/** Local pin offset after rotation, matching `rotateOffset` */
function turned(dx: number, dy: number, rotation: 0 | 90): { x: number; y: number } {
  return rotation === 90 ? { x: -dy, y: dx } : { x: dx, y: dy };
}

/** The router runs a horizontal stub out of every pin, so two pins of one part must not share a row on one side. */
function stubsClear(comp: PlacedComponent, rotation: 0 | 90): boolean {
  const seen = new Set<string>();
  for (const pin of getComponentDef(comp).pins) {
    const p = turned(pin.dx, pin.dy, rotation);
    const key = `${p.x < 0 ? 'L' : 'R'}:${p.y}`;
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

/** Order parts so connected ones sit next to each other (ground does not count as a connection). */
function orderParts(parts: PartSpec[], nets: DesignNet[]): PartSpec[] {
  const next = new Map<string, Set<string>>();
  for (const net of nets) {
    if (net.ground || net.pins.length > 12) continue;
    for (const [a] of net.pins) {
      const set = next.get(a) ?? new Set<string>();
      for (const [b] of net.pins) if (a !== b) set.add(b);
      next.set(a, set);
    }
  }
  const byId = new Map(parts.map((p) => [p.id, p]));
  const sources = parts.filter((p) => ['dc_source', 'func_gen', 'current_source', 'battery'].includes(p.type));
  const seen = new Set<string>();
  const out: PartSpec[] = [];
  for (const root of [...sources, ...parts]) {
    if (seen.has(root.id)) continue;
    seen.add(root.id);
    const queue = [root.id];
    for (let i = 0; i < queue.length; i++) {
      const part = byId.get(queue[i]!);
      if (part) out.push(part);
      for (const n of next.get(queue[i]!) ?? []) {
        if (!seen.has(n)) {
          seen.add(n);
          queue.push(n);
        }
      }
    }
  }
  return out;
}

function place(parts: PartSpec[], netCount: number): PlacedComponent[] {
  const boxes = parts.map((part) => {
    const comp: PlacedComponent = { ...part, x: 0, y: 0, rotation: 0 };
    const def = getComponentDef(comp);
    comp.props = { ...def.defaultProps, ...part.props };
    if (!stubsClear(comp, 0) && stubsClear(comp, 90)) comp.rotation = 90;
    const rotation = comp.rotation as 0 | 90;
    const pts = def.pins.map((p) => turned(p.dx, p.dy, rotation));
    const halfH = (rotation === 90 ? def.width : def.height) / 2;
    return {
      comp,
      top: Math.min(-halfH, ...pts.map((p) => p.y)),
      bottom: Math.max(halfH, ...pts.map((p) => p.y)),
      width: rotation === 90 ? def.height : def.width,
    };
  });

  const total = boxes.reduce((s, b) => s + b.bottom - b.top + WIRE_MARGIN, 0);
  const columns = Math.max(1, Math.ceil(total / COLUMN_HEIGHT));
  const target = total / columns;
  const pitch = snap(Math.max(160, ...boxes.map((b) => b.width)) + 160 + 40 * (netCount + 1));
  let col = 0;
  let y = 120;
  let used = 0;
  for (const box of boxes) {
    const h = box.bottom - box.top + WIRE_MARGIN;
    if (used > 0 && used + h / 2 > target && col < columns - 1) {
      col++;
      y = 120;
      used = 0;
    }
    box.comp.x = 400 + col * pitch;
    box.comp.y = Math.ceil((y - box.top) / 20) * 20;
    y = box.comp.y + box.bottom + WIRE_MARGIN;
    used += h;
  }
  return boxes.map((b) => b.comp);
}

/** Throws when the compiled connections differ from the requested ones. */
function verify(doc: CircuitDocument, nets: DesignNet[]): void {
  const netlist = compileNetlist(doc.components, doc.wires);
  const wanted = new Map<string, string>();
  nets.forEach((net, i) => {
    for (const [c, p] of net.pins) wanted.set(`${c}:${p}`, net.ground ? 'gnd' : `n${i}`);
  });
  const byNode = new Map<number, string>();
  const byGroup = new Map<string, number>();
  for (const comp of doc.components) {
    for (const pin of getComponentDef(comp).pins) {
      const key = `${comp.id}:${pin.id}`;
      const node = netlist.pinToNode[key]!;
      // every ground pin of a board is one copper, wired or not
      const boardGnd = isMcuComponentType(comp.type) && /^gnd\d*$/.test(pin.id);
      const group = boardGnd ? 'gnd' : (wanted.get(key) ?? key);
      // without any ground symbol the simulator takes a source terminal as 0 V, which is fine
      const otherGroup = byNode.get(node);
      const otherNode = byGroup.get(group);
      if ((otherGroup !== undefined && otherGroup !== group) || (otherNode !== undefined && otherNode !== node)) {
        throw new Error(`Automatic wiring could not keep the connections apart at ${comp.label} pin ${pin.label}.`);
      }
      byNode.set(node, group);
      byGroup.set(group, node);
    }
  }
}

export function buildDocument(
  name: string,
  parts: PartSpec[],
  nets: DesignNet[],
  probeTargets: Array<{ pin: PinRef; label: string }> = [],
): CircuitDocument {
  if (parts.length > IMPORT_LIMITS.maxParts) {
    throw new Error(`Too many parts (${parts.length}); the limit is ${IMPORT_LIMITS.maxParts}.`);
  }
  if (nets.reduce((s, n) => s + n.pins.length, 0) > IMPORT_LIMITS.maxNetPins) {
    throw new Error('Too many connections.');
  }
  const all = [...parts];
  const allNets = nets.map((n) => ({ ...n, pins: [...n.pins] }));
  const ground = allNets.find((n) => n.ground);
  const ordered = orderParts(all, allNets);
  if (ground) {
    ordered.push({ id: GROUND_ID, type: 'ground', label: 'GND', props: {} });
    ground.pins.push([GROUND_ID, 'gnd']);
  }
  const routed: NetSpec[] = allNets
    .filter((n) => n.pins.length > 1)
    .map((n, i) => ({ name: `net${i}`, pins: n.pins }));
  const components = place(ordered, routed.length);
  const wires = components.length > 0 ? routeNets(components, routed, 'iw') : [];

  const base = parseCircuitFile(JSON.stringify({ name, components, wires })).document;
  const probes = base.probes.map((probe, i) => {
    const target = probeTargets[i];
    return target
      ? { ...probe, label: target.label.slice(0, 24), targetKey: `${target.pin[0]}:${target.pin[1]}`, enabled: true }
      : probe;
  });
  const doc = { ...base, probes };
  if (doc.components.length !== components.length) throw new Error('Some parts did not pass validation.');
  verify(doc, allNets);
  return doc;
}
