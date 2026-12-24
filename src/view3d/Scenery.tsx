import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Environment, Lightformer } from '@react-three/drei';
import * as THREE from 'three';
import {
  benchTexture,
  dropShadowTexture,
  goldMat,
  makeBoardGeo,
  pcbTexture,
  silkTexture,
  stdMat,
} from './materials.ts';
import { Cyl, PrintPlane } from './primitives.tsx';

/**
 * Everything around the circuit: offline studio lighting, the workbench and the solder-masked PCB the parts are
 * mounted on. Purely decorative: nothing here takes pointer events. The board's top surface is at y = 0.
 */

export const SCENE_BG = '#0b0f17';

const BOARD_T = 0.55;
/** Bare-mask band (silkscreen, mounting holes) around the pad grid. */
const MARGIN = 1.1;
const BENCH_Y = -1.05;
const HALF_PI = Math.PI / 2;

export interface BoardRect {
  /** integer scene coordinates of the outermost pad rows/columns */
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

/** Snaps the document bounds outwards to whole grid cells so the pad grid always lines up with component pins. */
export function boardRect(b: { minX: number; maxX: number; minZ: number; maxZ: number }): BoardRect {
  const cx = (b.minX + b.maxX) / 2;
  const cz = (b.minZ + b.maxZ) / 2;
  const w = Math.max(b.maxX - b.minX, 12);
  const d = Math.max(b.maxZ - b.minZ, 9);
  return { x0: Math.floor(cx - w / 2), x1: Math.ceil(cx + w / 2), z0: Math.floor(cz - d / 2), z1: Math.ceil(cz + d / 2) };
}

/** Studio softboxes rendered once into a small cube map (no HDRI download) plus one shadow-casting key light. */
export function StudioLights({
  rect,
  resolution = 128,
  shadows = true,
}: {
  rect: BoardRect;
  resolution?: number;
  shadows?: boolean;
}) {
  const cx = (rect.x0 + rect.x1) / 2;
  const cz = (rect.z0 + rect.z1) / 2;
  const radius = Math.hypot(rect.x1 - rect.x0, rect.z1 - rect.z0) / 2 + 3;
  const lightRef = useRef<THREE.DirectionalLight>(null);
  const target = useMemo(() => new THREE.Object3D(), []);

  useLayoutEffect(() => {
    const light = lightRef.current;
    if (!light) return;
    target.position.set(cx, 0, cz);
    target.updateMatrixWorld();
    light.target = target;
    light.position.set(cx + radius * 0.7, radius * 1.5, cz + radius * 0.85);
    const cam = light.shadow.camera;
    cam.left = -radius;
    cam.right = radius;
    cam.top = radius;
    cam.bottom = -radius;
    cam.near = 0.5;
    cam.far = radius * 4;
    cam.updateProjectionMatrix();
  }, [cx, cz, radius, target]);

  return (
    <>
      <Environment resolution={resolution} frames={1} environmentIntensity={0.85}>
        <color attach="background" args={['#3d4654']} />
        {/* long low panel behind the viewer so front-facing metal (tabs, legs, shields) has something to reflect */}
        <Lightformer intensity={0.9} position={[0, 1.5, 9]} rotation={[0, Math.PI, 0]} scale={[14, 3, 1]} />
        <Lightformer intensity={2.4} position={[0, 6, -1]} rotation={[HALF_PI, 0, 0]} scale={[9, 7, 1]} />
        <Lightformer intensity={1.5} color="#bcd6ff" position={[-7, 2.5, -2]} rotation={[0, HALF_PI, 0]} scale={[8, 1.6, 1]} />
        <Lightformer intensity={1.3} color="#ffdfb8" position={[7, 2.5, 2]} rotation={[0, -HALF_PI, 0]} scale={[6, 2, 1]} />
        <Lightformer form="ring" intensity={1.1} position={[2, 3, 7]} rotation={[0, Math.PI, 0]} scale={2} />
      </Environment>
      <hemisphereLight args={['#cfe0ff', '#1a1c14', 0.35]} />
      <directionalLight
        ref={lightRef}
        color="#fff0dc"
        intensity={2.1}
        castShadow={shadows}
        shadow-mapSize={[1536, 1536]}
        shadow-radius={3.5}
        shadow-bias={-0.0004}
        shadow-normalBias={0.02}
      />
      <directionalLight position={[-12, 8, -9]} intensity={0.4} color="#8fc4ff" />
    </>
  );
}

function Screw({ position }: { position: [number, number, number] }) {
  return (
    <group position={position}>
      <mesh position={[0, 0.004, 0]} rotation={[-HALF_PI, 0, 0]} material={goldMat()}>
        <ringGeometry args={[0.2, 0.46, 24]} />
      </mesh>
      <Cyl r={0.3} h={0.13} rTop={0.24} position={[0, 0.07, 0]} color="#aeb6c1" metal={1} rough={0.28} seg={20} />
      {[0, HALF_PI].map((a) => (
        <mesh key={a} position={[0, 0.138, 0]} rotation={[0, a + 0.5, 0]} material={stdMat('#2b3038', { rough: 0.5, metal: 0.8 })}>
          <boxGeometry args={[0.3, 0.006, 0.065]} />
        </mesh>
      ))}
      {/* brass stand-off down to the bench */}
      <mesh position={[0, (BENCH_Y - BOARD_T) / 2, 0]} material={goldMat()} castShadow>
        <cylinderGeometry args={[0.34, 0.34, -BENCH_Y - BOARD_T, 6]} />
      </mesh>
    </group>
  );
}

export function Board({ rect }: { rect: BoardRect }) {
  const cx = (rect.x0 + rect.x1) / 2;
  const cz = (rect.z0 + rect.z1) / 2;
  // the pad grid reaches half a cell past the outer pads so those are not cut in half
  const gw = rect.x1 - rect.x0 + 1;
  const gd = rect.z1 - rect.z0 + 1;
  const w = gw + MARGIN * 2;
  const d = gd + MARGIN * 2;

  const slab = useMemo(() => makeBoardGeo(w, BOARD_T, d), [w, d]);
  useEffect(() => () => slab.dispose(), [slab]);
  const slabMats = useMemo(
    () => [stdMat('#093d2e', { rough: 0.45, metal: 0.12 }), stdMat('#6d7a3e', { rough: 0.55, metal: 0.05 })],
    [],
  );

  const padMat = useMemo(() => {
    const map = pcbTexture().clone();
    map.repeat.set(gw, gd);
    map.offset.set(0.5, 0.5);
    map.needsUpdate = true;
    return new THREE.MeshStandardMaterial({
      map,
      roughness: 0.46,
      metalness: 0.18,
      envMapIntensity: 0.6,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
  }, [gw, gd]);
  useEffect(
    () => () => {
      padMat.map?.dispose();
      padMat.dispose();
    },
    [padMat],
  );

  const benchSize = Math.max(w, d) * 7;
  const benchMat = useMemo(() => {
    const map = benchTexture().clone();
    map.repeat.set(benchSize / 8, benchSize / 8);
    map.needsUpdate = true;
    return new THREE.MeshStandardMaterial({ map, roughness: 0.92, metalness: 0, envMapIntensity: 0.45 });
  }, [benchSize]);
  useEffect(
    () => () => {
      benchMat.map?.dispose();
      benchMat.dispose();
    },
    [benchMat],
  );

  const silk = stdMat('#dcd9c8', { rough: 0.7, metal: 0 });
  const hx = w / 2 - 0.62;
  const hz = d / 2 - 0.62;
  const lineX = w / 2 - MARGIN + 0.12;
  const lineZ = d / 2 - MARGIN + 0.12;
  const titleW = Math.min(7, w - 3);

  return (
    <group>
      <mesh position={[cx, BENCH_Y, cz]} rotation={[-HALF_PI, 0, 0]} material={benchMat} receiveShadow>
        <planeGeometry args={[benchSize, benchSize]} />
      </mesh>
      <mesh position={[cx + 0.5, BENCH_Y + 0.01, cz + 0.7]} rotation={[-HALF_PI, 0, 0]} raycast={() => null} renderOrder={1}>
        <planeGeometry args={[w * 1.22, d * 1.22]} />
        <meshBasicMaterial map={dropShadowTexture()} transparent opacity={0.75} depthWrite={false} />
      </mesh>
      <mesh position={[cx, -BOARD_T - 0.006, cz]} geometry={slab} material={slabMats} castShadow receiveShadow />
      <mesh position={[cx, -0.002, cz]} rotation={[-HALF_PI, 0, 0]} material={padMat} receiveShadow>
        <planeGeometry args={[gw, gd]} />
      </mesh>
      <group position={[cx, 0, cz]}>
        {/* silkscreen frame, title block and screws */}
        {[-1, 1].map((s) => (
          <group key={s}>
            <mesh position={[0, 0.002, s * lineZ]} material={silk}>
              <boxGeometry args={[w - 2.4, 0.004, 0.07]} />
            </mesh>
            <mesh position={[s * lineX, 0.002, 0]} material={silk}>
              <boxGeometry args={[0.07, 0.004, d - 2.4]} />
            </mesh>
          </group>
        ))}
        <PrintPlane
          tex={silkTexture('ELECLYRA  REV 3.0')}
          w={titleW}
          h={titleW / 8}
          position={[-w / 2 + 1.35 + titleW / 2, 0.004, d / 2 - 0.55]}
        />
        {[-1, 1].flatMap((sx) => [-1, 1].map((sz) => <Screw key={`${sx},${sz}`} position={[sx * hx, 0, sz * hz]} />))}
      </group>
    </group>
  );
}
