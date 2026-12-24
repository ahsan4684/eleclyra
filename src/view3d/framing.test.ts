import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { getComponentDef } from '../engine/catalog.ts';
import type { PlacedComponent } from '../engine/types.ts';
import {
  VIEW_DIRECTIONS,
  contentBox,
  fitCamera,
  viewOffsetFor,
  type ContentBox,
  type ScreenRect,
  type ViewPreset,
} from './framing.ts';
import { GFX_PROFILES, classifyRenderer } from './quality.ts';

const W = 1400;
const H = 900;
const FOV = 45;

/** Projects the box corners with a real three camera set up the way the view does it. */
function project(box: ContentBox, preset: ViewPreset, free: ScreenRect) {
  const fit = fitCamera(box, VIEW_DIRECTIONS[preset], FOV, H, free);
  const cam = new THREE.PerspectiveCamera(FOV, W / H, 0.4, 5000);
  const off = viewOffsetFor(W, H, free);
  cam.setViewOffset(W, H, off.x, off.y, W, H);
  cam.position.set(...fit.position);
  if (preset === 'top') cam.up.set(0, 0, -1);
  cam.lookAt(...fit.target);
  cam.updateMatrixWorld();
  const pts: Array<{ x: number; y: number }> = [];
  for (const x of [box.minX, box.maxX])
    for (const y of [box.minY, box.maxY])
      for (const z of [box.minZ, box.maxZ]) {
        const v = new THREE.Vector3(x, y, z).project(cam);
        pts.push({ x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H });
      }
  return { pts, fit };
}

describe('fitCamera', () => {
  const boxes: ContentBox[] = [
    { minX: -20, maxX: 24, minY: 0, maxY: 1.7, minZ: -8, maxZ: 9 },
    { minX: 3, maxX: 12, minY: 0, maxY: 1.7, minZ: 2, maxZ: 40 },
    { minX: -60, maxX: 60, minY: 0, maxY: 1.7, minZ: -4, maxZ: 4 },
  ];
  const rects: ScreenRect[] = [
    { x: 270, y: 130, width: 1000, height: 320 },
    { x: 270, y: 180, width: 370, height: 420 },
    { x: 0, y: 0, width: W, height: H },
  ];

  it('keeps the whole circuit inside the free rectangle for every preset, filling it in one direction', () => {
    for (const box of boxes) {
      for (const free of rects) {
        for (const preset of Object.keys(VIEW_DIRECTIONS) as ViewPreset[]) {
          const { pts } = project(box, preset, free);
          const xs = pts.map((p) => p.x);
          const ys = pts.map((p) => p.y);
          const tag = `${preset} ${JSON.stringify(box)} ${JSON.stringify(free)}`;
          expect(Math.min(...xs), tag).toBeGreaterThanOrEqual(free.x - 1);
          expect(Math.max(...xs), tag).toBeLessThanOrEqual(free.x + free.width + 1);
          expect(Math.min(...ys), tag).toBeGreaterThanOrEqual(free.y - 1);
          expect(Math.max(...ys), tag).toBeLessThanOrEqual(free.y + free.height + 1);
          const fill = Math.max(
            (Math.max(...xs) - Math.min(...xs)) / free.width,
            (Math.max(...ys) - Math.min(...ys)) / free.height,
          );
          expect(fill, tag).toBeGreaterThan(0.75);
        }
      }
    }
  });

  it('moves closer for a smaller circuit', () => {
    const free = rects[0]!;
    const small = fitCamera({ minX: -5, maxX: 5, minY: 0, maxY: 1.7, minZ: -3, maxZ: 3 }, VIEW_DIRECTIONS.iso, FOV, H, free);
    const big = fitCamera(boxes[0]!, VIEW_DIRECTIONS.iso, FOV, H, free);
    expect(small.distance).toBeLessThan(big.distance);
  });
});

describe('contentBox', () => {
  const entry = (rotation: PlacedComponent['rotation']) => {
    const comp: PlacedComponent = { id: 'r', type: 'resistor', label: 'R1', x: 200, y: 100, rotation, props: {} };
    return { comp, def: getComponentDef(comp) };
  };

  it('covers parts and wire points and never collapses below the minimum size', () => {
    const b = contentBox([entry(0)], [{ points: [{ x: 600, y: 100 }] }]);
    expect(b.maxX).toBeGreaterThanOrEqual(30);
    expect(b.minX).toBeLessThan(10);
    expect(b.maxZ - b.minZ).toBeGreaterThanOrEqual(6);
  });

  it('gives a usable box for an empty document', () => {
    const b = contentBox([], []);
    expect(b.maxX).toBeGreaterThan(b.minX);
    expect(b.maxZ).toBeGreaterThan(b.minZ);
  });
});

describe('graphics quality', () => {
  it('treats CPU renderers as low quality and real GPUs as high', () => {
    expect(classifyRenderer('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)')).toBe('low');
    expect(classifyRenderer('llvmpipe (LLVM 15.0.7, 256 bits)')).toBe('low');
    expect(classifyRenderer('ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11)')).toBe('low');
    expect(classifyRenderer('ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11)')).toBe('high');
    expect(classifyRenderer('ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11)')).toBe('high');
  });

  it('low profile drops the expensive features', () => {
    expect(GFX_PROFILES.low.shadows).toBe(false);
    expect(GFX_PROFILES.low.antialias).toBe(false);
    expect(GFX_PROFILES.low.frameIntervalMs).toBeGreaterThan(GFX_PROFILES.high.frameIntervalMs);
  });
});
