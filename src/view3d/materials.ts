import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

/**
 * Shared, cached 3D resources (materials, geometries, procedural textures).
 *
 * Everything here is created lazily the first time it is requested and then re-used by every part, so the
 * scene stays light on memory and draw-call state. Nothing in this module is ever disposed: the objects are
 * tiny and are shared across Canvas re-mounts (three re-uploads them per renderer automatically).
 *
 * NOTE: shared materials must never be mutated by a part. Parts with live (per-frame) visuals create their own
 * material instance instead.
 */

// ---------------------------------------------------------------------------------------------
// Generic cache
// ---------------------------------------------------------------------------------------------

const cache = new Map<string, unknown>();

function cached<T>(key: string, make: () => T): T {
  let v = cache.get(key) as T | undefined;
  if (v === undefined) {
    v = make();
    cache.set(key, v);
  }
  return v;
}

const canvasOf = (w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
};

function finishTexture(c: HTMLCanvasElement, srgb: boolean, repeat: boolean, aniso = 8): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (repeat) {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
  }
  t.anisotropy = aniso;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.needsUpdate = true;
  return t;
}

/** Cheap deterministic PRNG so procedural textures look identical on every run. */
function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ---------------------------------------------------------------------------------------------
// Procedural textures
// ---------------------------------------------------------------------------------------------

/** Generic cached canvas texture (sRGB, mip-mapped). `draw` runs once per key. */
export function canvasTex(key: string, w: number, h: number, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void): THREE.CanvasTexture {
  return cached(`tex:canvas:${key}`, () => {
    const [c, g] = canvasOf(w, h);
    draw(g, w, h);
    return finishTexture(c, true, false, 8);
  });
}

/** Soft white radial falloff: LED halos, board glow decals. */
export function glowTexture(): THREE.CanvasTexture {
  return cached('tex:glow', () => {
    const [c, g] = canvasOf(128, 128);
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.18, 'rgba(255,255,255,0.7)');
    grad.addColorStop(0.45, 'rgba(255,255,255,0.22)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    return finishTexture(c, true, false, 1);
  });
}

/** Soft rounded-rectangle shadow blob that sits under each part (fake ambient occlusion). */
export function contactShadowTexture(): THREE.CanvasTexture {
  return cached('tex:contact', () => {
    const [c, g] = canvasOf(128, 128);
    g.clearRect(0, 0, 128, 128);
    const steps = 30;
    for (let i = 0; i < steps; i++) {
      const inset = 6 + i * 1.8;
      const r = Math.max(4, 40 - i * 1.2);
      g.fillStyle = `rgba(0,0,0,${(0.05 + (i / steps) * 0.02).toFixed(3)})`;
      g.beginPath();
      g.roundRect(inset, inset, 128 - inset * 2, 128 - inset * 2, r);
      g.fill();
    }
    return finishTexture(c, true, false, 1);
  });
}

