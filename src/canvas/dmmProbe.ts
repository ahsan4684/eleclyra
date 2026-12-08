import { COMPONENT_CATALOG, getAllWorldPins } from '../engine/catalog.ts';
import { readDmmMode } from '../engine/models/dmm.ts';
import { isPointOnSegment } from '../engine/netlist.ts';
import type { CircuitDocument, PlacedComponent, Point, WireSegment } from '../engine/types.ts';
import { getComponentBounds, hitTestPin, hitTestWire, simplifyPolyline, snapPoint } from './router.ts';

/**
 * "Probe with DMM" tool: turns a click on a pin / wire into a real test-lead wire from a meter jack.
 * Lead wires are ordinary wires whose id prefix marks them as replaceable by the next probing.
 */

export type DmmLead = 'red' | 'black';

const LEAD_PREFIX: Record<DmmLead, string> = { red: 'dmmred', black: 'dmmblk' };

export function dmmRedJack(meter: PlacedComponent): 'vp' | 'ma' {
  const mode = readDmmMode(meter);
  return mode === 'dca' || mode === 'aca' ? 'ma' : 'vp';
}

const samePt = (a: Point, b: Point): boolean => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;

function jackPoints(doc: CircuitDocument, meter: PlacedComponent, lead: DmmLead): Point[] {
  const ids = lead === 'red' ? ['vp', 'ma'] : ['com'];
  return getAllWorldPins(meter, doc.customIcs).filter((p) => ids.includes(p.pinId));
}

const touches = (w: WireSegment, pts: Point[]): boolean => {
  const a = w.points[0];
  const b = w.points[w.points.length - 1];
  return pts.some((p) => (a !== undefined && samePt(a, p)) || (b !== undefined && samePt(b, p)));
};

/** Tool-created lead wires currently plugged into the meter's red or black jack(s). */
export function findDmmLeads(doc: CircuitDocument, meter: PlacedComponent, lead: DmmLead): WireSegment[] {
  const jacks = jackPoints(doc, meter, lead);
  return doc.wires.filter((w) => w.id.startsWith(LEAD_PREFIX[lead]) && touches(w, jacks));
}

/** False when the user wired a jack by hand: the tool must not add a second connection to it. */
function jacksFree(doc: CircuitDocument, meter: PlacedComponent): boolean {
  const jacks = getAllWorldPins(meter, doc.customIcs);
  return !doc.wires.some((w) => {
    if (w.id.startsWith(LEAD_PREFIX.red) || w.id.startsWith(LEAD_PREFIX.black)) return false;
    return jacks.some((j) => w.points.some((p, i) => {
      const next = w.points[i + 1];
      return next ? isPointOnSegment(j, p, next) : samePt(j, p);
    }));
  });
}

/** Electrical point a click refers to: the pin under the cursor, else a point on the wire under it. */
export function pickDmmTarget(world: Point, doc: CircuitDocument): Point | null {
  const pin = hitTestPin(world, doc.components, 13, doc.customIcs);
  if (pin) return { x: pin.x, y: pin.y };
  const hit = hitTestWire(world, doc.wires);
  if (!hit) return null;
  const pts = hit.wire.points;
  const onWire = pts.some((p, i) => {
    const next = pts[i + 1];
    return next !== undefined && isPointOnSegment(hit.snappedPoint, p, next);
  });
  if (onWire) return hit.snappedPoint;
  const nearest = [...pts].sort(
    (a, b) => Math.hypot(a.x - world.x, a.y - world.y) - Math.hypot(b.x - world.x, b.y - world.y),
  )[0];
  return nearest ? { x: nearest.x, y: nearest.y } : null;
}

/**
 * Orthogonal route from a jack to the target which does not electrically touch anything else on the way
 * (no foreign pin or wire end on a segment, no shared vertex). Returns null if no clean path exists.
 */
export function routeDmmLead(
  doc: CircuitDocument,
  meter: PlacedComponent,
  jackId: string,
  target: Point,
): Point[] | null {
  const jack = getAllWorldPins(meter, doc.customIcs).find((p) => p.pinId === jackId);
  if (!jack) return null;
  const start = { x: jack.x, y: jack.y };
  const pins = doc.components
    .flatMap((c) => getAllWorldPins(c, doc.customIcs))
    .filter((p) => !samePt(p, start) && !samePt(p, target));
  const boxes = doc.components.map((c) => getComponentBounds(c, doc.customIcs));

  const isClean = (path: Point[]): boolean => {
    for (let s = 0; s < path.length - 1; s++) {
      const a = path[s]!;
      const b = path[s + 1]!;
      if (pins.some((p) => isPointOnSegment(p, a, b))) return false;
      for (const w of doc.wires) {
        for (const end of [w.points[0], w.points[w.points.length - 1]]) {
          if (end && !samePt(end, target) && isPointOnSegment(end, a, b)) return false;
        }
      }
    }
    return !path.some(
      (v) => !samePt(v, target) && doc.wires.some((w) => w.points.some((p) => samePt(p, v))),
    );
  };

  const cost = (path: Point[]): number => {
    let total = path.length * 8;
    for (let s = 0; s < path.length - 1; s++) {
      const a = path[s]!;
      const b = path[s + 1]!;
      total += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
      for (const box of boxes) {
        if (
          Math.max(a.x, b.x) > box.left + 4 && Math.min(a.x, b.x) < box.right - 4 &&
          Math.max(a.y, b.y) > box.top + 4 && Math.min(a.y, b.y) < box.bottom - 4
        ) total += 400;
      }
      // Discourage running on top of an existing wire (looks like a connection)
      for (const w of doc.wires) {
        for (let k = 0; k < w.points.length - 1; k++) {
          const c = w.points[k]!;
          const d = w.points[k + 1]!;
          const alongX = a.y === b.y && c.y === d.y && a.y === c.y &&
            Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) > Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x));
          const alongY = a.x === b.x && c.x === d.x && a.x === c.x &&
            Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) > Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y));
          if (alongX || alongY) total += 120;
        }
      }
    }
    return total;
  };

  // The lead leaves the jack straight out of the meter body
  const dx = start.x - meter.x;
  const dy = start.y - meter.y;
  const vertical = meter.rotation === 0 || meter.rotation === 180;
  const sign = Math.sign(vertical ? dy : dx) || 1;
  let best: Point[] | null = null;
  let bestCost = Number.POSITIVE_INFINITY;
  const consider = (raw: Point[]) => {
    const path = simplifyPolyline(raw);
    if (path.length < 2) return;
    const c = cost(path);
    if (c < bestCost && isClean(path)) {
      best = path;
      bestCost = c;
    }
  };
  for (let stub = 10; stub <= 200; stub += 10) {
    const out = vertical ? { x: start.x, y: start.y + sign * stub } : { x: start.x + sign * stub, y: start.y };
    for (let k = -20; k <= 20; k++) {
      const mid = vertical
        ? [{ x: target.x + k * 10, y: out.y }, { x: target.x + k * 10, y: target.y }]
        : [{ x: out.x, y: target.y + k * 10 }, { x: target.x, y: target.y + k * 10 }];
      consider([start, out, ...mid, target]);
    }
  }
  if (!best) consider([start, target]);
  return best;
}

