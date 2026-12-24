import { describe, expect, it } from 'vitest';
import { LinearSystem } from './linearSolver.ts';

describe('LinearSystem reuse', () => {
  it('matches a fresh solver bit for bit across changing sizes and patterns', () => {
    let seed = 1;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const reused = new LinearSystem(8);
    let n = 5;
    let entries: Array<[number, number, number]> = [];
    for (let round = 0; round < 300; round++) {
      // Keep the matrix on most rounds so the replay path runs, change it on the others
      if (round % 4 === 0) {
        n = 2 + Math.floor(rnd() * (round % 40 === 0 ? 40 : 12));
        entries = [];
        for (let i = 0; i < n; i++) entries.push([i, i, rnd() < 0.15 ? 0 : 1 + rnd()]);
        for (let e = 0; e < n * 2; e++) entries.push([Math.floor(rnd() * n), Math.floor(rnd() * n), rnd() - 0.5]);
      } else if (round % 4 === 3) {
        entries = [...entries, [Math.floor(rnd() * n), Math.floor(rnd() * n), rnd()]];
      }
      const fresh = new LinearSystem(8);
      reused.reset(n);
      fresh.reset(n);
      const rhs = Array.from({ length: n }, () => rnd());
      for (const sys of [reused, fresh]) {
        for (const [r, c, v] of entries) sys.addMatrix(r, c, v);
        rhs.forEach((v, i) => sys.addRhs(i, v));
      }
      const ok = fresh.solve();
      expect(reused.solve()).toBe(ok);
      if (ok) expect(Array.from(reused.solution.subarray(0, n))).toEqual(Array.from(fresh.solution.subarray(0, n)));
    }
  });
});