/** Fine noise used as bump map to give moulded plastic a subtle orange-peel surface. */
export function plasticBump(): THREE.CanvasTexture {
  return cached('tex:plasticbump', () => {
    const [c, g] = canvasOf(128, 128);
    const img = g.createImageData(128, 128);
    const r = rng(7);
    for (let i = 0; i < 128 * 128; i++) {
      const v = 128 + (r() - 0.5) * 90;
      img.data[i * 4] = v;
      img.data[i * 4 + 1] = v;
      img.data[i * 4 + 2] = v;
      img.data[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return finishTexture(c, false, true, 2);
  });
}

/**
 * Solder-masked prototype PCB. One tile == one schematic grid cell; copper (ENIG gold) through-hole pads sit at
 * the tile corners so they land exactly on integer scene coordinates (where every component pin is).
 */
export function pcbTexture(): THREE.CanvasTexture {
  return cached('tex:pcb', () => {
    const S = 128;
    const [c, g] = canvasOf(S, S);
    g.fillStyle = '#0b4634';
    g.fillRect(0, 0, S, S);
    // mottled solder mask
    const r = rng(1234);
    const img = g.getImageData(0, 0, S, S);
    for (let i = 0; i < S * S; i++) {
      const n = (r() - 0.5) * 16;
      img.data[i * 4] = Math.max(0, Math.min(255, img.data[i * 4]! + n * 0.5));
      img.data[i * 4 + 1] = Math.max(0, Math.min(255, img.data[i * 4 + 1]! + n));
      img.data[i * 4 + 2] = Math.max(0, Math.min(255, img.data[i * 4 + 2]! + n * 0.7));
    }
    g.putImageData(img, 0, 0);
    // faint trace network between the pads (suggests routed copper under the mask)
    g.strokeStyle = 'rgba(40,150,110,0.14)';
    g.lineWidth = 7;
    g.beginPath();
    g.moveTo(0, S / 2);
    g.lineTo(S, S / 2);
    g.moveTo(S / 2, 0);
    g.lineTo(S / 2, S);
    g.stroke();
    g.strokeStyle = 'rgba(4,36,26,0.3)';
    g.lineWidth = 1;
    g.strokeRect(0.5, 0.5, S - 1, S - 1);
    // pads (drawn at all four corners so they wrap seamlessly)
    for (const [px, py] of [
      [0, 0],
      [S, 0],
      [0, S],
      [S, S],
    ] as const) {
      const grad = g.createRadialGradient(px - 3, py - 3, 1, px, py, 15);
      grad.addColorStop(0, '#b9a768');
      grad.addColorStop(1, '#7d6a30');
      g.fillStyle = grad;
      g.beginPath();
      g.arc(px, py, 10, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#06100b';
      g.beginPath();
      g.arc(px, py, 4.5, 0, Math.PI * 2);
      g.fill();
    }
    return finishTexture(c, true, true, 8);
  });
}

/** Large-scale PCB variation (silkscreen frame, brand text) drawn once and mapped onto a decal plane. */
export function silkTexture(text: string): THREE.CanvasTexture {
  return cached(`tex:silk:${text}`, () => {
    const [c, g] = canvasOf(512, 64);
    g.clearRect(0, 0, 512, 64);
    g.fillStyle = '#f4f1e4';
    g.font = 'bold 34px ui-monospace, Consolas, monospace';
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.fillText(text, 8, 34);
    return finishTexture(c, true, false, 4);
  });
}

/** Dark self-healing cutting-mat style work surface with a fine millimetre grid. */
export function benchTexture(): THREE.CanvasTexture {
  return cached('tex:bench', () => {
    const S = 256;
    const [c, g] = canvasOf(S, S);
    g.fillStyle = '#1a2029';
    g.fillRect(0, 0, S, S);
    const r = rng(99);
    const img = g.getImageData(0, 0, S, S);
    for (let i = 0; i < S * S; i++) {
      const n = (r() - 0.5) * 10;
      img.data[i * 4] = Math.max(0, img.data[i * 4]! + n);
      img.data[i * 4 + 1] = Math.max(0, img.data[i * 4 + 1]! + n);
      img.data[i * 4 + 2] = Math.max(0, img.data[i * 4 + 2]! + n);
    }
    g.putImageData(img, 0, 0);
    g.strokeStyle = 'rgba(120,150,170,0.10)';
    g.lineWidth = 1;
    for (let i = 0; i <= 8; i++) {
      const p = (i * S) / 8 + 0.5;
      g.beginPath();
      g.moveTo(p, 0);
      g.lineTo(p, S);
      g.moveTo(0, p);
      g.lineTo(S, p);
      g.stroke();
    }
    g.strokeStyle = 'rgba(150,185,205,0.22)';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(1, 0);
    g.lineTo(1, S);
    g.moveTo(0, 1);
    g.lineTo(S, 1);
    g.stroke();
    return finishTexture(c, true, true, 8);
  });
}

// ---------------------------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------------------------

export interface StdOpts {
  rough?: number;
  metal?: number;
  emissive?: string;
  emissiveIntensity?: number;
  opacity?: number;
  clearcoat?: number;
  bump?: boolean;
  side?: THREE.Side;
}

let lowDetail = false;
/** CPU-rendered WebGL: skip the clear-coat and bump layers, which cost a lot per pixel. */
export function setLowDetail(on: boolean): void {
  lowDetail = on;
}

/** Cached PBR material by colour + options (shared; never mutate). */
export function stdMat(color: string, o: StdOpts = {}): THREE.MeshStandardMaterial {
  const key = `std:${color}:${o.rough ?? 0.6}:${o.metal ?? 0.05}:${o.emissive ?? ''}:${o.emissiveIntensity ?? 1}:${o.opacity ?? 1}:${o.clearcoat ?? 0}:${o.bump ? 1 : 0}:${o.side ?? 0}:${lowDetail ? 1 : 0}`;
  return cached(key, () => {
    const common = {
      color,
      roughness: o.rough ?? 0.6,
      metalness: o.metal ?? 0.05,
      emissive: o.emissive ?? '#000000',
      emissiveIntensity: o.emissiveIntensity ?? 1,
      transparent: o.opacity !== undefined && o.opacity < 1,
      opacity: o.opacity ?? 1,
      side: o.side ?? THREE.FrontSide,
    };
    if ((o.clearcoat || o.bump) && !lowDetail) {
      const m = new THREE.MeshPhysicalMaterial({
        ...common,
        clearcoat: o.clearcoat ?? 0,
        clearcoatRoughness: 0.12,
      });
      if (o.bump) {
        m.bumpMap = plasticBump();
        m.bumpScale = 0.35;
      }
      return m;
    }
    return new THREE.MeshStandardMaterial(common);
  });
}

/** Moulded IC / transistor plastic: dark, slightly satin, with an orange-peel bump. */
export const icPlastic = (color = '#16181d'): THREE.MeshStandardMaterial =>
  stdMat(color, { rough: 0.5, metal: 0.04, bump: true, clearcoat: 0.18 });

export const tinMat = (): THREE.MeshStandardMaterial => stdMat('#d6dae0', { rough: 0.26, metal: 1 });
export const goldMat = (): THREE.MeshStandardMaterial => stdMat('#e3b93e', { rough: 0.22, metal: 1 });
export const copperMat = (): THREE.MeshStandardMaterial => stdMat('#c8742f', { rough: 0.28, metal: 1 });
export const steelMat = (): THREE.MeshStandardMaterial => stdMat('#b9c0c9', { rough: 0.3, metal: 1 });
export const brushedAlu = (): THREE.MeshStandardMaterial => stdMat('#c4cad2', { rough: 0.42, metal: 1 });
export const solderMat = (): THREE.MeshStandardMaterial => stdMat('#cdd1d6', { rough: 0.18, metal: 1 });
export const solderHotMat = (): THREE.MeshStandardMaterial =>
  stdMat('#7ff2ff', { rough: 0.2, metal: 0.6, emissive: '#22d3ee', emissiveIntensity: 1.4 });
export const glassMat = (color = '#dff3ff', opacity = 0.35): THREE.MeshPhysicalMaterial =>
  cached(`glass:${color}:${opacity}`, () => {
    return new THREE.MeshPhysicalMaterial({
      color,
      roughness: 0.04,
      metalness: 0,
      transparent: true,
      opacity,
      clearcoat: 1,
      clearcoatRoughness: 0.02,
    });
  });

/** Printed text/graphics on a part (lit, matte, alpha-blended). */
export function printMat(tex: THREE.Texture, rough = 0.6): THREE.MeshStandardMaterial {
  return cached(`print:${tex.uuid}:${rough}`, () => {
    return new THREE.MeshStandardMaterial({
      map: tex,
      transparent: true,
      roughness: rough,
      metalness: 0,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Geometry caches
// ---------------------------------------------------------------------------------------------

/** Unit cylinder (radius 1, height 1, along Y): scale it instead of making a new geometry per lead. */
export const unitCylinder = (): THREE.CylinderGeometry => cached('geo:unitcyl', () => new THREE.CylinderGeometry(1, 1, 1, 10, 1));

export const unitSphere = (): THREE.SphereGeometry => cached('geo:unitsphere', () => new THREE.SphereGeometry(1, 16, 12));

export const unitPlane = (): THREE.PlaneGeometry => cached('geo:unitplane', () => new THREE.PlaneGeometry(1, 1));

export function cylGeo(rTop: number, rBot: number, h: number, seg: number): THREE.CylinderGeometry {
  return cached(`geo:cyl:${rTop}:${rBot}:${h}:${seg}`, () => new THREE.CylinderGeometry(rTop, rBot, h, seg, 1));
}

/** Box with softly rounded edges (cheap: 1 segment per corner) or a plain box when too thin to round. */
export function boxGeo(w: number, h: number, d: number, radius?: number): THREE.BufferGeometry {
  const min = Math.min(w, h, d);
  const r = Math.min(radius ?? 0.05, min * 0.45);
  const key = `geo:box:${w.toFixed(3)}:${h.toFixed(3)}:${d.toFixed(3)}:${r.toFixed(3)}`;
  return cached(key, () => (r < 0.012 || min < 0.1 ? new THREE.BoxGeometry(w, h, d) : new RoundedBoxGeometry(w, h, d, r > 0.12 ? 2 : 1, r)));
}

/** Lathe (surface of revolution around Y) from `[radius, y]` profile points. */
export function latheGeo(profile: Array<[number, number]>, seg = 24): THREE.LatheGeometry {
  const key = `geo:lathe:${seg}:${profile.map((p) => `${p[0].toFixed(3)},${p[1].toFixed(3)}`).join(';')}`;
  return cached(key, () => new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x, y)), seg));
}

/** Concave solder fillet that hugs a lead where it enters the pad (also the pin hit target). */
export function solderGeo(): THREE.LatheGeometry {
  return cached('geo:solder', () =>
    new THREE.LatheGeometry(
      // bottom → top (increasing y) so the lathe normals face outwards
      [
        [0.0, 0.0],
        [0.26, 0.0],
        [0.17, 0.035],
        [0.11, 0.08],
        [0.07, 0.15],
        [0.04, 0.19],
        [0.0, 0.2],
      ].map(([x, y]) => new THREE.Vector2(x, y)),
      14,
    ),
  );
}

/** Flat plated ring lying on the board around a soldered pin. */
export function padRingGeo(): THREE.BufferGeometry {
  return cached('geo:padring', () => {
    const g = new THREE.RingGeometry(0.12, 0.34, 18);
    g.rotateX(-Math.PI / 2);
    g.translate(0, 0.004, 0);
    return g;
  });
}

/** Blurred dark rounded rectangle: the board's soft shadow on the bench (drawn once, never re-rendered). */
export function dropShadowTexture(): THREE.CanvasTexture {
  return cached('tex:dropshadow', () => {
    const [c, g] = canvasOf(256, 256);
    g.shadowColor = 'rgba(0,0,0,0.85)';
    g.shadowBlur = 26;
    g.shadowOffsetX = 512; // draw the shape off-canvas, keep only its blurred shadow
    g.fillStyle = '#000';
    g.beginPath();
    g.roundRect(30 - 512, 30, 196, 196, 14);
    g.fill();
    return finishTexture(c, true, false, 1);
  });
}

/**
 * Rounded polyline tube: straight runs joined by quadratic-bezier elbows (bent component leads).
 * Cached by geometry so identical parts share it.
 */
export function bentTubeGeo(points: Array<[number, number, number]>, r: number, round = 0.2): THREE.TubeGeometry {
  const key = `geo:tube:${r}:${round}:${points.map((p) => p.map((n) => n.toFixed(3)).join(',')).join(';')}`;
  return cached(key, () => {
    const path = new THREE.CurvePath<THREE.Vector3>();
    const v: THREE.Vector3[] = [];
    for (const p of points) {
      const q = new THREE.Vector3(...p);
      if (v.length === 0 || v[v.length - 1]!.distanceTo(q) > 1e-3) v.push(q);
    }
    if (v.length < 2) v.push(v[0]!.clone().add(new THREE.Vector3(0, 0.01, 0)));
    let cur = v[0]!.clone();
    for (let i = 1; i < v.length; i++) {
      const next = v[i]!;
      const after = v[i + 1];
      if (after) {
        const dIn = next.clone().sub(cur);
        const dOut = after.clone().sub(next);
        const rr = Math.min(round, dIn.length() * 0.49, dOut.length() * 0.49);
        const a = next.clone().addScaledVector(dIn.clone().normalize(), -rr);
        const b = next.clone().addScaledVector(dOut.clone().normalize(), rr);
        if (a.distanceTo(cur) > 1e-6) path.add(new THREE.LineCurve3(cur.clone(), a));
        path.add(new THREE.QuadraticBezierCurve3(a, next.clone(), b));
        cur = b;
      } else {
        path.add(new THREE.LineCurve3(cur.clone(), next.clone()));
        cur = next.clone();
      }
    }
    return new THREE.TubeGeometry(path, Math.max(8, points.length * 7), r, 7, false);
  });
}

export const unitBox = (): THREE.BoxGeometry => cached('geo:unitbox', () => new THREE.BoxGeometry(1, 1, 1));

/** Extrudes a plan-view shape (shape +Y == world -Z) upwards with a small bevel; base at y=0, top at y=`h`. */
function extrudeUp(shape: THREE.Shape, h: number, bevel: number): THREE.ExtrudeGeometry {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.01, h - bevel * 2),
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: -bevel,
    bevelSegments: 2,
    curveSegments: 14,
  });
  g.rotateX(-Math.PI / 2);
  g.translate(0, bevel, 0);
  return g;
}

function roundedRect(w: number, d: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -d / 2;
  const rr = Math.max(0.001, Math.min(r, w / 2, d / 2));
  s.moveTo(x + rr, y);
  s.lineTo(x + w - rr, y);
  s.absarc(x + w - rr, y + rr, rr, -Math.PI / 2, 0, false);
  s.lineTo(x + w, y + d - rr);
  s.absarc(x + w - rr, y + d - rr, rr, 0, Math.PI / 2, false);
  s.lineTo(x + rr, y + d);
  s.absarc(x + rr, y + d - rr, rr, Math.PI / 2, Math.PI, false);
  s.lineTo(x, y + rr);
  s.absarc(x + rr, y + rr, rr, Math.PI, Math.PI * 1.5, false);
  return s;
}

/** Slab with rounded plan-view corners and bevelled edges (crystal cans, shields). Base at y=0. */
export function roundedSlabGeo(w: number, h: number, d: number, corner: number, bevel = 0.06): THREE.ExtrudeGeometry {
  return cached(`geo:slab:${w.toFixed(3)}:${h.toFixed(3)}:${d.toFixed(3)}:${corner}:${bevel}`, () =>
    extrudeUp(roundedRect(w, d, corner), h, bevel),
  );
}

/** The PCB substrate outline. Not cached: it depends on the document size, so the caller disposes it. */
export function makeBoardGeo(w: number, t: number, d: number): THREE.ExtrudeGeometry {
  return extrudeUp(roundedRect(w, d, 0.9), t, 0.09);
}

/** TO-92 "D" body: flat face towards +Z, rounded back. Base at y=0. */
export function dBodyGeo(r: number, h: number): THREE.ExtrudeGeometry {
  return cached(`geo:dbody:${r}:${h}`, () => {
    const s = new THREE.Shape();
    s.absarc(0, 0, r, -0.28, Math.PI + 0.28, false);
    s.closePath();
    return extrudeUp(s, h, 0.06);
  });
}

/** TO-220 metal tab: a plate in the XY plane with the mounting hole, `t` thick, bottom edge at y=0. */
export function to220TabGeo(w: number, h: number, t: number): THREE.ExtrudeGeometry {
  return cached(`geo:tab:${w}:${h}:${t}`, () => {
    const s = new THREE.Shape();
    s.moveTo(-w / 2, 0);
    s.lineTo(w / 2, 0);
    s.lineTo(w / 2, h - 0.2);
    s.lineTo(w / 2 - 0.2, h);
    s.lineTo(-w / 2 + 0.2, h);
    s.lineTo(-w / 2, h - 0.2);
    s.closePath();
    const hole = new THREE.Path();
    hole.absarc(0, h * 0.55, Math.min(0.3, h * 0.28), 0, Math.PI * 2, true);
    s.holes.push(hole);
    const g = new THREE.ExtrudeGeometry(s, { depth: t, bevelEnabled: false, curveSegments: 14 });
    g.translate(0, 0, -t / 2);
    return g;
  });
}

/** One seven-segment bar: elongated hexagon lying flat, long axis along X. */
export function segmentGeo(len: number, width: number, h: number): THREE.ExtrudeGeometry {
  return cached(`geo:seg:${len}:${width}:${h}`, () => {
    const a = len / 2;
    const b = width / 2;
    const s = new THREE.Shape();
    s.moveTo(-a, 0);
    s.lineTo(-a + b, b);
    s.lineTo(a - b, b);
    s.lineTo(a, 0);
    s.lineTo(a - b, -b);
    s.lineTo(-a + b, -b);
    s.closePath();
    const g = extrudeUp(s, h, 0);
    g.translate(0, -h / 2, 0);
    return g;
  });
}
