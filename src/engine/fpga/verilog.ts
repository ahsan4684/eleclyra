import type { LogicValue } from '../types.ts';
import type { VerilogPortDecl } from './boards.ts';

export interface VerilogError {
  line: number;
  col: number;
  message: string;
}

export interface SignalDecl {
  name: string;
  direction: 'input' | 'output' | 'inout' | 'internal';
  kind: 'wire' | 'reg';
  msb: number;
  lsb: number;
  width: number;
  /** Number of words when declared as a memory: `reg [7:0] mem [0:15]` */
  depth?: number;
  /** Lowest word address of a memory (`[1:16]` has base 1) */
  base?: number;
  signed?: boolean;
  /** Scratch variable (integer, function or task local): left out of the multiple-driver check */
  scratch?: boolean;
  /** Declared with the `reg` keyword (not `logic`), so `assign` should not drive it */
  explicitReg?: boolean;
  /** Where it was declared */
  line?: number;
  /** Members of a packed struct */
  fields?: StructFields;
}

/** Where each member of a packed struct sits inside the vector */
export type StructFields = ReadonlyMap<string, { lsb: number; width: number; signed: boolean; fields?: StructFields }>;

/** Widest vector the interpreter can hold exactly (values are kept as JS numbers between steps) */
export const MAX_VECTOR_BITS = 53;

export type UnaryOp = '~' | '!' | '-' | '+' | '&' | '|' | '^' | '~&' | '~|' | '~^' | '$signed' | '$unsigned' | '$clog2';

export type BinaryOp =
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '**'
  | '&'
  | '|'
  | '^'
  | '~^'
  | '&&'
  | '||'
  | '=='
  | '!='
  | '==='
  | '!=='
  | '<'
  | '<='
  | '>'
  | '>='
  | '<<'
  | '>>'
  | '<<<'
  | '>>>';

export type ExprNode =
  | {
      kind: 'literal';
      value: number;
      width: number;
      zMask?: number;
      xMask?: number;
      signed?: boolean;
      /** `'0` / `'1` / `'z`: the one bit is repeated over whatever width the context has */
      fill?: boolean;
    }
  | { kind: 'ident'; name: string }
  /** Bit select, or a memory word when `name` is a memory and `word` is absent */
  | { kind: 'index'; name: string; index: ExprNode; word?: ExprNode }
  | { kind: 'slice'; name: string; msb: number; lsb: number; word?: ExprNode }
  /** Indexed part-select `v[base +: width]` / `v[base -: width]` */
  | { kind: 'pslice'; name: string; base: ExprNode; width: number; down: boolean; word?: ExprNode }
  | { kind: 'call'; name: string; args: ExprNode[] }
  | { kind: 'concat'; items: ExprNode[] }
  /** Size cast `8'(x)` */
  | { kind: 'cast'; width: number; arg: ExprNode }
  | { kind: 'unary'; op: UnaryOp; arg: ExprNode }
  | { kind: 'binary'; op: BinaryOp; left: ExprNode; right: ExprNode }
  | { kind: 'ternary'; cond: ExprNode; thenExpr: ExprNode; elseExpr: ExprNode };

export type StmtNode =
  | { kind: 'block'; stmts: StmtNode[] }
  | { kind: 'assign'; target: LValue; expr: ExprNode; nonBlocking: boolean }
  | { kind: 'if'; cond: ExprNode; thenBranch: StmtNode; elseBranch: StmtNode | null }
  | { kind: 'for'; init: StmtNode; cond: ExprNode; step: StmtNode; body: StmtNode }
  | { kind: 'while'; cond: ExprNode; body: StmtNode }
  | { kind: 'repeat'; count: ExprNode; body: StmtNode }
  | {
      kind: 'case';
      mode: 'case' | 'casex' | 'casez';
      expr: ExprNode;
      arms: Array<{ matches: ExprNode[]; body: StmtNode }>;
      defaultBody: StmtNode | null;
    }
  | {
      kind: 'task';
      inputs: Array<{ param: string; expr: ExprNode }>;
      outputs: Array<{ param: string; target: LValue }>;
      body: StmtNode;
    }
  | { kind: 'display'; newline: boolean; args: Array<string | ExprNode>; when?: 'strobe' | 'monitor' }
  | { kind: 'jump'; to: 'break' | 'continue' };

export interface LValue {
  /** Empty for a concatenation (see `parts`) */
  name: string;
  index?: ExprNode;
  msb?: number;
  lsb?: number;
  /** Indexed part-select `[base +: width]` */
  base?: ExprNode;
  width?: number;
  down?: boolean;
  /** Memory word, when a bit or slice of that word is also selected */
  word?: ExprNode;
  /** `{carry, sum} = ...`, most significant first */
  parts?: LValue[];
  line?: number;
  col?: number;
}

export interface AlwaysBlock {
  sensitivity: 'comb' | 'edge';
  edges: Array<{ edge: 'posedge' | 'negedge'; signal: string }>;
  body: StmtNode;
}

/**
 * A Verilog `function`. Parameters, locals and the return value are ordinary (name-mangled) signals, so calls are
 * evaluated by loading the arguments into those signals and running the body. Recursion is not supported.
 */
export interface VerilogFunction {
  params: string[];
  ret: string;
  body: StmtNode;
}

interface VerilogTask {
  params: Array<{ name: string; dir: 'input' | 'output' | 'inout' }>;
  body: StmtNode;
}

export interface CompiledVerilogModule {
  moduleName: string;
  ports: VerilogPortDecl[];
  signals: Map<string, SignalDecl>;
  params: Map<string, number>;
  functions: Map<string, VerilogFunction>;
  /** Declaration initialisers and `initial` blocks: run once when the design is reset / powered up */
  initialBlocks: StmtNode[];
  assigns: Array<{ target: LValue; expr: ExprNode }>;
  alwaysBlocks: AlwaysBlock[];
  lutCount: number;
  ffCount: number;
  netCount: number;
  errors: VerilogError[];
  /** Things that compile but are ignored or suspicious (delays, system tasks, two always blocks on one reg ...) */
  warnings: VerilogError[];
}

export const DEFAULT_FPGA_VERILOG = `// EleclyraFPGA Behavioral Verilog RTL
// Synthesized into real LUTs & DFFs in the Event-Driven Engine
module top(
  input clk,
  input rst,
  input sw0,
  input sw1,
  output reg [3:0] count,
  output reg [6:0] seg,
  output wire blink
);
  assign blink = count[0] ^ sw0;

  always @(posedge clk) begin
    if (rst) begin
      count <= 4'd0;
    end else if (sw1) begin
      count <= count - 4'd1;
    end else begin
      count <= count + 4'd1;
    end
  end

  always @(*) begin
    case (count)
      4'd0: seg = 7'b0111111;
      4'd1: seg = 7'b0000110;
      4'd2: seg = 7'b1011011;
      4'd3: seg = 7'b1001111;
      4'd4: seg = 7'b1100110;
      4'd5: seg = 7'b1101101;
      4'd6: seg = 7'b1111101;
      4'd7: seg = 7'b0000111;
      4'd8: seg = 7'b1111111;
      4'd9: seg = 7'b1101111;
      default: seg = 7'b1111001;
    endcase
  end
endmodule
`;

/** Starter design for the Olimex iCE40HX8K-EVB model: LED1/LED2 follow an 8-bit counter, BUT1 clears it */
export const OLIMEX_EVB_VERILOG = `// Olimex iCE40HX8K-EVB starter: LEDs count clock edges
module top(
  input clk,
  input rst,
  input but2,
  output led1,
  output led2,
  output [7:0] g1_
);
  reg [7:0] count;
  always @(posedge clk) begin
    if (rst) count <= 8'd0;
    else count <= count + 8'd1;
  end
  assign led1 = count[0] ^ but2;
  assign led2 = count[1];
  assign g1_ = count;
endmodule
`;

export const FPGA_SPI_SLAVE_VERILOG =`// EleclyraFPGA SPI Mode-0 Slave Peripheral
// Auto-maps sck->CLK, cs_n->RST, mosi->SW0, miso->BLINK, count[3:0]->Q0..Q3, seg[6:0]->S0..S6
module spi_peripheral(
  input wire sck,
  input wire cs_n,
  input wire mosi,
  input wire sw1,
  output reg [3:0] count,
  output reg [6:0] seg,
  output wire miso
);
  reg [7:0] rx_shift;
  reg [7:0] rx_byte;
  reg [7:0] tx_shift;
  reg [2:0] bit_idx;

  // Tri-state MISO when CS_N is deasserted, or actively drive Mode-0 shift MSB
  assign miso = cs_n ? 1'bz : tx_shift[7];

  // Mode-0 RX samples MOSI on rising SCK edge
  always @(posedge sck or posedge cs_n) begin
    if (cs_n) begin
      rx_shift <= 8'd0;
      bit_idx <= 3'd0;
    end else begin
      rx_shift <= {rx_shift[6:0], mosi};
      bit_idx <= bit_idx + 3'd1;
      if (bit_idx == 3'd7) begin
        rx_byte <= {rx_shift[6:0], mosi};
        count <= {rx_shift[2:0], mosi};
      end
    end
  end

  // Mode-0 TX shifts MISO on falling SCK edge so MISO stays valid across rising SCK sample
  always @(negedge sck or posedge cs_n) begin
    if (cs_n) begin
      tx_shift <= sw1 ? 8'h3C : 8'hA5;
    end else begin
      tx_shift <= {tx_shift[6:0], tx_shift[7]};
    end
  end

  always @(*) begin
    case (count)
      4'h0: seg = 7'b0111111;
      4'h1: seg = 7'b0000110;
      4'h2: seg = 7'b1011011;
      4'h3: seg = 7'b1001111;
      4'h4: seg = 7'b1100110;
      4'h5: seg = 7'b1101101;
      4'h6: seg = 7'b1111101;
      4'h7: seg = 7'b0000111;
      4'h8: seg = 7'b1111111;
      4'h9: seg = 7'b1101111;
      4'hA: seg = 7'b1110111;
      4'hB: seg = 7'b1111100;
      4'hC: seg = 7'b0111001;
      4'hD: seg = 7'b1011110;
      4'hE: seg = 7'b1111001;
      default: seg = 7'b1110001;
    endcase
  end
endmodule
`;

export const FPGA_UART_TX_VERILOG = `// EleclyraFPGA 8N1 UART Beacon Transmitter
// Sends ASCII 'A'..'P' whenever sw0 is HIGH, showing current nibble on count[3:0] & 7-seg
module uart_beacon(
  input wire clk,
  input wire rst,
  input wire sw0,
  input wire sw1,
  output reg [3:0] count,
  output reg [6:0] seg,
  output wire blink,
  output wire tx
);
  reg [3:0] bit_pos;
  reg [9:0] shift_frame;
  reg active;

  assign tx = active ? shift_frame[0] : 1'b1;
  assign blink = active;

  always @(posedge clk or posedge rst) begin
    if (rst) begin
      count <= 4'd0;
      bit_pos <= 4'd0;
      shift_frame <= 10'b1111111111;
      active <= 1'b0;
    end else if (!active) begin
      if (sw0) begin
        active <= 1'b1;
        bit_pos <= 4'd0;
        shift_frame <= {1'b1, sw1 ? 8'h30 : 8'h41, 1'b0} + {1'b0, count, 1'b0};
      end
    end else begin
      shift_frame <= {1'b1, shift_frame[9:1]};
      if (bit_pos == 4'd9) begin
        active <= 1'b0;
        count <= count + 4'd1;
      end else begin
        bit_pos <= bit_pos + 4'd1;
      end
    end
  end

  always @(*) begin
    case (count)
      4'd0: seg = 7'b0111111;
      4'd1: seg = 7'b0000110;
      4'd2: seg = 7'b1011011;
      4'd3: seg = 7'b1001111;
      4'd4: seg = 7'b1100110;
      4'd5: seg = 7'b1101101;
      4'd6: seg = 7'b1111101;
      4'd7: seg = 7'b0000111;
      4'd8: seg = 7'b1111111;
      4'd9: seg = 7'b1101111;
      default: seg = 7'b1110111;
    endcase
  end
endmodule
`;

interface Token {
  /** `str` text keeps a leading quote so that it never matches a keyword or symbol */
  kind: 'ident' | 'num' | 'str' | 'sym' | 'eof';
  text: string;
  line: number;
  col: number;
}

class VerilogSyntaxError extends Error {
  public readonly line: number;
  public readonly col: number;
  constructor(line: number, col: number, message: string) {
    super(message);
    this.line = line;
    this.col = col;
  }
}

const MULTI_SYMS = [
  '===', '!==', '>>>', '<<<', '<<=', '>>=', '<=', '>=', '==', '!=', '&&', '||', '<<', '>>', '~&', '~|', '~^', '^~',
  '+:', '-:', '**', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
];

const BASE_DIGITS: Record<string, RegExp> = {
  b: /[01xXzZ_]/,
  o: /[0-7xXzZ_]/,
  d: /[0-9xXzZ_]/,
  h: /[0-9a-fA-FxXzZ_]/,
};
const BITS_PER_DIGIT: Record<string, number> = { b: 1, o: 3, d: 0, h: 4 };
const MAX_TOKENS = 200_000;

function tokenizeVerilog(src: string): Token[] {
  const tokens: Token[] = [];
  const macros = new Map<string, Token[]>();
  /** `ifdef nesting: is this branch active, and has any branch of it been taken */
  const conditions: Array<{ active: boolean; taken: boolean }> = [];
  let i = 0;
  let line = 1;
  let col = 1;

  const advance = (n = 1) => {
    for (let k = 0; k < n; k++) {
      if (src[i] === '\n') {
        line++;
        col = 1;
      } else {
        col++;
      }
      i++;
    }
  };
  const push = (kind: Token['kind'], text: string, l: number, c: number) => {
    if (conditions.some((x) => !x.active)) return;
    if (tokens.length >= MAX_TOKENS) throw new VerilogSyntaxError(l, c, 'The source is too large');
    tokens.push({ kind, text, line: l, col: c });
  };
  const match = (re: RegExp): string | null => {
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m) return null;
    advance(m[0].length);
    return m[0];
  };

  const directive = () => {
    const l = line;
    const c = col;
    advance();
    const name = match(/[A-Za-z_]\w*/y) ?? '';
    const active = !conditions.some((x) => !x.active);
    if (name === 'ifdef' || name === 'ifndef') {
      match(/[ \t]*/y);
      const sym = match(/[A-Za-z_]\w*/y) ?? '';
      const hit = macros.has(sym) === (name === 'ifdef');
      conditions.push({ active: hit, taken: hit });
    } else if (name === 'else' || name === 'elsif') {
      const top = conditions[conditions.length - 1];
      if (!top) throw new VerilogSyntaxError(l, c, `\`${name} without \`ifdef`);
      let hit = true;
      if (name === 'elsif') {
        match(/[ \t]*/y);
        hit = macros.has(match(/[A-Za-z_]\w*/y) ?? '');
      }
      top.active = !top.taken && hit;
      top.taken ||= top.active;
    } else if (name === 'endif') {
      if (!conditions.pop()) throw new VerilogSyntaxError(l, c, '`endif without `ifdef');
    } else if (['timescale', 'default_nettype', 'resetall', 'celldefine', 'endcelldefine'].includes(name)) {
      match(/[^\n]*/y);
    } else if (!active) {
      return;
    } else if (name === 'define') {
      match(/[ \t]*/y);
      const sym = match(/[A-Za-z_]\w*/y);
      if (!sym) throw new VerilogSyntaxError(l, c, '`define needs a name');
      if (src[i] === '(') throw new VerilogSyntaxError(l, c, '`define macros with arguments are not supported');
      const body = (match(/[^\n]*/y) ?? '').replace(/\/\/.*$/, '');
      const toks = tokenizeVerilog(body).slice(0, -1);
      // macros used inside a macro body are expanded here
      macros.set(sym, toks.flatMap((t) => (t.text === '`' ? [] : [t])));
    } else if (name === 'undef') {
      match(/[ \t]*/y);
      macros.delete(match(/[A-Za-z_]\w*/y) ?? '');
    } else if (macros.has(name)) {
      for (const t of macros.get(name)!) push(t.kind, t.text, l, c);
    } else {
      throw new VerilogSyntaxError(l, c, name === 'include' ? '`include is not supported (paste the file here)' : `Undefined macro or directive \`${name}`);
    }
  };

  while (i < src.length) {
    const ch = src[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      advance();
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') advance();
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      if (src.indexOf('*/', i + 2) < 0) throw new VerilogSyntaxError(line, col, "Unterminated comment: '/*' has no closing '*/'");
      advance(2);
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) advance();
      if (i < src.length) advance(2);
      continue;
    }
    // (* attribute *), but not the sensitivity list (*)
    if (ch === '(' && src[i + 1] === '*') {
      let k = i + 2;
      while (/\s/.test(src[k] ?? '')) k++;
      if (src[k] !== ')') {
        advance(2);
        while (i < src.length && !(src[i] === '*' && src[i + 1] === ')')) advance();
        if (i < src.length) advance(2);
        continue;
      }
    }
    if (ch === '`') {
      directive();
      continue;
    }

    const tokLine = line;
    const tokCol = col;

    // Sized literals like 'd9, 4'd9, 7'b0111111, 8'hFF, 1'bz, and '0 / '1
    if (/[0-9]/.test(ch) || ch === "'") {
      let text = /[0-9]/.test(ch) ? match(/\d[\d_]*(?:\.\d[\d_]*)?/y)! : '';
      const based = text.includes('.') ? null : match(/[ \t]*'[sS]?[bBoOdDhH]/y);
      if (based !== null) {
        const size = text ? Number.parseInt(text.replace(/_/g, ''), 10) : 0;
        const base = based[based.length - 1]!.toLowerCase();
        text += based.trim();
        match(/[ \t]*/y);
        let bits = 0;
        let digits = '';
        while (i < src.length) {
          const c = src[i]!;
          // `?` is a z digit (casez), but only while the literal still has room, so that `1'b1?a:b` stays a ternary
          const question =
            c === '?' &&
            (base === 'd' ? digits === '' : size > 0 ? bits < size : /[0-9a-fxz?_]/i.test(src[i + 1] ?? ''));
          if (!question && !BASE_DIGITS[base]!.test(c)) break;
          digits += c;
          if (c !== '_') bits += BITS_PER_DIGIT[base]!;
          advance();
        }
        if (!digits) throw new VerilogSyntaxError(tokLine, tokCol, `Literal '${text}' has no digits`);
        push('num', text + digits, tokLine, tokCol);
        continue;
      }
      if (text) {
        push('num', text, tokLine, tokCol);
        continue;
      }
      if (/[01xXzZ]/.test(src[i + 1] ?? '') && !/[\w$]/.test(src[i + 2] ?? '')) {
        push('num', `'${src[i + 1]}`, tokLine, tokCol);
        advance(2);
        continue;
      }
    }

    // "B" / "\n" / "OK": a string literal is the number made of its ASCII bytes, first character in the top byte
    if (ch === '"') {
      advance();
      let str = '';
      while (i < src.length && src[i] !== '"' && src[i] !== '\n') {
        let c = src[i]!;
        advance();
        if (c === '\\' && i < src.length) {
          const e = src[i]!;
          advance();
          const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', '0': '\0', '\\': '\\', '"': '"' };
          if (!(e in map)) throw new VerilogSyntaxError(tokLine, tokCol, `Unknown escape '\\${e}' in string`);
          c = map[e]!;
        }
        str += c;
      }
      if (src[i] !== '"') throw new VerilogSyntaxError(tokLine, tokCol, 'Unterminated string literal');
      advance();
      push('str', `"${str}`, tokLine, tokCol);
      continue;
    }

    if (/[a-zA-Z_$]/.test(ch)) {
      push('ident', match(/[a-zA-Z_$][a-zA-Z0-9_$]*/y)!, tokLine, tokCol);
      continue;
    }

    const multi = MULTI_SYMS.find((ms) => src.startsWith(ms, i));
    push('sym', multi ?? ch, tokLine, tokCol);
    advance(multi?.length ?? 1);
  }

  tokens.push({ kind: 'eof', text: '', line, col });
  return tokens;
}

