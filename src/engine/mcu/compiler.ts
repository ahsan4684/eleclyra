import type { BoardCompileEnv } from '../boardPinouts.ts';

export interface CompileError {
  line: number;
  col: number;
  message: string;
}

export interface CompileResult {
  ok: boolean;
  assembly: string;
  errors: CompileError[];
}

interface Token {
  kind: 'ident' | 'num' | 'str' | 'char' | 'sym' | 'eof';
  text: string;
  line: number;
  col: number;
}

class CompileSyntaxError extends Error {
  public readonly line: number;
  public readonly col: number;
  constructor(line: number, col: number, message: string) {
    super(message);
    this.line = line;
    this.col = col;
  }
}

const MULTI_OPS = [
  '<<=', '>>=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
  '<<', '>>', '<=', '>=', '==', '!=', '&&', '||', '++', '--',
];

const BUILTIN_MACROS: Record<string, string> = {
  HIGH: '1',
  LOW: '0',
  INPUT: '0',
  OUTPUT: '1',
  INPUT_PULLUP: '2',
  LED_BUILTIN: '13',
  A0: '14',
  A1: '15',
  A2: '16',
  A3: '17',
  A4: '18',
  A5: '19',
  true: '1',
  false: '0',
};

function preprocess(source: string, board?: BoardCompileEnv): string {
  const macros = new Map<string, string>(Object.entries({ ...BUILTIN_MACROS, ...(board?.macros ?? {}) }));
  const lines = source.split(/\r?\n/);
  const outLines: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('#define')) {
      const m = trimmed.match(/^#define\s+([a-zA-Z_][a-zA-Z0-9_]*)\s+(.+)$/);
      if (m) {
        let val = m[2]!.replace(/\/\/.*$/, '').trim();
        // Expand chained macro references on the RHS (e.g. #define POT_PIN A0)
        val = val.replace(/\b[a-zA-Z_][a-zA-Z0-9_]*\b/g, (tok) => macros.get(tok) ?? tok);
        macros.set(m[1]!, val);
      }
      outLines.push('');
      continue;
    }
    if (trimmed.startsWith('#include') || trimmed.startsWith('#pragma')) {
      outLines.push('');
      continue;
    }
    // Substitute macro identifiers outside strings/comments
    let res = '';
    let i = 0;
    let inStr = false;
    while (i < rawLine.length) {
      const ch = rawLine[i]!;
      if (ch === '"' && rawLine[i - 1] !== '\\') {
        inStr = !inStr;
        res += ch;
        i++;
      } else if (!inStr && ch === '/' && rawLine[i + 1] === '/') {
        res += rawLine.slice(i);
        break;
      } else if (!inStr && /[a-zA-Z_]/.test(ch)) {
        let j = i;
        while (j < rawLine.length && /[a-zA-Z0-9_]/.test(rawLine[j]!)) j++;
        const word = rawLine.slice(i, j);
        res += macros.get(word) ?? word;
        i = j;
      } else {
        res += ch;
        i++;
      }
    }
    // GPIO numbers above 31 are carried on other bits of the 32-bit port (see boardPinouts)
    if (board && Object.keys(board.aliases).length > 0) {
      res = res.replace(
        /\b(pinMode|digitalWrite|digitalRead|analogRead|analogWrite)(\s*\(\s*)(\d+)(?=\s*[,)])/g,
        (all, fn: string, open: string, pin: string) => (board.aliases[pin] ? `${fn}${open}${board.aliases[pin]}` : all),
      );
    }
    outLines.push(res);
  }
  return outLines.join('\n');
}

