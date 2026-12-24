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

const Designator = memo(function Designator({ x, z, text }: { x: number; z: number; text: string }) {
  const tex = useLabelTexture([text], { fg: '#f1efe2' }, [320, 64]);
  return (
    <mesh position={[x, 0.014, z]} rotation={[-Math.PI / 2, 0, 0]} raycast={noRaycast} renderOrder={2}>
      <planeGeometry args={[3.6, 0.72]} />
      <meshBasicMaterial map={tex} transparent depthWrite={false} polygonOffset polygonOffsetFactor={-4} polygonOffsetUnits={-4} />
    </mesh>
  );
});

/** Parts whose legs are easy to mix up: their pin names are printed on the board beside each pin. */
const POLAR_TYPES = new Set(['led', 'diode', 'zener', 'npn_bjt', 'pnp_bjt', 'nmos', 'pmos']);

const PinLegend = memo(function PinLegend({ x, z, text }: { x: number; z: number; text: string }) {
  const tex = useLabelTexture([text], { fg: '#ffe08a' }, [128, 64]);
  return (
    <mesh position={[x, 0.016, z]} rotation={[-Math.PI / 2, 0, 0]} raycast={noRaycast} renderOrder={2}>
      <planeGeometry args={[1.4, 0.7]} />
      <meshBasicMaterial map={tex} transparent depthWrite={false} polygonOffset polygonOffsetFactor={-4} polygonOffsetUnits={-4} />
    </mesh>
  );
});

function pinLegends({ comp, def }: Entry) {
  const kind = resolveModelKind(comp, def);
  if (!POLAR_TYPES.has(comp.type) && kind !== 'to92' && kind !== 'to220') return null;
  const a = (-comp.rotation * Math.PI) / 180;
  return def.pins.map((p) => {
    // beside the pin: behind a horizontal leg, to the right of a vertical one
    const lx = U(p.dx) + (p.dy === 0 ? 0 : 0.55);
    const lz = U(p.dy) - (p.dy === 0 ? 0.55 : 0);
    const x = U(comp.x) + lx * Math.cos(a) + lz * Math.sin(a);
    const z = U(comp.y) - lx * Math.sin(a) + lz * Math.cos(a);
    return <PinLegend key={`${comp.id}:${p.id}`} x={x} z={z} text={p.label} />;
  });
}

export const Designators = memo(function Designators({ entries }: { entries: Entry[] }) {
  return (
    <>
      {entries.map(pinLegends)}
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
