import type { ComponentDefinition, PlacedComponent, Point } from '../engine/types.ts';
import { U, selectionBox } from './helpers.ts';

/**
 * Camera framing: fits the circuit (not the whole board) into the part of the canvas the floating panels leave
 * free. Pure maths, no three.js objects, so it can be unit tested.
 */

export interface ContentBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

/** A rectangle in canvas pixels (origin top-left). */
export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Vec3 = [number, number, number];
export type ViewPreset = 'iso' | 'top' | 'front' | 'side';

/** Direction from the look-at target towards the camera for each preset. */
export const VIEW_DIRECTIONS: Record<ViewPreset, Vec3> = {
  iso: [0.08, 0.79, 0.61],
  top: [0, 1, 0.0001],
  front: [0, 0.38, 0.93],
  side: [0.93, 0.42, 0],
};

/** Height reserved above the board for the tallest common part. */
const PART_HEIGHT = 1.7;
const MIN_WIDTH = 9;
const MIN_DEPTH = 6;

/** Tight scene-space box around every part (rotation included) and wire point. */
export function contentBox(
  entries: Array<{ comp: PlacedComponent; def: ComponentDefinition }>,
  wires: Array<{ points: Point[] }>,
): ContentBox {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const grow = (x: number, z: number, hx = 0, hz = 0) => {
    minX = Math.min(minX, x - hx);
    maxX = Math.max(maxX, x + hx);
    minZ = Math.min(minZ, z - hz);
    maxZ = Math.max(maxZ, z + hz);
  };
  for (const { comp, def } of entries) {
    const b = selectionBox(def);
    // same turn as the 3D group: rotation.y = -rotation degrees
    const a = (-comp.rotation * Math.PI) / 180;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const hx = Math.abs(b.hx * cos) + Math.abs(b.hz * sin);
    const hz = Math.abs(b.hx * sin) + Math.abs(b.hz * cos);
    grow(U(comp.x) + b.cx * cos + b.cz * sin, U(comp.y) - b.cx * sin + b.cz * cos, hx, hz);
  }
  for (const w of wires) for (const p of w.points) grow(U(p.x), U(p.y));
  if (!Number.isFinite(minX)) {
    minX = -6;
    maxX = 6;
    minZ = -4;
    maxZ = 4;
  }
  const padX = Math.max(0, MIN_WIDTH - (maxX - minX)) / 2;
  const padZ = Math.max(0, MIN_DEPTH - (maxZ - minZ)) / 2;
  return { minX: minX - padX, maxX: maxX + padX, minY: 0, maxY: PART_HEIGHT, minZ: minZ - padZ, maxZ: maxZ + padZ };
}

/** `setViewOffset` shift that puts the optical axis in the middle of the free rectangle. */
export function viewOffsetFor(canvasW: number, canvasH: number, free: ScreenRect): { x: number; y: number } {
  return { x: canvasW / 2 - (free.x + free.width / 2), y: canvasH / 2 - (free.y + free.height / 2) };
}

export interface CameraFit {
  target: Vec3;
  position: Vec3;
  distance: number;
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const normalize = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/**
 * Closest camera along `dir` for which all eight corners of `box` project inside `free` (with `margin`), with the
 * box centred in it. Assumes the view offset from `viewOffsetFor` is applied to a camera of vertical `fovDeg`
 * whose full image is the canvas.
 */
export function fitCamera(
  box: ContentBox,
  direction: Vec3,
  fovDeg: number,
  canvasH: number,
  free: ScreenRect,
  margin = 1.08,
): CameraFit {
  const dir = normalize(direction);
  const fwd: Vec3 = [-dir[0], -dir[1], -dir[2]];
  // looking (almost) straight down: keep -Z at the top of the screen like the 2D view
  const worldUp: Vec3 = Math.abs(dir[1]) > 0.999 ? [0, 0, -1] : [0, 1, 0];
  const right = normalize(cross(fwd, worldUp));
  const up = cross(right, fwd);
  const focal = Math.max(1, canvasH) / 2 / Math.tan((fovDeg * Math.PI) / 360);
  const tx = Math.max(1, free.width) / 2 / focal / margin;
  const ty = Math.max(1, free.height) / 2 / focal / margin;

  const corners: Vec3[] = [];
  for (const x of [box.minX, box.maxX])
    for (const y of [box.minY, box.maxY]) for (const z of [box.minZ, box.maxZ]) corners.push([x, y, z]);

  const target: Vec3 = [(box.minX + box.maxX) / 2, 0, (box.minZ + box.maxZ) / 2];
  // direction on the board plane that moves things up the screen
  const flat = normalize(Math.abs(dir[1]) > 0.999 ? [0, 0, -1] : [-dir[0], 0, -dir[2]]);

  const solve = () => {
    let dist = 1;
    for (const c of corners) {
      const q: Vec3 = [c[0] - target[0], c[1] - target[1], c[2] - target[2]];
      const near = dot(q, dir);
      dist = Math.max(dist, Math.abs(dot(q, right)) / tx + near, Math.abs(dot(q, up)) / ty + near);
    }
    return dist;
  };

  let distance = solve();
  for (let i = 0; i < 6; i++) {
    let u0 = Infinity;
    let u1 = -Infinity;
    let v0 = Infinity;
    let v1 = -Infinity;
    for (const c of corners) {
      const q: Vec3 = [c[0] - target[0], c[1] - target[1], c[2] - target[2]];
      const depth = Math.max(0.1, distance - dot(q, dir));
      const u = dot(q, right) / depth;
      const v = dot(q, up) / depth;
      u0 = Math.min(u0, u);
      u1 = Math.max(u1, u);
      v0 = Math.min(v0, v);
      v1 = Math.max(v1, v);
    }
    const du = ((u0 + u1) / 2) * distance;
    const dv = (((v0 + v1) / 2) * distance) / Math.max(0.3, dot(flat, up));
    target[0] += right[0] * du + flat[0] * dv;
    target[2] += right[2] * du + flat[2] * dv;
    distance = solve();
  }
  return {
    target,
    position: [target[0] + dir[0] * distance, target[1] + dir[1] * distance, target[2] + dir[2] * distance],
    distance,
  };
}
