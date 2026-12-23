import { memo } from 'react';
import type { ComponentDefinition, PlacedComponent } from '../engine/types.ts';
import { U, resolveModelKind, selectionBox } from './helpers.ts';
import { designatorText } from './designatorText.ts';
import { useLabelTexture } from './primitives.tsx';

/** Silkscreen name (and value) printed on the board just in front of each part. */

interface Entry {
  comp: PlacedComponent;
  def: ComponentDefinition;
}

const noRaycast = () => null;

function Designator({ x, z, text }: { x: number; z: number; text: string }) {
  const tex = useLabelTexture([text], { fg: '#f1efe2' }, [320, 64]);
  return (
    <mesh position={[x, 0.014, z]} rotation={[-Math.PI / 2, 0, 0]} raycast={noRaycast} renderOrder={2}>
      <planeGeometry args={[3.6, 0.72]} />
      <meshBasicMaterial map={tex} transparent depthWrite={false} polygonOffset polygonOffsetFactor={-4} polygonOffsetUnits={-4} />
    </mesh>
  );
}

export const Designators = memo(function Designators({ entries }: { entries: Entry[] }) {
  return (
    <>
      {entries.map(({ comp, def }) => {
        const kind = resolveModelKind(comp, def);
        // boards and modules carry their own silkscreen; ground symbols need no name
        if (kind === 'ground' || kind === 'sensor_module' || kind.startsWith('board_')) return null;
        const b = selectionBox(def);
        const quarter = comp.rotation === 90 || comp.rotation === 270;
        const a = (-comp.rotation * Math.PI) / 180;
        const x = U(comp.x) + b.cx * Math.cos(a) + b.cz * Math.sin(a);
        const z = U(comp.y) - b.cx * Math.sin(a) + b.cz * Math.cos(a) + (quarter ? b.hx : b.hz) + 0.1;
        return <Designator key={comp.id} x={x} z={z} text={designatorText(comp)} />;
      })}
    </>
  );
});
