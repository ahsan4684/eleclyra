import { describe, expect, it } from 'vitest';
import { FpgaInstance, compileVerilog } from '../../src/engine/fpga/verilog.ts';
import { FpgaDevice } from '../../src/engine/fpga/fpgaDevice.ts';
import type { LogicValue } from '../../src/engine/types.ts';

function make(src: string): FpgaInstance {
  const f = new FpgaInstance(src);
  expect(f.compiled.errors).toEqual([]);
  return f;
}

/** Input bits of a vector: bus('a', 8, 5) -> { a0: '1', a1: '0', a2: '1', ... } */
function bus(name: string, width: number, value: number): Record<string, LogicValue> {
  const out: Record<string, LogicValue> = {};
  for (let i = 0; i < width; i++) out[`${name}${i}`] = Math.floor(value / 2 ** i) % 2 ? '1' : '0';
  return out;
}

function tick(f: FpgaInstance, n = 1, extra: Record<string, LogicValue> = {}): void {
  for (let i = 0; i < n; i++) {
    f.evaluate({ ...extra, clk: '0' });
    f.evaluate({ ...extra, clk: '1' });
  }
}

/** Value of `y` for combinational source `body` with 4-bit inputs a, b */
function comb(body: string, a = 0, b = 0): number | undefined {
  const f = make(`module m(input [3:0] a, input [3:0] b, output [7:0] y); ${body} endmodule`);
  f.evaluate({ ...bus('a', 4, a), ...bus('b', 4, b) });
  return f.state.get('y');
}

function errorOf(src: string): string {
  const e = compileVerilog(src).errors[0];
  return e ? `${e.line}: ${e.message}` : '';
}

describe('1: non-blocking indexes are fixed when the write is queued', () => {
  it('shifts through s[i] <= s[i-1] in a for loop', () => {
    const f = make(`module m(input clk, input d, output reg [3:0] s);
      integer i;
      always @(posedge clk) begin
        for (i = 3; i > 0; i = i - 1) s[i] <= s[i-1];
        s[0] <= d;
      end
    endmodule`);
    tick(f, 1, { d: '1' });
    expect(f.state.get('s')).toBe(0b0001);
    tick(f, 2, { d: '0' });
    expect(f.state.get('s')).toBe(0b0100);
  });

  it('writes m[p] with the old p when p also advances', () => {
    const f = make(`module m(input clk, output reg [1:0] p);
      reg [7:0] mem [0:3];
      always @(posedge clk) begin p <= p + 1; mem[p] <= 8'd7; end
    endmodule`);
    tick(f);
    expect([f.state.get('p'), f.state.get('mem[0]'), f.state.get('mem[1]')]).toEqual([1, 7, 0]);
  });
});

describe('2: derived clocks', () => {
  it('fires a divided clock in the same step', () => {
    const f = make(`module m(input clk, output reg div, output reg [3:0] n);
      always @(posedge clk) div <= ~div;
      always @(posedge div) n <= n + 1;
    endmodule`);
    tick(f);
    expect(f.state.get('n')).toBe(1);
    tick(f, 4);
    expect(f.state.get('n')).toBe(3);
  });

  it('does not lag behind an assign-gated clock, and power-up high is not an edge', () => {
    const f = make(`module m(input clk, input en, output reg [3:0] n, output reg [3:0] inv);
      wire g = clk & en;
      wire nclk = ~clk;
      always @(posedge g) n <= n + 1;
      always @(posedge nclk) inv <= inv + 1;
    endmodule`);
    f.evaluate({ clk: '0', en: '1' });
    expect(f.state.get('inv')).toBe(0);
    f.evaluate({ clk: '1', en: '1' });
    expect(f.state.get('n')).toBe(1);
    f.evaluate({ clk: '0', en: '1' });
    expect(f.state.get('inv')).toBe(1);
  });
});

