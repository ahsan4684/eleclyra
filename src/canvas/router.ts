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

type Box = { left: number; top: number; right: number; bottom: number };

/** How many forbidden pins a polyline touches and how many part bodies it cuts through */
function pathCost(path: Point[], pins: Point[], boxes: Box[]): { pins: number; bodies: number } {
  let pinHits = 0;
  let bodies = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const p1 = path[i]!;
    const p2 = path[i + 1]!;
    const minX = Math.min(p1.x, p2.x);
    const maxX = Math.max(p1.x, p2.x);
    const minY = Math.min(p1.y, p2.y);
    const maxY = Math.max(p1.y, p2.y);
    for (const box of boxes) {
      // shrunk by 4px so that running along an edge (where the pins are) does not count
      if (maxX > box.left + 4 && minX < box.right - 4 && maxY > box.top + 4 && minY < box.bottom - 4) bodies++;
    }
    for (const pin of pins) {
      if (isPointOnSegment(pin, p1, p2)) pinHits++;
    }
  }
  return { pins: pinHits, bodies };
}

/**
 * Computes a clean orthogonal Manhattan path between two grid-snapped points.
 * A wire that touches a pin is connected to it, so the path never runs over another pin when a way
 * round exists, and it avoids crossing component bodies when possible.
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

  const boxes = components.map((c) => getComponentBounds(c, customIcs));
  const pins: Point[] = [];
  for (const comp of components) {
    for (const pin of getAllWorldPins(comp, customIcs)) {
      const isEnd = (pin.x === a.x && pin.y === a.y) || (pin.x === b.x && pin.y === b.y);
      if (!isEnd) pins.push({ x: pin.x, y: pin.y });
    }
  }

  const hv = [a, { x: b.x, y: a.y }, b];
  const vh = [a, { x: a.x, y: b.y }, b];
  const direct = a.x === b.x || a.y === b.y ? [[a, b]] : preferHorizontalFirst ? [hv, vh] : [vh, hv];

  let best = direct[0]!;
  let bestScore = Infinity;
  const consider = (path: Point[]) => {
    const cost = pathCost(path, pins, boxes);
    let length = 0;
    for (let i = 0; i < path.length - 1; i++) {
      length += Math.abs(path[i + 1]!.x - path[i]!.x) + Math.abs(path[i + 1]!.y - path[i]!.y);
    }
    const score = cost.pins * 100_000 + cost.bodies * 1_000 + length / GRID_SIZE + path.length;
    if (score < bestScore) {
      bestScore = score;
      best = path;
    }
    return cost.pins === 0 && cost.bodies === 0;
  };

  for (const path of direct) {
    if (consider(path)) return simplifyPolyline(path);
  }

  // Both simple routes are blocked: try lanes above, below, left and right
  const lanes = (p: number, q: number): number[] => {
    const out = new Set<number>();
    for (let k = 1; k <= 6; k++) {
      out.add(Math.min(p, q) - k * GRID_SIZE);
      out.add(Math.max(p, q) + k * GRID_SIZE);
    }
    for (let v = Math.min(p, q) + GRID_SIZE; v < Math.max(p, q) && out.size < 40; v += GRID_SIZE) out.add(v);
    return [...out];
  };
  const laneYs = lanes(a.y, b.y);
  const laneXs = lanes(a.x, b.x);
  for (const y of laneYs) consider([a, { x: a.x, y }, { x: b.x, y }, b]);
  for (const x of laneXs) consider([a, { x, y: a.y }, { x, y: b.y }, b]);

  // Still touching a pin: step sideways out of each end before taking a lane
  if (bestScore >= 100_000) {
    const steps = [-GRID_SIZE, GRID_SIZE, -2 * GRID_SIZE, 2 * GRID_SIZE];
    for (const sa of steps) {
      for (const sb of steps) {
        for (const y of laneYs) {
          consider([a, { x: a.x + sa, y: a.y }, { x: a.x + sa, y }, { x: b.x + sb, y }, { x: b.x + sb, y: b.y }, b]);
        }
        for (const x of laneXs) {
          consider([a, { x: a.x, y: a.y + sa }, { x, y: a.y + sa }, { x, y: b.y + sb }, { x: b.x, y: b.y + sb }, b]);
        }
      }
    }
  }
  return simplifyPolyline(best);
}

const pointId = (p: Point): string => `${p.x},${p.y}`;

function isOnPolyline(p: Point, points: Point[]): boolean {
  for (let i = 0; i < points.length - 1; i++) {
    if (isPointOnSegment(p, points[i]!, points[i + 1]!)) return true;
  }
  return false;
}

/** Drops repeated points and straight-through vertices without ever shortening the covered path */
function tidyPath(points: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const prev = out[out.length - 1];
    if (prev && prev.x === p.x && prev.y === p.y) continue;
    const before = out[out.length - 2];
    if (prev && before) {
      const between = (lo: number, v: number, hi: number) => v >= Math.min(lo, hi) && v <= Math.max(lo, hi);
      const straightX = before.x === prev.x && prev.x === p.x && between(before.y, prev.y, p.y);
      const straightY = before.y === prev.y && prev.y === p.y && between(before.x, prev.x, p.x);
      if (straightX || straightY) out.pop();
    }
    out.push({ x: p.x, y: p.y });
  }
  return out;
}

