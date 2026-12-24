import type { BoardCompileEnv } from '../boardPinouts.ts';
import { lowerInterrupts } from './cInterrupts.ts';
import { lowerStructs } from './cStructs.ts';
import { activeExtraLibs, type ExtraLib } from './libExtra.ts';
import { libRuntime } from './libRuntime.ts';
import { SOFT_RUNTIME } from './softRuntime.ts';
import { BUILTIN_FN_MACROS, EXTRA_FUNCTIONS, EXTRA_RUNTIME, expandFnMacros, lowerEnums, lowerGrids, parseFormat, type FnMacro } from './cExtras.ts';

export interface CompileError {
  line: number;
  col: number;
  message: string;
}

export interface CompileResult {
  ok: boolean;
  assembly: string;
  errors: CompileError[];
  /** Variable layout for the debugger; statement lines are `;@L n` comments in `assembly` */
  debug?: CDebugInfo;
}

export interface CDebugLocal {
  name: string;
  /** Byte offset from the frame pointer s0 */
  offset: number;
  size: number;
  isArray: boolean;
  isString: boolean;
  /** `float` or an array of them: the words are IEEE 754 bit patterns */
  isFloat?: boolean;
  /** Arduino `String`: the characters are stored in the variable itself */
  isStringObject?: boolean;
  /** 0 for parameters */
  declLine: number;
}

export interface CDebugInfo {
  functions: Array<{ name: string; locals: CDebugLocal[] }>;
  globals: Array<{ name: string; size: number; isArray: boolean; isString: boolean; isFloat?: boolean; isStringObject?: boolean }>;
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
  '<<', '>>', '<=', '>=', '->', '==', '!=', '&&', '||', '++', '--',
];

const BUILTIN_MACROS: Record<string, string> = {
  HIGH: '1',
  LOW: '0',
  INPUT: '0',
  OUTPUT: '1',
  INPUT_PULLUP: '2',
  LED_BUILTIN: '13',
  CHANGE: '1',
  FALLING: '2',
  RISING: '3',
  MSBFIRST: '1',
  LSBFIRST: '0',
  PI: '3.14159265',
  A0: '14',
  A1: '15',
  A2: '16',
  A3: '17',
  A4: '18',
  A5: '19',
  true: '1',
  false: '0',
};

const TYPE_WORDS = '(?:void|int|long|short|bool|boolean|byte|float|double|char|unsigned|signed|auto|word|String|size_t|u?int(?:8|16|32|64)_t)';
/** Names added after sketches were already free to use them: a sketch that declares one keeps it */
const YIELDING_MACROS = ['CHANGE', 'FALLING', 'RISING', 'MSBFIRST', 'LSBFIRST', 'PI'];

