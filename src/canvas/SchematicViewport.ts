import { COMPONENT_CATALOG, getAllWorldPins, getComponentDef } from '../engine/catalog.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import type {
  CircuitDocument,
  ComponentType,
  PlacedComponent,
  Point,
  WireSegment,
} from '../engine/types.ts';
import { pickDmmTarget } from './dmmProbe.ts';
import {
  buildPinTelemetryText,
  renderSchematic,
  ThermalParticleSystem,
  type InteractionOverlay,
  type SimRenderData,
  type ViewportCamera,
} from './renderer.ts';
import {
  getComponentBounds,
  hitTestComponent,
  hitTestPin,
  hitTestWire,
  routeOrthogonalWire,
  simplifyPolyline,
  snapPoint,
} from './router.ts';
import { formatEng } from './symbols.ts';

export type ViewportTool = 'select' | 'pan' | 'wire' | 'probe' | 'place' | 'dmm';

export interface ViewportCallbacks {
  getDocument: () => CircuitDocument;
  getSimData: () => SimRenderData | null;
  getTool: () => ViewportTool;
  getPlacingType: () => ComponentType | null;
  getPlacingCustomIc?: () => CustomIcDefinition | null;
  getSelectedIds: () => Set<string>;
  getSelectedWireIds: () => Set<string>;
  getActiveProbeIndex: () => number;
  onSelect: (compIds: string[], wireIds: string[]) => void;
  onAddComponent: (type: ComponentType, x: number, y: number, rotation: 0 | 90 | 180 | 270) => void;
  onMoveComponents: (moves: Array<{ id: string; x: number; y: number }>, commitHistory: boolean) => void;
  onAddWire: (points: Point[]) => void;
  onToggleInteractiveProp: (compId: string, key: string, value: boolean | number) => void;
  onAttachProbe: (channelIdx: number, targetKey: string) => void;
  onCancelTool: () => void;
  onDmmProbe: (target: Point) => void;
  onFpsUpdate?: (fps: number) => void;
}

/**
 * Pure TypeScript 60fps HTML5 Canvas 2D schematic controller.
 * Completely decoupled from React state churn: reads latest doc & sim refs inside rAF.
 */
/** Smallest zoom: low enough that a very tall design (a 160-pin FPGA board and its neighbours) still fits the window */
const MIN_ZOOM = 0.05;

export class SchematicViewport {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private cb: ViewportCallbacks;

  private camera: ViewportCamera = { panX: 180, panY: 110, zoom: 1.0 };
  private width = 800;
  private height = 600;
  private dpr = 1;

  private rafId: number | null = null;
  private pausedForVisibility = false;
  /** Paused by the host (e.g. while the 3D view is showing) — independent of tab/content visibility. */
  private pausedExternally = false;
  private lastFrameTime = performance.now();
  private fpsFrames = 0;
  private fpsLastSample = performance.now();
  private wirePhaseOffsets = new Map<string, number>();
  private thermalFx = new ThermalParticleSystem();

  // Pointer & keyboard interaction state
  private spaceHeld = false;
  private placeRotation: 0 | 90 | 180 | 270 = 0;
  private lastWorldCursor: Point = { x: 0, y: 0 };
  private dragMode:
    | null
    | { kind: 'pan'; startSX: number; startSY: number; origPanX: number; origPanY: number }
    | { kind: 'marquee'; startWorld: Point }
    | {
        kind: 'move';
        startSnapped: Point;
        origPositions: Map<string, Point>;
        moved: boolean;
      }
    | { kind: 'pot'; compId: string }
    | { kind: 'pushbutton'; compId: string } = null;

  /** Fingers on the canvas; two of them pinch-zoom and pan */
  private touches = new Map<number, Point>();
  private pinching = false;
  /** A part placed by touch waits for the finger to lift, so a pinch never drops one */
  private pendingTouchPlace: Point | null = null;
  private draftBeforeTouch: { points: Point[]; preferHorizontal: boolean } | null = null;

