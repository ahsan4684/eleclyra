/** Data model of the block programming editor. Blocks generate Arduino-style C (see generate.ts). */

export const BLOCK_LIMITS = {
  maxBlocks: 300,
  /** Statement lists nested inside each other (setup/loop count as 1). */
  maxDepth: 6,
  /** Values nested inside each other, e.g. (a + (b * c)) is 3. */
  maxExprDepth: 6,
  maxVariables: 32,
  maxTextChars: 80,
  maxFileChars: 256 * 1024,
} as const;

export const PIN_MODES = ['OUTPUT', 'INPUT', 'INPUT_PULLUP'] as const;
export const MATH_OPS = ['+', '-', '*', '/', '%'] as const;
export const COMPARE_OPS = ['==', '!=', '<', '<=', '>', '>='] as const;
export const LOGIC_OPS = ['&&', '||'] as const;

/** Built-in values that take other values, with the number they take. */
export const FUNCTIONS = { random: 2, map: 5, constrain: 3, min: 2, max: 2, abs: 1 } as const;
export type FunctionName = keyof typeof FUNCTIONS;

export type PinModeName = (typeof PIN_MODES)[number];
export type MathOp = (typeof MATH_OPS)[number];
export type CompareOp = (typeof COMPARE_OPS)[number];
export type LogicOp = (typeof LOGIC_OPS)[number];

export type Expr =
  | { kind: 'num'; value: number }
  | { kind: 'level'; value: 'HIGH' | 'LOW' }
  | { kind: 'var'; name: string }
  | { kind: 'digitalRead'; pin: string }
  | { kind: 'analogRead'; pin: string }
  | { kind: 'millis' }
  | { kind: 'micros' }
  | { kind: 'serialAvailable' }
  | { kind: 'serialRead' }
  | { kind: 'call'; fn: FunctionName; args: Expr[] }
  | { kind: 'math'; op: MathOp; left: Expr; right: Expr }
  | { kind: 'compare'; op: CompareOp; left: Expr; right: Expr }
  | { kind: 'logic'; op: LogicOp; left: Expr; right: Expr }
  | { kind: 'not'; arg: Expr };

export type ExprKind = Expr['kind'];

export type StmtBody =
  | { kind: 'pinMode'; pin: string; mode: PinModeName }
  | { kind: 'digitalWrite'; pin: string; value: Expr }
  | { kind: 'pwmWrite'; pin: string; value: Expr }
  | { kind: 'wait'; ms: Expr }
  | { kind: 'printText'; text: string; newline: boolean }
  | { kind: 'printValue'; value: Expr; newline: boolean }
  | { kind: 'setVar'; name: string; value: Expr }
  | { kind: 'changeVar'; name: string; by: Expr }
  | { kind: 'if'; cond: Expr; then: Stmt[]; else: Stmt[] | null }
  | { kind: 'repeat'; count: Expr; body: Stmt[] }
  | { kind: 'while'; cond: Expr; body: Stmt[] }
  /** Counts a variable from `from` up to and including `to` */
  | { kind: 'for'; name: string; from: Expr; to: Expr; body: Stmt[] }
  | { kind: 'break' }
  | { kind: 'tone'; pin: string; freq: Expr; ms: Expr }
  | { kind: 'noTone'; pin: string };

/** `id` only lives in memory (React keys and editing); it is not saved. */
export type Stmt = StmtBody & { id: number };
export type StmtKind = Stmt['kind'];

export interface Variable {
  name: string;
  initial: number;
}

export interface Program {
  variables: Variable[];
  setup: Stmt[];
  loop: Stmt[];
}

let idCounter = 1;
export const nextId = (): number => idCounter++;

export const withId = <T extends StmtBody>(body: T): T & { id: number } => ({ ...body, id: nextId() });

export const num = (value: number): Expr => ({ kind: 'num', value });

export const INT_MIN = -2147483648;
export const INT_MAX = 2147483647;

export const clampInt = (n: number): number => Math.min(INT_MAX, Math.max(INT_MIN, Math.trunc(n)));

/** A pin is a number (13) or the name printed on the board (A0, LED_BUILTIN, PA5). */
export const PIN_PATTERN = /^(\d{1,2}|[A-Z][A-Z0-9_]{0,11})$/;

const RESERVED_NAMES = new Set(
  (
    'abs analog analogread analogwrite and asm auto bool boolean break byte case catch char class const constrain ' +
    'continue default delay delete digitalread digitalwrite do double else enum explicit export extern false float ' +
    'for friend goto if index inline int j0 j1 jn long loop main map max micros millis min mutable namespace new not ' +
    'operator or pinmode private protected public random register return setup short signed sizeof static string ' +
    'struct switch template this throw true try typedef typeid typename union unsigned using virtual void volatile ' +
    'while word xor y0 y1 yn delaymicroseconds tone notone interrupts blkrandom blkseed int8_t uint8_t int32_t uint32_t int16_t uint16_t size_t'
  ).split(' '),
);

/** Returns why a variable name cannot be used, or null when it is fine. */
export function variableNameProblem(name: string): string | null {
  if (!/^[a-z][A-Za-z0-9_]{0,23}$/.test(name)) {
    return 'Start with a small letter, then letters, numbers or _ (24 characters at most).';
  }
  if (RESERVED_NAMES.has(name.toLowerCase())) return `"${name}" is a word the language already uses.`;
  if (/^rep\d+(Max)?$/.test(name)) return `"${name}" is used by repeat blocks.`;
  return null;
}

/** Keeps printed text to plain printable ASCII (the simulated serial port sends one byte per character). */
export function cleanText(text: string): string {
  return text.replace(/[^\x20-\x7e]/g, '?').slice(0, BLOCK_LIMITS.maxTextChars);
}

/** The blocks placed inside a block, with the name of each slot. */
export function childLists(s: Stmt): Array<{ branch: 'then' | 'else' | 'body'; list: Stmt[] }> {
  if (s.kind === 'if') {
    const out: Array<{ branch: 'then' | 'else' | 'body'; list: Stmt[] }> = [{ branch: 'then', list: s.then }];
    if (s.else) out.push({ branch: 'else', list: s.else });
    return out;
  }
  if (s.kind === 'repeat' || s.kind === 'while' || s.kind === 'for') return [{ branch: 'body', list: s.body }];
  return [];
}

/** The values directly inside a value. */
export function exprChildren(e: Expr): Expr[] {
  if (e.kind === 'math' || e.kind === 'compare' || e.kind === 'logic') return [e.left, e.right];
  if (e.kind === 'not') return [e.arg];
  return e.kind === 'call' ? e.args : [];
}

export function emptyProgram(): Program {
  return { variables: [], setup: [], loop: [] };
}

/** The program a new editor starts with: blink the on-board LED. */
export function starterProgram(): Program {
  const write = (value: 'HIGH' | 'LOW'): Stmt =>
    withId({ kind: 'digitalWrite', pin: 'LED_BUILTIN', value: { kind: 'level', value } });
  return {
    variables: [],
    setup: [withId({ kind: 'pinMode', pin: 'LED_BUILTIN', mode: 'OUTPUT' })],
    loop: [write('HIGH'), withId({ kind: 'wait', ms: num(500) }), write('LOW'), withId({ kind: 'wait', ms: num(500) })],
  };
}
