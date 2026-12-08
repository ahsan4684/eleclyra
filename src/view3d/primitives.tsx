import { createContext, useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { ComponentDefinition, ComponentTelemetry, PlacedComponent } from '../engine/types.ts';
import { liveSimRef } from '../store/circuitStore.ts';
import { U } from './helpers.ts';
import {
  bentTubeGeo,
  boxGeo,
  cylGeo,
  glowTexture,
  latheGeo,
  printMat,
  stdMat,
  tinMat,
  unitCylinder,
} from './materials.ts';

/** Lets sub-parts (DIP sliders, keypad keys) write component props without prop-drilling the store. */
export const PartActionsContext = createContext<{
  setProp: (compId: string, key: string, value: boolean | number) => void;
}>({ setProp: () => {} });

export interface PartProps {
  comp: PlacedComponent;
  def: ComponentDefinition;
}

export type V3 = [number, number, number];

/** Latest simulation telemetry for a component (read inside `useFrame`, never triggers React renders). */
export function liveTel(compId: string): ComponentTelemetry | undefined {
  return liveSimRef.current?.componentTelemetry[compId];
}

/** Live node voltage at a component pin (0 when the sim has not produced a snapshot yet). */
export function pinVoltage(compId: string, pinId: string): number {
  const sim = liveSimRef.current;
  if (!sim) return 0;
  const node = sim.pinToNode[`${compId}:${pinId}`];
  return node === undefined ? 0 : (sim.nodeVoltages[node] ?? 0);
}

export const pinLocal = (def: ComponentDefinition, idx: number): V3 => {
  const p = def.pins[idx];
  return p ? [U(p.dx), 0, U(p.dy)] : [0, 0, 0];
};

export function pinById(def: ComponentDefinition, id: string): V3 | null {
  const p = def.pins.find((q) => q.id === id);
  return p ? [U(p.dx), 0, U(p.dy)] : null;
}

// ---------------------------------------------------------------------------------------------
// Leads / pads
// ---------------------------------------------------------------------------------------------

/** Straight round lead / wire between two points (shared unit-cylinder geometry, shared tinned-metal material). */
export function Lead({
  a,
  b,
  r = 0.045,
  color,
}: {
  a: V3;
  b: V3;
  r?: number;
  color?: string;
}) {
  const geo = useMemo(() => {
    const va = new THREE.Vector3(...a);
    const vb = new THREE.Vector3(...b);
    const dir = vb.clone().sub(va);
    const len = dir.length();
    if (len < 1e-6) return null;
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    return { pos: va.clone().add(vb).multiplyScalar(0.5), quat, len };
  }, [a, b]);
  if (!geo) return null;
  const mat = color ? stdMat(color, { rough: 0.3, metal: 0.85 }) : tinMat();
  return (
    <mesh
      position={geo.pos}
      quaternion={geo.quat}
      scale={[r, geo.len, r]}
      geometry={unitCylinder()}
      material={mat}
      castShadow
    />
  );
}

/**
 * Bent component lead: a tube following `points` with rounded elbows (pin → up → into the body). Geometry is
 * cached by shape, so identical parts share it.
 */
export function BentLead({
  points,
  r = 0.045,
  round = 0.2,
  color,
}: {
  points: V3[];
  r?: number;
  round?: number;
  color?: string;
}) {
  const geo = bentTubeGeo(points, r, round);
  const mat = color ? stdMat(color, { rough: 0.3, metal: 0.85 }) : tinMat();
  return <mesh geometry={geo} material={mat} castShadow />;
}

/** Soft additive glow billboard (LED halos). Scale/opacity are driven by the caller through the ref. */
export function GlowSprite({
  color,
  position = [0, 0, 0],
  size = 2,
  spriteRef,
}: {
  color: string;
  position?: V3;
  size?: number;
  spriteRef?: React.Ref<THREE.Sprite>;
}) {
  return (
    <sprite ref={spriteRef} position={position} scale={[size, size, 1]} visible={false} raycast={() => null}>
      <spriteMaterial
        map={glowTexture()}
        color={color}
        transparent
        opacity={0}
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
      />
    </sprite>
  );
}

/** Additive light pool on the board under a glowing part. */
export function BoardGlow({
  color,
  size = 3,
  position = [0, 0.012, 0],
  meshRef,
}: {
  color: string;
  size?: number;
  position?: V3;
  meshRef?: React.Ref<THREE.Mesh>;
}) {
  return (
    <mesh ref={meshRef} position={position} rotation={[-Math.PI / 2, 0, 0]} scale={[size, size, 1]} visible={false} raycast={() => null} renderOrder={2}>
      <planeGeometry args={[1, 1]} />
      <meshBasicMaterial
        map={glowTexture()}
        color={color}
        transparent
        opacity={0}
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
        polygonOffset
        polygonOffsetFactor={-3}
        polygonOffsetUnits={-3}
      />
    </mesh>
  );
}

/** Vertical lead from every pin up to a given height (used by chips and boards that sit on stand-offs). */
export function PinLegs({ def, height, color }: { def: ComponentDefinition; height: number; color?: string }) {
  return (
    <>
      {def.pins.map((p) => (
        <Lead key={p.id} a={[U(p.dx), 0, U(p.dy)]} b={[U(p.dx), height, U(p.dy)]} color={color} r={0.05} />
      ))}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Canvas text labels (offline: no font download, unlike drei <Text>)
// ---------------------------------------------------------------------------------------------

export interface LabelStyle {
  fg?: string;
  bg?: string | null;
  font?: string;
}

export function drawLabel(
  canvas: HTMLCanvasElement,
  lines: string[],
  { fg = '#e2e8f0', bg = null, font = 'bold 44px ui-monospace, Consolas, monospace' }: LabelStyle = {},
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (bg) {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const n = Math.max(1, lines.length);
  const lh = canvas.height / n;
  lines.forEach((line, i) => {
    let size = Math.min(lh * 0.72, 56);
    ctx.font = font.replace(/\d+px/, `${size}px`);
    // shrink to fit width
    while (ctx.measureText(line).width > canvas.width * 0.94 && size > 8) {
      size -= 2;
      ctx.font = font.replace(/\d+px/, `${size}px`);
    }
    ctx.fillText(line, canvas.width / 2, lh * (i + 0.5));
  });
}

export function useLabelTexture(
  lines: string[],
  style: LabelStyle = {},
  size: [number, number] = [256, 128],
): THREE.CanvasTexture {
  const key = lines.join('\n') + '|' + (style.fg ?? '') + (style.bg ?? '') + size.join('x');
  const tex = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = size[0];
    canvas.height = size[1];
    drawLabel(canvas, lines, style);
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => () => tex.dispose(), [tex]);
  return tex;
}

/** Flat printed label lying on top of a part (+Y facing). */
export function TopLabel({
  lines,
  w,
  h,
  y,
  fg,
  bg = null,
  rotZ = 0,
}: {
  lines: string[];
  w: number;
  h: number;
  y: number;
  fg?: string;
  bg?: string | null;
  rotZ?: number;
}) {
  const tex = useLabelTexture(lines, { fg, bg }, [Math.round(256 * Math.max(1, w / h) ** 0.5 * 1.5), 128]);
  return (
    <mesh position={[0, y, 0]} rotation={[-Math.PI / 2, 0, rotZ]} renderOrder={1}>
      <planeGeometry args={[w, h]} />
      <meshStandardMaterial
        map={tex}
        transparent
        roughness={0.55}
        metalness={0}
        depthWrite={false}
        polygonOffset
        polygonOffsetFactor={-2}
        polygonOffsetUnits={-2}
      />
    </mesh>
  );
}

/** Lit printed label texture (silkscreen / pad-printing) on an arbitrary plane; `mat` is shared per texture. */
export function PrintPlane({
  tex,
  w,
  h,
  position,
  rotation = [-Math.PI / 2, 0, 0],
  rough = 0.6,
}: {
  tex: THREE.Texture;
  w: number;
  h: number;
  position: V3;
  rotation?: V3;
  rough?: number;
}) {
  return (
    <mesh position={position} rotation={rotation} material={printMat(tex, rough)} renderOrder={1}>
      <planeGeometry args={[w, h]} />
    </mesh>
  );
}

// ---------------------------------------------------------------------------------------------
// Convenience
// ---------------------------------------------------------------------------------------------

/**
 * Box with softly rounded edges (shared cached geometry + shared material). `radius` bevels the edges, `coat`
 * adds a glossy clear-coat layer, `bump` adds a moulded-plastic micro texture.
 */
export function Box({
  size,
  position = [0, 0, 0],
  rotation,
  color,
  rough = 0.6,
  metal = 0.05,
  emissive,
  opacity,
  radius,
  coat,
  bump,
  cast = true,
}: {
  size: V3;
  position?: V3;
  rotation?: V3;
  color: string;
  rough?: number;
  metal?: number;
  emissive?: string;
  opacity?: number;
  radius?: number;
  coat?: number;
  bump?: boolean;
  cast?: boolean;
}) {
  return (
    <mesh
      position={position}
      rotation={rotation}
      castShadow={cast}
      receiveShadow
      geometry={boxGeo(size[0], size[1], size[2], radius)}
      material={stdMat(color, { rough, metal, emissive, opacity, clearcoat: coat, bump })}
    />
  );
}

export function Cyl({
  r,
  h,
  position = [0, 0, 0],
  rotation = [0, 0, 0],
  color,
  rough = 0.6,
  metal = 0.05,
  seg = 24,
  opacity,
  rTop,
  coat,
  cast = true,
}: {
  r: number;
  h: number;
  position?: V3;
  rotation?: V3;
  color: string;
  rough?: number;
  metal?: number;
  seg?: number;
  opacity?: number;
  rTop?: number;
  coat?: number;
  cast?: boolean;
}) {
  return (
    <mesh
      position={position}
      rotation={rotation}
      castShadow={cast}
      receiveShadow
      geometry={cylGeo(rTop ?? r, r, h, seg)}
      material={stdMat(color, { rough, metal, opacity, clearcoat: coat })}
    />
  );
}

/**
 * Surface of revolution around local Y from `[radius, y]` points (cached geometry). Pass `material` for a shared
 * or custom (ref-able) material, or `color`/`rough`/`metal`/`coat` for a cached PBR one.
 */
export function Lathe({
  profile,
  position = [0, 0, 0],
  rotation = [0, 0, 0],
  scale,
  color = '#888888',
  rough = 0.5,
  metal = 0.05,
  coat,
  opacity,
  seg = 24,
  material,
  cast = true,
  bump,
}: {
  profile: Array<[number, number]>;
  position?: V3;
  rotation?: V3;
  scale?: V3;
  color?: string;
  rough?: number;
  metal?: number;
  coat?: number;
  opacity?: number;
  seg?: number;
  material?: THREE.Material;
  cast?: boolean;
  bump?: boolean;
}) {
  return (
    <mesh
      position={position}
      rotation={rotation}
      scale={scale}
      castShadow={cast}
      receiveShadow
      geometry={latheGeo(profile, seg)}
      material={material ?? stdMat(color, { rough, metal, clearcoat: coat, opacity, bump })}
    />
  );
}

/** Axial frame: bridges the first two pins; children are laid out along local +X centred between them. */
export function AxialFrame({
  def,
  children,
}: {
  def: ComponentDefinition;
  children: (len: number, a: V3, b: V3) => React.ReactNode;
}) {
  const a = pinLocal(def, 0);
  const b = pinLocal(def, 1);
  const mid: V3 = [(a[0] + b[0]) / 2, 0, (a[2] + b[2]) / 2];
  const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
  const ang = Math.atan2(b[2] - a[2], b[0] - a[0]);
  const la: V3 = [-len / 2, 0, 0];
  const lb: V3 = [len / 2, 0, 0];
  return (
    <group position={mid} rotation={[0, -ang, 0]}>
      {children(len, la, lb)}
    </group>
  );
}
