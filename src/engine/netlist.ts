import { getAllWorldPins, getComponentDef } from './catalog.ts';
import { expandCustomSubcircuits } from './customIc/expand.ts';
import type { CustomIcDefinition } from './customIc/types.ts';
import { isMcuComponentType } from './mcu/registry.ts';
import type {
  CompiledNetlist,
  NetDiagnostic,
  PlacedComponent,
  Point,
  WireSegment,
} from './types.ts';

class UnionFind {
  private parent: Int32Array;
  private rank: Uint8Array;

  constructor(n: number) {
    this.parent = new Int32Array(n);
    this.rank = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      this.parent[i] = i;
    }
  }

  find(x: number): number {
    let root = x;
    while (this.parent[root] !== root) {
      root = this.parent[root]!;
    }
    let curr = x;
    while (curr !== root) {
      const next = this.parent[curr]!;
      this.parent[curr] = root;
      curr = next;
    }
    return root;
  }

  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    const rankA = this.rank[ra]!;
    const rankB = this.rank[rb]!;
    if (rankA < rankB) {
      this.parent[ra] = rb;
    } else if (rankA > rankB) {
      this.parent[rb] = ra;
    } else {
      this.parent[rb] = ra;
      this.rank[ra] = rankA + 1;
    }
  }
}

function pointKey(x: number, y: number): string {
  return `${Math.round(x)},${Math.round(y)}`;
}

/**
 * Checks whether point p lies on orthogonal/collinear segment [a, b] (inclusive).
 */
export function isPointOnSegment(p: Point, a: Point, b: Point, eps = 0.5): boolean {
  const minX = Math.min(a.x, b.x) - eps;
  const maxX = Math.max(a.x, b.x) + eps;
  const minY = Math.min(a.y, b.y) - eps;
  const maxY = Math.max(a.y, b.y) + eps;
  if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY) return false;

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < eps * eps) {
    return Math.hypot(p.x - a.x, p.y - a.y) <= eps;
  }
  const cross = Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx);
  return cross <= eps * Math.sqrt(lenSq);
}

function scopedPointKey(scope: string, x: number, y: number): string {
  return `${scope}|${Math.round(x)},${Math.round(y)}`;
}

function getEntityScope(id: string): string {
  const icIdx = id.lastIndexOf('__ic__');
  const spIdx = id.lastIndexOf('__sp__');
  const idx = Math.max(icIdx, spIdx);
  return idx >= 0 ? id.slice(0, idx + 6) : '';
}

/**
 * Compiles geometric components & wires (including encapsulated Custom IC subcircuits and SPICE models)
 * into a unified electrical netlist using Union-Find. Node 0 is always reserved as Ground (0V).
 */
