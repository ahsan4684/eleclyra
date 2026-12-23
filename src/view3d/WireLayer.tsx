import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { SimRenderData } from '../canvas/renderer.ts';
import type { WireSegment } from '../engine/types.ts';
import { liveSimRef } from '../store/circuitStore.ts';
import { U, pointAlong, polylineMetrics, voltageRgb } from './helpers.ts';
import { stdMat, unitSphere } from './materials.ts';

export const WIRE_Y = 0.17;

const vmaxCache: { arr: Float64Array | null; t: number; v: number } = { arr: null, t: 0, v: 5 };

/** Highest |V| on any net (≥1V), refreshed at most every 250ms so wire colours don't flicker. */
export function getVmax(sim: SimRenderData | null): number {
  if (!sim) return 5;
  const now = performance.now();
  if (vmaxCache.arr === sim.nodeVoltages && now - vmaxCache.t < 250) return vmaxCache.v;
  let v = 1;
  const arr = sim.nodeVoltages;
  for (let i = 0; i < arr.length; i++) {
    const a = Math.abs(arr[i]!);
    if (Number.isFinite(a) && a > v) v = a;
  }
  vmaxCache.arr = arr;
  vmaxCache.t = now;
  vmaxCache.v = v;
  return v;
}

/** One wire (runs, bends and the two drops to the pads) as a single geometry: one draw call per wire. */
export function buildWireGeometry(points: WireSegment['points'], r: number): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  const at = (p: { x: number; y: number }, y = WIRE_Y) => new THREE.Vector3(U(p.x), y, U(p.y));
  const up = new THREE.Vector3(0, 1, 0);
  for (let i = 1; i < points.length; i++) {
    const a = at(points[i - 1]!);
    const b = at(points[i]!);
    const dir = b.clone().sub(a);
    const len = dir.length();
    if (len < 1e-6) continue;
    const g = new THREE.CylinderGeometry(r, r, len, 8, 1, true);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, dir.normalize()));
    const mid = a.add(b).multiplyScalar(0.5);
    parts.push(g.translate(mid.x, mid.y, mid.z));
  }
  points.forEach((p, i) => {
    const end = i === 0 || i === points.length - 1;
    const v = at(p);
    parts.push(new THREE.SphereGeometry(r, 8, 6).translate(v.x, v.y, v.z));
    if (end) parts.push(new THREE.CylinderGeometry(r, r, WIRE_Y, 8, 1, true).translate(v.x, WIRE_Y / 2, v.z));
  });
  const merged = parts.length ? mergeGeometries(parts) : null;
  for (const g of parts) g.dispose();
  return merged;
}

interface WireMeshProps {
  wire: WireSegment;
  selected: boolean;
  hovered: boolean;
  onDown: (wireId: string, e: { stopPropagation: () => void; nativeEvent: PointerEvent }) => void;
  onHover: (wireId: string | null) => void;
}

function WireMesh({ wire, selected, hovered, onDown, onHover }: WireMeshProps) {
  const material = useMemo(
    // glossy PVC insulation rather than bare metal, so the voltage colour stays readable under the studio lights
    () => new THREE.MeshStandardMaterial({ color: '#38bdf8', roughness: 0.28, metalness: 0.12 }),
    [],
  );
  useEffect(() => () => material.dispose(), [material]);
  const r = selected ? 0.12 : 0.09;
  const geometry = useMemo(() => buildWireGeometry(wire.points, r), [wire.points, r]);
  useEffect(() => () => geometry?.dispose(), [geometry]);

  useFrame(() => {
    const sim = liveSimRef.current;
    const node = sim?.wireToNode[wire.id];
    const v = sim && node !== undefined ? (sim.nodeVoltages[node] ?? 0) : 0;
    const [cr, cg, cb] = voltageRgb(v, getVmax(sim));
    material.color.setRGB(cr, cg, cb);
    const boost = selected ? 0.9 : hovered ? 0.55 : 0.25;
    material.emissive.setRGB(cr * boost, cg * boost, cb * boost);
    if (selected) material.emissive.setRGB(1, 1, 1).multiplyScalar(0.55).lerp(material.color, 0.4);
  });

  return (
    <group
      onPointerDown={(e) => {
        if (e.nativeEvent.button !== 0) return;
        onDown(wire.id, e);
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        onHover(wire.id);
      }}
      onPointerOut={() => onHover(null)}
    >
      {geometry && <mesh geometry={geometry} material={material} castShadow />}
    </group>
  );
}