const MASKS: bigint[] = [];
function maskOf(width: number): bigint {
  const w = width < 0 ? 0 : width;
  return (MASKS[w] ??= (1n << BigInt(w)) - 1n);
}

type ParsedNumber = Extract<ExprNode, { kind: 'literal' }>;

function parseVerilogNumber(text: string): ParsedNumber {
  if (text.length === 2 && text[0] === "'") {
    const c = text[1]!.toLowerCase();
    return { kind: 'literal', value: c === '1' ? 1 : 0, width: 1, zMask: c === 'z' ? 1 : 0, xMask: c === 'x' ? 1 : 0, fill: true };
  }
  const clean = text.replace(/_/g, '');
  const quoteIdx = clean.indexOf("'");
  if (quoteIdx === -1) {
    if (clean.includes('.')) throw new Error(`Real numbers like ${text} are not supported`);
    const v = BigInt(clean);
    const width = Math.min(MAX_VECTOR_BITS, Math.max(32, v.toString(2).length + 1));
    return { kind: 'literal', value: Number(v & maskOf(width)), width, signed: true };
  }
  const size = quoteIdx > 0 ? Number.parseInt(clean.slice(0, quoteIdx), 10) : 0;
  if (size > 1024) throw new Error(`Literal ${text} is too wide (limit 1024 bits)`);
  let rest = clean.slice(quoteIdx + 1);
  const signed = rest[0]?.toLowerCase() === 's';
  if (signed) rest = rest.slice(1);
  const base = (rest[0] ?? 'd').toLowerCase();
  const digits = rest.slice(1).toLowerCase();

  let val = 0n;
  let zMask = 0n;
  let xMask = 0n;
  let digitBits = 0;
  if (base === 'd') {
    if (/^[z?]$/.test(digits)) {
      zMask = 1n;
      digitBits = 1;
    } else if (digits === 'x') {
      xMask = 1n;
      digitBits = 1;
    } else if (/^\d+$/.test(digits)) {
      val = BigInt(digits);
    } else {
      throw new Error(`Bad decimal literal ${text}`);
    }
  } else {
    const per = BITS_PER_DIGIT[base]!;
    for (const ch of digits) {
      val <<= BigInt(per);
      zMask <<= BigInt(per);
      xMask <<= BigInt(per);
      if (ch === 'z' || ch === '?') zMask |= maskOf(per);
      else if (ch === 'x') xMask |= maskOf(per);
      else val |= BigInt(Number.parseInt(ch, 1 << per));
    }
    digitBits = digits.length * per;
  }
  const width = size > 0 ? size : Math.max(32, val.toString(2).length, digitBits);
  // a leading z / x is repeated up to the literal's width
  if (digitBits > 0 && width > digitBits) {
    const upper = maskOf(width) ^ maskOf(digitBits);
    if (/^[z?]/.test(digits)) zMask |= upper;
    else if (digits[0] === 'x') xMask |= upper;
  }
  const mask = maskOf(width);
  return {
    kind: 'literal',
    value: Number(val & mask),
    width,
    zMask: Number(zMask & mask),
    xMask: Number(xMask & mask),
    signed,
  };
}

function countExprOps(expr: ExprNode): number {
  switch (expr.kind) {
    case 'literal':
    case 'ident':
    case 'slice':
      return 0;
    case 'index':
      return 1 + countExprOps(expr.index);
    case 'pslice':
      return 2 + countExprOps(expr.base);
    case 'call':
      return 4 + expr.args.reduce((acc, it) => acc + countExprOps(it), 0);
    case 'concat':
      return expr.items.reduce((acc, it) => acc + countExprOps(it), 0);
    case 'cast':
      return countExprOps(expr.arg);
    case 'unary':
      return (expr.op.startsWith('$') ? 0 : 1) + countExprOps(expr.arg);
    case 'binary': {
      const cost = expr.op === '+' || expr.op === '-' ? 4 : expr.op === '/' || expr.op === '%' || expr.op === '**' ? 8 : 1;
      return cost + countExprOps(expr.left) + countExprOps(expr.right);
    }
    case 'ternary':
      return 1 + countExprOps(expr.cond) + countExprOps(expr.thenExpr) + countExprOps(expr.elseExpr);
  }
}

function countStmtOps(stmt: StmtNode): number {
  switch (stmt.kind) {
    case 'block':
      return stmt.stmts.reduce((a, s) => a + countStmtOps(s), 0);
    case 'assign':
      return Math.max(1, countExprOps(stmt.expr));
    case 'if':
      return (
        1 +
        countExprOps(stmt.cond) +
        countStmtOps(stmt.thenBranch) +
        (stmt.elseBranch ? countStmtOps(stmt.elseBranch) : 0)
      );
    case 'for':
    case 'while':
      return 2 + countExprOps(stmt.cond) + countStmtOps(stmt.body);
    case 'repeat':
      return 2 + countStmtOps(stmt.body);
    case 'case':
      return (
        stmt.arms.length * 2 +
        countExprOps(stmt.expr) +
        stmt.arms.reduce((a, arm) => a + countStmtOps(arm.body), 0) +
        (stmt.defaultBody ? countStmtOps(stmt.defaultBody) : 0)
      );
    case 'task':
      return stmt.inputs.reduce((a, x) => a + countExprOps(x.expr), 0) + countStmtOps(stmt.body);
    case 'display':
    case 'jump':
      return 0;
  }
}

/** Signal names written anywhere in a statement (loop counters in `for (...)` headers are not included) */
function collectAssignedTargets(stmt: StmtNode, out: Map<string, LValue[]>): void {
  const add = (lv: LValue) => {
    if (lv.parts) lv.parts.forEach(add);
    else {
      const list = out.get(lv.name);
      if (list) list.push(lv);
      else out.set(lv.name, [lv]);
    }
  };
  switch (stmt.kind) {
    case 'block':
      stmt.stmts.forEach((s) => collectAssignedTargets(s, out));
      break;
    case 'assign':
      add(stmt.target);
      break;
    case 'if':
      collectAssignedTargets(stmt.thenBranch, out);
      if (stmt.elseBranch) collectAssignedTargets(stmt.elseBranch, out);
      break;
    case 'for':
    case 'while':
    case 'repeat':
      collectAssignedTargets(stmt.body, out);
      break;
    case 'case':
      stmt.arms.forEach((a) => collectAssignedTargets(a.body, out));
      if (stmt.defaultBody) collectAssignedTargets(stmt.defaultBody, out);
      break;
    case 'task':
      stmt.outputs.forEach((o) => add(o.target));
      collectAssignedTargets(stmt.body, out);
      break;
    case 'display':
    case 'jump':
      break;
  }
}

/** Signal names read anywhere in an expression */
function exprReads(e: ExprNode | undefined, out: Set<string>): void {
  if (!e) return;
  switch (e.kind) {
    case 'literal':
      return;
    case 'ident':
      out.add(e.name);
      return;
    case 'index':
      out.add(e.name);
      exprReads(e.index, out);
      exprReads(e.word, out);
      return;
    case 'slice':
      out.add(e.name);
      exprReads(e.word, out);
      return;
    case 'pslice':
      out.add(e.name);
      exprReads(e.base, out);
      exprReads(e.word, out);
      return;
    case 'call':
    case 'concat':
      (e.kind === 'call' ? e.args : e.items).forEach((x) => exprReads(x, out));
      return;
    case 'cast':
    case 'unary':
      exprReads(e.arg, out);
      return;
    case 'binary':
      exprReads(e.left, out);
      exprReads(e.right, out);
      return;
    case 'ternary':
      exprReads(e.cond, out);
      exprReads(e.thenExpr, out);
      exprReads(e.elseExpr, out);
  }
}

function lvalueReads(lv: LValue, out: Set<string>): void {
  lv.parts?.forEach((p) => lvalueReads(p, out));
  exprReads(lv.index, out);
  exprReads(lv.base, out);
  exprReads(lv.word, out);
}

function stmtReads(s: StmtNode, out: Set<string>): void {
  switch (s.kind) {
    case 'block':
      s.stmts.forEach((x) => stmtReads(x, out));
      return;
    case 'assign':
      exprReads(s.expr, out);
      lvalueReads(s.target, out);
      return;
    case 'if':
      exprReads(s.cond, out);
      stmtReads(s.thenBranch, out);
      if (s.elseBranch) stmtReads(s.elseBranch, out);
      return;
    case 'for':
      stmtReads(s.init, out);
      exprReads(s.cond, out);
      stmtReads(s.step, out);
      stmtReads(s.body, out);
      return;
    case 'while':
      exprReads(s.cond, out);
      stmtReads(s.body, out);
      return;
    case 'repeat':
      exprReads(s.count, out);
      stmtReads(s.body, out);
      return;
    case 'case':
      exprReads(s.expr, out);
      for (const a of s.arms) {
        a.matches.forEach((m) => exprReads(m, out));
        stmtReads(a.body, out);
      }
      if (s.defaultBody) stmtReads(s.defaultBody, out);
      return;
    case 'task':
      s.inputs.forEach((i) => exprReads(i.expr, out));
      stmtReads(s.body, out);
      return;
    case 'display':
      s.args.forEach((a) => typeof a !== 'string' && exprReads(a, out));
      return;
    case 'jump':
  }
}

/** Signals that get a value on every path through the statement (used to spot inferred latches) */
function alwaysAssigned(s: StmtNode, widthOf: (e: ExprNode) => number): Set<string> {
  const names = (lv: LValue): string[] => (lv.parts ? lv.parts.flatMap(names) : [lv.name]);
  const both = (branches: StmtNode[]): Set<string> => {
    const sets = branches.map((b) => alwaysAssigned(b, widthOf));
    return new Set([...(sets[0] ?? [])].filter((n) => sets.every((x) => x.has(n))));
  };
  const all = (list: StmtNode[]) => new Set(list.flatMap((x) => [...alwaysAssigned(x, widthOf)]));
  switch (s.kind) {
    case 'block':
      return all(s.stmts);
    case 'assign':
      return new Set(names(s.target));
    case 'if':
      return s.elseBranch ? both([s.thenBranch, s.elseBranch]) : new Set();
    case 'for':
      return all([s.init, s.body]);
    case 'case': {
      const bodies = s.arms.map((a) => a.body);
      if (s.defaultBody) bodies.push(s.defaultBody);
      else {
        // without a default the arms must list every value of the selector
        const width = widthOf(s.expr);
        const values = new Set(s.arms.flatMap((a) => a.matches.map((m) => (m.kind === 'literal' && !m.zMask && !m.xMask ? m.value : -1))));
        if (s.mode !== 'case' || width > 12 || values.has(-1) || values.size < 2 ** width) return new Set();
      }
      return both(bodies);
    }
    case 'task':
      return new Set([...s.outputs.flatMap((o) => names(o.target)), ...alwaysAssigned(s.body, widthOf)]);
    default:
      return new Set();
  }
}

/** Does any literal with high-Z bits (or a signal that can float) reach the value of this expression? */
function canBeZ(e: ExprNode, floating: ReadonlySet<string>): boolean {
  switch (e.kind) {
    case 'literal':
      return (e.zMask ?? 0) !== 0;
    case 'ident':
    case 'slice':
    case 'index':
    case 'pslice':
      return floating.has(e.name);
    case 'ternary':
      return canBeZ(e.thenExpr, floating) || canBeZ(e.elseExpr, floating);
    case 'concat':
      return e.items.some((x) => canBeZ(x, floating));
    default:
      return false;
  }
}

/** Where a write lands. `key` is null when the address is out of range (the write is dropped). */
interface Slot {
  key: string | null;
  low: number;
  width: number;
  /** Width of the stored signal */
  full: number;
  inout: boolean;
}

interface PendingWrite {
  slot: Slot;
  val: bigint;
  z: bigint;
}

interface TypeInfo {
  w: number;
  s: boolean;
}

const MAX_EXPR_BITS = 1024;
const MAX_LOOP = 4097;
/** Statements one evaluation step may execute, so that nested loops cannot hang the simulation */
const STEP_BUDGET = 400_000;
const DISPLAY_LINES = 200;

/**
 * Expression and statement interpreter. Expressions follow the IEEE 1364 width and sign rules: each node has its own
 * width, the widest operand (or the left-hand side) sets the context width, and an expression is signed only when all
 * its context operands are signed.
 */
type DisplayStmt = Extract<StmtNode, { kind: 'display' }>;

class Interp {
  budget = STEP_BUDGET;
  /** While set, remembers the value every written key had before the current settle pass */
  track: Map<string, [number, number]> | null = null;
  /** External pin values of inout ports, seen through the bits that are released (high-Z) */
  readonly ext = new Map<string, number>();
  readonly log: string[] = [];
  /** `$strobe` calls waiting for the end of the step, and the one active `$monitor` */
  private strobes: DisplayStmt[] = [];
  private monitor: { stmt: DisplayStmt; last: string | null } | null = null;
  private infoCache = new WeakMap<ExprNode, TypeInfo>();
  /** Set by `break` / `continue` until the enclosing loop takes it */
  private jump: 'break' | 'continue' | null = null;

  constructor(
    private readonly signals: ReadonlyMap<string, SignalDecl>,
    private readonly functions: ReadonlyMap<string, VerilogFunction>,
    readonly state: Map<string, number> = new Map(),
    readonly zState: Map<string, number> = new Map(),
  ) {}

  info(e: ExprNode): TypeInfo {
    let r = this.infoCache.get(e);
    if (!r) {
      r = this.computeInfo(e);
      if (r.w > MAX_EXPR_BITS) r = { w: MAX_EXPR_BITS, s: r.s };
      this.infoCache.set(e, r);
    }
    return r;
  }

  private computeInfo(e: ExprNode): TypeInfo {
    switch (e.kind) {
      case 'literal':
        return { w: e.width, s: e.signed === true };
      case 'ident': {
        const sig = this.signals.get(e.name);
        return { w: sig?.width ?? 32, s: sig?.signed === true };
      }
      case 'index': {
        const sig = this.signals.get(e.name);
        return sig?.depth !== undefined && e.word === undefined ? { w: sig.width, s: sig.signed === true } : { w: 1, s: false };
      }
      case 'slice':
        return { w: Math.max(1, e.msb - e.lsb + 1), s: false };
      case 'pslice':
        return { w: e.width, s: false };
      case 'call': {
        const ret = this.signals.get(this.functions.get(e.name)?.ret ?? '');
        return { w: ret?.width ?? 32, s: ret?.signed === true };
      }
      case 'concat':
        return { w: e.items.reduce((a, it) => a + this.info(it).w, 0), s: false };
      case 'cast':
        return { w: e.width, s: this.info(e.arg).s };
      case 'unary': {
        if (e.op === '$clog2') return { w: 32, s: true };
        const a = this.info(e.arg);
        if (e.op === '~' || e.op === '-' || e.op === '+') return a;
        if (e.op === '$signed') return { w: a.w, s: true };
        if (e.op === '$unsigned') return { w: a.w, s: false };
        return { w: 1, s: false };
      }
      case 'binary': {
        switch (e.op) {
          case '+':
          case '-':
          case '*':
          case '/':
          case '%':
          case '&':
          case '|':
          case '^':
          case '~^': {
            const l = this.info(e.left);
            const r = this.info(e.right);
            return { w: Math.max(l.w, r.w), s: l.s && r.s };
          }
          case '<<':
          case '>>':
          case '<<<':
          case '>>>':
          case '**':
            return this.info(e.left);
          default:
            return { w: 1, s: false };
        }
      }
      case 'ternary': {
        const a = this.info(e.thenExpr);
        const b = this.info(e.elseExpr);
        return { w: Math.max(a.w, b.w), s: a.s && b.s };
      }
    }
  }

  /** Widen a `from`-bit pattern to `w` bits, sign-extending when the context is signed */
  private static extend(raw: bigint, from: number, w: number, s: boolean): bigint {
    if (s && from > 0 && from < w && (raw >> BigInt(from - 1)) & 1n) return raw | (maskOf(w) ^ maskOf(from));
    return raw & maskOf(w);
  }

  /** Value at the expression's own width and signedness */
  self(e: ExprNode): bigint {
    const t = this.info(e);
    return this.ev(e, t.w, t.s);
  }

  /** Own value as a number, negative when the expression is signed */
  num(e: ExprNode): number {
    const t = this.info(e);
    const v = this.ev(e, t.w, t.s);
    return Number(t.s ? BigInt.asIntN(t.w, v) : v);
  }

  private read(key: string): bigint {
    return BigInt(this.state.get(key) ?? 0);
  }

  /** The stored word a select reads from, or null when a memory address is out of range */
  private wordKey(name: string, word: ExprNode | undefined): string | null {
    if (word === undefined) return name;
    const sig = this.signals.get(name);
    const idx = this.num(word) - (sig?.base ?? 0);
    return idx >= 0 && idx < (sig?.depth ?? 0) ? `${name}[${idx}]` : null;
  }

  private selectLow(e: Extract<ExprNode, { kind: 'index' | 'slice' | 'pslice' }>): number {
    const lsb = this.signals.get(e.name)?.lsb ?? 0;
    if (e.kind === 'slice') return e.msb >= e.lsb ? e.lsb - lsb : 0;
    if (e.kind === 'index') return this.num(e.index) - lsb;
    const base = this.num(e.base);
    return (e.down ? base - e.width + 1 : base) - lsb;
  }

  /** Bit, part and word selects: returns the pattern read from `map` (values or high-Z mask) */
  private select(e: Extract<ExprNode, { kind: 'index' | 'slice' | 'pslice' }>, map: Map<string, number>): bigint {
    const sig = this.signals.get(e.name);
    if (e.kind === 'index' && e.word === undefined && sig?.depth !== undefined) {
      const key = this.wordKey(e.name, e.index);
      return key === null ? 0n : BigInt(map.get(key) ?? 0);
    }
    const key = this.wordKey(e.name, e.word);
    if (key === null) return 0n;
    const low = this.selectLow(e);
    const width = e.kind === 'index' ? 1 : e.kind === 'pslice' ? e.width : Math.max(1, e.msb - e.lsb + 1);
    if (low > 63 || low <= -width) return 0n;
    const v = BigInt(map.get(key) ?? 0);
    return (low >= 0 ? v >> BigInt(low) : v << BigInt(-low)) & maskOf(width);
  }