export function compileNetlist(
  rawComponents: PlacedComponent[],
  rawWires: WireSegment[],
  customIcs: Record<string, CustomIcDefinition> = {},
): CompiledNetlist {
  const diagnostics: NetDiagnostic[] = [];
  const expanded = expandCustomSubcircuits(rawComponents, rawWires, customIcs);
  const components = expanded.flatComponents;
  const wires = expanded.flatWires;

  interface PinEntry {
    key: string;
    compId: string;
    compType: PlacedComponent['type'];
    pinId: string;
    scope: string;
    x: number;
    y: number;
  }

  const pins: PinEntry[] = [];
  const pinKeyToEntity = new Map<string, number>();
  for (const comp of components) {
    const scope = getEntityScope(comp.id);
    const isSpiceLeaf = comp.id.includes('__sp__');
    const worldPins = getAllWorldPins(comp, customIcs);
    for (const wp of worldPins) {
      const key = `${comp.id}:${wp.pinId}`;
      pinKeyToEntity.set(key, pins.length);
      pins.push({
        key,
        compId: comp.id,
        compType: comp.type,
        pinId: wp.pinId,
        scope: isSpiceLeaf ? `SPICE:${comp.id}` : scope,
        x: Math.round(wp.x),
        y: Math.round(wp.y),
      });
    }
  }

  // Entities in Union-Find:
  // [0 .. pins.length - 1] = component pins
  // [pins.length .. pins.length + wires.length - 1] = wire segments
  const totalItems = pins.length + wires.length;
  if (totalItems === 0) {
    return {
      nodeCount: 1,
      hasGround: false,
      pinToNode: {},
      wireToNode: {},
      nodePins: [[]],
      junctions: [],
      diagnostics: [{ severity: 'info', message: 'Canvas is empty — place components to begin.' }],
    };
  }

  const uf = new UnionFind(totalItems);

  // Scope-isolated spatial map of exact coordinates -> entity indices for O(1) vertex/pin unions
  const coordToEntities = new Map<string, number[]>();
  const addCoord = (scope: string, x: number, y: number, idx: number) => {
    const k = scopedPointKey(scope, x, y);
    let arr = coordToEntities.get(k);
    if (!arr) {
      arr = [];
      coordToEntities.set(k, arr);
    }
    arr.push(idx);
  };

  for (let i = 0; i < pins.length; i++) {
    const p = pins[i]!;
    if (!p.scope.startsWith('SPICE:')) {
      addCoord(p.scope, p.x, p.y, i);
    }
  }

  const wireScopes: string[] = [];
  for (let w = 0; w < wires.length; w++) {
    const wire = wires[w]!;
    const scope = getEntityScope(wire.id);
    wireScopes.push(scope);
    const entityIdx = pins.length + w;
    for (const pt of wire.points) {
      addCoord(scope, pt.x, pt.y, entityIdx);
    }
  }

  // Union all pins/wires sharing exact coordinates within the same hierarchical scope
  for (const indices of coordToEntities.values()) {
    const first = indices[0]!;
    for (let k = 1; k < indices.length; k++) {
      uf.union(first, indices[k]!);
    }
  }

  // T-junction & pin-on-wire connectivity strictly within matching hierarchical scope
  for (let w = 0; w < wires.length; w++) {
    const wire = wires[w]!;
    const wScope = wireScopes[w]!;
    if (wire.points.length < 2) continue;
    const wireEntity = pins.length + w;

    for (let s = 0; s < wire.points.length - 1; s++) {
      const a = wire.points[s]!;
      const b = wire.points[s + 1]!;

      for (let i = 0; i < pins.length; i++) {
        const p = pins[i]!;
        if (p.scope === wScope && isPointOnSegment(p, a, b)) {
          uf.union(i, wireEntity);
        }
      }

      for (let w2 = 0; w2 < wires.length; w2++) {
        if (w2 === w || wireScopes[w2] !== wScope) continue;
        const other = wires[w2]!;
        if (other.points.length === 0) continue;
        const start = other.points[0]!;
        const end = other.points[other.points.length - 1]!;
        if (isPointOnSegment(start, a, b) || isPointOnSegment(end, a, b)) {
          uf.union(pins.length + w2, wireEntity);
        }
      }
    }
  }

  // Topological node bridges linking Custom IC boundary pins <-> Subcircuit/SPICE internal pins
  const spiceGlobalGroundEntities: number[] = [];
  for (const [keyA, keyB] of expanded.nodeBridges) {
    if (keyB === 'GLOBAL_GND') {
      const idxA = pinKeyToEntity.get(keyA);
      if (idxA !== undefined) spiceGlobalGroundEntities.push(idxA);
      continue;
    }
    const idxA = pinKeyToEntity.get(keyA);
    const idxB = pinKeyToEntity.get(keyB);
    if (idxA !== undefined && idxB !== undefined) {
      uf.union(idxA, idxB);
    }
  }

  // Identify Ground reference roots
  const groundRoots = new Set<number>();
  for (const gIdx of spiceGlobalGroundEntities) {
    groundRoots.add(uf.find(gIdx));
  }
  let explicitGroundCount = spiceGlobalGroundEntities.length > 0 ? 1 : 0;
  for (let i = 0; i < pins.length; i++) {
    const p = pins[i]!;
    if (p.compType === 'ground' && p.pinId === 'gnd') {
      groundRoots.add(uf.find(i));
      explicitGroundCount++;
    } else if (isMcuComponentType(p.compType) && /^gnd\d*$/.test(p.pinId)) {
      // every GND pin of a board is the same copper
      // Dev board GND pin shares board reference ground plane
      groundRoots.add(uf.find(i));
      explicitGroundCount++;
    }
  }

  let hasGround = explicitGroundCount > 0;
  if (!hasGround) {
    let fallbackRoot: number | null = null;
    for (let i = 0; i < pins.length; i++) {
      const p = pins[i]!;
      if ((p.compType === 'dc_source' || p.compType === 'func_gen') && p.pinId === 'neg') {
        fallbackRoot = uf.find(i);
        break;
      }
    }
    if (fallbackRoot !== null) {
      groundRoots.add(fallbackRoot);
      diagnostics.push({
        severity: 'warn',
        message: 'No Ground (GND) placed — using negative source terminal as 0V reference.',
      });
    } else if (pins.length > 0) {
      diagnostics.push({
        severity: 'info',
        message: 'Using implicit 0V reference node (place GND for explicit analog return).',
      });
    }
  }

  // Map UF roots -> compact node indices (0 = Ground, 1..nodeCount-1 = non-ground nets)
  const rootToNode = new Map<number, number>();
  for (const gr of groundRoots) {
    rootToNode.set(gr, 0);
  }

  let nextNode = 1;
  const getOrAssignNode = (entityIdx: number): number => {
    const r = uf.find(entityIdx);
    let node = rootToNode.get(r);
    if (node === undefined) {
      node = nextNode++;
      rootToNode.set(r, node);
    }
    return node;
  };

  const pinToNode: Record<string, number> = {};
  const nodePins: string[][] = [[]];
  for (let i = 0; i < pins.length; i++) {
    const node = getOrAssignNode(i);
    while (nodePins.length <= node) nodePins.push([]);
    const pin = pins[i]!;
    pinToNode[pin.key] = node;
    nodePins[node]!.push(pin.key);
  }

  const wireToNode: Record<string, number> = {};
  for (let w = 0; w < wires.length; w++) {
    const node = getOrAssignNode(pins.length + w);
    while (nodePins.length <= node) nodePins.push([]);
    if (wireScopes[w] === '') {
      wireToNode[wires[w]!.id] = node;
    }
  }

  // Short-circuit & ideal source conflict detection across compiled net nodes
  const dcSourceMap = new Map<string, { label: string; voltage: number }>();
  for (const comp of components) {
    if (comp.type === 'dc_source' || comp.type === 'func_gen' || comp.type === 'battery' || comp.type === 'solar_cell') {
      const nPos = pinToNode[`${comp.id}:pos`];
      const nNeg = pinToNode[`${comp.id}:neg`];
      if (nPos !== undefined && nNeg !== undefined && nPos === nNeg) {
        diagnostics.push({
          severity: 'error',
          message: `Short circuit across ${comp.label}: positive and negative terminals share the same node.`,
          componentId: comp.id,
        });
      } else if ((comp.type === 'dc_source' || comp.type === 'battery') && nPos !== undefined && nNeg !== undefined) {
        const v = Number(comp.props.voltage ?? 5.0);
        const fwdKey = `${nPos}:${nNeg}`;
        const revKey = `${nNeg}:${nPos}`;
        const prevFwd = dcSourceMap.get(fwdKey);
        const prevRev = dcSourceMap.get(revKey);
        if (prevFwd && Math.abs(prevFwd.voltage - v) > 1e-4) {
          diagnostics.push({
            severity: 'error',
            message: `Short-circuit conflict: parallel sources ${prevFwd.label} (${prevFwd.voltage}V) and ${comp.label} (${v}V) drive the same nodes.`,
            componentId: comp.id,
          });
        } else if (prevRev && Math.abs(prevRev.voltage + v) > 1e-4) {
          diagnostics.push({
            severity: 'error',
            message: `Short-circuit conflict: opposing sources ${prevRev.label} and ${comp.label} form a direct loop.`,
            componentId: comp.id,
          });
        } else {
          dcSourceMap.set(fwdKey, { label: comp.label, voltage: v });
        }
      }
    } else if (comp.type === 'mcu_rv32' || comp.type === 'mcu_avr' || comp.type === 'mcu_rp2040') {
      const def = getComponentDef(comp, customIcs);
      const railPin = def.pins.some((p) => p.id === '3v3') ? '3v3' : '5v';
      const nRail = pinToNode[`${comp.id}:${railPin}`];
      const nGnd = pinToNode[`${comp.id}:gnd`] ?? 0;
      if (nRail !== undefined && (nRail === 0 || nRail === nGnd)) {
        diagnostics.push({
          severity: 'error',
          message: `Power rail short on ${comp.label}: ${railPin.toUpperCase()} output is wired directly to GND.`,
          componentId: comp.id,
        });
      }
    }
  }

  // Compute junction dots only for visible top-level wires
  const junctionSet = new Map<string, Point>();
  const vertexDegree = new Map<string, { pt: Point; count: number }>();
  for (let w = 0; w < wires.length; w++) {
    if (wireScopes[w] !== '') continue;
    const wire = wires[w]!;
    for (let s = 0; s < wire.points.length - 1; s++) {
      const a = wire.points[s]!;
      const b = wire.points[s + 1]!;
      if (a.x === b.x && a.y === b.y) continue;
      for (const pt of [a, b]) {
        const k = pointKey(pt.x, pt.y);
        const rec = vertexDegree.get(k);
        if (rec) rec.count++;
        else vertexDegree.set(k, { pt: { x: pt.x, y: pt.y }, count: 1 });
      }
    }
  }
  for (const [k, rec] of vertexDegree.entries()) {
    if (rec.count >= 3) {
      junctionSet.set(k, rec.pt);
    }
  }
  for (let w = 0; w < wires.length; w++) {
    if (wireScopes[w] !== '') continue;
    const wire = wires[w]!;
    if (wire.points.length < 2) continue;
    const endpoints = [wire.points[0]!, wire.points[wire.points.length - 1]!];
    for (const ep of endpoints) {
      for (let w2 = 0; w2 < wires.length; w2++) {
        if (w2 === w || wireScopes[w2] !== '') continue;
        const other = wires[w2]!;
        for (let s = 0; s < other.points.length - 1; s++) {
          const a = other.points[s]!;
          const b = other.points[s + 1]!;
          const atA = ep.x === a.x && ep.y === a.y;
          const atB = ep.x === b.x && ep.y === b.y;
          if (!atA && !atB && isPointOnSegment(ep, a, b)) {
            junctionSet.set(pointKey(ep.x, ep.y), { x: ep.x, y: ep.y });
          }
        }
      }
    }
  }

  return {
    nodeCount: nextNode,
    hasGround,
    pinToNode,
    wireToNode,
    nodePins,
    junctions: Array.from(junctionSet.values()),
    diagnostics,
  };
}
