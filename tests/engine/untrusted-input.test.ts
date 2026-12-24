import { describe, expect, it } from 'vitest';
import { FpgaInstance } from '../../src/engine/fpga/verilog.ts';
import { importSpiceNetlist } from '../../src/interchange/spiceImport.ts';
import { compilePython } from '../../src/python/compile.ts';

describe('hostile input', () => {
  it('rejects a huge part-select of a Verilog parameter', () => {
    const src = 'module top(output [7:0] y); parameter P = -1; assign y = P[2000000000:0]; endmodule';
    expect(new FpgaInstance(src).compiled.errors[0]?.message).toContain('Part-select width');
  });

  it('reports deeply chained Python instead of throwing', () => {
    for (const src of [`x = ${'not '.repeat(15000)}True`, `x = ${'2**'.repeat(20000)}2`]) {
      const result = compilePython(src, 'riscv_rv32im');
      expect(result.ok).toBe(false);
      expect(result.errors.length).toBe(1);
    }
  });

  it('skips a netlist line made only of commas', () => {
    expect(importSpiceNetlist('title\nR1 1 0 1k\n,,,\n').partCount).toBe(1);
  });
});
