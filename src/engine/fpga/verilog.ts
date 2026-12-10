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
}

/** Widest vector the interpreter can hold exactly (values are kept as JS numbers between steps) */
export const MAX_VECTOR_BITS = 53;

export type ExprNode =
  | { kind: 'literal'; value: number; width: number; zMask?: number }
  | { kind: 'ident'; name: string }
  | { kind: 'index'; name: string; index: ExprNode }
  | { kind: 'slice'; name: string; msb: number; lsb: number }
  /** Indexed part-select `v[base +: width]` / `v[base -: width]` */
  | { kind: 'pslice'; name: string; base: ExprNode; width: number; down: boolean }
  | { kind: 'call'; name: string; args: ExprNode[] }
  | { kind: 'concat'; items: ExprNode[] }
  | { kind: 'unary'; op: '~' | '!' | '-' | '&' | '|' | '^' | '~&' | '~|' | '~^'; arg: ExprNode }
  | {
      kind: 'binary';
      op:
        | '+'
        | '-'
        | '*'
        | '&'
        | '|'
        | '^'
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
        | '>>';
      left: ExprNode;
      right: ExprNode;
    }
  | { kind: 'ternary'; cond: ExprNode; thenExpr: ExprNode; elseExpr: ExprNode };

export type StmtNode =
  | { kind: 'block'; stmts: StmtNode[] }
  | { kind: 'assign'; target: LValue; expr: ExprNode; nonBlocking: boolean }
  | { kind: 'if'; cond: ExprNode; thenBranch: StmtNode; elseBranch: StmtNode | null }
  | { kind: 'for'; init: StmtNode; cond: ExprNode; step: StmtNode; body: StmtNode }
  | {
      kind: 'case';
      expr: ExprNode;
      arms: Array<{ matches: ExprNode[]; body: StmtNode }>;
      defaultBody: StmtNode | null;
    };

export interface LValue {
  name: string;
  index?: ExprNode;
  msb?: number;
  lsb?: number;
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

export interface CompiledVerilogModule {
  moduleName: string;
  ports: VerilogPortDecl[];
  signals: Map<string, SignalDecl>;
  params: Map<string, number>;
  functions: Map<string, VerilogFunction>;
  /** Statements of `initial` blocks: run once when the design is reset / powered up */
  initialBlocks: StmtNode[];
  assigns: Array<{ target: LValue; expr: ExprNode }>;
  alwaysBlocks: AlwaysBlock[];
  lutCount: number;
  ffCount: number;
  netCount: number;
  errors: VerilogError[];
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
  kind: 'ident' | 'num' | 'sym' | 'eof';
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

const MULTI_SYMS = ['===', '!==', '<=', '>=', '==', '!=', '&&', '||', '<<', '>>', '~&', '~|', '~^', '+:', '-:'];

function tokenizeVerilog(src: string): Token[] {
  const tokens: Token[] = [];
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
      advance(2);
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) advance();
      if (i < src.length) advance(2);
      continue;
    }

    const tokLine = line;
    const tokCol = col;

    // Sized literals like 'd9, 4'd9, 7'b0111111, 8'hFF, 1'bz
    if (/[0-9]/.test(ch) || (ch === "'" && /[bBdDhHoOsS]/.test(src[i + 1] ?? ''))) {
      let text = '';
      while (i < src.length && /[0-9a-fA-FxXzZ_'bBdDhHoOsS]/.test(src[i]!)) {
        text += src[i]!;
        advance();
      }
      tokens.push({ kind: 'num', text, line: tokLine, col: tokCol });
      continue;
    }

    // "B" / "\n" / "OK": a string literal is the number made of its ASCII bytes, first character in the top byte
    if (ch === '"') {
      advance();
      const bytes: number[] = [];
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
        bytes.push(c.charCodeAt(0) & 0xff);
      }
      if (src[i] !== '"') throw new VerilogSyntaxError(tokLine, tokCol, 'Unterminated string literal');
      advance();
      if (bytes.length === 0 || bytes.length * 8 > MAX_VECTOR_BITS) {
        throw new VerilogSyntaxError(tokLine, tokCol, `A string literal must be 1 to ${Math.floor(MAX_VECTOR_BITS / 8)} characters`);
      }
      const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
      tokens.push({ kind: 'num', text: `${bytes.length * 8}'h${hex}`, line: tokLine, col: tokCol });
      continue;
    }

    if (/[a-zA-Z_$]/.test(ch)) {
      let text = '';
      while (i < src.length && /[a-zA-Z0-9_$]/.test(src[i]!)) {
        text += src[i]!;
        advance();
      }
      tokens.push({ kind: 'ident', text, line: tokLine, col: tokCol });
      continue;
    }

    let matched = false;
    for (const ms of MULTI_SYMS) {
      if (src.startsWith(ms, i)) {
        tokens.push({ kind: 'sym', text: ms, line: tokLine, col: tokCol });
        advance(ms.length);
        matched = true;
        break;
      }
    }
    if (matched) continue;

    tokens.push({ kind: 'sym', text: ch, line: tokLine, col: tokCol });
    advance();
  }

  tokens.push({ kind: 'eof', text: '', line, col });
  return tokens;
}

function parseVerilogNumber(text: string): { value: number; width: number; zMask: number } {
  const clean = text.replace(/_/g, '');
  const quoteIdx = clean.indexOf("'");
  if (quoteIdx === -1) {
    const v = Number.parseInt(clean, 10);
    return { value: Number.isNaN(v) ? 0 : v, width: 32, zMask: 0 };
  }
  const widthStr = clean.slice(0, quoteIdx);
  const width = widthStr.length > 0 ? Math.max(1, Number.parseInt(widthStr, 10)) : 32;
  let rest = clean.slice(quoteIdx + 1);
  if (rest[0]?.toLowerCase() === 's') rest = rest.slice(1);
  const baseChar = (rest[0] ?? 'd').toLowerCase();
  const digits = rest.slice(1);

  // BigInt so literals up to MAX_VECTOR_BITS wide (and unsized ones) are exact
  const w = Math.min(width, 64);
  const mask = (1n << BigInt(w)) - 1n;
  let zMask = 0n;
  let val = 0n;

  if (baseChar === 'b') {
    for (const ch of digits) {
      val <<= 1n;
      zMask <<= 1n;
      if (ch === '1') val |= 1n;
      else if (ch === 'z' || ch === 'Z') zMask |= 1n;
    }
    // Verilog repeats MSB if Z and literal shorter than width, handle single-bit 'bz cleanly
    if (digits.length === 1 && (digits[0] === 'z' || digits[0] === 'Z')) {
      zMask = mask;
    }
  } else if (baseChar === 'h') {
    for (const ch of digits) {
      val <<= 4n;
      zMask <<= 4n;
      if (ch === 'z' || ch === 'Z') {
        zMask |= 0xfn;
      } else if (ch !== 'x' && ch !== 'X') {
        val |= BigInt(Number.parseInt(ch, 16) || 0);
      }
    }
  } else {
    const cleanDigits = digits.replace(/[xzXZ]/g, '0');
    const radix = baseChar === 'o' ? 8 : 10;
    const parsed = cleanDigits.length > 0 ? Number.parseInt(cleanDigits, radix) : 0;
    val = Number.isNaN(parsed) ? 0n : BigInt(Math.trunc(parsed));
  }

  // Number() is exact below 2^53; wider literals are limited by MAX_VECTOR_BITS anyway
  return { value: Number(val & mask), width, zMask: Number(zMask & mask) };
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
    case 'unary':
      return 1 + countExprOps(expr.arg);
    case 'binary':
      return (expr.op === '+' || expr.op === '-' ? 4 : 1) + countExprOps(expr.left) + countExprOps(expr.right);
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
      return 2 + countExprOps(stmt.cond) + countStmtOps(stmt.body);
    case 'case':
      return (
        stmt.arms.length * 2 +
        countExprOps(stmt.expr) +
        stmt.arms.reduce((a, arm) => a + countStmtOps(arm.body), 0) +
        (stmt.defaultBody ? countStmtOps(stmt.defaultBody) : 0)
      );
  }
}

