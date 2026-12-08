import { describe, expect, it } from 'vitest';
import type { PlacedComponent, WireSegment } from '../engine/types.ts';
import {
  hitTestComponent,
  hitTestPin,
  hitTestWire,
  routeOrthogonalWire,
  simplifyPolyline,
  snapToGrid,
} from './router.ts';

describe('Canvas Orthogonal Router & Hit Testing', () => {
  it('snaps coordinates cleanly to 20px grid and simplifies collinear vertices', () => {
    expect(snapToGrid(31)).toBe(40);
    expect(snapToGrid(29)).toBe(20);
    const simple = simplifyPolyline([
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 60 },
      { x: 100, y: 120 },
    ]);
    expect(simple).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 120 },
    ]);
  });

  it('routes orthogonal L/Z paths and hit-tests pins, components, and wires accurately', () => {
    const comps: PlacedComponent[] = [
      { id: 'r1', type: 'resistor', label: 'R1', x: 100, y: 100, rotation: 0, props: { resistance: 220 } },
    ];
    const wires: WireSegment[] = [
      { id: 'w1', points: [{ x: 140, y: 100 }, { x: 240, y: 100 }, { x: 240, y: 180 }] },
    ];

    const route = routeOrthogonalWire({ x: 0, y: 0 }, { x: 80, y: 60 }, true, []);
    expect(route).toEqual([{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 60 }]);

    const pin = hitTestPin({ x: 63, y: 102 }, comps);
    expect(pin?.pinId).toBe('a');

    const comp = hitTestComponent({ x: 105, y: 98 }, comps);
    expect(comp?.id).toBe('r1');

    const wire = hitTestWire({ x: 190, y: 102 }, wires);
    expect(wire?.wire.id).toBe('w1');
    expect(wire?.snappedPoint).toEqual({ x: 200, y: 100 });
  });
});
