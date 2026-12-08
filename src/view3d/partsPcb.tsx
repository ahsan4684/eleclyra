import { useLayoutEffect, useRef } from 'react';
import * as THREE from 'three';
import { U } from './helpers.ts';
import { boxGeo, goldMat } from './materials.ts';
import { Box, Cyl, type PartProps, type V3 } from './primitives.tsx';

/**
 * Small reusable pieces for breakout modules and development boards: solder-masked PCB, SMD parts, headers,
 * connectors, heat-sinks. Every piece is built from cached geometries / shared materials.
 */

const HALF_PI = Math.PI / 2;

/** Solder-masked board with bevelled edges, corner mounting holes (gold ring + drill) and a glossy finish. */
export function PcbBoard({
  hx,
  hz,
  y = 0.42,
  t = 0.16,
  color,
  holes = true,
}: {
  hx: number;
  hz: number;
  y?: number;
  t?: number;
  color: string;
  holes?: boolean;
}) {
  const top = y + t / 2;
  const hxo = Math.max(0.6, hx - 0.55);
  const hzo = Math.max(0.6, hz - 0.55);
  return (
    <group>
      <Box size={[hx * 2, t, hz * 2]} position={[0, y, 0]} color={color} rough={0.36} metal={0.1} radius={0.1} coat={0.4} />
      {holes &&
        hx > 1.6 &&
        hz > 1.6 &&
        [
          [-1, -1],
          [1, -1],
          [-1, 1],
          [1, 1],
        ].map(([sx, sz]) => (
          <group key={`${sx},${sz}`} position={[sx! * hxo, top + 0.004, sz! * hzo]}>
            <Cyl r={0.3} h={0.008} color="#d9b340" metal={1} rough={0.3} seg={18} cast={false} />
            <Cyl r={0.17} h={0.012} position={[0, 0.002, 0]} color="#07100c" rough={0.9} seg={14} cast={false} />
          </group>
        ))}
    </group>
  );
}

/** Surface-mount IC with a pin-1 dot. */
export function SmdChip({
  position,
  size = [0.9, 0.16, 0.9],
  color = '#17181c',
  rotation = 0,
}: {
  position: V3;
  size?: V3;
  color?: string;
  rotation?: number;
}) {
  return (
    <group position={position} rotation={[0, rotation, 0]}>
      <Box size={size} position={[0, size[1] / 2, 0]} color={color} rough={0.45} radius={0.03} bump />
      {/* leads along the long edges */}
      {[-1, 1].map((s) => (
        <Box key={s} size={[size[0] * 0.92, 0.035, 0.08]} position={[0, 0.03, s * (size[2] / 2 + 0.03)]} color="#cdd1d6" metal={1} rough={0.3} radius={0.005} cast={false} />
      ))}
      <mesh position={[-size[0] * 0.33, size[1] + 0.003, -size[2] * 0.33]} rotation={[-HALF_PI, 0, 0]}>
        <circleGeometry args={[0.05, 10]} />
        <meshStandardMaterial color="#9aa0a8" roughness={0.6} />
      </mesh>
    </group>
  );
}

/** 0603-style SMD resistor / capacitor. */
export function Smd({ position, rotation = 0, color = '#2a2623', w = 0.36, d = 0.2 }: { position: V3; rotation?: number; color?: string; w?: number; d?: number }) {
  return (
    <group position={position} rotation={[0, rotation, 0]}>
      <Box size={[w, 0.1, d]} position={[0, 0.05, 0]} color={color} rough={0.5} radius={0.015} cast={false} />
      {[-1, 1].map((s) => (
        <Box key={s} size={[w * 0.22, 0.115, d * 1.02]} position={[s * w * 0.4, 0.0575, 0]} color="#cdd1d6" metal={1} rough={0.3} radius={0.01} cast={false} />
      ))}
    </group>
  );
}

