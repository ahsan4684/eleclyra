/**
 * Workbench coordinate system.
 *
 * All workbench geometry is stored in INTEGER "bench units" where 1 unit = 0.01 mm (10 um).
 * That is fine enough for 0.5 mm QFN pads while keeping 2.54 mm / 1.27 mm / 0.5 mm pitches exact
 * (254 / 127 / 50 units), so grid snapping never accumulates floating-point error.
 */
export const UNITS_PER_MM = 100;
export const MIL = 2.54; // units per mil (0.001 inch)

/** Standard pitches (bench units). */
export const PITCH_254 = 254;
export const PITCH_127 = 127;
export const PITCH_065 = 65;
export const PITCH_050 = 50;

export type Rotation = 0 | 90 | 180 | 270;

export interface Vec {
  x: number;
  y: number;
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function mm(v: number): number {
  return Math.round(v * UNITS_PER_MM);
}

export function unitsToMm(u: number): number {
  return u / UNITS_PER_MM;
}

/** Snap a scalar to the nearest multiple of `step` (step > 0). */
export function snapToGrid(v: number, step: number): number {
  if (!(step > 0)) return v;
  // `+ 0` normalises -0 to 0
  return Math.round(v / step) * step + 0;
}

export function snapVec(p: Vec, step: number): Vec {
  return { x: snapToGrid(p.x, step), y: snapToGrid(p.y, step) };
}

/**
 * Rotates an offset about the origin. Identical math to engine `rotateOffset` (y axis points DOWN on screen),
 * so a 90 degree rotation is clockwise on screen and matches the 3D `rotation.y = -deg` convention.
 */
export function rotateVec(dx: number, dy: number, rotation: Rotation): Vec {
  switch (rotation) {
    case 0:
      return { x: dx, y: dy };
    case 90:
      return { x: -dy, y: dx };
    case 180:
      return { x: -dx, y: -dy };
    case 270:
      return { x: dy, y: -dx };
  }
}

export function rotateRect(r: Rect, rotation: Rotation): Rect {
  const a = rotateVec(r.x0, r.y0, rotation);
  const b = rotateVec(r.x1, r.y1, rotation);
  return {
    x0: Math.min(a.x, b.x),
    y0: Math.min(a.y, b.y),
    x1: Math.max(a.x, b.x),
    y1: Math.max(a.y, b.y),
  };
}

export function translateRect(r: Rect, dx: number, dy: number): Rect {
  return { x0: r.x0 + dx, y0: r.y0 + dy, x1: r.x1 + dx, y1: r.y1 + dy };
}

export function rectsOverlap(a: Rect, b: Rect, margin = 0): boolean {
  return a.x0 + margin < b.x1 && a.x1 - margin > b.x0 && a.y0 + margin < b.y1 && a.y1 - margin > b.y0;
}

export function rectContains(r: Rect, x: number, y: number): boolean {
  return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
}

/** Euclidean gap between two rectangles (0 when touching/overlapping). */
export function rectGap(a: Rect, b: Rect): number {
  const dx = Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1));
  const dy = Math.max(0, Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1));
  return Math.hypot(dx, dy);
}

export function nextRotation(r: Rotation): Rotation {
  return ((r + 90) % 360) as Rotation;
}

export function normalizeRotation(r: number): Rotation {
  const n = ((Math.round(r / 90) * 90) % 360 + 360) % 360;
  return n as Rotation;
}