  /** Value of `e` in a context `w` bits wide; `s` tells whether the whole expression is signed */
  ev(e: ExprNode, w: number, s: boolean): bigint {
    switch (e.kind) {
      case 'literal': {
        if (e.fill) return e.value ? maskOf(w) : 0n;
        const width = Math.max(1, e.width);
        return e.width === 0 ? 0n : Interp.extend(BigInt.asUintN(width, BigInt(Math.trunc(e.value))), width, w, s);
      }
      case 'ident':
        return Interp.extend(this.read(e.name), this.signals.get(e.name)?.width ?? 32, w, s);
      case 'index':
      case 'slice':
      case 'pslice':
        return Interp.extend(this.select(e, this.state), this.info(e).w, w, s);
      case 'call':
        return Interp.extend(this.callFunction(e), this.info(e).w, w, s);
      case 'concat': {
        let acc = 0n;
        for (const item of e.items) {
          const iw = this.info(item).w;
          if (iw > 0 && !(item.kind === 'literal' && item.width === 0)) acc = (acc << BigInt(iw)) | this.self(item);
        }
        return acc & maskOf(w);
      }
      case 'cast': {
        const a = this.info(e.arg);
        const inner = this.ev(e.arg, Math.max(e.width, a.w), a.s) & maskOf(e.width);
        return Interp.extend(inner, e.width, w, s);
      }
      case 'unary': {
        switch (e.op) {
          case '~':
            return ~this.ev(e.arg, w, s) & maskOf(w);
          case '-':
            return -this.ev(e.arg, w, s) & maskOf(w);
          case '+':
            return this.ev(e.arg, w, s);
          case '$signed':
          case '$unsigned':
            return Interp.extend(this.self(e.arg), this.info(e.arg).w, w, s);
          case '$clog2': {
            const v = this.self(e.arg);
            return BigInt(v <= 1n ? 0 : (v - 1n).toString(2).length) & maskOf(w);
          }
          case '!':
            return this.self(e.arg) === 0n ? 1n : 0n;
          default: {
            const v = this.self(e.arg);
            const all = maskOf(this.info(e.arg).w);
            if (e.op === '&') return v === all ? 1n : 0n;
            if (e.op === '~&') return v === all ? 0n : 1n;
            if (e.op === '|') return v !== 0n ? 1n : 0n;
            if (e.op === '~|') return v !== 0n ? 0n : 1n;
            let parity = e.op === '~^' ? 1n : 0n;
            for (let x = v; x; x >>= 1n) parity ^= x & 1n;
            return parity;
          }
        }
      }
      case 'binary':
        return this.binary(e, w, s);
      case 'ternary':
        return this.self(e.cond) !== 0n ? this.ev(e.thenExpr, w, s) : this.ev(e.elseExpr, w, s);
    }
  }

  private binary(e: Extract<ExprNode, { kind: 'binary' }>, w: number, s: boolean): bigint {
    const { op } = e;
    switch (op) {
      case '&&':
        return this.self(e.left) !== 0n && this.self(e.right) !== 0n ? 1n : 0n;
      case '||':
        return this.self(e.left) !== 0n || this.self(e.right) !== 0n ? 1n : 0n;
      case '==':
      case '===':
      case '!=':
      case '!==':
      case '<':
      case '<=':
      case '>':
      case '>=': {
        const a = this.info(e.left);
        const b = this.info(e.right);
        const cw = Math.max(a.w, b.w);
        const cs = a.s && b.s;
        let l = this.ev(e.left, cw, cs);
        let r = this.ev(e.right, cw, cs);
        if (cs) {
          l = BigInt.asIntN(cw, l);
          r = BigInt.asIntN(cw, r);
        }
        const hit =
          op === '==' || op === '===' ? l === r
          : op === '!=' || op === '!==' ? l !== r
          : op === '<' ? l < r
          : op === '<=' ? l <= r
          : op === '>' ? l > r
          : l >= r;
        return hit ? 1n : 0n;
      }
      case '<<':
      case '<<<':
      case '>>':
      case '>>>': {
        const l = this.ev(e.left, w, s);
        const n = this.self(e.right);
        if (op === '>>>' && s) return (BigInt.asIntN(w, l) >> (n > BigInt(w) ? BigInt(w) : n)) & maskOf(w);
        if (n >= BigInt(w)) return 0n;
        return op === '<<' || op === '<<<' ? (l << n) & maskOf(w) : l >> n;
      }
      case '**': {
        let base = this.ev(e.left, w, s);
        let exp = this.self(e.right);
        const et = this.info(e.right);
        if (et.s && BigInt.asIntN(et.w, exp) < 0n) return base === 1n ? 1n : 0n;
        let out = 1n;
        for (let i = 0; exp > 0n && i < 64; i++, exp >>= 1n) {
          if (exp & 1n) out = (out * base) & maskOf(w);
          base = (base * base) & maskOf(w);
        }
        return out & maskOf(w);
      }
      default: {
        const l = this.ev(e.left, w, s);
        const r = this.ev(e.right, w, s);
        if (op === '+') return (l + r) & maskOf(w);
        if (op === '-') return (l - r) & maskOf(w);
        if (op === '*') return (l * r) & maskOf(w);
        if (op === '&') return l & r;
        if (op === '|') return l | r;
        if (op === '^') return l ^ r;
        if (op === '~^') return ~(l ^ r) & maskOf(w);
        // division by zero is x in Verilog; there is no x here, so it reads as 0
        if (r === 0n) return 0n;
        const a = s ? BigInt.asIntN(w, l) : l;
        const b = s ? BigInt.asIntN(w, r) : r;
        return (op === '/' ? a / b : a % b) & maskOf(w);
      }
    }
  }

  /** High-Z bits of `e` in a `w`-bit context */
  evz(e: ExprNode, w: number): bigint {
    switch (e.kind) {
      case 'literal':
        if (e.fill) return e.zMask ? maskOf(w) : 0n;
        return BigInt(e.zMask ?? 0) & maskOf(w);
      case 'ident':
        return BigInt(this.zState.get(e.name) ?? 0) & maskOf(w);
      case 'index':
      case 'slice':
      case 'pslice':
        return this.select(e, this.zState) & maskOf(w);
      case 'concat': {
        let acc = 0n;
        for (const item of e.items) {
          const iw = this.info(item).w;
          acc = (acc << BigInt(iw)) | this.evz(item, iw);
        }
        return acc & maskOf(w);
      }
      case 'ternary':
        return this.self(e.cond) !== 0n ? this.evz(e.thenExpr, w) : this.evz(e.elseExpr, w);
      case 'unary':
        return e.op === '+' || e.op === '$signed' || e.op === '$unsigned' ? this.evz(e.arg, w) : 0n;
      default:
        return 0n;
    }
  }

  /** Right-hand side of an assignment to a `width`-bit target */
  rhs(e: ExprNode, width: number): { val: bigint; z: bigint } {
    const t = this.info(e);
    const w = Math.max(width, t.w);
    return { val: this.ev(e, w, t.s) & maskOf(width), z: this.evz(e, w) & maskOf(width) };
  }

  private callFunction(e: Extract<ExprNode, { kind: 'call' }>): bigint {
    const fn = this.functions.get(e.name);
    if (!fn) return 0n;
    // Arguments are read first, then loaded into the function's own (mangled) signals
    const args = fn.params.map((p, i) => this.rhs(e.args[i]!, this.signals.get(p)?.width ?? 1).val);
    fn.params.forEach((p, i) => this.store(p, args[i]!));
    this.store(fn.ret, 0n);
    this.exec(fn.body, []);
    return this.read(fn.ret);
  }

  private store(name: string, val: bigint): void {
    const full = this.signals.get(name)?.width ?? 1;
    this.write({ key: name, low: 0, width: full, full, inout: false }, val, 0n);
  }

  /** Resolve a target now: non-blocking assignments use the index values from the moment they are queued */
  resolve(t: LValue): Slot[] {
    if (t.parts) return t.parts.flatMap((p) => this.resolve(p));
    const sig = this.signals.get(t.name);
    const full = sig?.width ?? 1;
    const lsb = sig?.lsb ?? 0;
    const isMemory = sig?.depth !== undefined;
    let key: string | null = t.name;
    let bit = t.index;
    if (isMemory) {
      key = this.wordKey(t.name, t.word ?? t.index);
      if (t.word === undefined) bit = undefined;
    }
    let low = 0;
    let width = full;
    if (t.msb !== undefined && t.lsb !== undefined) {
      low = t.lsb - lsb;
      width = Math.max(1, t.msb - t.lsb + 1);
    } else if (t.base !== undefined) {
      width = t.width ?? 1;
      const base = this.num(t.base);
      low = (t.down ? base - width + 1 : base) - lsb;
    } else if (bit !== undefined) {
      low = this.num(bit) - lsb;
      width = 1;
    }
    return [{ key, low, width, full, inout: sig?.direction === 'inout' }];
  }

  write(slot: Slot, val: bigint, z: bigint): void {
    const { key, low, width, full } = slot;
    if (key === null || low >= full || low + width <= 0) return;
    const cur = this.state.get(key) ?? 0;
    const curZ = this.zState.get(key) ?? 0;
    const all = maskOf(full);
    let next: bigint;
    let nextZ: bigint;
    if (low === 0 && width >= full) {
      next = val & all;
      nextZ = z & all;
    } else {
      const shift = BigInt(low);
      const m = (maskOf(width) << shift) & all; // a negative shift moves right
      next = (BigInt(cur) & ~m) | (((val & maskOf(width)) << shift) & m);
      nextZ = (BigInt(curZ) & ~m) | (((z & maskOf(width)) << shift) & m);
    }
    if (slot.inout && nextZ !== 0n) {
      const ext = this.ext.get(key);
      if (ext !== undefined) next = (next & ~nextZ) | (BigInt(ext) & nextZ);
    }
    const n = Number(next);
    const nz = Number(nextZ);
    if (n === cur && nz === curZ) return;
    if (this.track && !this.track.has(key)) this.track.set(key, [cur, curZ]);
    this.state.set(key, n);
    this.zState.set(key, nz);
  }

  /** Split a value across the slots of a (possibly concatenated) target, most significant first */
  private split(slots: Slot[], val: bigint, z: bigint): PendingWrite[] {
    let shift = slots.reduce((a, s) => a + s.width, 0);
    return slots.map((slot) => {
      shift -= slot.width;
      const by = BigInt(shift);
      return { slot, val: (val >> by) & maskOf(slot.width), z: (z >> by) & maskOf(slot.width) };
    });
  }

  assign(target: LValue, expr: ExprNode, queue: PendingWrite[] | null): void {
    const slots = this.resolve(target);
    const width = slots.reduce((a, s) => a + s.width, 0);
    const { val, z } = this.rhs(expr, width);
    if (slots.length === 1) {
      if (queue) queue.push({ slot: slots[0]!, val, z });
      else this.write(slots[0]!, val, z);
      return;
    }
    for (const w of this.split(slots, val, z)) {
      if (queue) queue.push(w);
      else this.write(w.slot, w.val, w.z);
    }
  }

  exec(stmt: StmtNode, queue: PendingWrite[]): void {
    if (--this.budget < 0) return;
    switch (stmt.kind) {
      case 'block':
        for (const s of stmt.stmts) {
          this.exec(s, queue);
          if (this.jump) break;
        }
        break;
      case 'jump':
        this.jump = stmt.to;
        break;
      case 'assign':
        this.assign(stmt.target, stmt.expr, stmt.nonBlocking ? queue : null);
        break;
      case 'if':
        if (this.self(stmt.cond) !== 0n) this.exec(stmt.thenBranch, queue);
        else if (stmt.elseBranch) this.exec(stmt.elseBranch, queue);
        break;
      case 'for':
        this.exec(stmt.init, queue);
        // bounded: a loop that never ends must not hang the simulation
        for (let guard = 0; guard < MAX_LOOP && this.budget >= 0 && this.self(stmt.cond) !== 0n; guard++) {
          this.exec(stmt.body, queue);
          if (this.takeBreak()) break;
          this.exec(stmt.step, queue);
        }
        break;
      case 'while':
        for (let guard = 0; guard < MAX_LOOP && this.budget >= 0 && this.self(stmt.cond) !== 0n; guard++) {
          this.exec(stmt.body, queue);
          if (this.takeBreak()) break;
        }
        break;
      case 'repeat': {
        const n = Math.min(MAX_LOOP, this.num(stmt.count));
        for (let k = 0; k < n && this.budget >= 0; k++) {
          this.exec(stmt.body, queue);
          if (this.takeBreak()) break;
        }
        break;
      }
      case 'case':
        this.execCase(stmt, queue);
        break;
      case 'task': {
        const values = stmt.inputs.map((i) => this.rhs(i.expr, this.signals.get(i.param)?.width ?? 1).val);
        stmt.inputs.forEach((i, k) => this.store(i.param, values[k]!));
        this.exec(stmt.body, queue);
        for (const o of stmt.outputs) this.assign(o.target, { kind: 'ident', name: o.param }, null);
        break;
      }
      case 'display':
        if (stmt.when === 'monitor') this.monitor = { stmt, last: null };
        else if (stmt.when === 'strobe') {
          if (this.strobes.length < DISPLAY_LINES) this.strobes.push(stmt);
        } else this.print(this.format(stmt));
        break;
    }
  }

  /** Consumes a pending `break` (true) or `continue` (false) at the end of a loop body */
  private takeBreak(): boolean {
    const jump = this.jump;
    this.jump = null;
    return jump === 'break';
  }

  private execCase(stmt: Extract<StmtNode, { kind: 'case' }>, queue: PendingWrite[]): void {
    let { w, s } = this.info(stmt.expr);
    for (const arm of stmt.arms) {
      for (const m of arm.matches) {
        const t = this.info(m);
        w = Math.max(w, t.w);
        s &&= t.s;
      }
    }
    const sel = this.ev(stmt.expr, w, s);
    const selZ = this.evz(stmt.expr, w);
    for (const arm of stmt.arms) {
      for (const m of arm.matches) {
        const v = this.ev(m, w, s);
        const z = this.evz(m, w);
        const x = m.kind === 'literal' ? BigInt(m.xMask ?? 0) : 0n;
        let hit: boolean;
        if (stmt.mode === 'case') hit = x === 0n && v === sel && z === selZ;
        else {
          const ignore = z | selZ | (stmt.mode === 'casex' ? x : 0n);
          hit = ((sel ^ v) & (maskOf(w) ^ (ignore & maskOf(w)))) === 0n;
        }
        if (hit) {
          this.exec(arm.body, queue);
          return;
        }
      }
    }
    if (stmt.defaultBody) this.exec(stmt.defaultBody, queue);
  }

  /** End of a step: `$strobe` prints the settled values, `$monitor` prints when its text changed */
  flush(): void {
    for (const s of this.strobes.splice(0)) this.print(this.format(s));
    if (!this.monitor) return;
    const text = this.format(this.monitor.stmt);
    if (text !== this.monitor.last) this.print(text);
    this.monitor.last = text;
  }

  clearOutput(): void {
    this.log.length = 0;
    this.strobes.length = 0;
    this.monitor = null;
  }

  private print(line: string): void {
    if (this.log.length >= DISPLAY_LINES) return;
    this.log.push(line);
    console.log(`[verilog] ${line}`);
  }

  private format(stmt: DisplayStmt): string {
    const rest = [...stmt.args];
    let out = '';
    const show = (e: string | ExprNode, spec: string): string => {
      if (typeof e === 'string') return e;
      const v = this.self(e);
      if (spec === 'b') return v.toString(2).padStart(this.info(e).w, '0');
      if (spec === 'h' || spec === 'x') return v.toString(16).padStart(Math.ceil(this.info(e).w / 4), '0');
      if (spec === 'o') return v.toString(8);
      if (spec === 'c') return String.fromCharCode(Number(v & 0xffn));
      if (spec === 's') {
        let text = '';
        for (let x = v; x; x >>= 8n) text = String.fromCharCode(Number(x & 0xffn)) + text;
        return text;
      }
      return String(this.num(e));
    };
    while (rest.length > 0) {
      const a = rest.shift()!;
      if (typeof a !== 'string') {
        out += show(a, 'd');
        continue;
      }
      out += a.replace(/%0?\d*([a-zA-Z%])/g, (_, spec: string) => {
        const c = spec.toLowerCase();
        if (c === '%') return '%';
        if (c === 'm') return '';
        const arg = rest.shift();
        return arg === undefined ? '' : show(arg, c);
      });
    }
    return out;
  }
}

/** Shared by a top module and every module instantiated below it (bounds the size of the flattened design) */
interface ElaborationContext {
  modules: Map<string, Token[]>;
  depth: number;
  instances: { count: number };
  generated: { count: number };
}
const MAX_INSTANCES = 128;
const MAX_INSTANCE_DEPTH = 8;
const MAX_MEMORY_WORDS = 4096;
const MAX_GENERATE_ITERATIONS = 2048;

const newContext = (modules: Map<string, Token[]> = new Map()): ElaborationContext => ({
  modules,
  depth: 0,
  instances: { count: 0 },
  generated: { count: 0 },
});

type NameMap = (name: string) => string;

function renameLValue(lv: LValue, f: NameMap): LValue {
  const ex = (e: ExprNode) => renameExpr(e, f);
  return {
    ...lv,
    name: lv.parts ? '' : f(lv.name),
    ...(lv.parts ? { parts: lv.parts.map((p) => renameLValue(p, f)) } : {}),
    ...(lv.index ? { index: ex(lv.index) } : {}),
    ...(lv.base ? { base: ex(lv.base) } : {}),
    ...(lv.word ? { word: ex(lv.word) } : {}),
  };
}

function renameExpr(e: ExprNode, f: NameMap): ExprNode {
  const r = (x: ExprNode) => renameExpr(x, f);
  switch (e.kind) {
    case 'literal':
      return e;
    case 'ident':
      return { kind: 'ident', name: f(e.name) };
    case 'index':
      return { ...e, name: f(e.name), index: r(e.index), ...(e.word ? { word: r(e.word) } : {}) };
    case 'slice':
      return { ...e, name: f(e.name), ...(e.word ? { word: r(e.word) } : {}) };
    case 'pslice':
      return { ...e, name: f(e.name), base: r(e.base), ...(e.word ? { word: r(e.word) } : {}) };
    case 'call':
      return { kind: 'call', name: f(e.name), args: e.args.map(r) };
    case 'concat':
      return { kind: 'concat', items: e.items.map(r) };
    case 'cast':
      return { ...e, arg: r(e.arg) };
    case 'unary':
      return { ...e, arg: r(e.arg) };
    case 'binary':
      return { ...e, left: r(e.left), right: r(e.right) };
    case 'ternary':
      return { kind: 'ternary', cond: r(e.cond), thenExpr: r(e.thenExpr), elseExpr: r(e.elseExpr) };
  }
}