/** Candidate paths after the first point of `points` moves to `to`, neatest first */
function moveWireStart(
  points: Point[],
  to: Point,
  components: PlacedComponent[],
  customIcs?: Record<string, CustomIcDefinition>,
): Point[][] {
  const old = points[0]!;
  const next = points[1]!;
  const onGrid = (p: Point) => p.x === snapToGrid(p.x) && p.y === snapToGrid(p.y);
  const join = (from: Point, target: Point): Point[] =>
    onGrid(from) && onGrid(target)
      ? routeOrthogonalWire(from, target, old.y === next.y, components, customIcs)
      : [from, { x: target.x, y: from.y }, target];

  const out: Point[][] = [];
  if (to.x === next.x || to.y === next.y) out.push([to, ...points.slice(1)]);
  const after = points[2];
  if (after) {
    // slide the neighbouring corner so the wire keeps its shape
    if (old.y === next.y && next.x === after.x) out.push([to, { x: next.x, y: to.y }, ...points.slice(2)]);
    else if (old.x === next.x && next.y === after.y) out.push([to, { x: to.x, y: next.y }, ...points.slice(2)]);
  }
  out.push([...join(to, next), ...points.slice(2)]);
  // last resort: keep the old path whole and extend it, so nothing that was connected falls off
  out.push([...join(to, old), ...points.slice(1)]);
  return out;
}

/**
 * Re-attaches wire ends after parts moved or rotated. Only ends that sat on a pin of a changed part
 * (in `before`) follow it; loose ends, junctions and pins of other parts stay connected, and the
 * re-routed wire stays orthogonal. Wires that need no change are returned as the same object.
 */
export function remapWires(
  wires: WireSegment[],
  before: PlacedComponent[],
  after: PlacedComponent[],
  customIcs?: Record<string, CustomIcDefinition>,
): WireSegment[] {
  const afterById = new Map(after.map((c) => [c.id, c]));
  const shifts = new Map<string, Point>();
  const stillPins = new Map<string, Point>();
  const movedPins: Array<{ from: Point; to: Point }> = [];

  for (const comp of before) {
    const next = afterById.get(comp.id);
    if (!next) continue;
    const oldPins = getAllWorldPins(comp, customIcs);
    if (next.x === comp.x && next.y === comp.y && next.rotation === comp.rotation) {
      for (const p of oldPins) stillPins.set(pointId(p), { x: p.x, y: p.y });
      continue;
    }
    const newPins = getAllWorldPins(next, customIcs);
    for (let i = 0; i < oldPins.length; i++) {
      const from = { x: oldPins[i]!.x, y: oldPins[i]!.y };
      const to = { x: newPins[i]!.x, y: newPins[i]!.y };
      movedPins.push({ from, to });
      if (!shifts.has(pointId(from))) shifts.set(pointId(from), to);
    }
  }
  if (shifts.size === 0) return wires;
  // an end that also sits on a part that did not move stays with that part
  for (const key of stillPins.keys()) shifts.delete(key);

  return wires.map((wire, wireIndex) => {
    const points = wire.points;
    if (points.length < 2) return wire;
    const first = points[0]!;
    const last = points[points.length - 1]!;
    const toFirst = shifts.get(pointId(first));
    const toLast = shifts.get(pointId(last));
    if (!toFirst && !toLast) return wire;

    const others = wires.filter((_, i) => i !== wireIndex);
    const keep: Point[] = [];
    for (const other of others) {
      for (const end of [other.points[0], other.points[other.points.length - 1]]) {
        if (end && !shifts.has(pointId(end)) && isOnPolyline(end, points)) keep.push(end);
      }
    }
    for (const pin of stillPins.values()) {
      if (isOnPolyline(pin, points)) keep.push(pin);
    }
    // a moving end that also taps the middle of another wire must stay tapped
    for (const [end, moved] of [[first, toFirst], [last, toLast]] as const) {
      if (!moved) continue;
      const taps = others.some((other) => {
        const a = other.points[0];
        const z = other.points[other.points.length - 1];
        return Boolean(a && z) && pointId(a!) !== pointId(end) && pointId(z!) !== pointId(end) && isOnPolyline(end, other.points);
      });
      if (taps) keep.push(end);
    }

    const acceptable = (path: Point[]): boolean => {
      if (!keep.every((p) => isOnPolyline(p, path))) return false;
      const ends = new Set([pointId(path[0]!), pointId(path[path.length - 1]!)]);
      // must not pick up pins it was not already touching
      for (const pin of stillPins.values()) {
        if (!ends.has(pointId(pin)) && !isOnPolyline(pin, points) && isOnPolyline(pin, path)) return false;
      }
      return movedPins.every(
        ({ from, to }) => ends.has(pointId(to)) || isOnPolyline(from, points) || !isOnPolyline(to, path),
      );
    };

    // both ends travel together: carry the whole wire along
    if (toFirst && toLast) {
      const dx = toFirst.x - first.x;
      const dy = toFirst.y - first.y;
      if (toLast.x - last.x === dx && toLast.y - last.y === dy) {
        const carried = points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
        if (acceptable(carried)) return { ...wire, points: carried };
      }
    }

    const move = (path: Point[], to: Point): Point[] => {
      const candidates = moveWireStart(path, to, after, customIcs).map(tidyPath);
      return candidates.find(acceptable) ?? candidates[candidates.length - 1]!;
    };
    let path = points;
    if (toFirst) path = move(path, toFirst);
    if (toLast && path.length >= 2) path = move([...path].reverse(), toLast).reverse();
    return { ...wire, points: path };
  });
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