/** Radial aluminium electrolytic on a module (dark sleeve, polarity stripe, silver top). */
export function ElectroCan({ position, r = 0.4, h = 0.9, color = '#15171c' }: { position: V3; r?: number; h?: number; color?: string }) {
  return (
    <group position={position}>
      <Cyl r={r} h={h} position={[0, h / 2, 0]} color={color} rough={0.35} coat={0.5} seg={20} />
      <Cyl r={r * 0.96} h={0.03} position={[0, h + 0.005, 0]} color="#c9ced6" metal={1} rough={0.35} seg={20} cast={false} />
      <Box size={[0.04, h * 0.85, r * 0.9]} position={[-r * 0.99, h * 0.5, 0]} color="#d5dae1" rough={0.4} radius={0.01} cast={false} />
    </group>
  );
}

/** Male pin-header posts for every pin of a board (single instanced draw call). */
export function PinPosts({ def, y = 0.92, h = 0.65, size = 0.12 }: { def: PartProps['def']; y?: number; h?: number; size?: number }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    const d = new THREE.Object3D();
    def.pins.forEach((p, i) => {
      d.position.set(U(p.dx), y, U(p.dy));
      d.updateMatrix();
      m.setMatrixAt(i, d.matrix);
    });
    m.count = def.pins.length;
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
  }, [def, y]);
  return <instancedMesh ref={ref} args={[boxGeo(size, h, size, 0.01), goldMat(), Math.max(1, def.pins.length)]} castShadow />;
}

/** Black plastic header housings (one strip per pin column / row). */
export function HeaderStrips({ def, hz, y }: { def: PartProps['def']; hz: number; y: number }) {
  const xs = Array.from(new Set(def.pins.map((p) => U(p.dx))));
  return (
    <>
      {xs.map((x) => {
        const zs = def.pins.filter((p) => U(p.dx) === x).map((p) => U(p.dy));
        const z0 = Math.min(...zs);
        const z1 = Math.max(...zs);
        return (
          <Box
            key={x}
            size={[0.42, 0.5, Math.min(hz * 2 - 0.6, z1 - z0 + 0.8)]}
            position={[x, y, (z0 + z1) / 2]}
            color="#14151a"
            rough={0.45}
            radius={0.04}
            bump
          />
        );
      })}
    </>
  );
}

/** USB receptacle: steel shell with dark opening facing -Z (use `rotation` to turn it). */
export function UsbPort({
  position,
  size = [1.9, 1.0, 2.2],
  rotation = 0,
}: {
  position: V3;
  size?: V3;
  rotation?: number;
}) {
  const [w, h, d] = size;
  return (
    <group position={position} rotation={[0, rotation, 0]}>
      <Box size={size} position={[0, h / 2, 0]} color="#c9ced6" metal={1} rough={0.28} radius={0.05} />
      <Box size={[w * 0.78, h * 0.62, 0.05]} position={[0, h * 0.5, -d / 2 - 0.005]} color="#06070a" rough={0.8} radius={0.01} cast={false} />
      <Box size={[w * 0.56, h * 0.12, 0.06]} position={[0, h * 0.5, -d / 2 - 0.012]} color="#a9824a" metal={0.6} rough={0.4} radius={0.01} cast={false} />
    </group>
  );
}

/** DC barrel jack. */
export function BarrelJack({ position, rotation = 0 }: { position: V3; rotation?: number }) {
  return (
    <group position={position} rotation={[0, rotation, 0]}>
      <Box size={[1.7, 1.15, 2.1]} position={[0, 0.575, 0]} color="#17181c" rough={0.4} radius={0.08} coat={0.3} />
      <mesh position={[0, 0.62, -1.06]}>
        <circleGeometry args={[0.38, 20]} />
        <meshStandardMaterial color="#030304" roughness={0.9} side={THREE.DoubleSide} />
      </mesh>
      <Cyl r={0.12} h={0.04} position={[0, 0.62, -1.04]} rotation={[HALF_PI, 0, 0]} color="#c9ced6" metal={1} rough={0.3} seg={10} cast={false} />
    </group>
  );
}