export function WireLayer({
  wires,
  selectedWireIds,
  hoveredWireId,
  onWireDown,
  onWireHover,
}: {
  wires: WireSegment[];
  selectedWireIds: string[];
  hoveredWireId: string | null;
  onWireDown: WireMeshProps['onDown'];
  onWireHover: WireMeshProps['onHover'];
}) {
  const sel = useMemo(() => new Set(selectedWireIds), [selectedWireIds]);
  return (
    <>
      {wires.map((w) => (
        <WireMesh
          key={w.id}
          wire={w}
          selected={sel.has(w.id)}
          hovered={hoveredWireId === w.id}
          onDown={onWireDown}
          onHover={onWireHover}
        />
      ))}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Current-flow beads (all wires drawn through one InstancedMesh)
// ---------------------------------------------------------------------------------------------

const MAX_BEADS = 2400;

export function CurrentBeads({ wires }: { wires: WireSegment[] }) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const metrics = useMemo(() => wires.map((w) => polylineMetrics(w.points)), [wires]);
  const phases = useRef<Float32Array>(new Float32Array(0));
  const dummy = useMemo(() => new THREE.Object3D(), []);

  useEffect(() => {
    phases.current = new Float32Array(wires.length);
  }, [wires]);

  useFrame((_, dt) => {
    const mesh = meshRef.current;
    const sim = liveSimRef.current;
    if (!mesh) return;
    if (!sim) {
      mesh.count = 0;
      return;
    }
    const step = Math.min(dt, 0.12);
    let n = 0;
    for (let wi = 0; wi < wires.length && n < MAX_BEADS; wi++) {
      const I = sim.wireCurrents[wi] ?? 0;
      const aI = Math.abs(I);
      const m = metrics[wi]!;
      if (aI < 2e-6 || m.total < 0.05) continue;
      const speed = Math.sign(I) * (0.5 + Math.min(3.5, 0.9 * Math.log10(1 + aI / 1e-5)));
      const spacing = 0.85;
      const count = Math.max(1, Math.min(60, Math.floor(m.total / spacing)));
      const gap = m.total / count;
      const ph = (((phases.current[wi] ?? 0) + speed * step) % gap + gap) % gap;
      phases.current[wi] = ph;
      const pts = wires[wi]!.points;
      for (let k = 0; k < count && n < MAX_BEADS; k++) {
        const s = ph + k * gap;
        const p = pointAlong(pts, m, s);
        dummy.position.set(U(p.x), WIRE_Y + 0.08, U(p.y));
        const sc = 0.55 + Math.min(0.5, aI * 20);
        dummy.scale.setScalar(sc);
        dummy.updateMatrix();
        mesh.setMatrixAt(n++, dummy.matrix);
      }
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, MAX_BEADS]} frustumCulled={false} raycast={() => null}>
      <sphereGeometry args={[0.1, 8, 6]} />
      <meshBasicMaterial color="#fde68a" toneMapped={false} />
    </instancedMesh>
  );
}

const junctionMat = () =>
  stdMat('#e0b84a', { metal: 0.9, rough: 0.3, emissive: '#7c5a10', emissiveIntensity: 0.4 });

/** Solder-blob junction markers where 3+ branches meet (positions come from the compiled netlist). */
export function Junctions() {
  const [pts, setPts] = useState<Array<{ x: number; y: number }>>([]);
  const sigRef = useRef('');
  useFrame(() => {
    const j = liveSimRef.current?.junctions;
    if (!j) return;
    // The worker sends a fresh array every snapshot; only re-render when the points really change.
    const sig = j.map((p) => `${p.x},${p.y}`).join(';');
    if (sig !== sigRef.current) {
      sigRef.current = sig;
      setPts(j);
    }
  });
  return (
    <>
      {pts.map((p, i) => (
        <mesh key={i} position={[U(p.x), WIRE_Y, U(p.y)]} scale={0.17} geometry={unitSphere()} material={junctionMat()} />
      ))}
    </>
  );
}
