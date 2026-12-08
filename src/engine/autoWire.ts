import { getAllWorldPins, getComponentDef } from './catalog.ts';
import type { PlacedComponent, Point, WireSegment } from './types.ts';

/**
 * Deterministic schematic router used by generated presets and co-simulation tests.
 *
 * Components are stacked in one vertical column (disjoint y bands). Every pin gets a short horizontal stub to a
 * per-net trunk column outside the stack (left-edge pins to the left, right-edge pins to the right); nets that
 * touch both edges are joined by one unique bus row above the stack. Because every net owns its own trunk
 * column and bus row, no wire endpoint or pin ever lands on another net's wire, which is exactly what the
 * netlist compiler's coordinate / T-junction rules would otherwise merge.
 */
export interface NetSpec {
  name: string;
  pins: Array<readonly [compId: string, pinId: string]>;
}

/** Stacks components vertically (centred on x = `centerX`) with `gap` px between their body boxes. */
export function stackComponents(components: PlacedComponent[], centerX = 400, gap = 60, startY = 120): void {
  let y = startY;
  for (const comp of components) {
    const def = getComponentDef(comp);
    comp.x = centerX;
    comp.rotation = 0;
    comp.y = y + def.height / 2;
    // snap to the 20 px grid so every pin lands on a grid point
    comp.y = Math.round(comp.y / 20) * 20;
    y = comp.y + def.height / 2 + gap;
  }
}

export function routeNets(components: PlacedComponent[], nets: NetSpec[], idPrefix = 'w'): WireSegment[] {
  const byId = new Map(components.map((c) => [c.id, c]));
  const world = new Map<string, Point & { side: 'L' | 'R' }>();
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  for (const comp of components) {
    for (const wp of getAllWorldPins(comp)) {
      world.set(`${comp.id}:${wp.pinId}`, { x: wp.x, y: wp.y, side: wp.x < comp.x ? 'L' : 'R' });
      minX = Math.min(minX, wp.x);
      maxX = Math.max(maxX, wp.x);
      minY = Math.min(minY, wp.y);
    }
  }
  const wires: WireSegment[] = [];
  let n = 0;
  const nextId = () => `${idPrefix}${n++}`;

  nets.forEach((net, k) => {
    if (net.pins.length < 2) return;
    const xL = minX - 40 - 20 * k;
    const xR = maxX + 40 + 20 * k;
    const topY = minY - 40 - 20 * k;
    const left: Array<Point> = [];
    const right: Array<Point> = [];
    for (const [cid, pid] of net.pins) {
      if (!byId.has(cid)) throw new Error(`autoWire: unknown component ${cid}`);
      const wp = world.get(`${cid}:${pid}`);
      if (!wp) throw new Error(`autoWire: unknown pin ${cid}:${pid}`);
      const col = wp.side === 'L' ? xL : xR;
      wires.push({ id: nextId(), points: [{ x: wp.x, y: wp.y }, { x: col, y: wp.y }] });
      (wp.side === 'L' ? left : right).push({ x: col, y: wp.y });
    }
    const trunk = (pts: Point[]): { top: Point; bottom: Point } | null => {
      if (pts.length === 0) return null;
      const ys = pts.map((p) => p.y);
      const top = { x: pts[0]!.x, y: Math.min(...ys) };
      const bottom = { x: pts[0]!.x, y: Math.max(...ys) };
      if (top.y !== bottom.y) wires.push({ id: nextId(), points: [top, bottom] });
      return { top, bottom };
    };
    const tl = trunk(left);
    const tr = trunk(right);
    if (tl && tr) {
      wires.push({
        id: nextId(),
        points: [tl.top, { x: tl.top.x, y: topY }, { x: tr.top.x, y: topY }, tr.top],
      });
    }
  });
  return wires;
}