function tokenize(src: string): Token[] {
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

    if (ch === '"') {
      let text = '"';
      advance();
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\' && i + 1 < src.length) {
          text += src[i]! + src[i + 1]!;
          advance(2);
        } else {
          text += src[i]!;
          advance();
        }
      }
      if (i < src.length) {
        text += '"';
        advance();
      }
      tokens.push({ kind: 'str', text, line: tokLine, col: tokCol });
      continue;
    }

    if (ch === "'") {
      let text = "'";
      advance();
      while (i < src.length && src[i] !== "'") {
        if (src[i] === '\\' && i + 1 < src.length) {
          text += src[i]! + src[i + 1]!;
          advance(2);
        } else {
          text += src[i]!;
          advance();
        }
      }
      if (i < src.length) {
        text += "'";
        advance();
      }
      tokens.push({ kind: 'char', text, line: tokLine, col: tokCol });
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let text = '';
      while (i < src.length && /[0-9a-fA-FxXbBuUlL]/.test(src[i]!)) {
        text += src[i]!;
        advance();
      }
      tokens.push({ kind: 'num', text, line: tokLine, col: tokCol });
      continue;
    }

    if (/[a-zA-Z_]/.test(ch)) {
      let text = '';
      while (i < src.length && /[a-zA-Z0-9_]/.test(src[i]!)) {
        text += src[i]!;
        advance();
      }
      tokens.push({ kind: 'ident', text, line: tokLine, col: tokCol });
      continue;
    }

    let matched = false;
    for (const op of MULTI_OPS) {
      if (src.startsWith(op, i)) {
        tokens.push({ kind: 'sym', text: op, line: tokLine, col: tokCol });
        advance(op.length);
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

function parseIntLiteral(text: string): number {
  const clean = text.replace(/[uUlL]+$/g, '');
  if (/^0x/i.test(clean)) return Number.parseInt(clean, 16) | 0;
  if (/^0b/i.test(clean)) return Number.parseInt(clean.slice(2), 2) | 0;
  return Number.parseInt(clean, 10) | 0;
}

function parseCharLiteral(text: string): number {
  const inner = text.slice(1, -1);
  if (inner.startsWith('\\')) {
    const ch = inner[1];
    if (ch === 'n') return 10;
    if (ch === 'r') return 13;
    if (ch === 't') return 9;
    if (ch === '0') return 0;
    return inner.charCodeAt(1) & 0xff;
  }
  return inner.charCodeAt(0) & 0xff;
}

const TYPE_KEYWORDS = new Set([
  'void',
  'int',
  'long',
  'short',
  'char',
  'bool',
  'uint32_t',
  'int32_t',
  'uint8_t',
  'int8_t',
  'uint16_t',
  'int16_t',
  'size_t',
  'byte',
]);

type Expr =
  | { kind: 'num'; value: number }
  | { kind: 'str'; label: string; raw: string }
  | { kind: 'var'; name: string }
  | { kind: 'index'; name: string; index: Expr }
  | { kind: 'call'; name: string; args: Expr[]; line: number; col: number }
  | { kind: 'unary'; op: string; arg: Expr; postfix?: boolean }
  | { kind: 'assign'; op: string; target: { name: string; index?: Expr }; value: Expr }
  | { kind: 'binary'; op: string; left: Expr; right: Expr }
  | { kind: 'ternary'; cond: Expr; thenExpr: Expr; elseExpr: Expr };

type Stmt =
  | { kind: 'block'; stmts: Stmt[] }
  | { kind: 'varDecl'; name: string; size?: number; init?: Expr; initList?: Expr[] }
  | { kind: 'expr'; expr: Expr }
  | { kind: 'if'; cond: Expr; thenBranch: Stmt; elseBranch: Stmt | null }
  | { kind: 'while'; cond: Expr; body: Stmt }
  | { kind: 'for'; init: Stmt | null; cond: Expr | null; step: Expr | null; body: Stmt }
  | { kind: 'return'; value: Expr | null }
  | { kind: 'break' }
  | { kind: 'continue' };

interface GlobalDecl {
  name: string;
  isArray: boolean;
  size: number;
  /** Numbers, or the label of a string literal (emitted as that string's address). */
  initValues: Array<number | string>;
}

interface FuncDecl {
  name: string;
  params: string[];
  body: Stmt;
}

class CParser {
  private pos = 0;
  private tokens: Token[];
  public globals: GlobalDecl[] = [];
  public functions: FuncDecl[] = [];
  public stringLiterals: Array<{ label: string; raw: string }> = [];
  private strCounter = 0;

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
      throw new CompileSyntaxError(t.line, t.col, `Expected '${text}', got '${t.text || 'EOF'}'`);
    }
    return this.next();
  }

  private expectIdent(): Token {
    const t = this.peek();
    if (t.kind !== 'ident') {
      throw new CompileSyntaxError(t.line, t.col, `Expected identifier, got '${t.text || 'EOF'}'`);
    }
    return this.next();
  }

  private isTypeStart(): boolean {
    const t = this.peek().text;
    return t === 'const' || t === 'unsigned' || t === 'signed' || t === 'static' || TYPE_KEYWORDS.has(t);
  }

  /** Names declared as `char *` (a string) and as arrays of `char *`, so Serial.print can print text. */
  public charPtrVars = new Set<string>();
  public charPtrArrays = new Set<string>();

  /** Returns true when the type is a pointer to char (`const char *`). Pointers are plain 32-bit words in the code generator. */
  private parseType(): boolean {
    while (
      this.peek().text === 'const' ||
      this.peek().text === 'unsigned' ||
      this.peek().text === 'signed' ||
      this.peek().text === 'static'
    ) {
      this.next();
    }
    const isChar = this.peek().text === 'char';
    if (TYPE_KEYWORDS.has(this.peek().text)) {
      this.next();
    }
    let ptr = false;
    while (this.match('*')) {
      ptr = true;
    }
    return isChar && ptr;
  }

  parseProgram(): void {
    while (this.peek().kind !== 'eof') {
      if (!this.isTypeStart()) {
        const t = this.peek();
        throw new CompileSyntaxError(t.line, t.col, `Expected declaration, got '${t.text}'`);
      }
      const topCharPtr = this.parseType();
      const nameTok = this.expectIdent();

      if (this.match('(')) {
        // Function declaration
        const params: string[] = [];
        if (!this.match(')')) {
          while (this.peek().kind !== 'eof') {
            if (this.peek().text === 'void' && this.peek(1).text === ')') {
              this.next();
              this.expect(')');
              break;
            }
            const paramCharPtr = this.parseType();
            const pName = this.expectIdent().text;
            if (this.match('[')) {
              if (this.peek().kind === 'num') this.next();
              this.expect(']');
            } else if (paramCharPtr) {
              this.charPtrVars.add(pName);
            }
            params.push(pName);
            if (this.match(',')) continue;
            this.expect(')');
            break;
          }
        }
        if (this.match(';')) {
          // Forward declaration
          continue;
        }
        const body = this.parseBlock();
        this.functions.push({ name: nameTok.text, params, body });
      } else {
        // Global variable or array
        let isArray = false;
        let size = 1;
        if (this.match('[')) {
          isArray = true;
          if (this.peek().kind === 'num') {
            size = Math.max(1, parseIntLiteral(this.next().text));
          }
          this.expect(']');
        }
        if (topCharPtr) (isArray ? this.charPtrArrays : this.charPtrVars).add(nameTok.text);
        const initValues: Array<number | string> = [];
        if (this.match('=')) {
          if (this.match('{')) {
            while (this.peek().kind !== 'eof' && this.peek().text !== '}') {
              if (this.peek().kind === 'str') {
                initValues.push(this.internString(this.next().text));
                if (!this.match(',')) break;
                continue;
              }
              const neg = this.match('-');
              const nt = this.next();
              if (nt.kind !== 'num') {
                throw new CompileSyntaxError(nt.line, nt.col, 'Expected constant initializer in global array');
              }
              const v = parseIntLiteral(nt.text);
              initValues.push(neg ? -v : v);
              if (!this.match(',')) break;
            }
            this.expect('}');
            if (size < initValues.length) size = initValues.length;
          } else if (this.peek().kind === 'str') {
            initValues.push(this.internString(this.next().text));
          } else {
            const neg = this.match('-');
            const nt = this.next();
            if (nt.kind !== 'num') {
              throw new CompileSyntaxError(nt.line, nt.col, 'Expected constant initializer for global variable');
            }
            const v = parseIntLiteral(nt.text);
            initValues.push(neg ? -v : v);
          }
        }
        this.expect(';');
        this.globals.push({ name: nameTok.text, isArray, size, initValues });
      }
    }
  }

  private parseBlock(): Stmt {
    this.expect('{');
    const stmts: Stmt[] = [];
    while (this.peek().kind !== 'eof' && this.peek().text !== '}') {
      stmts.push(this.parseStmt());
    }
    this.expect('}');
    return { kind: 'block', stmts };
  }

  private parseStmt(): Stmt {
    const t = this.peek();
    if (t.text === '{') return this.parseBlock();
    if (t.text === ';') {
      this.next();
      return { kind: 'block', stmts: [] };
    }
    if (t.text === 'if') {
      this.next();
      this.expect('(');
      const cond = this.parseExpr();
      this.expect(')');
      const thenBranch = this.parseStmt();
      const elseBranch = this.match('else') ? this.parseStmt() : null;
      return { kind: 'if', cond, thenBranch, elseBranch };
    }
    if (t.text === 'while') {
      this.next();
      this.expect('(');
      const cond = this.parseExpr();
      this.expect(')');
      const body = this.parseStmt();
      return { kind: 'while', cond, body };
    }
    if (t.text === 'for') {
      this.next();
      this.expect('(');
      let init: Stmt | null = null;
      if (!this.match(';')) {
        if (this.isTypeStart()) {
          init = this.parseLocalVarDecl();
        } else {
          const e = this.parseExpr();
          this.expect(';');
          init = { kind: 'expr', expr: e };
        }
      }
      let cond: Expr | null = null;
      if (!this.match(';')) {
        cond = this.parseExpr();
        this.expect(';');
      }
      let step: Expr | null = null;
      if (!this.match(')')) {
        step = this.parseExpr();
        this.expect(')');
      }
      const body = this.parseStmt();
      return { kind: 'for', init, cond, step, body };
    }
    if (t.text === 'return') {
      this.next();
      let value: Expr | null = null;
      if (!this.match(';')) {
        value = this.parseExpr();
        this.expect(';');
      }
      return { kind: 'return', value };
    }
    if (t.text === 'break') {
      this.next();
      this.expect(';');
      return { kind: 'break' };
    }
    if (t.text === 'continue') {
      this.next();
      this.expect(';');
      return { kind: 'continue' };
    }
    if (this.isTypeStart()) {
      return this.parseLocalVarDecl();
    }
    const expr = this.parseExpr();
    this.expect(';');
    return { kind: 'expr', expr };
  }

  private internString(raw: string): string {
    const label = `_str_${this.strCounter++}`;
    this.stringLiterals.push({ label, raw });
    return label;
  }

  private parseLocalVarDecl(): Stmt {
    const charPtr = this.parseType();
    const stmts: Stmt[] = [];
    while (true) {
      const nameTok = this.expectIdent();
      let size: number | undefined;
      if (this.match('[')) {
        if (charPtr) this.charPtrArrays.add(nameTok.text);
        size = 1;
        if (this.peek().kind === 'num') {
          size = Math.max(1, parseIntLiteral(this.next().text));
        }
        this.expect(']');
      }
      if (charPtr && size === undefined) this.charPtrVars.add(nameTok.text);
      let init: Expr | undefined;
      let initList: Expr[] | undefined;
      if (this.match('=')) {
        if (this.match('{')) {
          initList = [];
          while (this.peek().kind !== 'eof' && this.peek().text !== '}') {
            initList.push(this.parseExpr());
            if (!this.match(',')) break;
          }
          this.expect('}');
          if (size !== undefined && size < initList.length) size = initList.length;
        } else {
          init = this.parseExpr();
        }
      }
      stmts.push({ kind: 'varDecl', name: nameTok.text, size, init, initList });
      if (!this.match(',')) break;
    }
    this.expect(';');
    return stmts.length === 1 ? stmts[0]! : { kind: 'block', stmts };
  }

  private parseExpr(): Expr {
    return this.parseAssign();
  }

  private parseAssign(): Expr {
    const left = this.parseTernary();
    const op = this.peek().text;
    if (
      op === '=' ||
      op === '+=' ||
      op === '-=' ||
      op === '*=' ||
      op === '/=' ||
      op === '%=' ||
      op === '&=' ||
      op === '|=' ||
      op === '^=' ||
      op === '<<=' ||
      op === '>>='
    ) {
      const tok = this.next();
      const val = this.parseAssign();
      if (left.kind === 'var') {
        return { kind: 'assign', op, target: { name: left.name }, value: val };
      }
      if (left.kind === 'index') {
        return { kind: 'assign', op, target: { name: left.name, index: left.index }, value: val };
      }
      throw new CompileSyntaxError(tok.line, tok.col, 'Invalid assignment target');
    }
    return left;
  }

  private parseTernary(): Expr {
    const cond = this.parseLogOr();
    if (this.match('?')) {
      const thenExpr = this.parseExpr();
      this.expect(':');
      const elseExpr = this.parseTernary();
      return { kind: 'ternary', cond, thenExpr, elseExpr };
    }
    return cond;
  }

  private parseLogOr(): Expr {
    let left = this.parseLogAnd();
    while (this.match('||')) {
      left = { kind: 'binary', op: '||', left, right: this.parseLogAnd() };
    }
    return left;
  }

  private parseLogAnd(): Expr {
    let left = this.parseBitOr();
    while (this.match('&&')) {
      left = { kind: 'binary', op: '&&', left, right: this.parseBitOr() };
    }
    return left;
  }

  private parseBitOr(): Expr {
    let left = this.parseBitXor();
    while (this.match('|')) {
      left = { kind: 'binary', op: '|', left, right: this.parseBitXor() };
    }
    return left;
  }

  private parseBitXor(): Expr {
    let left = this.parseBitAnd();
    while (this.match('^')) {
      left = { kind: 'binary', op: '^', left, right: this.parseBitAnd() };
    }
    return left;
  }

  private parseBitAnd(): Expr {
    let left = this.parseEquality();
    while (this.match('&')) {
      left = { kind: 'binary', op: '&', left, right: this.parseEquality() };
    }
    return left;
  }

  private parseEquality(): Expr {
    let left = this.parseRel();
    while (this.peek().text === '==' || this.peek().text === '!=') {
      const op = this.next().text;
      left = { kind: 'binary', op, left, right: this.parseRel() };
    }
    return left;
  }

  private parseRel(): Expr {
    let left = this.parseShift();
    while (
      this.peek().text === '<' ||
      this.peek().text === '<=' ||
      this.peek().text === '>' ||
      this.peek().text === '>='
    ) {
      const op = this.next().text;
      left = { kind: 'binary', op, left, right: this.parseShift() };
    }
    return left;
  }

  private parseShift(): Expr {
    let left = this.parseAdd();
    while (this.peek().text === '<<' || this.peek().text === '>>') {
      const op = this.next().text;
      left = { kind: 'binary', op, left, right: this.parseAdd() };
    }
    return left;
  }

  private parseAdd(): Expr {
    let left = this.parseMul();
    while (this.peek().text === '+' || this.peek().text === '-') {
      const op = this.next().text;
      left = { kind: 'binary', op, left, right: this.parseMul() };
    }
    return left;
  }

  private parseMul(): Expr {
    let left = this.parseUnary();
    while (this.peek().text === '*' || this.peek().text === '/' || this.peek().text === '%') {
      const op = this.next().text;
      left = { kind: 'binary', op, left, right: this.parseUnary() };
    }
    return left;
  }

  /** `(type)` at the cursor? (a parenthesised type name starts a cast; anything else is a normal expression) */
  private atCast(): boolean {
    if (this.peek().text !== '(') return false;
    let i = 1;
    while (['const', 'unsigned', 'signed', 'volatile'].includes(this.peek(i).text)) i++;
    if (!TYPE_KEYWORDS.has(this.peek(i).text)) return false;
    i++;
    while (this.peek(i).text === '*') i++;
    return this.peek(i).text === ')';
  }

  /** Parses `(type)` and applies the conversion for the 32-bit word model: narrow integer types wrap or sign-extend */
  private parseCastOf(operand: () => Expr): Expr {
    this.expect('(');
    const words: string[] = [];
    let pointer = false;
    while (this.peek().text !== ')' && this.peek().kind !== 'eof') {
      const w = this.next().text;
      if (w === '*') pointer = true;
      else words.push(w);
    }
    this.expect(')');
    const value = operand();
    if (pointer) return value;
    const unsigned = words.includes('unsigned');
    const base = words.find((w) => TYPE_KEYWORDS.has(w)) ?? 'int';
    const mask = (bits: number): Expr => ({ kind: 'binary', op: '&', left: value, right: { kind: 'num', value: 2 ** bits - 1 } });
    const signExtend = (bits: number): Expr => ({
      kind: 'binary',
      op: '>>',
      left: { kind: 'binary', op: '<<', left: value, right: { kind: 'num', value: 32 - bits } },
      right: { kind: 'num', value: 32 - bits },
    });
    switch (base) {
      case 'uint8_t':
      case 'byte':
        return mask(8);
      case 'char': // plain char is an unsigned byte on ESP32 and RISC-V
        return mask(8);
      case 'int8_t':
        return signExtend(8);
      case 'uint16_t':
        return mask(16);
      case 'int16_t':
        return signExtend(16);
      case 'short':
        return unsigned ? mask(16) : signExtend(16);
      case 'bool':
        return { kind: 'binary', op: '!=', left: value, right: { kind: 'num', value: 0 } };
      default:
        return value;
    }
  }

  private parseUnary(): Expr {
    if (this.atCast()) return this.parseCastOf(() => this.parseUnary());
    const t = this.peek().text;
    if (t === '-' || t === '!' || t === '~' || t === '++' || t === '--' || t === '+') {
      this.next();
      const arg = this.parseUnary();
      if (t === '+') return arg;
      return { kind: 'unary', op: t, arg, postfix: false };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expr {
    let expr = this.parsePrimary();
    while (true) {
      if (this.peek().text === '++' || this.peek().text === '--') {
        const op = this.next().text;
        expr = { kind: 'unary', op, arg: expr, postfix: true };
      } else {
        break;
      }
    }
    return expr;
  }

  private parsePrimary(): Expr {
    const t = this.peek();
    if (t.kind === 'num') {
      this.next();
      return { kind: 'num', value: parseIntLiteral(t.text) };
    }
    if (t.kind === 'char') {
      this.next();
      return { kind: 'num', value: parseCharLiteral(t.text) };
    }
    if (t.kind === 'str') {
      this.next();
      const label = `_str_${this.strCounter++}`;
      this.stringLiterals.push({ label, raw: t.text });
      return { kind: 'str', label, raw: t.text };
    }
    if (this.match('(')) {
      const e = this.parseExpr();
      this.expect(')');
      return e;
    }
    if (t.kind === 'ident') {
      this.next();
      let name = t.text;
      // Handle Serial.begin / Serial.print / Serial.println
      if (name === 'Serial' && this.match('.')) {
        const method = this.expectIdent().text;
        name = `Serial.${method}`;
      }
      if (this.match('(')) {
        const args: Expr[] = [];
        if (!this.match(')')) {
          while (this.peek().kind !== 'eof') {
            args.push(this.parseExpr());
            if (!this.match(',')) break;
          }
          this.expect(')');
        }
        return { kind: 'call', name, args, line: t.line, col: t.col };
      }
      if (this.match('[')) {
        const index = this.parseExpr();
        this.expect(']');
        return { kind: 'index', name, index };
      }
      return { kind: 'var', name };
    }
    throw new CompileSyntaxError(t.line, t.col, `Unexpected token '${t.text || 'EOF'}'`);
  }
}

class CodeGenerator {
  private lines: string[] = [];
  private labelCounter = 0;
  private globalMap = new Map<string, GlobalDecl>();
  private funcSet = new Set<string>();
  private loopStack: Array<{ breakLbl: string; contLbl: string }> = [];
  private charPtrVars = new Set<string>();
  private charPtrArrays = new Set<string>();

  private newLabel(prefix: string): string {
    return `_L_${prefix}_${this.labelCounter++}`;
  }

  private emit(inst: string): void {
    this.lines.push(inst);
  }

  generate(program: CParser): string {
    this.charPtrVars = program.charPtrVars;
    this.charPtrArrays = program.charPtrArrays;
    for (const g of program.globals) this.globalMap.set(g.name, g);
    for (const f of program.functions) this.funcSet.add(f.name);

    this.emit('.text');
    this.emit('_start:');
    if (this.funcSet.has('setup')) {
      this.emit('  call fn_setup');
    }
    if (this.funcSet.has('loop')) {
      this.emit('_main_loop:');
      this.emit('  call fn_loop');
      this.emit('  j _main_loop');
    } else if (this.funcSet.has('main')) {
      this.emit('  call fn_main');
      this.emit('  ebreak');
    } else {
      this.emit('  ebreak');
    }

    for (const fn of program.functions) {
      this.genFunction(fn);
    }

    this.emitRuntimeLibrary();

    // Emit global data & rodata strings
    this.emit('.data');
    this.emit('.align 2');
    for (const g of program.globals) {
      this.emit(`_g_${g.name}:`);
      const words: string[] = [];
      for (let i = 0; i < g.size; i++) {
        words.push(String(g.initValues[i] ?? 0));
      }
      this.emit(`  .word ${words.join(', ')}`);
    }
    for (const s of program.stringLiterals) {
      this.emit(`${s.label}:`);
      this.emit(`  .asciz ${s.raw}`);
    }

    return this.lines.join('\n');
  }

  private collectLocals(stmt: Stmt, offsets: Map<string, { offset: number; size: number }>, nextOff: { val: number }): void {
    switch (stmt.kind) {
      case 'block':
        stmt.stmts.forEach((s) => this.collectLocals(s, offsets, nextOff));
        break;
      case 'varDecl': {
        const words = stmt.size ?? 1;
        nextOff.val -= words * 4;
        offsets.set(stmt.name, { offset: nextOff.val, size: words });
        break;
      }
      case 'if':
        this.collectLocals(stmt.thenBranch, offsets, nextOff);
        if (stmt.elseBranch) this.collectLocals(stmt.elseBranch, offsets, nextOff);
        break;
      case 'while':
        this.collectLocals(stmt.body, offsets, nextOff);
        break;
      case 'for':
        if (stmt.init) this.collectLocals(stmt.init, offsets, nextOff);
        this.collectLocals(stmt.body, offsets, nextOff);
        break;
    }
  }

  private genFunction(fn: FuncDecl): void {
    const locals = new Map<string, { offset: number; size: number }>();
    const nextOff = { val: -8 }; // -4(s0)=ra, -8(s0)=saved s0

    for (const p of fn.params) {
      nextOff.val -= 4;
      locals.set(p, { offset: nextOff.val, size: 1 });
    }
    this.collectLocals(fn.body, locals, nextOff);

    const neededBytes = -nextOff.val + 8;
    const frameSize = Math.ceil(neededBytes / 16) * 16;
    const epilogueLabel = this.newLabel(`ret_${fn.name}`);

    this.emit(`fn_${fn.name}:`);
    this.emit(`  addi sp, sp, -${frameSize}`);
    this.emit(`  sw ra, ${frameSize - 4}(sp)`);
    this.emit(`  sw s0, ${frameSize - 8}(sp)`);
    this.emit(`  addi s0, sp, ${frameSize}`);

    // Copy a0..a7 params into stack slots
    for (let i = 0; i < Math.min(8, fn.params.length); i++) {
      const slot = locals.get(fn.params[i]!)!;
      this.emit(`  sw a${i}, ${slot.offset}(s0)`);
    }

    this.genStmt(fn.body, locals, epilogueLabel);

    this.emit(`${epilogueLabel}:`);
    this.emit('  lw ra, -4(s0)');
    this.emit('  lw t0, -8(s0)');
    this.emit('  mv sp, s0');
    this.emit('  mv s0, t0');
    this.emit('  ret');
  }

  private genStmt(
    stmt: Stmt,
    locals: Map<string, { offset: number; size: number }>,
    epilogueLabel: string,
  ): void {
    switch (stmt.kind) {
      case 'block':
        for (const s of stmt.stmts) this.genStmt(s, locals, epilogueLabel);
        break;

      case 'varDecl': {
        const slot = locals.get(stmt.name)!;
        if (stmt.init) {
          this.genExpr(stmt.init, locals);
          this.emit(`  sw a0, ${slot.offset}(s0)`);
        } else if (stmt.initList) {
          for (let i = 0; i < stmt.initList.length; i++) {
            this.genExpr(stmt.initList[i]!, locals);
            this.emit(`  sw a0, ${slot.offset + i * 4}(s0)`);
          }
        }
        break;
      }

      case 'expr':
        this.genExpr(stmt.expr, locals);
        break;

      case 'if': {
        const elseLbl = this.newLabel('else');
        const endLbl = this.newLabel('endif');
        this.genExpr(stmt.cond, locals);
        this.emit(`  beqz a0, ${stmt.elseBranch ? elseLbl : endLbl}`);
        this.genStmt(stmt.thenBranch, locals, epilogueLabel);
        if (stmt.elseBranch) {
          this.emit(`  j ${endLbl}`);
          this.emit(`${elseLbl}:`);
          this.genStmt(stmt.elseBranch, locals, epilogueLabel);
        }
        this.emit(`${endLbl}:`);
        break;
      }

      case 'while': {
        const startLbl = this.newLabel('while');
        const endLbl = this.newLabel('endwhile');
        this.loopStack.push({ breakLbl: endLbl, contLbl: startLbl });
        this.emit(`${startLbl}:`);
        this.genExpr(stmt.cond, locals);
        this.emit(`  beqz a0, ${endLbl}`);
        this.genStmt(stmt.body, locals, epilogueLabel);
        this.emit(`  j ${startLbl}`);
        this.emit(`${endLbl}:`);
        this.loopStack.pop();
        break;
      }

      case 'for': {
        const condLbl = this.newLabel('for_cond');
        const stepLbl = this.newLabel('for_step');
        const endLbl = this.newLabel('for_end');
        if (stmt.init) this.genStmt(stmt.init, locals, epilogueLabel);
        this.loopStack.push({ breakLbl: endLbl, contLbl: stepLbl });
        this.emit(`${condLbl}:`);
        if (stmt.cond) {
          this.genExpr(stmt.cond, locals);
          this.emit(`  beqz a0, ${endLbl}`);
        }
        this.genStmt(stmt.body, locals, epilogueLabel);
        this.emit(`${stepLbl}:`);
        if (stmt.step) this.genExpr(stmt.step, locals);
        this.emit(`  j ${condLbl}`);
        this.emit(`${endLbl}:`);
        this.loopStack.pop();
        break;
      }

      case 'return':
        if (stmt.value) this.genExpr(stmt.value, locals);
        this.emit(`  j ${epilogueLabel}`);
        break;

      case 'break':
        if (this.loopStack.length > 0) {
          this.emit(`  j ${this.loopStack[this.loopStack.length - 1]!.breakLbl}`);
        }
        break;

      case 'continue':
        if (this.loopStack.length > 0) {
          this.emit(`  j ${this.loopStack[this.loopStack.length - 1]!.contLbl}`);
        }
        break;
    }
  }

  private emitLoadAddress(name: string, reg: string, locals: Map<string, { offset: number; size: number }>): void {
    const loc = locals.get(name);
    if (loc) {
      this.emit(`  addi ${reg}, s0, ${loc.offset}`);
      return;
    }
    if (this.globalMap.has(name)) {
      this.emit(`  la ${reg}, _g_${name}`);
      return;
    }
    throw new CompileSyntaxError(1, 1, `Undeclared variable '${name}'`);
  }

  private genExpr(expr: Expr, locals: Map<string, { offset: number; size: number }>): void {
    switch (expr.kind) {
      case 'num':
        this.emit(`  li a0, ${expr.value}`);
        break;

      case 'str':
        this.emit(`  la a0, ${expr.label}`);
        break;

      case 'var': {
        const loc = locals.get(expr.name);
        if (loc) {
          this.emit(`  lw a0, ${loc.offset}(s0)`);
        } else if (this.globalMap.has(expr.name)) {
          this.emit(`  la t0, _g_${expr.name}`);
          this.emit('  lw a0, 0(t0)');
        } else {
          throw new CompileSyntaxError(1, 1, `Undeclared variable '${expr.name}'`);
        }
        break;
      }

      case 'index': {
        this.genExpr(expr.index, locals);
        this.emit('  slli t1, a0, 2');
        this.emitLoadAddress(expr.name, 't0', locals);
        this.emit('  add t0, t0, t1');
        this.emit('  lw a0, 0(t0)');
        break;
      }

      case 'unary': {
        if (expr.op === '++' || expr.op === '--') {
          const delta = expr.op === '++' ? 1 : -1;
          if (expr.arg.kind !== 'var' && expr.arg.kind !== 'index') {
            throw new CompileSyntaxError(1, 1, `Invalid target for '${expr.op}'`);
          }
          if (expr.arg.kind === 'var') {
            this.emitLoadAddress(expr.arg.name, 't0', locals);
          } else {
            this.genExpr(expr.arg.index, locals);
            this.emit('  slli t1, a0, 2');
            this.emitLoadAddress(expr.arg.name, 't0', locals);
            this.emit('  add t0, t0, t1');
          }
          this.emit('  lw t1, 0(t0)');
          this.emit(`  addi t2, t1, ${delta}`);
          this.emit('  sw t2, 0(t0)');
          this.emit(`  mv a0, ${expr.postfix ? 't1' : 't2'}`);
          break;
        }
        this.genExpr(expr.arg, locals);
        if (expr.op === '-') this.emit('  neg a0, a0');
        else if (expr.op === '~') this.emit('  not a0, a0');
        else if (expr.op === '!') this.emit('  seqz a0, a0');
        break;
      }

      case 'assign': {
        // Compute target address on stack if indexed, else direct
        if (expr.target.index) {
          this.genExpr(expr.target.index, locals);
          this.emit('  slli a0, a0, 2');
          this.emitLoadAddress(expr.target.name, 't0', locals);
          this.emit('  add a0, t0, a0');
          this.emit('  addi sp, sp, -4');
          this.emit('  sw a0, 0(sp)');
          this.genExpr(expr.value, locals);
          this.emit('  lw t0, 0(sp)');
          this.emit('  addi sp, sp, 4');
        } else {
          this.genExpr(expr.value, locals);
          this.emitLoadAddress(expr.target.name, 't0', locals);
        }

        if (expr.op === '=') {
          this.emit('  sw a0, 0(t0)');
        } else {
          this.emit('  lw t1, 0(t0)');
          const opMap: Record<string, string> = {
            '+=': 'add',
            '-=': 'sub',
            '*=': 'mul',
            '/=': 'div',
            '%=': 'rem',
            '&=': 'and',
            '|=': 'or',
            '^=': 'xor',
            '<<=': 'sll',
            '>>=': 'sra',
          };
          const inst = opMap[expr.op]!;
          this.emit(`  ${inst} a0, t1, a0`);
          this.emit('  sw a0, 0(t0)');
        }
        break;
      }

      case 'binary': {
        if (expr.op === '&&') {
          const falseLbl = this.newLabel('and_f');
          const endLbl = this.newLabel('and_e');
          this.genExpr(expr.left, locals);
          this.emit(`  beqz a0, ${falseLbl}`);
          this.genExpr(expr.right, locals);
          this.emit('  snez a0, a0');
          this.emit(`  j ${endLbl}`);
          this.emit(`${falseLbl}:`);
          this.emit('  li a0, 0');
          this.emit(`${endLbl}:`);
          break;
        }
        if (expr.op === '||') {
          const trueLbl = this.newLabel('or_t');
          const endLbl = this.newLabel('or_e');
          this.genExpr(expr.left, locals);
          this.emit(`  bnez a0, ${trueLbl}`);
          this.genExpr(expr.right, locals);
          this.emit('  snez a0, a0');
          this.emit(`  j ${endLbl}`);
          this.emit(`${trueLbl}:`);
          this.emit('  li a0, 1');
          this.emit(`${endLbl}:`);
          break;
        }

        this.genExpr(expr.left, locals);
        this.emit('  addi sp, sp, -4');
        this.emit('  sw a0, 0(sp)');
        this.genExpr(expr.right, locals);
        this.emit('  lw t0, 0(sp)');
        this.emit('  addi sp, sp, 4');

        switch (expr.op) {
          case '+': this.emit('  add a0, t0, a0'); break;
          case '-': this.emit('  sub a0, t0, a0'); break;
          case '*': this.emit('  mul a0, t0, a0'); break;
          case '/': this.emit('  div a0, t0, a0'); break;
          case '%': this.emit('  rem a0, t0, a0'); break;
          case '&': this.emit('  and a0, t0, a0'); break;
          case '|': this.emit('  or a0, t0, a0'); break;
          case '^': this.emit('  xor a0, t0, a0'); break;
          case '<<': this.emit('  sll a0, t0, a0'); break;
          case '>>': this.emit('  sra a0, t0, a0'); break;
          case '<': this.emit('  slt a0, t0, a0'); break;
          case '>': this.emit('  slt a0, a0, t0'); break;
          case '<=':
            this.emit('  slt a0, a0, t0');
            this.emit('  xori a0, a0, 1');
            break;
          case '>=':
            this.emit('  slt a0, t0, a0');
            this.emit('  xori a0, a0, 1');
            break;
          case '==':
            this.emit('  xor a0, t0, a0');
            this.emit('  seqz a0, a0');
            break;
          case '!=':
            this.emit('  xor a0, t0, a0');
            this.emit('  snez a0, a0');
            break;
        }
        break;
      }

      case 'ternary': {
        const elseLbl = this.newLabel('tern_f');
        const endLbl = this.newLabel('tern_e');
        this.genExpr(expr.cond, locals);
        this.emit(`  beqz a0, ${elseLbl}`);
        this.genExpr(expr.thenExpr, locals);
        this.emit(`  j ${endLbl}`);
        this.emit(`${elseLbl}:`);
        this.genExpr(expr.elseExpr, locals);
        this.emit(`${endLbl}:`);
        break;
      }

      case 'call': {
        const nArgs = expr.args.length;
        for (const arg of expr.args) {
          this.genExpr(arg, locals);
          this.emit('  addi sp, sp, -4');
          this.emit('  sw a0, 0(sp)');
        }
        for (let i = Math.min(8, nArgs) - 1; i >= 0; i--) {
          this.emit(`  lw a${i}, 0(sp)`);
          this.emit('  addi sp, sp, 4');
        }
        if (nArgs > 8) {
          this.emit(`  addi sp, sp, ${(nArgs - 8) * 4}`);
        }

        const fn = expr.name;
        if (fn === 'Serial.begin') {
          // Baud ignored for virtual UART
          break;
        }
        if (fn === 'Serial.print' || fn === 'Serial.println') {
          const a0 = expr.args[0];
          const isStr =
            a0?.kind === 'str' ||
            (a0?.kind === 'var' && this.charPtrVars.has(a0.name)) ||
            (a0?.kind === 'index' && this.charPtrArrays.has(a0.name));
          this.emit(`  call ${isStr ? '_rt_uart_print_str' : '_rt_uart_print_int'}`);
          if (fn === 'Serial.println') {
            this.emit('  li a0, 10');
            this.emit('  li t0, 0x40000088');
            this.emit('  sw a0, 0(t0)');
          }
          break;
        }

        const builtinMap: Record<string, string> = {
          pinMode: '_rt_pinMode',
          digitalWrite: '_rt_digitalWrite',
          digitalRead: '_rt_digitalRead',
          analogRead: '_rt_analogRead',
          analogWrite: '_rt_analogWrite',
          delay: '_rt_delay',
          delayMicroseconds: '_rt_delayMicroseconds',
          millis: '_rt_millis',
          micros: '_rt_micros',
          map: '_rt_map',
          constrain: '_rt_constrain',
          min: '_rt_min',
          max: '_rt_max',
          abs: '_rt_abs',
        };
        if (fn in builtinMap) {
          this.emit(`  call ${builtinMap[fn]!}`);
        } else if (this.funcSet.has(fn)) {
          this.emit(`  call fn_${fn}`);
        } else {
          throw new CompileSyntaxError(expr.line, expr.col, `Unknown function '${fn}'`);
        }
        break;
      }
    }
  }

  private emitRuntimeLibrary(): void {
    this.lines.push(`
; --- EleclyraUno RV32IM Hardware MMIO Runtime ---
_rt_pinMode:
  li t0, 0x40000000
  li t1, 1
  sll t1, t1, a0
  lw t2, 0(t0)
  lw t3, 12(t0)
  beqz a1, _pm_in
  li t4, 2
  beq a1, t4, _pm_pu
  or t2, t2, t1
  not t4, t1
  and t3, t3, t4
  j _pm_done
_pm_in:
  not t4, t1
  and t2, t2, t4
  and t3, t3, t4
  j _pm_done
_pm_pu:
  not t4, t1
  and t2, t2, t4
  or t3, t3, t1
_pm_done:
  sw t2, 0(t0)
  sw t3, 12(t0)
  ret

_rt_digitalWrite:
  li t0, 0x40000000
  li t1, 1
  sll t1, t1, a0
  not t2, t1
  ; Disable PWM on pin when digitalWrite is called
  lw t3, 16(t0)
  and t3, t3, t2
  sw t3, 16(t0)
  lw t3, 4(t0)
  beqz a1, _dw_low
  or t3, t3, t1
  j _dw_save
_dw_low:
  and t3, t3, t2
_dw_save:
  sw t3, 4(t0)
  ret

_rt_digitalRead:
  li t0, 0x40000008
  lw t1, 0(t0)
  srl a0, t1, a0
  andi a0, a0, 1
  ret

_rt_analogRead:
  ; Map Arduino A0=14..A5=19 -> channel 0..5
  li t1, 14
  blt a0, t1, _ar_ok
  addi a0, a0, -14
_ar_ok:
  andi a0, a0, 7
  slli a0, a0, 2
  li t0, 0x40000060
  add t0, t0, a0
  lw a0, 0(t0)
  ret

_rt_analogWrite:
  li t0, 0x40000000
  li t1, 1
  sll t1, t1, a0
  ; Ensure pin direction = OUTPUT and PWM_ENABLE |= (1<<pin)
  lw t2, 0(t0)
  or t2, t2, t1
  sw t2, 0(t0)
  lw t2, 16(t0)
  or t2, t2, t1
  sw t2, 16(t0)
  andi t3, a0, 15
  slli t3, t3, 2
  li t4, 0x40000020
  add t4, t4, t3
  sw a1, 0(t4)
  ret

_rt_millis:
  li t0, 0x40000080
  lw a0, 0(t0)
  ret

_rt_micros:
  li t0, 0x40000084
  lw a0, 0(t0)
  ret

_rt_delay:
  li t1, 1000
  mul a0, a0, t1
_rt_delayMicroseconds:
  blez a0, _d_done
  li t0, 0x40000084
  lw t1, 0(t0)
_d_loop:
  lw t2, 0(t0)
  sub t3, t2, t1
  bltu t3, a0, _d_loop
_d_done:
  ret

_rt_uart_print_str:
  li t0, 0x40000088
_ups_loop:
  lbu t1, 0(a0)
  beqz t1, _ups_done
  sw t1, 0(t0)
  addi a0, a0, 1
  j _ups_loop
_ups_done:
  ret

_rt_uart_print_int:
  addi sp, sp, -48
  li t0, 0x40000088
  bnez a0, _upi_nz
  li t1, 48
  sw t1, 0(t0)
  addi sp, sp, 48
  ret
_upi_nz:
  bgez a0, _upi_pos
  li t1, 45
  sw t1, 0(t0)
  neg a0, a0
_upi_pos:
  li t2, 0
  li t3, 10
_upi_div:
  remu t4, a0, t3
  divu a0, a0, t3
  addi t4, t4, 48
  slli t5, t2, 2
  add t5, sp, t5
  sw t4, 0(t5)
  addi t2, t2, 1
  bnez a0, _upi_div
_upi_emit:
  addi t2, t2, -1
  slli t5, t2, 2
  add t5, sp, t5
  lw t1, 0(t5)
  sw t1, 0(t0)
  bnez t2, _upi_emit
  addi sp, sp, 48
  ret

_rt_map:
  sub t0, a0, a1
  sub t1, a4, a3
  mul t0, t0, t1
  sub t2, a2, a1
  div t0, t0, t2
  add a0, t0, a3
  ret

_rt_constrain:
  bge a0, a1, _c_hi
  mv a0, a1
  ret
_c_hi:
  ble a0, a2, _c_ok
  mv a0, a2
_c_ok:
  ret

_rt_min:
  ble a0, a1, _min_ok
  mv a0, a1
_min_ok:
  ret

_rt_max:
  bge a0, a1, _max_ok
  mv a0, a1
_max_ok:
  ret

_rt_abs:
  bgez a0, _abs_ok
  neg a0, a0
_abs_ok:
  ret
`);
  }
}

export function compileArduinoCToRv32(source: string, board?: BoardCompileEnv): CompileResult {
  try {
    const pre = preprocess(source, board);
    const tokens = tokenize(pre);
    const parser = new CParser(tokens);
    parser.parseProgram();
    const gen = new CodeGenerator();
    const assembly = gen.generate(parser);
    return { ok: true, assembly, errors: [] };
  } catch (err) {
    const errors: CompileError[] =
      err instanceof CompileSyntaxError
        ? [{ line: err.line, col: err.col, message: err.message }]
        : [{ line: 1, col: 1, message: err instanceof Error ? err.message : String(err) }];
    return { ok: false, assembly: '', errors };
  }
}
