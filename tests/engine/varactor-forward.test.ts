import { describe, expect, it } from 'vitest';
import type { PlacedComponent } from '../../src/engine/types.ts';
import {
  evaluateVaractorCapacitance,
  evaluateVaractorConduction,
} from '../../src/engine/models/semiconductors.ts';

const bb112 = {
  id: 'D1',
  type: 'varactor',
  props: { cj0: 500e-12, gamma: 0.5 },
} as unknown as PlacedComponent;

describe('varactor DC behaviour', () => {
  it('conducts forward like a silicon diode', () => {
    const fwd = evaluateVaractorConduction(bb112, 0.7);
    expect(fwd.id).toBeGreaterThan(1e-3);
    expect(fwd.gd).toBeGreaterThan(0);
  });

  it('blocks in reverse with no DC current', () => {
    const rev = evaluateVaractorConduction(bb112, -5);
    expect(Math.abs(rev.id)).toBeLessThan(1e-9);
  });

  it('keeps reverse-bias capacitance behaviour', () => {
    const cAt1 = evaluateVaractorCapacitance(bb112, -1);
    const cAt5 = evaluateVaractorCapacitance(bb112, -5);
    expect(cAt5).toBeLessThan(cAt1);
    expect(cAt1).toBeLessThan(500e-12);
  });
});
