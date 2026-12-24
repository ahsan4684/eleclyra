import { getAllWorldPins, getComponentDef } from '../engine/catalog.ts';
import { createEmptyProbes } from '../engine/presets.ts';
import type { CircuitDocument, PlacedComponent, Point, WireSegment } from '../engine/types.ts';
import type { Lesson } from './types.ts';

/**
 * Small maze router for the hand-placed lesson circuits. On the 20 px grid it keeps wires out of part bodies and off
 * foreign pins, never runs two nets along each other, and lets them cross only straight through (which the netlist
 * does not treat as a connection).
 */
const G = 20;
const DIRS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function bodyBox(c: PlacedComponent): Box {
  const d = getComponentDef(c);
  const turned = c.rotation === 90 || c.rotation === 270;
  const w = (turned ? d.height : d.width) / 2;
  const h = (turned ? d.width : d.height) / 2;
  return { x0: c.x - w, y0: c.y - h, x1: c.x + w, y1: c.y + h };
}

const key = (x: number, y: number) => `${x},${y}`;

export function routeLesson(components: PlacedComponent[], nets: string[][]): WireSegment[] {
  const netOf = new Map<string, number>();
  nets.forEach((net, i) => net.forEach((p) => netOf.set(p, i)));

  const pinNet = new Map<string, number>(); // grid point -> net (-1 = unused pin)
  const pinAt = new Map<string, Point>(); // "comp.pin" -> point
  const boxes = components.map(bodyBox);
  for (const c of components) {
    for (const p of getAllWorldPins(c)) {
      const id = `${c.id}.${p.pinId}`;
      pinAt.set(id, { x: p.x, y: p.y });
      const net = netOf.get(id) ?? -1;
      const k = key(p.x, p.y);
      if (net >= 0 || !pinNet.has(k)) pinNet.set(k, net);
    }
  }

  const minX = Math.floor(Math.min(...boxes.map((b) => b.x0)) / G) * G - 6 * G;
  const maxX = Math.ceil(Math.max(...boxes.map((b) => b.x1)) / G) * G + 6 * G;
  const minY = Math.floor(Math.min(...boxes.map((b) => b.y0)) / G) * G - 6 * G;
  const maxY = Math.ceil(Math.max(...boxes.map((b) => b.y1)) / G) * G + 6 * G;
  const inBody = (x: number, y: number) => boxes.some((b) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1);

  /** grid point -> wire usage: which nets run horizontally / vertically / have a vertex or end there */
  const used = new Map<string, { h: Set<number>; v: Set<number>; vert: Set<number> }>();
  const use = (x: number, y: number) => {
    const k = key(x, y);
    let u = used.get(k);
    if (!u) used.set(k, (u = { h: new Set(), v: new Set(), vert: new Set() }));
    return u;
  };
  const foreign = (s: Set<number>, net: number) => [...s].some((n) => n !== net);

  // Keep the first step out of every wired pin free: other nets may only cross it, never turn or run along it
  components.forEach((c, i) => {
    const b = boxes[i]!;
    for (const p of getAllWorldPins(c)) {
      const net = netOf.get(`${c.id}.${p.pinId}`);
      if (net === undefined) continue;
      const dx = p.x <= b.x0 ? -G : p.x >= b.x1 ? G : 0;
      const dy = dx !== 0 ? 0 : p.y <= b.y0 ? -G : p.y >= b.y1 ? G : 0;
      if ((dx === 0 && dy === 0) || pinNet.has(key(p.x + dx, p.y + dy))) continue;
      const u = use(p.x + dx, p.y + dy);
      (dx !== 0 ? u.h : u.v).add(net);
    }
  });

  const wires: WireSegment[] = [];

  nets.forEach((net, ni) => {
    const goals = new Set<string>();
    const first = pinAt.get(net[0]!);
    if (!first) throw new Error(`lesson router: unknown pin ${net[0]}`);
    goals.add(key(first.x, first.y));

    for (let pi = 1; pi < net.length; pi++) {
      const start = pinAt.get(net[pi]!);
      if (!start) throw new Error(`lesson router: unknown pin ${net[pi]}`);
      if (goals.has(key(start.x, start.y))) continue;

      // Dijkstra over (point, direction)
      type Node = { x: number; y: number; d: number; cost: number; prev: Node | null };
      const buckets: Node[][] = [[{ x: start.x, y: start.y, d: -1, cost: 0, prev: null }]];
      const best = new Map<string, number>();
      let found: Node | null = null;
      for (let cost = 0; cost < buckets.length && !found; cost++) {
        const bucket = buckets[cost];
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length && !found; bi++) {
          const cur = bucket[bi]!;
          if (cur.d >= 0 && goals.has(key(cur.x, cur.y))) {
            const u = used.get(key(cur.x, cur.y));
            if (!u || (!foreign(u.h, ni) && !foreign(u.v, ni))) {
              found = cur;
              break;
            }
          }
          const here = used.get(key(cur.x, cur.y));
          const crossing = here !== undefined && (foreign(here.h, ni) || foreign(here.v, ni));
          for (let d = 0; d < 4; d++) {
            if (crossing && d !== cur.d) continue;
            const [dx, dy] = DIRS[d]!;
            const x = cur.x + dx * G;
            const y = cur.y + dy * G;
            if (x < minX || x > maxX || y < minY || y > maxY) continue;
            const k = key(x, y);
            const owner = pinNet.get(k);
            if (owner !== undefined && owner !== ni) continue;
            if (inBody(x, y) && owner !== ni) continue;
            const u = used.get(k);
            let extra = 0;
            if (u) {
              if (foreign(u.vert, ni)) continue;
              const along = dy === 0 ? u.h : u.v;
              if (foreign(along, ni)) continue;
              if (foreign(dy === 0 ? u.v : u.h, ni)) extra = 3;
            }
            const next = cost + 1 + extra + (cur.d >= 0 && d !== cur.d ? 3 : 0);
            const state = `${k},${d}`;
            if ((best.get(state) ?? Infinity) <= next) continue;
            best.set(state, next);
            (buckets[next] ??= []).push({ x, y, d, cost: next, prev: cur });
          }
        }
      }
      if (!found) throw new Error(`lesson router: no path for ${net[pi]}`);

      const cells: Point[] = [];
      for (let n: Node | null = found; n; n = n.prev) cells.push({ x: n.x, y: n.y });
      cells.reverse();
      const points = cells.filter((p, i) => {
        if (i === 0 || i === cells.length - 1) return true;
        const a = cells[i - 1]!;
        const b = cells[i + 1]!;
        return !((a.x === p.x && p.x === b.x) || (a.y === p.y && p.y === b.y));
      });
      wires.push({ id: `w${wires.length + 1}`, points });

      for (let i = 0; i < cells.length; i++) {
        const p = cells[i]!;
        const u = use(p.x, p.y);
        for (const q of [cells[i - 1], cells[i + 1]]) {
          if (!q) continue;
          if (q.y === p.y) u.h.add(ni);
          else u.v.add(ni);
        }
        goals.add(key(p.x, p.y));
      }
      for (const p of points) use(p.x, p.y).vert.add(ni);
    }
  });
  return wires;
}

const cache = new Map<string, CircuitDocument>();

/** A fresh copy of the lesson's circuit (routing is done once per lesson). */
export function buildLessonDocument(lesson: Lesson): CircuitDocument {
  let doc = cache.get(lesson.id);
  if (!doc) {
    const components: PlacedComponent[] = lesson.parts.map((p) => ({ ...p, props: { ...p.props } }));
    const probes = createEmptyProbes();
    probes.forEach((ch, i) => {
      const p = lesson.probes?.[i];
      ch.enabled = Boolean(p);
      if (p) {
        ch.label = p[0];
        ch.targetKey = p[1];
      }
    });
    doc = { version: 1, name: lesson.title, components, wires: routeLesson(components, lesson.nets), probes };
    cache.set(lesson.id, doc);
  }
  return structuredClone(doc);
}
