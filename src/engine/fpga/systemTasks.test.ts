import { describe, expect, it } from 'vitest';
import { FpgaInstance } from './verilog.ts';

const mod = (body: string, ports = 'input [2:0] a, output [7:0] q') => `module t(${ports});\n${body}\nendmodule`;
const run = (body: string) => {
  const f = new FpgaInstance(mod(body));
  expect(f.compiled.errors).toEqual([]);
  return f;
};
const q = (out: Record<string, string>) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => out[`q${i}`]).join('');

describe('verilog system tasks', () => {
  it('$display prints formatted text', () => {
    expect(run('initial #10 $display("v=%h %b", 8\'hA5, 2\'b10); assign q = 0;').displayLog).toEqual(['v=a5 10']);
  });

  it('$monitor prints on change, $strobe prints the settled value', () => {
    const f = run('initial $monitor("q=%0d", q); initial $strobe("s=%0d", q); assign q = a + 1;');
    for (const a0 of ['0', '0', '1'] as const) f.evaluate({ a0, a1: '0', a2: '0' });
    expect(f.displayLog).toEqual(['s=1', 'q=1', 'q=2']);
    f.reset();
    expect(f.displayLog).toEqual([]);
  });

  it('$readmemh and $readmemb load inline data', () => {
    const hex = run('reg [7:0] m [0:7]; initial $readmemh({"0A ff // c\\n", "@5 3_C"}, m); assign q = m[a];');
    expect(q(hex.evaluate({ a0: '1', a1: '0', a2: '0' }))).toBe('11111111');
    expect(q(hex.evaluate({ a0: '1', a1: '0', a2: '1' }))).toBe('00111100');
    const bin = run('reg [7:0] m [0:7]; initial $readmemb("1 101", m, 2); assign q = m[a];');
    expect(q(bin.evaluate({ a0: '1', a1: '1', a2: '0' }))).toBe('00000101');
  });

  it('warns for a file name and rejects bad data', () => {
    const file = run('reg [7:0] m [0:7]; initial $readmemh("rom.hex", m); assign q = m[a];');
    expect(file.compiled.warnings.some((w) => w.message.includes('cannot read files'))).toBe(true);
    const errors = (data: string, target = 'm') =>
      new FpgaInstance(mod(`reg [7:0] m [0:1]; initial $readmemh(${data}, ${target}); assign q = m[0];`)).compiled.errors[0]?.message;
    expect(errors('"1 2 3"')).toContain('does not fit');
    expect(errors('"zz top"')).toContain('not a hex word');
    expect(errors('"1"', 'q')).toContain('needs a memory');
  });

  it('functions and tasks work', () => {
    const f = run(`function [7:0] dbl; input [7:0] x; dbl = x * 2; endfunction
      task inc; input [7:0] x; output [7:0] y; y = x + 1; endtask
      reg [7:0] r; always @(*) inc(dbl(a), r); assign q = r;`);
    expect(q(f.evaluate({ a0: '1', a1: '1', a2: '0' }))).toBe('00000111');
  });
});