/** Tactile push-button (reset). */
export function TactileButton({ position, color = '#e11d2a' }: { position: V3; color?: string }) {
  return (
    <group position={position}>
      <Box size={[0.8, 0.28, 0.8]} position={[0, 0.14, 0]} color="#c3c8d0" metal={1} rough={0.32} radius={0.04} />
      <Cyl r={0.2} h={0.16} position={[0, 0.34, 0]} color={color} rough={0.3} coat={0.6} seg={16} />
    </group>
  );
}

/** Finned black-anodised heat-sink. */
export function HeatSink({ position, w = 1.9, d = 1.2, h = 1.2, fins = 6, rotation = 0 }: { position: V3; w?: number; d?: number; h?: number; fins?: number; rotation?: number }) {
  const t = Math.max(0.05, (w / fins) * 0.4);
  return (
    <group position={position} rotation={[0, rotation, 0]}>
      <Box size={[w, 0.12, d]} position={[0, 0.06, 0]} color="#23262c" metal={0.85} rough={0.45} radius={0.02} />
      {Array.from({ length: fins }, (_, i) => (
        <Box
          key={i}
          size={[t, h, d]}
          position={[-w / 2 + t / 2 + (i * (w - t)) / Math.max(1, fins - 1), 0.12 + h / 2, 0]}
          color="#2c3037"
          metal={0.85}
          rough={0.5}
          radius={0.01}
        />
      ))}
    </group>
  );
}

/** Blue two-way screw terminal block (motor / power inputs). */
export function ScrewTerminal({ position, rotation = 0, ways = 2 }: { position: V3; rotation?: number; ways?: number }) {
  const w = ways * 0.9;
  return (
    <group position={position} rotation={[0, rotation, 0]}>
      <Box size={[w, 1.0, 1.1]} position={[0, 0.5, 0]} color="#1d54c7" rough={0.35} radius={0.08} coat={0.5} />
      {Array.from({ length: ways }, (_, i) => {
        const x = (i - (ways - 1) / 2) * 0.9;
        return (
          <group key={i} position={[x, 1.0, 0.0]}>
            <Cyl r={0.26} h={0.05} position={[0, 0.02, 0]} color="#d0d5db" metal={1} rough={0.3} seg={16} />
            <Box size={[0.36, 0.04, 0.07]} position={[0, 0.06, 0]} color="#383d46" metal={0.7} rough={0.4} radius={0.01} cast={false} />
          </group>
        );
      })}
    </group>
  );
}

/** Blue multi-turn trimmer (buck/boost modules). */
export function Trimmer({ position }: { position: V3 }) {
  return (
    <group position={position}>
      <Box size={[1.4, 0.8, 0.7]} position={[0, 0.4, 0]} color="#1c52c9" rough={0.35} radius={0.06} coat={0.5} />
      <Cyl r={0.22} h={0.06} position={[0.4, 0.82, 0]} color="#c9a227" metal={1} rough={0.28} seg={14} />
    </group>
  );
}

/** Round metal-can component (ultrasonic transducer, relay can, buzzer) seen from above with a mesh grille. */
export function MeshCan({ position, r = 0.78, h = 0.9 }: { position: V3; r?: number; h?: number }) {
  return (
    <group position={position}>
      <Cyl r={r} h={h} position={[0, h / 2, 0]} color="#aab2bd" metal={1} rough={0.35} seg={28} />
      <Cyl r={r * 0.86} h={0.04} position={[0, h + 0.005, 0]} color="#0a0c10" rough={0.55} seg={28} cast={false} />
      <Cyl r={r * 0.62} h={0.03} position={[0, h + 0.03, 0]} color="#23272f" metal={0.7} rough={0.5} seg={20} cast={false} />
    </group>
  );
}
