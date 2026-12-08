import { getAllWorldPins, getComponentDef } from '../engine/catalog.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import { isPointOnSegment } from '../engine/netlist.ts';
import { GRID_SIZE, type PlacedComponent, type Point, type WireSegment } from '../engine/types.ts';

export function snapToGrid(val: number): number {
  return Math.round(val / GRID_SIZE) * GRID_SIZE;
}

export function snapPoint(pt: Point): Point {
  return { x: snapToGrid(pt.x), y: snapToGrid(pt.y) };
}

export function getComponentBounds(
  comp: PlacedComponent,
  customIcs?: Record<string, CustomIcDefinition>,
): {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
} {
  const def = getComponentDef(comp, customIcs);
  const rotated = comp.rotation === 90 || comp.rotation === 270;
  const w = rotated ? def.height : def.width;
  const h = rotated ? def.width : def.height;
  return {
    left: comp.x - w / 2,
    top: comp.y - h / 2,
    right: comp.x + w / 2,
    bottom: comp.y + h / 2,
    width: w,
    height: h,
  };
}

/**
 * Simplifies orthogonal polylines by removing zero-length & collinear intermediate vertices.
 */
export function simplifyPolyline(points: Point[]): Point[] {
  if (points.length <= 2) return points.map((p) => ({ x: p.x, y: p.y }));
  const dedup: Point[] = [];
  for (const p of points) {
    const prev = dedup[dedup.length - 1];
    if (!prev || prev.x !== p.x || prev.y !== p.y) {
      dedup.push({ x: p.x, y: p.y });
    }
  }
  if (dedup.length <= 2) return dedup;

  const out: Point[] = [dedup[0]!];
  for (let i = 1; i < dedup.length - 1; i++) {
    const a = out[out.length - 1]!;
    const b = dedup[i]!;
    const c = dedup[i + 1]!;
    const collinearX = a.x === b.x && b.x === c.x;
    const collinearY = a.y === b.y && b.y === c.y;
    if (!collinearX && !collinearY) {
      out.push(b);
    }
  }
  out.push(dedup[dedup.length - 1]!);
  return out;
}

/**
 * Computes a clean orthogonal Manhattan L/Z path between two grid-snapped points.
 * Avoids crossing component bodies when possible.
 */
export function routeOrthogonalWire(
  start: Point,
  end: Point,
  preferHorizontalFirst: boolean,
  components: PlacedComponent[],
  customIcs?: Record<string, CustomIcDefinition>,
): Point[] {
  const a = snapPoint(start);
  const b = snapPoint(end);
  if (a.x === b.x && a.y === b.y) return [a];
  if (a.x === b.x || a.y === b.y) return [a, b];

  const hvMid: Point = { x: b.x, y: a.y };
  const vhMid: Point = { x: a.x, y: b.y };

  const hitsAnyBody = (p1: Point, p2: Point): boolean => {
    for (const comp of components) {
      const box = getComponentBounds(comp, customIcs);
      const pad = -4; // Ignore exact edge pins, flag interior body cuts
      const minX = Math.min(p1.x, p2.x);
      const maxX = Math.max(p1.x, p2.x);
      const minY = Math.min(p1.y, p2.y);
      const maxY = Math.max(p1.y, p2.y);
      if (
        maxX > box.left - pad &&
        minX < box.right + pad &&
        maxY > box.top - pad &&
        minY < box.bottom + pad
      ) {
        return true;
      }
    }
    return false;
  };

  const hvBad = hitsAnyBody(a, hvMid) || hitsAnyBody(hvMid, b);
  const vhBad = hitsAnyBody(a, vhMid) || hitsAnyBody(vhMid, b);

  if (preferHorizontalFirst) {
    if (!hvBad || vhBad) return simplifyPolyline([a, hvMid, b]);
    return simplifyPolyline([a, vhMid, b]);
  }
  if (!vhBad || hvBad) return simplifyPolyline([a, vhMid, b]);
  return simplifyPolyline([a, hvMid, b]);
}

export interface PinHit {
  component: PlacedComponent;
  pinId: string;
  label: string;
  x: number;
  y: number;
  distance: number;
}

export function hitTestPin(
  worldPt: Point,
  components: PlacedComponent[],
  maxDist = 13,
  customIcs?: Record<string, CustomIcDefinition>,
): PinHit | null {
  let best: PinHit | null = null;
  for (const comp of components) {
    for (const pin of getAllWorldPins(comp, customIcs)) {
      const d = Math.hypot(worldPt.x - pin.x, worldPt.y - pin.y);
      if (d <= maxDist && (!best || d < best.distance)) {
        best = { component: comp, pinId: pin.pinId, label: pin.label, x: pin.x, y: pin.y, distance: d };
      }
    }
  }
  return best;
}

export function hitTestComponent(
  worldPt: Point,
  components: PlacedComponent[],
  customIcs?: Record<string, CustomIcDefinition>,
): PlacedComponent | null {
  for (let i = components.length - 1; i >= 0; i--) {
    const comp = components[i]!;
    const box = getComponentBounds(comp, customIcs);
    if (
      worldPt.x >= box.left - 4 &&
      worldPt.x <= box.right + 4 &&
      worldPt.y >= box.top - 4 &&
      worldPt.y <= box.bottom + 4
    ) {
      return comp;
    }
  }
  return null;
}

export function hitTestWire(
  worldPt: Point,
  wires: WireSegment[],
  maxDist = 8,
): { wire: WireSegment; snappedPoint: Point } | null {
  for (let i = wires.length - 1; i >= 0; i--) {
    const w = wires[i]!;
    for (let s = 0; s < w.points.length - 1; s++) {
      const a = w.points[s]!;
      const b = w.points[s + 1]!;
      if (isPointOnSegment(worldPt, a, b, maxDist)) {
        // Project onto orthogonal segment & snap to grid
        const snapped =
          Math.abs(a.x - b.x) < 1
            ? { x: a.x, y: snapToGrid(Math.max(Math.min(a.y, b.y), Math.min(Math.max(a.y, b.y), worldPt.y))) }
            : { x: snapToGrid(Math.max(Math.min(a.x, b.x), Math.min(Math.max(a.x, b.x), worldPt.x))), y: a.y };
        return { wire: w, snappedPoint: snapped };
      }
    }
  }
  return null;
}
