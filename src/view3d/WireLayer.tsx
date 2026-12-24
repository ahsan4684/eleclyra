import { memo, useEffect, useMemo, useRef, useState } from 'react';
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

/**
 * A header pin on top of a PCB: a wire ending there runs above the board and drops onto the pin.
 * The box is the board's footprint in document units; `run` and `tip` are scene heights.
 */
export interface PinLift {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  run: number;
  tip: number;
}

/** Keyed by the pin's document position, `x,y`. */
export type PinLifts = Map<string, PinLift>;

type Pt = WireSegment['points'][number];

const liftAt = (lifts: PinLifts, p: Pt | undefined) => (p ? lifts.get(`${p.x},${p.y}`) : undefined);

const inside = (l: PinLift, p: Pt) => p.x >= l.x0 && p.x <= l.x1 && p.y >= l.y0 && p.y <= l.y1;

/** Wire height over a point, given the raised pins at its two ends. */
function heightAt(p: Pt, ends: PinLift[]): number {
  let y = WIRE_Y;
  for (const l of ends) if (l.run > y && inside(l, p)) y = l.run;
  return y;
}

/** The wire's centre line: it rises just outside a board's edge and stays above the board up to the pin. */
function wirePath(points: Pt[], ends: PinLift[]): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  const push = (p: Pt, y: number) => {
    const v = new THREE.Vector3(U(p.x), y, U(p.y));
    if (!out.length || out[out.length - 1]!.distanceToSquared(v) > 1e-10) out.push(v);
  };
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    // split the segment where it crosses a board edge
    const cuts = [0, 1];
    for (const l of ends) {
      for (const t of [(l.x0 - a.x) / (b.x - a.x), (l.x1 - a.x) / (b.x - a.x), (l.y0 - a.y) / (b.y - a.y), (l.y1 - a.y) / (b.y - a.y)]) {
        if (t > 0 && t < 1) cuts.push(t);
      }
    }
    cuts.sort((m, n) => m - n);
    const at = (t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    for (let k = 1; k < cuts.length; k++) {
      const y = heightAt(at((cuts[k - 1]! + cuts[k]!) / 2), ends);
      push(at(cuts[k - 1]!), y);
      push(at(cuts[k]!), y);
    }
  }
  return out;
}

/** One wire (runs, bends and the two drops to the pads) as a single geometry: one draw call per wire. */
export function buildWireGeometry(points: WireSegment['points'], r: number, lifts?: PinLifts): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  const first = lifts && liftAt(lifts, points[0]);
  const last = lifts && liftAt(lifts, points[points.length - 1]);
  const ends = [first, last].filter((l): l is PinLift => !!l);
  const path = wirePath(points, ends);
  const parts: THREE.BufferGeometry[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  const tube = (a: THREE.Vector3, b: THREE.Vector3) => {
    const dir = b.clone().sub(a);
    const len = dir.length();
    if (len < 1e-6) return;
    const g = new THREE.CylinderGeometry(r, r, len, 8, 1, true);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, dir.normalize()));
    parts.push(g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2));
  };
  const ball = (v: THREE.Vector3) => parts.push(new THREE.SphereGeometry(r, 8, 6).translate(v.x, v.y, v.z));
  path.forEach((v, i) => {
    ball(v);
    if (i) tube(path[i - 1]!, v);
  });
  // the drop at each end: onto the header pin from above, or down to the pad
  [first, last].forEach((l, i) => {
    const v = path[i ? path.length - 1 : 0];
    if (v) tube(v, new THREE.Vector3(v.x, l ? l.tip : 0, v.z));
  });
  const merged = parts.length ? mergeGeometries(parts) : null;
  for (const g of parts) g.dispose();
  return merged;
}

interface WireMeshProps {
  wire: WireSegment;
  lifts: PinLifts;
  selected: boolean;
  hovered: boolean;
  onDown: (wireId: string, e: { stopPropagation: () => void; nativeEvent: PointerEvent }) => void;
  onHover: (wireId: string | null) => void;
}

const WireMesh = memo(function WireMesh({ wire, lifts, selected, hovered, onDown, onHover }: WireMeshProps) {
  const material = useMemo(
    // glossy PVC insulation rather than bare metal, so the voltage colour stays readable under the studio lights
    () => new THREE.MeshStandardMaterial({ color: '#38bdf8', roughness: 0.28, metalness: 0.12 }),
    [],
  );
  useEffect(() => () => material.dispose(), [material]);
  const r = selected ? 0.12 : 0.09;
  // only this wire's own two ends matter, so moving an unrelated part does not rebuild it
  const liftKey = JSON.stringify([liftAt(lifts, wire.points[0]), liftAt(lifts, wire.points[wire.points.length - 1])]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const geometry = useMemo(() => buildWireGeometry(wire.points, r, lifts), [wire.points, r, liftKey]);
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
});

export function WireLayer({
  wires,
  lifts,
  selectedWireIds,
  hoveredWireId,
  onWireDown,
  onWireHover,
}: {
  wires: WireSegment[];
  lifts: PinLifts;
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
          lifts={lifts}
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

export function CurrentBeads({ wires, lifts }: { wires: WireSegment[]; lifts: PinLifts }) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const metrics = useMemo(() => wires.map((w) => polylineMetrics(w.points)), [wires]);
  const raised = useMemo(
    () => wires.map((w) => [liftAt(lifts, w.points[0]), liftAt(lifts, w.points[w.points.length - 1])].filter((l): l is PinLift => !!l)),
    [wires, lifts],
  );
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
        dummy.position.set(U(p.x), heightAt(p, raised[wi]!) + 0.08, U(p.y));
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
  const seenRef = useRef<unknown>(null);
  useFrame(() => {
    const j = liveSimRef.current?.junctions;
    if (!j || j === seenRef.current) return;
    seenRef.current = j;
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
