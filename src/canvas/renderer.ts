import { getAllWorldPins, getWorldPinPosition } from '../engine/catalog.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import { isPointOnSegment } from '../engine/netlist.ts';
import {
  GRID_SIZE,
  type CircuitDocument,
  type ComponentTelemetry,
  type FpgaTelemetry,
  type McuTelemetry,
  type PlacedComponent,
  type Point,
  type ProbeChannel,
  type WireSegment,
} from '../engine/types.ts';
import { componentGeometry, drawComponent, formatEng, vertexKey } from './symbols.ts';
import { BACKDROP, drawGlow, MONO, UNPOWERED_INDEX, VOLTAGE_COLORS, voltageIndex, voltageToColor } from './theme.ts';

export { voltageToColor };

export interface SimRenderData {
  nodeVoltages: Float64Array;
  wireCurrents: Float64Array;
  pinToNode: Record<string, number>;
  wireToNode: Record<string, number>;
  junctions: Point[];
  componentTelemetry: Record<string, ComponentTelemetry>;
  mcuStates: Record<string, McuTelemetry>;
  fpgaStates: Record<string, FpgaTelemetry>;
}

export interface ViewportCamera {
  panX: number;
  panY: number;
  zoom: number;
}

export interface InteractionOverlay {
  selectedIds: Set<string>;
  selectedWireIds: Set<string>;
  hoveredComponentId: string | null;
  hoveredWireId: string | null;
  hoveredPin: { compId: string; pinId: string; x: number; y: number } | null;
  draftWirePoints: Point[] | null;
  marqueeRect: { x1: number; y1: number; x2: number; y2: number } | null;
  ghostComponent: PlacedComponent | null;
  ghostCustomIc?: CustomIcDefinition | null;
  hoverReadout: { worldX: number; worldY: number; text: string } | null;
}

interface ThermalParticle {
  active: boolean;
  kind: 'smoke' | 'spark' | 'ring';
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  maxAge: number;
  radius: number;
  color: string;
}

const MAX_THERMAL_PARTICLES = 192;

/**
 * Zero-GC fixed-pool particle emitter for component thermal overload pop shockwaves,
 * glowing embers, and rising smoke plumes at steady 60fps.
 */
export class ThermalParticleSystem {
  private pool: ThermalParticle[];
  private prevOverloaded = new Set<string>();
  private emitAccum = 0;

  constructor() {
    this.pool = Array.from({ length: MAX_THERMAL_PARTICLES }, () => ({
      active: false,
      kind: 'smoke',
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      age: 0,
      maxAge: 1,
      radius: 4,
      color: '#ef4444',
    }));
  }

  private alloc(): ThermalParticle | null {
    for (let i = 0; i < this.pool.length; i++) {
      if (!this.pool[i]!.active) return this.pool[i]!;
    }
    return null;
  }

  private spawnPop(cx: number, cy: number): void {
    const ring = this.alloc();
    if (ring) {
      ring.active = true;
      ring.kind = 'ring';
      ring.x = cx;
      ring.y = cy;
      ring.vx = 0;
      ring.vy = 0;
      ring.age = 0;
      ring.maxAge = 0.45;
      ring.radius = 10;
      ring.color = '#ef4444';
    }
    for (let i = 0; i < 12; i++) {
      const sp = this.alloc();
      if (!sp) break;
      const ang = (Math.PI * 2 * i) / 12 + (Math.random() - 0.5) * 0.35;
      const spd = 45 + Math.random() * 85;
      sp.active = true;
      sp.kind = 'spark';
      sp.x = cx;
      sp.y = cy;
      sp.vx = Math.cos(ang) * spd;
      sp.vy = Math.sin(ang) * spd - 12;
      sp.age = 0;
      sp.maxAge = 0.32 + Math.random() * 0.25;
      sp.radius = 2.0 + Math.random() * 1.8;
      sp.color = i % 2 === 0 ? '#fbbf24' : '#ef4444';
    }
  }