function renameStmt(s: StmtNode, f: NameMap): StmtNode {
  const ex = (x: ExprNode) => renameExpr(x, f);
  const st = (x: StmtNode) => renameStmt(x, f);
  switch (s.kind) {
    case 'block':
      return { kind: 'block', stmts: s.stmts.map(st) };
    case 'assign':
      return { ...s, target: renameLValue(s.target, f), expr: ex(s.expr) };
    case 'if':
      return { kind: 'if', cond: ex(s.cond), thenBranch: st(s.thenBranch), elseBranch: s.elseBranch ? st(s.elseBranch) : null };
    case 'for':
      return { kind: 'for', init: st(s.init), cond: ex(s.cond), step: st(s.step), body: st(s.body) };
    case 'while':
      return { kind: 'while', cond: ex(s.cond), body: st(s.body) };
    case 'repeat':
      return { kind: 'repeat', count: ex(s.count), body: st(s.body) };
    case 'case':
      return {
        kind: 'case',
        mode: s.mode,
        expr: ex(s.expr),
        arms: s.arms.map((a) => ({ matches: a.matches.map(ex), body: st(a.body) })),
        defaultBody: s.defaultBody ? st(s.defaultBody) : null,
      };
    case 'task':
      return {
        kind: 'task',
        inputs: s.inputs.map((i) => ({ param: f(i.param), expr: ex(i.expr) })),
        outputs: s.outputs.map((o) => ({ param: f(o.param), target: renameLValue(o.target, f) })),
        body: st(s.body),
      };
    case 'display':
      return { ...s, args: s.args.map((a) => (typeof a === 'string' ? a : ex(a))) };
    case 'jump':
      return s;
  }
}

/** Binary operators from loosest to tightest binding */
const PRECEDENCE: ReadonlyArray<ReadonlyArray<string>> = [
  ['||'],
  ['&&'],
  ['|'],
  ['^', '~^', '^~'],
  ['&'],
  ['==', '!=', '===', '!=='],
  ['<', '<=', '>', '>='],
  ['<<', '>>', '<<<', '>>>'],
  ['+', '-'],
  ['*', '/', '%'],
  ['**'],
];
const UNARY_OPS = new Set(['~', '!', '-', '+', '&', '|', '^', '~&', '~|', '~^', '^~']);
const NET_TYPES = new Set(['wire', 'tri', 'reg', 'logic', 'integer', 'int', 'bit', 'byte']);
const GATES = new Set(['and', 'nand', 'or', 'nor', 'xor', 'xnor', 'not', 'buf', 'bufif0', 'bufif1', 'notif0', 'notif1']);
const UNSUPPORTED = new Set([
  'union', 'interface', 'modport', 'package', 'import', 'export', 'class', 'program',
  'specify', 'primitive', 'table', 'defparam', 'covergroup', 'property', 'sequence', 'assert', 'assume', 'cover',
  'forever', 'wait', 'disable', 'fork', 'force', 'release', 'deassign', 'return', 'do',
  'foreach', 'event', 'real', 'realtime', 'time', 'wand', 'wor', 'supply0', 'supply1', 'trireg', 'shortint', 'longint',
]);

interface VectorType {
  msb: number;
  lsb: number;
  signed: boolean;
  ranged: boolean;
  fields?: StructFields;
}

/** A name scope: a function, task, named block or generate block */
interface Scope {
  names: Map<string, string>;
  prefix: string;
}

class VerilogParser {
  private pos = 0;
  private signals = new Map<string, SignalDecl>();
  private params = new Map<string, number>();
  private paramTypes = new Map<string, TypeInfo>();
  private genvars = new Map<string, number>();
  private functions = new Map<string, VerilogFunction>();
  private tasks = new Map<string, VerilogTask>();
  private declInits: StmtNode[] = [];
  private initials: StmtNode[] = [];
  private headerPortOrder: string[] = [];
  private scopes: Scope[] = [];
  private blockCount = 0;
  private warnings: VerilogError[] = [];
  private typedefs = new Map<string, VectorType>();
  private loopDepth = 0;
  /** Where blocking assignments inside clocked blocks were written */
  private blockingInEdge = new Map<string, { line?: number; col?: number }>();
  private assigns: Array<{ target: LValue; expr: ExprNode }> = [];
  private alwaysBlocks: AlwaysBlock[] = [];
  private constEval = new Interp(this.signals, this.functions);

  private tokens: Token[];
  constructor(
    tokens: Token[],
    private readonly ctx: ElaborationContext = newContext(),
    private readonly paramOverrides: Map<string, number> = new Map(),
  ) {
    this.tokens = tokens;
  }

  private fail(at: Token | { line?: number; col?: number }, message: string): never {
    throw new VerilogSyntaxError(at.line ?? 1, at.col ?? 1, message);
  }

  private warn(at: Token | { line?: number; col?: number }, message: string): void {
    const line = at.line ?? 1;
    if (this.warnings.length < 40 && !this.warnings.some((w) => w.line === line && w.message === message)) {
      this.warnings.push({ line, col: at.col ?? 1, message });
    }
  }

