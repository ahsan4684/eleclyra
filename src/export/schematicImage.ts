/** Picture of the whole schematic (not just what is on screen), as SVG text or a PNG blob. */
import { renderSchematic, type InteractionOverlay, type ViewportCamera } from '../canvas/renderer.ts';
import { getComponentDef } from '../engine/catalog.ts';
import type { CircuitDocument } from '../engine/types.ts';
import { SvgContext } from './svgContext.ts';

const MARGIN = 60;
/** The renderer draws a grid over the whole picture, so a part parked far away must not blow it up. */
const MAX_EXTENT = 40_000;
const MAX_PNG_SIDE = 8192;
const MAX_PNG_PIXELS = 32_000_000;

const EMPTY_OVERLAY: InteractionOverlay = {
  selectedIds: new Set(),
  selectedWireIds: new Set(),
  hoveredComponentId: null,
  hoveredWireId: null,
  hoveredPin: null,
  draftWirePoints: null,
  marqueeRect: null,
  ghostComponent: null,
  hoverReadout: null,
};

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function schematicBounds(doc: CircuitDocument): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (x: number, y: number) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  for (const comp of doc.components) {
    const def = getComponentDef(comp, doc.customIcs);
    // the longer side in both directions covers any rotation
    const half = Math.max(def.width, def.height) / 2;
    add(comp.x - half, comp.y - half);
    add(comp.x + half, comp.y + half);
  }
  for (const w of doc.wires) for (const p of w.points) add(p.x, p.y);
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 400, height: 300 };
  const bounds = { x: minX - MARGIN, y: minY - MARGIN, width: maxX - minX + 2 * MARGIN, height: maxY - minY + 2 * MARGIN };
  if (bounds.width > MAX_EXTENT || bounds.height > MAX_EXTENT) {
    throw new Error('The parts are too far apart to fit in one picture. Move stray parts closer and try again.');
  }
  return bounds;
}

function draw(ctx: CanvasRenderingContext2D, doc: CircuitDocument, b: Bounds, zoom: number, dpr: number): void {
  const camera: ViewportCamera = { panX: -b.x * zoom, panY: -b.y * zoom, zoom };
  renderSchematic(ctx, b.width * zoom, b.height * zoom, dpr, camera, doc, null, EMPTY_OVERLAY, new Map(), 0);
}

export function schematicSvg(doc: CircuitDocument): string {
  const bounds = schematicBounds(doc);
  // on very large sheets the renderer's sparse grid (zoom below 0.45) keeps the file small
  const zoom = bounds.width * bounds.height > 4_000_000 ? 0.44 : 1;
  const ctx = new SvgContext();
  draw(ctx as unknown as CanvasRenderingContext2D, doc, bounds, zoom, 1);
  return ctx.toSvg(bounds.width * zoom, bounds.height * zoom);
}

/** Pixels per grid unit: twice the screen size, less when the sheet is too big for the browser. */
export function pngScale(b: Bounds): number {
  return Math.min(2, MAX_PNG_SIDE / b.width, MAX_PNG_SIDE / b.height, Math.sqrt(MAX_PNG_PIXELS / (b.width * b.height)));
}

export function schematicPng(doc: CircuitDocument): Promise<Blob> {
  const bounds = schematicBounds(doc);
  const scale = pngScale(bounds);
  const canvas = window.document.createElement('canvas');
  canvas.width = Math.floor(bounds.width * scale);
  canvas.height = Math.floor(bounds.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.reject(new Error('This browser cannot draw the picture.'));
  // small pictures are drawn at screen zoom and sharpened; big ones shrink through the camera
  const zoom = Math.min(1, scale);
  draw(ctx, doc, bounds, zoom, scale / zoom);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The picture is too large for this browser.'))), 'image/png');
  });
}