describe('3: casex / casez don\'t-cares', () => {
  const src = (kw: string) => `always @(*) ${kw} (a)
      4'b1???: y = 3; 4'b01??: y = 2; 4'b001z: y = 1; default: y = 0;
    endcase`;
  for (const kw of ['casez', 'casex']) {
    it(`${kw} encodes priority`, () => {
      const run = (a: number) => {
        const f = make(`module m(input [3:0] a, output reg [7:0] y); ${src(kw)} endmodule`);
        f.evaluate(bus('a', 4, a));
        return f.state.get('y');
      };
      expect([run(0b1010), run(0b0101), run(0b0011), run(0b0001)]).toEqual([3, 2, 1, 0]);
    });
  }

  it('casex treats x as don\'t-care, and ?: after a full literal is still a ternary', () => {
    expect(comb(`reg [7:0] t; always @(*) casex (a) 4'b1xx0: t = 9; default: t = 1; endcase assign y = t;`, 0b1010)).toBe(9);
    expect(comb(`assign y = a[0]==1'b1?8'd5:8'd6;`, 1)).toBe(5);
  });
});

describe('4: combinational logic iterates until stable', () => {
  it('adds with an 8-bit ripple adder of instances', () => {
    const fa = Array.from(
      { length: 8 },
      (_, i) => `fa u${i}(.a(a[${i}]), .b(b[${i}]), .cin(c${i}), .s(s[${i}]), .cout(c${i + 1}));`,
    );
    const f = make(`module fa(input a, input b, input cin, output s, output cout);
        assign s = a ^ b ^ cin;
        assign cout = (a & b) | (cin & (a ^ b));
      endmodule
      module top(input [7:0] a, input [7:0] b, output [7:0] s, output cy);
        wire c0, c1, c2, c3, c4, c5, c6, c7, c8;
        assign cy = c8;
        ${fa.reverse().join('\n')}
        assign c0 = 1'b0;
      endmodule`);
    f.evaluate({ ...bus('a', 8, 0xff), ...bus('b', 8, 1) });
    expect([f.state.get('s'), f.state.get('cy')]).toEqual([0, 1]);
    f.evaluate({ ...bus('a', 8, 100), ...bus('b', 8, 55) });
    expect([f.state.get('s'), f.state.get('cy')]).toEqual([155, 0]);
  });

  it('stops on a combinational loop and warns', () => {
    const f = make('module m(input a, output y); assign y = a & ~y; endmodule');
    f.evaluate({ a: '1' });
    expect(f.compiled.warnings[0]?.message).toMatch(/does not settle/);
  });
});

describe('5: declaration initialisers', () => {
  it('applies reg and output reg initial values, and again on reset', () => {
    const f = make(`module m(input clk, output reg q = 1, output [3:0] y);
      reg [3:0] c = 4'd5;
      always @(posedge clk) begin c <= c + 1; q <= 0; end
      assign y = c;
    endmodule`);
    expect([f.state.get('q'), f.state.get('c')]).toEqual([1, 5]);
    tick(f);
    expect([f.state.get('q'), f.state.get('y')]).toEqual([0, 6]);
    f.reset();
    expect([f.state.get('q'), f.state.get('c')]).toEqual([1, 5]);
  });
});

describe('6: expression width and sign', () => {
  it('uses the context width', () => {
    expect(comb(`assign y = (a + 4'd1 == 4'd0);`, 15)).toBe(1); // 4-bit wrap
    expect(comb(`assign y = (a + 4'd1 == 0);`, 15)).toBe(0); // unsized 0 is 32 bits wide, so 16 != 0
  });

  it('widens operands to the left-hand side', () => {
    expect(comb('assign y = a + b;', 15, 15)).toBe(30);
    expect(comb('assign y = a << 4;', 5)).toBe(0x50);
    expect(comb('assign y = ~a;', 5)).toBe(0xfa);
    expect(comb('assign y = -a;', 1)).toBe(0xff);
    expect(comb('assign y = {a + b};', 15, 1)).toBe(0);
  });

  it('sizes case items with the selector and treats integer as signed', () => {
    expect(comb(`reg [7:0] t; always @(*) case (a + b) 5'd16: t = 1; default: t = 2; endcase assign y = t;`, 15, 1)).toBe(1);
    expect(
      comb(`reg [7:0] t; integer i; always @(*) begin t = 0; for (i = 3; i >= 0; i = i - 1) t = t + 1; end assign y = t;`),
    ).toBe(4);
  });
});

