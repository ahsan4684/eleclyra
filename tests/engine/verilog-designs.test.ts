import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FPGA_VERILOG,
  FPGA_SPI_SLAVE_VERILOG,
  FPGA_UART_TX_VERILOG,
  FpgaInstance,
  OLIMEX_EVB_VERILOG,
  compileVerilog,
} from '../../src/engine/fpga/verilog.ts';
import { FPGA_BOARD_PROFILES, resolveFpgaPinBindings } from '../../src/engine/fpga/boards.ts';
import type { LogicValue } from '../../src/engine/types.ts';

/** Value of an output bus (or single bit) from the flattened port map */
function read(out: Record<string, LogicValue>, name: string): number {
  if (out[name] !== undefined) return out[name] === '1' ? 1 : 0;
  let v = 0;
  for (let b = 0; out[`${name}${b}`] !== undefined; b++) if (out[`${name}${b}`] === '1') v |= 1 << b;
  return v;
}

function drive(values: Record<string, number>, width = 8): Record<string, LogicValue> {
  const pins: Record<string, LogicValue> = {};
  for (const [name, v] of Object.entries(values)) {
    pins[name] = v & 1 ? '1' : '0';
    for (let b = 0; b < width; b++) pins[`${name}${b}`] = (v >> b) & 1 ? '1' : '0';
  }
  return pins;
}

function build(src: string): FpgaInstance {
  const f = new FpgaInstance(src);
  expect(f.compiled.errors).toEqual([]);
  return f;
}

function clock(f: FpgaInstance, values: Record<string, number> = {}): Record<string, LogicValue> {
  f.evaluate(drive({ ...values, clk: 0 }));
  return f.evaluate(drive({ ...values, clk: 1 }));
}

const messages = (src: string) => compileVerilog(src).warnings.map((w) => `${w.line}: ${w.message}`);
const firstError = (src: string) => compileVerilog(src).errors.map((e) => `${e.line}: ${e.message}`)[0];

