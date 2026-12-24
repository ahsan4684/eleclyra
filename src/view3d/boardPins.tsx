import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { ComponentDefinition } from '../engine/types.ts';
import { U } from './helpers.ts';

/** Height of the clickable header-pin top: above the board and its sockets so nothing blocks the click */
export const BOARD_PIN_Y = 1.05;

const PX = 56; // texture pixels per scene unit (one unit = one header pitch)

/**
 * The pin names printed on the board, one texture per board: left-header names read rightwards from their pin,
 * right-header names read leftwards, exactly like the silkscreen of a real development board.
 */
/** `y` lowers the print onto a module PCB, which has no header sockets. */
export function BoardPinLabels({ def, y: height = BOARD_PIN_Y - 0.06 }: { def: ComponentDefinition; y?: number }) {
  const label = useMemo(() => {
    if (typeof document === 'undefined') return null;
    const halfX = Math.max(...def.pins.map((p) => Math.abs(U(p.dx)))) + 0.6;
    const edgeX = halfX - 0.6;
    const halfZ = Math.max(...def.pins.map((p) => Math.abs(U(p.dy)))) + 0.6;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(halfX * 2 * PX);
    canvas.height = Math.ceil(halfZ * 2 * PX);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.font = `600 ${Math.round(PX * 0.46)}px ui-monospace, monospace`;
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(2,6,23,0.85)';
    ctx.fillStyle = '#f8fafc';
    for (const p of def.pins) {
      const x = (U(p.dx) + halfX) * PX;
      const y = (U(p.dy) + halfZ) * PX;
      // pins along the top or bottom edge are named upwards/downwards so neighbours do not collide
      const endRow = Math.abs(U(p.dy)) / (halfZ - 0.6 || 1) > Math.abs(U(p.dx)) / (edgeX || 1);
      // text runs from the pin towards the middle of the board
      const start = endRow ? p.dy > 0 : p.dx < 0;
      ctx.textAlign = start ? 'left' : 'right';
      const off = start ? PX * 0.45 : -PX * 0.45;
      ctx.save();
      ctx.translate(x, y);
      if (endRow) ctx.rotate(-Math.PI / 2);
      ctx.strokeText(p.label, off, 0);
      ctx.fillText(p.label, off, 0);
      ctx.restore();
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return { texture, width: halfX * 2, depth: halfZ * 2 };
  }, [def]);

  useEffect(() => () => label?.texture.dispose(), [label]);
  if (!label) return null;
  return (
    <mesh position={[0, height, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={() => null} renderOrder={3}>
      <planeGeometry args={[label.width, label.depth]} />
      <meshBasicMaterial map={label.texture} transparent depthWrite={false} toneMapped={false} />
    </mesh>
  );
}

const postGeo = new THREE.CylinderGeometry(0.07, 0.07, BOARD_PIN_Y, 8);
const capGeo = new THREE.SphereGeometry(0.15, 12, 8);
const goldMat = new THREE.MeshStandardMaterial({ color: '#e0b84a', metalness: 0.85, roughness: 0.3 });
const hotMat = new THREE.MeshStandardMaterial({ color: '#22d3ee', emissive: '#22d3ee', emissiveIntensity: 0.7 });

/** Gold header pin standing out of the board; lights up while hovered */
export function BoardPinPost({ x, z, hot }: { x: number; z: number; hot: boolean }) {
  return (
    <group position={[x, 0, z]}>
      <mesh position={[0, BOARD_PIN_Y / 2, 0]} geometry={postGeo} material={goldMat} raycast={() => null} />
      <mesh position={[0, BOARD_PIN_Y, 0]} scale={hot ? 1.4 : 1} geometry={capGeo} material={hot ? hotMat : goldMat} raycast={() => null} />
    </group>
  );
}