/** Shared by a top module and every module instantiated below it (bounds the size of the flattened design) */
interface ElaborationContext {
  modules: Map<string, Token[]>;
  depth: number;
  instances: { count: number };
}
const MAX_INSTANCES = 128;
const MAX_INSTANCE_DEPTH = 8;
const MAX_MEMORY_WORDS = 4096;

type NameMap = (name: string) => string;

function renameLValue(lv: LValue, f: NameMap, ex: (e: ExprNode) => ExprNode): LValue {
  return { ...lv, name: f(lv.name), ...(lv.index ? { index: ex(lv.index) } : {}) };
}

function renameExpr(e: ExprNode, f: NameMap): ExprNode {
  const r = (x: ExprNode) => renameExpr(x, f);
  switch (e.kind) {
    case 'literal':
      return e;
    case 'ident':
      return { kind: 'ident', name: f(e.name) };
    case 'index':
      return { kind: 'index', name: f(e.name), index: r(e.index) };
    case 'slice':
      return { ...e, name: f(e.name) };
    case 'pslice':
      return { ...e, name: f(e.name), base: r(e.base) };
    case 'call':
      return { kind: 'call', name: f(e.name), args: e.args.map(r) };
    case 'concat':
      return { kind: 'concat', items: e.items.map(r) };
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
      return { ...s, target: renameLValue(s.target, f, ex), expr: ex(s.expr) };
    case 'if':
      return { kind: 'if', cond: ex(s.cond), thenBranch: st(s.thenBranch), elseBranch: s.elseBranch ? st(s.elseBranch) : null };
    case 'for':
      return { kind: 'for', init: st(s.init), cond: ex(s.cond), step: st(s.step), body: st(s.body) };
    case 'case':
      return {
        kind: 'case',
        expr: ex(s.expr),
        arms: s.arms.map((a) => ({ matches: a.matches.map(ex), body: st(a.body) })),
        defaultBody: s.defaultBody ? st(s.defaultBody) : null,
      };
  }
}

class VerilogParser {
  private pos = 0;
  private signals = new Map<string, SignalDecl>();
  private params = new Map<string, number>();
  private functions = new Map<string, VerilogFunction>();
  private initials: StmtNode[] = [];
  private headerPortOrder: string[] = [];
  /** Name resolution inside a function body: local name -> mangled signal name */
  private fnScope: Map<string, string> | null = null;
  private childLuts = 0;
  private childFfs = 0;

  private tokens: Token[];
  constructor(
    tokens: Token[],
    private readonly ctx: ElaborationContext = { modules: new Map(), depth: 0, instances: { count: 0 } },
    private readonly paramOverrides: Map<string, number> = new Map(),
  ) {
    this.tokens = tokens;
  }