function preprocess(source: string, board?: BoardCompileEnv, fnMacros?: Map<string, FnMacro>, libs?: Map<string, ExtraLib>): string {
  const macros = new Map<string, string>(Object.entries({ ...BUILTIN_MACROS, ...(board?.macros ?? {}) }));
  for (const name of YIELDING_MACROS) {
    const declared = new RegExp(`\\b${TYPE_WORDS}[\\s*&]+(?:[^;(){}]*,\\s*)?${name}\\b|\\benum\\b[^{;]*\\{[^}]*\\b${name}\\b`);
    if (declared.test(source)) macros.delete(name);
  }
  for (const lib of libs?.values() ?? []) {
    for (const [name, value] of Object.entries(lib.macros ?? {})) if (!new RegExp(`\\b${TYPE_WORDS}[\\s*&]+${name}\\b`).test(source)) macros.set(name, value);
  }
  if (libs?.has('IrReceiver')) source = source.replace(/\bIrReceiver\s*\.\s*decodedIRData\s*\.\s*(command|address|decodedRawData)\b/g, (_, f: string) => `IrReceiver.${f === 'decodedRawData' ? 'raw' : f}()`);
  const lines = source.split(/\r?\n/);
  const outLines: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('#define')) {
      const f = trimmed.match(/^#define\s+([a-zA-Z_]\w*)\(([^)]*)\)\s*(.*)$/);
      if (f) {
        const params = f[2]!.split(',').map((p) => p.trim()).filter(Boolean);
        fnMacros?.set(f[1]!, { params, body: tokenize(f[3]!).slice(0, -1) });
        outLines.push('');
        continue;
      }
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

    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const real = /^(?:(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+)[fF]?/.exec(src.slice(i, i + 64));
      if (real) {
        advance(real[0].length);
        tokens.push({ kind: 'num', text: real[0], line: tokLine, col: tokCol });
        continue;
      }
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
  'float',
  'String',
]);

type BaseType = 'int' | 'uint' | 'char' | 'uchar' | 'schar' | 'short' | 'ushort' | 'bool' | 'void' | 'float' | 'String';

interface CType {
  base: BaseType;
  /** Pointer depth; an array used as a value counts as one level */
  ptr: number;
}

const INT: CType = { base: 'int', ptr: 0 };
const UINT: CType = { base: 'uint', ptr: 0 };
const FLOAT: CType = { base: 'float', ptr: 0 };
const STRING: CType = { base: 'String', ptr: 0 };
const UNSUPPORTED_TYPES = new Set(['double']);
/** Bytes in a String variable, terminating 0 included */
const STRING_BYTES = 128;

const isFloatType = (t: CType): boolean => t.base === 'float' && t.ptr === 0;
const isObject = (t: CType): boolean => t.base === 'String' && t.ptr === 0;

const floatView = new DataView(new ArrayBuffer(4));
const floatBits = (v: number): number => (floatView.setFloat32(0, v), floatView.getInt32(0));
const bitsFloat = (bits: number): number => (floatView.setInt32(0, bits), floatView.getFloat32(0));

const isCharType = (t: CType): boolean => t.base === 'char' && t.ptr === 0;
const isStringType = (t: CType): boolean => t.base === 'char' && t.ptr === 1;
/** Only `char` data is byte-packed (so it can be printed as text); everything else takes one word */
const elemSize = (t: CType): number => (isCharType(t) ? 1 : 4);

/** Value after storing into a variable of type `t` */
function wrapValue(v: number, t: CType): number {
  if (t.ptr > 0) return v;
  switch (t.base) {
    case 'char':
    case 'uchar':
      return v & 0xff;
    case 'schar':
      return (v << 24) >> 24;
    case 'short':
      return (v << 16) >> 16;
    case 'ushort':
      return v & 0xffff;
    case 'bool':
      return v === 0 ? 0 : 1;
    default:
      return v | 0;
  }
}

function decodeString(raw: string): number[] {
  const escapes: Record<string, number> = { n: 10, r: 13, t: 9, '0': 0, '\\': 92, '"': 34, "'": 39 };
  const bytes: number[] = [];
  for (let i = 1; i < raw.length - 1; i++) {
    let code = raw.charCodeAt(i);
    if (raw[i] === '\\') code = escapes[raw[++i]!] ?? raw.charCodeAt(i);
    bytes.push(code & 0xff);
  }
  bytes.push(0);
  return bytes;
}

type Expr =
  | { kind: 'num'; value: number; type: CType }
  | { kind: 'str'; label: string; raw: string }
  | { kind: 'var'; name: string }
  | { kind: 'index'; name: string; index: Expr }
  | { kind: 'call'; name: string; args: Expr[]; line: number; col: number; obj?: LibObject }
  | { kind: 'cast'; type: CType; arg: Expr }
  | { kind: 'length'; arg: Expr }
  | { kind: 'unary'; op: string; arg: Expr; postfix?: boolean }
  | { kind: 'assign'; op: string; target: { name: string; index?: Expr }; value: Expr }
  | { kind: 'binary'; op: string; left: Expr; right: Expr }
  | { kind: 'ternary'; cond: Expr; thenExpr: Expr; elseExpr: Expr };

/** A global `Servo s;` or `LiquidCrystal_I2C lcd(addr, cols, rows);` */
interface LibObject {
  /** 'Servo', 'LiquidCrystal_I2C' or a class of libExtra.ts */
  cls: string;
  index: number;
  args: Expr[];
}

const LIB_CLASSES = new Set(['Servo', 'LiquidCrystal_I2C']);

/** method -> [min, max] argument count */
const LIB_METHODS: Record<string, Record<string, [number, number]>> = {
  Wire: {
    begin: [0, 0],
    beginTransmission: [1, 1],
    write: [1, 1],
    endTransmission: [0, 1],
    requestFrom: [2, 2],
    available: [0, 0],
    read: [0, 0],
  },
  Servo: { attach: [1, 1], write: [1, 1] },
  LiquidCrystal_I2C: { init: [0, 0], backlight: [0, 0], setCursor: [2, 2], print: [1, 1], clear: [0, 0] },
};

interface VarDecl {
  name: string;
  /** Type of the variable, or of one element of an array */
  type: CType;
  isArray: boolean;
  isConst: boolean;
  /** Element count (1 for scalars) */
  size: number;
  init?: Expr;
  initList?: Expr[];
}

type Stmt = StmtNode & { line?: number };

type StmtNode =
  | { kind: 'block'; stmts: Stmt[]; noScope?: boolean }
  | { kind: 'varDecl'; decl: VarDecl; staticLabel?: string }
  | { kind: 'expr'; expr: Expr }
  | { kind: 'if'; cond: Expr; thenBranch: Stmt; elseBranch: Stmt | null }
  | { kind: 'while'; cond: Expr; body: Stmt }
  | { kind: 'doWhile'; cond: Expr; body: Stmt }
  | { kind: 'for'; init: Stmt | null; cond: Expr | null; step: Expr | null; body: Stmt }
  | { kind: 'switch'; value: Expr; body: Stmt[] }
  | { kind: 'case'; value: number | null }
  | { kind: 'return'; value: Expr | null }
  | { kind: 'break' }
  | { kind: 'continue' };

interface GlobalDecl {
  name: string;
  type: CType;
  isArray: boolean;
  isConst: boolean;
  size: number;
  /** Numbers, or the label of a string literal (emitted as that string's address). */
  initValues: Array<number | string>;
}

interface FuncDecl {
  name: string;
  ret: CType;
  params: VarDecl[];
  body: Stmt;
}

class CParser {
  private pos = 0;
  private tokens: Token[];
  public globals: GlobalDecl[] = [];
  public functions: FuncDecl[] = [];
  definesFunction(name: string): boolean {
    return this.functions.some((f) => f.name === name);
  }
  public stringLiterals: Array<{ label: string; raw: string }> = [];
  private strCounter = 0;
  private strPrefix: string;

  constructor(tokens: Token[], strPrefix = '_str_') {
    this.tokens = tokens;
    this.strPrefix = strPrefix;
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
    const t = this.peek();
    if (UNSUPPORTED_TYPES.has(t.text)) {
      throw new CompileSyntaxError(t.line, t.col, `'${t.text}' is not supported`);
    }
    // `String(x)` is a value, not a declaration
    if (t.text === 'String' && this.peek(1).text === '(') return false;
    return t.text === 'const' || t.text === 'unsigned' || t.text === 'signed' || t.text === 'static' || t.text === 'volatile' || TYPE_KEYWORDS.has(t.text);
  }

  public statics: GlobalDecl[] = [];

  private parseType(): { type: CType; isConst: boolean; isStatic: boolean } {
    const start = this.peek();
    const words: string[] = [];
    while (this.isTypeStart()) words.push(this.next().text);
    const has = (w: string) => words.includes(w);
    if (words.filter((w) => w === 'long').length > 1) {
      throw new CompileSyntaxError(start.line, start.col, '64-bit types are not supported');
    }
    const unsigned = has('unsigned');
    let base: BaseType = unsigned ? 'uint' : 'int';
    if (has('char')) base = has('signed') ? 'schar' : unsigned ? 'uchar' : 'char';
    else if (has('uint8_t') || has('byte')) base = 'uchar';
    else if (has('int8_t')) base = 'schar';
    else if (has('uint16_t')) base = 'ushort';
    else if (has('int16_t')) base = 'short';
    else if (has('short')) base = unsigned ? 'ushort' : 'short';
    else if (has('uint32_t') || has('size_t')) base = 'uint';
    else if (has('bool')) base = 'bool';
    else if (has('void')) base = 'void';
    for (const special of ['float', 'String'] as const) {
      if (!has(special)) continue;
      if (words.some((w) => w !== special && w !== 'const' && w !== 'static' && w !== 'volatile')) {
        throw new CompileSyntaxError(start.line, start.col, `Invalid type '${words.join(' ')}'`);
      }
      base = special;
    }
    const ptr = this.parseStars();
    if (base === 'String' && ptr > 0) throw new CompileSyntaxError(start.line, start.col, 'Pointers to String are not supported');
    return { type: { base, ptr }, isConst: has('const'), isStatic: has('static') };
  }

  private parseStars(): number {
    let ptr = 0;
    while (this.match('*')) {
      ptr++;
      this.match('const');
    }
    return ptr;
  }

  /** `name`, `name[n]`, with optional initializer */
  private parseDeclarator(type: CType, isConst: boolean): VarDecl {
    const nameTok = this.expectIdent();
    const fail = (message: string) => new CompileSyntaxError(nameTok.line, nameTok.col, message);
    let isArray = false;
    let size: number | undefined;
    if (this.match('[')) {
      isArray = true;
      if (this.peek().text !== ']') {
        const n = this.constEval(this.parseExpr());
        if (n === null || n <= 0) throw fail(`Array size of '${nameTok.text}' must be a positive constant`);
        size = n;
      }
      this.expect(']');
      if (this.peek().text === '[') throw fail('Multi-dimensional arrays are not supported');
    }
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
      } else {
        init = this.parseExpr();
      }
    }
    if (type.base === 'String' && (isArray || initList || type.ptr > 0)) throw fail('Arrays of String are not supported');
    if (isArray) {
      if (init) {
        if (init.kind !== 'str' || !isCharType(type)) throw fail(`Array '${nameTok.text}' needs a { } initializer`);
        initList = decodeString(init.raw).map((value): Expr => ({ kind: 'num', value, type }));
        init = undefined;
      }
      size ??= initList?.length;
      if (!size) throw fail(`Array '${nameTok.text}' needs a size`);
      if (initList && initList.length > size) throw fail(`Too many initializers for '${nameTok.text}'`);
    } else if (initList) {
      if (initList.length > 1) throw fail(`Too many initializers for '${nameTok.text}'`);
      init = initList[0] ?? { kind: 'num', value: 0, type: INT };
      initList = undefined;
    }
    return { name: nameTok.text, type, isArray, isConst, size: size ?? 1, init, initList };
  }

  /** Folds a compile-time integer constant; null when the expression is not one */
  public constEval(e: Expr): number | null {
    const c = this.fold(e);
    return c && !c.float ? c.v : null;
  }

  /** Like constEval but also folds floats; `v` of a float is its value, not its bits */
  private fold(e: Expr): { v: number; float: boolean; uns?: boolean } | null {
    const int = (v: number, uns = false) => ({ v, float: false, uns });
    const real = (v: number) => ({ v: Math.fround(v), float: true });
    switch (e.kind) {
      case 'num':
        return isFloatType(e.type) ? real(bitsFloat(e.value)) : int(e.value | 0, e.type.base === 'uint');
      case 'var': {
        const g = this.globals.find((x) => x.name === e.name);
        if (!g || !g.isConst || g.isArray || g.type.ptr !== 0 || isObject(g.type)) return null;
        const v = g.initValues[0] ?? 0;
        if (typeof v !== 'number') return null;
        return isFloatType(g.type) ? real(bitsFloat(v)) : int(v, g.type.base === 'uint');
      }
      case 'cast': {
        const c = this.fold(e.arg);
        if (!c || e.type.ptr > 0 || isObject(e.type)) return null;
        const v = this.convertConst(c, e.type);
        if (v === null) return null;
        return isFloatType(e.type) ? real(bitsFloat(v)) : int(v, e.type.base === 'uint');
      }
      case 'unary': {
        const c = this.fold(e.arg);
        if (!c) return null;
        if (e.op === '-') return c.float ? real(-c.v) : int(-c.v | 0, c.uns);
        if (e.op === '~') return c.float ? null : int(~c.v, c.uns);
        if (e.op === '!') return int(c.v === 0 ? 1 : 0);
        return null;
      }
      case 'binary': {
        const l = this.fold(e.left);
        const r = this.fold(e.right);
        if (!l || !r) return null;
        if (l.float || r.float) {
          const x = l.float ? l.v : Math.fround(l.uns ? l.v >>> 0 : l.v);
          const y = r.float ? r.v : Math.fround(r.uns ? r.v >>> 0 : r.v);
          switch (e.op) {
            case '+': return real(x + y);
            case '-': return real(x - y);
            case '*': return real(x * y);
            case '/': return real(x / y);
            default: return null;
          }
        }
        const a = l.v;
        const b = r.v;
        const uns = l.uns || r.uns;
        switch (e.op) {
          case '+': return int((a + b) | 0, uns);
          case '-': return int((a - b) | 0, uns);
          case '*': return int(Math.imul(a, b), uns);
          case '/': return b === 0 ? null : int((a / b) | 0, uns);
          case '%': return b === 0 ? null : int(a % b | 0, uns);
          case '<<': return int(a << b, l.uns);
          case '>>': return int(a >> b, l.uns);
          case '&': return int(a & b, uns);
          case '|': return int(a | b, uns);
          case '^': return int(a ^ b, uns);
          default: return null;
        }
      }
      default:
        return null;
    }
  }

  /** The word stored for constant `c` in a variable of type `t`; null when it does not fit */
  private convertConst(c: { v: number; float: boolean; uns?: boolean }, t: CType): number | null {
    if (isFloatType(t)) return floatBits(c.float ? c.v : c.uns ? c.v >>> 0 : c.v);
    if (!c.float) return wrapValue(c.v, t);
    if (t.base === 'bool') return c.v === 0 ? 0 : 1;
    const v = Math.trunc(c.v);
    const max = t.base === 'uint' ? 0xffffffff : 0x7fffffff;
    const min = t.base === 'uint' ? 0 : -0x80000000;
    return v >= min && v <= max ? wrapValue(v | 0, t) : null;
  }

  private toGlobal(decl: VarDecl, name: string, line: number, col: number): GlobalDecl {
    const items = decl.initList ?? (decl.init ? [decl.init] : []);
    const bad = () => new CompileSyntaxError(line, col, `Initializer of '${decl.name}' must be a constant`);
    let initValues: Array<number | string>;
    if (isObject(decl.type)) {
      const [item] = items;
      if (item && item.kind !== 'str') throw bad();
      initValues = item ? decodeString(item.raw) : [];
      if (initValues.length > STRING_BYTES) throw new CompileSyntaxError(line, col, 'String longer than 127 characters');
    } else {
      initValues = items.map((item) => {
        if (item.kind === 'str' && decl.type.ptr === 1 && decl.type.base === 'char') return item.label;
        const c = this.fold(item);
        if (c === null || (decl.type.ptr > 0 && (c.v !== 0 || c.float))) throw bad();
        const v = decl.type.ptr > 0 ? 0 : this.convertConst(c, decl.type);
        if (v === null) throw bad();
        return v;
      });
    }
    return { name, type: decl.type, isArray: decl.isArray, isConst: decl.isConst, size: decl.size, initValues };
  }

  private objects = new Map<string, LibObject>();
  private defaults = new Map<string, Expr>();

  /** Libraries of libExtra.ts the sketch switched on */
  libs = new Map<string, ExtraLib>();

  private parseObjects(): void {
    const cls = this.next().text;
    do {
      const name = this.expectIdent();
      const args: Expr[] = [];
      if (cls === 'LiquidCrystal_I2C') {
        this.expect('(');
        do args.push(this.parseExpr());
        while (this.match(','));
        this.expect(')');
        if (args.length !== 3) throw new CompileSyntaxError(name.line, name.col, `${cls} expects (address, columns, rows)`);
      }
      const lib = this.libs.get(cls);
      if (lib?.ctor) {
        this.expect('(');
        if (cls === 'DallasTemperature') {
          this.expect('&');
          const bus = this.objects.get(this.expectIdent().text);
          if (bus?.cls !== 'OneWire') throw new CompileSyntaxError(name.line, name.col, `${cls} expects (&oneWire)`);
          args.push(...bus.args);
        } else {
          do {
            // Adafruit_SSD1306(128, 64, &Wire, -1): the bus object has no value
            if (this.match('&')) { this.expectIdent(); args.push({ kind: 'num', value: 0, type: INT }); }
            else args.push(this.parseExpr());
          }
          while (this.match(','));
        }
        this.expect(')');
        if (!lib.ctor.includes(args.length)) throw new CompileSyntaxError(name.line, name.col, `Wrong number of arguments for ${cls}`);
        // a two-wire stepper has no third and fourth pin
        if (cls === 'Stepper' && args.length === 3) args.push({ kind: 'num', value: -1, type: INT }, { kind: 'num', value: -1, type: INT });
      }
      const index = [...this.objects.values()].filter((o) => o.cls === cls).length;
      if (index >= 16) throw new CompileSyntaxError(name.line, name.col, `More than 16 ${cls} objects are not supported`);
      this.objects.set(name.text, { cls, index, args });
    } while (this.match(','));
    this.expect(';');
  }

  parseProgram(): void {
    while (this.peek().kind !== 'eof') {
      if ((LIB_CLASSES.has(this.peek().text) || this.libs.get(this.peek().text)?.ctor) && this.peek(1).kind === 'ident') {
        this.parseObjects();
        continue;
      }
      if (!this.isTypeStart()) {
        const t = this.peek();
        throw new CompileSyntaxError(t.line, t.col, `Expected declaration, got '${t.text}'`);
      }
      const head = this.parseType();
      const nameTok = this.peek();

      if (this.peek(1).text === '(') {
        // Function declaration
        this.expectIdent();
        this.expect('(');
        const params: VarDecl[] = [];
        if (!this.match(')')) {
          while (this.peek().kind !== 'eof') {
            if (this.peek().text === 'void' && this.peek(1).text === ')') {
              this.next();
              this.expect(')');
              break;
            }
            const p = this.parseType();
            const pName = this.expectIdent().text;
            const type = { ...p.type };
            if (this.match('[')) {
              if (this.peek().kind === 'num') this.next();
              this.expect(']');
              type.ptr++;
              if (type.base === 'String') throw new CompileSyntaxError(nameTok.line, nameTok.col, 'Arrays of String are not supported');
            }
            const init = this.match('=') ? this.parseExpr() : this.defaults.get(`${nameTok.text}:${params.length}`);
            if (init) this.defaults.set(`${nameTok.text}:${params.length}`, init);
            params.push({ name: pName, type, isArray: false, isConst: p.isConst, size: 1, init });
            if (this.match(',')) continue;
            this.expect(')');
            break;
          }
        }
        if (this.match(';')) {
          // Forward declaration
          continue;
        }
        if (params.length > 8) {
          throw new CompileSyntaxError(nameTok.line, nameTok.col, 'More than 8 parameters are not supported');
        }
        const body = this.parseBlock();
        this.functions.push({ name: nameTok.text, ret: head.type, params, body });
      } else {
        // Global variables and arrays
        let type = head.type;
        do {
          const tok = this.peek();
          const decl = this.parseDeclarator(type, head.isConst);
          this.globals.push(this.toGlobal(decl, decl.name, tok.line, tok.col));
          if (!this.match(',')) break;
          type = { base: head.type.base, ptr: this.parseStars() };
        } while (this.peek().kind !== 'eof');
        this.expect(';');
      }
    }
  }

  /** `for (int v : array)`; `&v` is accepted but does not write back */
  private parseRangeFor(t: Token): Stmt {
    const words: string[] = [];
    while (this.peek(1).text !== ':') words.push(this.next().text);
    const name = this.expectIdent().text;
    this.expect(':');
    const array = this.expectIdent().text;
    this.expect(')');
    const type: CType = words.includes('float') ? FLOAT : words.includes('char') ? { base: 'char', ptr: 0 } : INT;
    const i = `__i${t.line}_${t.col}`;
    const v = (n: string): Expr => ({ kind: 'var', name: n });
    const size = (arg: Expr): Expr => ({ kind: 'call', name: 'sizeof', args: [arg], line: t.line, col: t.col });
    const zero: Expr = { kind: 'num', value: 0, type: INT };
    const scalar = { isArray: false, isConst: false, size: 1 };
    const item: Stmt = { kind: 'varDecl', decl: { name, type, ...scalar, init: { kind: 'index', name: array, index: v(i) } } };
    const body = this.parseStmt();
    return {
      kind: 'for',
      init: { kind: 'varDecl', decl: { name: i, type: INT, ...scalar, init: zero } },
      cond: { kind: 'binary', op: '<', left: v(i), right: { kind: 'binary', op: '/', left: size(v(array)), right: size({ kind: 'index', name: array, index: zero }) } },
      step: { kind: 'unary', op: '++', arg: v(i), postfix: true },
      body: { kind: 'block', stmts: [item, body] },
    };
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
    const line = this.peek().line;
    const stmt = this.parseStmtInner();
    if (stmt.kind !== 'block') stmt.line ??= line;
    return stmt;
  }

  private parseStmtInner(): Stmt {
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
    if (t.text === 'do') {
      this.next();
      const body = this.parseStmt();
      this.expect('while');
      this.expect('(');
      const cond = this.parseExpr();
      this.expect(')');
      this.expect(';');
      return { kind: 'doWhile', cond, body };
    }
    if (t.text === 'switch') {
      this.next();
      this.expect('(');
      const value = this.parseExpr();
      this.expect(')');
      this.expect('{');
      const body: Stmt[] = [];
      const seen = new Set<number | null>();
      while (this.peek().kind !== 'eof' && this.peek().text !== '}') {
        const label = this.peek();
        if (label.text === 'case' || label.text === 'default') {
          this.next();
          let v: number | null = null;
          if (label.text === 'case') {
            v = this.constEval(this.parseTernary());
            if (v === null) throw new CompileSyntaxError(label.line, label.col, 'case needs a constant value');
          }
          this.expect(':');
          if (seen.has(v)) throw new CompileSyntaxError(label.line, label.col, 'Duplicate case label');
          seen.add(v);
          body.push({ kind: 'case', value: v });
        } else {
          body.push(this.parseStmt());
        }
      }
      this.expect('}');
      return { kind: 'switch', value, body };
    }
    if (t.text === 'for') {
      this.next();
      this.expect('(');
      let k = 0;
      while (this.peek(k).text !== ':' && ![';', ')', '(', '=', '?', ''].includes(this.peek(k).text)) k++;
      if (this.peek(k).text === ':') return this.parseRangeFor(t);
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
      return { kind: 'break', line: t.line };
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

  private parseLocalVarDecl(): Stmt {
    const head = this.parseType();
    const stmts: Stmt[] = [];
    let type = head.type;
    while (true) {
      const nameTok = this.peek();
      const decl = this.parseDeclarator(type, head.isConst);
      let staticLabel: string | undefined;
      if (head.isStatic) {
        staticLabel = `_s${this.statics.length}_${decl.name}`;
        this.statics.push(this.toGlobal(decl, staticLabel, nameTok.line, nameTok.col));
      }
      stmts.push({ kind: 'varDecl', decl, staticLabel, line: nameTok.line });
      if (!this.match(',')) break;
      type = { base: head.type.base, ptr: this.parseStars() };
    }
    this.expect(';');
    return stmts.length === 1 ? stmts[0]! : { kind: 'block', stmts, noScope: true };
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

  private parseCastOf(operand: () => Expr): Expr {
    this.expect('(');
    const { type } = this.parseType();
    this.expect(')');
    return { kind: 'cast', type, arg: operand() };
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
      } else if (this.peek().text === '.') {
        const dot = this.next();
        const method = this.expectIdent().text;
        if (method !== 'length' && !Object.hasOwn(EXTRA_FUNCTIONS, `.${method}`)) {
          throw new CompileSyntaxError(dot.line, dot.col, `'.${method}()' is not supported on a String`);
        }
        this.expect('(');
        if (method === 'length') {
          this.expect(')');
          expr = { kind: 'length', arg: expr };
          continue;
        }
        const args: Expr[] = [expr];
        if (!this.match(')')) {
          do args.push(this.parseExpr());
          while (this.match(','));
          this.expect(')');
        }
        expr = { kind: 'call', name: `.${method}`, args, line: dot.line, col: dot.col };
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
      if (/^[\d.]/.test(t.text) && !/^0[xXbB]/.test(t.text) && /[.eE]/.test(t.text)) {
        const value = Math.fround(Number(t.text.replace(/[fF]$/, '')));
        if (!Number.isFinite(value)) throw new CompileSyntaxError(t.line, t.col, `'${t.text}' is out of range for float`);
        return { kind: 'num', value: floatBits(value), type: FLOAT };
      }
      if (!/^(0[xX][0-9a-fA-F]+|0[bB][01]+|\d+)[uUlL]*$/.test(t.text)) {
        throw new CompileSyntaxError(t.line, t.col, `Invalid number '${t.text}'`);
      }
      const value = parseIntLiteral(t.text);
      return { kind: 'num', value, type: /u/i.test(t.text) || value > 0x7fffffff ? UINT : INT };
    }
    if (t.kind === 'char') {
      this.next();
      return { kind: 'num', value: parseCharLiteral(t.text), type: { base: 'char', ptr: 0 } };
    }
    if (t.kind === 'str') {
      this.next();
      const label = `${this.strPrefix}${this.strCounter++}`;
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
      if (UNSUPPORTED_TYPES.has(name)) throw new CompileSyntaxError(t.line, t.col, `'${name}' is not supported`);
      // Handle Serial.begin / Serial.print / Serial.println
      if (name === 'Serial' && this.match('.')) {
        const method = this.expectIdent().text;
        name = `Serial.${method}`;
      }
      if ((LIB_CLASSES.has(name) || this.libs.get(name)?.ctor) && this.peek().kind === 'ident') {
        throw new CompileSyntaxError(t.line, t.col, `${name} objects must be declared globally`);
      }
      const obj = this.objects.get(name);
      const ready = this.libs.has(name) && !this.libs.get(name)!.ctor;
      if ((obj || ready || name === 'Wire') && this.match('.')) {
        const cls = obj?.cls ?? name;
        const method = this.expectIdent().text;
        if (!Object.hasOwn(this.libs.get(cls)?.methods ?? LIB_METHODS[cls]!, method)) {
          throw new CompileSyntaxError(t.line, t.col, `'${cls}.${method}()' is not supported`);
        }
        this.expect('(');
        const args: Expr[] = [];
        if (!this.match(')')) {
          do args.push(this.parseExpr());
          while (this.match(','));
          this.expect(')');
        }
        return { kind: 'call', name: `${cls}.${method}`, args, line: t.line, col: t.col, obj };
      }
      if (name === 'sizeof' && this.peek().text === '(' && TYPE_KEYWORDS.has(this.peek(1).text)) {
        this.next();
        const { type } = this.parseType();
        this.expect(')');
        return { kind: 'num', value: elemSize(type), type: INT };
      }
      if (this.match('(')) {
        const args: Expr[] = [];
        if (name === 'sizeof') {
          // a global array is folded here so it can size another global
          const inner = this.parseExpr();
          this.expect(')');
          const g = inner.kind === 'var' ? this.globals.find((x) => x.name === inner.name) : undefined;
          const first = inner.kind === 'index' ? this.globals.find((x) => x.name === inner.name) : undefined;
          if (g) return { kind: 'num', value: g.size * elemSize(g.type), type: INT };
          if (first) return { kind: 'num', value: elemSize(first.type), type: INT };
          return { kind: 'call', name, args: [inner], line: t.line, col: t.col };
        }
        if (!this.match(')')) {
          while (this.peek().kind !== 'eof') {
            args.push(this.parseExpr());
            if (!this.match(',')) break;
          }
          this.expect(')');
        }
        if (name === 'int' || name === 'float') {
          if (args.length !== 1) throw new CompileSyntaxError(t.line, t.col, `'${name}()' expects 1 argument`);
          return { kind: 'cast', type: name === 'int' ? INT : FLOAT, arg: args[0]! };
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

interface Slot {
  type: CType;
  isArray: boolean;
  isConst: boolean;
  size: number;
  /** Frame offset for locals; `label` for globals and static locals */
  offset?: number;
  label?: string;
}

type Scope = Map<string, Slot>;

const BUILTINS: Record<string, number> = {
  pinMode: 2,
  digitalWrite: 2,
  digitalRead: 1,
  analogRead: 1,
  analogWrite: 2,
  delay: 1,
  delayMicroseconds: 1,
  millis: 0,
  micros: 0,
  map: 5,
  constrain: 3,
  min: 2,
  max: 2,
  abs: 1,
  __servo_us: 2,
  __rx_avail: 0,
  __rx_peek: 0,
  __rx_take: 0,
  __np_latch: 4,
};

/** Serial input methods (Serial.x -> __serial_x in libRuntime): argument count */
const SERIAL_IN: Record<string, number> = {
  'Serial.available': 0,
  'Serial.read': 0,
  'Serial.peek': 0,
  'Serial.parseInt': 0,
  'Serial.readString': 0,
  'Serial.readStringUntil': 1,
};

const words = (s: { type: CType; isArray: boolean; size: number }): number =>
  s.isArray ? Math.ceil((s.size * elemSize(s.type)) / 4) : isObject(s.type) ? STRING_BYTES / 4 : 1;

class CodeGenerator {
  private usesJump = false;
  private lines: string[] = [];
  private labelCounter = 0;
  private globalMap: Scope = new Map();
  private funcs = new Map<string, FuncDecl>();
  private jumpStack: Array<{ breakLbl: string; contLbl: string | null }> = [];
  private slots = new Map<Stmt, Slot>();
  private line = 1;
  private fn: FuncDecl | null = null;

  private debugFunctions: CDebugInfo['functions'] = [];
  /** Set once the sketch needs softRuntime.ts */
  private needsRuntime = false;
  /** True while the runtime itself is being generated (no debugger information) */
  private inRuntime = false;
  private usesLib = false;
  private usesExtra = false;
  /** Libraries of libExtra.ts the sketch switched on */
  libs = new Map<string, ExtraLib>();
  /** Board pins SPI runs on: MOSI, MISO, SCK */
  spiPins: [number, number, number] = [11, 12, 13];
  private formatStrings: Array<{ label: string; raw: string }> = [];
  /** The sketch calls tone() with a duration, so delay() has to stop it */
  toneDelay = false;
  /** Board pins Wire runs on (Uno A4/A5 unless the board says otherwise) */
  i2cPins: [number, number] = [18, 19];
  /** Lowest frame offset handed out: locals first, then String temporaries of the current statement */
  private tempOff = 0;
  private frameLow = 0;
  private localsLow = 0;

  debugInfo(program: CParser): CDebugInfo {
    return {
      functions: this.debugFunctions,
      globals: program.globals.map((g) => ({
        name: g.name,
        size: words(g),
        isArray: g.isArray,
        isString: g.type.base === 'char' && g.type.ptr === 1,
        ...(g.type.base === 'float' && g.type.ptr === 0 ? { isFloat: true } : {}),
        ...(isObject(g.type) ? { isStringObject: true } : {}),
      })),
    };
  }

  private newLabel(prefix: string): string {
    return `_L_${prefix}_${this.labelCounter++}`;
  }

  private fail(message: string): CompileSyntaxError {
    return new CompileSyntaxError(this.line, 1, message);
  }

  private emit(inst: string): void {
    // frame offsets beyond the 12-bit immediate range are built in t6 first
    const mem = /^  (lw|sw) (\w+), (-?\d+)\(s0\)$/.exec(inst);
    const addr = mem ? null : /^  addi (\w+), s0, (-?\d+)$/.exec(inst);
    const offset = Number(mem?.[3] ?? addr?.[2] ?? 0);
    if (offset >= -2048 && offset <= 2047) this.lines.push(inst);
    else if (mem) this.lines.push(`  li t6, ${offset}`, '  add t6, s0, t6', `  ${mem[1]} ${mem[2]}, 0(t6)`);
    else this.lines.push(`  li t6, ${offset}`, `  add ${addr![1]}, s0, t6`);
  }

  /** Conditional jumps go through `j` (+-1 MB); a bare branch only reaches +-4 KB */
  private branch(when: 'beqz' | 'bnez', label: string): void {
    const skip = this.newLabel('skip');
    this.emit(`  ${when === 'beqz' ? 'bnez' : 'beqz'} a0, ${skip}`);
    this.emit(`  j ${label}`);
    this.emit(`${skip}:`);
  }

  private push(): void {
    this.emit('  addi sp, sp, -4');
    this.emit('  sw a0, 0(sp)');
  }

  private pop(reg: string): void {
    this.emit(`  lw ${reg}, 0(sp)`);
    this.emit('  addi sp, sp, 4');
  }

  /** Truncates a0 to the width of the destination type */
  private wrap(t: CType): void {
    if (t.ptr > 0) return;

    const shift = (bits: number, right: string) => {
      this.emit(`  slli a0, a0, ${bits}`);
      this.emit(`  ${right} a0, a0, ${bits}`);
    };
    if (t.base === 'char' || t.base === 'uchar') this.emit('  andi a0, a0, 255');
    else if (t.base === 'schar') shift(24, 'srai');
    else if (t.base === 'short') shift(16, 'srai');
    else if (t.base === 'ushort') shift(16, 'srli');
    else if (t.base === 'bool') this.emit('  snez a0, a0');
  }

  private rt(name: string): void {
    this.needsRuntime = true;
    this.emit(`  call _rt_${name}`);
  }

  /** Converts the value in a0 from type `from` to type `to`, truncating as a store would */
  private convert(from: CType, to: CType): void {
    if (from.ptr === 0 && to.ptr === 0) {
      if (isFloatType(from) && !isFloatType(to)) {
        if (to.base === 'bool') {
          this.emit('  slli a0, a0, 1');
        } else {
          this.emit(`  li a1, ${to.base === 'uint' ? 1 : 0}`);
          this.rt('__f_toi');
        }
      } else if (isFloatType(to)) {
        if (!isFloatType(from)) this.rt(from.base === 'uint' ? '__f_utof' : '__f_itof');
        return;
      }
    }
    this.wrap(to);
  }

  /** a0 = 0 when `expr` is false */
  private genCond(expr: Expr, locals: Scope): void {
    this.pollInterrupts();
    const t = this.genValue(expr, locals);
    if (isObject(t)) throw this.fail('A String cannot be used as a condition');
    if (isFloatType(t)) this.emit('  slli a0, a0, 1');
  }

  /** Looks for attachInterrupt() edges; not from inside the dispatcher itself */
  private pollInterrupts(): void {
    if (!this.inRuntime && this.funcs.has('__irq_poll') && !this.fn?.name.startsWith('__')) this.emit('  call fn___irq_poll');
  }

  /** Reserves a String buffer in the frame for the current statement */
  private newTemp(): number {
    this.tempOff -= STRING_BYTES;
    this.frameLow = Math.min(this.frameLow, this.tempOff);
    return this.tempOff;
  }

  /** Appends the value of `expr` to the String whose address is on top of the stack */
  private genAppend(expr: Expr, locals: Scope): void {
    const t = this.typeOf(expr, locals);
    if (!(isObject(t) || isStringType(t) || (t.ptr === 0 && t.base !== 'void'))) throw this.fail('This value cannot be added to a String');
    this.genValue(expr, locals);
    this.emit('  mv a1, a0');
    this.emit('  lw a0, 0(sp)');
    if (isObject(t) || t.ptr > 0) this.rt('__s_cat');
    else if (isCharType(t)) this.rt('__s_catc');
    else if (isFloatType(t)) this.rt('__f_cat');
    else this.rt(t.base === 'uint' ? '__s_catu' : '__s_cati');
  }

  /** Builds `parts` joined in a new temporary and leaves its address in a0 */
  private genTempString(parts: Expr[], locals: Scope): void {
    const off = this.newTemp();
    this.emit(`  addi a0, s0, ${off}`);
    this.emit('  sb zero, 0(a0)');
    this.push();
    for (const p of parts) this.genAppend(p, locals);
    this.pop('a0');
  }

  private requireText(expr: Expr, locals: Scope): void {
    const t = this.typeOf(expr, locals);
    if (!isObject(t) && !isStringType(t) && !isCharType(t)) throw this.fail('Only text can be stored in a String; use String(value)');
  }

  generate(program: CParser): string {
    for (const g of [...program.globals, ...program.statics]) {
      const slot: Slot = { type: g.type, isArray: g.isArray, isConst: g.isConst, size: g.size, label: `_g_${g.name}` };
      if (program.globals.includes(g)) this.globalMap.set(g.name, slot);
    }
    for (const f of program.functions) this.funcs.set(f.name, f);

    this.emit('.text');
    this.emit('_start:');
    if (this.funcs.has('setup')) {
      this.emit('  call fn_setup');
    }
    if (this.funcs.has('loop')) {
      this.emit('_main_loop:');
      this.emit('  call fn_loop');
      this.emit('  j _main_loop');
    } else if (this.funcs.has('main')) {
      this.emit('  call fn_main');
      this.emit('  ebreak');
    } else {
      this.emit('  ebreak');
    }

    for (const fn of program.functions) {
      this.genFunction(fn);
    }
    const userStrings = [...program.stringLiterals, ...this.formatStrings];
    const stringReturns = program.functions.filter((f) => isObject(f.ret)).map((f) => f.name);

    this.emitRuntimeLibrary();

    let libGlobals: GlobalDecl[] = [];
    const strings = [...userStrings];
    if (this.needsRuntime) {
      const extra = (this.usesLib ? libRuntime(...this.i2cPins) + [...this.libs.values()].map((l) => l.runtime(this.spiPins)).join('') : '') + (this.usesExtra ? EXTRA_RUNTIME : '');
      const lib = new CParser(tokenize(SOFT_RUNTIME + extra), '_rtstr_');
      lib.parseProgram();
      this.inRuntime = true;
      this.globalMap = new Map(
        lib.globals.map((g) => [g.name, { type: g.type, isArray: g.isArray, isConst: g.isConst, size: g.size, label: `_g_${g.name}` }]),
      );
      libGlobals = lib.globals;
      this.funcs = new Map(lib.functions.map((f) => [f.name, f]));
      for (const fn of lib.functions) this.genFunction(fn);
      stringReturns.push(...lib.functions.filter((f) => isObject(f.ret)).map((f) => f.name));
      strings.push(...lib.stringLiterals);
    }

    // Emit global data & rodata strings
    this.emit('.data');
    this.emit('.align 2');
    for (const g of [...program.globals, ...program.statics, ...libGlobals]) {
      this.emit(`_g_${g.name}:`);
      const bytes = isObject(g.type) || (g.isArray && elemSize(g.type) === 1);
      const values: string[] = [];
      for (let i = 0; i < (isObject(g.type) ? STRING_BYTES : g.size); i++) {
        values.push(String(g.initValues[i] ?? 0));
      }
      this.emit(`  ${bytes ? '.byte' : '.word'} ${values.join(', ')}`);
      if (bytes) this.emit('.align 2');
    }
    for (const name of stringReturns) {
      this.emit(`_sret_${name}:`);
      this.emit(`  .byte ${new Array(STRING_BYTES).fill(0).join(', ')}`);
    }
    for (const s of strings) {
      this.emit(`${s.label}:`);
      this.emit(`  .asciz ${s.raw}`);
    }

    return this.lines.join('\n');
  }

  private collectLocals(stmt: Stmt, nextOff: { val: number }, found: Map<string, Slot & { declLine: number }>): void {
    const walk = (s: Stmt | null) => s && this.collectLocals(s, nextOff, found);
    switch (stmt.kind) {
      case 'block':
        stmt.stmts.forEach(walk);
        break;
      case 'switch':
        stmt.body.forEach(walk);
        break;
      case 'varDecl': {
        const { type, isArray, isConst, size } = stmt.decl;
        const slot: Slot = { type, isArray, isConst, size };
        if (stmt.staticLabel) {
          slot.label = `_g_${stmt.staticLabel}`;
        } else {
          nextOff.val -= words(slot) * 4;
          slot.offset = nextOff.val;
          found.set(stmt.decl.name, { ...slot, declLine: stmt.line ?? 0 });
        }
        this.slots.set(stmt, slot);
        break;
      }
      case 'if':
        walk(stmt.thenBranch);
        walk(stmt.elseBranch);
        break;
      case 'while':
      case 'doWhile':
        walk(stmt.body);
        break;
      case 'for':
        walk(stmt.init);
        walk(stmt.body);
        break;
    }
  }

  private genFunction(fn: FuncDecl): void {
    this.fn = fn;
    const locals: Scope = new Map();
    const found = new Map<string, Slot & { declLine: number }>();
    const nextOff = { val: -8 }; // -4(s0)=ra, -8(s0)=saved s0

    const incoming: number[] = [];
    for (const p of fn.params) {
      const slot: Slot = { type: p.type, isArray: false, isConst: p.isConst, size: 1 };
      nextOff.val -= words(slot) * 4;
      slot.offset = nextOff.val;
      // a String arrives as an address, kept in its own word until its characters are copied
      if (isObject(p.type)) nextOff.val -= 4;
      incoming.push(nextOff.val);
      locals.set(p.name, slot);
      found.set(p.name, { ...slot, declLine: 0 });
    }
    this.collectLocals(fn.body, nextOff, found);
    this.localsLow = this.tempOff = this.frameLow = nextOff.val;

    const epilogueLabel = this.newLabel(`ret_${fn.name}`);

    this.emit(`${this.inRuntime ? '_rt_' : 'fn_'}${fn.name}:`);
    this.emit('  sw ra, -4(sp)');
    this.emit('  sw s0, -8(sp)');
    this.emit('  mv s0, sp');
    const frameAt = this.lines.length;
    this.emit('');
    this.emit('  sub sp, sp, t0');

    if (!this.inRuntime) this.debugFunctions.push({
      name: fn.name,
      locals: [...found].map(([name, slot]) => {
        const isString = slot.type.base === 'char' && slot.type.ptr === 1;
        return {
          name,
          offset: slot.offset!,
          size: words(slot),
          isArray: slot.isArray && (words(slot) > 1 || isString),
          isString,
          ...(slot.type.base === 'float' && slot.type.ptr === 0 ? { isFloat: true } : {}),
          ...(isObject(slot.type) ? { isStringObject: true } : {}),
          declLine: slot.declLine,
        };
      }),
    });

    // Copy a0..a7 params into stack slots, then copy Strings and truncate the narrow ones
    incoming.forEach((off, i) => this.emit(`  sw a${i}, ${off}(s0)`));
    fn.params.forEach((p, i) => {
      if (!isObject(p.type)) return;
      this.emit(`  addi a0, s0, ${locals.get(p.name)!.offset}`);
      this.emit(`  lw a1, ${incoming[i]}(s0)`);
      this.rt('__s_copy');
    });
    for (const p of fn.params) {
      if (p.type.ptr > 0 || ['int', 'uint', 'float', 'String'].includes(p.type.base)) continue;
      const off = locals.get(p.name)!.offset;
      this.emit(`  lw a0, ${off}(s0)`);
      this.wrap(p.type);
      this.emit(`  sw a0, ${off}(s0)`);
    }

    if (!this.inRuntime) this.emit(';@B');
    this.genStmt(fn.body, locals, epilogueLabel);
    if (isObject(fn.ret)) this.rt('__s_noreturn');

    this.emit(`${epilogueLabel}:`);
    this.emit('  lw ra, -4(s0)');
    this.emit('  lw t0, -8(s0)');
    this.emit('  mv sp, s0');
    this.emit('  mv s0, t0');
    this.emit('  ret');
    this.lines[frameAt] = `  li t0, ${Math.ceil((-this.frameLow + 8) / 16) * 16}`;
  }

  private genLoop(body: Stmt, scope: Scope, epilogueLabel: string, breakLbl: string, contLbl: string): void {
    this.jumpStack.push({ breakLbl, contLbl });
    this.genStmt(body, new Map(scope), epilogueLabel);
    this.jumpStack.pop();
  }

  private genStmt(stmt: Stmt, locals: Scope, epilogueLabel: string): void {
    const emitsNothing =
      stmt.kind === 'case' ||
      (stmt.kind === 'varDecl' && (!!stmt.staticLabel || (!stmt.decl.init && !stmt.decl.initList && !isObject(stmt.decl.type))));
    if (stmt.line !== undefined) this.line = stmt.line;
    if (stmt.line !== undefined && !emitsNothing && !this.inRuntime) this.emit(`;@L ${stmt.line}`);
    this.tempOff = this.localsLow;
    if (!emitsNothing && stmt.kind !== 'block') this.pollInterrupts();
    switch (stmt.kind) {
      case 'block': {
        const scope = stmt.noScope ? locals : new Map(locals);
        for (const s of stmt.stmts) this.genStmt(s, scope, epilogueLabel);
        break;
      }

      case 'varDecl':
        this.genVarDecl(stmt, locals);
        break;

      case 'expr':
        this.typeOf(stmt.expr, locals);
        this.genExpr(stmt.expr, locals);
        break;

      case 'if': {
        const elseLbl = this.newLabel('else');
        const endLbl = this.newLabel('endif');
        this.genCond(stmt.cond, locals);
        this.branch('beqz', stmt.elseBranch ? elseLbl : endLbl);
        this.genStmt(stmt.thenBranch, new Map(locals), epilogueLabel);
        if (stmt.elseBranch) {
          this.emit(`  j ${endLbl}`);
          this.emit(`${elseLbl}:`);
          this.genStmt(stmt.elseBranch, new Map(locals), epilogueLabel);
        }
        this.emit(`${endLbl}:`);
        break;
      }

      case 'while': {
        const startLbl = this.newLabel('while');
        const endLbl = this.newLabel('endwhile');
        this.emit(`${startLbl}:`);
        this.genCond(stmt.cond, locals);
        this.branch('beqz', endLbl);
        this.genLoop(stmt.body, locals, epilogueLabel, endLbl, startLbl);
        this.emit(`  j ${startLbl}`);
        this.emit(`${endLbl}:`);
        break;
      }

      case 'doWhile': {
        const startLbl = this.newLabel('do');
        const condLbl = this.newLabel('do_cond');
        const endLbl = this.newLabel('enddo');
        this.emit(`${startLbl}:`);
        this.genLoop(stmt.body, locals, epilogueLabel, endLbl, condLbl);
        this.emit(`${condLbl}:`);
        if (stmt.line !== undefined && !this.inRuntime) this.emit(`;@L ${stmt.line}`);
        this.tempOff = this.localsLow;
        this.genCond(stmt.cond, locals);
        this.branch('bnez', startLbl);
        this.emit(`${endLbl}:`);
        break;
      }

      case 'for': {
        const condLbl = this.newLabel('for_cond');
        const stepLbl = this.newLabel('for_step');
        const endLbl = this.newLabel('for_end');
        const scope = new Map(locals);
        if (stmt.init) this.genStmt(stmt.init, scope, epilogueLabel);
        this.emit(`${condLbl}:`);
        if (stmt.cond) {
          this.genCond(stmt.cond, scope);
          this.branch('beqz', endLbl);
        }
        this.genLoop(stmt.body, scope, epilogueLabel, endLbl, stepLbl);
        this.emit(`${stepLbl}:`);
        if (stmt.line !== undefined && !this.inRuntime) this.emit(`;@L ${stmt.line}`);
        this.tempOff = this.localsLow;
        if (stmt.step) {
          this.typeOf(stmt.step, scope);
          this.genExpr(stmt.step, scope);
        }
        this.emit(`  j ${condLbl}`);
        this.emit(`${endLbl}:`);
        break;
      }

      case 'switch': {
        const endLbl = this.newLabel('endswitch');
        const labels = new Map<Stmt, string>();
        const valueType = this.genValue(stmt.value, locals);
        if (isFloatType(valueType) || isObject(valueType)) throw this.fail('switch needs an integer value');
        let fallback = endLbl;
        for (const s of stmt.body) {
          if (s.kind !== 'case') continue;
          const lbl = this.newLabel('case');
          labels.set(s, lbl);
          if (s.value === null) {
            fallback = lbl;
            continue;
          }
          const next = this.newLabel('skip');
          this.emit(`  li t1, ${s.value}`);
          this.emit(`  bne a0, t1, ${next}`);
          this.emit(`  j ${lbl}`);
          this.emit(`${next}:`);
        }
        this.emit(`  j ${fallback}`);
        const outer = this.jumpStack[this.jumpStack.length - 1];
        this.jumpStack.push({ breakLbl: endLbl, contLbl: outer?.contLbl ?? null });
        const scope = new Map(locals);
        for (const s of stmt.body) {
          if (s.kind === 'case') this.emit(`${labels.get(s)}:`);
          else this.genStmt(s, scope, epilogueLabel);
        }
        this.jumpStack.pop();
        this.emit(`${endLbl}:`);
        break;
      }

      case 'case':
        break;

      case 'return': {
        const ret = this.fn!.ret;
        if (stmt.value) {
          if (ret.base === 'void' && ret.ptr === 0) throw this.fail(`void function '${this.fn!.name}' cannot return a value`);
          if (stmt.value.kind === 'var') {
            const slot = this.lookup(stmt.value.name, locals);
            if (slot.isArray && slot.offset !== undefined) throw this.fail('Cannot return a local array');
          }
          this.genConverted(stmt.value, ret, locals);
          if (isObject(ret)) {
            this.emit('  mv a1, a0');
            this.emit(`  la a0, _sret_${this.fn!.name}`);
            this.rt('__s_copy');
            this.emit(`  la a0, _sret_${this.fn!.name}`);
          }
        } else if (isObject(ret)) throw this.fail('return needs a value');
        this.emit(`  j ${epilogueLabel}`);
        break;
      }

      case 'break':
      case 'continue': {
        const top = this.jumpStack[this.jumpStack.length - 1];
        const target = stmt.kind === 'break' ? top?.breakLbl : top?.contLbl;
        if (!target) throw this.fail(`'${stmt.kind}' outside of a loop`);
        this.emit(`  j ${target}`);
        break;
      }
    }
  }

  private genVarDecl(stmt: Stmt & { kind: 'varDecl' }, locals: Scope): void {
    const slot = this.slots.get(stmt)!;
    const { decl } = stmt;
    locals.set(decl.name, slot);
    if (stmt.staticLabel) return;
    if (isObject(decl.type)) {
      if (decl.init) this.requireText(decl.init, locals);
      this.genTempString(decl.init ? [decl.init] : [], locals);
      this.emit('  mv a1, a0');
      this.emit(`  addi a0, s0, ${slot.offset}`);
      this.rt('__s_copy');
    } else if (decl.init) {
      this.genConverted(decl.init, decl.type, locals);
      this.emit(`  sw a0, ${slot.offset}(s0)`);
    } else if (decl.initList) {
      const es = elemSize(decl.type);
      const store = es === 1 ? 'sb' : 'sw';
      decl.initList.forEach((item, i) => {
        this.genConverted(item, decl.type, locals);
        this.emit(`  addi t0, s0, ${slot.offset! + i * es}`);
        this.emit(`  ${store} a0, 0(t0)`);
      });
      // C zero-fills the elements without an initializer
      const rest = decl.size - decl.initList.length;
      if (rest > 0) {
        const loop = this.newLabel('zero');
        this.emit(`  addi t0, s0, ${slot.offset! + decl.initList.length * es}`);
        this.emit(`  li t1, ${rest}`);
        this.emit('  li a0, 0');
        this.emit(`${loop}:`);
        this.emit(`  ${store} a0, 0(t0)`);
        this.emit(`  addi t0, t0, ${es}`);
        this.emit('  addi t1, t1, -1');
        this.emit(`  bnez t1, ${loop}`);
      }
    }
  }

  private lookup(name: string, locals: Scope): Slot {
    const slot = locals.get(name) ?? this.globalMap.get(name);
    if (!slot) throw this.fail(`Undeclared variable '${name}'`);
    return slot;
  }

  private slotType(slot: Slot): CType {
    return slot.isArray ? { base: slot.type.base, ptr: slot.type.ptr + 1 } : slot.type;
  }

  private emitAddress(slot: Slot, reg: string): void {
    if (slot.offset !== undefined) this.emit(`  addi ${reg}, s0, ${slot.offset}`);
    else this.emit(`  la ${reg}, ${slot.label}`);
  }

  private elementType(name: string, locals: Scope): CType {
    const t = this.slotType(this.lookup(name, locals));
    if (isObject(t)) return { base: 'char', ptr: 0 };
    if (t.ptr === 0) throw this.fail(`'${name}' is not an array`);
    return { base: t.base, ptr: t.ptr - 1 };
  }

  /** Like genExpr, for places that need a value */
  private genValue(expr: Expr, locals: Scope): CType {
    const t = this.typeOf(expr, locals);
    if (t.base === 'void' && t.ptr === 0) throw this.fail('A void value cannot be used');
    this.genExpr(expr, locals);
    return t;
  }

  private checkConvert(value: Expr, to: CType, locals: Scope): void {
    const from = this.typeOf(value, locals);
    if (isObject(to)) return this.requireText(value, locals);
    if (isObject(from)) throw this.fail('A String cannot be used as a number or a char array');
    if (to.ptr === 0 && from.ptr === 0) return;
    if (to.ptr > 0 && value.kind === 'num' && value.value === 0 && !isFloatType(from)) return;
    if (to.ptr === 0 && to.base === 'bool') return;
    if (to.ptr !== from.ptr || to.base !== from.base) {
      throw this.fail('Type mismatch between a number, text or array');
    }
  }

  /** Evaluates `value` into a0, checked and truncated for a destination of type `to` */
  private genConverted(value: Expr, to: CType, locals: Scope): void {
    this.checkConvert(value, to, locals);
    if (isObject(to)) return this.genTempString([value], locals);
    this.convert(this.genValue(value, locals), to);
  }

  private typeOf(expr: Expr, locals: Scope): CType {
    const promote = (t: CType): CType => (t.ptr > 0 || isFloatType(t) ? t : t.base === 'uint' ? UINT : INT);
    switch (expr.kind) {
      case 'num':
        return expr.type;
      case 'str':
        return { base: 'char', ptr: 1 };
      case 'var':
        return this.slotType(this.lookup(expr.name, locals));
      case 'index':
        return this.elementType(expr.name, locals);
      case 'cast': {
        const from = this.typeOf(expr.arg, locals);
        if (isObject(expr.type) || isObject(from)) throw this.fail('A String cannot be cast');
        if ((isFloatType(expr.type) && from.ptr > 0) || (isFloatType(from) && expr.type.ptr > 0)) {
          throw this.fail('Cannot cast between float and a pointer');
        }
        return expr.type;
      }
      case 'length':
        if (!isObject(this.typeOf(expr.arg, locals))) throw this.fail('.length() needs a String');
        return INT;
      case 'call': {
        const fn = this.funcs.get(expr.name);
        if (fn) return fn.ret;
        const extra = Object.hasOwn(EXTRA_FUNCTIONS, expr.name) ? EXTRA_FUNCTIONS[expr.name]! : undefined;
        if (extra) {
          const ret = (extra.find((f) => f.args.length === expr.args.length) ?? extra[0]!).ret;
          return ret === 'String' ? STRING : ret === 'float' ? FLOAT : ret === 'char' ? { base: 'char', ptr: 0 } : ret === 'uint' ? UINT : ret === 'void' ? { base: 'void', ptr: 0 } : INT;
        }
        const [libName, libMethod] = expr.name.split('.') as [string, string?];
        const spec = libMethod ? this.libs.get(libName)?.methods[libMethod] : undefined;
        // EEPROM.get() stores raw bytes: the value has the type of the variable it fills
        if (expr.name === 'EEPROM.__raw') return this.typeOf(expr.args[2]!, locals);
        if (spec) return spec.ret === 'float' ? FLOAT : spec.ret === 'uint' ? UINT : spec.ret === 'void' ? { base: 'void', ptr: 0 } : INT;
        if (expr.name === 'sizeof') return INT;
        if (expr.name === 'String') return STRING;
        if (['abs', 'min', 'max', 'constrain'].includes(expr.name) && expr.args.some((a) => isFloatType(this.typeOf(a, locals)))) {
          return FLOAT;
        }
        if (Object.hasOwn(SERIAL_IN, expr.name)) return expr.name.startsWith('Serial.readString') ? STRING : INT;
        if (expr.name.startsWith('Serial.') || expr.name === 'pinMode' || expr.name === 'digitalWrite' || expr.name === 'analogWrite' || expr.name.startsWith('delay')) {
          return { base: 'void', ptr: 0 };
        }
        return expr.name === 'millis' || expr.name === 'micros' ? UINT : INT;
      }
      case 'unary': {
        const t = this.typeOf(expr.arg, locals);
        if (isObject(t)) throw this.fail(`'${expr.op}' is not supported on a String`);
        if (expr.op === '~' && isFloatType(t)) throw this.fail("'~' needs an integer");
        if (expr.op === '!') return INT;
        if (expr.op === '++' || expr.op === '--') return t;
        return promote(t);
      }
      case 'assign':
        return expr.target.index
          ? this.elementType(expr.target.name, locals)
          : this.typeOf({ kind: 'var', name: expr.target.name }, locals);
      case 'binary': {
        const l = this.typeOf(expr.left, locals);
        const r = this.typeOf(expr.right, locals);
        const compare = ['==', '!=', '<', '>', '<=', '>='].includes(expr.op);
        if (isObject(l) || isObject(r)) {
          if (expr.op === '+') return STRING;
          const other = isObject(l) ? r : l;
          if ((expr.op === '==' || expr.op === '!=') && (isObject(other) || isStringType(other))) return INT;
          throw this.fail(`'${expr.op}' is not supported on a String here`);
        }
        if (expr.op === '&&' || expr.op === '||') return INT;
        if (isFloatType(l) || isFloatType(r)) {
          if (l.ptr > 0 || r.ptr > 0 || !(compare || '+-*/'.includes(expr.op))) throw this.fail(`'${expr.op}' is not supported with float`);
          return compare ? INT : FLOAT;
        }
        if (compare) return INT;
        if (l.ptr > 0 || r.ptr > 0) {
          // only byte pointers need no scaling
          const p = l.ptr > 0 ? l : r;
          if ((expr.op !== '+' && expr.op !== '-') || !isStringType(p)) throw this.fail('Arithmetic on an array is not supported');
          return l.ptr > 0 && r.ptr > 0 ? INT : p;
        }
        if (expr.op === '<<' || expr.op === '>>') return promote(l);
        return l.base === 'uint' || r.base === 'uint' ? UINT : INT;
      }
      case 'ternary': {
        const a = this.typeOf(expr.thenExpr, locals);
        const b = this.typeOf(expr.elseExpr, locals);
        if (isObject(a) || isObject(b)) {
          this.requireText(expr.thenExpr, locals);
          this.requireText(expr.elseExpr, locals);
          if (isCharType(a) || isCharType(b)) throw this.fail('Both sides of ?: must be text');
          return STRING;
        }
        if (isFloatType(a) || isFloatType(b)) {
          if (a.ptr > 0 || b.ptr > 0) throw this.fail('Type mismatch between a number, text or array');
          return FLOAT;
        }
        if (a.ptr > 0 || b.ptr > 0) {
          const p = a.ptr > 0 ? a : b;
          this.checkConvert(expr.thenExpr, p, locals);
          this.checkConvert(expr.elseExpr, p, locals);
          return p;
        }
        if (isCharType(a) && isCharType(b)) return a;
        return a.base === 'uint' || b.base === 'uint' ? UINT : INT;
      }
    }
  }

  /** Puts the address of an assignable location in a0 and returns its type and access width */
  private genTarget(name: string, index: Expr | undefined, locals: Scope): { type: CType; byte: boolean } {
    const slot = this.lookup(name, locals);
    if (index) {
      const type = this.elementType(name, locals);
      if (slot.isConst && slot.isArray && type.ptr === 0) throw this.fail(`'${name}' is const`);
      this.genElementAddress(name, index, locals);
      return { type, byte: elemSize(type) === 1 };
    }
    if (slot.isArray) throw this.fail(`Cannot assign to array '${name}'`);
    if (slot.isConst && slot.type.ptr === 0) throw this.fail(`'${name}' is const`);
    this.emitAddress(slot, 'a0');
    return { type: slot.type, byte: false };
  }

  private genElementAddress(name: string, index: Expr, locals: Scope): void {
    const type = this.elementType(name, locals);
    const it = this.genValue(index, locals);
    if (isFloatType(it) || isObject(it)) throw this.fail('An array index must be an integer');
    if (elemSize(type) === 4) this.emit('  slli a0, a0, 2');
    this.push();
    this.genExpr({ kind: 'var', name }, locals);
    this.pop('t1');
    this.emit('  add a0, a0, t1');
  }

  /** a0 = t0 <op> a0 */
  private genOp(op: string, unsigned: boolean): void {
    const simple: Record<string, string> = {
      '+': 'add',
      '-': 'sub',
      '*': 'mul',
      '/': unsigned ? 'divu' : 'div',
      '%': unsigned ? 'remu' : 'rem',
      '&': 'and',
      '|': 'or',
      '^': 'xor',
      '<<': 'sll',
      '>>': unsigned ? 'srl' : 'sra',
    };
    const slt = unsigned ? 'sltu' : 'slt';
    if (op in simple) this.emit(`  ${simple[op]} a0, t0, a0`);
    else if (op === '<') this.emit(`  ${slt} a0, t0, a0`);
    else if (op === '>') this.emit(`  ${slt} a0, a0, t0`);
    else if (op === '<=' || op === '>=') {
      this.emit(op === '<=' ? `  ${slt} a0, a0, t0` : `  ${slt} a0, t0, a0`);
      this.emit('  xori a0, a0, 1');
    } else if (op === '==' || op === '!=') {
      this.emit('  xor a0, t0, a0');
      this.emit(`  ${op === '==' ? 'seqz' : 'snez'} a0, a0`);
    } else throw this.fail(`Unsupported operator '${op}'`);
  }

  private genExpr(expr: Expr, locals: Scope): void {
    switch (expr.kind) {
      case 'num':
        this.emit(`  li a0, ${expr.value}`);
        break;

      case 'str':
        this.emit(`  la a0, ${expr.label}`);
        break;

      case 'var': {
        const slot = this.lookup(expr.name, locals);
        if (slot.isArray || isObject(slot.type)) {
          this.emitAddress(slot, 'a0');
        } else if (slot.offset !== undefined) {
          this.emit(`  lw a0, ${slot.offset}(s0)`);
        } else {
          this.emit(`  la t0, ${slot.label}`);
          this.emit('  lw a0, 0(t0)');
        }
        break;
      }

      case 'index': {
        const type = this.elementType(expr.name, locals);
        this.genElementAddress(expr.name, expr.index, locals);
        this.emit(`  ${elemSize(type) === 1 ? 'lbu' : 'lw'} a0, 0(a0)`);
        break;
      }

      case 'cast':
        this.convert(this.genValue(expr.arg, locals), expr.type);
        break;

      case 'length':
        this.genValue(expr.arg, locals);
        this.rt('__s_len');
        break;

      case 'unary': {
        if (expr.op === '++' || expr.op === '--') {
          const delta = expr.op === '++' ? 1 : -1;
          if (expr.arg.kind !== 'var' && expr.arg.kind !== 'index') {
            throw this.fail(`Invalid target for '${expr.op}'`);
          }
          const t = this.typeOf(expr.arg, locals);
          if (t.ptr > 0 && !isStringType(t)) throw this.fail('Arithmetic on an array is not supported');
          const target = this.genTarget(expr.arg.name, expr.arg.kind === 'index' ? expr.arg.index : undefined, locals);
          this.emit('  mv t0, a0');
          this.emit(`  ${target.byte ? 'lbu' : 'lw'} t1, 0(t0)`);
          if (isFloatType(target.type)) {
            this.push();
            this.emit('  addi sp, sp, -4');
            this.emit('  sw t1, 0(sp)');
            this.emit('  mv a0, t1');
            this.emit(`  li a1, ${floatBits(delta)}`);
            this.rt('__f_add');
            this.pop('t1');
            this.pop('t0');
          } else {
            this.emit(`  addi a0, t1, ${delta}`);
            this.wrap(target.type);
          }
          this.emit(`  ${target.byte ? 'sb' : 'sw'} a0, 0(t0)`);
          if (expr.postfix) this.emit('  mv a0, t1');
          break;
        }
        if (expr.op === '!') {
          this.genCond(expr.arg, locals);
          this.emit('  seqz a0, a0');
          break;
        }
        const t = this.genValue(expr.arg, locals);
        if (expr.op === '-' && isFloatType(t)) {
          this.emit('  li t0, -2147483648');
          this.emit('  xor a0, a0, t0');
        } else if (expr.op === '-') this.emit('  neg a0, a0');
        else if (expr.op === '~') this.emit('  not a0, a0');
        break;
      }

      case 'assign': {
        const to = this.typeOf(expr, locals);
        const op = expr.op.slice(0, -1);
        if (isObject(to)) {
          if (op && op !== '+') throw this.fail(`'${expr.op}' is not supported on a String`);
          if (!op) this.requireText(expr.value, locals);
          this.genTarget(expr.target.name, expr.target.index, locals);
          this.push();
          this.genTempString([expr.value], locals);
          this.emit('  mv a1, a0');
          this.emit('  lw a0, 0(sp)');
          this.rt(op ? '__s_cat' : '__s_copy');
          this.pop('a0');
          break;
        }
        if (op && isObject(this.typeOf(expr.value, locals))) throw this.fail('A String cannot be used as a number');
        if (op && (isFloatType(to) || isFloatType(this.typeOf(expr.value, locals)))) {
          if (!'+-*/'.includes(op) || to.ptr > 0 || this.typeOf(expr.value, locals).ptr > 0) {
            throw this.fail(`'${expr.op}' is not supported with float`);
          }
          const target = this.genTarget(expr.target.name, expr.target.index, locals);
          this.push();
          this.convert(this.genValue(expr.value, locals), FLOAT);
          this.push();
          this.emit('  lw t0, 4(sp)');
          this.emit(`  ${target.byte ? 'lbu' : 'lw'} a0, 0(t0)`);
          this.convert(target.type, FLOAT);
          this.pop('a1');
          this.rt(`__f_${{ '+': 'add', '-': 'sub', '*': 'mul', '/': 'div' }[op as '+']}`);
          this.convert(FLOAT, target.type);
          this.pop('t0');
          this.emit(`  ${target.byte ? 'sb' : 'sw'} a0, 0(t0)`);
          break;
        }
        if (!op) this.checkConvert(expr.value, to, locals);
        else if (this.typeOf(expr.value, locals).ptr > 0 || (to.ptr > 0 && !(isStringType(to) && (op === '+' || op === '-')))) {
          throw this.fail('Arithmetic on an array or text is not supported');
        }
        const target = this.genTarget(expr.target.name, expr.target.index, locals);
        this.push();
        const from = this.genValue(expr.value, locals);
        this.pop('t0');
        if (op) {
          this.emit(`  ${target.byte ? 'lbu' : 'lw'} t1, 0(t0)`);
          const unsigned = to.base === 'uint' || (op !== '>>' && from.base === 'uint');
          this.emit('  mv t2, t0');
          this.emit('  mv t0, t1');
          this.genOp(op, unsigned);
          this.emit('  mv t0, t2');
          this.wrap(target.type);
        } else if (isFloatType(from) || isFloatType(target.type)) {
          this.emit('  addi sp, sp, -4');
          this.emit('  sw t0, 0(sp)');
          this.convert(from, target.type);
          this.pop('t0');
        } else this.wrap(target.type);
        this.emit(`  ${target.byte ? 'sb' : 'sw'} a0, 0(t0)`);
        break;
      }

      case 'binary': {
        if (expr.op === '&&' || expr.op === '||') {
          const and = expr.op === '&&';
          const shortLbl = this.newLabel(and ? 'and_f' : 'or_t');
          const endLbl = this.newLabel(and ? 'and_e' : 'or_e');
          this.genCond(expr.left, locals);
          this.branch(and ? 'beqz' : 'bnez', shortLbl);
          this.genCond(expr.right, locals);
          this.emit('  snez a0, a0');
          this.emit(`  j ${endLbl}`);
          this.emit(`${shortLbl}:`);
          this.emit(`  li a0, ${and ? 0 : 1}`);
          this.emit(`${endLbl}:`);
          break;
        }

        const result = this.typeOf(expr, locals);
        const lt = this.typeOf(expr.left, locals);
        const rt = this.typeOf(expr.right, locals);
        if (isObject(result)) {
          this.genTempString([expr.left, expr.right], locals);
          break;
        }
        if (isObject(lt) || isObject(rt)) {
          this.genTempString([expr.left], locals);
          this.push();
          this.genValue(expr.right, locals);
          this.emit('  mv a1, a0');
          this.pop('a0');
          this.rt('__s_eq');
          if (expr.op === '!=') this.emit('  seqz a0, a0');
          break;
        }
        if (isFloatType(lt) || isFloatType(rt)) {
          this.convert(this.genValue(expr.left, locals), FLOAT);
          this.push();
          this.convert(this.genValue(expr.right, locals), FLOAT);
          this.emit('  mv a1, a0');
          this.pop('a0');
          const arithmetic: Record<string, string> = { '+': 'add', '-': 'sub', '*': 'mul', '/': 'div' };
          if (expr.op in arithmetic) {
            this.rt(`__f_${arithmetic[expr.op]}`);
            break;
          }
          this.rt('__f_cmp'); // -1, 0, 1, or 2 when either side is not a number
          if (expr.op === '==') this.emit('  seqz a0, a0');
          else if (expr.op === '!=') this.emit('  snez a0, a0');
          else if (expr.op === '>') {
            this.emit('  xori a0, a0, 1');
            this.emit('  seqz a0, a0');
          } else if (expr.op === '>=') this.emit('  sltiu a0, a0, 2');
          else {
            this.emit('  addi a0, a0, 1');
            this.emit(expr.op === '<' ? '  seqz a0, a0' : '  sltiu a0, a0, 2');
          }
          break;
        }
        const l = this.genValue(expr.left, locals);
        this.push();
        const r = this.genValue(expr.right, locals);
        this.pop('t0');
        const unsigned = l.base === 'uint' && l.ptr === 0;
        const shift = expr.op === '<<' || expr.op === '>>';
        this.genOp(expr.op, unsigned || (!shift && r.base === 'uint' && r.ptr === 0));
        break;
      }

      case 'ternary': {
        const elseLbl = this.newLabel('tern_f');
        const endLbl = this.newLabel('tern_e');
        const result = this.typeOf(expr, locals);
        const side = (e: Expr) => {
          const t = this.genValue(e, locals);
          if (isFloatType(result)) this.convert(t, FLOAT);
        };
        this.genCond(expr.cond, locals);
        this.branch('beqz', elseLbl);
        side(expr.thenExpr);
        this.emit(`  j ${endLbl}`);
        this.emit(`${elseLbl}:`);
        side(expr.elseExpr);
        this.emit(`${endLbl}:`);
        break;
      }

      case 'call':
        this.genCall(expr, locals);
        break;
    }
  }

  private genCall(expr: Expr & { kind: 'call' }, locals: Scope): void {
    const name = expr.name;
    const n = expr.args.length;
    const fail = (message: string) => new CompileSyntaxError(expr.line, expr.col, message);
    const arity = (min: number, max = min) => {
      if (n < min || n > max) {
        throw fail(`'${name}' expects ${min === max ? min : `${min} to ${max}`} argument(s), got ${n}`);
      }
    };
    const fn = this.funcs.get(name);

    if (!fn && name === 'sizeof') {
      arity(1);
      const arg = expr.args[0]!;
      const slot = arg.kind === 'var' ? this.lookup(arg.name, locals) : null;
      const bytes = slot ? slot.size * (isObject(slot.type) ? 1 : elemSize(slot.type)) : elemSize(this.typeOf(arg, locals));
      this.emit(`  li a0, ${bytes}`);
      return;
    }
    if (!fn && this.genExtra(expr, locals)) return;

    // Non-local jumps for try/except: the buffer is an int array, three words per handler
    if (!fn && (name === '__setjmp' || name === '__longjmp')) {
      arity(2);
      this.genValue(expr.args[0]!, locals);
      this.emit('  addi sp, sp, -4');
      this.emit('  sw a0, 0(sp)');
      this.genValue(expr.args[1]!, locals);
      this.emit('  slli a1, a0, 2');
      this.emit('  lw a0, 0(sp)');
      this.emit('  addi sp, sp, 4');
      this.emit('  add a0, a0, a1');
      this.usesJump = true;
      this.emit(`  call _rt${name}`);
      return;
    }

    if (!fn && name === 'Serial.begin') {
      // Baud ignored for virtual UART
      arity(1, 2);
      return;
    }
    if (!fn && (name === 'Serial.print' || name === 'Serial.println')) {
      const newline = name === 'Serial.println';
      arity(newline ? 0 : 1, 2);
      const value = expr.args[0];
      if (n === 2) this.genFormatted(value!, expr.args[1]!, locals);
      else if (value) {
        const t = this.genValue(value, locals);
        if (isFloatType(t)) {
          this.rt('__f_print');
        } else if (isObject(t)) {
          this.emit('  call _rt_uart_print_str');
        } else if (isCharType(t)) {
          this.emit('  li t0, 0x40000088');
          this.emit('  sw a0, 0(t0)');
        } else {
          if (t.ptr > 0 && !isStringType(t)) throw fail('Cannot print an array; print its elements');
          const kind = t.ptr > 0 ? 'str' : t.base === 'uint' ? 'uint' : 'int';
          this.emit(`  call _rt_uart_print_${kind}`);
        }
      }
      if (newline) {
        this.emit('  li a0, 10');
        this.emit('  li t0, 0x40000088');
        this.emit('  sw a0, 0(t0)');
      }
      return;
    }

    if (!fn && name === 'Serial.write') {
      arity(1);
      const t = this.genValue(expr.args[0]!, locals);
      if (isObject(t) || isStringType(t)) this.emit('  call _rt_uart_print_str');
      else {
        this.emit('  li t0, 0x40000088');
        this.emit('  sw a0, 0(t0)');
      }
      return;
    }

    if (!fn && Object.hasOwn(SERIAL_IN, name)) {
      arity(SERIAL_IN[name]!);
      this.usesLib = true;
      for (const arg of expr.args) {
        const t = this.genValue(arg, locals);
        if (isObject(t) || t.ptr > 0) throw fail(`'${name}' expects a character`);
        this.push();
      }
      if (n) this.pop('a0');
      this.rt(`__serial_${name.slice('Serial.'.length)}`);
      if (name.startsWith('Serial.readString')) {
        // the next call overwrites the function's return buffer
        const off = this.newTemp();
        this.emit('  mv a1, a0');
        this.emit(`  addi a0, s0, ${off}`);
        this.rt('__s_copy');
        this.emit(`  addi a0, s0, ${off}`);
      }
      return;
    }

    if (!fn && name === 'String') {
      if (n > 1) throw fail('String() with a format argument is not supported');
      this.genTempString(expr.args, locals);
      return;
    }

    const [cls, method] = name.split('.') as [string, string?];
    const extraLib = this.libs.get(cls);
    if (method && extraLib) {
      this.genExtraLibCall(extraLib, method, expr, locals);
      return;
    }
    if (method && Object.hasOwn(LIB_METHODS, cls)) {
      arity(...LIB_METHODS[cls]![method]!);
      this.genLibCall(cls, method, expr, locals);
      return;
    }

    if (!fn && !Object.hasOwn(BUILTINS, name)) throw fail(`Unknown function '${name}'`);
    const given = expr.args.length;
    const args = fn ? [...expr.args, ...fn.params.slice(given).flatMap((p) => (p.init ? [p.init] : []))] : expr.args;
    if (fn && args.length !== fn.params.length) arity(fn.params.length);
    if (!fn) arity(BUILTINS[name]!);

    const float = !fn && isFloatType(this.typeOf(expr, locals));
    args.forEach((arg, i) => {
      const param = fn?.params[i];
      if (param) this.genConverted(arg, param.type, locals);
      else {
        const t = this.genValue(arg, locals);
        if (isObject(t)) throw fail(`'${name}' does not take a String`);
        if (float) this.convert(t, FLOAT);
        else if (isFloatType(t)) this.convert(t, INT);
      }
      this.push();
    });
    for (let i = args.length - 1; i >= 0; i--) this.pop(`a${i}`);
    if (float) return this.rt(`__f_${name}`);
    if (!fn && name === 'delay' && this.toneDelay && !this.inRuntime) return this.rt('__tone_delay');
    this.emit(`  call ${fn ? `${this.inRuntime ? '_rt_' : 'fn_'}${name}` : `_rt_${name}`}`);
    if (fn && isObject(fn.ret)) {
      // the next call of the same function overwrites its return buffer
      const off = this.newTemp();
      this.emit('  mv a1, a0');
      this.emit(`  addi a0, s0, ${off}`);
      this.rt('__s_copy');
      this.emit(`  addi a0, s0, ${off}`);
    }
  }

  /** Calls a helper of EXTRA_RUNTIME (or sprintf and friends); false when `expr` is not one */
  private genExtra(expr: Expr & { kind: 'call' }, locals: Scope): boolean {
    const name = expr.name;
    const fail = (message: string) => new CompileSyntaxError(expr.line, expr.col, message);
    if (name === 'sprintf' || name === 'snprintf') {
      const at = name === 'sprintf' ? 1 : 2;
      if (expr.args.length <= at) throw fail(`'${name}' needs a buffer and a format`);
      this.genFormat(expr.args[0]!, expr.args.slice(at), locals, expr);
      return true;
    }
    if (name === 'Serial.printf') {
      const off = this.newTemp();
      this.emit(`  addi a0, s0, ${off}`);
      this.emit('  sb zero, 0(a0)');
      const label = `__p${off}`;
      locals.set(label, { type: { base: 'char', ptr: 0 }, isArray: true, isConst: false, size: STRING_BYTES, offset: off });
      this.genFormat({ kind: 'var', name: label }, expr.args, locals, expr);
      this.emit(`  addi a0, s0, ${off}`);
      this.emit('  call _rt_uart_print_str');
      locals.delete(label);
      return true;
    }
    if (!Object.hasOwn(EXTRA_FUNCTIONS, name)) return false;
    const forms = EXTRA_FUNCTIONS[name]!;
    const form = forms.find((f) => f.args.length === expr.args.length);
    if (!form) throw fail(`'${name}' has the wrong number of arguments`);
    this.callExtra(form.fn, form.args, expr.args, locals, fail);
    if (form.ret === 'String') {
      const off = this.newTemp();
      this.emit('  mv a1, a0');
      this.emit(`  addi a0, s0, ${off}`);
      this.rt('__s_copy');
      this.emit(`  addi a0, s0, ${off}`);
    }
    return true;
  }

  private callExtra(fn: string, kinds: string, args: Expr[], locals: Scope, fail: (m: string) => Error): void {
    // __s_cat and __s_len live in the soft runtime itself
    if (!fn.startsWith('__s_')) this.usesExtra = true;
    args.forEach((arg, i) => {
      const t = this.genValue(arg, locals);
      const text = isObject(t) || t.ptr > 0;
      if (kinds[i] === 's') {
        if (!text) throw fail('Text expected here');
      } else {
        if (text) throw fail('A number expected here, not text');
        if (kinds[i] === 'f') this.convert(t, FLOAT);
        else if (isFloatType(t)) this.convert(t, INT);
      }
      this.push();
    });
    for (let i = args.length - 1; i >= 0; i--) this.pop(`a${i}`);
    this.rt(fn);
  }

  /** printf-style: appends to `buffer` (emptied first), one helper call per part of the constant format */
  private genFormat(buffer: Expr, args: Expr[], locals: Scope, expr: Expr & { kind: 'call' }): void {
    const fail = (message: string) => new CompileSyntaxError(expr.line, expr.col, message);
    const [format, ...values] = args;
    const parts = format?.kind === 'str' ? parseFormat(format.raw) : null;
    if (!parts) throw fail('The format must be a text constant using %d %u %x %X %c %s %f');
    if (parts.filter((p) => 'spec' in p).length !== values.length) throw fail('The format and the number of values differ');
    const num = (value: number): Expr => ({ kind: 'num', value, type: INT });
    this.genValue(buffer, locals);
    this.emit('  sb zero, 0(a0)');
    let next = 0;
    for (const part of parts) {
      if ('text' in part) {
        const label = `_fmt_${this.formatStrings.length}`;
        this.formatStrings.push({ label, raw: `"${part.text}"` });
        this.callExtra('__s_cat', 'ss', [buffer, { kind: 'str', label, raw: `"${part.text}"` }], locals, fail);
        continue;
      }
      const value = values[next++]!;
      const zero = num(part.zero ? 1 : 0);
      const width = num(part.width);
      if (part.spec === 's') this.callExtra('__fmt_str', 'ssi', [buffer, value, width], locals, fail);
      else if (part.spec === 'c') this.callExtra('__fmt_char', 'si', [buffer, value], locals, fail);
      else if (part.spec === 'f') this.callExtra('__fmt_float', 'sfiii', [buffer, value, num(part.precision ?? 6), width, zero], locals, fail);
      else if (part.spec === 'd' || part.spec === 'i') this.callExtra('__fmt_int', 'siii', [buffer, value, width, zero], locals, fail);
      else {
        const base = part.spec === 'u' ? 10 : part.spec === 'o' ? 8 : part.spec === 'b' ? 2 : 16;
        this.callExtra('__fmt_base', 'siiiii', [buffer, value, num(base), width, zero, num(part.spec === 'X' ? 1 : 0)], locals, fail);
      }
    }
  }

  /** `Serial.print(value, format)`: a base for integers, decimal places for floats */
  private genFormatted(value: Expr, format: Expr, locals: Scope): void {
    const fail = (message: string) => this.fail(message);
    const off = this.newTemp();
    this.emit(`  addi a0, s0, ${off}`);
    this.emit('  sb zero, 0(a0)');
    const label = `__p${off}`;
    locals.set(label, { type: { base: 'char', ptr: 0 }, isArray: true, isConst: false, size: STRING_BYTES, offset: off });
    const buffer: Expr = { kind: 'var', name: label };
    const num = (v: number): Expr => ({ kind: 'num', value: v, type: INT });
    const t = this.typeOf(value, locals);
    const names = { HEX: 16, DEC: 10, OCT: 8, BIN: 2 } as const;
    const fmt = format.kind === 'var' && Object.hasOwn(names, format.name) ? num(names[format.name as keyof typeof names]) : format;
    if (isFloatType(t)) this.callExtra('__fmt_float', 'sfiii', [buffer, value, fmt, num(0), num(0)], locals, fail);
    else if (fmt.kind === 'num' && fmt.value === 10) this.callExtra('__fmt_int', 'siii', [buffer, value, num(0), num(0)], locals, fail);
    else this.callExtra('__fmt_base', 'siiiii', [buffer, value, fmt, num(0), num(0), num(1)], locals, fail);
    this.emit(`  addi a0, s0, ${off}`);
    this.emit('  call _rt_uart_print_str');
    locals.delete(label);
  }

  private genLibCall(cls: string, method: string, expr: Expr & { kind: 'call' }, locals: Scope): void {
    this.usesLib = true;
    const obj = expr.obj;
    const num = (value: number): Expr => ({ kind: 'num', value, type: INT });
    let fn = `__${cls === 'Wire' ? 'wire' : cls === 'Servo' ? 'servo' : 'lcd'}_${method}`;
    let args = obj ? [num(obj.index), ...expr.args] : [...expr.args];
    if (cls === 'Wire') {
      if (method === 'endTransmission' && args.length === 0) args = [num(1)];
      if (method === 'write') {
        const t = this.typeOf(args[0]!, locals);
        if (isObject(t) || isStringType(t)) fn = '__wire_write_str';
      }
    } else if (cls === 'LiquidCrystal_I2C') {
      const [addr, cols] = obj!.args;
      if (method === 'init') args.push(addr!, cols!);
      if (method === 'backlight') args.push(addr!);
    }
    args.forEach((arg, i) => {
      if (fn === '__lcd_print' && i === 1) this.genTempString([arg], locals);
      else {
        const t = this.genValue(arg, locals);
        if (isFloatType(t)) this.convert(t, INT);
        else if (isObject(t) && fn !== '__wire_write_str') throw this.fail(`'${cls}.${method}()' does not take a String`);
      }
      this.push();
    });
    for (let i = args.length - 1; i >= 0; i--) this.pop(`a${i}`);
    this.rt(fn);
  }

  private genExtraLibCall(lib: ExtraLib, method: string, expr: Expr & { kind: 'call' }, locals: Scope): void {
    const fail = (message: string) => new CompileSyntaxError(expr.line, expr.col, message);
    const num = (value: number): Expr => ({ kind: 'num', value, type: INT });
    const raw = method === '__raw';
    const spec = raw ? { fn: '__ee_load', min: 3, max: 3 } : lib.methods[method]!;
    const given = expr.args.length;
    if (given < spec.min || given > spec.max) throw fail(`'${lib.name}.${method}()' has the wrong number of arguments`);
    this.usesLib = true;
    if ('ignore' in spec && spec.ignore) return;
    let user: Expr[] = [...expr.args, ...(('defaults' in spec && spec.defaults) || []).slice(given - spec.min).map(num)];
    if (lib.name === 'EEPROM' && (method === 'get' || method === 'put')) {
      const value = user[1]!;
      const t = this.typeOf(value, locals);
      if (isObject(t) || t.ptr > 0) throw fail(`EEPROM.${method}() works on single numbers only`);
      const size = num(elemSize(t));
      if (method === 'put') user = [user[0]!, value, size];
      else {
        if (value.kind !== 'var' && value.kind !== 'index') throw fail('EEPROM.get() needs a variable');
        const call: Expr = { kind: 'call', name: 'EEPROM.__raw', args: [user[0]!, size, value], line: expr.line, col: expr.col };
        const target = value.kind === 'var' ? { name: value.name } : { name: value.name, index: value.index };
        this.genValue({ kind: 'assign', op: '=', target, value: call }, locals);
        return;
      }
    }
    if (raw) user = user.slice(0, 2);
    const obj = expr.obj;
    if (lib.name === 'Adafruit_SSD1306' && (method === 'print' || method === 'println')) {
      const index = num(obj!.index);
      if (expr.args.length) {
        this.genValue(index, locals);
        this.push();
        this.genTempString(expr.args, locals);
        this.push();
        this.pop('a1');
        this.pop('a0');
        this.rt('__oled_print');
      }
      if (method === 'println') {
        this.genValue(index, locals);
        this.push();
        this.genValue(num(10), locals);
        this.push();
        this.pop('a1');
        this.pop('a0');
        this.rt('__oled_write');
      }
      return;
    }
    // Stepper keeps state per object; the other libraries only need the constructor's pins
    const own = lib.indexed === undefined ? (obj?.args ?? []) : [num(obj!.index), ...obj!.args.slice(0, lib.indexed)];
    const args = [...(lib.name === 'Stepper' ? [num(obj!.index)] : []), ...own, ...user];
    args.forEach((arg, i) => {
      const t = this.genValue(arg, locals);
      if (isObject(t)) throw fail(`'${lib.name}.${method}()' does not take a String`);
      const bits = method === 'put' && i === 1;
      if (isFloatType(t) && !bits) this.convert(t, INT);
      this.push();
    });
    for (let i = args.length - 1; i >= 0; i--) this.pop(`a${i}`);
    this.rt(spec.fn);
  }

  private emitRuntimeLibrary(): void {
    if (this.usesJump) {
      this.lines.push('_rt__setjmp:', '  sw ra, 0(a0)', '  sw sp, 4(a0)', '  sw s0, 8(a0)', '  li a0, 0', '  ret');
      this.lines.push('_rt__longjmp:', '  lw ra, 0(a0)', '  lw sp, 4(a0)', '  lw s0, 8(a0)', '  li a0, 1', '  ret');
    }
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
  andi t3, a0, 31
  slli t3, t3, 2
  li t4, 0x40000100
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

_rt_uart_print_uint:
  addi sp, sp, -48
  li t0, 0x40000088
  j _upi_pos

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

_rt___rx_avail:
  li t0, 0x40000300
  lw a0, 0(t0)
  lw t1, 4(t0)
  sub a0, a0, t1
  ret

_rt___rx_peek:
  li t0, 0x40000300
  lw t1, 0(t0)
  lw t2, 4(t0)
  li a0, -1
  beq t1, t2, _rxp_done
  andi t2, t2, 63
  add t0, t0, t2
  lw a0, 16(t0)
  andi a0, a0, 255
_rxp_done:
  ret

_rt___rx_take:
  li t0, 0x40000300
  lw t1, 4(t0)
  addi t1, t1, 1
  sw t1, 4(t0)
  ret

_rt___np_latch:
  slli a3, a3, 2
  add a2, a2, a3
  slli a0, a0, 3
  li t0, 0x400003c0
  add t0, t0, a0
  sw a2, 4(t0)
  sw a1, 0(t0)
  ret

_rt___servo_us:
  slli a0, a0, 2
  li t0, 0x40000380
  add t0, t0, a0
  sw a1, 0(t0)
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
    const fnMacros = new Map<string, FnMacro>();
    const libs = activeExtraLibs(source, TYPE_WORDS);
    // DallasTemperature drives the bus with the OneWire routines
    if (libs.has('DallasTemperature') && !libs.has('OneWire')) libs.delete('DallasTemperature');
    const pre = preprocess(source, board, fnMacros, libs);
    if (libs.has('DHT') && !/\bisnan\b\s*\([^)]*\)\s*\{|#\s*define\s+isnan\b/.test(source)) {
      fnMacros.set('isnan', { params: ['x'], body: tokenize('((x) != (x))').slice(0, -1) });
    }
    for (const [name, [params, body]] of Object.entries(BUILTIN_FN_MACROS)) {
      // a sketch that defines its own function or macro of that name keeps it
      if (fnMacros.has(name) || new RegExp(`\\b${TYPE_WORDS}[\\s*&]+${name}\\s*\\(`).test(pre)) continue;
      fnMacros.set(name, { params, body: tokenize(body).slice(0, -1) });
    }
    const structFail = (at: { line: number; col: number }, message: string): never => {
      throw new CompileSyntaxError(at.line, at.col, message);
    };
    const lowered = lowerStructs(lowerEnums(expandFnMacros(tokenize(pre), fnMacros)), structFail);
    const tokens = lowerGrids(lowerInterrupts(lowered, tokenize));
    const parser = new CParser(tokens);
    parser.libs = libs;
    parser.parseProgram();
    const gen = new CodeGenerator();
    gen.libs = libs;
    const macros: Record<string, string> = board?.macros ?? {};
    if (macros.__SDA && macros.__SCL) gen.i2cPins = [Number(macros.__SDA), Number(macros.__SCL)];
    if (macros.MOSI && macros.MISO && macros.SCK) gen.spiPins = [Number(macros.MOSI), Number(macros.MISO), Number(macros.SCK)];
    gen.toneDelay = /\btone\s*\([^;]*,[^;,]*,[^;]*;/.test(pre) && !parser.definesFunction('tone');
    const assembly = gen.generate(parser);
    return { ok: true, assembly, errors: [], debug: gen.debugInfo(parser) };
  } catch (err) {
    const errors: CompileError[] =
      err instanceof CompileSyntaxError
        ? [{ line: err.line, col: err.col, message: err.message }]
        : [{ line: 1, col: 1, message: err instanceof Error ? err.message : String(err) }];
    return { ok: false, assembly: '', errors };
  }
}