/** Free spot near `near` where a new meter touches no component or wire. */
function freeMeterSpot(doc: CircuitDocument, near: Point): Point {
  const def = COMPONENT_CATALOG.dmm;
  const hw = def.width / 2 + 20;
  const hh = def.height / 2 + 20;
  const boxes = doc.components.map((c) => getComponentBounds(c, doc.customIcs));
  const isFree = (p: Point): boolean => {
    const l = p.x - hw;
    const r = p.x + hw;
    const t = p.y - hh;
    const b = p.y + hh;
    if (boxes.some((x) => x.right > l && x.left < r && x.bottom > t && x.top < b)) return false;
    return !doc.wires.some((w) => w.points.some((a, i) => {
      const c = w.points[i + 1] ?? a;
      return Math.max(a.x, c.x) >= l && Math.min(a.x, c.x) <= r && Math.max(a.y, c.y) >= t && Math.min(a.y, c.y) <= b;
    }));
  };
  for (let dist = 160; dist <= 800; dist += 80) {
    for (const dyOff of [0, -80, 80, -160, 160]) {
      for (const dxOff of [dist, -dist]) {
        const p = snapPoint({ x: near.x + dxOff, y: near.y + dyOff });
        if (isFree(p)) return p;
      }
    }
  }
  const right = Math.max(near.x, ...boxes.map((b) => b.right));
  return snapPoint({ x: right + 160, y: near.y });
}

export interface DmmProbeRequest {
  step: DmmLead;
  target: Point;
  /** Meters to try first (selection, then the one used for the red lead) */
  preferredIds: string[];
  makeId: (prefix: string) => string;
  newLabel: (components: PlacedComponent[]) => string;
}

/** Attaches one test lead. Creates a meter if none is usable. Returns null if nothing could be done. */
export function applyDmmProbe(
  doc: CircuitDocument,
  req: DmmProbeRequest,
): { doc: CircuitDocument; meterId: string } | null {
  const meters = doc.components.filter((c) => c.type === 'dmm');
  const preferred = req.preferredIds
    .map((id) => meters.find((m) => m.id === id))
    .find((m) => m !== undefined && jacksFree(doc, m));
  let meter = preferred ?? meters.find((m) => jacksFree(doc, m));
  let base = doc;
  if (!meter) {
    const spot = freeMeterSpot(doc, req.target);
    meter = {
      id: req.makeId('dmm'),
      type: 'dmm',
      label: req.newLabel(doc.components),
      x: spot.x,
      y: spot.y,
      rotation: 0,
      props: { ...COMPONENT_CATALOG.dmm.defaultProps },
    };
    base = { ...doc, components: [...doc.components, meter] };
  }
  // Clicking the meter's own jack is meaningless
  if (getAllWorldPins(meter, base.customIcs).some((p) => samePt(p, req.target))) return null;

  const old = new Set(findDmmLeads(base, meter, req.step).map((w) => w.id));
  base = { ...base, wires: base.wires.filter((w) => !old.has(w.id)) };
  const jackId = req.step === 'red' ? dmmRedJack(meter) : 'com';
  const points = routeDmmLead(base, meter, jackId, req.target);
  if (!points) return null;
  const wire: WireSegment = { id: req.makeId(LEAD_PREFIX[req.step]), points };
  return { doc: { ...base, wires: [...base.wires, wire] }, meterId: meter.id };
}

/** Re-plugs a tool-created red lead into the jack the selected function needs. */
export function moveDmmRedLeadToJack(doc: CircuitDocument, meterId: string): CircuitDocument | null {
  const meter = doc.components.find((c) => c.id === meterId);
  if (!meter) return null;
  const lead = findDmmLeads(doc, meter, 'red')[0];
  if (!lead) return null;
  const jacks = jackPoints(doc, meter, 'red');
  const first = lead.points[0]!;
  const target = jacks.some((j) => samePt(j, first)) ? lead.points[lead.points.length - 1]! : first;
  const base = { ...doc, wires: doc.wires.filter((w) => w.id !== lead.id) };
  const points = routeDmmLead(base, meter, dmmRedJack(meter), target);
  return points ? { ...base, wires: [...base.wires, { id: lead.id, points }] } : null;
}
