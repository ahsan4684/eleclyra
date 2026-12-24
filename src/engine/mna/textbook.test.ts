import { describe, expect, it } from 'vitest';
import { MnaSolver } from './mnaSolver.ts';
type P = [string, string, Record<string, unknown>, Record<string, number>];
function mk(parts: P[]) {
  const pinToNode: Record<string, number> = {}; let max = 0;
  const comps = parts.map(([id, type, props, pins]) => {
    for (const [p, n] of Object.entries(pins)) { pinToNode[`${id}:${p}`] = n; max = Math.max(max, n); }
    return { id, type, label: id, x: 0, y: 0, rotation: 0, props } as never;
  });
  return { comps, nl: { nodeCount: max + 1, pinToNode } as never };
}
function run(parts: P[], dt = 0, T = 0, watch?: (v: Float64Array) => void) {
  const { comps, nl } = mk(parts);
  const s = new MnaSolver();
  let r = s.step(comps, nl, 0, dt);
  for (let k = 1; dt > 0 && k <= Math.round(T / dt); k++) {
    r = s.step(comps, nl, k * dt, dt);
    watch?.(r.nodeVoltages);
  }
  return r;
}
const V = (id: string, v: number, p: number, n = 0): P => [id, 'dc_source', { voltage: v }, { pos: p, neg: n }];
const R = (id: string, r: number, a: number, b: number): P => [id, 'resistor', { resistance: r }, { a, b }];

describe('textbook behaviour', () => {
  it('series RLC step response rings to the analytic peak (no numeric damping)', () => {
    // R=10, L=10mH, C=1uF: peak = V * (1 + exp(-pi*z/sqrt(1-z^2))), z = 0.05
    let peak = 0;
    run(
      [V('v', 5, 1), R('r', 10, 1, 2), ['l', 'inductor', { inductance: 0.01, dcr: 0.005 }, { a: 2, b: 3 }], ['c', 'capacitor', { capacitance: 1e-6, esr: 0.0001 }, { a: 3, b: 0 }]],
      1e-5,
      2e-3,
      (v) => { peak = Math.max(peak, v[3]!); },
    );
    expect(peak).toBeGreaterThan(9.1);
    expect(peak).toBeLessThan(9.35);
  });

  it('SCR stays on below holding current while the gate is driven', () => {
    // 4.2mA anode current is under the 5mA holding current
    const r = run([V('v', 5, 1), R('r', 1000, 1, 2), ['s', 'scr', {}, { a: 2, k: 0, g: 3 }], V('g', 1, 4), R('rg', 100, 4, 3)], 1e-3, 0.01);
    expect(r.nodeVoltages[2]!).toBeLessThan(1.2);
  });
});