  private spawnSmoke(cx: number, cy: number): void {
    const p = this.alloc();
    if (!p) return;
    p.active = true;
    p.kind = 'smoke';
    p.x = cx + (Math.random() - 0.5) * 18;
    p.y = cy + (Math.random() - 0.5) * 10;
    p.vx = (Math.random() - 0.5) * 16;
    p.vy = -(28 + Math.random() * 26);
    p.age = 0;
    p.maxAge = 0.85 + Math.random() * 0.55;
    p.radius = 5 + Math.random() * 4;
    p.color = Math.random() > 0.28 ? '#64748b' : '#f97316';
  }

  update(
    dtSec: number,
    components: PlacedComponent[],
    telemetry?: Record<string, ComponentTelemetry>,
  ): void {
    const dt = Math.min(0.05, Math.max(0.001, dtSec));

    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i]!;
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        continue;
      }
      if (p.kind === 'ring') {
        p.radius += 115 * dt;
      } else if (p.kind === 'spark') {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 120 * dt;
        p.vx *= 0.96;
      } else {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.radius += 12 * dt;
      }
    }

    const currentOverloaded = new Set<string>();
    this.emitAccum += dt;
    const shouldEmitSteady = this.emitAccum >= 0.065;
    if (shouldEmitSteady) this.emitAccum %= 0.065;

    for (const comp of components) {
      if (telemetry?.[comp.id]?.overloaded) {
        currentOverloaded.add(comp.id);
        if (!this.prevOverloaded.has(comp.id)) {
          this.spawnPop(comp.x, comp.y);
          this.spawnSmoke(comp.x, comp.y);
        } else if (shouldEmitSteady) {
          this.spawnSmoke(comp.x, comp.y);
        }
      }
    }
    this.prevOverloaded = currentOverloaded;
  }

  render(ctx: CanvasRenderingContext2D): void {
    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i]!;
      if (!p.active) continue;
      const t = p.age / p.maxAge;
      const alpha = Math.max(0, 1 - t);
      ctx.save();
      if (p.kind === 'ring') {
        ctx.strokeStyle = p.color;
        ctx.globalAlpha = alpha * 0.85;
        ctx.lineWidth = 2.5 * (1 - t * 0.6);
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.kind === 'spark') {
        ctx.fillStyle = p.color;
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = p.color;
        ctx.globalAlpha = alpha * 0.36;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }
}

// ───────────────────────── static geometry caches ─────────────────────────

interface WireBox { minX: number; minY: number; maxX: number; maxY: number }
const wireBoxes = new WeakMap<WireSegment, WireBox>();

function wireBox(wire: WireSegment): WireBox {
  let box = wireBoxes.get(wire);
  if (!box) {
    box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const p of wire.points) {
      box.minX = Math.min(box.minX, p.x);
      box.minY = Math.min(box.minY, p.y);
      box.maxX = Math.max(box.maxX, p.x);
      box.maxY = Math.max(box.maxY, p.y);
    }
    wireBoxes.set(wire, box);
  }
  return box;
}

interface WireIndex {
  /** vertex key → id of a wire with a vertex there */
  vertices: Map<number, string>;
  junctions: Point[] | null;
}
const wireIndexes = new WeakMap<WireSegment[], WireIndex>();

function wireIndex(wires: WireSegment[]): WireIndex {
  let index = wireIndexes.get(wires);
  if (!index) {
    const vertices = new Map<number, string>();
    for (const w of wires) for (const p of w.points) vertices.set(vertexKey(p.x, p.y), w.id);
    index = { vertices, junctions: null };
    wireIndexes.set(wires, index);
  }
  return index;
}

// ───────────────────────── grid ─────────────────────────

interface GridTile { key: string; pattern: CanvasPattern | null; size: number }
const gridTiles = new WeakMap<CanvasRenderingContext2D, GridTile>();

