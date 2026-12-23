import { useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { getAllWorldPins } from '../engine/catalog.ts';
import type { ComponentDefinition, PlacedComponent } from '../engine/types.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import { U, selectionBox } from './helpers.ts';
import { contactShadowTexture, goldMat, padRingGeo, solderGeo, solderMat, unitPlane } from './materials.ts';

/**
 * Things every part repeats (solder joints, pads, contact shadows), each drawn as one instanced mesh for the whole
 * board. None of them takes pointer events; pins keep their own invisible hit targets.
 */

interface Entry {
  comp: PlacedComponent;
  def: ComponentDefinition;
}

const noRaycast = () => null;

/** Buffer size in powers of two, so adding a part rarely has to recreate the mesh. */
const capacityFor = (n: number): number => 2 ** Math.ceil(Math.log2(Math.max(16, n)));

function Instances({
  matrices,
  geometry,
  material,
  receiveShadow = false,
  renderOrder = 0,
}: {
  matrices: THREE.Matrix4[];
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  receiveShadow?: boolean;
  renderOrder?: number;
}) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const capacity = capacityFor(matrices.length);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.count = matrices.length;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [matrices, capacity, geometry, material]);
  return (
    <instancedMesh
      ref={ref}
      args={[geometry, material, capacity]}
      receiveShadow={receiveShadow}
      renderOrder={renderOrder}
      raycast={noRaycast}
    />
  );
}

/** Plated pad plus solder fillet under every component pin. */
export function SolderJoints({ entries, customIcs }: { entries: Entry[]; customIcs?: Record<string, CustomIcDefinition> }) {
  const matrices = useMemo(() => {
    const out: THREE.Matrix4[] = [];
    for (const { comp } of entries) {
      for (const p of getAllWorldPins(comp, customIcs)) out.push(new THREE.Matrix4().makeTranslation(U(p.x), 0, U(p.y)));
    }
    return out;
  }, [entries, customIcs]);
  return (
    <>
      <Instances matrices={matrices} geometry={padRingGeo()} material={goldMat()} receiveShadow />
      <Instances matrices={matrices} geometry={solderGeo()} material={solderMat()} />
    </>
  );
}

const shadowMats = new Map<number, THREE.MeshBasicMaterial>();
/** Soft fake ambient occlusion (no extra render pass). */
function contactMat(opacity: number): THREE.MeshBasicMaterial {
  let m = shadowMats.get(opacity);
  if (!m) {
    m = new THREE.MeshBasicMaterial({
      map: contactShadowTexture(),
      transparent: true,
      opacity,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    shadowMats.set(opacity, m);
  }
  return m;
}

export function ContactShadows({ entries, opacity }: { entries: Entry[]; opacity: number }) {
  const matrices = useMemo(() => {
    const dummy = new THREE.Object3D();
    const flat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
    const turn = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    return entries.map(({ comp, def }) => {
      const b = selectionBox(def);
      turn.setFromAxisAngle(up, (-comp.rotation * Math.PI) / 180);
      dummy.position.set(b.cx, 0.008, b.cz).applyQuaternion(turn);
      dummy.position.x += U(comp.x);
      dummy.position.z += U(comp.y);
      dummy.quaternion.copy(turn).multiply(flat);
      dummy.scale.set(Math.max(1, b.hx * 2 - 0.8), Math.max(0.9, b.hz * 2 - 0.8), 1);
      dummy.updateMatrix();
      return dummy.matrix.clone();
    });
  }, [entries]);
  return <Instances matrices={matrices} geometry={unitPlane()} material={contactMat(opacity)} renderOrder={1} />;
}
