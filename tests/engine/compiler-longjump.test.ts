import { describe, expect, it } from 'vitest';
import { assembleRv32im } from '../../src/engine/mcu/assembler.ts';
import { McuInstance } from '../../src/engine/mcu/mcuInstance.ts';

function run(code: string): string {
  const mcu = new McuInstance(1_000_000);
  expect(mcu.loadSource(code, 'c', 1_000_000).errors).toEqual([]);
  for (let i = 0; i < 5; i++) mcu.step(0.1);
  return mcu.getTelemetry().uartOutput;
}

describe('sketches larger than the 12-bit instruction ranges', () => {
  it('runs if and loop bodies over 4 KB', () => {
    const body = 'n = n + 1;\n'.repeat(300);
    const out = run(`int n = 0;
      void setup() { if (n == 1) { ${body} } for (int i = 0; i < 2; i++) { ${body} } Serial.println(n); }
      void loop() {}`);
    expect(out).toBe('600');
  });

  it('runs with local arrays beyond 2 KB', () => {
    const out = run(`void setup() { int b[1000]; int last = 7; b[0] = 1; b[999] = 2; Serial.println(b[0] + b[999] + last); }
      void loop() {}`);
    expect(out).toBe('10');
  });

  it('rejects out-of-range immediates instead of truncating them', () => {
    expect(assembleRv32im('addi a0, a0, 4000').errors[0]?.message).toMatch(/out of range/);
    expect(assembleRv32im('lw a0, -3000(sp)').errors[0]?.message).toMatch(/out of range/);
  });
});