/** The dot grid is one repeating tile, rebuilt only when the zoom changes. */
function drawGrid(ctx: CanvasRenderingContext2D, width: number, height: number, dpr: number, panX: number, panY: number, zoom: number): void {
  if (zoom < 0.1 || typeof OffscreenCanvas === 'undefined') return;
  const major = GRID_SIZE * 5;
  const period = major * zoom * dpr;
  const size = Math.max(8, Math.min(1024, Math.round(period)));
  const fine = zoom >= 0.45;
  const key = `${size}|${fine}`;
  let tile = gridTiles.get(ctx);
  if (!tile || tile.key !== key) {
    const canvas = new OffscreenCanvas(size, size);
    const g = canvas.getContext('2d');
    if (!g) return;
    const k = size / major;
    const px = Math.max(1, dpr * Math.min(1.5, Math.max(0.8, zoom)));
    // dots sit half a tile in, so none is split across the tile edge
    const at = (i: number): number => ((i * GRID_SIZE + major / 2) % major) * k;
    if (fine) {
      g.strokeStyle = 'rgba(56, 130, 180, 0.09)';
      g.lineWidth = Math.max(1, dpr * 0.6);
      g.beginPath();
      g.moveTo(at(0), 0);
      g.lineTo(at(0), size);
      g.moveTo(0, at(0));
      g.lineTo(size, at(0));
      g.stroke();
      g.fillStyle = 'rgba(148, 163, 184, 0.24)';
      for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) g.fillRect(at(i) - px / 2, at(j) - px / 2, px, px);
    }
    g.fillStyle = 'rgba(34, 211, 238, 0.4)';
    g.fillRect(at(0) - px, at(0) - px, px * 2, px * 2);
    tile = { key, pattern: ctx.createPattern(canvas, 'repeat'), size };
    gridTiles.set(ctx, tile);
  }
  if (!tile.pattern) return;
  const scale = period / tile.size;
  const offX = (((panX * dpr - period / 2) % period) + period) % period;
  const offY = (((panY * dpr - period / 2) % period) + period) % period;
  tile.pattern.setTransform({ a: scale, b: 0, c: 0, d: scale, e: offX, f: offY });
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = tile.pattern;
  ctx.fillRect(0, 0, width * dpr, height * dpr);
  ctx.restore();
}

// ───────────────────────── wires ─────────────────────────

const colorBuckets: WireSegment[][] = Array.from({ length: VOLTAGE_COLORS.length }, () => []);
const usedColors: number[] = [];
const DOT_PERIOD = 18;
/** [dim | bright] × dash phase in whole units, so hundreds of wires cost at most 36 strokes */
const flowBuckets: WireSegment[][] = Array.from({ length: DOT_PERIOD * 2 }, () => []);
const DASH = [3, DOT_PERIOD - 3];
const NO_DASH: number[] = [];

const reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : null;

function trace(ctx: CanvasRenderingContext2D, wire: WireSegment): void {
  const pts = wire.points;
  ctx.moveTo(pts[0]!.x, pts[0]!.y);
  for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k]!.x, pts[k]!.y);
}

/** Static direction marker (used instead of moving dots when the user prefers reduced motion). */
function chevron(ctx: CanvasRenderingContext2D, wire: WireSegment, sign: number): void {
  let best = 0;
  let len = -1;
  for (let k = 0; k < wire.points.length - 1; k++) {
    const l = Math.abs(wire.points[k + 1]!.x - wire.points[k]!.x) + Math.abs(wire.points[k + 1]!.y - wire.points[k]!.y);
    if (l > len) {
      len = l;
      best = k;
    }
  }
  if (len < 14) return;
  const a = wire.points[best]!;
  const b = wire.points[best + 1]!;
  const dx = Math.sign(b.x - a.x) * sign;
  const dy = Math.sign(b.y - a.y) * sign;
  const x = (a.x + b.x) / 2;
  const y = (a.y + b.y) / 2;
  ctx.moveTo(x - dx * 4 - dy * 4, y - dy * 4 - dx * 4);
  ctx.lineTo(x + dx * 2, y + dy * 2);
  ctx.lineTo(x - dx * 4 + dy * 4, y - dy * 4 + dx * 4);
}

