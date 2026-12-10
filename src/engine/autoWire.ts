import { getAllWorldPins, getComponentDef } from './catalog.ts';
import type { PlacedComponent, Point, WireSegment } from './types.ts';

/**
 * Deterministic schematic router used by generated presets and co-simulation tests.
 *
 * Components are stacked in vertical columns (disjoint y bands inside a column). Every pin gets a short horizontal
 * stub to a per-net trunk column next to its column (left-edge pins to the left, right-edge pins to the right); nets
 * that touch several trunks are joined by one unique bus row above the stack. Because every net owns its own trunk
 * column and bus row, no wire endpoint or pin ever lands on another net's wire, which is exactly what the
 * netlist compiler's coordinate / T-junction rules would otherwise merge.
 *
 * One column is the classic layout. Tall designs are split over several columns automatically (see
 * `AUTO_COLUMN_HEIGHT`), so a big circuit is no longer one long strip that has to be zoomed far out.
 */
export interface NetSpec {
  name: string;
  pins: Array<readonly [compId: string, pinId: string]>;
}

/** A single column taller than this (px) is split into more columns when `columns` is left on auto */
export const AUTO_COLUMN_HEIGHT = 1800;
/** Free width kept between two columns for the nets' trunk wires */
const TRUNK_SLOT = 20;

/**
 * Places components in `columns` vertical columns (centred on x = `centerX`) with `gap` px between their body boxes.
 * With `columns` omitted the count is chosen so no column is much taller than `AUTO_COLUMN_HEIGHT`.
 */
export function stackComponents(
  components: PlacedComponent[],
  centerX = 400,
  gap = 60,
  startY = 120,
  columns?: number,
  netCount = components.length,
): void {
  const defs = components.map((c) => getComponentDef(c));
  const total = defs.reduce((s, d) => s + d.height + gap, 0);
  const cols = Math.max(1, Math.min(columns ?? Math.ceil(total / AUTO_COLUMN_HEIGHT), components.length || 1));
  if (cols === 1) {
    let y = startY;
    components.forEach((comp, i) => {
      comp.x = centerX;
      comp.rotation = 0;
      // snap to the 20 px grid so every pin lands on a grid point
      comp.y = Math.round((y + defs[i]!.height / 2) / 20) * 20;
      y = comp.y + defs[i]!.height / 2 + gap;
    });
    return;
  }

  // Keep the order but cut it into exactly `cols` runs of parts, choosing the cuts that make the column heights
  // as even as possible (least sum of squared heights), so no column is left with one stray part.
  const heights = defs.map((d) => d.height + gap);
  const n = heights.length;
  const prefix = [0];
  for (const h of heights) prefix.push(prefix[prefix.length - 1]! + h);
  const cost: number[][] = Array.from({ length: cols + 1 }, () => new Array<number>(n + 1).fill(Infinity));
  const cut: number[][] = Array.from({ length: cols + 1 }, () => new Array<number>(n + 1).fill(0));
  cost[0]![0] = 0;
  for (let c = 1; c <= cols; c++) {
    for (let i = c; i <= n; i++) {
      for (let j = c - 1; j < i; j++) {
        const run = prefix[i]! - prefix[j]!;
        const v = cost[c - 1]![j]! + run * run;
        if (v < cost[c]![i]!) {
          cost[c]![i] = v;
          cut[c]![i] = j;
        }
      }
    }
  }
  const colOf = new Array<number>(n).fill(0);
  for (let c = cols, i = n; c >= 1; c--) {
    const j = cut[c]![i]!;
    for (let k = j; k < i; k++) colOf[k] = c - 1;
    i = j;
  }
  const col = cols - 1;

  // Column pitch: widest body + two trunk zones (one per side) of room for every net between neighbouring columns.
  const maxWidth = Math.max(...defs.map((d) => d.width));
  const pitch = Math.ceil((maxWidth + 120 + 2 * TRUNK_SLOT * (netCount + 1)) / 20) * 20;
  const usedCols = col + 1;
  const ys = new Array<number>(usedCols).fill(startY);
  components.forEach((comp, i) => {
    const c = colOf[i]!;
    comp.x = Math.round((centerX + (c - (usedCols - 1) / 2) * pitch) / 20) * 20;
    comp.rotation = 0;
    comp.y = Math.round((ys[c]! + defs[i]!.height / 2) / 20) * 20;
    ys[c] = comp.y + defs[i]!.height / 2 + gap;
  });
}