describe('beginner and intermediate designs run without warnings', () => {
  it('ripple adder built with generate and module instances', () => {
    const f = build(`
      module fa(input a, input b, input ci, output s, output co);
        assign {co, s} = a + b + ci;
      endmodule
      module top #(parameter N = 4) (input [N-1:0] a, input [N-1:0] b, output [N-1:0] s, output co);
        wire [N:0] c;
        assign c[0] = 1'b0;
        genvar i;
        generate for (i = 0; i < N; i = i + 1) begin : g
          fa u(.a(a[i]), .b(b[i]), .ci(c[i]), .s(s[i]), .co(c[i+1]));
        end endgenerate
        assign co = c[N];
      endmodule`);
    const out = f.evaluate(drive({ a: 9, b: 12 }));
    expect([read(out, 's'), read(out, 'co')]).toEqual([5, 1]);
    expect(f.compiled.warnings).toEqual([]);
  });

  it('typedef enum traffic light FSM', () => {
    const f = build(`
      module top(input logic clk, input logic rst, output logic [2:0] light);
        typedef enum logic [1:0] {RED, GREEN, YELLOW} state_t;
        state_t state, next;
        always_ff @(posedge clk) if (rst) state <= RED; else state <= next;
        always_comb begin
          next = state;
          unique case (state)
            RED: next = GREEN;
            GREEN: next = YELLOW;
            default: next = RED;
          endcase
        end
        assign light = 3'b001 << state;
      endmodule`);
    clock(f, { rst: 1 });
    expect([1, 2, 3].map(() => read(clock(f, { rst: 0 }), 'light'))).toEqual([2, 4, 1]);
    expect(f.compiled.warnings).toEqual([]);
  });

  it('constant table, size cast, inside, .* and generate case', () => {
    const f = build(`
      module inv(input a, output y); assign y = ~a; endmodule
      module top #(parameter MODE = 1) (input [1:0] sel, input a, output [7:0] v, output [7:0] wide, output in_set, output y, output m);
        localparam logic [7:0] TABLE [0:3] = '{8'd10, 8'd20, 8'd30, 8'd40};
        assign v = TABLE[sel];
        assign wide = 8'(sel) + 8'd1;
        assign in_set = sel inside {0, [2:3]};
        inv u(.*);
        generate case (MODE)
          0: assign m = a;
          1: assign m = ~a;
          default: assign m = 1'b0;
        endcase endgenerate
      endmodule`);
    const out = f.evaluate(drive({ sel: 2, a: 0 }));
    expect([read(out, 'v'), read(out, 'wide'), read(out, 'in_set'), read(out, 'y'), read(out, 'm')]).toEqual([30, 3, 1, 1, 1]);
    expect(f.compiled.warnings).toEqual([]);
  });

  it('array initialiser on a reg memory, break and continue in loops', () => {
    const f = build(`
      module top(input [7:0] a, input [1:0] sel, output reg [3:0] first, output reg [3:0] ones, output [3:0] word);
        reg [3:0] rom [0:3] = '{4'd1, 4'd2, 4'd4, 4'd8};
        assign word = rom[sel];
        always @(*) begin
          first = 4'd15;
          for (int i = 0; i < 8; i++) begin
            if (a[i]) begin first = i; break; end
          end
          ones = 0;
          for (int k = 0; k < 8; k++) begin
            if (!a[k]) continue;
            ones = ones + 1;
          end
        end
      endmodule`);
    const out = f.evaluate(drive({ a: 0b10101000, sel: 3 }));
    expect([read(out, 'first'), read(out, 'ones'), read(out, 'word')]).toEqual([3, 3, 8]);
    expect(f.compiled.warnings).toEqual([]);
  });

  it('counter, shift register, synchronous RAM and sequence detector', () => {
    const f = build(`
      module top #(parameter W = 4) (input clk, input rst, input d, input we, input [1:0] addr,
                                     output reg [W-1:0] cnt = 0, output reg [W-1:0] sh, output reg [W-1:0] q, output hit);
        reg [W-1:0] mem [0:3];
        reg [1:0] s;
        always @(posedge clk) begin
          if (rst) begin cnt <= 0; sh <= 0; s <= 0; end
          else begin
            cnt <= cnt + 1'b1;
            sh <= {sh[W-2:0], d};
            case (s)
              2'd0: s <= d ? 2'd1 : 2'd0;
              2'd1: s <= d ? 2'd1 : 2'd2;
              2'd2: s <= d ? 2'd3 : 2'd0;
              default: s <= d ? 2'd1 : 2'd2;
            endcase
          end
          if (we) mem[addr] <= cnt;
          q <= mem[addr];
        end
        assign hit = s == 2'd3;
      endmodule`);
    clock(f, { rst: 1 });
    let out = f.evaluate({});
    for (const d of [1, 0, 1]) out = clock(f, { rst: 0, d, we: 1, addr: 2 });
    expect([read(out, 'cnt'), read(out, 'sh'), read(out, 'hit'), read(out, 'q')]).toEqual([3, 5, 1, 1]);
    expect(f.compiled.warnings).toEqual([]);
  });

  it('built-in starter designs have no warnings', () => {
    for (const src of [DEFAULT_FPGA_VERILOG, OLIMEX_EVB_VERILOG, FPGA_SPI_SLAVE_VERILOG, FPGA_UART_TX_VERILOG]) {
      expect(compileVerilog(src).errors).toEqual([]);
      expect(messages(src)).toEqual([]);
    }
  });

  it('clk, reset and an LED reach a pin on every board', () => {
    const { ports } = compileVerilog('module top(input clk, input rst, output led); assign led = clk & rst; endmodule');
    for (const boardProfile of Object.keys(FPGA_BOARD_PROFILES)) {
      const bound = resolveFpgaPinBindings(ports, { boardProfile }).flatMap((b) => (b.portBit ? [b.portBit] : []));
      expect([boardProfile, ...bound.sort()]).toEqual([boardProfile, 'clk', 'led', 'rst']);
    }
  });
});

