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
}

export type ExprNode =
  | { kind: 'literal'; value: number; width: number; zMask?: number }
  | { kind: 'ident'; name: string }
  | { kind: 'index'; name: string; index: ExprNode }
  | { kind: 'slice'; name: string; msb: number; lsb: number }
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

export interface CompiledVerilogModule {
  moduleName: string;
  ports: VerilogPortDecl[];
  signals: Map<string, SignalDecl>;
  params: Map<string, number>;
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

export const FPGA_SPI_SLAVE_VERILOG = `// EleclyraFPGA SPI Mode-0 Slave Peripheral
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

const MULTI_SYMS = ['===', '!==', '<=', '>=', '==', '!=', '&&', '||', '<<', '>>', '~&', '~|', '~^'];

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

  let zMask = 0;
  let val = 0;
  const mask = width >= 31 ? 0x7fffffff : (1 << width) - 1;

  if (baseChar === 'b') {
    for (const ch of digits) {
      val <<= 1;
      zMask <<= 1;
      if (ch === '1') val |= 1;
      else if (ch === 'z' || ch === 'Z') zMask |= 1;
    }
    // Verilog repeats MSB if Z and literal shorter than width, handle single-bit 'bz cleanly
    if (digits.length === 1 && (digits[0] === 'z' || digits[0] === 'Z')) {
      zMask = mask;
    }
  } else if (baseChar === 'h') {
    for (const ch of digits) {
      val <<= 4;
      zMask <<= 4;
      if (ch === 'z' || ch === 'Z') {
        zMask |= 0xf;
      } else if (ch !== 'x' && ch !== 'X') {
        val |= Number.parseInt(ch, 16) || 0;
      }
    }
  } else {
    const cleanDigits = digits.replace(/[xzXZ]/g, '0');
    const radix = baseChar === 'o' ? 8 : 10;
    const parsed = cleanDigits.length > 0 ? Number.parseInt(cleanDigits, radix) : 0;
    val = Number.isNaN(parsed) ? 0 : parsed;
  }

  return { value: val & mask, width, zMask: zMask & mask };
}

function countExprOps(expr: ExprNode): number {
  switch (expr.kind) {
    case 'literal':
    case 'ident':
    case 'slice':
      return 0;
    case 'index':
      return 1 + countExprOps(expr.index);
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
    case 'case':
      return (
        stmt.arms.length * 2 +
        countExprOps(stmt.expr) +
        stmt.arms.reduce((a, arm) => a + countStmtOps(arm.body), 0) +
        (stmt.defaultBody ? countStmtOps(stmt.defaultBody) : 0)
      );
  }
}

class VerilogParser {
  private pos = 0;
  private signals = new Map<string, SignalDecl>();
  private params = new Map<string, number>();
  private headerPortOrder: string[] = [];

  private tokens: Token[];
  constructor(tokens: Token[]) {
    this.tokens = tokens;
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
          case '<<': return l << r;
          case '>>': return l >> r;
          case '&': return l & r;
          case '|': return l | r;
          case '^': return l ^ r;
          default: return 0;
        }
      }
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
    // Signal values are 32-bit here, so 1024 is already far beyond anything simulatable.
    if (!Number.isFinite(msb) || !Number.isFinite(lsb) || Math.abs(msb) > 1024 || Math.abs(lsb) > 1024) {
      throw new Error('Vector range is out of bounds (limit 1024 bits)');
    }
    return { msb: Math.max(msb, lsb), lsb: Math.min(msb, lsb) };
  }

  private declareSignal(
    name: string,
    direction: SignalDecl['direction'],
    kind: SignalDecl['kind'],
    msb: number,
    lsb: number,
  ): void {
    const existing = this.signals.get(name);
    if (existing) {
      if (direction !== 'internal') existing.direction = direction;
      if (kind === 'reg') existing.kind = 'reg';
      existing.msb = msb;
      existing.lsb = lsb;
      existing.width = msb - lsb + 1;
    } else {
      this.signals.set(name, {
        name,
        direction,
        kind,
        msb,
        lsb,
        width: msb - lsb + 1,
      });
    }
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
          this.params.set(pid.text, this.evalConstExpr(pExpr));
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
              const r = this.parseRange();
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
          const r = this.parseRange();
          msb = r.msb;
          lsb = r.lsb;
        }
        while (true) {
          const id = this.expectIdent();
          this.declareSignal(id.text, dir, kind, msb, lsb);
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
          this.params.set(id.text, this.evalConstExpr(expr));
          if (!this.match(',')) break;
        }
        this.expect(';');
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

    let lutCount = 0;
    let ffCount = 0;
    for (const a of assigns) {
      lutCount += Math.max(1, countExprOps(a.expr));
    }
    for (const ab of alwaysBlocks) {
      if (ab.sensitivity === 'edge') {
        const assignedRegs = new Set<string>();
        this.collectAssignedTargets(ab.body, assignedRegs);
        for (const r of assignedRegs) {
          ffCount += this.signals.get(r)?.width ?? 1;
        }
      }
      lutCount += countStmtOps(ab.body);
    }

    let netCount = 0;
    for (const s of this.signals.values()) {
      netCount += s.width;
    }

    return {
      moduleName: modName,
      ports,
      signals: this.signals,
      params: this.params,
      assigns,
      alwaysBlocks,
      lutCount,
      ffCount,
      netCount,
      errors: [],
    };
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

  private parseLValue(): LValue {
    const id = this.expectIdent();
    if (!this.signals.has(id.text)) {
      throw new VerilogSyntaxError(id.line, id.col, `Undeclared signal '${id.text}'`);
    }
    if (this.match('[')) {
      const first = this.parseExpr();
      if (this.match(':') && first.kind === 'literal') {
        const lsbTok = this.next();
        if (lsbTok.kind !== 'num') {
          throw new VerilogSyntaxError(lsbTok.line, lsbTok.col, 'Expected constant bit slice LSB');
        }
        const lsb = parseVerilogNumber(lsbTok.text).value;
        this.expect(']');
        return { name: id.text, msb: first.value, lsb };
      }
      this.expect(']');
      return { name: id.text, index: first };
    }
    return { name: id.text };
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
      const items: ExprNode[] = [];
      while (true) {
        items.push(this.parseExpr());
        if (!this.match(',')) break;
      }
      this.expect('}');
      return { kind: 'concat', items };
    }

    if (t.kind === 'ident') {
      this.next();
      if (this.params.has(t.text)) {
        return { kind: 'literal', value: this.params.get(t.text)!, width: 32 };
      }
      if (!this.signals.has(t.text)) {
        throw new VerilogSyntaxError(t.line, t.col, `Undeclared signal '${t.text}'`);
      }
      if (this.match('[')) {
        const first = this.parseExpr();
        if (this.match(':') && first.kind === 'literal') {
          const lsbTok = this.next();
          if (lsbTok.kind !== 'num') {
            throw new VerilogSyntaxError(lsbTok.line, lsbTok.col, 'Expected bit slice LSB');
          }
          const lsb = parseVerilogNumber(lsbTok.text).value;
          this.expect(']');
          return { kind: 'slice', name: t.text, msb: first.value, lsb };
        }
        this.expect(']');
        return { kind: 'index', name: t.text, index: first };
      }
      return { kind: 'ident', name: t.text };
    }

    throw new VerilogSyntaxError(t.line, t.col, `Unexpected token '${t.text || 'EOF'}'`);
  }
}

export function compileVerilog(source: string): CompiledVerilogModule {
  try {
    const tokens = tokenizeVerilog(source);
    const parser = new VerilogParser(tokens);
    return parser.parseModule();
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
    for (const [name] of this.compiled.signals) {
      this.state.set(name, 0);
      this.zState.set(name, 0);
    }
  }

  private maskFor(name: string): number {
    const sig = this.compiled.signals.get(name);
    if (!sig) return 0xffffffff;
    return sig.width >= 31 ? 0x7fffffff : (1 << sig.width) - 1;
  }

  private widthOf(expr: ExprNode): number {
    switch (expr.kind) {
      case 'literal':
        return expr.width;
      case 'ident':
        return this.compiled.signals.get(expr.name)?.width ?? 32;
      case 'index':
        return 1;
      case 'slice':
        return Math.max(1, expr.msb - expr.lsb + 1);
      case 'concat':
        return expr.items.reduce((a, it) => a + this.widthOf(it), 0);
      default:
        return 32;
    }
  }

  private evalZMask(expr: ExprNode, env: Map<string, number>): number {
    switch (expr.kind) {
      case 'literal':
        return expr.zMask ?? 0;
      case 'ternary':
        return this.evalExpr(expr.cond, env) !== 0
          ? this.evalZMask(expr.thenExpr, env)
          : this.evalZMask(expr.elseExpr, env);
      case 'ident':
        return this.zState.get(expr.name) ?? 0;
      default:
        return 0;
    }
  }

  private evalExpr(expr: ExprNode, env: Map<string, number>): number {
    switch (expr.kind) {
      case 'literal':
        return expr.value;
      case 'ident':
        return env.get(expr.name) ?? 0;
      case 'index': {
        const val = env.get(expr.name) ?? 0;
        const idx = this.evalExpr(expr.index, env);
        const lsb = this.compiled.signals.get(expr.name)?.lsb ?? 0;
        return (val >>> Math.max(0, idx - lsb)) & 1;
      }
      case 'slice': {
        const val = env.get(expr.name) ?? 0;
        const sigLsb = this.compiled.signals.get(expr.name)?.lsb ?? 0;
        const shift = Math.max(0, expr.lsb - sigLsb);
        const w = Math.max(1, expr.msb - expr.lsb + 1);
        const mask = w >= 31 ? 0x7fffffff : (1 << w) - 1;
        return (val >>> shift) & mask;
      }
      case 'concat': {
        let acc = 0;
        for (const item of expr.items) {
          const w = Math.min(30, this.widthOf(item));
          const mask = (1 << w) - 1;
          acc = (acc << w) | (this.evalExpr(item, env) & mask);
        }
        return acc >>> 0;
      }
      case 'unary': {
        const v = this.evalExpr(expr.arg, env);
        const w = Math.min(31, this.widthOf(expr.arg));
        const mask = w >= 31 ? 0x7fffffff : (1 << w) - 1;
        switch (expr.op) {
          case '~':
            return ~v & mask;
          case '!':
            return v === 0 ? 1 : 0;
          case '-':
            return -v;
          case '&':
            return (v & mask) === mask ? 1 : 0;
          case '~&':
            return (v & mask) === mask ? 0 : 1;
          case '|':
            return (v & mask) !== 0 ? 1 : 0;
          case '~|':
            return (v & mask) !== 0 ? 0 : 1;
          case '^':
          case '~^': {
            let parity = 0;
            let x = v & mask;
            while (x) {
              parity ^= x & 1;
              x >>>= 1;
            }
            return expr.op === '~^' ? parity ^ 1 : parity;
          }
        }
      }
      case 'binary': {
        const l = this.evalExpr(expr.left, env);
        const r = this.evalExpr(expr.right, env);
        switch (expr.op) {
          case '+':
            return (l + r) >>> 0;
          case '-':
            return (l - r) >>> 0;
          case '*':
            return Math.imul(l, r) >>> 0;
          case '&':
            return (l & r) >>> 0;
          case '|':
            return (l | r) >>> 0;
          case '^':
            return (l ^ r) >>> 0;
          case '&&':
            return l !== 0 && r !== 0 ? 1 : 0;
          case '||':
            return l !== 0 || r !== 0 ? 1 : 0;
          case '==':
          case '===':
            return l === r ? 1 : 0;
          case '!=':
          case '!==':
            return l !== r ? 1 : 0;
          case '<':
            return l < r ? 1 : 0;
          case '<=':
            return l <= r ? 1 : 0;
          case '>':
            return l > r ? 1 : 0;
          case '>=':
            return l >= r ? 1 : 0;
          case '<<':
            return (l << r) >>> 0;
          case '>>':
            return l >>> r;
        }
      }
      case 'ternary':
        return this.evalExpr(expr.cond, env) !== 0
          ? this.evalExpr(expr.thenExpr, env)
          : this.evalExpr(expr.elseExpr, env);
    }
  }

  private applyWrite(
    target: LValue,
    val: number,
    readEnv: Map<string, number>,
    writeEnv: Map<string, number>,
    zMask = 0,
  ): void {
    const mask = this.maskFor(target.name);
    if (target.index !== undefined) {
      const bit = this.evalExpr(target.index, readEnv) - (this.compiled.signals.get(target.name)?.lsb ?? 0);
      const curr = writeEnv.get(target.name) ?? 0;
      const next = (val & 1) !== 0 ? curr | (1 << bit) : curr & ~(1 << bit);
      writeEnv.set(target.name, next & mask);
    } else if (target.msb !== undefined && target.lsb !== undefined) {
      const sigLsb = this.compiled.signals.get(target.name)?.lsb ?? 0;
      const shift = Math.max(0, target.lsb - sigLsb);
      const w = Math.max(1, target.msb - target.lsb + 1);
      const sliceMask = ((1 << w) - 1) << shift;
      const curr = writeEnv.get(target.name) ?? 0;
      const next = (curr & ~sliceMask) | ((val << shift) & sliceMask);
      writeEnv.set(target.name, next & mask);
    } else {
      writeEnv.set(target.name, val & mask);
      if (writeEnv === this.state) {
        this.zState.set(target.name, zMask & mask);
      }
    }
  }

  private execStmt(
    stmt: StmtNode,
    readEnv: Map<string, number>,
    blockingEnv: Map<string, number>,
    nonBlockingWrites: Array<{ target: LValue; val: number }>,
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
        if (this.evalExpr(stmt.cond, blockingEnv) !== 0) {
          this.execStmt(stmt.thenBranch, readEnv, blockingEnv, nonBlockingWrites);
        } else if (stmt.elseBranch) {
          this.execStmt(stmt.elseBranch, readEnv, blockingEnv, nonBlockingWrites);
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
        const prevZ = this.zState.get(name) ?? 0;
        if (decl.width === 1) {
          const lv = inputs[name] ?? inputs[`${name}[${decl.lsb}]`];
          if (lv !== undefined && (decl.direction === 'input' || ((prevZ & 1) === 1))) {
            this.state.set(name, lv === '1' ? 1 : 0);
          }
        } else {
          let val = this.state.get(name) ?? 0;
          for (let b = decl.lsb; b <= decl.msb; b++) {
            const bitPos = b - decl.lsb;
            const lv = inputs[`${name}${b}`] ?? inputs[`${name}[${b}]`];
            if (lv !== undefined && (decl.direction === 'input' || (((prevZ >>> bitPos) & 1) === 1))) {
              if (lv === '1') val |= 1 << bitPos;
              else val &= ~(1 << bitPos);
            }
          }
          this.state.set(name, val);
        }
      }
    }

    // Evaluate sequential always @(posedge/negedge ...) blocks if an edge occurred
    const nextRegWrites: Array<{ target: LValue; val: number }> = [];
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
        this.applyWrite(a.target, val, this.state, this.state, zMask);
        if ((this.state.get(a.target.name) ?? 0) !== prev || (this.zState.get(a.target.name) ?? 0) !== prevZ) {
          changed = true;
        }
      }
      for (const ab of this.compiled.alwaysBlocks) {
        if (ab.sensitivity !== 'comb') continue;
        const blockingEnv = new Map(this.state);
        const nb: Array<{ target: LValue; val: number }> = [];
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
      const val = this.state.get(name) ?? 0;
      const zMask = this.zState.get(name) ?? 0;
      if (decl.width === 1 && decl.lsb === 0 && decl.msb === 0) {
        const bitVal: LogicValue = (zMask & 1) === 1 ? 'Z' : (val & 1) === 1 ? '1' : '0';
        outPins[name] = bitVal;
        outPins[`${name}[0]`] = bitVal;
      } else {
        for (let b = decl.lsb; b <= decl.msb; b++) {
          const offset = b - decl.lsb;
          const isZ = ((zMask >>> offset) & 1) === 1;
          const bit = (val >>> offset) & 1;
          const bitVal: LogicValue = isZ ? 'Z' : bit === 1 ? '1' : '0';
          outPins[`${name}${b}`] = bitVal;
          outPins[`${name}[${b}]`] = bitVal;
        }
      }
    }
    return outPins;
  }
}