  private draftWire: { points: Point[]; preferHorizontal: boolean } | null = null;
  private marqueeRect: { x1: number; y1: number; x2: number; y2: number } | null = null;
  private hoveredCompId: string | null = null;
  private hoveredWireId: string | null = null;
  private hoveredPin: { compId: string; pinId: string; x: number; y: number } | null = null;
  private hoverReadout: { worldX: number; worldY: number; text: string } | null = null;

  private resizeObserver: ResizeObserver;
  /** True while the camera is where fitToScreen put it; panning, zooming or editing hands it to the user */
  private autoFit = false;
  private refitPending = false;

  constructor(canvas: HTMLCanvasElement, callbacks: ViewportCallbacks) {
    this.canvas = canvas;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Could not initialize 2D canvas context');
    this.ctx = context;
    this.cb = callbacks;

    this.resizeObserver = new ResizeObserver((entries) => {
      if (entries.some((e) => e.target === canvas)) this.handleResize();
      this.refitIfHidden();
    });
    this.resizeObserver.observe(canvas);
    // panels and docks opening shrink the free board, not the canvas itself
    for (const el of canvas.ownerDocument.querySelectorAll('[data-canvas-aperture], [data-canvas-free]')) {
      this.resizeObserver.observe(el);
    }
    this.handleResize();

    this.attachEvents();
    this.startLoop();
  }

  destroy(): void {
    this.stopLoop();
    this.resizeObserver.disconnect();
    this.detachEvents();
  }