describe('7: high-Z through replication and always blocks', () => {
  it('releases {4{1\'bz}} and an always-block 1\'bz', () => {
    const f = make(`module m(input oe, input d, output [3:0] bus, output reg one);
      assign bus = oe ? {4{d}} : {4{1'bz}};
      always @(*) if (oe) one = d; else one = 1'bz;
    endmodule`);
    let out = f.evaluate({ oe: '0', d: '1' });
    expect([out.bus0, out.bus3, out.one]).toEqual(['Z', 'Z', 'Z']);
    out = f.evaluate({ oe: '1', d: '1' });
    expect([out.bus0, out.bus3, out.one]).toEqual(['1', '1', '1']);
  });

  it('resolves two tri-state drivers on one inout and reads the pin when released', () => {
    const f = make(`module m(input a, input b, inout sda, output rx);
      assign sda = a ? 1'b0 : 1'bz;
      assign sda = b ? 1'b0 : 1'bz;
      assign rx = sda;
    endmodule`);
    f.evaluate({ a: '0', b: '0', sda: '1' });
    expect(f.state.get('rx')).toBe(1);
    const out = f.evaluate({ a: '1', b: '0', sda: '1' });
    expect([out.sda, f.state.get('rx')]).toEqual(['0', 0]);
  });
});