  /** Signal or function-local name as stored in the signal table */
  private resolve(name: string): string {
    return this.fnScope?.get(name) ?? name;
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
      default:
        return false;
    }
  }

  /** Bounds of a part-select must be constants (literals, parameters and arithmetic on them) */
  private constValue(e: ExprNode, at: Token): number {
    if (!this.isConst(e)) {
      throw new VerilogSyntaxError(at.line, at.col, 'Part-select bounds must be constant expressions');
    }
    return this.evalConstExpr(e);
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
    if (t.text !== text) {
      throw new VerilogSyntaxError(t.line, t.col, `Expected '${text}', got '${t.text || 'EOF'}'`);
    }
    return this.next();
  }

  private expectIdent(): Token {
    const t = this.peek();
    if (t.kind !== 'ident') {
      throw new VerilogSyntaxError(t.line, t.col, `Expected identifier, got '${t.text || 'EOF'}'`);
    }
    return this.next();
  }

  private evalConstExpr(expr: ExprNode): number {
    switch (expr.kind) {
      case 'literal':
        return expr.value;
      case 'ident':
        return this.params.get(expr.name) ?? 0;
      case 'unary': {
        const v = this.evalConstExpr(expr.arg);
        return expr.op === '-' ? -v : expr.op === '~' ? ~v : expr.op === '!' ? (v ? 0 : 1) : v;
      }
      case 'binary': {
        const l = this.evalConstExpr(expr.left);
        const r = this.evalConstExpr(expr.right);
        switch (expr.op) {
          case '+': return l + r;
          case '-': return l - r;
          case '*': return l * r;
          case '<<': return l * 2 ** Math.min(r, 52);
          case '>>': return Math.floor(l / 2 ** Math.min(r, 52));
          case '&': return l & r;
          case '|': return l | r;
          case '^': return l ^ r;
          case '==':
          case '===': return l === r ? 1 : 0;
          case '!=':
          case '!==': return l !== r ? 1 : 0;
          case '<': return l < r ? 1 : 0;
          case '<=': return l <= r ? 1 : 0;
          case '>': return l > r ? 1 : 0;
          case '>=': return l >= r ? 1 : 0;
          case '&&': return l && r ? 1 : 0;
          case '||': return l || r ? 1 : 0;
          default: return 0;
        }
      }
      case 'ternary':
        return this.evalConstExpr(expr.cond) ? this.evalConstExpr(expr.thenExpr) : this.evalConstExpr(expr.elseExpr);
      default:
        return 0;
    }
  }

  private parseRange(): { msb: number; lsb: number } {
    this.expect('[');
    const msbExpr = this.parseAddSub();
    const msb = this.evalConstExpr(msbExpr);
    this.expect(':');
    const lsbExpr = this.parseAddSub();
    const lsb = this.evalConstExpr(lsbExpr);
    this.expect(']');
    // Untrusted source: per-bit loops run over this range, so `[1e9:0]` would hang the tab.
    if (!Number.isFinite(msb) || !Number.isFinite(lsb) || Math.abs(msb) > 1024 || Math.abs(lsb) > 1024) {
      throw new Error('Vector range is out of bounds (limit 1024 bits)');
    }
    return { msb: Math.max(msb, lsb), lsb: Math.min(msb, lsb) };
  }

  /** Vectors are held as JS numbers between steps, so they must fit in 53 bits */
  private checkWidth(msb: number, lsb: number, at: Token): void {
    if (msb - lsb + 1 > MAX_VECTOR_BITS) {
      throw new VerilogSyntaxError(
        at.line,
        at.col,
        `Vectors wider than ${MAX_VECTOR_BITS} bits are not supported here (this one is ${msb - lsb + 1} bits)`,
      );
    }
  }

  private declareSignal(
    name: string,
    direction: SignalDecl['direction'],
    kind: SignalDecl['kind'],
    msb: number,
    lsb: number,
    depth?: number,
  ): void {
    const existing = this.signals.get(name);
    if (existing) {
      if (direction !== 'internal') existing.direction = direction;
      if (kind === 'reg') existing.kind = 'reg';
      existing.msb = msb;
      existing.lsb = lsb;
      existing.width = msb - lsb + 1;
      if (depth !== undefined) existing.depth = depth;
    } else {
      this.signals.set(name, {
        name,
        direction,
        kind,
        msb,
        lsb,
        width: msb - lsb + 1,
        ...(depth !== undefined ? { depth } : {}),
      });
    }
  }

  /** `[0:N-1]` after a memory name; returns the word count */
  private parseMemoryDepth(): number | undefined {
    if (this.peek().text !== '[') return undefined;
    const at = this.peek();
    const r = this.parseRange();
    const depth = r.msb - r.lsb + 1;
    if (depth > MAX_MEMORY_WORDS) {
      throw new VerilogSyntaxError(at.line, at.col, `Memories are limited to ${MAX_MEMORY_WORDS} words`);
    }
    return depth;
  }

  parseModule(): CompiledVerilogModule {
    this.expect('module');
    const modName = this.expectIdent().text;

    // Optional #(parameter ...) header
    if (this.match('#')) {
      this.expect('(');
      if (!this.match(')')) {
        while (this.peek().kind !== 'eof') {
          this.match('parameter');
          if (this.peek().text === '[') this.parseRange();
          const pid = this.expectIdent();
          this.expect('=');
          const pExpr = this.parseAddSub();
          this.params.set(pid.text, this.paramOverrides.get(pid.text) ?? this.evalConstExpr(pExpr));
          if (this.match(',')) continue;
          this.expect(')');
          break;
        }
      }
    }

    // Optional ANSI or non-ANSI port list
    if (this.match('(')) {
      if (!this.match(')')) {
        let curDir: SignalDecl['direction'] = 'internal';
        let curKind: SignalDecl['kind'] = 'wire';
        let curMsb = 0;
        let curLsb = 0;
        while (this.peek().kind !== 'eof') {
          const t = this.peek().text;
          if (t === 'input' || t === 'output' || t === 'inout') {
            curDir = t === 'input' ? 'input' : t === 'inout' ? 'inout' : 'output';
            curKind = 'wire';
            curMsb = 0;
            curLsb = 0;
            this.next();
            if (this.peek().text === 'reg' || this.peek().text === 'wire') {
              curKind = this.next().text as 'reg' | 'wire';
            }
            if (this.peek().text === '[') {
              const at = this.peek();
              const r = this.parseRange();
              this.checkWidth(r.msb, r.lsb, at);
              curMsb = r.msb;
              curLsb = r.lsb;
            }
            const id = this.expectIdent();
            this.headerPortOrder.push(id.text);
            this.declareSignal(id.text, curDir, curKind, curMsb, curLsb);
          } else {
            const id = this.expectIdent();
            this.headerPortOrder.push(id.text);
            this.declareSignal(id.text, curDir, curKind, curMsb, curLsb);
          }
          if (this.match(',')) continue;
          this.expect(')');
          break;
        }
      }
    }
    this.expect(';');

    const assigns: Array<{ target: LValue; expr: ExprNode }> = [];
    const alwaysBlocks: AlwaysBlock[] = [];

    while (this.peek().kind !== 'eof' && this.peek().text !== 'endmodule') {
      const kw = this.peek().text;
      if (kw === 'input' || kw === 'output' || kw === 'inout' || kw === 'wire' || kw === 'reg' || kw === 'integer') {
        this.next();
        const dir: SignalDecl['direction'] =
          kw === 'input' ? 'input' : kw === 'output' ? 'output' : kw === 'inout' ? 'inout' : 'internal';
        let kind: SignalDecl['kind'] = kw === 'reg' || kw === 'integer' ? 'reg' : 'wire';
        if ((kw === 'input' || kw === 'output' || kw === 'inout') && (this.peek().text === 'reg' || this.peek().text === 'wire')) {
          kind = this.next().text as 'reg' | 'wire';
        }
        let msb = kw === 'integer' ? 31 : 0;
        let lsb = 0;
        if (this.peek().text === '[') {
          const at = this.peek();
          const r = this.parseRange();
          this.checkWidth(r.msb, r.lsb, at);
          msb = r.msb;
          lsb = r.lsb;
        }
        while (true) {
          const id = this.expectIdent();
          const depth = kw === 'reg' ? this.parseMemoryDepth() : undefined;
          this.declareSignal(id.text, dir, kind, msb, lsb, depth);
          if (this.match('=')) {
            const initExpr = this.parseExpr();
            if (dir === 'internal' && kind === 'wire') {
              assigns.push({ target: { name: id.text }, expr: initExpr });
            }
          }
          if (!this.match(',')) break;
        }
        this.expect(';');
      } else if (kw === 'parameter' || kw === 'localparam') {
        this.next();
        if (this.peek().text === '[') this.parseRange();
        while (true) {
          const id = this.expectIdent();
          this.expect('=');
          const expr = this.parseAddSub();
          const override = kw === 'parameter' ? this.paramOverrides.get(id.text) : undefined;
          this.params.set(id.text, override ?? this.evalConstExpr(expr));
          if (!this.match(',')) break;
        }
        this.expect(';');
      } else if (kw === 'initial') {
        this.next();
        this.initials.push(this.parseStmt());
      } else if (kw === 'function') {
        this.parseFunction();
      } else if (this.ctx.modules.has(kw) && this.peek(1).kind !== 'eof') {
        this.parseInstance(assigns, alwaysBlocks);
      } else if (kw === 'assign') {
        this.next();
        const target = this.parseLValue();
        this.expect('=');
        const expr = this.parseExpr();
        this.expect(';');
        assigns.push({ target, expr });
      } else if (kw === 'always') {
        alwaysBlocks.push(this.parseAlways());
      } else {
        const t = this.peek();
        throw new VerilogSyntaxError(t.line, t.col, `Unsupported Verilog construct '${t.text}'`);
      }
    }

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

    let lutCount = this.childLuts;
    let ffCount = this.childFfs;
    for (const a of assigns) {
      lutCount += Math.max(1, countExprOps(a.expr));
    }
    for (const ab of alwaysBlocks) {
      if (ab.sensitivity === 'edge') {
        const assignedRegs = new Set<string>();
        this.collectAssignedTargets(ab.body, assignedRegs);
        for (const r of assignedRegs) {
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
      initialBlocks: this.initials,
      assigns,
      alwaysBlocks,
      lutCount,
      ffCount,
      netCount,
      errors: [],
    };
  }

  /** `function [msb:lsb] name; input ...; begin ... end endfunction` (also the ANSI `name(input ..., input ...)` form) */
  private parseFunction(): void {
    this.expect('function');
    this.match('automatic');
    let retMsb = 0;
    let retLsb = 0;
    if (this.match('integer')) {
      retMsb = 31;
    } else if (this.peek().text === '[') {
      const at = this.peek();
      const r = this.parseRange();
      this.checkWidth(r.msb, r.lsb, at);
      retMsb = r.msb;
      retLsb = r.lsb;
    }
    const fname = this.expectIdent().text;
    const scope = new Map<string, string>();
    const ret = `${fname}$ret`;
    scope.set(fname, ret);
    this.declareSignal(ret, 'internal', 'wire', retMsb, retLsb);
    const params: string[] = [];
    const declareLocal = (id: string, msb: number, lsb: number): string => {
      const mangled = `${fname}$${id}`;
      scope.set(id, mangled);
      this.declareSignal(mangled, 'internal', 'wire', msb, lsb);
      return mangled;
    };
    const readRange = (): { msb: number; lsb: number } => {
      const at = this.peek();
      const r = this.parseRange();
      this.checkWidth(r.msb, r.lsb, at);
      return r;
    };

    if (this.match('(') && !this.match(')')) {
      let msb = 0;
      let lsb = 0;
      while (true) {
        if (this.match('input')) {
          msb = 0;
          lsb = 0;
        }
        if (this.peek().text === 'reg' || this.peek().text === 'wire') this.next();
        if (this.match('integer')) {
          msb = 31;
          lsb = 0;
        } else if (this.peek().text === '[') {
          ({ msb, lsb } = readRange());
        }
        params.push(declareLocal(this.expectIdent().text, msb, lsb));
        if (this.match(',')) continue;
        this.expect(')');
        break;
      }
    }
    this.expect(';');

    while (['input', 'reg', 'wire', 'integer'].includes(this.peek().text)) {
      const kw = this.next().text;
      let msb = kw === 'integer' ? 31 : 0;
      let lsb = 0;
      if (this.peek().text === '[') ({ msb, lsb } = readRange());
      while (true) {
        const mangled = declareLocal(this.expectIdent().text, msb, lsb);
        if (kw === 'input') params.push(mangled);
        if (!this.match(',')) break;
      }
      this.expect(';');
    }

    this.fnScope = scope;
    let body: StmtNode;
    try {
      body = this.parseStmt();
    } finally {
      this.fnScope = null;
    }
    this.expect('endfunction');
    this.functions.set(fname, { params, ret, body });
  }

  private toLValue(e: ExprNode, at: Token): LValue {
    if (e.kind === 'ident') return { name: e.name };
    if (e.kind === 'index') return { name: e.name, index: e.index };
    if (e.kind === 'slice') return { name: e.name, msb: e.msb, lsb: e.lsb };
    throw new VerilogSyntaxError(at.line, at.col, 'An output port must be connected to a signal, bit or slice');
  }

  /**
   * `child #(.P(v)) u1 (.a(x), .y(z));` — the child module is parsed on its own, then flattened into this one under
   * the prefix `u1__`. A port wired to a whole signal of the same width simply becomes that signal, so clocks reach the
   * child's registers in the same step.
   */
  private parseInstance(assigns: Array<{ target: LValue; expr: ExprNode }>, alwaysBlocks: AlwaysBlock[]): void {
    const modTok = this.next();
    if (this.ctx.depth >= MAX_INSTANCE_DEPTH) {
      throw new VerilogSyntaxError(modTok.line, modTok.col, `Module instances are nested too deeply (limit ${MAX_INSTANCE_DEPTH})`);
    }
    if (++this.ctx.instances.count > MAX_INSTANCES) {
      throw new VerilogSyntaxError(modTok.line, modTok.col, `Too many module instances (limit ${MAX_INSTANCES})`);
    }
    const overrides = new Map<string, number>();
    if (this.match('#')) {
      this.expect('(');
      if (!this.match(')')) {
        while (true) {
          if (!this.match('.')) {
            throw new VerilogSyntaxError(modTok.line, modTok.col, 'Use named parameter overrides: #(.NAME(value))');
          }
          const pname = this.expectIdent().text;
          this.expect('(');
          overrides.set(pname, this.constValue(this.parseExpr(), modTok));
          this.expect(')');
          if (this.match(',')) continue;
          this.expect(')');
          break;
        }
      }
    }
    const instName = this.expectIdent().text;
    this.expect('(');
    const named = new Map<string, ExprNode | null>();
    const positional: ExprNode[] = [];
    if (!this.match(')')) {
      while (true) {
        if (this.match('.')) {
          const pname = this.expectIdent().text;
          this.expect('(');
          named.set(pname, this.peek().text === ')' ? null : this.parseExpr());
          this.expect(')');
        } else {
          positional.push(this.parseExpr());
        }
        if (this.match(',')) continue;
        this.expect(')');
        break;
      }
    }
    this.expect(';');

    const child = new VerilogParser(
      this.ctx.modules.get(modTok.text)!,
      { ...this.ctx, depth: this.ctx.depth + 1 },
      overrides,
    ).parseModule();
    if (child.errors.length > 0) {
      const e = child.errors[0]!;
      throw new VerilogSyntaxError(e.line, e.col, e.message);
    }

    const prefix = `${instName}__`;
    const alias = new Map<string, string>();
    const hookups: Array<() => void> = [];
    child.ports.forEach((port, i) => {
      const conn = named.size > 0 ? named.get(port.name) : positional[i];
      if (!conn) return;
      const parentSig = conn.kind === 'ident' ? this.signals.get(conn.name) : undefined;
      if (parentSig && parentSig.depth === undefined && parentSig.width === port.width && parentSig.lsb === port.lsb) {
        alias.set(port.name, (conn as { name: string }).name);
      } else if (port.direction === 'output') {
        const target = this.toLValue(conn, modTok);
        hookups.push(() => assigns.push({ target, expr: { kind: 'ident', name: prefix + port.name } }));
      } else {
        hookups.push(() => assigns.push({ target: { name: prefix + port.name }, expr: conn }));
      }
    });

    const f: NameMap = (n) => alias.get(n) ?? prefix + n;
    for (const [name, sig] of child.signals) {
      if (alias.has(name)) continue;
      this.signals.set(prefix + name, { ...sig, name: prefix + name, direction: 'internal' });
    }
    for (const hook of hookups) hook();
    const ex = (e: ExprNode) => renameExpr(e, f);
    for (const a of child.assigns) assigns.push({ target: renameLValue(a.target, f, ex), expr: ex(a.expr) });
    for (const ab of child.alwaysBlocks) {
      alwaysBlocks.push({
        sensitivity: ab.sensitivity,
        edges: ab.edges.map((e) => ({ edge: e.edge, signal: f(e.signal) })),
        body: renameStmt(ab.body, f),
      });
    }
    for (const [fname, fn] of child.functions) {
      this.functions.set(prefix + fname, { params: fn.params.map(f), ret: f(fn.ret), body: renameStmt(fn.body, f) });
    }
    for (const stmt of child.initialBlocks) this.initials.push(renameStmt(stmt, f));
    this.childLuts += child.lutCount;
    this.childFfs += child.ffCount;
  }

  private collectAssignedTargets(stmt: StmtNode, out: Set<string>): void {
    switch (stmt.kind) {
      case 'block':
        stmt.stmts.forEach((s) => this.collectAssignedTargets(s, out));
        break;
      case 'assign':
        out.add(stmt.target.name);
        break;
      case 'if':
        this.collectAssignedTargets(stmt.thenBranch, out);
        if (stmt.elseBranch) this.collectAssignedTargets(stmt.elseBranch, out);
        break;
      case 'for':
        this.collectAssignedTargets(stmt.body, out);
        break;
      case 'case':
        stmt.arms.forEach((a) => this.collectAssignedTargets(a.body, out));
        if (stmt.defaultBody) this.collectAssignedTargets(stmt.defaultBody, out);
        break;
    }
  }

  private parseAlways(): AlwaysBlock {
    this.expect('always');
    this.expect('@');
    let sensitivity: 'comb' | 'edge' = 'comb';
    const edges: Array<{ edge: 'posedge' | 'negedge'; signal: string }> = [];

    if (this.match('*')) {
      sensitivity = 'comb';
    } else {
      this.expect('(');
      if (this.match('*')) {
        sensitivity = 'comb';
        this.expect(')');
      } else {
        while (this.peek().kind !== 'eof') {
          const kw = this.peek().text;
          if (kw === 'posedge' || kw === 'negedge') {
            this.next();
            sensitivity = 'edge';
            const sig = this.expectIdent();
            edges.push({ edge: kw, signal: sig.text });
          } else {
            this.expectIdent();
          }
          if (this.match('or') || this.match(',')) continue;
          this.expect(')');
          break;
        }
      }
    }

    const body = this.parseStmt();
    return { sensitivity, edges, body };
  }

  private parseStmt(): StmtNode {
    const t = this.peek();
    if (t.text === 'begin') {
      this.next();
      const stmts: StmtNode[] = [];
      while (this.peek().kind !== 'eof' && this.peek().text !== 'end') {
        stmts.push(this.parseStmt());
      }
      this.expect('end');
      return { kind: 'block', stmts };
    }

    if (t.text === 'if') {
      this.next();
      this.expect('(');
      const cond = this.parseExpr();
      this.expect(')');
      const thenBranch = this.parseStmt();
      let elseBranch: StmtNode | null = null;
      if (this.match('else')) {
        elseBranch = this.parseStmt();
      }
      return { kind: 'if', cond, thenBranch, elseBranch };
    }

    if (t.text === 'for') {
      this.next();
      this.expect('(');
      const init = this.parseSimpleAssign();
      this.expect(';');
      const cond = this.parseExpr();
      this.expect(';');
      const step = this.parseSimpleAssign();
      this.expect(')');
      const body = this.parseStmt();
      return { kind: 'for', init, cond, step, body };
    }

    if (t.text === 'case' || t.text === 'casex' || t.text === 'casez') {
      this.next();
      this.expect('(');
      const expr = this.parseExpr();
      this.expect(')');
      const arms: Array<{ matches: ExprNode[]; body: StmtNode }> = [];
      let defaultBody: StmtNode | null = null;
      while (this.peek().kind !== 'eof' && this.peek().text !== 'endcase') {
        if (this.match('default')) {
          this.match(':');
          defaultBody = this.parseStmt();
        } else {
          const matches: ExprNode[] = [];
          while (true) {
            matches.push(this.parseExpr());
            if (!this.match(',')) break;
          }
          this.expect(':');
          const body = this.parseStmt();
          arms.push({ matches, body });
        }
      }
      this.expect('endcase');
      return { kind: 'case', expr, arms, defaultBody };
    }

    const target = this.parseLValue();
    let nonBlocking = false;
    if (this.match('<=')) {
      nonBlocking = true;
    } else {
      this.expect('=');
    }
    const expr = this.parseExpr();
    this.expect(';');
    return { kind: 'assign', target, expr, nonBlocking };
  }

  private parseSimpleAssign(): StmtNode {
    const target = this.parseLValue();
    this.expect('=');
    return { kind: 'assign', target, expr: this.parseExpr(), nonBlocking: false };
  }

  private parseLValue(): LValue {
    const id = this.expectIdent();
    const name = this.resolve(id.text);
    if (!this.signals.has(name)) {
      throw new VerilogSyntaxError(id.line, id.col, `Undeclared signal '${id.text}'`);
    }
    if (this.match('[')) {
      const first = this.parseExpr();
      if (this.match(':')) {
        const msb = this.constValue(first, id);
        const lsb = this.constValue(this.parseAddSub(), id);
        this.expect(']');
        return { name, msb, lsb };
      }
      this.expect(']');
      return { name, index: first };
    }
    return { name };
  }

  private parseExpr(): ExprNode {
    return this.parseTernary();
  }

  private parseTernary(): ExprNode {
    const cond = this.parseLogOr();
    if (this.match('?')) {
      const thenExpr = this.parseExpr();
      this.expect(':');
      const elseExpr = this.parseTernary();
      return { kind: 'ternary', cond, thenExpr, elseExpr };
    }
    return cond;
  }

  private parseLogOr(): ExprNode {
    let left = this.parseLogAnd();
    while (this.match('||')) {
      left = { kind: 'binary', op: '||', left, right: this.parseLogAnd() };
    }
    return left;
  }

  private parseLogAnd(): ExprNode {
    let left = this.parseBitOr();
    while (this.match('&&')) {
      left = { kind: 'binary', op: '&&', left, right: this.parseBitOr() };
    }
    return left;
  }

  private parseBitOr(): ExprNode {
    let left = this.parseBitXor();
    while (this.match('|')) {
      left = { kind: 'binary', op: '|', left, right: this.parseBitXor() };
    }
    return left;
  }

  private parseBitXor(): ExprNode {
    let left = this.parseBitAnd();
    while (this.match('^')) {
      left = { kind: 'binary', op: '^', left, right: this.parseBitAnd() };
    }
    return left;
  }

  private parseBitAnd(): ExprNode {
    let left = this.parseEquality();
    while (this.match('&')) {
      left = { kind: 'binary', op: '&', left, right: this.parseEquality() };
    }
    return left;
  }

  private parseEquality(): ExprNode {
    let left = this.parseRel();
    while (
      this.peek().text === '==' ||
      this.peek().text === '!=' ||
      this.peek().text === '===' ||
      this.peek().text === '!=='
    ) {
      const op = this.next().text as '==' | '!=' | '===' | '!==';
      left = { kind: 'binary', op, left, right: this.parseRel() };
    }
    return left;
  }

  private parseRel(): ExprNode {
    let left = this.parseShift();
    while (
      this.peek().text === '<' ||
      this.peek().text === '<=' ||
      this.peek().text === '>' ||
      this.peek().text === '>='
    ) {
      const op = this.next().text as '<' | '<=' | '>' | '>=';
      left = { kind: 'binary', op, left, right: this.parseShift() };
    }
    return left;
  }

  private parseShift(): ExprNode {
    let left = this.parseAddSub();
    while (this.peek().text === '<<' || this.peek().text === '>>') {
      const op = this.next().text as '<<' | '>>';
      left = { kind: 'binary', op, left, right: this.parseAddSub() };
    }
    return left;
  }

  private parseAddSub(): ExprNode {
    let left = this.parseMul();
    while (this.peek().text === '+' || this.peek().text === '-') {
      const op = this.next().text as '+' | '-';
      left = { kind: 'binary', op, left, right: this.parseMul() };
    }
    return left;
  }

  private parseMul(): ExprNode {
    let left = this.parseUnary();
    while (this.match('*')) {
      left = { kind: 'binary', op: '*', left, right: this.parseUnary() };
    }
    return left;
  }

  private parseUnary(): ExprNode {
    const t = this.peek().text;
    if (
      t === '~' ||
      t === '!' ||
      t === '-' ||
      t === '&' ||
      t === '|' ||
      t === '^' ||
      t === '~&' ||
      t === '~|' ||
      t === '~^'
    ) {
      this.next();
      return { kind: 'unary', op: t, arg: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): ExprNode {
    const t = this.peek();
    if (t.kind === 'num') {
      this.next();
      const parsed = parseVerilogNumber(t.text);
      return { kind: 'literal', value: parsed.value, width: parsed.width, zMask: parsed.zMask };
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
        const count = this.constValue(first, t);
        this.next();
        const inner: ExprNode[] = [];
        while (true) {
          inner.push(this.parseExpr());
          if (!this.match(',')) break;
        }
        this.expect('}');
        this.expect('}');
        if (!Number.isInteger(count) || count < 0 || count > 64) {
          throw new VerilogSyntaxError(t.line, t.col, 'A replication count must be a constant from 0 to 64');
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
      const local = this.fnScope?.get(t.text);
      if (local === undefined && this.params.has(t.text)) {
        return { kind: 'literal', value: this.params.get(t.text)!, width: 32 };
      }
      if (local === undefined && this.peek().text === '(' && this.functions.has(t.text)) {
        this.next();
        const args: ExprNode[] = [];
        if (!this.match(')')) {
          while (true) {
            args.push(this.parseExpr());
            if (this.match(',')) continue;
            this.expect(')');
            break;
          }
        }
        const want = this.functions.get(t.text)!.params.length;
        if (args.length !== want) {
          throw new VerilogSyntaxError(t.line, t.col, `Function '${t.text}' takes ${want} argument(s), got ${args.length}`);
        }
        return { kind: 'call', name: t.text, args };
      }
      const name = local ?? t.text;
      if (!this.signals.has(name)) {
        throw new VerilogSyntaxError(t.line, t.col, `Undeclared signal '${t.text}'`);
      }
      if (this.match('[')) {
        const first = this.parseExpr();
        if (this.match(':')) {
          const msb = this.constValue(first, t);
          const lsb = this.constValue(this.parseAddSub(), t);
          this.expect(']');
          return { kind: 'slice', name, msb, lsb };
        }
        if (this.peek().text === '+:' || this.peek().text === '-:') {
          const down = this.next().text === '-:';
          const width = this.constValue(this.parseAddSub(), t);
          this.expect(']');
          if (width < 1 || width > MAX_VECTOR_BITS) {
            throw new VerilogSyntaxError(t.line, t.col, `Part-select width must be 1 to ${MAX_VECTOR_BITS}`);
          }
          return { kind: 'pslice', name, base: first, width, down };
        }
        this.expect(']');
        return { kind: 'index', name, index: first };
      }
      return { kind: 'ident', name };
    }

    throw new VerilogSyntaxError(t.line, t.col, `Unexpected token '${t.text || 'EOF'}'`);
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
    return new VerilogParser(modules.get(top)!, { modules, depth: 0, instances: { count: 0 } }).parseModule();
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
    };
  }
}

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

  constructor(source: string) {
    this.compiled = compileVerilog(source);
    this.reset();
  }

  reset(): void {
    this.state.clear();
    this.zState.clear();
    this.prevEdgeSignals.clear();
    for (const [name, sig] of this.compiled.signals) {
      this.state.set(name, 0);
      this.zState.set(name, 0);
      for (let i = 0; i < (sig.depth ?? 0); i++) this.state.set(`${name}[${i}]`, 0);
    }
    // initial blocks give registers and memories their power-up values
    if (this.compiled.errors.length === 0) {
      const nonBlocking: Array<{ target: LValue; val: bigint }> = [];
      for (const stmt of this.compiled.initialBlocks) this.execStmt(stmt, this.state, this.state, nonBlocking);
      for (const w of nonBlocking) this.applyWrite(w.target, w.val, this.state, this.state);
    }
  }

  private static maskOf(width: number): bigint {
    return (1n << BigInt(Math.max(1, Math.min(width, 64)))) - 1n;
  }

  private maskFor(name: string): bigint {
    const sig = this.compiled.signals.get(name);
    return sig ? FpgaInstance.maskOf(sig.width) : FpgaInstance.maskOf(64);
  }

  private static read(env: Map<string, number>, key: string): bigint {
    return BigInt(env.get(key) ?? 0);
  }

  private widthOf(expr: ExprNode): number {
    switch (expr.kind) {
      case 'literal':
        return expr.width;
      case 'ident':
        return this.compiled.signals.get(expr.name)?.width ?? 32;
      case 'index': {
        const sig = this.compiled.signals.get(expr.name);
        return sig?.depth !== undefined ? sig.width : 1;
      }
      case 'slice':
        return Math.max(1, expr.msb - expr.lsb + 1);
      case 'pslice':
        return expr.width;
      case 'call': {
        const fn = this.compiled.functions.get(expr.name);
        return (fn && this.compiled.signals.get(fn.ret)?.width) || 32;
      }
      case 'concat':
        return expr.items.reduce((a, it) => a + this.widthOf(it), 0);
      case 'unary':
        return expr.op === '~' || expr.op === '-' ? this.widthOf(expr.arg) : 1;
      case 'binary':
        switch (expr.op) {
          case '&&':
          case '||':
          case '==':
          case '!=':
          case '===':
          case '!==':
          case '<':
          case '<=':
          case '>':
          case '>=':
            return 1;
          case '<<':
          case '>>':
            return this.widthOf(expr.left);
          default:
            return Math.max(this.widthOf(expr.left), this.widthOf(expr.right));
        }
      case 'ternary':
        return Math.max(this.widthOf(expr.thenExpr), this.widthOf(expr.elseExpr));
    }
  }

  private evalZMask(expr: ExprNode, env: Map<string, number>): number {
    switch (expr.kind) {
      case 'literal':
        return expr.zMask ?? 0;
      case 'ternary':
        return this.evalExpr(expr.cond, env) !== 0n
          ? this.evalZMask(expr.thenExpr, env)
          : this.evalZMask(expr.elseExpr, env);
      case 'ident':
        return this.zState.get(expr.name) ?? 0;
      default:
        return 0;
    }
  }

  private evalExpr(expr: ExprNode, env: Map<string, number>): bigint {
    switch (expr.kind) {
      case 'literal':
        return BigInt(Math.trunc(expr.value));
      case 'ident':
        return FpgaInstance.read(env, expr.name);
      case 'index': {
        const sig = this.compiled.signals.get(expr.name);
        const idx = Number(this.evalExpr(expr.index, env));
        if (sig?.depth !== undefined) {
          return idx >= 0 && idx < sig.depth ? FpgaInstance.read(env, `${expr.name}[${idx}]`) : 0n;
        }
        const shift = Math.max(0, idx - (sig?.lsb ?? 0));
        return shift > 63 ? 0n : (FpgaInstance.read(env, expr.name) >> BigInt(shift)) & 1n;
      }
      case 'slice': {
        const val = FpgaInstance.read(env, expr.name);
        const shift = Math.max(0, expr.lsb - (this.compiled.signals.get(expr.name)?.lsb ?? 0));
        return (val >> BigInt(Math.min(shift, 64))) & FpgaInstance.maskOf(expr.msb - expr.lsb + 1);
      }
      case 'pslice': {
        const base = Number(this.evalExpr(expr.base, env));
        const low = (expr.down ? base - expr.width + 1 : base) - (this.compiled.signals.get(expr.name)?.lsb ?? 0);
        if (low < 0 || low > 63) return 0n;
        return (FpgaInstance.read(env, expr.name) >> BigInt(low)) & FpgaInstance.maskOf(expr.width);
      }
      case 'call': {
        const fn = this.compiled.functions.get(expr.name);
        if (!fn) return 0n;
        // Arguments are read first, then loaded into the function's own (mangled) signals
        const args = expr.args.map((a) => this.evalExpr(a, env));
        fn.params.forEach((p, i) => env.set(p, Number((args[i] ?? 0n) & this.maskFor(p))));
        env.set(fn.ret, 0);
        this.execStmt(fn.body, env, env, []);
        return FpgaInstance.read(env, fn.ret);
      }
      case 'concat': {
        let acc = 0n;
        for (const item of expr.items) {
          const w = Math.min(64, this.widthOf(item));
          acc = (acc << BigInt(w)) | (this.evalExpr(item, env) & FpgaInstance.maskOf(w));
        }
        return BigInt.asUintN(64, acc);
      }
      case 'unary': {
        const v = this.evalExpr(expr.arg, env);
        const mask = FpgaInstance.maskOf(this.widthOf(expr.arg));
        switch (expr.op) {
          case '~':
            return ~v & mask;
          case '!':
            return v === 0n ? 1n : 0n;
          case '-':
            return BigInt.asUintN(64, -v);
          case '&':
            return (v & mask) === mask ? 1n : 0n;
          case '~&':
            return (v & mask) === mask ? 0n : 1n;
          case '|':
            return (v & mask) !== 0n ? 1n : 0n;
          case '~|':
            return (v & mask) !== 0n ? 0n : 1n;
          case '^':
          case '~^': {
            let parity = 0n;
            let x = v & mask;
            while (x) {
              parity ^= x & 1n;
              x >>= 1n;
            }
            return expr.op === '~^' ? parity ^ 1n : parity;
          }
        }
      }
      case 'binary': {
        const l = this.evalExpr(expr.left, env);
        const r = this.evalExpr(expr.right, env);
        switch (expr.op) {
          case '+':
            return BigInt.asUintN(64, l + r);
          case '-':
            return BigInt.asUintN(64, l - r);
          case '*':
            return BigInt.asUintN(64, l * r);
          case '&':
            return l & r;
          case '|':
            return l | r;
          case '^':
            return l ^ r;
          case '&&':
            return l !== 0n && r !== 0n ? 1n : 0n;
          case '||':
            return l !== 0n || r !== 0n ? 1n : 0n;
          case '==':
          case '===':
            return l === r ? 1n : 0n;
          case '!=':
          case '!==':
            return l !== r ? 1n : 0n;
          case '<':
            return l < r ? 1n : 0n;
          case '<=':
            return l <= r ? 1n : 0n;
          case '>':
            return l > r ? 1n : 0n;
          case '>=':
            return l >= r ? 1n : 0n;
          case '<<':
            return r > 63n ? 0n : BigInt.asUintN(64, l << r);
          case '>>':
            return r > 63n ? 0n : l >> r;
        }
      }
      case 'ternary':
        return this.evalExpr(expr.cond, env) !== 0n
          ? this.evalExpr(expr.thenExpr, env)
          : this.evalExpr(expr.elseExpr, env);
    }
  }

  private applyWrite(
    target: LValue,
    val: bigint,
    readEnv: Map<string, number>,
    writeEnv: Map<string, number>,
    zMask = 0,
  ): void {
    const sig = this.compiled.signals.get(target.name);
    const mask = this.maskFor(target.name);
    if (target.index !== undefined) {
      const idx = Number(this.evalExpr(target.index, readEnv));
      if (sig?.depth !== undefined) {
        if (idx >= 0 && idx < sig.depth) writeEnv.set(`${target.name}[${idx}]`, Number(val & mask));
        return;
      }
      const bit = idx - (sig?.lsb ?? 0);
      if (bit < 0 || bit > 63) return;
      const curr = FpgaInstance.read(writeEnv, target.name);
      const next = (val & 1n) !== 0n ? curr | (1n << BigInt(bit)) : curr & ~(1n << BigInt(bit));
      writeEnv.set(target.name, Number(next & mask));
    } else if (target.msb !== undefined && target.lsb !== undefined) {
      const shift = Math.max(0, target.lsb - (sig?.lsb ?? 0));
      if (shift > 63) return;
      const w = Math.max(1, target.msb - target.lsb + 1);
      const sliceMask = FpgaInstance.maskOf(w) << BigInt(shift);
      const curr = FpgaInstance.read(writeEnv, target.name);
      const next = (curr & ~sliceMask) | ((val << BigInt(shift)) & sliceMask);
      writeEnv.set(target.name, Number(next & mask));
    } else {
      writeEnv.set(target.name, Number(val & mask));
      if (writeEnv === this.state) {
        this.zState.set(target.name, Number(BigInt(zMask) & mask));
      }
    }
  }

  private execStmt(
    stmt: StmtNode,
    readEnv: Map<string, number>,
    blockingEnv: Map<string, number>,
    nonBlockingWrites: Array<{ target: LValue; val: bigint }>,
  ): void {
    switch (stmt.kind) {
      case 'block':
        for (const s of stmt.stmts) {
          this.execStmt(s, readEnv, blockingEnv, nonBlockingWrites);
        }
        break;
      case 'assign': {
        const val = this.evalExpr(stmt.expr, blockingEnv);
        if (stmt.nonBlocking) {
          nonBlockingWrites.push({ target: stmt.target, val });
        } else {
          this.applyWrite(stmt.target, val, blockingEnv, blockingEnv);
        }
        break;
      }
      case 'if': {
        if (this.evalExpr(stmt.cond, blockingEnv) !== 0n) {
          this.execStmt(stmt.thenBranch, readEnv, blockingEnv, nonBlockingWrites);
        } else if (stmt.elseBranch) {
          this.execStmt(stmt.elseBranch, readEnv, blockingEnv, nonBlockingWrites);
        }
        break;
      }
      case 'for': {
        this.execStmt(stmt.init, readEnv, blockingEnv, nonBlockingWrites);
        // bounded: a loop that never ends must not hang the simulation
        for (let guard = 0; guard < 1024 && this.evalExpr(stmt.cond, blockingEnv) !== 0n; guard++) {
          this.execStmt(stmt.body, readEnv, blockingEnv, nonBlockingWrites);
          this.execStmt(stmt.step, readEnv, blockingEnv, nonBlockingWrites);
        }
        break;
      }
      case 'case': {
        const selector = this.evalExpr(stmt.expr, blockingEnv);
        let matched = false;
        for (const arm of stmt.arms) {
          for (const m of arm.matches) {
            if (this.evalExpr(m, blockingEnv) === selector) {
              this.execStmt(arm.body, readEnv, blockingEnv, nonBlockingWrites);
              matched = true;
              break;
            }
          }
          if (matched) break;
        }
        if (!matched && stmt.defaultBody) {
          this.execStmt(stmt.defaultBody, readEnv, blockingEnv, nonBlockingWrites);
        }
        break;
      }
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
    for (const [name, decl] of this.compiled.signals) {
      if (decl.direction === 'input' || decl.direction === 'inout') {
        const prevZ = BigInt(this.zState.get(name) ?? 0);
        if (decl.width === 1) {
          const lv = inputs[name] ?? inputs[`${name}[${decl.lsb}]`];
          if (lv !== undefined && (decl.direction === 'input' || (prevZ & 1n) === 1n)) {
            this.state.set(name, lv === '1' ? 1 : 0);
          }
        } else {
          let val = FpgaInstance.read(this.state, name);
          for (let b = decl.lsb; b <= decl.msb; b++) {
            const bitPos = BigInt(b - decl.lsb);
            const lv = inputs[`${name}${b}`] ?? inputs[`${name}[${b}]`];
            if (lv !== undefined && (decl.direction === 'input' || ((prevZ >> bitPos) & 1n) === 1n)) {
              if (lv === '1') val |= 1n << bitPos;
              else val &= ~(1n << bitPos);
            }
          }
          this.state.set(name, Number(val));
        }
      }
    }

    // Evaluate sequential always @(posedge/negedge ...) blocks if an edge occurred
    const nextRegWrites: Array<{ target: LValue; val: bigint }> = [];
    for (const ab of this.compiled.alwaysBlocks) {
      if (ab.sensitivity !== 'edge') continue;
      let triggered = false;
      for (const e of ab.edges) {
        const cur = (this.state.get(e.signal) ?? 0) & 1;
        const prev = this.prevEdgeSignals.get(e.signal) ?? 0;
        if (e.edge === 'posedge' && prev === 0 && cur === 1) triggered = true;
        if (e.edge === 'negedge' && prev === 1 && cur === 0) triggered = true;
      }
      if (triggered) {
        const blockingEnv = new Map(this.state);
        this.execStmt(ab.body, this.state, blockingEnv, nextRegWrites);
        for (const [k, v] of blockingEnv) {
          this.state.set(k, v);
        }
      }
    }
    for (const w of nextRegWrites) {
      this.applyWrite(w.target, w.val, this.state, this.state);
    }

    // Snapshot edge signals for next edge detection
    for (const ab of this.compiled.alwaysBlocks) {
      for (const e of ab.edges) {
        this.prevEdgeSignals.set(e.signal, (this.state.get(e.signal) ?? 0) & 1);
      }
    }

    // Converge combinational logic (assign + always @(*)) up to 4 delta passes
    for (let pass = 0; pass < 4; pass++) {
      let changed = false;
      for (const a of this.compiled.assigns) {
        const prev = this.state.get(a.target.name) ?? 0;
        const prevZ = this.zState.get(a.target.name) ?? 0;
        const val = this.evalExpr(a.expr, this.state);
        const zMask = this.evalZMask(a.expr, this.state);
        const memBefore = a.target.index !== undefined ? this.snapshotMemory(a.target.name) : null;
        this.applyWrite(a.target, val, this.state, this.state, zMask);
        if (
          (this.state.get(a.target.name) ?? 0) !== prev ||
          (this.zState.get(a.target.name) ?? 0) !== prevZ ||
          (memBefore !== null && memBefore !== this.snapshotMemory(a.target.name))
        ) {
          changed = true;
        }
      }
      for (const ab of this.compiled.alwaysBlocks) {
        if (ab.sensitivity !== 'comb') continue;
        const blockingEnv = new Map(this.state);
        const nb: Array<{ target: LValue; val: bigint }> = [];
        this.execStmt(ab.body, this.state, blockingEnv, nb);
        for (const w of nb) {
          this.applyWrite(w.target, w.val, blockingEnv, blockingEnv);
        }
        for (const [k, v] of blockingEnv) {
          if ((this.state.get(k) ?? 0) !== v) {
            this.state.set(k, v);
            changed = true;
          }
        }
      }
      if (!changed) break;
    }

    // Export output and active inout port states
    const outPins: Record<string, LogicValue> = {};
    for (const [name, decl] of this.compiled.signals) {
      if (decl.direction !== 'output' && decl.direction !== 'inout') continue;
      const val = FpgaInstance.read(this.state, name);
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

  /** Cheap change detector for a continuously assigned memory word */
  private snapshotMemory(name: string): string {
    const depth = this.compiled.signals.get(name)?.depth;
    if (depth === undefined) return '';
    let s = '';
    for (let i = 0; i < depth; i++) s += `${this.state.get(`${name}[${i}]`) ?? 0},`;
    return s;
  }
}