  /** Scoped (function, block or generate local) name of `name`, or undefined for a module-level one */
  private local(name: string): string | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const hit = this.scopes[i]!.names.get(name);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }

  private resolve(name: string): string {
    return this.local(name) ?? name;
  }

  private isConst(e: ExprNode): boolean {
    switch (e.kind) {
      case 'literal':
        return true;
      case 'unary':
        return this.isConst(e.arg);
      case 'binary':
        return this.isConst(e.left) && this.isConst(e.right);
      case 'ternary':
        return this.isConst(e.cond) && this.isConst(e.thenExpr) && this.isConst(e.elseExpr);
      case 'concat':
        return e.items.every((x) => this.isConst(x));
      default:
        return false;
    }
  }

  /** Ranges, part-select bounds and the like must be constants (literals, parameters and arithmetic on them) */
  private constValue(e: ExprNode, at: Token, what = 'Part-select bounds'): number {
    if (!this.isConst(e)) this.fail(at, `${what} must be constant expressions`);
    return this.constEval.num(e);
  }

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)]!;
  }

  private next(): Token {
    const t = this.peek();
    if (t.kind !== 'eof') this.pos++;
    return t;
  }


  private match(text: string): boolean {
    if (this.peek().text === text) {
      this.next();
      return true;
    }
    return false;
  }

  private expect(text: string): Token {
    const t = this.peek();
    if (t.text === 'inside') this.fail(t, "'inside' is not supported: compare with == and ||");
    if (t.text === "'") this.fail(t, "Type casts like signed'(x) are not supported (use $signed or 8'(x))");
    if (t.text === '==' && text === '=') this.fail(t, "Use '=' to assign: '==' only compares");
    const prev = this.tokens[this.pos - 1];
    if (t.text !== text) {
      // a forgotten ';' is noticed on the next line: point at the line that lacks it
      if (text === ';' && prev && prev.line < t.line) {
        this.fail({ line: prev.line, col: prev.col + prev.text.length }, `Expected ';' after '${prev.text}' (got '${t.text || 'EOF'}' on line ${t.line})`);
      }
      this.fail(t, `Expected '${text}', got '${t.text || 'EOF'}'`);
    }
    return this.next();
  }

  private expectIdent(): Token {
    const t = this.peek();
    if (t.kind !== 'ident') this.fail(t, `Expected identifier, got '${t.text || 'EOF'}'`);
    return this.next();
  }

  private parseRange(): { msb: number; lsb: number; size: boolean } {
    const at = this.expect('[');
    const msb = this.constValue(this.parseExpr(), at, 'Vector ranges');
    // `[16]` is the SystemVerilog short form of `[0:15]`
    const size = this.peek().text === ']';
    let lsb = 0;
    if (!size) {
      this.expect(':');
      lsb = this.constValue(this.parseExpr(), at, 'Vector ranges');
    }
    this.expect(']');
    // Untrusted source: per-bit loops run over this range, so `[1e9:0]` would hang the tab.
    const limit = 65536;
    if (!Number.isFinite(msb) || !Number.isFinite(lsb) || Math.abs(msb) > limit || Math.abs(lsb) > limit) {
      this.fail(at, 'Vector range is out of bounds');
    }
    if (size) return { msb: msb - 1, lsb: 0, size };
    return { msb: Math.max(msb, lsb), lsb: Math.min(msb, lsb), size };
  }

  /** Vectors are held as JS numbers between steps, so they must fit in 53 bits */
  private parseVectorRange(): { msb: number; lsb: number } {
    const at = this.peek();
    const r = this.parseRange();
    if (Math.abs(r.msb) > 1024 || Math.abs(r.lsb) > 1024) this.fail(at, 'Vector range is out of bounds (limit 1024 bits)');
    const width = r.msb - r.lsb + 1;
    if (width > MAX_VECTOR_BITS) {
      this.fail(at, `Vectors wider than ${MAX_VECTOR_BITS} bits are not supported here (this one is ${width} bits)`);
    }
    if (this.peek().text === '[') this.fail(this.peek(), 'Multi-dimensional packed vectors are not supported');
    return r;
  }

  private declareSignal(decl: Omit<SignalDecl, 'width'>, explicitRange = true): string {
    const scope = this.scopes[this.scopes.length - 1];
    let name = decl.name;
    if (scope) {
      name = scope.prefix + decl.name;
      scope.names.set(decl.name, name);
    }
    const existing = this.signals.get(name);
    if (existing) {
      if (decl.direction !== 'internal') existing.direction = decl.direction;
      if (decl.kind === 'reg') existing.kind = 'reg';
      if (explicitRange) {
        existing.msb = decl.msb;
        existing.lsb = decl.lsb;
        existing.width = decl.msb - decl.lsb + 1;
      }
      if (decl.signed) existing.signed = true;
      if (decl.explicitReg) existing.explicitReg = true;
      // a port is declared twice on purpose (`output y; reg y;`), an internal signal is not
      else if (existing.direction === 'internal' && decl.direction === 'internal' && !decl.scratch && decl.line !== undefined) {
        this.warn({ line: decl.line }, `'${decl.name}' is declared twice (first on line ${existing.line ?? '?'})`);
      }
      if (decl.depth !== undefined) {
        existing.depth = decl.depth;
        existing.base = decl.base;
      }
    } else {
      this.signals.set(name, { ...decl, name, width: decl.msb - decl.lsb + 1 });
    }
    return name;
  }

  /** `[signed] [msb:lsb]` after a net type keyword */
  private parseType(netType: string): { msb: number; lsb: number; signed: boolean; ranged: boolean } {
    let signed = netType === 'integer' || netType === 'int' || netType === 'byte';
    if (this.match('signed')) signed = true;
    else if (this.match('unsigned')) signed = false;
    let msb = netType === 'integer' || netType === 'int' ? 31 : netType === 'byte' ? 7 : 0;
    let lsb = 0;
    const ranged = this.peek().text === '[';
    if (ranged) ({ msb, lsb } = this.parseVectorRange());
    return { msb, lsb, signed, ranged: ranged || msb > 0 };
  }

  /** `[0:N-1]` after a memory name */
  private parseMemoryDepth(): { depth: number; base: number } | undefined {
    if (this.peek().text !== '[') return undefined;
    const at = this.peek();
    const r = this.parseRange();
    const depth = r.msb - r.lsb + 1;
    if (depth > MAX_MEMORY_WORDS || depth < 1) this.fail(at, `Memories are limited to ${MAX_MEMORY_WORDS} words`);
    if (this.peek().text === '[') this.fail(this.peek(), 'Multi-dimensional memories are not supported');
    return { depth, base: r.lsb };
  }

  /** One `input ...;` / `wire ...;` / `reg ...;` declaration in a module body or block */
  private parseDeclaration(): StmtNode[] {
    const first = this.peek();
    if (first.text === 'typedef') {
      this.parseTypedef();
      return [];
    }
    if (first.text === 'enum') return this.parseVariables('internal', 'logic', this.parseEnum());
    if (first.text === 'struct') return this.parseVariables('internal', 'logic', this.parseStruct());
    const typed = this.typedefs.get(first.text);
    this.next();
    if (typed) return this.parseVariables('internal', 'logic', typed);
    const dir: SignalDecl['direction'] =
      first.text === 'input' ? 'input' : first.text === 'output' ? 'output' : first.text === 'inout' ? 'inout' : 'internal';
    let netType = dir === 'internal' ? first.text : '';
    if (dir !== 'internal' && NET_TYPES.has(this.peek().text)) netType = this.next().text;
    return this.parseVariables(dir, netType, this.parseType(netType));
  }

  /** `enum [type] { A, B = 2, C }`: the names become constants */
  private parseEnum(): VectorType {
    this.expect('enum');
    const netType = NET_TYPES.has(this.peek().text) ? this.next().text : '';
    let type: VectorType = this.parseType(netType);
    const explicit = netType !== '' || type.ranged;
    this.expect('{');
    const names: Array<{ name: string; value: number }> = [];
    let value = 0;
    do {
      const id = this.expectIdent();
      if (this.match('=')) value = this.constValue(this.parseExpr(), id, 'Enum values');
      names.push({ name: id.text, value: value++ });
    } while (this.match(','));
    this.expect('}');
    if (!explicit) {
      const msb = Math.max(0, Math.max(...names.map((n) => n.value)).toString(2).length - 1);
      type = { msb, lsb: 0, signed: false, ranged: true };
    }
    for (const n of names) {
      this.params.set(n.name, n.value);
      this.paramTypes.set(n.name, { w: type.msb - type.lsb + 1, s: type.signed });
    }
    return type;
  }

  /** `typedef enum {...} name_t;` and `typedef logic [3:0] name_t;` */
  private parseTypedef(): void {
    this.expect('typedef');
    let type: VectorType;
    if (this.peek().text === 'enum') type = this.parseEnum();
    else if (this.peek().text === 'struct') type = this.parseStruct();
    else {
      const at = this.peek();
      if (!NET_TYPES.has(at.text)) this.fail(at, `'typedef ${at.text}' is not supported (only enum, struct and vector types)`);
      type = this.parseType(this.next().text);
    }
    this.typedefs.set(this.expectIdent().text, type);
    this.expect(';');
  }

  /** `struct packed { logic [3:0] a; logic b; }`: one vector, first member in the top bits */
  private parseStruct(): VectorType {
    const at = this.expect('struct');
    if (!this.match('packed')) this.fail(at, "Only 'struct packed' is supported");
    const signed = this.match('signed');
    this.expect('{');
    const members: Array<{ name: string; type: VectorType }> = [];
    while (!this.match('}')) {
      const t = this.peek();
      let type = this.typedefs.get(t.text);
      if (type) this.next();
      else if (t.text === 'struct') type = this.parseStruct();
      else if (NET_TYPES.has(t.text)) type = this.parseType(this.next().text);
      else this.fail(t, `Expected a struct member type, got '${t.text || 'EOF'}'`);
      do {
        const id = this.expectIdent();
        if (members.some((m) => m.name === id.text)) this.fail(id, `Struct member '${id.text}' is declared twice`);
        members.push({ name: id.text, type });
      } while (this.match(','));
      this.expect(';');
    }
    const fields = new Map<string, { lsb: number; width: number; signed: boolean; fields?: StructFields }>();
    let lsb = 0;
    for (const m of [...members].reverse()) {
      const width = m.type.msb - m.type.lsb + 1;
      fields.set(m.name, { lsb, width, signed: m.type.signed, fields: m.type.fields });
      lsb += width;
    }
    if (lsb < 1 || lsb > MAX_VECTOR_BITS) this.fail(at, `A packed struct must be 1 to ${MAX_VECTOR_BITS} bits (this one is ${lsb})`);
    return { msb: lsb - 1, lsb: 0, signed, ranged: true, fields };
  }

  /** `s.a`, `s.a[i]`, `s.a[3:1]`, `s.a.b`: a part-select of the whole struct */
  private parseMember(name: string, at: Token, fields: StructFields, word?: ExprNode): ExprNode {
    let offset = 0;
    let field: { lsb: number; width: number; signed: boolean; fields?: StructFields } | undefined;
    let inner: StructFields | undefined = fields;
    while (this.match('.')) {
      const id = this.expectIdent();
      field = inner?.get(id.text);
      if (!field) this.fail(id, `'${at.text}' has no member '${id.text}'`);
      offset += field.lsb;
      inner = field.fields;
    }
    const { width } = field!;
    const literal = (value: number): ExprNode => ({ kind: 'literal', value, width: 32, signed: true });
    const shift = (e: ExprNode): ExprNode => ({ kind: 'binary', op: '+', left: e, right: literal(offset) });
    if (!this.match('[')) return { kind: 'slice', name, msb: offset + width - 1, lsb: offset, word };
    const first = this.parseExpr();
    let out: ExprNode;
    if (this.match(':')) {
      const other = this.constValue(this.parseExpr(), at);
      const one = this.constValue(first, at);
      if (Math.max(one, other) >= width || Math.min(one, other) < 0) this.fail(at, `Bits ${one}:${other} are outside the ${width}-bit member`);
      out = { kind: 'slice', name, msb: offset + Math.max(one, other), lsb: offset + Math.min(one, other), word };
    } else if (this.peek().text === '+:' || this.peek().text === '-:') {
      const down = this.next().text === '-:';
      const count = this.constValue(this.parseExpr(), at);
      if (count < 1 || count > width) this.fail(at, `Part-select width must be 1 to ${width}`);
      out = { kind: 'pslice', name, base: shift(first), width: count, down, word };
    } else {
      if (this.isConst(first) && (this.constEval.num(first) < 0 || this.constEval.num(first) >= width)) {
        this.fail(at, `Bit ${this.constEval.num(first)} is outside the ${width}-bit member`);
      }
      const index = this.isConst(first) ? literal(this.constEval.num(first) + offset) : shift(first);
      out = { kind: 'index', name, index, word };
    }
    this.expect(']');
    return out;
  }

  /** `'{a, b, c}` or `{a, b, c}` after an array name: one initial value per word */
  private parseArrayInit(name: string, at: Token, mem: { depth: number; base: number }): StmtNode[] {
    this.match("'");
    this.expect('{');
    const values: ExprNode[] = [];
    do {
      values.push(this.parseExpr());
    } while (this.match(','));
    this.expect('}');
    if (values.length !== mem.depth) this.fail(at, `'${at.text}' has ${mem.depth} words but ${values.length} initial values`);
    return values.map((expr, k): StmtNode => {
      const index: ExprNode = { kind: 'literal', value: mem.base + k, width: 32, signed: true };
      return { kind: 'assign', target: { name, index, line: at.line, col: at.col }, expr, nonBlocking: false };
    });
  }

  private parseVariables(dir: SignalDecl['direction'], netType: string, type: VectorType): StmtNode[] {
    const isVariable = netType !== '' && netType !== 'wire' && netType !== 'tri';
    const inits: StmtNode[] = [];
    while (true) {
      const id = this.expectIdent();
      const mem = dir === 'internal' ? this.parseMemoryDepth() : undefined;
      const name = this.declareSignal(
        {
          name: id.text,
          direction: dir,
          kind: isVariable ? 'reg' : 'wire',
          msb: type.msb,
          lsb: type.lsb,
          signed: type.signed,
          scratch: netType === 'integer' || netType === 'int',
          explicitReg: netType === 'reg',
          line: id.line,
          fields: type.fields,
          ...(mem ?? {}),
        },
        type.ranged || !this.signals.has(this.resolve(id.text)),
      );
      if (mem && this.match('=')) {
        inits.push(...this.parseArrayInit(name, id, mem));
      } else if (this.match('=')) {
        if (dir === 'input') this.fail(id, `Input '${id.text}' cannot have an initial value`);
        const expr = this.parseExpr();
        const target: LValue = { name, line: id.line, col: id.col };
        if (isVariable) inits.push({ kind: 'assign', target, expr, nonBlocking: false });
        else this.assigns.push({ target, expr });
      }
      if (!this.match(',')) break;
    }
    this.expect(';');
    return inits;
  }

  /** `parameter [type] A = 1, B = 2` (body and `#( ... )` header) */
  private parseParameter(local: boolean): void {
    let width: number | undefined;
    let signed: boolean | undefined;
    const readType = () => {
      width = undefined;
      signed = undefined;
      const kw = this.peek().text;
      if (kw === 'integer' || kw === 'int' || kw === 'logic' || kw === 'bit' || kw === 'reg') {
        this.next();
        if (kw === 'integer' || kw === 'int') {
          width = 32;
          signed = true;
        }
      }
      if (this.match('signed')) signed = true;
      else if (this.match('unsigned')) signed = false;
      if (this.peek().text === '[') {
        const r = this.parseVectorRange();
        width = r.msb - r.lsb + 1;
        signed ??= false;
      }
    };
    readType();
    while (true) {
      const id = this.expectIdent();
      const mem = this.parseMemoryDepth();
      if (mem) {
        // a constant table: `localparam [7:0] T [0:3] = '{...}`
        const bits = width ?? 32;
        const name = this.declareSignal({ name: id.text, direction: 'internal', kind: 'reg', msb: bits - 1, lsb: 0, signed: signed === true, scratch: true, ...mem });
        this.expect('=');
        this.declInits.push(...this.parseArrayInit(name, id, mem));
        if (!this.match(',')) return;
        continue;
      }
      const at = this.expect('=');
      const expr = this.parseExpr();
      let value = this.constValue(expr, at, 'Parameter values');
      const own = this.constEval.info(expr);
      const w = width ?? Math.min(MAX_VECTOR_BITS, own.w);
      const s = signed ?? own.s;
      const override = local ? undefined : this.paramOverrides.get(id.text);
      if (override !== undefined) value = override;
      if (width !== undefined && !s) value = Number(BigInt.asUintN(w, BigInt(value)));
      this.params.set(id.text, value);
      this.paramTypes.set(id.text, { w: Math.max(1, w), s });
      // the header list continues with `, B = 2` or `, parameter B = 2`
      if (this.peek().text !== ',') return;
      this.next();
      if (this.match('parameter') || this.match('localparam')) readType();
      else if (this.peek(1).text !== '=') readType();
    }
  }

  parseModule(): CompiledVerilogModule {
    this.expect('module');
    const modName = this.expectIdent().text;

    // Optional #(parameter ...) header
    if (this.match('#')) {
      this.expect('(');
      if (!this.match(')')) {
        this.match('parameter');
        this.parseParameter(false);
        this.expect(')');
      }
    }

    // Optional ANSI or non-ANSI port list
    if (this.match('(')) {
      if (!this.match(')')) {
        let dir: SignalDecl['direction'] = 'internal';
        let variable = false;
        let integer = false;
        let type = { msb: 0, lsb: 0, signed: false, ranged: false };
        let reg = false;
        while (this.peek().kind !== 'eof') {
          const t = this.peek().text;
          if (t === 'input' || t === 'output' || t === 'inout') {
            this.next();
            dir = t;
            const netType = NET_TYPES.has(this.peek().text) ? this.next().text : '';
            variable = netType !== '' && netType !== 'wire' && netType !== 'tri';
            integer = netType === 'integer' || netType === 'int';
            reg = netType === 'reg';
            type = this.parseType(netType);
          }
          const id = this.expectIdent();
          this.headerPortOrder.push(id.text);
          this.declareSignal({
            name: id.text,
            direction: dir,
            kind: variable ? 'reg' : 'wire',
            msb: type.msb,
            lsb: type.lsb,
            signed: type.signed,
            scratch: integer,
            explicitReg: reg,
            line: id.line,
          });
          if (this.match('=')) {
            if (dir !== 'output') this.fail(id, `Only outputs can have an initial value, not '${id.text}'`);
            const target: LValue = { name: id.text, line: id.line, col: id.col };
            const expr = this.parseExpr();
            if (variable) this.declInits.push({ kind: 'assign', target, expr, nonBlocking: false });
            else this.assigns.push({ target, expr });
          }
          if (this.match(',')) continue;
          this.expect(')');
          break;
        }
      }
    }
    this.expect(';');

    while (this.peek().kind !== 'eof' && this.peek().text !== 'endmodule') this.parseItem();
    this.expect('endmodule');

    const ports: VerilogPortDecl[] = [];
    const seenPorts = new Set<string>();
    const pushPort = (s: SignalDecl) => {
      if (s.direction !== 'input' && s.direction !== 'output' && s.direction !== 'inout') return;
      if (seenPorts.has(s.name)) return;
      seenPorts.add(s.name);
      ports.push({
        name: s.name,
        direction: s.direction,
        msb: s.msb,
        lsb: s.lsb,
        width: s.width,
      });
    };
    for (const pname of this.headerPortOrder) {
      const s = this.signals.get(pname);
      if (s) pushPort(s);
    }
    for (const s of this.signals.values()) {
      pushPort(s);
    }

    if (this.ctx.depth === 0) {
      this.checkDrivers();
      this.lintDesign();
    }

    let lutCount = 0;
    let ffCount = 0;
    for (const a of this.assigns) {
      lutCount += Math.max(1, countExprOps(a.expr));
    }
    for (const ab of this.alwaysBlocks) {
      if (ab.sensitivity === 'edge') {
        const assignedRegs = new Map<string, LValue[]>();
        collectAssignedTargets(ab.body, assignedRegs);
        for (const r of assignedRegs.keys()) {
          const sig = this.signals.get(r);
          ffCount += (sig?.width ?? 1) * (sig?.depth ?? 1);
        }
      }
      lutCount += countStmtOps(ab.body);
    }

    let netCount = 0;
    for (const s of this.signals.values()) {
      netCount += s.width * (s.depth ?? 1);
    }

    return {
      moduleName: modName,
      ports,
      signals: this.signals,
      params: this.params,
      functions: this.functions,
      initialBlocks: [...this.declInits, ...this.initials],
      assigns: this.assigns,
      alwaysBlocks: this.alwaysBlocks,
      lutCount,
      ffCount,
      netCount,
      errors: [],
      warnings: this.warnings,
    };
  }

  /** One item of a module body (or of a generate block inside it) */
  private parseItem(): void {
    const t = this.peek();
    const kw = t.text;
    if (kw === ';') {
      this.next();
    } else if (kw === 'input' || kw === 'output' || kw === 'inout' || NET_TYPES.has(kw) || this.startsTypedDecl()) {
      if (this.scopes.length > 0 && (kw === 'input' || kw === 'output' || kw === 'inout')) {
        this.fail(t, 'Ports cannot be declared inside a generate block');
      }
      this.declInits.push(...this.parseDeclaration());
    } else if (kw === 'parameter' || kw === 'localparam') {
      this.next();
      this.parseParameter(kw === 'localparam');
      this.expect(';');
    } else if (kw === 'genvar') {
      this.next();
      do {
        this.expectIdent();
      } while (this.match(','));
      this.expect(';');
    } else if (kw === 'initial') {
      this.next();
      this.initials.push(this.parseStmt());
    } else if (kw === 'function') {
      this.parseFunction();
    } else if (kw === 'task') {
      this.parseTask();
    } else if (kw === 'assign') {
      this.next();
      if (this.peek().text === '#') this.parseDelay();
      do {
        const target = this.parseLValue();
        this.expect('=');
        const expr = this.parseExpr();
        this.checkWidth(target, expr);
        for (const lv of target.parts ?? [target]) {
          const sig = this.signals.get(lv.name);
          if (sig?.explicitReg) this.warn(lv, `'${lv.name}' is a reg: drive it from an always block, or declare it as wire`);
        }
        this.assigns.push({ target, expr });
      } while (this.match(','));
      this.expect(';');
    } else if (kw === 'always' || kw === 'always_ff' || kw === 'always_comb' || kw === 'always_latch') {
      this.alwaysBlocks.push(this.parseAlways());
    } else if (kw === 'generate') {
      this.next();
      while (this.peek().kind !== 'eof' && this.peek().text !== 'endgenerate') this.parseItem();
      this.expect('endgenerate');
    } else if (kw === 'for') {
      this.parseGenerateFor();
    } else if (kw === 'if') {
      this.parseGenerateIf();
    } else if (kw === 'case') {
      this.parseGenerateCase();
    } else if (kw === 'begin') {
      this.parseGenerateBody('');
    } else if (GATES.has(kw)) {
      this.parseGate();
    } else if (this.ctx.modules.has(kw) && this.peek(1).kind !== 'eof') {
      this.parseInstance();
    } else if (UNSUPPORTED.has(kw)) {
      this.fail(t, `'${kw}' is not supported by this simulator`);
    } else if (t.kind === 'ident' && (this.peek(1).text === '#' || (this.peek(1).kind === 'ident' && this.peek(2).text === '('))) {
      this.fail(t, `Unknown module '${kw}': add its 'module ${kw} ... endmodule' to this file`);
    } else {
      this.fail(t, `Unsupported Verilog construct '${kw}'`);
    }
  }

  /** `typedef ...`, `enum ...` or a declaration that uses a typedef name */
  private startsTypedDecl(): boolean {
    const kw = this.peek().text;
    return kw === 'typedef' || kw === 'enum' || kw === 'struct' || (this.typedefs.has(kw) && this.peek(1).kind === 'ident');
  }

  private parseGenerateCase(): void {
    const at = this.expect('case');
    this.expect('(');
    const value = this.constValue(this.parseExpr(), at, 'Generate conditions');
    this.expect(')');
    let taken = false;
    let fallback = -1;
    while (this.peek().kind !== 'eof' && this.peek().text !== 'endcase') {
      let hit = false;
      if (this.match('default')) {
        this.match(':');
        fallback = this.pos;
        this.skipItem();
        continue;
      }
      do {
        hit = this.constValue(this.parseExpr(), at, 'Generate conditions') === value || hit;
      } while (this.match(','));
      this.expect(':');
      if (hit && !taken) {
        taken = true;
        this.parseGenerateBody('');
      } else this.skipItem();
    }
    const end = this.pos;
    this.expect('endcase');
    if (!taken && fallback >= 0) {
      this.pos = fallback;
      this.parseGenerateBody('');
      this.pos = end + 1;
    }
  }

  private parseGenerateBody(suffix: string): void {
    const outer = this.scopes[this.scopes.length - 1]?.prefix ?? '';
    const block = this.match('begin');
    const label = block && this.match(':') ? this.expectIdent().text : `genblk${++this.blockCount}`;
    this.scopes.push({ names: new Map(), prefix: `${outer}${label}${suffix}__` });
    if (block) {
      while (this.peek().kind !== 'eof' && this.peek().text !== 'end') this.parseItem();
      this.expect('end');
      if (this.match(':')) this.expectIdent();
    } else {
      this.parseItem();
    }
    this.scopes.pop();
  }

  /** Step over `( ... )`, honouring nesting */
  private skipParens(): void {
    this.expect('(');
    for (let depth = 1; depth > 0; ) {
      const t = this.next();
      if (t.kind === 'eof') this.fail(t, "Missing ')'");
      if (t.text === '(') depth++;
      else if (t.text === ')') depth--;
    }
  }

  /** Step over one item or statement without elaborating it (the untaken side of a generate `if`) */
  private skipItem(): void {
    const t = this.next();
    if (t.kind === 'eof') this.fail(t, 'Unexpected end of file');
    if (t.text === 'begin') {
      for (let depth = 1; depth > 0; ) {
        const x = this.next();
        if (x.kind === 'eof') this.fail(t, "Missing 'end'");
        if (x.text === 'begin') depth++;
        else if (x.text === 'end') depth--;
      }
      if (this.match(':')) this.next();
    } else if (t.text === 'if') {
      this.skipParens();
      this.skipItem();
      if (this.match('else')) this.skipItem();
    } else if (t.text === 'for') {
      this.skipParens();
      this.skipItem();
    } else if (t.text.startsWith('always') || t.text === 'initial') {
      if (this.match('@')) {
        if (this.peek().text === '(') this.skipParens();
        else this.next();
      }
      this.skipItem();
    } else if (t.text === 'case' || t.text === 'casex' || t.text === 'casez') {
      while (this.peek().kind !== 'eof' && this.next().text !== 'endcase');
    } else if (t.text !== ';') {
      let depth = 0;
      while (this.peek().kind !== 'eof') {
        const x = this.next().text;
        if (x === '(' || x === '{') depth++;
        else if (x === ')' || x === '}') depth--;
        else if (x === ';' && depth <= 0) break;
      }
    }
  }

  private parseGenerateIf(): void {
    const at = this.expect('if');
    this.expect('(');
    const cond = this.constValue(this.parseExpr(), at, 'Generate conditions');
    this.expect(')');
    if (cond) this.parseGenerateBody('');
    else this.skipItem();
    if (this.match('else')) {
      if (cond) this.skipItem();
      else if (this.peek().text === 'if') this.parseGenerateIf();
      else this.parseGenerateBody('');
    }
  }

  /** `for (i = 0; i < N; i = i + 1) begin : name ... end` at module level: unrolled here, `i` becomes a constant */
  private parseGenerateFor(): void {
    const at = this.expect('for');
    this.expect('(');
    this.match('genvar');
    const id = this.expectIdent().text;
    this.expect('=');
    let value = this.constValue(this.parseExpr(), at, 'Generate loop bounds');
    this.expect(';');
    const condStart = this.pos;
    while (this.peek().kind !== 'eof' && this.next().text !== ';');
    const stepStart = this.pos;
    this.pos--; // back onto the ';' so that the step can be skipped as a parenthesised group
    for (let depth = 1; depth > 0; ) {
      this.pos++;
      const x = this.peek();
      if (x.kind === 'eof') this.fail(at, "Missing ')'");
      if (x.text === '(') depth++;
      else if (x.text === ')') depth--;
    }
    this.pos++;
    const bodyStart = this.pos;
    this.skipItem();
    const end = this.pos;

    const previous = this.genvars.get(id);
    while (true) {
      this.genvars.set(id, value);
      this.pos = condStart;
      if (!this.constValue(this.parseExpr(), at, 'Generate loop bounds')) break;
      if (++this.ctx.generated.count > MAX_GENERATE_ITERATIONS) this.fail(at, 'Generate loop has too many iterations');
      this.pos = bodyStart;
      this.parseGenerateBody(`_${value}`);
      this.pos = stepStart;
      if (this.match('++') || this.match('--')) {
        const down = this.tokens[this.pos - 1]!.text === '--';
        this.expect(id);
        value += down ? -1 : 1;
      } else {
        this.expect(id);
        if (this.match('++')) value++;
        else if (this.match('--')) value--;
        else if (this.match('+=')) value += this.constValue(this.parseExpr(), at, 'Generate loop steps');
        else if (this.match('-=')) value -= this.constValue(this.parseExpr(), at, 'Generate loop steps');
        else {
          this.expect('=');
          value = this.constValue(this.parseExpr(), at, 'Generate loop steps');
        }
      }
    }
    if (previous === undefined) this.genvars.delete(id);
    else this.genvars.set(id, previous);
    this.pos = end;
  }

  /** `and g1(y, a, b);` and friends become continuous assignments */
  private parseGate(): void {
    const gate = this.next();
    if (this.peek().text === '#') this.parseDelay();
    do {
      if (this.peek().kind === 'ident') this.next();
      this.expect('(');
      const args: ExprNode[] = [];
      do {
        args.push(this.parseExpr());
      } while (this.match(','));
      this.expect(')');
      const g = gate.text;
      const drive = (out: ExprNode, expr: ExprNode) => this.assigns.push({ target: this.toLValue(out, gate), expr });
      const invert = (arg: ExprNode): ExprNode => ({ kind: 'unary', op: '~', arg });
      if (g.startsWith('bufif') || g.startsWith('notif')) {
        if (args.length !== 3) this.fail(gate, `'${g}' takes (out, in, control)`);
        const data = g.startsWith('not') ? invert(args[1]!) : args[1]!;
        const off: ExprNode = { kind: 'literal', value: 0, width: 1, zMask: 1 };
        const on = g.endsWith('1');
        drive(args[0]!, { kind: 'ternary', cond: args[2]!, thenExpr: on ? data : off, elseExpr: on ? off : data });
      } else if (g === 'not' || g === 'buf') {
        if (args.length < 2) this.fail(gate, `'${g}' takes (out, in)`);
        const input = args[args.length - 1]!;
        for (const out of args.slice(0, -1)) drive(out, g === 'not' ? invert(input) : input);
      } else {
        if (args.length < 3) this.fail(gate, `'${g}' takes an output and at least two inputs`);
        const op: BinaryOp = g === 'and' || g === 'nand' ? '&' : g === 'or' || g === 'nor' ? '|' : '^';
        const joined = args.slice(1).reduce((left, right) => ({ kind: 'binary', op, left, right }));
        drive(args[0]!, g === 'nand' || g === 'nor' || g === 'xnor' ? invert(joined) : joined);
      }
    } while (this.match(','));
    this.expect(';');
  }

  private parseDelay(): void {
    const at = this.expect('#');
    if (this.peek().text === '(') this.skipParens();
    else this.next();
    this.warn(at, 'Delays (#) are not synthesizable and are ignored');
  }

  /** `function [msb:lsb] name; input ...; begin ... end endfunction` (also the ANSI `name(input ..., input ...)` form) */
  private parseFunction(): void {
    this.expect('function');
    this.match('automatic');
    const netType = NET_TYPES.has(this.peek().text) ? this.next().text : '';
    const retType = this.parseType(netType);
    const fname = this.expectIdent().text;
    const outer = this.scopes[this.scopes.length - 1]?.prefix ?? '';
    const scope: Scope = { names: new Map(), prefix: `${outer}${fname}$` };
    this.scopes.push(scope);
    const ret = this.declareSignal({
      name: 'ret',
      direction: 'internal',
      kind: 'wire',
      msb: retType.msb,
      lsb: retType.lsb,
      signed: retType.signed,
      scratch: true,
    });
    scope.names.delete('ret');
    scope.names.set(fname, ret);
    const params = this.parseSubroutine(true).map((p) => p.name);
    const stmts: StmtNode[] = [];
    while (this.peek().kind !== 'eof' && this.peek().text !== 'endfunction') stmts.push(this.parseStmt());
    this.expect('endfunction');
    this.scopes.pop();
    this.functions.set(fname, { params, ret, body: stmts.length === 1 ? stmts[0]! : { kind: 'block', stmts } });
  }

  private parseTask(): void {
    this.expect('task');
    this.match('automatic');
    const name = this.expectIdent().text;
    const outer = this.scopes[this.scopes.length - 1]?.prefix ?? '';
    this.scopes.push({ names: new Map(), prefix: `${outer}${name}$` });
    const params = this.parseSubroutine(false);
    const stmts: StmtNode[] = [];
    while (this.peek().kind !== 'eof' && this.peek().text !== 'endtask') stmts.push(this.parseStmt());
    this.expect('endtask');
    this.scopes.pop();
    this.tasks.set(name, { params, body: { kind: 'block', stmts } });
  }

  /** Port list and local declarations of a function or task; returns the arguments in order */
  private parseSubroutine(isFunction: boolean): VerilogTask['params'] {
    const params: VerilogTask['params'] = [];
    const declare = (dir: 'input' | 'output' | 'inout' | null, type: ReturnType<VerilogParser['parseType']>) => {
      const id = this.expectIdent();
      const name = this.declareSignal({
        name: id.text,
        direction: 'internal',
        kind: 'wire',
        msb: type.msb,
        lsb: type.lsb,
        signed: type.signed,
        scratch: true,
      });
      if (dir) params.push({ name, dir });
    };
    const readType = () => this.parseType(NET_TYPES.has(this.peek().text) ? this.next().text : '');

    if (this.match('(') && !this.match(')')) {
      let dir: 'input' | 'output' | 'inout' = 'input';
      let type = { msb: 0, lsb: 0, signed: false, ranged: false };
      while (true) {
        const t = this.peek().text;
        if (t === 'input' || t === 'output' || t === 'inout') {
          this.next();
          dir = t;
          type = readType();
        } else if (NET_TYPES.has(t) || t === '[') {
          type = readType();
        }
        if (isFunction && dir !== 'input') this.fail(this.peek(), 'Functions can only have inputs');
        declare(dir, type);
        if (this.match(',')) continue;
        this.expect(')');
        break;
      }
    }
    this.expect(';');

    while (true) {
      const t = this.peek().text;
      const dir = t === 'input' || t === 'output' || t === 'inout' ? t : null;
      if (!dir && !NET_TYPES.has(t)) break;
      if (isFunction && dir && dir !== 'input') this.fail(this.peek(), 'Functions can only have inputs');
      if (dir) this.next();
      const type = readType();
      do {
        declare(dir, type);
      } while (this.match(','));
      this.expect(';');
    }
    return params;
  }

  private toLValue(e: ExprNode, at: Token): LValue {
    if (e.kind === 'concat') return { name: '', parts: e.items.map((x) => this.toLValue(x, at)), line: at.line, col: at.col };
    if (e.kind !== 'ident' && e.kind !== 'index' && e.kind !== 'slice' && e.kind !== 'pslice') {
      this.fail(at, 'An output port must be connected to a signal, bit or slice');
    }
    this.checkWritable(e.name, at);
    const where = { line: at.line, col: at.col };
    if (e.kind === 'ident') return { name: e.name, ...where };
    if (e.kind === 'index') return { name: e.name, index: e.index, word: e.word, ...where };
    if (e.kind === 'slice') return { name: e.name, msb: e.msb, lsb: e.lsb, word: e.word, ...where };
    return { name: e.name, base: e.base, width: e.width, down: e.down, word: e.word, ...where };
  }

  private checkWritable(name: string, at: Token): void {
    if (this.signals.get(name)?.direction === 'input') this.fail(at, `Cannot assign to input '${name}'`);
  }

  /**
   * `child #(.P(v)) u1 (.a(x), .y(z));` — the child module is parsed on its own, then flattened into this one under
   * the prefix `u1__`. A port wired to a whole signal of the same width simply becomes that signal, so clocks reach the
   * child's registers in the same step.
   */
  private parseInstance(): void {
    const modTok = this.next();
    if (this.ctx.depth >= MAX_INSTANCE_DEPTH) {
      this.fail(modTok, `Module instances are nested too deeply (limit ${MAX_INSTANCE_DEPTH})`);
    }
    const overrides = new Map<string, number>();
    const positionalParams: number[] = [];
    if (this.match('#')) {
      this.expect('(');
      if (!this.match(')')) {
        while (true) {
          if (this.match('.')) {
            const pname = this.expectIdent().text;
            this.expect('(');
            overrides.set(pname, this.constValue(this.parseExpr(), modTok, 'Parameter values'));
            this.expect(')');
          } else {
            positionalParams.push(this.constValue(this.parseExpr(), modTok, 'Parameter values'));
          }
          if (this.match(',')) continue;
          this.expect(')');
          break;
        }
      }
    }
    if (positionalParams.length > 0) {
      // `#(8, 3)` follows the child's parameter declaration order
      const toks = this.ctx.modules.get(modTok.text)!;
      const names = toks.flatMap((tok, k) => (tok.text === '=' && toks[k - 1]?.kind === 'ident' ? [toks[k - 1]!.text] : []));
      positionalParams.forEach((v, k) => names[k] !== undefined && overrides.set(names[k]!, v));
    }
    do {
      this.parseOneInstance(modTok, overrides);
    } while (this.match(','));
    this.expect(';');
  }

  private parseOneInstance(modTok: Token, overrides: Map<string, number>): void {
    if (++this.ctx.instances.count > MAX_INSTANCES) this.fail(modTok, `Too many module instances (limit ${MAX_INSTANCES})`);
    const outer = this.scopes[this.scopes.length - 1]?.prefix ?? '';
    const instName = outer + this.expectIdent().text;
    let range: { left: number; right: number } | null = null;
    if (this.peek().text === '[') {
      const at = this.next();
      const left = this.constValue(this.parseExpr(), at, 'Instance array ranges');
      this.expect(':');
      const right = this.constValue(this.parseExpr(), at, 'Instance array ranges');
      this.expect(']');
      if (!(Math.abs(left - right) < MAX_INSTANCES)) this.fail(at, `Too many module instances (limit ${MAX_INSTANCES})`);
      range = { left, right };
    }
    this.expect('(');
    const named = new Map<string, { expr: ExprNode | null; at: Token }>();
    const positional: ExprNode[] = [];
    let wildcard = false;
    if (!this.match(')')) {
      while (true) {
        if (this.match('.*') || (this.peek().text === '.' && this.peek(1).text === '*' && this.match('.') && this.match('*'))) {
          wildcard = true;
        } else if (this.match('.')) {
          const at = this.expectIdent();
          let expr: ExprNode | null;
          if (this.match('(')) {
            expr = this.peek().text === ')' ? null : this.parseExpr();
            this.expect(')');
          } else {
            const name = this.resolve(at.text);
            if (!this.signals.has(name)) this.fail(at, `Undeclared signal '${at.text}'`);
            expr = { kind: 'ident', name };
          }
          named.set(at.text, { expr, at });
        } else {
          positional.push(this.parseExpr());
        }
        if (this.match(',')) continue;
        this.expect(')');
        break;
      }
    }

    if (!range) {
      this.elaborate(modTok, overrides, instName, named, positional, wildcard, null);
      return;
    }
    const size = Math.abs(range.left - range.right) + 1;
    const step = range.left >= range.right ? 1 : -1;
    for (let k = 0; k < size; k++) {
      if (k > 0 && ++this.ctx.instances.count > MAX_INSTANCES) this.fail(modTok, `Too many module instances (limit ${MAX_INSTANCES})`);
      // the right-hand index of the range takes the lowest bits
      this.elaborate(modTok, overrides, `${instName}_${range.right + k * step}`, new Map(named), positional, wildcard, { k, size });
    }
  }

  /** The bits of a connection that element `k` of an instance array gets: its own share, or all of a port-sized signal */
  private arrayShare(conn: ExprNode, port: VerilogPortDecl, element: { k: number; size: number }, at: Token): ExprNode {
    const width = this.constEval.info(conn).w;
    if (width === port.width) return conn;
    const whole = conn.kind === 'ident' && this.signals.get(conn.name)?.depth === undefined;
    if (width !== port.width * element.size || (!whole && conn.kind !== 'slice')) {
      this.fail(at, `Port '${port.name}' needs a ${port.width}- or ${port.width * element.size}-bit signal, not ${width} bit(s)`);
    }
    const ref = conn as Extract<ExprNode, { kind: 'ident' | 'slice' }>;
    const base = conn.kind === 'slice' ? conn.lsb : (this.signals.get(ref.name)?.lsb ?? 0);
    const lsb = base + element.k * port.width;
    const word = conn.kind === 'slice' ? conn.word : undefined;
    return { kind: 'slice', name: ref.name, msb: lsb + port.width - 1, lsb, word };
  }

  private elaborate(
    modTok: Token,
    overrides: Map<string, number>,
    instName: string,
    named: Map<string, { expr: ExprNode | null; at: Token }>,
    positional: ExprNode[],
    wildcard: boolean,
    element: { k: number; size: number } | null,
  ): void {
    const child = new VerilogParser(
      this.ctx.modules.get(modTok.text)!,
      { ...this.ctx, depth: this.ctx.depth + 1 },
      overrides,
    ).parseModule();
    for (const [pname, c] of named) {
      if (!child.ports.some((p) => p.name === pname)) this.fail(c.at, `Module '${modTok.text}' has no port '${pname}'`);
    }
    if (positional.length > child.ports.length) this.fail(modTok, `Module '${modTok.text}' has only ${child.ports.length} ports`);
    child.warnings.forEach((w) => this.warn(w, w.message));
    if (wildcard) {
      for (const port of child.ports) {
        const name = this.resolve(port.name);
        if (!named.has(port.name) && this.signals.has(name)) named.set(port.name, { expr: { kind: 'ident', name }, at: modTok });
      }
    }
    if (element) {
      positional = [...positional];
      child.ports.forEach((port, i) => {
        const c = named.get(port.name);
        if (c?.expr) named.set(port.name, { at: c.at, expr: this.arrayShare(c.expr, port, element, c.at) });
        else if (positional[i]) positional[i] = this.arrayShare(positional[i]!, port, element, modTok);
      });
    }
    for (const [i, port] of child.ports.entries()) {
      const conn = named.size > 0 ? named.get(port.name)?.expr : positional[i];
      if (!conn) {
        if (port.direction === 'input') this.warn(modTok, `Input '${port.name}' of '${instName}' is not connected (reads as 0)`);
        continue;
      }
      if (conn.kind === 'literal') continue;
      const width = this.constEval.info(conn).w;
      if (width !== port.width) this.warn(modTok, `Port '${port.name}' of '${instName}' is ${port.width} bit(s) but is connected to ${width}`);
    }

    const prefix = `${instName}__`;
    const alias = new Map<string, string>();
    const inputs: Array<() => void> = [];
    const outputs: Array<() => void> = [];
    child.ports.forEach((port, i) => {
      const conn = named.size > 0 ? named.get(port.name)?.expr : positional[i];
      if (!conn) return;
      const at = named.get(port.name)?.at ?? modTok;
      const parentSig = conn.kind === 'ident' ? this.signals.get(conn.name) : undefined;
      const childSig = child.signals.get(port.name)!;
      if (
        parentSig &&
        parentSig.depth === undefined &&
        parentSig.width === port.width &&
        parentSig.lsb === port.lsb &&
        !parentSig.signed === !childSig.signed
      ) {
        if (port.direction === 'output') this.checkWritable(parentSig.name, at);
        alias.set(port.name, parentSig.name);
      } else if (port.direction === 'output') {
        const target = this.toLValue(conn, at);
        outputs.push(() => this.assigns.push({ target, expr: { kind: 'ident', name: prefix + port.name } }));
      } else {
        inputs.push(() => this.assigns.push({ target: { name: prefix + port.name, line: at.line, col: at.col }, expr: conn }));
      }
    });

    const f: NameMap = (n) => alias.get(n) ?? prefix + n;
    for (const [name, sig] of child.signals) {
      if (alias.has(name)) continue;
      this.signals.set(prefix + name, { ...sig, name: prefix + name, direction: 'internal' });
    }
    for (const hook of inputs) hook();
    for (const a of child.assigns) this.assigns.push({ target: renameLValue(a.target, f), expr: renameExpr(a.expr, f) });
    for (const ab of child.alwaysBlocks) {
      this.alwaysBlocks.push({
        sensitivity: ab.sensitivity,
        edges: ab.edges.map((e) => ({ edge: e.edge, signal: f(e.signal) })),
        body: renameStmt(ab.body, f),
      });
    }
    // after the child's logic, so a chain of instances settles in fewer passes
    for (const hook of outputs) hook();
    for (const [fname, fn] of child.functions) {
      this.functions.set(prefix + fname, { params: fn.params.map(f), ret: f(fn.ret), body: renameStmt(fn.body, f) });
    }
    for (const stmt of child.initialBlocks) this.initials.push(renameStmt(stmt, f));
  }

  /** Two drivers on the same bits: an error for wires (unless tri-state), a warning between always blocks */
  private checkDrivers(): void {
    interface Driver {
      mask: bigint;
      assign: boolean;
      z: boolean;
      at: LValue;
    }
    const drivers = new Map<string, Driver[]>();
    /** Constant bit mask a target certainly drives (0 when the index is computed at run time) */
    const maskFor = (lv: LValue): bigint => {
      const sig = this.signals.get(lv.name);
      if (!sig || sig.depth !== undefined || sig.scratch) return 0n;
      if (lv.msb !== undefined && lv.lsb !== undefined) {
        return maskOf(lv.msb - lv.lsb + 1) << BigInt(Math.max(0, lv.lsb - sig.lsb));
      }
      if (lv.base !== undefined) return 0n;
      if (lv.index !== undefined) {
        if (!this.isConst(lv.index)) return 0n;
        const bit = this.constEval.num(lv.index) - sig.lsb;
        return bit >= 0 && bit < sig.width ? 1n << BigInt(bit) : 0n;
      }
      return maskOf(sig.width);
    };
    const add = (lv: LValue, assign: boolean, z: boolean) => {
      const mask = maskFor(lv);
      if (mask === 0n) return;
      const list = drivers.get(lv.name) ?? [];
      list.push({ mask, assign, z, at: lv });
      drivers.set(lv.name, list);
    };

    const floating = new Set<string>();
    for (const [name, sig] of this.signals) if (sig.direction === 'inout') floating.add(name);
    for (let pass = 0; pass < 3; pass++) {
      for (const a of this.assigns) if (canBeZ(a.expr, floating)) floating.add(a.target.name);
    }

    const flat = (lv: LValue): LValue[] => (lv.parts ? lv.parts.flatMap(flat) : [lv]);
    for (const a of this.assigns) {
      const z = canBeZ(a.expr, floating);
      for (const lv of flat(a.target)) add({ ...lv, line: lv.line ?? a.target.line, col: lv.col ?? a.target.col }, true, z);
    }
    for (const ab of this.alwaysBlocks) {
      const targets = new Map<string, LValue[]>();
      collectAssignedTargets(ab.body, targets);
      for (const [name, list] of targets) {
        const mask = list.reduce((m, lv) => m | maskFor(lv), 0n);
        if (mask === 0n) continue;
        const all = drivers.get(name) ?? [];
        all.push({ mask, assign: false, z: false, at: list[0]! });
        drivers.set(name, all);
      }
    }

    for (const [name, list] of drivers) {
      let seen = 0n;
      let seenHard = 0n; // bits with a driver that is never high-Z
      let seenAssign = 0n;
      for (const d of list) {
        if (d.assign && ((!d.z && seenHard & d.mask) || (seen & ~seenAssign & d.mask))) {
          this.fail(d.at, `Multiple drivers for '${name}'`);
        }
        if (!d.assign) {
          if (seenAssign & d.mask) this.fail(d.at, `Multiple drivers for '${name}': driven by assign and by an always block`);
          if (seen & d.mask) this.warn(d.at, `Multiple drivers: '${name}' is written by more than one always block`);
        }
        seen |= d.mask;
        if (d.assign) seenAssign |= d.mask;
        if (!d.z) seenHard |= d.mask;
      }
    }
  }

  private parseAlways(): AlwaysBlock {
    const kw = this.next();
    let sensitivity: 'comb' | 'edge' = 'comb';
    /** Signals named in a level-sensitive list such as `@(a or b)` */
    const listed = new Set<string>();
    const edges: Array<{ edge: 'posedge' | 'negedge'; signal: string }> = [];

    if (kw.text === 'always' || kw.text === 'always_ff') {
      if (!this.match('@')) this.fail(kw, `'${kw.text}' needs @(...): free-running always blocks are testbench code`);
      if (!this.match('*')) {
        this.expect('(');
        if (this.match('*')) {
          this.expect(')');
        } else {
          while (this.peek().kind !== 'eof') {
            const word = this.peek().text;
            if (word === 'posedge' || word === 'negedge') {
              this.next();
              sensitivity = 'edge';
              const id = this.expectIdent();
              const signal = this.resolve(id.text);
              const sig = this.signals.get(signal);
              if (!sig) this.fail(id, `Undeclared signal '${id.text}'`);
              if (this.peek().text === '[' || sig.width !== 1) this.fail(id, 'An edge needs a 1-bit signal');
              edges.push({ edge: word, signal });
            } else {
              listed.add(this.resolve(this.expectIdent().text));
              if (this.peek().text === '[') while (this.peek().kind !== 'eof' && this.next().text !== ']');
            }
            if (this.match('or') || this.match(',')) continue;
            this.expect(')');
            break;
          }
        }
      }
    }

    const body = this.parseStmt();
    this.lintAlways(kw, sensitivity, listed, body);
    return { sensitivity, edges, body };
  }

  private lintAlways(at: Token, sensitivity: 'comb' | 'edge', listed: ReadonlySet<string>, body: StmtNode): void {
    const targets = new Map<string, LValue[]>();
    collectAssignedTargets(body, targets);
    for (const [name, list] of targets) {
      const sig = this.signals.get(name);
      if (sig && sig.kind === 'wire' && !sig.scratch) this.warn(list[0]!, `'${name}' is assigned in an always block: declare it as reg`);
    }
    if (sensitivity === 'edge') {
      const visit = (s: StmtNode): void => {
        if (s.kind === 'assign' && !s.nonBlocking) {
          for (const lv of s.target.parts ?? [s.target]) {
            if (!this.signals.get(lv.name)?.scratch) this.blockingInEdge.set(lv.name, lv);
          }
        } else if (s.kind === 'block') s.stmts.forEach(visit);
        else if (s.kind === 'if') {
          visit(s.thenBranch);
          if (s.elseBranch) visit(s.elseBranch);
        } else if (s.kind === 'for' || s.kind === 'while' || s.kind === 'repeat') visit(s.body);
        else if (s.kind === 'case') {
          s.arms.forEach((a) => visit(a.body));
          if (s.defaultBody) visit(s.defaultBody);
        }
      };
      visit(body);
      return;
    }
    if (at.text !== 'always_latch') {
      const sure = alwaysAssigned(body, (e) => this.constEval.info(e).w);
      for (const [name, list] of targets) {
        const sig = this.signals.get(name);
        if (sure.has(name) || !sig || sig.scratch || sig.depth !== undefined) continue;
        this.warn(list[0]!, `'${name}' is not assigned on every path, so it holds its old value (inferred latch): add an else / default`);
      }
    }
    if (listed.size > 0) {
      const reads = new Set<string>();
      stmtReads(body, reads);
      const missing = [...reads].filter((n) => !listed.has(n) && !targets.has(n) && !this.signals.get(n)?.scratch);
      if (missing.length > 0) this.warn(at, `Sensitivity list is missing ${missing.join(', ')} (use @(*))`);
    }
  }

  /** Warns when a value wider than its target is cut off; unsized numbers count only the bits they need */
  private checkWidth(target: LValue, expr: ExprNode): void {
    const need = (e: ExprNode): number => {
      switch (e.kind) {
        case 'literal':
          return e.fill ? 0 : e.signed && e.width >= 32 ? (e.value < 0 ? 0 : e.value.toString(2).length) : e.width;
        case 'ident':
          return this.signals.get(e.name)?.scratch ? 0 : this.constEval.info(e).w;
        case 'binary':
          if (e.op === '<<' || e.op === '>>' || e.op === '<<<' || e.op === '>>>' || e.op === '**') return need(e.left);
          if (['+', '-', '*', '/', '%', '&', '|', '^', '~^'].includes(e.op)) return Math.max(need(e.left), need(e.right));
          return 1;
        case 'ternary':
          return Math.max(need(e.thenExpr), need(e.elseExpr));
        case 'unary':
          return e.op === '~' || e.op === '-' || e.op === '+' || e.op === '$signed' || e.op === '$unsigned' ? need(e.arg) : 1;
        default:
          return this.constEval.info(e).w;
      }
    };
    const width = (lv: LValue): number => {
      if (lv.parts) return lv.parts.reduce((a, p) => a + width(p), 0);
      const sig = this.signals.get(lv.name);
      if (!sig || sig.scratch) return Infinity;
      if (lv.msb !== undefined) return lv.msb - lv.lsb! + 1;
      if (lv.base !== undefined) return lv.width!;
      if (lv.index !== undefined && (sig.depth === undefined || lv.word !== undefined)) return 1;
      return sig.width;
    };
    const have = width(target);
    const want = need(expr);
    const name = target.parts ? 'the concatenation' : `'${target.name}'`;
    if (want > have) this.warn(target, `Width mismatch: a ${want}-bit value is cut to the ${have} bit(s) of ${name}`);
  }

  /** Checks that need the whole flattened design: undriven signals and blocking assignments that others see */
  private lintDesign(): void {
    const driven = new Set<string>();
    const read = new Set<string>();
    const writes = new Map<string, LValue[]>();
    for (const a of this.assigns) {
      collectAssignedTargets({ kind: 'assign', target: a.target, expr: a.expr, nonBlocking: false }, writes);
      exprReads(a.expr, read);
      lvalueReads(a.target, read);
    }
    for (const s of [...this.alwaysBlocks.map((b) => b.body), ...this.declInits, ...this.initials]) {
      collectAssignedTargets(s, writes);
      stmtReads(s, read);
    }
    for (const name of writes.keys()) driven.add(name);
    for (const [name, sig] of this.signals) {
      if (sig.scratch || name.includes('__') || name.includes('$') || driven.has(name)) continue;
      if (sig.direction === 'output') this.warn({ line: sig.line }, `Output '${name}' is never driven`);
      else if (sig.direction === 'internal' && read.has(name)) this.warn({ line: sig.line }, `'${name}' is read but never driven`);
    }
    for (const [name, at] of this.blockingInEdge) {
      const users = this.alwaysBlocks.filter((b) => {
        const r = new Set<string>();
        const w = new Map<string, LValue[]>();
        stmtReads(b.body, r);
        collectAssignedTargets(b.body, w);
        return r.has(name) || w.has(name);
      }).length;
      const outside = this.signals.get(name)?.direction !== 'internal' || this.assigns.some((a) => {
        const r = new Set<string>();
        exprReads(a.expr, r);
        return r.has(name);
      });
      if (users > 1 || outside) this.warn(at, `Use '<=' for '${name}' in a clocked block ('=' can behave differently on a real chip)`);
    }
  }

  private parseStmt(): StmtNode {
    const t = this.peek();
    const nothing: StmtNode = { kind: 'block', stmts: [] };
    switch (t.text) {
      case ';':
        this.next();
        return nothing;
      case '#':
        this.parseDelay();
        return this.parseStmt();
      case '@':
        return this.fail(t, 'Event controls (@) inside a block are not synthesizable');
      case 'begin': {
        this.next();
        const label = this.match(':') ? this.expectIdent().text : '';
        const outer = this.scopes[this.scopes.length - 1]?.prefix ?? '';
        this.scopes.push({ names: new Map(), prefix: `${outer}${label || 'blk'}${++this.blockCount}$` });
        const stmts: StmtNode[] = [];
        while (this.peek().kind !== 'eof' && this.peek().text !== 'end') {
          if (this.peek().text === 'endmodule') break;
          if (NET_TYPES.has(this.peek().text) || this.startsTypedDecl()) stmts.push(...this.parseDeclaration());
          else stmts.push(this.parseStmt());
        }
        if (this.peek().text !== 'end') this.fail(t, `Missing 'end' for the 'begin' on line ${t.line}`);
        this.next();
        if (this.match(':')) this.expectIdent();
        this.scopes.pop();
        return { kind: 'block', stmts };
      }
      case 'break':
      case 'continue':
        if (this.loopDepth === 0) this.fail(t, `'${t.text}' is only allowed inside a loop`);
        this.next();
        this.expect(';');
        return { kind: 'jump', to: t.text };
      case 'unique':
      case 'unique0':
      case 'priority':
        this.next();
        return this.parseStmt();
      case 'if': {
        this.next();
        this.expect('(');
        const cond = this.parseExpr();
        this.expect(')');
        const thenBranch = this.parseStmt();
        const elseBranch = this.match('else') ? this.parseStmt() : null;
        return { kind: 'if', cond, thenBranch, elseBranch };
      }
      case 'for': {
        this.next();
        this.expect('(');
        const outer = this.scopes[this.scopes.length - 1]?.prefix ?? '';
        this.scopes.push({ names: new Map(), prefix: `${outer}for${++this.blockCount}$` });
        let declared = false;
        const type = this.peek().text;
        if (type === 'integer' || type === 'int' || type === 'genvar') {
          this.next();
          const id = this.peek();
          this.declareSignal({ name: id.text, direction: 'internal', kind: 'reg', msb: 31, lsb: 0, signed: true, scratch: true });
          declared = true;
        }
        if (!declared) this.scopes.pop();
        const init = this.parseSimpleAssign();
        this.expect(';');
        const cond = this.parseExpr();
        this.expect(';');
        const step = this.parseSimpleAssign();
        this.expect(')');
        const body = this.parseLoopBody();
        if (declared) this.scopes.pop();
        return { kind: 'for', init, cond, step, body };
      }
      case 'while':
      case 'repeat': {
        this.next();
        this.expect('(');
        const e = this.parseExpr();
        this.expect(')');
        const body = this.parseLoopBody();
        return t.text === 'while' ? { kind: 'while', cond: e, body } : { kind: 'repeat', count: e, body };
      }
      case 'case':
      case 'casex':
      case 'casez': {
        this.next();
        this.expect('(');
        const expr = this.parseExpr();
        this.expect(')');
        const arms: Array<{ matches: ExprNode[]; body: StmtNode }> = [];
        let defaultBody: StmtNode | null = null;
        while (this.peek().kind !== 'eof' && this.peek().text !== 'endcase') {
          if (this.peek().text === 'endmodule' || this.peek().text === 'end') break;
          if (this.match('default')) {
            this.match(':');
            defaultBody = this.parseStmt();
          } else {
            const matches: ExprNode[] = [];
            do {
              matches.push(this.parseExpr());
            } while (this.match(','));
            this.expect(':');
            arms.push({ matches, body: this.parseStmt() });
          }
        }
        if (this.peek().text !== 'endcase') this.fail(t, `Missing 'endcase' for the '${t.text}' on line ${t.line}`);
        this.next();
        return { kind: 'case', mode: t.text, expr, arms, defaultBody };
      }
    }
    if (UNSUPPORTED.has(t.text)) this.fail(t, `'${t.text}' is not supported by this simulator`);
    if (t.kind === 'ident' && t.text.startsWith('$')) return this.parseSystemTask();
    if (t.kind === 'ident' && this.tasks.has(t.text) && (this.peek(1).text === '(' || this.peek(1).text === ';')) {
      return this.parseTaskCall();
    }

    const stmt = this.parseSimpleAssign(true);
    this.expect(';');
    if (stmt.kind === 'assign') this.checkWidth(stmt.target, stmt.expr);
    return stmt;
  }

  private parseLoopBody(): StmtNode {
    this.loopDepth++;
    const body = this.parseStmt();
    this.loopDepth--;
    return body;
  }

  private parseSystemTask(): StmtNode {
    const t = this.next();
    const nothing: StmtNode = { kind: 'block', stmts: [] };
    if (t.text === '$display' || t.text === '$write' || t.text === '$strobe' || t.text === '$monitor') {
      const args: Array<string | ExprNode> = [];
      if (this.match('(') && !this.match(')')) {
        do {
          if (this.peek().kind === 'str') args.push(this.next().text.slice(1));
          else args.push(this.parseExpr());
        } while (this.match(','));
        this.expect(')');
      }
      this.expect(';');
      const when = t.text === '$monitor' ? 'monitor' : t.text === '$strobe' ? 'strobe' : undefined;
      return { kind: 'display', newline: t.text !== '$write', args, when };
    }
    if (t.text === '$readmemh' || t.text === '$readmemb') return this.parseReadmem(t);
    if (this.peek().text === '(') this.skipParens();
    this.expect(';');
    this.warn(t, `${t.text} is ignored`);
    return nothing;
  }

  /**
   * `$readmemh("0A FF @8 3C", mem [, start [, end]])`: there are no files here, so the string holds the data itself,
   * written like the contents of a .hex / .mem file. `{"..", ".."}` splits long data over lines.
   */
  private parseReadmem(t: Token): StmtNode {
    const hex = t.text === '$readmemh';
    this.expect('(');
    const braces = this.match('{');
    let text = '';
    do {
      if (this.peek().kind !== 'str') this.fail(this.peek(), `${t.text} takes the data as a string: ${t.text}("0 1 1 0", mem)`);
      text += `${this.next().text.slice(1)} `;
    } while (braces && this.match(','));
    if (braces) this.expect('}');
    this.expect(',');
    const id = this.expectIdent();
    const name = this.resolve(id.text);
    const mem = this.signals.get(name);
    if (mem?.depth === undefined) this.fail(id, `${t.text} needs a memory, such as 'reg [7:0] ${id.text} [0:15]'`);
    const bounds: number[] = [];
    while (bounds.length < 2 && this.match(',')) bounds.push(this.constValue(this.parseExpr(), t, `${t.text} addresses`));
    this.expect(')');
    this.expect(';');

    if (/^\s*[\w\-./\\:]*\.[A-Za-z]\w*\s*$/.test(text)) {
      this.warn(t, `${t.text} cannot read files, so '${mem.name}' is not loaded: put the data in the string, e.g. ${t.text}("0 1 1 0", ${id.text})`);
      return { kind: 'block', stmts: [] };
    }
    const first = mem.base ?? 0;
    const last = first + mem.depth! - 1;
    const end = bounds[1] ?? last;
    let address = bounds[0] ?? first;
    const word = hex ? /^[0-9a-fxz?_]+$/i : /^[01xz?_]+$/i;
    const stmts: StmtNode[] = [];
    for (const item of text.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ' ').split(/\s+/)) {
      if (!item) continue;
      if (/^@[0-9a-f]+$/i.test(item)) {
        address = Number.parseInt(item.slice(1), 16);
        continue;
      }
      if (!word.test(item)) this.fail(t, `'${item}' is not a ${hex ? 'hex' : 'binary'} word in ${t.text}`);
      if (address < first || address > last || address > end) {
        this.fail(t, `${t.text} data does not fit: address ${address} is outside '${id.text}' (${first} to ${Math.min(last, end)})`);
      }
      // x / z digits read as 0
      const digits = item.replace(/_/g, '').replace(/[xz?]/gi, '0');
      const value = Number(BigInt(`${hex ? '0x' : '0b'}${digits}`) & maskOf(mem.width));
      const index: ExprNode = { kind: 'literal', value: address++, width: 32, signed: true };
      const expr: ExprNode = { kind: 'literal', value, width: mem.width };
      stmts.push({ kind: 'assign', target: { name, index, line: t.line, col: t.col }, expr, nonBlocking: false });
    }
    return { kind: 'block', stmts };
  }

  private parseTaskCall(): StmtNode {
    const t = this.next();
    const task = this.tasks.get(t.text)!;
    const args: ExprNode[] = [];
    if (this.match('(') && !this.match(')')) {
      do {
        args.push(this.parseExpr());
      } while (this.match(','));
      this.expect(')');
    }
    this.expect(';');
    if (args.length !== task.params.length) {
      this.fail(t, `Task '${t.text}' takes ${task.params.length} argument(s), got ${args.length}`);
    }
    const inputs: Array<{ param: string; expr: ExprNode }> = [];
    const outputs: Array<{ param: string; target: LValue }> = [];
    task.params.forEach((p, i) => {
      if (p.dir !== 'output') inputs.push({ param: p.name, expr: args[i]! });
      if (p.dir !== 'input') outputs.push({ param: p.name, target: this.toLValue(args[i]!, t) });
    });
    return { kind: 'task', inputs, outputs, body: task.body };
  }

  /** `a = x`, `a <= x` (when `full`), `a += x`, `a++`, `++a` */
  private parseSimpleAssign(full = false): StmtNode {
    const prefix = this.peek().text === '++' || this.peek().text === '--' ? this.next().text : '';
    const target = this.parseLValue();
    const current = (): ExprNode => {
      if (target.parts) this.fail(target, 'A concatenation cannot be incremented');
      const { name, word } = target;
      if (target.msb !== undefined) return { kind: 'slice', name, msb: target.msb, lsb: target.lsb!, word };
      if (target.base !== undefined) return { kind: 'pslice', name, base: target.base, width: target.width!, down: target.down!, word };
      if (target.index !== undefined) return { kind: 'index', name, index: target.index, word };
      return { kind: 'ident', name };
    };
    const one: ExprNode = { kind: 'literal', value: 1, width: 32, signed: true };
    const make = (expr: ExprNode, nonBlocking = false): StmtNode => ({ kind: 'assign', target, expr, nonBlocking });
    const step = prefix || (this.peek().text === '++' || this.peek().text === '--' ? this.next().text : '');
    if (step) return make({ kind: 'binary', op: step === '++' ? '+' : '-', left: current(), right: one });

    const op = this.peek().text;
    if (['+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>='].includes(op)) {
      this.next();
      return make({ kind: 'binary', op: op.slice(0, -1) as BinaryOp, left: current(), right: this.parseExpr() });
    }
    let nonBlocking = false;
    if (full && this.match('<=')) nonBlocking = true;
    else this.expect('=');
    if (this.peek().text === '#') this.parseDelay();
    return make(this.parseExpr(), nonBlocking);
  }

  private parseLValue(): LValue {
    const t = this.peek();
    if (this.match('{')) {
      const parts: LValue[] = [];
      do {
        parts.push(this.parseLValue());
      } while (this.match(','));
      this.expect('}');
      return { name: '', parts, line: t.line, col: t.col };
    }
    const id = this.expectIdent();
    const name = this.resolve(id.text);
    if (!this.signals.has(name)) this.fail(id, `Undeclared signal '${id.text}'`);
    this.checkWritable(name, id);
    return this.toLValue(this.parseSelect(name, id), id);
  }

  /** `name`, `name[i]`, `name[a:b]`, `name[base +: w]`, and `mem[i]` followed by any of those */
  private parseSelect(name: string, at: Token): ExprNode {
    const sig = this.signals.get(name)!;
    if (sig.fields && sig.depth === undefined && this.peek().text === '.') return this.parseMember(name, at, sig.fields);
    if (this.peek().text !== '[') {
      if (sig.depth !== undefined) this.fail(at, `Memory '${at.text}' needs an index`);
      return { kind: 'ident', name };
    }
    let word: ExprNode | undefined;
    if (sig.depth !== undefined) {
      this.next();
      const index = this.parseExpr();
      this.expect(']');
      if (sig.fields && this.peek().text === '.') return this.parseMember(name, at, sig.fields, index);
      if (this.peek().text !== '[') return { kind: 'index', name, index };
      word = index;
    }
    this.expect('[');
    const first = this.parseExpr();
    let out: ExprNode;
    if (this.match(':')) {
      const msb = this.constValue(first, at);
      const lsb = this.constValue(this.parseExpr(), at);
      out = { kind: 'slice', name, msb: Math.max(msb, lsb), lsb: Math.min(msb, lsb), word };
    } else if (this.peek().text === '+:' || this.peek().text === '-:') {
      const down = this.next().text === '-:';
      const width = this.constValue(this.parseExpr(), at);
      if (width < 1 || width > MAX_VECTOR_BITS) this.fail(at, `Part-select width must be 1 to ${MAX_VECTOR_BITS}`);
      out = { kind: 'pslice', name, base: first, width, down, word };
    } else {
      out = { kind: 'index', name, index: first, word };
    }
    this.expect(']');
    if (this.peek().text === '[') this.fail(this.peek(), 'Too many indices');
    const picked =
      out.kind === 'slice' ? [out.msb, out.lsb] : out.kind === 'index' && this.isConst(out.index) ? [this.constEval.num(out.index)] : [];
    if (picked.some((b) => b < sig.lsb || b > sig.msb)) {
      this.warn(at, `Bit ${picked.join(':')} is outside '${at.text}'[${sig.msb}:${sig.lsb}]`);
    }
    return out;
  }

  private parseExpr(): ExprNode {
    const cond = this.parseBinary(0);
    if (this.match('?')) {
      const thenExpr = this.parseExpr();
      this.expect(':');
      const elseExpr = this.parseExpr();
      return { kind: 'ternary', cond, thenExpr, elseExpr };
    }
    return cond;
  }

  private parseBinary(level: number): ExprNode {
    const ops = PRECEDENCE[level];
    if (!ops) return this.parseUnary();
    let left = this.parseBinary(level + 1);
    if (ops.includes('<') && this.match('inside')) left = this.parseInside(left);
    while (this.peek().kind === 'sym' && ops.includes(this.peek().text)) {
      const text = this.next().text;
      const op = (text === '^~' ? '~^' : text) as BinaryOp;
      left = { kind: 'binary', op, left, right: this.parseBinary(level + 1) };
    }
    return left;
  }

  /** `x inside {1, 3, [5:7]}` becomes an OR of comparisons */
  private parseInside(value: ExprNode): ExprNode {
    this.expect('{');
    const tests: ExprNode[] = [];
    do {
      if (this.match('[')) {
        const low = this.parseExpr();
        this.expect(':');
        const high = this.parseExpr();
        this.expect(']');
        const above: ExprNode = { kind: 'binary', op: '>=', left: value, right: low };
        tests.push({ kind: 'binary', op: '&&', left: above, right: { kind: 'binary', op: '<=', left: value, right: high } });
      } else tests.push({ kind: 'binary', op: '==', left: value, right: this.parseExpr() });
    } while (this.match(','));
    this.expect('}');
    return tests.reduce((left, right) => ({ kind: 'binary', op: '||', left, right }));
  }

  /** `8'(x)` or `WIDTH'(x)`; returns `size` itself when no cast follows */
  private parseCast(size: ExprNode, at: Token): ExprNode {
    if (this.peek().text !== "'" || this.peek(1).text !== '(') return size;
    this.next();
    this.next();
    const arg = this.parseExpr();
    this.expect(')');
    const width = this.constValue(size, at, 'Cast sizes');
    if (!(width >= 1 && width <= MAX_VECTOR_BITS)) this.fail(at, `A cast size must be 1 to ${MAX_VECTOR_BITS}`);
    return { kind: 'cast', width, arg };
  }

  private parseUnary(): ExprNode {
    const t = this.peek();
    if (t.kind === 'sym' && UNARY_OPS.has(t.text)) {
      this.next();
      const op = (t.text === '^~' ? '~^' : t.text) as UnaryOp;
      return { kind: 'unary', op, arg: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): ExprNode {
    const t = this.peek();
    if (t.kind === 'num') {
      this.next();
      try {
        return this.parseCast(parseVerilogNumber(t.text), t);
      } catch (err) {
        if (err instanceof VerilogSyntaxError) throw err;
        return this.fail(t, err instanceof Error ? err.message : String(err));
      }
    }

    if (t.kind === 'str') {
      this.next();
      const text = t.text.slice(1);
      if (text.length === 0 || text.length * 8 > MAX_VECTOR_BITS) {
        this.fail(t, `A string literal must be 1 to ${Math.floor(MAX_VECTOR_BITS / 8)} characters`);
      }
      let value = 0;
      for (const c of text) value = value * 256 + (c.charCodeAt(0) & 0xff);
      return { kind: 'literal', value, width: text.length * 8 };
    }

    if (this.match('(')) {
      const e = this.parseExpr();
      this.expect(')');
      return e;
    }

    if (this.match('{')) {
      const first = this.parseExpr();
      // replication: {N{a, b}} repeats the inner concatenation N times (N is a constant or parameter)
      if (this.peek().text === '{') {
        const count = this.constValue(first, t, 'Replication counts');
        this.next();
        const inner: ExprNode[] = [];
        do {
          inner.push(this.parseExpr());
        } while (this.match(','));
        this.expect('}');
        this.expect('}');
        if (!Number.isInteger(count) || count < 0 || count > 256 || count * inner.length > 1024) {
          this.fail(t, 'A replication count must be a constant from 0 to 256');
        }
        if (count === 0) return { kind: 'literal', value: 0, width: 0 };
        return { kind: 'concat', items: Array.from({ length: count }, () => inner).flat() };
      }
      const items: ExprNode[] = [first];
      while (this.match(',')) items.push(this.parseExpr());
      this.expect('}');
      return { kind: 'concat', items };
    }

    if (t.kind === 'ident') {
      this.next();
      if (t.text.startsWith('$')) return this.parseSystemFunction(t);
      const local = this.local(t.text);
      if (local === undefined) {
        const gv = this.genvars.get(t.text);
        if (gv !== undefined) return { kind: 'literal', value: gv, width: 32, signed: true };
        const param = this.params.get(t.text);
        if (param !== undefined) {
          const type = this.paramTypes.get(t.text)!;
          const literal: ExprNode = { kind: 'literal', value: param, width: type.w, signed: type.s };
          // bit or part of a parameter: `PATTERN[i]`, `PATTERN[7:4]`
          if (this.match('[')) {
            const first = this.parseExpr();
            if (this.match(':')) {
              const msb = this.constValue(first, t);
              const lsb = this.constValue(this.parseExpr(), t);
              this.expect(']');
              const width = Math.abs(msb - lsb) + 1;
              // checked before BigInt.asUintN, which would allocate "width" bits for a negative parameter
              if (!(width <= MAX_VECTOR_BITS)) this.fail(t, `Part-select width must be 1 to ${MAX_VECTOR_BITS}`);
              const bits = BigInt.asUintN(width, BigInt(param) >> BigInt(Math.max(0, Math.min(msb, lsb))));
              return { kind: 'literal', value: Number(bits), width };
            }
            this.expect(']');
            const shifted: ExprNode = { kind: 'binary', op: '>>', left: literal, right: first };
            const one: ExprNode = { kind: 'literal', value: 1, width: 1 };
            // the reduction makes the result exactly one bit wide
            return { kind: 'unary', op: '|', arg: { kind: 'binary', op: '&', left: shifted, right: one } };
          }
          return this.parseCast(literal, t);
        }
        if (this.peek().text === '(' && this.functions.has(t.text)) {
          this.next();
          const args: ExprNode[] = [];
          if (!this.match(')')) {
            do {
              args.push(this.parseExpr());
            } while (this.match(','));
            this.expect(')');
          }
          const want = this.functions.get(t.text)!.params.length;
          if (args.length !== want) this.fail(t, `Function '${t.text}' takes ${want} argument(s), got ${args.length}`);
          return { kind: 'call', name: t.text, args };
        }
      }
      const name = local ?? t.text;
      if (this.peek().text === "'") this.fail(t, "Type casts like signed'(x) are not supported (use $signed or 8'(x))");
      if (!this.signals.has(name)) {
        this.fail(t, this.peek().text === '(' ? `Unknown function '${t.text}' (declare functions above their first use)` : `Undeclared signal '${t.text}'`);
      }
      if (this.peek().text === '.' && !this.signals.get(name)!.fields) this.fail(t, 'Hierarchical names are not supported');
      return this.parseSelect(name, t);
    }

    if (t.text === '<<' || t.text === '>>') this.fail(t, 'Streaming concatenations ({<<{...}}) are not supported');
    return this.fail(t, `Unexpected token '${t.text || 'EOF'}'`);
  }

  private parseSystemFunction(t: Token): ExprNode {
    if (t.text === '$time' || t.text === '$stime' || t.text === '$realtime') {
      this.warn(t, `${t.text} is always 0 here`);
      return { kind: 'literal', value: 0, width: 32 };
    }
    if (t.text !== '$signed' && t.text !== '$unsigned' && t.text !== '$clog2') {
      this.fail(t, `System function '${t.text}' is not supported`);
    }
    this.expect('(');
    const arg = this.parseExpr();
    this.expect(')');
    return { kind: 'unary', op: t.text as UnaryOp, arg };
  }
}

export function compileVerilog(source: string): CompiledVerilogModule {
  try {
    const tokens = tokenizeVerilog(source);
    const eof = tokens[tokens.length - 1]!;
    // Split the file into modules; the top module is the first one that no other module instantiates.
    const modules = new Map<string, Token[]>();
    for (let i = 0; i < tokens.length; i++) {
      const name = tokens[i + 1];
      if (tokens[i]!.text !== 'module' || name?.kind !== 'ident') continue;
      let end = i + 1;
      while (end < tokens.length && tokens[end]!.text !== 'endmodule') end++;
      if (!modules.has(name.text)) modules.set(name.text, [...tokens.slice(i, end + 1), eof]);
      i = end;
    }
    if (modules.size === 0) {
      return new VerilogParser(tokens).parseModule();
    }
    const instantiated = new Set<string>();
    for (const [own, toks] of modules) {
      toks.forEach((tok, k) => {
        const next = toks[k + 1];
        if (tok.kind === 'ident' && tok.text !== own && modules.has(tok.text) && toks[k - 1]?.text !== '.' && (next?.text === '#' || next?.kind === 'ident')) {
          instantiated.add(tok.text);
        }
      });
    }
    const top = [...modules.keys()].find((n) => !instantiated.has(n)) ?? [...modules.keys()][0]!;
    return new VerilogParser(modules.get(top)!, newContext(modules)).parseModule();
  } catch (err) {
    const errors: VerilogError[] =
      err instanceof VerilogSyntaxError
        ? [{ line: err.line, col: err.col, message: err.message }]
        : [{ line: 1, col: 1, message: err instanceof Error ? err.message : String(err) }];
    return {
      moduleName: 'top',
      ports: [],
      signals: new Map(),
      params: new Map(),
      functions: new Map(),
      initialBlocks: [],
      assigns: [],
      alwaysBlocks: [],
      lutCount: 0,
      ffCount: 0,
      netCount: 0,
      errors,
      warnings: [],
    };
  }
}

/** Combinational passes before the logic is declared unstable (a loop such as `assign a = ~a`) */
const MAX_SETTLE_PASSES = 256;
/** Chained derived clocks (ripple counters, dividers) resolved within one step */
const MAX_DELTA_CYCLES = 64;

/** Continuous assignments evaluated together: more than one means tri-state drivers on the same bits */
type AssignGroup = Array<{ target: LValue; expr: ExprNode }>;

/**
 * Runtime instance of a synthesized Verilog FPGA module.
 * Executes combinational LUT evaluations, tri-state drivers, and edge-triggered DFF register updates.
 */
export class FpgaInstance {
  public compiled: CompiledVerilogModule;
  /** Signal values between steps (exact up to MAX_VECTOR_BITS). Memory words live under `name[index]`. */
  public state = new Map<string, number>();
  public zState = new Map<string, number>();
  private prevEdgeSignals = new Map<string, number>();
  private interp: Interp;
  private groups: AssignGroup[] = [];
  private edgeBlocks: AlwaysBlock[];
  private combBlocks: AlwaysBlock[];
  /** Edge signals produced inside the design (gated or divided clocks) */
  private derivedClocks: string[] = [];
  private primed = false;

  constructor(source: string) {
    this.compiled = compileVerilog(source);
    const { signals, functions, alwaysBlocks, assigns } = this.compiled;
    this.interp = new Interp(signals, functions, this.state, this.zState);
    this.edgeBlocks = alwaysBlocks.filter((b) => b.sensitivity === 'edge');
    this.combBlocks = alwaysBlocks.filter((b) => b.sensitivity === 'comb');
    for (const b of this.edgeBlocks) {
      for (const e of b.edges) {
        const dir = signals.get(e.signal)?.direction;
        if (dir !== 'input' && dir !== 'inout') this.derivedClocks.push(e.signal);
      }
    }
    const shared = new Map<string, AssignGroup>();
    for (const a of assigns) {
      const t = a.target;
      const fixed =
        !t.parts && t.base === undefined && signals.get(t.name)?.depth === undefined && (!t.index || t.index.kind === 'literal');
      const key = fixed ? `${t.name}|${t.msb}|${t.lsb}|${t.index?.kind === 'literal' ? t.index.value : ''}` : '';
      const group = fixed ? shared.get(key) : undefined;
      if (group) {
        group.push(a);
        continue;
      }
      const fresh = [a];
      this.groups.push(fresh);
      if (fixed) shared.set(key, fresh);
    }
    this.reset();
  }

  /** Lines printed by $display */
  get displayLog(): readonly string[] {
    return this.interp.log;
  }

  reset(): void {
    this.state.clear();
    this.zState.clear();
    this.prevEdgeSignals.clear();
    this.interp.ext.clear();
    this.interp.clearOutput();
    this.primed = false;
    for (const [name, sig] of this.compiled.signals) {
      this.state.set(name, 0);
      // an inout is released until the design drives it
      this.zState.set(name, sig.direction === 'inout' ? Number(maskOf(sig.width)) : 0);
      for (let i = 0; i < (sig.depth ?? 0); i++) this.state.set(`${name}[${i}]`, 0);
    }
    // declaration initialisers and initial blocks give registers and memories their power-up values
    if (this.compiled.errors.length === 0) {
      this.interp.budget = STEP_BUDGET;
      const queue: PendingWrite[] = [];
      for (const stmt of this.compiled.initialBlocks) this.interp.exec(stmt, queue);
      for (const w of queue) this.interp.write(w.slot, w.val, w.z);
    }
  }

  private applyInputs(inputs: Record<string, LogicValue>): void {
    for (const [name, decl] of this.compiled.signals) {
      if (decl.direction !== 'input' && decl.direction !== 'inout') continue;
      const inout = decl.direction === 'inout';
      const previous = BigInt((inout ? this.interp.ext.get(name) : this.state.get(name)) ?? 0);
      let val = previous;
      let seen = false;
      for (let b = decl.lsb; b <= decl.msb; b++) {
        const lv =
          decl.width === 1 ? (inputs[name] ?? inputs[`${name}[${b}]`]) : (inputs[`${name}${b}`] ?? inputs[`${name}[${b}]`]);
        if (lv === undefined) continue;
        seen = true;
        const bit = 1n << BigInt(b - decl.lsb);
        if (lv === '1') val |= bit;
        else val &= ~bit;
      }
      if (!seen) continue;
      if (!inout) {
        this.state.set(name, Number(val));
        continue;
      }
      // the outside world is only seen through the released bits
      this.interp.ext.set(name, Number(val));
      const z = BigInt(this.zState.get(name) ?? 0);
      this.state.set(name, Number((BigInt(this.state.get(name) ?? 0) & ~z) | (val & z)));
    }
  }

  private level(signal: string): number {
    // bit 0; `%` rather than `&` so that wide values are not truncated to 32 bits first
    return (this.state.get(signal) ?? 0) % 2;
  }

  /** Run the edge-triggered blocks whose signals changed since the last look; false when there were none */
  private runEdgeBlocks(): boolean {
    const triggered = this.edgeBlocks.filter((ab) =>
      ab.edges.some((e) => {
        const cur = this.level(e.signal);
        const prev = this.prevEdgeSignals.get(e.signal) ?? 0;
        return e.edge === 'posedge' ? prev === 0 && cur === 1 : prev === 1 && cur === 0;
      }),
    );
    // Snapshot before running them, so that a clock changed by a block is seen on the next delta cycle
    for (const ab of this.edgeBlocks) {
      for (const e of ab.edges) this.prevEdgeSignals.set(e.signal, this.level(e.signal));
    }
    if (triggered.length === 0) return false;
    const queue: PendingWrite[] = [];
    for (const ab of triggered) this.interp.exec(ab.body, queue);
    for (const w of queue) this.interp.write(w.slot, w.val, w.z);
    return true;
  }

  /** Re-evaluate assign and always @(*) logic until nothing changes */
  private settle(): void {
    const interp = this.interp;
    for (let pass = 0; pass < MAX_SETTLE_PASSES && interp.budget >= 0; pass++) {
      const before = new Map<string, [number, number]>();
      interp.track = before;
      for (const group of this.groups) {
        if (group.length === 1) {
          interp.assign(group[0]!.target, group[0]!.expr, null);
          continue;
        }
        // tri-state bus: a bit is high-Z only when every driver releases it
        const slot = interp.resolve(group[0]!.target)[0]!;
        let val = 0n;
        let z = maskOf(slot.width);
        for (const a of group) {
          const r = interp.rhs(a.expr, slot.width);
          val |= r.val & ~r.z;
          z &= r.z;
        }
        interp.write(slot, val, z);
      }
      for (const ab of this.combBlocks) {
        const queue: PendingWrite[] = [];
        interp.exec(ab.body, queue);
        for (const w of queue) interp.write(w.slot, w.val, w.z);
      }
      interp.track = null;
      let changed = false;
      for (const [key, [val, z]] of before) {
        if (this.state.get(key) !== val || (this.zState.get(key) ?? 0) !== z) {
          changed = true;
          break;
        }
      }
      if (!changed) return;
    }
    const message = 'Combinational loop: the logic does not settle';
    if (!this.compiled.warnings.some((w) => w.message === message)) {
      this.compiled.warnings.push({ line: 1, col: 1, message });
    }
  }

  /**
   * Evaluates one delta/clock step of the synthesized Verilog netlist given external input values
   * keyed by Verilog signal/bit name (e.g. 'clk', 'count0', 'count[0]').
   * Returns a map of flattened port bit names -> LogicValue ('0' | '1' | 'Z').
   */
  evaluate(inputs: Record<string, LogicValue>): Record<string, LogicValue> {
    if (this.compiled.errors.length > 0) {
      return {};
    }

    // Apply external input and high-Z inout signals
    this.applyInputs(inputs);
    this.interp.budget = STEP_BUDGET;

    // At power-up an internal clock that merely starts high is not an edge
    if (!this.primed) {
      this.primed = true;
      if (this.derivedClocks.length > 0) {
        this.settle();
        for (const s of this.derivedClocks) this.prevEdgeSignals.set(s, this.level(s));
      }
    }

    // Clock edges on the pins use the values from before the step; then the logic settles, and any gated or divided
    // clock that changed gets its own delta cycle.
    for (let delta = 0; delta < MAX_DELTA_CYCLES; delta++) {
      const fired = this.runEdgeBlocks();
      if (delta > 0 && !fired) break;
      this.settle();
      if (this.edgeBlocks.length === 0) break;
    }
    this.interp.flush();

    // Export output and active inout port states
    const outPins: Record<string, LogicValue> = {};
    for (const [name, decl] of this.compiled.signals) {
      if (decl.direction !== 'output' && decl.direction !== 'inout') continue;
      const val = BigInt(this.state.get(name) ?? 0);
      const zMask = BigInt(this.zState.get(name) ?? 0);
      if (decl.width === 1 && decl.lsb === 0 && decl.msb === 0) {
        const bitVal: LogicValue = (zMask & 1n) === 1n ? 'Z' : (val & 1n) === 1n ? '1' : '0';
        outPins[name] = bitVal;
        outPins[`${name}[0]`] = bitVal;
      } else {
        for (let b = decl.lsb; b <= decl.msb; b++) {
          const offset = BigInt(b - decl.lsb);
          const isZ = ((zMask >> offset) & 1n) === 1n;
          const bit = (val >> offset) & 1n;
          const bitVal: LogicValue = isZ ? 'Z' : bit === 1n ? '1' : '0';
          outPins[`${name}${b}`] = bitVal;
          outPins[`${name}[${b}]`] = bitVal;
        }
      }
    }
    return outPins;
  }
}