describe('8: common constructs', () => {
  it('divide, modulo, power, $clog2, signed shifts', () => {
    expect(comb('assign y = a / b;', 14, 3)).toBe(4);
    expect(comb('assign y = a % b;', 14, 3)).toBe(2);
    expect(comb('assign y = a / b;', 14, 0)).toBe(0);
    expect(comb('assign y = 2 ** a;', 5)).toBe(32);
    expect(comb('localparam W = $clog2(200); assign y = W;')).toBe(8);
    expect(comb('assign y = $signed(a) >>> 1;', 0b1000)).toBe(0xfc);
    expect(comb('wire signed [7:0] s = -8; assign y = s >>> 2;')).toBe(0xfe);
    expect(comb('assign y = $signed(a) < 0;', 0b1000)).toBe(1);
    expect(comb('assign y = a <<< 2;', 3)).toBe(12);
  });

  it('concatenated targets, default: ;, named blocks, parameter integer, unbased literals', () => {
    const f = make(`module m #(parameter integer W = 4)(input [W-1:0] a, input [W-1:0] b, output reg c, output reg [W-1:0] s, output [7:0] ones);
      assign ones = '1;
      always @(*) begin : adder
        {c, s} = a + b;
        case (a)
          default: ;
        endcase
      end
    endmodule`);
    f.evaluate({ ...bus('a', 4, 9), ...bus('b', 4, 9) });
    expect([f.state.get('c'), f.state.get('s'), f.state.get('ones')]).toEqual([1, 2, 255]);
  });

  it('generate / genvar, gate primitives and mem[i][3]', () => {
    const f = make(`(* keep *) module m(input [3:0] a, output [3:0] y, output w, output x, output z);
      wire [3:0] t;
      genvar i;
      generate
        for (i = 0; i < 4; i = i + 1) begin : inv
          wire n;
          not g(n, a[i]);
          assign t[i] = n;
        end
      endgenerate
      if (1) begin assign y = t; end else begin assign y = 4'd0; end
      and (w, a[0], a[1]);
      nor g2(x, a[0], a[1]);
      reg [7:0] mem [0:3];
      initial mem[2] = 8'b0000_1000;
      assign z = mem[2][3];
    endmodule`);
    f.evaluate(bus('a', 4, 0b0011));
    expect([f.state.get('y'), f.state.get('w'), f.state.get('x'), f.state.get('z')]).toEqual([0b1100, 1, 0, 1]);
  });

  it('always_ff / always_comb / logic, i++, while, repeat, task, $display, #delay', () => {
    const f = make(`\`timescale 1ns/1ps
    \`define STEP 4'd1
    module m(input logic clk, output logic [3:0] n, output logic [7:0] sum, output logic [7:0] twice);
      logic [3:0] i;
      task automatic double(input logic [3:0] v, output logic [7:0] r);
        r = v * 2;
      endtask
      always_ff @(posedge clk) begin
        n <= #1 n + \`STEP;
        $display("n=%0d", n);
      end
      always_comb begin
        sum = 0;
        i = 0;
        while (i < n) begin i++; sum += i; end
        repeat (2) sum++;
        double(n, twice);
      end
    endmodule`);
    tick(f, 3);
    expect([f.state.get('n'), f.state.get('sum'), f.state.get('twice')]).toEqual([3, 8, 6]);
    expect(f.displayLog).toEqual(['n=0', 'n=1', 'n=2']);
    expect(f.compiled.warnings.map((w) => w.message).join()).toMatch(/Delays/);
  });

  it('reports errors with line numbers', () => {
    expect(errorOf('module m(input a, output y);\n assign a = y;\nendmodule')).toBe("2: Cannot assign to input 'a'");
    expect(errorOf('module m(input a, input b, output y);\n assign y = a;\n assign y = b;\nendmodule')).toBe(
      "3: Multiple drivers for 'y'",
    );
    expect(errorOf('module m(input a, output reg y);\n assign y = a;\n always @(*) y = ~a;\nendmodule')).toMatch(/^3: Multiple drivers/);
    expect(errorOf('module m(input a);\n typedef enum {X} t;\nendmodule')).toMatch(/^2: 'typedef' is not supported/);
    expect(errorOf('module m(input a);\n nothere u1(.x(a));\nendmodule')).toMatch(/^2: Unknown module 'nothere'/);
    expect(errorOf('module m(output y);\n assign y = 0\nendmodule')).toMatch(/^3: Expected ';'/);
  });

  it('allows separate bits of one vector to have separate drivers', () => {
    make(`module m(input a, output [2:0] y);
      reg r;
      always @(*) r = a;
      assign y[0] = a;
      assign y[1] = ~a;
      assign y[2] = r;
    endmodule`);
  });

  it('counts an instance register once', () => {
    const c = compileVerilog(`module d(input clk, output reg [3:0] q); always @(posedge clk) q <= q + 1; endmodule
      module top(input clk, output [3:0] q); d u(.clk(clk), .q(q)); endmodule`);
    expect(c.ffCount).toBe(4);
  });
});

describe('parameters, errors and dropped ports', () => {
  it('selects bits and parts of a parameter', () => {
    expect(comb("localparam [7:0] P = 8'hA5; assign y = {P[7:4], P[a], 3'b0};", 2)).toBe(0xa8);
  });

  it('names the unsupported construct', () => {
    expect(errorOf("module m(input a, output [7:0] y); assign y = 8'(a); endmodule")).toMatch(/casts/);
    expect(errorOf('module m(input a, output y); assign y = a inside {1}; endmodule')).toMatch(/'inside'/);
    expect(errorOf('module m(input a, output y); assign y = f(a); endmodule')).toMatch(/Unknown function 'f'/);
  });

  it('warns about ports that do not fit on the board', () => {
    const dev = new FpgaDevice({
      id: 'f', type: 'fpga', label: 'F', x: 0, y: 0, rotation: 0,
      props: { verilog: 'module m(input [3:0] a, output [31:0] y); assign y = a; endmodule', boardProfile: 'ice40_hx8k' },
    });
    expect(dev.warnings()[0]?.message).toMatch(/port bit\(s\) have no pin/);
  });
});
