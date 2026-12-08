import { getAllWorldPins, getComponentDef, getWorldPinPosition } from '../engine/catalog.ts';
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
import { drawComponent, formatEng } from './symbols.ts';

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

function lerpRgb(a: [number, number, number], b: [number, number, number], t: number): string {
  const c = Math.max(0, Math.min(1, t));
  const r = Math.round(a[0] + (b[0] - a[0]) * c);
  const g = Math.round(a[1] + (b[1] - a[1]) * c);
  const bl = Math.round(a[2] + (b[2] - a[2]) * c);
  return `rgb(${r}, ${g}, ${bl})`;
}

const C_NEG: [number, number, number] = [168, 85, 247];   // #a855f7 negative rail violet
const C_BLUE: [number, number, number] = [59, 130, 246];  // #3b82f6 0V blue
const C_CYAN: [number, number, number] = [0, 240, 255];   // #00f0ff 3.3V cyan
const C_AMBER: [number, number, number] = [245, 158, 11]; // #f59e0b 5.0V amber
const C_RED: [number, number, number] = [239, 68, 68];    // #ef4444 >=9V hot red

export function voltageToColor(v: number): string {
  if (!Number.isFinite(v)) return '#475569';
  if (v < -0.15) return lerpRgb(C_BLUE, C_NEG, Math.min(1, Math.abs(v) / 5.0));
  if (v <= 3.3) return lerpRgb(C_BLUE, C_CYAN, Math.max(0, v) / 3.3);
  if (v <= 5.0) return lerpRgb(C_CYAN, C_AMBER, (v - 3.3) / 1.7);
  return lerpRgb(C_AMBER, C_RED, Math.min(1, (v - 5.0) / 4.0));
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

  // Pitch-Black / Deep-Slate Backdrop (#05080f)
  ctx.fillStyle = '#05080f';
  ctx.fillRect(0, 0, width, height);

  // Apply camera transform
  ctx.translate(camera.panX, camera.panY);
  ctx.scale(camera.zoom, camera.zoom);

  // Compute visible world bounds for efficient grid culling
  const minWX = -camera.panX / camera.zoom;
  const minWY = -camera.panY / camera.zoom;
  const maxWX = (width - camera.panX) / camera.zoom;
  const maxWY = (height - camera.panY) / camera.zoom;

  // Subtle glowing multi-scale engineering dot grid
  if (camera.zoom >= 0.45) {
    const startX = Math.floor(minWX / GRID_SIZE) * GRID_SIZE;
    const startY = Math.floor(minWY / GRID_SIZE) * GRID_SIZE;
    const majorStep = GRID_SIZE * 5;
    for (let x = startX; x <= maxWX; x += GRID_SIZE) {
      for (let y = startY; y <= maxWY; y += GRID_SIZE) {
        const isMajor = x % majorStep === 0 && y % majorStep === 0;
        if (isMajor) {
          ctx.fillStyle = 'rgba(0, 240, 255, 0.10)';
          ctx.fillRect(x - 3, y - 3, 6, 6);
          ctx.fillStyle = 'rgba(0, 240, 255, 0.34)';
          ctx.fillRect(x - 1, y - 1, 2, 2);
        } else {
          ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
          ctx.fillRect(x - 0.65, y - 0.65, 1.3, 1.3);
        }
      }
    }
  } else {
    const major = GRID_SIZE * 5;
    const startX = Math.floor(minWX / major) * major;
    const startY = Math.floor(minWY / major) * major;
    ctx.fillStyle = 'rgba(0, 240, 255, 0.24)';
    for (let x = startX; x <= maxWX; x += major) {
      for (let y = startY; y <= maxWY; y += major) {
        ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
      }
    }
  }

  // Render wires with real MNA voltage colors and animated current pulses
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (let i = 0; i < doc.wires.length; i++) {
    const wire = doc.wires[i]!;
    if (wire.points.length < 2) continue;

    const node = sim?.wireToNode[wire.id];
    const voltage = node !== undefined ? (sim?.nodeVoltages[node] ?? 0) : 0;
    const current = sim?.wireCurrents[i] ?? 0;
    const absI = Math.abs(current);

    const isSelected = overlay.selectedWireIds.has(wire.id);
    const isHovered = overlay.hoveredWireId === wire.id;
    const baseColor = sim ? voltageToColor(voltage) : '#475569';

    ctx.beginPath();
    ctx.moveTo(wire.points[0]!.x, wire.points[0]!.y);
    for (let k = 1; k < wire.points.length; k++) {
      ctx.lineTo(wire.points[k]!.x, wire.points[k]!.y);
    }

    if (isSelected || isHovered || sim) {
      ctx.save();
      ctx.strokeStyle = isSelected
        ? 'rgba(0, 240, 255, 0.36)'
        : isHovered
          ? 'rgba(255, 255, 255, 0.24)'
          : baseColor;
      ctx.globalAlpha = isSelected || isHovered ? 1 : 0.22;
      ctx.lineWidth = isSelected ? 7.5 : 6;
      ctx.stroke();
      ctx.restore();
    }

    ctx.strokeStyle = baseColor;
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // Animated neon current pulses moving in true signed MNA current direction
    if (absI > 2e-5) {
      const phase = wirePhaseOffsets.get(wire.id) ?? 0;
      ctx.save();
      ctx.strokeStyle = '#e0f2fe';
      ctx.globalAlpha = Math.min(0.95, 0.38 + Math.log10(1 + absI * 2000) * 0.35);
      ctx.lineWidth = 2.8;
      ctx.setLineDash([5, 13]);
      ctx.lineDashOffset = -phase;
      ctx.stroke();
      ctx.restore();
    }
  }

  // Render automatic junction solder dots (from simulation netlist or direct wire geometry)
  const junctions = sim?.junctions ?? computeWireJunctions(doc.wires);
  for (const j of junctions) {
    const jNode = sim ? findNodeAtPoint(j, doc, sim) : undefined;
    const v = sim && jNode !== undefined ? (sim.nodeVoltages[jNode] ?? 0) : 0;
    ctx.fillStyle = sim ? voltageToColor(v) : '#00f0ff';
    ctx.beginPath();
    ctx.arc(j.x, j.y, 4.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Render components + glowing red thermal overload aura when P > maxPower
  for (const comp of doc.components) {
    const tel = sim?.componentTelemetry[comp.id];
    const compCustomIc =
      comp.type === 'custom_ic'
        ? doc.customIcs?.[String(comp.props.customIcId ?? '')]
        : undefined;
    if (tel?.overloaded) {
      const def = getComponentDef(comp, doc.customIcs);
      const pulse = 0.65 + 0.35 * Math.sin(timeSec * 10);
      const auraR = Math.max(def.width, def.height) * 0.65;
      ctx.save();
      const grad = ctx.createRadialGradient(comp.x, comp.y, 6, comp.x, comp.y, auraR);
      grad.addColorStop(0, `rgba(239, 68, 68, ${0.42 * pulse})`);
      grad.addColorStop(0.6, `rgba(249, 115, 22, ${0.2 * pulse})`);
      grad.addColorStop(1, 'rgba(239, 68, 68, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(comp.x, comp.y, auraR, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(239, 68, 68, ${0.65 * pulse})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(
        comp.x - def.width / 2 - 6,
        comp.y - def.height / 2 - 6,
        def.width + 12,
        def.height + 12,
        10,
      );
      ctx.stroke();
      ctx.restore();
    }

    drawComponent({
      ctx,
      comp,
      selected: overlay.selectedIds.has(comp.id),
      hovered: overlay.hoveredComponentId === comp.id,
      telemetry: tel,
      mcu: sim?.mcuStates[comp.id],
      fpga: sim?.fpgaStates[comp.id],
      customIc: compCustomIc,
      nodeVoltages: sim?.nodeVoltages,
      pinToNode: sim?.pinToNode,
      zoom: camera.zoom,
      timeSec,
    });
  }

  // Render pooled thermal overload shockwave rings, smoke puffs, and ember sparks
  thermalFx?.render(ctx);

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
      zoom: camera.zoom,
      timeSec,
    });
    ctx.restore();
  }

  // Render oscilloscope probe markers pinned onto schematic targets
  renderProbeBadges(ctx, doc.probes, doc);

  // Render hovered pin snap ring
  if (overlay.hoveredPin) {
    ctx.save();
    ctx.strokeStyle = '#00f0ff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(overlay.hoveredPin.x, overlay.hoveredPin.y, 7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Render active rubber-band wire preview
  if (overlay.draftWirePoints && overlay.draftWirePoints.length >= 2) {
    ctx.save();
    ctx.strokeStyle = '#00f0ff';
    ctx.lineWidth = 2.2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(overlay.draftWirePoints[0]!.x, overlay.draftWirePoints[0]!.y);
    for (let k = 1; k < overlay.draftWirePoints.length; k++) {
      ctx.lineTo(overlay.draftWirePoints[k]!.x, overlay.draftWirePoints[k]!.y);
    }
    ctx.stroke();
    ctx.restore();
  }

  // Render Shift-drag selection marquee
  if (overlay.marqueeRect) {
    const r = overlay.marqueeRect;
    const rx = Math.min(r.x1, r.x2);
    const ry = Math.min(r.y1, r.y2);
    const rw = Math.abs(r.x2 - r.x1);
    const rh = Math.abs(r.y2 - r.y1);
    ctx.save();
    ctx.fillStyle = 'rgba(0, 240, 255, 0.08)';
    ctx.strokeStyle = '#00f0ff';
    ctx.lineWidth = 1 / camera.zoom;
    ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.restore();
  }

  // Render live probe hover tooltip in world/screen-scaled coords
  if (overlay.hoverReadout) {
    const { worldX, worldY, text } = overlay.hoverReadout;
    ctx.save();
    ctx.translate(worldX, worldY - 18 / camera.zoom);
    ctx.scale(1 / camera.zoom, 1 / camera.zoom);
    ctx.font = '600 11px ui-monospace, monospace';
    const padX = 8;
    const textW = ctx.measureText(text).width;
    ctx.fillStyle = 'rgba(9, 14, 26, 0.92)';
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(-textW / 2 - padX, -22, textW + padX * 2, 22, 5);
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
  const map = new Map<string, Point>();
  const degree = new Map<string, { pt: Point; count: number }>();
  for (const wire of wires) {
    for (let s = 0; s < wire.points.length - 1; s++) {
      const a = wire.points[s]!;
      const b = wire.points[s + 1]!;
      if (a.x === b.x && a.y === b.y) continue;
      for (const pt of [a, b]) {
        const k = `${Math.round(pt.x)},${Math.round(pt.y)}`;
        const rec = degree.get(k);
        if (rec) rec.count++;
        else degree.set(k, { pt, count: 1 });
      }
    }
  }
  for (const [k, rec] of degree) {
    if (rec.count >= 3) map.set(k, rec.pt);
  }
  for (let w = 0; w < wires.length; w++) {
    const wire = wires[w]!;
    if (wire.points.length < 2) continue;
    for (const ep of [wire.points[0]!, wire.points[wire.points.length - 1]!]) {
      for (let w2 = 0; w2 < wires.length; w2++) {
        if (w2 === w) continue;
        const other = wires[w2]!;
        for (let s = 0; s < other.points.length - 1; s++) {
          const a = other.points[s]!;
          const b = other.points[s + 1]!;
          const atEnd = (ep.x === a.x && ep.y === a.y) || (ep.x === b.x && ep.y === b.y);
          if (!atEnd && isPointOnSegment(ep, a, b)) {
            map.set(`${Math.round(ep.x)},${Math.round(ep.y)}`, { x: ep.x, y: ep.y });
          }
        }
      }
    }
  }
  return Array.from(map.values());
}

function findNodeAtPoint(pt: Point, doc: CircuitDocument, sim: SimRenderData): number | undefined {
  for (const w of doc.wires) {
    for (const wp of w.points) {
      if (Math.abs(wp.x - pt.x) < 1 && Math.abs(wp.y - pt.y) < 1) {
        return sim.wireToNode[w.id];
      }
    }
  }
  return undefined;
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
    ctx.font = 'bold 9px ui-monospace, monospace';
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