function renderWires(
  ctx: CanvasRenderingContext2D,
  wires: WireSegment[],
  sim: SimRenderData | null,
  overlay: InteractionOverlay,
  phases: Map<string, number>,
  zoom: number,
  left: number,
  top: number,
  right: number,
  bottom: number,
): void {
  for (const i of usedColors) colorBuckets[i]!.length = 0;
  usedColors.length = 0;
  for (const b of flowBuckets) b.length = 0;
  const still = Boolean(reducedMotion?.matches);
  const flowing: Array<[WireSegment, number]> = [];

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 0; i < wires.length; i++) {
    const wire = wires[i]!;
    if (wire.points.length < 2) continue;
    const box = wireBox(wire);
    if (box.maxX < left || box.minX > right || box.maxY < top || box.minY > bottom) continue;

    const node = sim?.wireToNode[wire.id];
    const ci = sim ? voltageIndex(node !== undefined ? (sim.nodeVoltages[node] ?? 0) : 0) : UNPOWERED_INDEX;
    const bucket = colorBuckets[ci]!;
    if (bucket.length === 0) usedColors.push(ci);
    bucket.push(wire);

    const selected = overlay.selectedWireIds.has(wire.id);
    if (selected || overlay.hoveredWireId === wire.id) {
      ctx.beginPath();
      trace(ctx, wire);
      ctx.strokeStyle = selected ? 'rgba(34, 211, 238, 0.45)' : 'rgba(226, 232, 240, 0.26)';
      ctx.lineWidth = Math.max(selected ? 9 : 7.5, 4 / zoom);
      ctx.stroke();
    }

    const current = sim?.wireCurrents[i] ?? 0;
    const abs = Math.abs(current);
    if (abs > 2e-5 && zoom >= 0.22) {
      if (still) flowing.push([wire, Math.sign(current)]);
      else {
        const phase = Math.floor((((phases.get(wire.id) ?? 0) % DOT_PERIOD) + DOT_PERIOD) % DOT_PERIOD);
        flowBuckets[(abs > 2e-3 ? DOT_PERIOD : 0) + phase]!.push(wire);
      }
    }
  }

  // soft halo in the net colour, then a crisp core that never gets thinner than a screen pixel or so
  if (sim && zoom >= 0.3) {
    ctx.globalAlpha = 0.18;
    ctx.lineWidth = 7;
    for (const i of usedColors) {
      ctx.beginPath();
      for (const w of colorBuckets[i]!) trace(ctx, w);
      ctx.strokeStyle = VOLTAGE_COLORS[i]!;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  ctx.lineWidth = Math.max(2.3, 1.1 / zoom);
  for (const i of usedColors) {
    ctx.beginPath();
    for (const w of colorBuckets[i]!) trace(ctx, w);
    ctx.strokeStyle = VOLTAGE_COLORS[i]!;
    ctx.stroke();
  }

  ctx.strokeStyle = '#ecfeff';
  if (still) {
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (const [w, sign] of flowing) chevron(ctx, w, sign);
    ctx.stroke();
    return;
  }
  ctx.setLineDash(DASH);
  ctx.lineWidth = 3;
  for (let b = 0; b < flowBuckets.length; b++) {
    const bucket = flowBuckets[b]!;
    if (bucket.length === 0) continue;
    ctx.globalAlpha = b >= DOT_PERIOD ? 0.95 : 0.55;
    ctx.lineDashOffset = -(b % DOT_PERIOD);
    ctx.beginPath();
    for (const w of bucket) trace(ctx, w);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.setLineDash(NO_DASH);
}

export function renderSchematic(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dpr: number,
  camera: ViewportCamera,
  doc: CircuitDocument,
  sim: SimRenderData | null,
  overlay: InteractionOverlay,
  wirePhaseOffsets: Map<string, number>,
  timeSec: number,
  thermalFx?: ThermalParticleSystem,
): void {
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = BACKDROP;
  ctx.fillRect(0, 0, width, height);

  // whole device pixels keep straight lines crisp while panning
  const panX = Math.round(camera.panX * dpr) / dpr;
  const panY = Math.round(camera.panY * dpr) / dpr;
  const zoom = camera.zoom;
  drawGrid(ctx, width, height, dpr, panX, panY, zoom);
  ctx.translate(panX, panY);
  ctx.scale(zoom, zoom);

  // visible world rectangle, with room for labels and glows
  const left = -panX / zoom - 60;
  const top = -panY / zoom - 60;
  const right = (width - panX) / zoom + 60;
  const bottom = (height - panY) / zoom + 60;

  renderWires(ctx, doc.wires, sim, overlay, wirePhaseOffsets, zoom, left, top, right, bottom);

  // junction solder dots (from the simulation netlist, or from the wire geometry when stopped)
  const index = wireIndex(doc.wires);
  const junctions = sim?.junctions ?? (index.junctions ??= computeWireJunctions(doc.wires));
  for (const j of junctions) {
    if (j.x < left || j.x > right || j.y < top || j.y > bottom) continue;
    const wireId = index.vertices.get(vertexKey(j.x, j.y));
    const node = sim && wireId !== undefined ? sim.wireToNode[wireId] : undefined;
    ctx.fillStyle = sim ? voltageToColor(node !== undefined ? (sim.nodeVoltages[node] ?? 0) : 0) : '#7c8da8';
    ctx.strokeStyle = BACKDROP;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(j.x, j.y, 4.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  for (const comp of doc.components) {
    const customIc = comp.type === 'custom_ic' ? doc.customIcs?.[String(comp.props.customIcId ?? '')] : undefined;
    const geo = componentGeometry(comp, customIc);
    if (geo.right < left || geo.left > right || geo.bottom < top || geo.top > bottom) continue;
    const tel = sim?.componentTelemetry[comp.id];
    if (tel?.overloaded) {
      const pulse = reducedMotion?.matches ? 0.8 : 0.65 + 0.35 * Math.sin(timeSec * 10);
      const w = geo.right - geo.left;
      const h = geo.bottom - geo.top;
      drawGlow(ctx, comp.x, comp.y, Math.max(w, h) * 0.75, '#ef4444', 0.6 * pulse);
      ctx.strokeStyle = '#ef4444';
      ctx.globalAlpha = 0.65 * pulse;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(geo.left - 6, geo.top - 6, w + 12, h + 12, 10);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    drawComponent({
      ctx,
      comp,
      selected: overlay.selectedIds.has(comp.id),
      hovered: overlay.hoveredComponentId === comp.id,
      telemetry: tel,
      mcu: sim?.mcuStates[comp.id],
      fpga: sim?.fpgaStates[comp.id],
      customIc,
      nodeVoltages: sim?.nodeVoltages,
      pinToNode: sim?.pinToNode,
      wired: index.vertices,
      zoom,
      timeSec,
    });
  }

  if (!reducedMotion?.matches) thermalFx?.render(ctx);

  // Render ghost component during placement mode
  if (overlay.ghostComponent) {
    ctx.save();
    ctx.globalAlpha = 0.6;
    drawComponent({
      ctx,
      comp: overlay.ghostComponent,
      selected: false,
      hovered: false,
      customIc: overlay.ghostCustomIc ?? undefined,
      zoom,
      timeSec,
    });
    ctx.restore();
  }

  renderProbeBadges(ctx, doc.probes, doc);

  if (overlay.hoveredPin) {
    const { x, y } = overlay.hoveredPin;
    drawGlow(ctx, x, y, 16, '#22d3ee', 0.8);
    ctx.strokeStyle = '#67e8f9';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.stroke();
  }

  if (overlay.draftWirePoints && overlay.draftWirePoints.length >= 2) {
    ctx.save();
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = Math.max(2.2, 1.2 / zoom);
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(overlay.draftWirePoints[0]!.x, overlay.draftWirePoints[0]!.y);
    for (let k = 1; k < overlay.draftWirePoints.length; k++) {
      ctx.lineTo(overlay.draftWirePoints[k]!.x, overlay.draftWirePoints[k]!.y);
    }
    ctx.stroke();
    ctx.restore();
  }

  if (overlay.marqueeRect) {
    const r = overlay.marqueeRect;
    const rx = Math.min(r.x1, r.x2);
    const ry = Math.min(r.y1, r.y2);
    const rw = Math.abs(r.x2 - r.x1);
    const rh = Math.abs(r.y2 - r.y1);
    ctx.fillStyle = 'rgba(34, 211, 238, 0.08)';
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 1 / zoom;
    ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeRect(rx, ry, rw, rh);
  }

  if (overlay.hoverReadout) {
    const { worldX, worldY, text } = overlay.hoverReadout;
    ctx.save();
    ctx.translate(worldX, worldY - 18 / zoom);
    ctx.scale(1 / zoom, 1 / zoom);
    ctx.font = `600 11px ${MONO}`;
    const padX = 8;
    const textW = ctx.measureText(text).width;
    ctx.fillStyle = 'rgba(9, 14, 26, 0.94)';
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(-textW / 2 - padX, -22, textW + padX * 2, 22, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#e2e8f0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 0, -11);
    ctx.restore();
  }

  ctx.restore();
}

function computeWireJunctions(wires: WireSegment[]): Point[] {
  const degree = new Map<number, { pt: Point; count: number }>();
  for (const wire of wires) {
    for (let s = 0; s < wire.points.length - 1; s++) {
      const a = wire.points[s]!;
      const b = wire.points[s + 1]!;
      if (a.x === b.x && a.y === b.y) continue;
      for (const pt of [a, b]) {
        const k = vertexKey(pt.x, pt.y);
        const rec = degree.get(k);
        if (rec) rec.count++;
        else degree.set(k, { pt, count: 1 });
      }
    }
  }
  const map = new Map<number, Point>();
  for (const [k, rec] of degree) if (rec.count >= 3) map.set(k, rec.pt);
  for (const wire of wires) {
    if (wire.points.length < 2) continue;
    for (const ep of [wire.points[0]!, wire.points[wire.points.length - 1]!]) {
      for (const other of wires) {
        if (other === wire) continue;
        const box = wireBox(other);
        if (ep.x < box.minX || ep.x > box.maxX || ep.y < box.minY || ep.y > box.maxY) continue;
        for (let s = 0; s < other.points.length - 1; s++) {
          const a = other.points[s]!;
          const b = other.points[s + 1]!;
          const atEnd = (ep.x === a.x && ep.y === a.y) || (ep.x === b.x && ep.y === b.y);
          if (!atEnd && isPointOnSegment(ep, a, b)) map.set(vertexKey(ep.x, ep.y), { x: ep.x, y: ep.y });
        }
      }
    }
  }
  return Array.from(map.values());
}

function renderProbeBadges(
  ctx: CanvasRenderingContext2D,
  probes: ProbeChannel[],
  doc: CircuitDocument,
): void {
  for (const probe of probes) {
    if (!probe.enabled || !probe.targetKey) continue;
    let pt: Point | null = null;
    if (probe.targetKey.startsWith('wire:')) {
      const wId = probe.targetKey.slice(5);
      const wire = doc.wires.find((w) => w.id === wId);
      if (wire && wire.points.length >= 2) {
        const p0 = wire.points[0]!;
        const p1 = wire.points[1]!;
        pt = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
      }
    } else {
      const sep = probe.targetKey.indexOf(':');
      if (sep > 0) {
        const compId = probe.targetKey.slice(0, sep);
        const pinId = probe.targetKey.slice(sep + 1);
        const comp = doc.components.find((c) => c.id === compId);
        if (comp) {
          pt = getWorldPinPosition(comp, pinId, doc.customIcs);
        }
      }
    }

    if (!pt) continue;
    ctx.save();
    ctx.fillStyle = probe.color;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#060911';
    ctx.strokeStyle = probe.color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(pt.x + 6, pt.y - 18, 30, 15, 4);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = probe.color;
    ctx.font = `bold 9px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(probe.id.toUpperCase(), pt.x + 21, pt.y - 10);
    ctx.restore();
  }
}

export function buildPinTelemetryText(
  comp: PlacedComponent,
  pinId: string,
  sim: SimRenderData,
  customIcs?: Record<string, CustomIcDefinition>,
): string {
  const node = sim.pinToNode[`${comp.id}:${pinId}`];
  const v = node !== undefined ? (sim.nodeVoltages[node] ?? 0) : 0;
  const pins = getAllWorldPins(comp, customIcs);
  const pinIdx = pins.findIndex((p) => p.pinId === pinId);
  const current = pinIdx >= 0 ? (sim.componentTelemetry[comp.id]?.pinCurrents[pinIdx] ?? 0) : 0;
  return `${comp.label}.${pinId.toUpperCase()}  ${v.toFixed(2)}V  ${formatEng(current, 'A')}`;
}