describe('warnings carry the line that causes them', () => {
  const cases: Array<[string, string, RegExp]> = [
    ['latch', 'module m(input a, input e, output reg y);\n always @(*)\n  if (e) y = a;\nendmodule', /^3: .*inferred latch/],
    ['case without default', 'module m(input [1:0] a, output reg y);\n always @* case (a)\n 0: y = 1;\n 1: y = 0;\n endcase\nendmodule', /^3: .*latch/],
    ['width', 'module m(input [7:0] a, output [3:0] y);\n assign y = a;\nendmodule', /^2: Width mismatch: a 8-bit/],
    ['undriven', 'module m(output y);\n wire q;\n assign y = q;\nendmodule', /^2: 'q' is read but never driven/],
    ['unused output', 'module m(input a,\n output y);\nendmodule', /^2: Output 'y' is never driven/],
    ['bit out of range', 'module m(input [3:0] a, output y);\n assign y = a[7];\nendmodule', /^2: Bit 7 is outside/],
    ['sensitivity', 'module m(input a, input b, output reg y);\n always @(a) y = a & b;\nendmodule', /^2: Sensitivity list is missing b/],
    ['blocking in clocked', 'module m(input clk, input d, output reg q);\n always @(posedge clk) q = d;\nendmodule', /^2: Use '<='/],
    ['wire in always', 'module m(input a, output y);\n always @(*) y = a;\nendmodule', /^2: 'y' is assigned in an always block/],
    ['assign to reg', 'module m(input a, output reg y);\n assign y = a;\nendmodule', /^2: 'y' is a reg/],
    ['open input', 'module s(input a, input b, output y); assign y = a & b; endmodule\nmodule m(input a, output y);\n s u(.a(a), .y(y));\nendmodule', /^3: Input 'b' of 'u' is not connected/],
    ['port width', 'module s(input [3:0] a, output y); assign y = ^a; endmodule\nmodule m(input [1:0] a, output y);\n s u(.a(a), .y(y));\nendmodule', /^3: Port 'a' of 'u' is 4 bit/],
  ];
  it.each(cases)('%s', (_name, src, expected) => {
    expect(compileVerilog(src).errors).toEqual([]);
    expect(messages(src).join('\n')).toMatch(expected);
  });
});

describe('errors point at the mistake', () => {
  it.each([
    ['module m(input a, output y);\n assign y = a\nendmodule', /^2: Expected ';' after 'a'/],
    ['module m(input a, output reg y);\n always @(*) begin\n  y = a;\nendmodule', /^2: Missing 'end' for the 'begin' on line 2/],
    ['module m(input a, output reg y);\n always @* case (a)\n  0: y = 1;\nendmodule', /^2: Missing 'endcase'/],
    ['module m(input a, output y);\n /* never closed\n assign y = a;\nendmodule', /^2: Unterminated comment/],
    ['module m(input a, output y);\n assign y == a;\nendmodule', /^2: Use '=' to assign/],
    ['module m(input a, output reg y);\n always @* begin\n  break;\n end\nendmodule', /^3: 'break' is only allowed inside a loop/],
  ])('%s', (src, expected) => {
    expect(firstError(src)).toMatch(expected);
  });
});

describe('instance arrays and packed structs', () => {
  it('splits wide signals across an instance array and shares 1-bit ones', () => {
    const f = build(`
      module bit_and(input a, input en, output y); assign y = a & en; endmodule
      module top(input [3:0] a, input en, output [3:0] y, output [3:0] z);
        bit_and u[3:0](.a(a), .en(en), .y(y));
        bit_and r[0:3](a, en, z);
      endmodule`);
    const out = f.evaluate(drive({ a: 0b0011, en: 1 }));
    // a 1-bit `en` is shared; with [0:3] the element 3 takes bit 0, so the order of bits is unchanged
    expect([read(out, 'y'), read(out, 'z')]).toEqual([3, 3]);
    expect(f.compiled.warnings).toEqual([]);
  });

  it('reads and writes struct members, nested and by bit', () => {
    const f = build(`
      module top(input clk, input [3:0] d, input [1:0] i, output [3:0] data, output valid, output bit_i, output [7:0] all);
        typedef struct packed { logic valid; logic [2:0] tag; } head_t;
        typedef struct packed { head_t head; logic [3:0] data; } pkt_t;
        pkt_t p;
        always @(posedge clk) begin
          p.head.valid <= 1'b1;
          p.head.tag <= 3'd5;
          p.data <= d;
        end
        assign data = p.data;
        assign valid = p.head.valid;
        assign bit_i = p.data[i];
        assign all = p;
      endmodule`);
    const out = clock(f, { d: 0b0110, i: 2 });
    expect([read(out, 'data'), read(out, 'valid'), read(out, 'bit_i'), read(out, 'all')]).toEqual([6, 1, 1, 0xd6]);
    expect(f.compiled.warnings).toEqual([]);
  });

  it('names a wrong member and a wrong array connection with the line', () => {
    expect(firstError('module m(output y);\n struct packed { logic a; } s;\n assign y = s.b;\nendmodule')).toMatch(/^3: 's' has no member 'b'/);
    expect(firstError('module s(input a, output y); assign y = a; endmodule\nmodule m(input [2:0] a, output [3:0] y);\n s u[3:0](.a(a), .y(y));\nendmodule')).toMatch(/^3: Port 'a' needs/);
  });
});
