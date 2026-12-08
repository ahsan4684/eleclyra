import { getAllWorldPins } from '../catalog.ts';
import type { CustomIcDefinition } from '../customIc/types.ts';
import type { CompiledNetlist, PlacedComponent, WireSegment } from '../types.ts';
import { isPointOnSegment } from '../netlist.ts';
import { LinearSystem } from './linearSolver.ts';

function ptKey(x: number, y: number): string {
  return `${Math.round(x)},${Math.round(y)}`;
}

/**
 * Computes physically exact KCL-conserving signed currents along every wire polyline
 * using local resistive-mesh Laplacian distribution per electrical net.
 * Positive current flows in the direction of wire.points[0] -> wire.points[last].
 */
export function computeWireCurrents(
  components: PlacedComponent[],
  wires: WireSegment[],
  netlist: CompiledNetlist,
  pinCurrentsByComp: Record<string, number[]>,
  customIcs?: Record<string, CustomIcDefinition>,
): Float64Array {
  const result = new Float64Array(wires.length);
  if (wires.length === 0) return result;

  // Map each net node -> list of wire indices and list of pin injections
  const wiresByNode = new Map<number, number[]>();
  for (let w = 0; w < wires.length; w++) {
    const node = netlist.wireToNode[wires[w]!.id];
    if (node === undefined) continue;
    let list = wiresByNode.get(node);
    if (!list) {
      list = [];
      wiresByNode.set(node, list);
    }
    list.push(w);
  }

  interface PinInject {
    x: number;
    y: number;
    currentIntoWire: number; // -pinCurrent
  }
  const pinsByNode = new Map<number, PinInject[]>();
  for (const comp of components) {
    const worldPins = getAllWorldPins(comp, customIcs);
    const currents = pinCurrentsByComp[comp.id];
    for (let i = 0; i < worldPins.length; i++) {
      const wp = worldPins[i]!;
      const node = netlist.pinToNode[`${comp.id}:${wp.pinId}`];
      if (node === undefined) continue;
      const iPin = currents?.[i] ?? 0;
      if (Math.abs(iPin) < 1e-12) continue;
      let list = pinsByNode.get(node);
      if (!list) {
        list = [];
        pinsByNode.set(node, list);
      }
      list.push({ x: Math.round(wp.x), y: Math.round(wp.y), currentIntoWire: -iPin });
    }
  }

  const sys = new LinearSystem(16);

  for (const [node, wireIndices] of wiresByNode.entries()) {
    const pinInjects = pinsByNode.get(node);
    if (!pinInjects || pinInjects.length === 0) continue;

    // Collect vertices: wire endpoints + T-junctions + pin contacts on wire segments
    const vertexMap = new Map<string, { id: number; x: number; y: number }>();
    const getVert = (x: number, y: number): number => {
      const k = ptKey(x, y);
      const existing = vertexMap.get(k);
      if (existing) return existing.id;
      const id = vertexMap.size;
      vertexMap.set(k, { id, x: Math.round(x), y: Math.round(y) });
      return id;
    };

    // Pre-register wire endpoints & T-junction/pin split points along each wire
    interface WireSubEdges {
      wireIdx: number;
      edges: Array<{ u: number; v: number; g: number; len: number }>;
    }

    const splitPoints: Array<{ x: number; y: number }> = [];
    for (const p of pinInjects) {
      splitPoints.push({ x: p.x, y: p.y });
      getVert(p.x, p.y);
    }
    for (const wIdx of wireIndices) {
      const pts = wires[wIdx]!.points;
      if (pts.length > 0) {
        splitPoints.push(pts[0]!, pts[pts.length - 1]!);
        getVert(pts[0]!.x, pts[0]!.y);
        getVert(pts[pts.length - 1]!.x, pts[pts.length - 1]!.y);
      }
    }

    const wireEdges: WireSubEdges[] = [];
    for (const wIdx of wireIndices) {
      const pts = wires[wIdx]!.points;
      const subEdges: Array<{ u: number; v: number; g: number; len: number }> = [];
      for (let s = 0; s < pts.length - 1; s++) {
        const a = pts[s]!;
        const b = pts[s + 1]!;
        if (a.x === b.x && a.y === b.y) continue;
        // Find all split points lying on segment [a, b]
        const onSeg: Array<{ x: number; y: number; dist: number }> = [
          { x: a.x, y: a.y, dist: 0 },
          { x: b.x, y: b.y, dist: Math.hypot(b.x - a.x, b.y - a.y) },
        ];
        for (const sp of splitPoints) {
          if (isPointOnSegment(sp, a, b)) {
            onSeg.push({ x: sp.x, y: sp.y, dist: Math.hypot(sp.x - a.x, sp.y - a.y) });
          }
        }
        onSeg.sort((p1, p2) => p1.dist - p2.dist);

        // Deduplicate & build sequential edges
        let prevVert = getVert(onSeg[0]!.x, onSeg[0]!.y);
        let prevDist = onSeg[0]!.dist;
        for (let k = 1; k < onSeg.length; k++) {
          const curr = onSeg[k]!;
          const currVert = getVert(curr.x, curr.y);
          if (currVert !== prevVert) {
            const len = Math.max(1, curr.dist - prevDist);
            subEdges.push({ u: prevVert, v: currVert, g: 100 / len, len });
            prevVert = currVert;
            prevDist = curr.dist;
          }
        }
      }
      wireEdges.push({ wireIdx: wIdx, edges: subEdges });
    }

    const vCount = vertexMap.size;
    if (vCount <= 1) continue;

    // Solve graph Laplacian L * phi = I_inj (anchor vertex 0 with tiny 1e-8 conductance)
    sys.reset(vCount);
    sys.addMatrix(0, 0, 1e-8);

    for (const we of wireEdges) {
      for (const e of we.edges) {
        sys.addMatrix(e.u, e.u, e.g);
        sys.addMatrix(e.v, e.v, e.g);
        sys.addMatrix(e.u, e.v, -e.g);
        sys.addMatrix(e.v, e.u, -e.g);
      }
    }

    for (const pin of pinInjects) {
      const vId = getVert(pin.x, pin.y);
      sys.addRhs(vId, pin.currentIntoWire);
    }

    if (!sys.solve()) continue;

    for (const we of wireEdges) {
      if (we.edges.length === 0) continue;
      let weightedSum = 0;
      let totalLen = 0;
      for (const e of we.edges) {
        const edgeI = e.g * (sys.solution[e.u]! - sys.solution[e.v]!);
        weightedSum += edgeI * e.len;
        totalLen += e.len;
      }
      result[we.wireIdx] = totalLen > 0 ? weightedSum / totalLen : 0;
    }
  }

  return result;
}