  private handleResize(): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = Math.round(rect.width * this.dpr);
    this.canvas.height = Math.round(rect.height * this.dpr);
  }

  private screenToWorld(clientX: number, clientY: number): Point {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: (sx - this.camera.panX) / this.camera.zoom,
      y: (sy - this.camera.panY) / this.camera.zoom,
    };
  }

  public zoomBy(factor: number, screenCenter?: Point): void {
    const cx = screenCenter ? screenCenter.x : this.width / 2;
    const cy = screenCenter ? screenCenter.y : this.height / 2;
    const nextZoom = Math.max(MIN_ZOOM, Math.min(3.5, this.camera.zoom * factor));
    const scale = nextZoom / this.camera.zoom;
    this.camera.panX = cx - (cx - this.camera.panX) * scale;
    this.camera.panY = cy - (cy - this.camera.panY) * scale;
    this.camera.zoom = nextZoom;
    this.autoFit = false;
  }

  /** World rectangle around everything drawn, or null for an empty board */
  private contentBounds(): { minX: number; minY: number; maxX: number; maxY: number } | null {
    const doc = this.cb.getDocument();
    if (doc.components.length === 0 && doc.wires.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const c of doc.components) {
      const b = getComponentBounds(c, doc.customIcs);
      minX = Math.min(minX, b.left);
      minY = Math.min(minY, b.top);
      maxX = Math.max(maxX, b.right);
      maxY = Math.max(maxY, b.bottom);
    }
    for (const w of doc.wires) {
      for (const p of w.points) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
    }
    return { minX, minY, maxX, maxY };
  }

  /** Re-fits only if the user has not moved the view and the circuit no longer shows completely */
  private refitIfHidden(): void {
    if (!this.autoFit) return;
    // never move the board under a pressed pointer or a half-drawn wire
    if (this.dragMode || this.draftWire) {
      this.refitPending = true;
      return;
    }
    this.refitPending = false;
    const b = this.contentBounds();
    if (!b) return;
    const view = this.visibleArea();
    const { panX, panY, zoom } = this.camera;
    const hidden =
      b.minX * zoom + panX < view.x - 4 ||
      b.minY * zoom + panY < view.y - 4 ||
      b.maxX * zoom + panX > view.x + view.width + 4 ||
      b.maxY * zoom + panY > view.y + view.height + 4;
    if (hidden) this.fitToScreen();
  }

  public fitToScreen(): void {
    this.autoFit = true;
    const bounds = this.contentBounds();
    if (!bounds) {
      this.camera = { panX: this.width * 0.35, panY: this.height * 0.35, zoom: 1 };
      return;
    }
    const { minX, minY, maxX, maxY } = bounds;
    const pad = 50;
    const bw = Math.max(120, maxX - minX + pad * 2);
    const bh = Math.max(120, maxY - minY + pad * 2);
    // centre in the part of the board that is not covered by the floating panels
    const view = this.visibleArea();
    const zoom = Math.max(MIN_ZOOM, Math.min(1.35, Math.min(view.width / bw, view.height / bh)));
    this.camera.zoom = zoom;
    this.camera.panX = view.x + (view.width - (minX + maxX) * zoom) / 2;
    this.camera.panY = view.y + (view.height - (minY + maxY) * zoom) / 2;
  }

  /** Canvas rectangle left free by the panels: the empty spacer between the drawing tools and the hint row */
  private visibleArea(): { x: number; y: number; width: number; height: number } {
    const own = this.canvas.getBoundingClientRect();
    const free = this.canvas.ownerDocument.querySelector('[data-canvas-free]')?.getBoundingClientRect();
    // too small to be useful (short window with the dock open): keep the whole canvas
    if (!free || free.width < 200 || free.height < 100) return { x: 0, y: 0, width: this.width, height: this.height };
    return { x: free.left - own.left, y: free.top - own.top, width: free.width, height: free.height };
  }

  public getCamera(): ViewportCamera {
    return { ...this.camera };
  }

  public setCamera(cam: ViewportCamera): void {
    this.camera = {
      panX: cam.panX,
      panY: cam.panY,
      zoom: Math.max(MIN_ZOOM, Math.min(3.5, cam.zoom)),
    };
    this.autoFit = false;
  }

  public rotatePlacement(): void {
    this.placeRotation = ((this.placeRotation + 90) % 360) as 0 | 90 | 180 | 270;
  }

  private onPointerDown = (e: PointerEvent) => {
    this.canvas.focus();
    if (e.pointerType === 'touch') {
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touches.size > 1) {
        this.startPinch();
        return;
      }
      this.draftBeforeTouch = this.draftWire;
    }
    const doc = this.cb.getDocument();
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const world = this.screenToWorld(e.clientX, e.clientY);
    this.lastWorldCursor = world;

    // Right click cancels draft wire or placement
    if (e.button === 2) {
      if (this.draftWire) {
        this.draftWire = null;
      } else {
        this.cb.onCancelTool();
      }
      return;
    }

    // Middle click, Space+Left click, or Pan tool -> Infinite Pan
    const tool = this.cb.getTool();
    if (e.button === 1 || (e.button === 0 && (this.spaceHeld || tool === 'pan'))) {
      this.canvas.setPointerCapture(e.pointerId);
      this.autoFit = false;
      this.dragMode = {
        kind: 'pan',
        startSX: sx,
        startSY: sy,
        origPanX: this.camera.panX,
        origPanY: this.camera.panY,
      };
      return;
    }

    if (e.button !== 0) return;

    const placingType = this.cb.getPlacingType();

    // Place mode
    if (tool === 'place' && placingType) {
      const snapped = snapPoint(world);
      this.autoFit = false;
      if (e.pointerType === 'touch') this.pendingTouchPlace = snapped;
      else this.cb.onAddComponent(placingType, snapped.x, snapped.y, this.placeRotation);
      return;
    }

    // Multimeter test leads: red first, then black
    if (tool === 'dmm') {
      const target = pickDmmTarget(world, doc);
      if (target) this.cb.onDmmProbe(target);
      return;
    }

    // Probe mode
    if (tool === 'probe') {
      const chIdx = this.cb.getActiveProbeIndex();
      const pinHit = hitTestPin(world, doc.components, 13, doc.customIcs);
      if (pinHit) {
        this.cb.onAttachProbe(chIdx, `${pinHit.component.id}:${pinHit.pinId}`);
        return;
      }
      const wireHit = hitTestWire(world, doc.wires);
      if (wireHit) {
        this.cb.onAttachProbe(chIdx, `wire:${wireHit.wire.id}`);
        return;
      }
      return;
    }

    // Wire mode (or clicking a pin in select mode!)
    const pinHit = hitTestPin(world, doc.components, 13, doc.customIcs);
    const wireHit = hitTestWire(world, doc.wires);

    if (this.draftWire) {
      const targetPt = pinHit
        ? { x: pinHit.x, y: pinHit.y }
        : wireHit
          ? wireHit.snappedPoint
          : snapPoint(world);
      const last = this.draftWire.points[this.draftWire.points.length - 1]!;
      const seg = routeOrthogonalWire(last, targetPt, this.draftWire.preferHorizontal, doc.components, doc.customIcs);
      const combined = simplifyPolyline([...this.draftWire.points, ...seg.slice(1)]);

      if (pinHit || wireHit) {
        this.autoFit = false;
        if (combined.length >= 2) this.cb.onAddWire(combined);
        this.draftWire = null;
      } else {
        this.draftWire = { points: combined, preferHorizontal: !this.draftWire.preferHorizontal };
      }
      return;
    }

    if (pinHit) {
      this.draftWire = {
        points: [{ x: pinHit.x, y: pinHit.y }],
        preferHorizontal: true,
      };
      return;
    }

    if (tool === 'wire') {
      const startPt = wireHit ? wireHit.snappedPoint : snapPoint(world);
      this.draftWire = { points: [startPt], preferHorizontal: true };
      return;
    }

    // Select mode: hit test component or wire
    const compHit = hitTestComponent(world, doc.components, doc.customIcs);
    if (compHit) {
      // Interactive canvas controls: switch, breaker reset, rotary switch, pushbutton, logic_in, potentiometer wiper
      if (compHit.type === 'switch_spst') {
        this.cb.onToggleInteractiveProp(compHit.id, 'closed', !Boolean(compHit.props.closed));
      } else if (compHit.type === 'breaker') {
        this.cb.onToggleInteractiveProp(compHit.id, 'tripped', !Boolean(compHit.props.tripped));
      } else if (compHit.type === 'rotary_switch') {
        const nextPos = (Math.round(Number(compHit.props.position ?? 0)) + 1) % 4;
        this.cb.onToggleInteractiveProp(compHit.id, 'position', nextPos);
      } else if (compHit.type === 'logic_in') {
        this.cb.onToggleInteractiveProp(compHit.id, 'state', !Boolean(compHit.props.state));
      } else if (compHit.type === 'pushbutton' && Math.hypot(world.x - compHit.x, world.y - compHit.y) <= 12 && !e.altKey) {
        this.canvas.setPointerCapture(e.pointerId);
        this.cb.onToggleInteractiveProp(compHit.id, 'pressed', true);
        this.dragMode = { kind: 'pushbutton', compId: compHit.id };
        this.cb.onSelect([compHit.id], []);
        return;
      } else if (compHit.type === 'potentiometer' && Math.abs(world.y - compHit.y) < 16 && e.altKey === false) {
        // Check if clicking directly on the wiper bar inside potentiometer
        if (Math.abs(world.x - compHit.x) <= 22 && Math.abs(world.y - compHit.y) <= 12) {
          this.canvas.setPointerCapture(e.pointerId);
          const w = Math.max(0.01, Math.min(0.99, (world.x - (compHit.x - 18)) / 36));
          this.cb.onToggleInteractiveProp(compHit.id, 'wiper', Number(w.toFixed(2)));
          this.dragMode = { kind: 'pot', compId: compHit.id };
          this.cb.onSelect([compHit.id], []);
          return;
        }
      }

      const sel = new Set(this.cb.getSelectedIds());
      if (e.shiftKey) {
        if (sel.has(compHit.id)) sel.delete(compHit.id);
        else sel.add(compHit.id);
        this.cb.onSelect(Array.from(sel), Array.from(this.cb.getSelectedWireIds()));
      } else if (!sel.has(compHit.id)) {
        sel.clear();
        sel.add(compHit.id);
        this.cb.onSelect([compHit.id], []);
      }

      const origPositions = new Map<string, Point>();
      for (const id of sel) {
        const c = doc.components.find((item) => item.id === id);
        if (c) origPositions.set(id, { x: c.x, y: c.y });
      }
      this.canvas.setPointerCapture(e.pointerId);
      this.dragMode = {
        kind: 'move',
        startSnapped: snapPoint(world),
        origPositions,
        moved: false,
      };
      return;
    }

    if (wireHit) {
      if (e.shiftKey) {
        const wires = new Set(this.cb.getSelectedWireIds());
        if (!wires.delete(wireHit.wire.id)) wires.add(wireHit.wire.id);
        this.cb.onSelect(Array.from(this.cb.getSelectedIds()), Array.from(wires));
      } else {
        this.cb.onSelect([], [wireHit.wire.id]);
      }
      return;
    }

    // Empty space in Select mode: Multi-select marquee box (Shift keeps/toggles selection)
    this.canvas.setPointerCapture(e.pointerId);
    if (!e.shiftKey) {
      this.cb.onSelect([], []);
    }
    this.dragMode = { kind: 'marquee', startWorld: world };
    this.marqueeRect = { x1: world.x, y1: world.y, x2: world.x, y2: world.y };
  };

  /** A second finger turns the gesture into zoom / pan and drops whatever the first one started */
  private startPinch(): void {
    if (this.dragMode?.kind === 'pushbutton') {
      this.cb.onToggleInteractiveProp(this.dragMode.compId, 'pressed', false);
    }
    this.dragMode = null;
    this.marqueeRect = null;
    this.pendingTouchPlace = null;
    this.draftWire = this.draftBeforeTouch;
    this.pinching = true;
    this.autoFit = false;
  }

  private pinchMove(e: PointerEvent): void {
    const [a, b] = [...this.touches.values()];
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const [c, d] = [...this.touches.values()];
    if (!a || !b || !c || !d) return;
    const rect = this.canvas.getBoundingClientRect();
    const before = { x: (a.x + b.x) / 2 - rect.left, y: (a.y + b.y) / 2 - rect.top };
    const after = { x: (c.x + d.x) / 2 - rect.left, y: (c.y + d.y) / 2 - rect.top };
    const spread = Math.hypot(a.x - b.x, a.y - b.y);
    if (spread > 0) this.zoomBy(Math.hypot(c.x - d.x, c.y - d.y) / spread, before);
    this.camera.panX += after.x - before.x;
    this.camera.panY += after.y - before.y;
  }

  private onPointerMove = (e: PointerEvent) => {
    if (this.pinching) {
      if (this.touches.has(e.pointerId)) this.pinchMove(e);
      return;
    }
    const doc = this.cb.getDocument();
    const sim = this.cb.getSimData();
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const world = this.screenToWorld(e.clientX, e.clientY);
    this.lastWorldCursor = world;

    if (this.dragMode) {
      if (this.dragMode.kind === 'pan') {
        this.camera.panX = this.dragMode.origPanX + (sx - this.dragMode.startSX);
        this.camera.panY = this.dragMode.origPanY + (sy - this.dragMode.startSY);
        return;
      }
      if (this.dragMode.kind === 'marquee') {
        this.marqueeRect = {
          x1: this.dragMode.startWorld.x,
          y1: this.dragMode.startWorld.y,
          x2: world.x,
          y2: world.y,
        };
        return;
      }
      if (this.dragMode.kind === 'pot') {
        const potId = this.dragMode.compId;
        const comp = doc.components.find((c) => c.id === potId);
        if (comp) {
          const w = Math.max(0.01, Math.min(0.99, (world.x - (comp.x - 18)) / 36));
          this.cb.onToggleInteractiveProp(comp.id, 'wiper', Number(w.toFixed(2)));
        }
        return;
      }
      if (this.dragMode.kind === 'move') {
        const curSnapped = snapPoint(world);
        const dx = curSnapped.x - this.dragMode.startSnapped.x;
        const dy = curSnapped.y - this.dragMode.startSnapped.y;
        if (dx !== 0 || dy !== 0) {
          const commitHistory = !this.dragMode.moved;
          this.dragMode.moved = true;
          const moves: Array<{ id: string; x: number; y: number }> = [];
          for (const [id, orig] of this.dragMode.origPositions) {
            moves.push({ id, x: orig.x + dx, y: orig.y + dy });
          }
          this.autoFit = false;
          this.cb.onMoveComponents(moves, commitHistory);
        }
        return;
      }
    }

    // Hover feedback & live probe telemetry readout
    const pinHit = hitTestPin(world, doc.components, 13, doc.customIcs);
    this.hoveredPin = pinHit
      ? { compId: pinHit.component.id, pinId: pinHit.pinId, x: pinHit.x, y: pinHit.y }
      : null;

    const compHit = !pinHit ? hitTestComponent(world, doc.components, doc.customIcs) : null;
    this.hoveredCompId = compHit ? compHit.id : null;

    const wireHit = !pinHit && !compHit ? hitTestWire(world, doc.wires) : null;
    this.hoveredWireId = wireHit ? wireHit.wire.id : null;

    if (sim) {
      if (pinHit) {
        this.hoverReadout = {
          worldX: pinHit.x,
          worldY: pinHit.y,
          text: buildPinTelemetryText(pinHit.component, pinHit.pinId, sim, doc.customIcs),
        };
      } else if (wireHit) {
        const wIdx = doc.wires.findIndex((w) => w.id === wireHit.wire.id);
        const node = sim.wireToNode[wireHit.wire.id];
        const v = node !== undefined ? (sim.nodeVoltages[node] ?? 0) : 0;
        const cur = wIdx >= 0 ? (sim.wireCurrents[wIdx] ?? 0) : 0;
        this.hoverReadout = {
          worldX: world.x,
          worldY: world.y,
          text: `NET #${node ?? 0}  ${v.toFixed(2)}V  ${formatEng(cur, 'A')}`,
        };
      } else if (compHit) {
        const tel = sim.componentTelemetry[compHit.id];
        if (tel) {
          this.hoverReadout = {
            worldX: compHit.x,
            worldY: compHit.y - 24,
            text: `${compHit.label}  P=${formatEng(tel.powerWatts, 'W')}`,
          };
        } else {
          this.hoverReadout = null;
        }
      } else {
        this.hoverReadout = null;
      }
    } else {
      this.hoverReadout = null;
    }
  };

  private onPointerUp = (e: PointerEvent) => {
    if (this.canvas.hasPointerCapture(e.pointerId)) {
      this.canvas.releasePointerCapture(e.pointerId);
    }
    this.touches.delete(e.pointerId);
    if (this.pinching) {
      // stays a pinch until every finger is up
      if (this.touches.size === 0) this.pinching = false;
      return;
    }
    if (this.pendingTouchPlace) {
      const at = this.pendingTouchPlace;
      const type = this.cb.getPlacingType();
      this.pendingTouchPlace = null;
      if (type && e.type !== 'pointercancel') this.cb.onAddComponent(type, at.x, at.y, this.placeRotation);
    }
    if (!this.dragMode) return;

    if (this.dragMode.kind === 'pushbutton') {
      this.cb.onToggleInteractiveProp(this.dragMode.compId, 'pressed', false);
    } else if (this.dragMode.kind === 'marquee' && this.marqueeRect) {
      const r = this.marqueeRect;
      const minX = Math.min(r.x1, r.x2);
      const maxX = Math.max(r.x1, r.x2);
      const minY = Math.min(r.y1, r.y2);
      const maxY = Math.max(r.y1, r.y2);
      const doc = this.cb.getDocument();
      const compIds = doc.components
        .filter((c) => c.x >= minX && c.x <= maxX && c.y >= minY && c.y <= maxY)
        .map((c) => c.id);
      const wireIds = doc.wires
        .filter((w) => w.points.some((p) => p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY))
        .map((w) => w.id);
      if (e.shiftKey) {
        const mergedComps = Array.from(new Set([...this.cb.getSelectedIds(), ...compIds]));
        const mergedWires = Array.from(new Set([...this.cb.getSelectedWireIds(), ...wireIds]));
        this.cb.onSelect(mergedComps, mergedWires);
      } else {
        this.cb.onSelect(compIds, wireIds);
      }
      this.marqueeRect = null;
    }

    this.dragMode = null;
    // a panel that opened while the button was down (selecting a part) is applied now
    if (this.refitPending) requestAnimationFrame(() => this.refitIfHidden());
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    const center = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    this.zoomBy(factor, center);
  };

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.code === 'Space') {
      this.spaceHeld = true;
    } else if (e.key === 'Escape') {
      this.draftWire = null;
      this.cb.onCancelTool();
    }
  };

  private onKeyUp = (e: KeyboardEvent) => {
    if (e.code === 'Space') {
      this.spaceHeld = false;
    }
  };

  /** Alt-Tab swallows the Space keyup, which would leave every click panning */
  private onBlur = () => {
    this.spaceHeld = false;
  };

  private onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
  };

  private onVisibilityChange = () => {
    if (document.hidden) {
      this.pausedForVisibility = true;
      this.stopLoop();
    } else {
      this.pausedForVisibility = false;
      this.lastFrameTime = performance.now();
      this.startLoop();
    }
  };

  private onContentVisibilityChange = (e: Event) => {
    const skipped = (e as unknown as { skipped?: boolean }).skipped;
    if (skipped) {
      this.pausedForVisibility = true;
      this.stopLoop();
    } else {
      this.pausedForVisibility = false;
      this.lastFrameTime = performance.now();
      this.startLoop();
    }
  };

  private attachEvents(): void {
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    window.addEventListener('blur', this.onBlur);
    this.canvas.style.touchAction = 'none';
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    this.canvas.addEventListener('contentvisibilityautostatechange', this.onContentVisibilityChange);
    window.addEventListener('eleclyra:cancel-draft', this.onCancelDraft);
  }

  /** The store asks for a half-drawn wire to be dropped (tool change, delete, load, undo) */
  private onCancelDraft = () => {
    this.draftWire = null;
  };

  private detachEvents(): void {
    window.removeEventListener('eleclyra:cancel-draft', this.onCancelDraft);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    window.removeEventListener('blur', this.onBlur);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.canvas.removeEventListener('contentvisibilityautostatechange', this.onContentVisibilityChange);
  }

  /** Stops/resumes the 60fps render loop without tearing down the viewport (camera & interaction state stay intact). */
  setPaused(paused: boolean): void {
    this.pausedExternally = paused;
    if (paused) {
      this.stopLoop();
    } else {
      this.startLoop();
    }
  }

  private startLoop(): void {
    if (this.rafId !== null || this.pausedForVisibility || this.pausedExternally) return;
    this.lastFrameTime = performance.now();
    this.rafId = requestAnimationFrame(this.frame);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private frame = (now: number) => {
    this.rafId = null;
    const dtSec = Math.min(0.05, Math.max(0.001, (now - this.lastFrameTime) / 1000));
    this.lastFrameTime = now;

    // FPS tracking
    this.fpsFrames++;
    if (now - this.fpsLastSample >= 500) {
      const fps = Math.round((this.fpsFrames * 1000) / (now - this.fpsLastSample));
      this.cb.onFpsUpdate?.(fps);
      this.fpsFrames = 0;
      this.fpsLastSample = now;
    }

    const doc = this.cb.getDocument();
    const sim = this.cb.getSimData();

    // Advance animated current pulse phases proportional to log(|I|) in true current sign direction
    if (sim) {
      for (let i = 0; i < doc.wires.length; i++) {
        const w = doc.wires[i]!;
        const cur = sim.wireCurrents[i] ?? 0;
        const absI = Math.abs(cur);
        if (absI > 2e-5) {
          const vel = Math.min(180, 22 * Math.log10(1 + absI * 12000)) * Math.sign(cur);
          const prev = this.wirePhaseOffsets.get(w.id) ?? 0;
          this.wirePhaseOffsets.set(w.id, (prev + vel * dtSec) % 1800);
        }
      }
    }

    this.thermalFx.update(dtSec, doc.components, sim?.componentTelemetry);

    // Build draft wire preview points
    let draftWirePoints: Point[] | null = null;
    if (this.draftWire && this.draftWire.points.length > 0) {
      const last = this.draftWire.points[this.draftWire.points.length - 1]!;
      const target = this.hoveredPin
        ? { x: this.hoveredPin.x, y: this.hoveredPin.y }
        : snapPoint(this.lastWorldCursor);
      const previewSeg = routeOrthogonalWire(last, target, this.draftWire.preferHorizontal, doc.components, doc.customIcs);
      draftWirePoints = simplifyPolyline([...this.draftWire.points, ...previewSeg.slice(1)]);
    }

    // Ghost component preview
    let ghostComponent: PlacedComponent | null = null;
    let ghostCustomIc: CustomIcDefinition | null = null;
    const tool = this.cb.getTool();
    const placingType = this.cb.getPlacingType();
    if (tool === 'place' && placingType) {
      ghostCustomIc = placingType === 'custom_ic' ? this.cb.getPlacingCustomIc?.() ?? null : null;
      const pt = snapPoint(this.lastWorldCursor);
      const tmpComp: PlacedComponent = {
        id: '__ghost__',
        type: placingType,
        label: 'IC',
        x: pt.x,
        y: pt.y,
        rotation: this.placeRotation,
        props: ghostCustomIc ? { customIcId: ghostCustomIc.id } : {},
      };
      const def = ghostCustomIc
        ? getComponentDef(tmpComp, { [ghostCustomIc.id]: ghostCustomIc })
        : COMPONENT_CATALOG[placingType];
      ghostComponent = {
        id: '__ghost__',
        type: placingType,
        label: def.shortName,
        x: pt.x,
        y: pt.y,
        rotation: this.placeRotation,
        props: { ...def.defaultProps },
      };
    }

    const overlay: InteractionOverlay = {
      selectedIds: this.cb.getSelectedIds(),
      selectedWireIds: this.cb.getSelectedWireIds(),
      hoveredComponentId: this.hoveredCompId,
      hoveredWireId: this.hoveredWireId,
      hoveredPin: this.hoveredPin,
      draftWirePoints,
      marqueeRect: this.marqueeRect,
      ghostComponent,
      ghostCustomIc,
      hoverReadout: this.hoverReadout,
    };

    renderSchematic(
      this.ctx,
      this.width,
      this.height,
      this.dpr,
      this.camera,
      doc,
      sim,
      overlay,
      this.wirePhaseOffsets,
      now / 1000,
      this.thermalFx,
    );

    if (!this.pausedForVisibility && !this.pausedExternally) {
      this.rafId = requestAnimationFrame(this.frame);
    }
  };
}

// Re-export helpers for convenience
export { getAllWorldPins, type WireSegment };