export function routeNets(components: PlacedComponent[], nets: NetSpec[], idPrefix = 'w'): WireSegment[] {
  const byId = new Map(components.map((c) => [c.id, c]));
  const world = new Map<string, Point & { side: 'L' | 'R'; col: number }>();
  const columnXs = [...new Set(components.map((c) => c.x))].sort((a, b) => a - b);
  const colIndex = new Map(columnXs.map((x, i) => [x, i]));
  const lastCol = columnXs.length - 1;
  // x range of the pins of each column
  const colMin = new Array<number>(columnXs.length).fill(Infinity);
  const colMax = new Array<number>(columnXs.length).fill(-Infinity);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  for (const comp of components) {
    const col = colIndex.get(comp.x)!;
    for (const wp of getAllWorldPins(comp)) {
      world.set(`${comp.id}:${wp.pinId}`, { x: wp.x, y: wp.y, side: wp.x < comp.x ? 'L' : 'R', col });
      minX = Math.min(minX, wp.x);
      maxX = Math.max(maxX, wp.x);
      minY = Math.min(minY, wp.y);
      colMin[col] = Math.min(colMin[col]!, wp.x);
      colMax[col] = Math.max(colMax[col]!, wp.x);
    }
  }
  const wires: WireSegment[] = [];
  let n = 0;
  const nextId = () => `${idPrefix}${n++}`;

  /**
   * x of net k's trunk. Outside the stack for the outer sides. Between two columns each side keeps its own zone (the
   * left column's right pins use trunks just right of it, the right column's left pins use trunks just left of it), so a
   * stub of one column can never run across a trunk end of the other column at the same height and merge two nets.
   */
  const trunkX = (side: 'L' | 'R', col: number, k: number): number => {
    if (side === 'L') {
      if (col === 0) return minX - 40 - 20 * k;
      return colMin[col]! - 40 - 20 * k;
    }
    if (col === lastCol) return maxX + 40 + 20 * k;
    return colMax[col]! + 40 + 20 * k;
  };

  nets.forEach((net, k) => {
    if (net.pins.length < 2) return;
    const topY = minY - 40 - 20 * k;
    // pins grouped by the trunk they use; a trunk key is its x position
    const groups = new Map<number, Point[]>();
    for (const [cid, pid] of net.pins) {
      if (!byId.has(cid)) throw new Error(`autoWire: unknown component ${cid}`);
      const wp = world.get(`${cid}:${pid}`);
      if (!wp) throw new Error(`autoWire: unknown pin ${cid}:${pid}`);
      // pins facing the gap between two columns share that gap's trunk
      const gapSide: 'L' | 'R' = wp.side;
      const x = trunkX(gapSide, wp.col, k);
      wires.push({ id: nextId(), points: [{ x: wp.x, y: wp.y }, { x, y: wp.y }] });
      const list = groups.get(x) ?? [];
      list.push({ x, y: wp.y });
      groups.set(x, list);
    }
    const tops: Point[] = [];
    for (const [x, pts] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
      const ys = pts.map((p) => p.y);
      const top = { x, y: Math.min(...ys) };
      const bottom = { x, y: Math.max(...ys) };
      if (top.y !== bottom.y) wires.push({ id: nextId(), points: [top, bottom] });
      tops.push(top);
    }
    if (tops.length === 2) {
      // classic two-trunk net: one wire through the bus row (the original single-column output)
      wires.push({
        id: nextId(),
        points: [tops[0]!, { x: tops[0]!.x, y: topY }, { x: tops[1]!.x, y: topY }, tops[1]!],
      });
    } else if (tops.length > 2) {
      const first = tops[0]!;
      const last = tops[tops.length - 1]!;
      wires.push({ id: nextId(), points: [{ x: first.x, y: topY }, { x: last.x, y: topY }] });
      for (const t of tops) wires.push({ id: nextId(), points: [t, { x: t.x, y: topY }] });
    }
  });
  return wires;
}
