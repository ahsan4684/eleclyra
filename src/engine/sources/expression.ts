/**
 * Small safe arithmetic language for the behavioural source. No `eval` / `Function`: the text is parsed into closures
 * that can only read the variables v1, v2, t and call the math functions listed below.
 */
export type Expr = (v1: number, v2: number, t: number) => number;

const MAX_LENGTH = 500;
const MAX_DEPTH = 40;

const FUNCTIONS = new Map<string, [arity: number, f: (...a: number[]) => number]>([
  ['sin', [1, Math.sin]],
  ['cos', [1, Math.cos]],
  ['tan', [1, Math.tan]],
  ['atan', [1, Math.atan]],
  ['tanh', [1, Math.tanh]],
  ['sqrt', [1, (x) => Math.sqrt(Math.max(0, x!))]],
  ['abs', [1, Math.abs]],
  ['exp', [1, (x) => Math.exp(Math.min(50, x!))]],
  ['ln', [1, (x) => Math.log(Math.max(1e-30, x!))]],
  ['log10', [1, (x) => Math.log10(Math.max(1e-30, x!))]],
  ['floor', [1, Math.floor]],
  ['round', [1, Math.round]],
  ['sign', [1, Math.sign]],
  ['step', [1, (x) => (x! > 0 ? 1 : 0)]],
  ['min', [2, Math.min]],
  ['max', [2, Math.max]],
  ['pow', [2, Math.pow]],
  ['limit', [3, (x, lo, hi) => Math.min(hi!, Math.max(lo!, x!))]],
  ['if', [3, (c, a, b) => (c! !== 0 ? a! : b!)]],
]);

const PRECEDENCE: Array<Array<[string, (a: number, b: number) => number]>> = [
  [['||', (a, b) => Number(a !== 0 || b !== 0)]],
  [['&&', (a, b) => Number(a !== 0 && b !== 0)]],
  [
    ['<=', (a, b) => Number(a <= b)],
    ['>=', (a, b) => Number(a >= b)],
    ['==', (a, b) => Number(a === b)],
    ['!=', (a, b) => Number(a !== b)],
    ['<', (a, b) => Number(a < b)],
    ['>', (a, b) => Number(a > b)],
  ],
  [
    ['+', (a, b) => a + b],
    ['-', (a, b) => a - b],
  ],
  [
    ['*', (a, b) => a * b],
    ['/', (a, b) => a / b],
    ['%', (a, b) => a % b],
  ],
];

/** Throws an Error with a short message when the text is not a valid expression. */
export function compileExpression(text: string): Expr {
  if (text.length > MAX_LENGTH) throw new Error(`Expression is longer than ${MAX_LENGTH} characters`);
  const tokens = text.match(/(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_]\w*|<=|>=|==|!=|&&|\|\||\S/g) ?? [];
  let pos = 0;
  let depth = 0;
  const peek = () => tokens[pos];
  const expect = (t: string) => {
    if (tokens[pos++] !== t) throw new Error(`Expected "${t}"`);
  };

  const ternary = (): Expr => {
    if (++depth > MAX_DEPTH) throw new Error('Expression is nested too deeply');
    let out = binary(0);
    if (peek() === '?') {
      pos++;
      const cond = out;
      const a = ternary();
      expect(':');
      const b = ternary();
      out = (x, y, t) => (cond(x, y, t) !== 0 ? a(x, y, t) : b(x, y, t));
    }
    depth--;
    return out;
  };

  const binary = (level: number): Expr => {
    const ops = PRECEDENCE[level];
    if (!ops) return unary();
    let left = binary(level + 1);
    for (;;) {
      const op = ops.find(([name]) => name === peek());
      if (!op) return left;
      pos++;
      const l = left;
      const r = binary(level + 1);
      const f = op[1];
      left = (x, y, t) => f(l(x, y, t), r(x, y, t));
    }
  };

  const unary = (): Expr => {
    if (peek() === '-' || peek() === '+') {
      if (++depth > MAX_DEPTH) throw new Error('Expression is nested too deeply');
      const negate = tokens[pos++] === '-';
      const a = unary();
      depth--;
      return negate ? (x, y, t) => -a(x, y, t) : a;
    }
    const base = primary();
    if (peek() !== '^') return base;
    pos++;
    const exp = unary();
    return (x, y, t) => Math.pow(base(x, y, t), exp(x, y, t));
  };

  const primary = (): Expr => {
    const tok = tokens[pos++];
    if (tok === undefined) throw new Error('Unexpected end of expression');
    if (tok === '(') {
      const inner = ternary();
      expect(')');
      return inner;
    }
    if (/^[\d.]/.test(tok)) {
      const n = Number(tok);
      if (!Number.isFinite(n)) throw new Error(`Bad number "${tok}"`);
      return () => n;
    }
    const name = tok.toLowerCase();
    if (name === 'v1') return (x) => x;
    if (name === 'v2') return (_x, y) => y;
    if (name === 't') return (_x, _y, t) => t;
    if (name === 'pi') return () => Math.PI;
    const fn = FUNCTIONS.get(name);
    if (!fn) throw new Error(`Unknown name "${tok}"`);
    const [arity, f] = fn;
    expect('(');
    const args: Expr[] = [ternary()];
    while (peek() === ',') {
      pos++;
      args.push(ternary());
    }
    expect(')');
    if (args.length !== arity) throw new Error(`${name}() takes ${arity} argument(s)`);
    return (x, y, t) => f(...args.map((a) => a(x, y, t)));
  };

  const root = ternary();
  if (pos !== tokens.length) throw new Error(`Unexpected "${tokens[pos]}"`);
  return root;
}
