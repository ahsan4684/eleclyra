/**
 * MicroPython subset -> Arduino-style C for the built-in compiler. Every construct is either translated with Python's
 * meaning or rejected with a line number; errors that only show at run time stop the program and print the line.
 */
import { assembleRv32im } from '../engine/mcu/assembler.ts';
import { compileArduinoCToRv32, type CompileError } from '../engine/mcu/compiler.ts';
import { pyBoard, type PyBoard } from './boards.ts';
import { parsePython, PyError, type Expr, type Stmt } from './parser.ts';

export interface PythonResult {
  ok: boolean;
  /** Generated sketch; empty when there are errors */
  code: string;
  errors: CompileError[];
  warnings: string[];
}

/** 'int' | 'float' | 'bool' | 'str' | 'none' | 'pin' | 'pwm' | 'adc' | 'list:T'; '?' = not known yet */
type T = string;
interface Val {
  c: string;
  t: T;
}
type Def = Extract<Stmt, { k: 'def' }>;
interface Fn {
  def: Def;
  index: number;
  locals: Set<string>;
  globals: Set<string>;
  calls: Set<string>;
  /** C name */
  c: string;
  /** Class of a method */
  cls?: Cls;
}
interface Cls {
  name: string;
  index: number;
  attrs: Set<string>;
}
/** Most objects one class can create */
const OBJ_CAP = 16;
const isObj = (t: T): boolean => t.startsWith('obj:');
interface Scope {
  fn: Fn | null;
  assigned: Set<string>;
  decls: string[];
  loops: number;
  /** Enclosing try statements: saved handler depth, loop depth they were opened at, and whether they have finally */
  tries: Array<{ h: string; loops: number; final: boolean }>;
  /** Inside an except block */
  handling?: boolean;
}

/** Exceptions a program can raise, and what each name catches besides itself */
const EXCEPTIONS: Record<string, string[]> = {
  Exception: [], ValueError: [], TypeError: [], OSError: [], ZeroDivisionError: [], OverflowError: [], IndexError: [], KeyError: [],
  MemoryError: [], RecursionError: [], NotImplementedError: [], RuntimeError: ['RecursionError', 'NotImplementedError'],
  ArithmeticError: ['ZeroDivisionError', 'OverflowError'], LookupError: ['IndexError', 'KeyError'],
};
/** How many try blocks can be active at once */
const TRY_CAP = 8;

/** Used instead of the plain `fail` helper when the program has try statements */
const CATCHING_FAIL = `const char *pyrt_exc;
const char *pyrt_msg;
int pyrt_excline;
int pyrt_hn;
int pyrt_jmp[${TRY_CAP * 3}];
void pyrt_throw(const char *what, const char *msg, int line) {
  if (pyrt_hn > 0) {
    pyrt_exc = what;
    pyrt_msg = msg;
    pyrt_excline = line;
    pyrt_hn = pyrt_hn - 1;
    __longjmp(pyrt_jmp, pyrt_hn * 3);
  }
  Serial.print(what);
  Serial.println(line);
  while (1) { }
}
int pyrt_isa(const char *what, const char *name) {
  int i = 0;
  while (name[i] != 0) {
    if (what[i] != name[i]) return 0;
    i = i + 1;
  }
  return what[i] == ' ' || what[i] == ':';
}
void pyrt_fail(const char *what, int line) {
  const char *msg = "";
  if (pyrt_isa(what, "ZeroDivisionError")) msg = "divide by zero";
  if (pyrt_isa(what, "IndexError")) msg = "list index out of range";
  pyrt_throw(what, msg, line);
}`;

/** Facts learned by one pass and used by the next */
interface Facts {
  types: Map<string, T>;
  lengths: Map<string, number>;
  needs: Map<string, Set<string>>;
  gives: Map<string, Set<string>>;
  /** Lists whose length changes at run time */
  dyn: Set<string>;
}

/** Most elements a list that grows with append() or insert() can hold */
const LIST_CAP = 128;

const INT_MIN = -2147483648;
const INT_MAX = 2147483647;

const HELPERS: Record<string, [string[], string]> = {
  fail: [[], 'void pyrt_fail(const char *what, int line) {\n  Serial.print(what);\n  Serial.println(line);\n  while (1) { }\n}'],
  add: [['fail'], 'int pyrt_add(int a, int b, int line) {\n  int c = a + b;\n  if (((a ^ c) & (b ^ c)) < 0) pyrt_fail("OverflowError on line ", line);\n  return c;\n}'],
  sub: [['fail'], 'int pyrt_sub(int a, int b, int line) {\n  int c = a - b;\n  if (((a ^ b) & (a ^ c)) < 0) pyrt_fail("OverflowError on line ", line);\n  return c;\n}'],
  mul: [['fail'], `int pyrt_mul(int a, int b, int line) {\n  int c = a * b;\n  if (a == -1) {\n    if (b == ${INT_MIN + 1} - 1) pyrt_fail("OverflowError on line ", line);\n  } else if (a != 0) {\n    if (c / a != b) pyrt_fail("OverflowError on line ", line);\n  }\n  return c;\n}`],
  floordiv: [['fail'], `int pyrt_floordiv(int a, int b, int line) {\n  if (b == 0) pyrt_fail("ZeroDivisionError on line ", line);\n  if (b == -1) {\n    if (a == ${INT_MIN + 1} - 1) pyrt_fail("OverflowError on line ", line);\n  }\n  int q = a / b;\n  if (a % b != 0 && (a < 0) != (b < 0)) q = q - 1;\n  return q;\n}`],
  mod: [['fail'], 'int pyrt_mod(int a, int b, int line) {\n  if (b == 0) pyrt_fail("ZeroDivisionError on line ", line);\n  if (b == -1) return 0;\n  int r = a % b;\n  if (r != 0 && (r < 0) != (b < 0)) r = r + b;\n  return r;\n}'],
  pow: [['mul'], 'int pyrt_pow(int a, int b, int line) {\n  if (b < 0) pyrt_fail("ValueError: negative power on line ", line);\n  if (a == 0 || a == 1) {\n    if (b == 0) return 1;\n    return a;\n  }\n  if (a == -1) {\n    if (b & 1) return -1;\n    return 1;\n  }\n  int r = 1;\n  while (b > 0) {\n    r = pyrt_mul(r, a, line);\n    b = b - 1;\n  }\n  return r;\n}'],
  shl: [['fail'], 'int pyrt_shl(int a, int b, int line) {\n  if (b < 0) pyrt_fail("ValueError: negative shift on line ", line);\n  if (a == 0) return 0;\n  if (b > 31) pyrt_fail("OverflowError on line ", line);\n  int c = a << b;\n  if ((c >> b) != a) pyrt_fail("OverflowError on line ", line);\n  return c;\n}'],
  shr: [['fail'], 'int pyrt_shr(int a, int b, int line) {\n  if (b < 0) pyrt_fail("ValueError: negative shift on line ", line);\n  if (b > 31) b = 31;\n  return a >> b;\n}'],
  idx: [['fail'], 'int pyrt_idx(int i, int n, int line) {\n  if (i < 0) i = i + n;\n  if (i < 0 || i >= n) pyrt_fail("IndexError on line ", line);\n  return i;\n}'],
  abs: [['sub'], 'int pyrt_abs(int a, int line) {\n  if (a < 0) return pyrt_sub(0, a, line);\n  return a;\n}'],
  pins: [[], 'int pyrt_dir[96];\nint pyrt_out[96];\nvoid pyrt_pin_init(int p, int mode) {\n  pinMode(p, mode);\n  pyrt_dir[p] = mode == 1;\n  delayMicroseconds(200);\n}\nvoid pyrt_pin_set(int p, int v) {\n  pyrt_out[p] = v != 0;\n  digitalWrite(p, pyrt_out[p]);\n}\nint pyrt_pin_get(int p) {\n  if (pyrt_dir[p]) return pyrt_out[p];\n  return digitalRead(p);\n}'],
  duty16: [['fail'], 'void pyrt_duty16(int p, int d, int line) {\n  if (d < 0 || d > 65535) pyrt_fail("ValueError: duty out of range on line ", line);\n  analogWrite(p, (d + 128) / 257);\n}'],
  duty10: [['fail'], 'void pyrt_duty10(int p, int d, int line) {\n  if (d < 0 || d > 1023) pyrt_fail("ValueError: duty out of range on line ", line);\n  analogWrite(p, (d * 255 + 511) / 1023);\n}'],
  u16: [[], 'int pyrt_read_u16(int p) {\n  int v = analogRead(p);\n  return v * 64 + v / 16;\n}'],
  sleep: [[], 'void pyrt_sleep_ms(int ms) {\n  while (ms > 1000) {\n    delay(1000);\n    ms = ms - 1000;\n  }\n  delay(ms);\n}'],
  fdiv: [['fail'], 'float pyrt_fdiv(float a, float b, int line) {\n  if (b == 0.0) pyrt_fail("ZeroDivisionError on line ", line);\n  return a / b;\n}'],
  ffloor: [[], 'float pyrt_ffloor(float q) {\n  if (q >= 8388608.0 || q <= -8388608.0) return q;\n  int i = (int)q;\n  float f = i;\n  if (f > q) f = f - 1.0;\n  return f;\n}'],
  ffloordiv: [['fdiv', 'ffloor'], 'float pyrt_ffloordiv(float a, float b, int line) {\n  return pyrt_ffloor(pyrt_fdiv(a, b, line));\n}'],
  fmod: [['ffloordiv'], 'float pyrt_fmod(float a, float b, int line) {\n  return a - b * pyrt_ffloordiv(a, b, line);\n}'],
  fpow: [['fail'], 'float pyrt_fpow(float a, int b, int line) {\n  if (b > 1000 || b < -1000) pyrt_fail("OverflowError on line ", line);\n  int n = b;\n  if (n < 0) {\n    if (a == 0.0) pyrt_fail("ZeroDivisionError on line ", line);\n    n = -n;\n  }\n  float r = 1.0;\n  while (n > 0) {\n    r = r * a;\n    n = n - 1;\n  }\n  if (b < 0) return 1.0 / r;\n  return r;\n}'],
  fint: [['fail'], 'int pyrt_fint(float v, int line) {\n  if (!(v > -2147483000.0 && v < 2147483000.0)) pyrt_fail("OverflowError on line ", line);\n  return (int)v;\n}'],
  round: [['fint', 'ffloor'], 'int pyrt_round(float v, int line) {\n  float f = pyrt_ffloor(v);\n  float d = v - f;\n  int i = pyrt_fint(f, line);\n  if (d > 0.5 || (d == 0.5 && (i & 1))) i = i + 1;\n  return i;\n}'],
  roundn: [['ffloor'], 'float pyrt_roundn(float v, int n) {\n  float p = 1.0;\n  while (n > 0) {\n    p = p * 10.0;\n    n = n - 1;\n  }\n  float s = v * p;\n  if (s >= 8388608.0 || s <= -8388608.0) return v;\n  float f = pyrt_ffloor(s);\n  float d = s - f;\n  if (d > 0.5 || (d == 0.5 && (((int)f) & 1))) f = f + 1.0;\n  return f / p;\n}'],
  sleepf: [['fail', 'sleep'], 'void pyrt_sleep_f(float s, int line) {\n  if (s < 0.0) pyrt_fail("ValueError: negative sleep on line ", line);\n  while (s >= 1.0) {\n    pyrt_sleep_ms(1000);\n    s = s - 1.0;\n  }\n  int us = (int)(s * 1000000.0 + 0.5);\n  pyrt_sleep_ms(us / 1000);\n  delayMicroseconds(us % 1000);\n}'],
  // prints like MicroPython on a single-precision port: 7 significant digits, "2.0" for whole numbers
  pfloat: [[], `void pyrt_print_float(float v) {
  if (v != v) {
    Serial.print("nan");
    return;
  }
  if (v < 0.0) {
    Serial.print("-");
    v = -v;
  }
  if (v > 340000000000000000000000000000000000000.0) {
    Serial.print("inf");
    return;
  }
  if (v == 0.0) {
    Serial.print("0.0");
    return;
  }
  int e = 0;
  float p = 1.0;
  if (v >= 10.0) {
    while (e < 38 && v / p >= 10.0) {
      p = p * 10.0;
      e = e + 1;
    }
  } else {
    while (v * p < 1.0) {
      p = p * 10.0;
      e = e - 1;
    }
  }
  int k = 6 - e;
  float s = v;
  float q = 1.0;
  while (k > 0) {
    int step = k;
    if (step > 10) step = 10;
    q = 1.0;
    k = k - step;
    while (step > 0) {
      q = q * 10.0;
      step = step - 1;
    }
    s = s * q;
  }
  if (k < 0) {
    while (k < 0) {
      q = q * 10.0;
      k = k + 1;
    }
    s = s / q;
  }
  int d = (int)s;
  if (s - (float)d > 0.5) d = d + 1;
  if (d >= 10000000) {
    d = d / 10;
    e = e + 1;
  }
  int digits = 7;
  while (digits > 1 && d % 10 == 0) {
    d = d / 10;
    digits = digits - 1;
  }
  int top = 1;
  for (int i = 1; i < digits; i++) top = top * 10;
  int sci = e < -4 || e >= 7;
  int point = 1;
  if (!sci) point = e + 1;
  if (point <= 0) {
    Serial.print("0.");
    for (int i = point; i < 0; i++) Serial.print("0");
  }
  for (int i = 0; i < digits || i < point; i++) {
    if (i == point && point > 0) Serial.print(".");
    if (i < digits) {
      Serial.print(d / top % 10);
      top = top / 10;
    } else Serial.print("0");
  }
  if (sci) {
    if (e < 0) {
      Serial.print("e-");
      e = -e;
    } else Serial.print("e+");
    if (e < 10) Serial.print("0");
    Serial.print(e);
  } else if (point >= digits) Serial.print(".0");
}`],
  sleeps: [['fail', 'sleep'], 'void pyrt_sleep_s(int s, int line) {\n  if (s < 0) pyrt_fail("ValueError: negative sleep on line ", line);\n  while (s > 0) {\n    pyrt_sleep_ms(1000);\n    s = s - 1;\n  }\n}'],
};

const isList = (t: T): boolean => t.startsWith('list:');
const isDict = (t: T): boolean => t.startsWith('dict:');
/** [key type, value type] of 'dict:K:V' */
const dictTypes = (t: T): [T, T] => t.split(':').slice(1) as [T, T];
/** Most keys a dictionary can hold */
const DICT_CAP = 64;

// list and string helpers, one per element type
HELPERS['streq'] = [[], 'int pyrt_streq(const char *a, const char *b) {\n  int i = 0;\n  while (a[i] != 0 && a[i] == b[i]) i = i + 1;\n  return a[i] == b[i];\n}'];
for (const [k, c] of [['int', 'int '], ['float', 'float '], ['str', 'const char *']] as const) {
  const eq = (a: string, b: string) => (k === 'str' ? `pyrt_streq(${a}, ${b})` : `${a} == ${b}`);
  const dep = k === 'str' ? ['streq'] : [];
  const arr = `${c}*a, int n`;
  HELPERS[`find_${k}`] = [dep, `int pyrt_find_${k}(${arr}, ${c}v) {\n  for (int i = 0; i < n; i++) {\n    if (${eq('a[i]', 'v')}) return i;\n  }\n  return -1;\n}`];
  HELPERS[`index_${k}`] = [['fail', `find_${k}`], `int pyrt_index_${k}(${arr}, ${c}v, int line) {\n  int i = pyrt_find_${k}(a, n, v);\n  if (i < 0) pyrt_fail("ValueError: not in list on line ", line);\n  return i;\n}`];
  HELPERS[`count_${k}`] = [dep, `int pyrt_count_${k}(${arr}, ${c}v) {\n  int r = 0;\n  for (int i = 0; i < n; i++) {\n    if (${eq('a[i]', 'v')}) r = r + 1;\n  }\n  return r;\n}`];
  HELPERS[`del_${k}`] = [[], `void pyrt_del_${k}(${arr}, int i) {\n  while (i + 1 < n) {\n    a[i] = a[i + 1];\n    i = i + 1;\n  }\n}`];
  HELPERS[`ins_${k}`] = [[], `void pyrt_ins_${k}(${arr}, int i, ${c}v) {\n  if (i < 0) i = i + n;\n  if (i < 0) i = 0;\n  if (i > n) i = n;\n  int j = n;\n  while (j > i) {\n    a[j] = a[j - 1];\n    j = j - 1;\n  }\n  a[i] = v;\n}`];
  HELPERS[`reverse_${k}`] = [[], `void pyrt_reverse_${k}(${arr}) {\n  int i = 0;\n  int j = n - 1;\n  while (i < j) {\n    ${c}v = a[i];\n    a[i] = a[j];\n    a[j] = v;\n    i = i + 1;\n    j = j - 1;\n  }\n}`];
  HELPERS[`key_${k}`] = [['fail', `find_${k}`], `int pyrt_key_${k}(${arr}, ${c}v, int line) {\n  int i = pyrt_find_${k}(a, n, v);\n  if (i < 0) pyrt_fail("KeyError on line ", line);\n  return i;\n}`];
  if (k === 'str') continue;
  HELPERS[`sort_${k}`] = [[], `void pyrt_sort_${k}(${arr}, int down) {\n  for (int i = 1; i < n; i++) {\n    ${c}v = a[i];\n    int j = i - 1;\n    while (j >= 0) {\n      if (down) {\n        if (!(a[j] < v)) break;\n      } else {\n        if (!(a[j] > v)) break;\n      }\n      a[j + 1] = a[j];\n      j = j - 1;\n    }\n    a[j + 1] = v;\n  }\n}`];
  const add = k === 'int' ? 's = pyrt_add(s, a[i], line);' : 's = s + a[i];';
  HELPERS[`sum_${k}`] = [k === 'int' ? ['add'] : [], `${c}pyrt_sum_${k}(${arr}, int line) {\n  ${c}s = 0;\n  for (int i = 0; i < n; i++) ${add}\n  return s;\n}`];
  for (const [name, op] of [['min', '<'], ['max', '>']] as const) {
    HELPERS[`${name}_${k}`] = [['fail'], `${c}pyrt_${name}_${k}(${arr}, int line) {\n  if (n == 0) pyrt_fail("ValueError: empty list on line ", line);\n  ${c}r = a[0];\n  for (int i = 1; i < n; i++) {\n    if (a[i] ${op} r) r = a[i];\n  }\n  return r;\n}`];
  }
}
const num = (v: number): string => (v === INT_MIN ? `(${INT_MIN + 1} - 1)` : String(v));
const ctype = (t: T): string => (t === 'str' ? 'const char *' : t === 'float' ? 'float ' : 'int ');
const NUMERIC: T[] = ['int', 'bool', 'float'];
const floatLit = (v: number): string => (/[.e]/.test(String(v)) ? String(v) : `${v}.0`);

function fail(line: number, message: string): never {
  throw new PyError(line, message);
}

/** Every statement of a block, including nested blocks but not function bodies */
function walk(stmts: Stmt[], visit: (s: Stmt) => void): void {
  for (const s of stmts) {
    visit(s);
    if (s.k === 'try') {
      walk(s.body, visit);
      for (const h of s.handlers) walk(h.body, visit);
      walk(s.other, visit);
      walk(s.final, visit);
    } else if (s.k === 'if') {
      walk(s.body, visit);
      walk(s.other, visit);
    } else if (s.k === 'while' || s.k === 'for') walk(s.body, visit);
  }
}

function walkExpr(e: unknown, visit: (x: Expr) => void): void {
  if (Array.isArray(e)) e.forEach((x) => walkExpr(x, visit));
  else if (e && typeof e === 'object') {
    if ('k' in e && 'line' in e) visit(e as Expr);
    Object.values(e).forEach((x) => walkExpr(x, visit));
  }
}

const exprsOf = (s: Stmt): unknown[] =>
  s.k === 'if' || s.k === 'while' ? [s.cond] : s.k === 'for' ? [s.iter] : s.k === 'def' || s.k === 'class' || s.k === 'try' ? [] : [s];

const hasBreak = (stmts: Stmt[]): boolean =>
  stmts.some(
    (s) =>
      s.k === 'break' ||
      (s.k === 'if' && (hasBreak(s.body) || hasBreak(s.other))) ||
      (s.k === 'try' && [s.body, s.other, s.final, ...s.handlers.map((h) => h.body)].some(hasBreak)),
  );
const returns = (stmts: Stmt[]): boolean =>
  stmts.some(
    (s) =>
      s.k === 'return' ||
      s.k === 'raise' ||
      (s.k === 'try' && (returns(s.final) || ((returns(s.body) || returns(s.other)) && s.handlers.every((h) => returns(h.body))))) ||
      (s.k === 'if' && returns(s.body) && returns(s.other)) ||
      (s.k === 'while' && s.cond.k === 'bool' && s.cond.v && !hasBreak(s.body)),
  );
const jumps = (stmts: Stmt[]): boolean => returns(stmts) || stmts.some((s) => s.k === 'break' || s.k === 'continue');

type ClassStmt = Extract<Stmt, { k: 'class' }>;

/** Copies an AST, letting `swap` replace any node */
function rewrite<N>(node: N, swap: (n: Expr) => Expr | undefined): N {
  if (Array.isArray(node)) return node.map((n) => rewrite(n, swap)) as N;
  if (!node || typeof node !== 'object') return node;
  const swapped = swap(node as unknown as Expr);
  if (swapped) return swapped as N;
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, rewrite(v, swap)])) as N;
}

/**
 * Single inheritance by copying: a subclass gets its own copy of every base method it does not override, so `self` keeps
 * one static type. `super().m()` becomes a call to a copy of the base method named `m@Base`.
 */
function inherit(program: Stmt[]): Stmt[] {
  const flat = new Map<string, Def[]>();
  const bases = new Set<string>();
  for (const s of program) {
    if (s.k !== 'class') continue;
    const base = s.base;
    let from: Def[] = [];
    if (base !== undefined) {
      if (Object.hasOwn(EXCEPTIONS, base) || base === 'BaseException') fail(s.line, 'Custom exception classes are not supported');
      from = flat.get(base) ?? fail(s.line, `Base class '${base}' must be a class defined above '${s.name}'`);
      bases.add(base);
    }
    const supers = new Map<string, Def>();
    const own = s.methods.map((m) => ({
      ...m,
      body: rewrite(m.body, (x) => {
        if (x.k !== 'call' || x.fn.k !== 'attr') return undefined;
        const { obj, name } = x.fn;
        if (obj.k !== 'call' || obj.fn.k !== 'name' || obj.fn.id !== 'super') return undefined;
        if (base === undefined) fail(x.line, `super() needs a base class, and '${s.name}' has none`);
        if (obj.args.length || obj.kw.length) fail(x.line, 'Write super() without arguments');
        const self = m.params[0];
        if (!self) return undefined;
        let found = from.find((d) => d.name === name);
        if (!found && name === '__init__') found = { k: 'def', line: s.line, name, params: ['self'], body: [] };
        if (!found) fail(x.line, `AttributeError: '${base}' has no method '${name}'`);
        const to = `${name}@${base}`;
        supers.set(to, { ...found, name: to });
        const recurse = (e: Expr) => rewrite(e, () => undefined);
        const fn: Expr = { k: 'attr', line: x.line, name: to, obj: { k: 'name', line: x.line, id: self } };
        return { ...x, fn, args: x.args.map(recurse), kw: x.kw };
      }),
    }));
    const names = new Set(own.map((m) => m.name));
    if (names.size !== own.length) fail(s.line, `A method of '${s.name}' is defined twice`);
    flat.set(s.name, [...own, ...from.filter((m) => !names.has(m.name)), ...supers.values()]);
  }
  if (!bases.size) return program;

  // Calls are resolved by name, so a copy nobody names cannot run; leaving it out keeps its unused parameters untyped
  const called = new Set(['__init__']);
  const made = new Set<string>();
  const note = (x: Expr) => {
    if (x.k === 'attr') called.add(x.name);
    if (x.k === 'call' && x.fn.k === 'name') made.add(x.fn.id);
    return undefined;
  };
  rewrite(program, note);
  rewrite([...flat.values()], note);
  return program.map((s): Stmt => {
    if (s.k !== 'class') return s;
    if (bases.has(s.name) && !made.has(s.name)) return { ...s, methods: [] } satisfies ClassStmt;
    const own = new Set(s.methods.map((m) => m.name));
    return { ...s, methods: flat.get(s.name)!.filter((m) => own.has(m.name) || called.has(m.name)) };
  });
}

class Gen {
  private out: string[] = [];
  private indent = 1;
  private used = new Set<string>();
  private imports = new Map<string, string>();
  private fns = new Map<string, Fn>();
  private consts = new Map<string, number>();
  private classes = new Map<string, Cls>();
  private pinOf = new Map<string, number>();
  private globals = new Map<string, string>();
  private recursive = new Set<string>();
  private listInit = new Set<string>();
  private temps = 0;
  /** C library objects of the simulated modules: name -> global declaration */
  private devices = new Map<string, string>();
  private headers = new Set<string>();
  private scope: Scope = { fn: null, assigned: new Set(), decls: [], loops: 0, tries: [] };
  private catching = false;
  readonly warnings: string[] = [];
  private program: Stmt[];
  private board: PyBoard;
  private facts: Facts;
  private final: boolean;

  constructor(program: Stmt[], board: PyBoard, facts: Facts, final: boolean) {
    this.program = program;
    this.board = board;
    this.facts = facts;
    this.final = final;
  }

  // ---------- program structure ----------

  private addFn(s: Def, c: string, cls?: Cls): void {
    if (this.fns.has(s.name)) fail(s.line, `Function '${s.name}' is defined twice`);
    if (s.params.length > 8) fail(s.line, 'A function can take at most 8 parameters');
    this.fns.set(s.name, { def: s, index: this.fns.size, locals: new Set(s.params), globals: new Set(), calls: new Set(), c, cls });
  }

  private collectClass(s: Extract<Stmt, { k: 'class' }>): void {
    if (this.classes.has(s.name) || this.fns.has(s.name)) fail(s.line, `'${s.name}' is defined twice`);
    const cls: Cls = { name: s.name, index: this.classes.size, attrs: new Set() };
    this.classes.set(s.name, cls);
    for (const m of s.methods) {
      const self = m.params[0];
      if (!self) fail(m.line, `Method '${m.name}' needs 'self' as its first parameter`);
      const [plain, base] = m.name.split('@') as [string, string?];
      if (plain.startsWith('__') && plain !== '__init__') fail(m.line, `'${plain}' is not supported (only __init__)`);
      const cName = base ? `us${cls.index}_${this.classes.get(base)!.index}_${plain}` : `um${cls.index}_${plain}`;
      this.addFn({ ...m, name: `${s.name}.${m.name}` }, cName, cls);
      this.facts.types.set(`l${this.fns.size - 1}_${self}`, `obj:${s.name}`);
      if (plain !== '__init__') continue;
      walk(m.body, (x) => {
        if ((x.k === 'assign' || x.k === 'aug') && x.target.k === 'attr' && x.target.obj.k === 'name' && x.target.obj.id === self) {
          cls.attrs.add(x.target.name);
        }
      });
    }
  }

  /** Functions that a call expression may run */
  private callees(x: Expr): string[] {
    if (x.k !== 'call') return [];
    if (x.fn.k === 'name') {
      if (this.classes.has(x.fn.id)) return this.fns.has(`${x.fn.id}.__init__`) ? [`${x.fn.id}.__init__`] : [];
      return this.fns.has(x.fn.id) ? [x.fn.id] : [];
    }
    if (x.fn.k !== 'attr') return [];
    const m = x.fn.name;
    return [...this.classes.keys()].map((c) => `${c}.${m}`).filter((n) => this.fns.has(n));
  }

  private collect(): void {
    for (const s of this.program) {
      if (s.k === 'def') this.addFn(s, `u_${s.name}`);
      else if (s.k === 'class') this.collectClass(s);
    }
    const counts = new Map<string, number>();
    const bump = (n: string) => counts.set(n, (counts.get(n) ?? 0) + 1);
    const target = (s: Stmt): string | null =>
      (s.k === 'assign' || s.k === 'aug') && s.target.k === 'name' ? s.target.id : s.k === 'for' ? s.target : null;

    walk(this.program, (s) => {
      const t = target(s);
      if (t) {
        bump(t);
        this.globals.set(t, `g_${t}`);
      }
    });
    for (const fn of this.fns.values()) {
      walk(fn.def.body, (s) => {
        if (s.k === 'def') fail(s.line, 'Functions inside functions are not supported');
        if (s.k === 'class') fail(s.line, 'Define classes at the top level of the file');
        if (s.k === 'global') {
          for (const n of s.names) {
            if (fn.def.params.includes(n)) fail(s.line, `'${n}' is both a parameter and global`);
            fn.globals.add(n);
            this.globals.set(n, `g_${n}`);
          }
        }
      });
      walk(fn.def.body, (s) => {
        const t = target(s);
        if (t) {
          bump(t);
          if (!fn.globals.has(t)) fn.locals.add(t);
        }
        walkExpr(exprsOf(s), (x) => {
          for (const n of this.callees(x)) fn.calls.add(n);
        });
      });
      for (const p of fn.def.params) bump(p);
    }
    for (const name of this.classes.keys()) {
      if (this.globals.has(name) || this.fns.has(name)) fail(1, `'${name}' is used both as a class and something else`);
    }
    for (const [name, fn] of this.fns) {
      if (this.globals.has(name)) fail(fn.def.line, `'${name}' is used both as a function and a variable`);
      const seen = new Set<string>();
      const stack = [...fn.calls];
      while (stack.length) {
        const c = stack.pop()!;
        if (seen.has(c)) continue;
        seen.add(c);
        stack.push(...(this.fns.get(c)?.calls ?? []));
      }
      if (seen.has(name)) this.recursive.add(name);
    }
    for (const s of this.program) {
      if ((s.k !== 'assign') || s.target.k !== 'name' || counts.get(s.target.id) !== 1) continue;
      let v = s.value;
      if (v.k === 'call' && v.fn.k === 'name' && v.fn.id === 'const' && v.args.length === 1) v = v.args[0]!;
      const c = v.k === 'int' ? v.v : v.k === 'unary' && v.op === '-' && v.arg.k === 'int' ? -v.arg.v : undefined;
      if (c !== undefined) this.consts.set(s.target.id, c);
    }
  }

  generate(): string {
    this.collect();
    const anyTry = (s: Stmt[]) => {
      walk(s, (x) => {
        if (x.k === 'try') this.catching = true;
      });
    };
    anyTry(this.program);
    for (const fn of this.fns.values()) anyTry(fn.def.body);
    const main: Scope = { fn: null, assigned: new Set(), decls: [], loops: 0, tries: [] };
    this.scope = main;
    this.block(this.program);
    const setup = [...main.decls.map((d) => `  ${d}`), ...this.out];

    const bodies: string[] = [];
    const protos: string[] = [];
    for (const [name, fn] of this.fns) {
      const scope: Scope = { fn, assigned: new Set(fn.def.params.map((p) => this.cname(fn, p))), decls: [], loops: 0, tries: [] };
      this.scope = scope;
      this.out = [];
      this.indent = 1;
      if (this.recursive.has(name)) {
        this.use('fail');
        this.line('pyrt_depth = pyrt_depth + 1;');
        this.line(`if (pyrt_depth > 60) pyrt_fail("RecursionError on line ", ${fn.def.line});`);
      }
      this.block(fn.def.body);
      if (this.recursive.has(name) && !returns(fn.def.body)) this.line('pyrt_depth = pyrt_depth - 1;');
      this.mergeSet(this.facts.gives, name, [...scope.assigned].filter((n) => n.startsWith('g_')));
      const rt = this.returnType(fn);
      const params = fn.def.params.map((p) => `${ctype(this.typeOf(this.cname(fn, p), fn.def.line))}${this.cname(fn, p)}`);
      const head = `${rt === 'none' ? 'void ' : ctype(rt)}${fn.c}(${params.join(', ')})`;
      protos.push(`${head};`);
      if (scope.decls.length + params.length > 200) fail(fn.def.line, 'This function has too many local variables');
      bodies.push([`${head} {`, ...scope.decls.map((d) => `  ${d}`), ...this.out, '}'].join('\n'));
    }
    if (main.decls.length > 200) fail(1, 'The program needs too many temporary variables; use functions');

    const globals: string[] = [];
    for (const [name, c] of this.globals) {
      const t = this.facts.types.get(c);
      if (t === undefined) continue;
      if (isDict(t)) {
        const [k, v] = dictTypes(t);
        globals.push(`${ctype(k)}${c}[${DICT_CAP}];`, `${ctype(v)}v${c}[${DICT_CAP}];`, `int n${c};`);
      } else if (isList(t)) {
        let n = Math.max(1, this.facts.lengths.get(c) ?? 1);
        if (this.facts.dyn.has(c)) {
          n = Math.max(n, LIST_CAP);
          globals.push(`int n${c};`);
        }
        globals.push(`${ctype(t.slice(5))}${c}[${n}];`);
      } else globals.push(`${ctype(t === '?' ? this.typeOf(c, 1, name) : t)}${c};`);
    }
    if (this.recursive.size || this.catching) globals.push('int pyrt_depth;');
    if (this.catching) this.use('fail');
    for (const cls of this.classes.values()) {
      globals.push(`int nobj${cls.index};`);
      for (const a of cls.attrs) {
        const c = `f${cls.index}_${a}`;
        const t = this.facts.types.get(c);
        globals.push(`${ctype(t ?? 'int')}${c}[${OBJ_CAP}];`);
      }
    }

    const helpers = Object.keys(HELPERS)
      .filter((k) => this.used.has(k))
      .map((k) => (k === 'fail' && this.catching ? CATCHING_FAIL : HELPERS[k]![1]));
    return [
      '// Generated from MicroPython. Edit the Python source, not this file.',
      ...[...this.headers].map((h) => `#include <${h}.h>`),
      ...this.devices.values(),
      ...globals,
      ...helpers,
      ...protos,
      ...bodies,
      'void setup() {',
      ...setup,
      '}',
      'void loop() {',
      '}',
      '',
    ].join('\n');
  }

  // ---------- helpers ----------

  private use(name: string): void {
    for (const dep of HELPERS[name]![0]) this.use(dep);
    this.used.add(name);
  }

  private call(helper: string, fn: string, ...args: Array<string | number>): string {
    this.use(helper);
    return `${fn}(${args.join(', ')})`;
  }

  private line(text: string): void {
    this.out.push('  '.repeat(this.indent) + text);
  }

  private temp(t: T, value?: string): string {
    const name = `t${this.temps++}_`;
    this.scope.decls.push(`${ctype(t)}${name};`);
    if (value !== undefined) this.line(`${name} = ${value};`);
    return name;
  }

  private cname(fn: Fn | null, name: string): string {
    return fn && fn.locals.has(name) ? `l${fn.index}_${name}` : `g_${name}`;
  }

  private mergeSet(map: Map<string, Set<string>>, key: string, add: string[]): void {
    const set = map.get(key) ?? new Set<string>();
    for (const a of add) set.add(a);
    map.set(key, set);
  }

  private typeOf(c: string, line: number, name = c.replace(/^(g|l\d+)_/, '')): T {
    const t = this.facts.types.get(c) ?? '?';
    if (t !== '?' || !this.final) return t;
    if (/^l\d+_/.test(c)) return 'int';
    fail(line, `Cannot work out the type of '${name}'`);
  }

  private learn(c: string, t: T, line: number, name: string): void {
    const old = this.facts.types.get(c);
    if (old !== undefined && isDict(old) && isDict(t)) {
      const have = dictTypes(old);
      const merged = dictTypes(t).map((part, i) => {
        if (have[i] === '?') return part;
        if (part !== '?' && part !== have[i]) {
          fail(line, `${i ? 'A value' : 'A key'} of '${name}' changes type from ${have[i]} to ${part}; a dictionary keeps one type`);
        }
        return have[i]!;
      });
      this.facts.types.set(c, `dict:${merged.join(':')}`);
      return;
    }
    if (old === undefined || old === '?' || (old === 'list:?' && isList(t))) this.facts.types.set(c, t);
    else if (t !== '?' && t !== 'list:?' && old !== t) {
      if (isObj(old) && isObj(t)) {
        fail(line, `'${name}' holds both ${old.slice(4)} and ${t.slice(4)} objects; a variable keeps one class (no polymorphism)`);
      }
      fail(line, `'${name}' changes type from ${old} to ${t}; a variable must keep one type`);
    }
  }

  private returnType(fn: Fn): T {
    let valued = false;
    walk(fn.def.body, (s) => {
      if (s.k === 'return' && s.value && s.value.k !== 'none') valued = true;
    });
    return valued ? (this.facts.types.get(`ret_${fn.def.name}`) ?? '?') : 'none';
  }

  private expect(v: Val, allowed: T[], line: number, what: string): void {
    if (v.t !== '?' && !allowed.includes(v.t)) fail(line, `${what} needs ${allowed.join(' or ')}, not ${v.t}`);
  }

  private int(e: Expr, what: string): string {
    const v = this.value(e);
    this.expect(v, ['int', 'bool'], e.line, what);
    return v.c;
  }

  private constant(e: Expr): number | undefined {
    if (e.k === 'int') return e.v;
    if (e.k === 'unary' && e.op === '-' && e.arg.k === 'int') return -e.arg.v;
    if (e.k === 'name' && !this.scope.fn?.locals.has(e.id)) return this.consts.get(e.id);
    if (e.k === 'call' && this.builtin(e.fn) === 'micropython.const' && e.args.length === 1) return this.constant(e.args[0]!);
    return undefined;
  }

  /** Canonical name of an imported or built-in thing ('machine.Pin', 'print'), if `e` refers to one */
  private builtin(e: Expr): string | undefined {
    if (e.k === 'name') {
      if (this.scope.fn?.locals.has(e.id) || this.globals.has(e.id) || this.fns.has(e.id) || this.classes.has(e.id)) return undefined;
      return this.imports.get(e.id) ?? (['print', 'range', 'len', 'int', 'bool', 'float', 'round', 'abs', 'min', 'max', 'sum', 'str'].includes(e.id) ? e.id : undefined);
    }
    if (e.k === 'attr') {
      const base = this.builtin(e.obj);
      return base ? `${base}.${e.name}` : undefined;
    }
    return undefined;
  }

  private args(e: Extract<Expr, { k: 'call' }>, min: number, max: number, name: string, kws: string[] = []): Expr[] {
    for (const [k] of e.kw) if (!kws.includes(k)) fail(e.line, `${name}() does not support the argument '${k}'`);
    if (e.args.length < min || e.args.length > max) {
      fail(e.line, `${name}() takes ${min === max ? min : `${min} to ${max}`} argument(s), got ${e.args.length}`);
    }
    return e.args;
  }

  // ---------- statements ----------

  private block(stmts: Stmt[]): void {
    for (const s of stmts) this.stmt(s);
  }

  private nested(stmts: Stmt[], start: Set<string>): Set<string> {
    const saved = this.scope.assigned;
    this.scope.assigned = new Set(start);
    this.indent++;
    this.block(stmts);
    this.indent--;
    const result = this.scope.assigned;
    this.scope.assigned = saved;
    return result;
  }

  private stmt(s: Stmt): void {
    switch (s.k) {
      case 'pass':
      case 'global':
        return;
      case 'import':
      case 'from':
        return this.importStmt(s);
      case 'def':
        if (this.scope.fn || this.indent > 1) fail(s.line, 'Define functions at the top level of the file');
        this.scope.assigned.add(`def:${s.name}`);
        return;
      case 'class':
        if (this.scope.fn || this.indent > 1) fail(s.line, 'Define classes at the top level of the file');
        this.scope.assigned.add(`def:${s.name}`);
        for (const m of s.methods) this.scope.assigned.add(`def:${s.name}.${m.name}`);
        return;
      case 'break':
      case 'continue':
        if (!this.scope.loops) fail(s.line, `'${s.k}' outside a loop`);
        this.leaveTries(this.scope.tries.filter((t) => t.loops >= this.scope.loops), s.line, s.k);
        return this.line(`${s.k};`);
      case 'try':
        return this.tryStmt(s);
      case 'raise':
        return this.raiseStmt(s);
      case 'return':
        return this.returnStmt(s);
      case 'expr':
        if (s.value.k === 'str') return;
        if (s.value.k === 'call') {
          const v = this.value(s.value, true);
          if (v.c) this.line(`${v.c};`);
          return;
        }
        fail(s.line, 'This line has no effect (is a call missing its brackets?)');
        return;
      case 'assign':
        return this.assign(s.target, s.value);
      case 'aug':
        return this.augmented(s);
      case 'if': {
        const main = s.cond.k === 'compare' && s.cond.first.k === 'name' && s.cond.first.id === '__name__';
        const cond = main ? '1' : this.cond(s.cond);
        const before = this.scope.assigned;
        this.line(`if (${cond}) {`);
        const a = this.nested(s.body, before);
        let b = before;
        if (s.other.length) {
          this.line('} else {');
          b = this.nested(s.other, before);
        }
        this.line('}');
        this.scope.assigned = jumps(s.body) ? b : jumps(s.other) ? a : new Set([...a].filter((x) => b.has(x)));
        return;
      }
      case 'while': {
        this.line('while (1) {');
        this.indent++;
        const cond = this.cond(s.cond);
        if (cond !== '1') this.line(`if (!(${cond})) break;`);
        this.indent--;
        this.scope.loops++;
        this.nested(s.body, this.scope.assigned);
        this.scope.loops--;
        this.line('}');
        return;
      }
      case 'for':
        return this.forStmt(s);
    }
  }

  private importStmt(s: Extract<Stmt, { k: 'import' | 'from' }>): void {
    const MODULES: Record<string, string[]> = {
      machine: ['Pin', 'PWM', 'ADC', 'I2C', 'SoftI2C'],
      dht: ['DHT11', 'DHT22'],
      onewire: ['OneWire'],
      ds18x20: ['DS18X20'],
      servo: ['Servo'],
      i2c_lcd: ['I2cLcd'],
      machine_i2c_lcd: ['I2cLcd'],
      pico_i2c_lcd: ['I2cLcd'],
      time: ['sleep', 'sleep_ms', 'sleep_us', 'ticks_ms', 'ticks_us', 'ticks_diff', 'ticks_add'],
      micropython: ['const'],
      math: ['sqrt', 'floor', 'ceil', 'pow', 'fabs', 'pi'],
      random: ['randint', 'randrange', 'choice', 'seed'],
    };
    const canon = s.module === 'utime' ? 'time' : s.module;
    const names = MODULES[canon];
    if (!names) fail(s.line, `Module '${s.module}' is not available (only ${Object.keys(MODULES).join(', ')}, utime)`);
    if (s.k === 'import') {
      this.imports.set(s.alias, canon);
      return;
    }
    for (const [name, alias] of s.names) {
      if (name === '*') names.forEach((n) => this.imports.set(n, `${canon}.${n}`));
      else if (!names.includes(name)) fail(s.line, `'${name}' from '${s.module}' is not supported`);
      else this.imports.set(alias, `${canon}.${name}`);
    }
  }

  private returnStmt(s: Extract<Stmt, { k: 'return' }>): void {
    const fn = this.scope.fn;
    if (!fn) fail(s.line, "'return' outside a function");
    const rt = this.returnType(fn);
    let value = '';
    if (s.value && s.value.k !== 'none') {
      const v = this.value(s.value);
      if (!['int', 'float', 'bool', 'str', '?'].includes(v.t) && !isObj(v.t)) fail(s.line, `A function cannot return a ${v.t}`);
      this.learn(`ret_${fn.def.name}`, v.t, s.line, `return value of ${fn.def.name}`);
      value = this.recursive.has(fn.def.name) ? this.temp(v.t, v.c) : v.c;
    } else if (rt !== 'none') {
      fail(s.line, `'${fn.def.name}' returns a value elsewhere, so every return needs one`);
    }
    if (this.scope.tries.length) {
      // the value is worked out while the handlers are still active
      if (value) value = this.temp(this.facts.types.get(`ret_${fn.def.name}`) ?? 'int', value);
      this.leaveTries(this.scope.tries, s.line, 'return');
    }
    if (this.recursive.has(fn.def.name)) this.line('pyrt_depth = pyrt_depth - 1;');
    this.line(value ? `return ${value};` : 'return;');
  }

  private leaveTries(tries: Scope['tries'], line: number, what: string): void {
    if (!tries.length) return;
    if (tries.some((t) => t.final)) fail(line, `'${what}' inside try with finally is not supported`);
    this.line(`pyrt_hn = ${tries[0]!.h};`);
  }

  private raiseStmt(s: Extract<Stmt, { k: 'raise' }>): void {
    this.use('fail');
    if (s.type === null) {
      if (!this.scope.handling) fail(s.line, "A bare 'raise' only works inside except");
      return this.line('pyrt_throw(pyrt_exc, pyrt_msg, pyrt_excline);');
    }
    if (!Object.hasOwn(EXCEPTIONS, s.type)) fail(s.line, `Unknown exception '${s.type}' (custom exception classes are not supported)`);
    const m = s.message;
    if (m && m.k !== 'str') fail(s.line, 'The exception message must be a plain string');
    const text = m && m.k === 'str' ? m.v : '';
    const what = this.string(`${s.type}${text ? `: ${text}` : ''} on line `, s.line);
    if (this.catching) this.line(`pyrt_throw(${what}, ${this.string(text, s.line)}, ${s.line});`);
    else this.line(`pyrt_fail(${what}, ${s.line});`);
  }

  /** Runs `body` with a handler pushed; `caught` is the code for the exception path */
  private guard(final: boolean, line: number, body: () => void, caught: () => void): void {
    this.use('fail');
    const h = this.temp('int', 'pyrt_hn');
    const depth = this.temp('int', 'pyrt_depth');
    this.line(`if (${h} >= ${TRY_CAP}) pyrt_fail("RecursionError: too many nested try blocks on line ", ${line});`);
    this.line(`pyrt_hn = ${h} + 1;`);
    this.line(`if (__setjmp(pyrt_jmp, ${h} * 3) == 0) {`);
    this.indent++;
    this.scope.tries.push({ h, loops: this.scope.loops, final });
    body();
    this.indent--;
    this.line('} else {');
    this.indent++;
    this.line(`pyrt_depth = ${depth};`);
    caught();
    this.indent--;
    this.line('}');
  }

  private tryStmt(s: Extract<Stmt, { k: 'try' }>): void {
    const before = new Set(this.scope.assigned);
    const handling = this.scope.handling;
    /** Compiles a block that starts from `start`; returns what is assigned after it, or null if it never falls through */
    const part = (stmts: Stmt[], start: Set<string>): Set<string> | null => {
      this.scope.assigned = new Set(start);
      this.block(stmts);
      return jumps(stmts) ? null : this.scope.assigned;
    };
    const excepts = (): Array<Set<string> | null> => {
      if (!s.handlers.length) return [part([...s.body, ...s.other], before)];
      const ends: Array<Set<string> | null> = [];
      this.guard(
        s.final.length > 0,
        s.line,
        () => {
          this.scope.assigned = new Set(before);
          this.block(s.body);
          const entry = this.scope.tries.pop()!;
          this.line(`pyrt_hn = ${entry.h};`);
          ends.push(jumps(s.body) ? null : part(s.other, this.scope.assigned));
        },
        () => {
          this.scope.handling = true;
          let open = 0;
          let all = false;
          for (const h of s.handlers) {
            const names = h.types?.flatMap((t) => {
              if (!Object.hasOwn(EXCEPTIONS, t)) fail(h.line, `Unknown exception '${t}'`);
              return t === 'Exception' ? [] : [t, ...EXCEPTIONS[t]!];
            });
            if (!names || h.types!.includes('Exception')) {
              all = true;
              if (open) this.line('{');
              this.indent++;
              ends.push(part(h.body, before));
              this.indent--;
              if (open) this.line('}');
              break;
            }
            this.line(`if (${names.map((n) => `pyrt_isa(pyrt_exc, "${n}")`).join(' || ')}) {`);
            this.indent++;
            ends.push(part(h.body, before));
            this.indent--;
            this.line('} else');
            open++;
          }
          if (!all) this.line('pyrt_throw(pyrt_exc, pyrt_msg, pyrt_excline);');
          this.scope.handling = handling;
        },
      );
      return ends;
    };
    let ends: Array<Set<string> | null> = [];
    let after: Set<string> | null = null;
    if (!s.final.length) ends = excepts();
    else {
      this.guard(
        true,
        s.line,
        () => {
          ends = excepts();
          const entry = this.scope.tries.pop()!;
          this.line(`pyrt_hn = ${entry.h};`);
          after = part(s.final, before);
        },
        () => {
          const exc = this.temp('str', 'pyrt_exc');
          const msg = this.temp('str', 'pyrt_msg');
          const at = this.temp('int', 'pyrt_excline');
          part(s.final, before);
          this.line(`pyrt_throw(${exc}, ${msg}, ${at});`);
        },
      );
    }
    const live = ends.filter((x): x is Set<string> => x !== null);
    const merged = new Set(live.length ? [...live[0]!].filter((x) => live.every((set) => set.has(x))) : before);
    for (const x of (after as Set<string> | null) ?? []) merged.add(x);
    this.scope.assigned = merged;
  }

  /** C name of a variable about to be written */
  private target(name: string, line: number): string {
    const fn = this.scope.fn;
    if (this.fns.has(name)) fail(line, `'${name}' is used both as a function and a variable`);
    if (this.imports.has(name)) fail(line, `'${name}' would replace an imported name; choose another`);
    if (name === '__name__') fail(line, `'__name__' cannot be assigned`);
    return this.cname(fn, name);
  }

  private markAssigned(c: string): void {
    this.scope.assigned.add(c);
    if (this.scope.fn && c.startsWith('l') && !this.scope.decls.some((d) => d.endsWith(` ${c};`) || d.endsWith(`*${c};`))) {
      if (!this.scope.fn.def.params.includes(c.replace(/^l\d+_/, ''))) {
        this.scope.decls.push(`${ctype(this.typeOf(c, this.scope.fn.def.line))}${c};`);
      }
    }
  }

  private assign(target: Expr, value: Expr): void {
    if (target.k === 'index') {
      const box = this.value(target.obj);
      if (isDict(box.t)) return this.dictStore(box, target, value);
      const value0 = this.value(value);
      const hasCall = this.callsUser(value);
      const held = hasCall ? this.temp(value0.t, value0.c) : value0.c;
      const slot = this.element(target);
      this.expect(value0, slot.t === 'bool' || slot.t === 'int' ? [slot.t] : [slot.t], target.line, 'This list element');
      this.line(`${slot.c} = ${held};`);
      return;
    }
    if (target.k === 'attr') return this.attrStore(target, value);
    if (target.k !== 'name') fail(target.line, 'Only variables, attributes and list elements can be assigned');
    const c = this.target(target.id, target.line);

    const repeat =
      value.k === 'bin' && value.op === '*' && value.left.k === 'list' && value.left.items.length === 1 ? value : null;
    if (value.k === 'dict') return this.dictCreate(c, target.id, value);
    if (value.k === 'list' || repeat) {
      this.ownList(c, target.line);
      if (this.listInit.has(c) || (this.facts.types.has(c) && !isList(this.facts.types.get(c)!))) {
        fail(target.line, `'${target.id}' already exists; a list is created once and keeps its size`);
      }
      this.listInit.add(c);
      let items: Expr[];
      if (repeat) {
        const n = this.constant(repeat.right);
        if (n === undefined) fail(target.line, 'A list size must be a constant');
        if (n < 0 || n > 256) fail(target.line, 'A list needs 0 to 256 elements');
        items = Array<Expr>(n).fill((repeat.left as Extract<Expr, { k: 'list' }>).items[0]!);
      } else items = (value as Extract<Expr, { k: 'list' }>).items;
      this.fillList(c, target.id, items, target.line);
      this.scope.assigned.add(c);
      return;
    }

    // one DS18B20 per pin, so scan() finds the single ROM 0
    if (value.k === 'call' && value.fn.k === 'attr' && value.fn.name === 'scan' && this.value(value.fn.obj).t.startsWith('ds18:')) {
      return this.assign(target, { k: 'list', line: value.line, items: [{ k: 'int', line: value.line, v: 0 }] });
    }
    const v = this.value(value);
    if (v.t === 'none') fail(target.line, 'None cannot be stored in a variable');
    if (isList(v.t)) fail(target.line, 'A list cannot be copied to another variable');
    if (isDict(v.t)) fail(target.line, 'A dictionary cannot be copied to another variable');
    this.learn(c, v.t, target.line, target.id);
    this.markAssigned(c);
    this.line(`${c} = ${v.c};`);
    const pin = this.staticPin(value);
    if (pin !== undefined) this.pinOf.set(c, pin);
  }

  /** Lists live in static storage, which every call of a recursive function would share */
  private notRecursive(line: number): void {
    const fn = this.scope.fn;
    if (fn && this.recursive.has(fn.def.name)) fail(line, 'Lists cannot be created inside a recursive function');
  }

  /** A list local to a function is a static array too; it is filled again on every call */
  private ownList(c: string, line: number): void {
    this.notRecursive(line);
    // ':' cannot occur in a Python name, so this never replaces a global variable
    if (this.scope.fn && c.startsWith('l')) this.globals.set(`:${c}`, c);
  }

  private fillList(c: string, name: string, items: Expr[], line: number): void {
    if (items.length > 256) fail(line, 'A list needs 0 to 256 elements');
    this.facts.lengths.set(c, items.length);
    if (this.facts.dyn.has(c)) this.line(`n${c} = ${items.length};`);
    let type: T = '?';
    items.forEach((item, i) => {
      const v = this.value(item);
      if (!['int', 'float', 'bool', 'str', 'pin', '?'].includes(v.t) && !isObj(v.t)) fail(line, `A list cannot hold ${v.t} values`);
      if (type === '?') type = v.t;
      else if (v.t !== '?' && v.t !== type) fail(line, 'All elements of a list must have the same type');
      this.line(`${c}[${i}] = ${v.c};`);
    });
    this.learn(c, `list:${type}`, line, name);
    if (this.facts.types.get(c) === 'list:?') this.facts.types.set(c, `list:${type}`);
  }

  private augmented(s: Extract<Stmt, { k: 'aug' }>): void {
    let slot: Val;
    if (s.target.k === 'name') {
      const c = this.target(s.target.id, s.line);
      const fn = this.scope.fn;
      if (fn && !fn.locals.has(s.target.id) && !fn.globals.has(s.target.id)) {
        fail(s.line, `Add 'global ${s.target.id}' to change it inside a function`);
      }
      slot = this.value(s.target);
      slot = { c, t: slot.t };
    } else if (s.target.k === 'index') {
      const e = this.element(s.target);
      slot = e;
      if (e.c.includes('(')) {
        const open = e.c.indexOf('[');
        const i = this.temp('int', e.c.slice(open + 1, -1));
        slot = { c: `${e.c.slice(0, open)}[${i}]`, t: e.t };
      }
    } else if (s.target.k === 'attr') {
      const v = this.value(s.target);
      const open = v.c.indexOf('[');
      const at = v.c.slice(open + 1, -1);
      slot = at.includes('(') ? { c: `${v.c.slice(0, open)}[${this.temp('int', at)}]`, t: v.t } : v;
    } else fail(s.line, 'Only variables, attributes and list elements can be assigned');
    this.expect(slot, ['int', 'float'], s.line, `'${s.op}='`);
    const rhs = this.value(s.value);
    this.expect(rhs, NUMERIC, s.line, `'${s.op}='`);
    const result = this.binop(s.op, slot, rhs, s.line);
    if (slot.t !== '?' && result.t !== '?' && slot.t !== result.t) {
      fail(s.line, `'${s.op}=' would change an ${slot.t} into a ${result.t}; start the variable as a decimal number, e.g. 0.0`);
    }
    this.line(`${slot.c} = ${result.c};`);
  }

  private forStmt(s: Extract<Stmt, { k: 'for' }>): void {
    const c = this.target(s.target, s.line);
    const it = s.iter;
    const before = new Set(this.scope.assigned);
    let head: string;
    let first: string;
    let type: T = 'int';
    let runs = false;
    if (it.k === 'call' && this.builtin(it.fn) === 'range') {
      const a = this.args(it, 1, 3, 'range');
      const step = a[2] ? this.constant(a[2]) : 1;
      if (step === undefined || step === 0) fail(s.line, 'The range() step must be a non-zero constant');
      if (Math.abs(step) > 1_000_000) fail(s.line, 'The range() step is too large');
      const start = a.length > 1 ? this.int(a[0]!, 'range()') : '0';
      const h = this.temp('int', start);
      const from = a.length > 1 ? this.constant(a[0]!) : 0;
      const to = this.constant(a.length > 1 ? a[1]! : a[0]!);
      runs = from !== undefined && to !== undefined && (step > 0 ? from < to : from > to);
      const stop = this.temp('int', this.int(a.length > 1 ? a[1]! : a[0]!, 'range()'));
      head = `for (; ${h} ${step > 0 ? '<' : '>'} ${stop}; ${h} += ${num(step)}) {`;
      first = h;
    } else {
      let list: string;
      if (it.k === 'list') {
        this.notRecursive(s.line);
        const hidden = `seq${s.line}`;
        list = `g_${hidden}`;
        this.globals.set(hidden, list);
        this.fillList(list, hidden, it.items, s.line);
      } else {
        const v = this.value(it);
        if (v.t !== '?' && !isList(v.t) && !isDict(v.t)) fail(s.line, "'for' works with range(), a list or a dictionary");
        list = v.c;
      }
      // d.values() yields the value array, named v<dict>
      const values = list.startsWith('vg_');
      const lt = this.facts.types.get(values ? list.slice(1) : list) ?? 'list:?';
      if (isDict(lt)) type = dictTypes(lt)[values ? 1 : 0];
      else type = lt.slice(5) || '?';
      const h = this.temp('int', '0');
      runs = true;
      head = `for (; ${h} < ${this.lenOf(list)}; ${h} += 1) {`;
      // a list that can grow may be empty here
      if (this.facts.dyn.has(list) || !this.facts.lengths.get(list)) runs = false;
      first = `${list}[${h}]`;
    }
    this.learn(c, type, s.line, s.target);
    this.line(head);
    this.markAssigned(c);
    this.indent++;
    this.line(`${c} = ${first};`);
    this.indent--;
    this.scope.loops++;
    this.nested(s.body, this.scope.assigned);
    this.scope.loops--;
    this.line('}');
    // a loop that may run zero times assigns nothing for certain
    this.scope.assigned = runs ? before.add(c) : before;
  }

  // ---------- expressions ----------

  private callsUser(e: Expr): boolean {
    let found = false;
    walkExpr(e, (x) => {
      if (this.callees(x).length) found = true;
    });
    return found;
  }

  private dictCreate(c: string, name: string, e: Extract<Expr, { k: 'dict' }>): void {
    const line = e.line;
    if (this.scope.fn) fail(line, 'Dictionaries can only be created at the top level, not inside functions');
    const old = this.facts.types.get(c);
    if (this.listInit.has(c) || (old !== undefined && !isDict(old))) fail(line, `'${name}' already exists; a dictionary is created once`);
    this.listInit.add(c);
    this.facts.dyn.add(c);
    this.learn(c, 'dict:?:?', line, name);
    this.line(`n${c} = 0;`);
    if (e.items.length > DICT_CAP) fail(line, `A dictionary can hold at most ${DICT_CAP} keys`);
    for (const [k, v] of e.items) this.dictPut({ c, t: this.facts.types.get(c)! }, this.value(k), this.value(v), line);
    this.scope.assigned.add(c);
  }

  private checkKey(box: Val, key: Val, line: number): void {
    if (!['int', 'bool', 'str', '?'].includes(key.t)) fail(line, `A dictionary key must be a whole number or text, not ${key.t}`);
    const want = dictTypes(box.t)[0];
    if (want !== '?' && key.t !== '?' && want !== key.t) fail(line, `This dictionary has ${want} keys, not ${key.t}`);
  }

  /** Call that looks a key up: 'find' gives -1 when it is missing, 'index' stops with KeyError */
  private lookup(op: 'find' | 'index', box: Val, key: Val, line: number): string {
    this.checkKey(box, key, line);
    const k = dictTypes(box.t)[0] === 'str' || key.t === 'str' ? 'str' : 'int';
    if (op === 'find') return this.call(`find_${k}`, `pyrt_find_${k}`, box.c, `n${box.c}`, key.c);
    this.use(`find_${k}`);
    this.use('fail');
    this.use(`key_${k}`);
    return `pyrt_key_${k}(${box.c}, n${box.c}, ${key.c}, ${line})`;
  }

  private dictPut(box: Val, key: Val, value: Val, line: number): void {
    this.checkKey(box, key, line);
    if (!['int', 'float', 'bool', 'str', 'pin', '?'].includes(value.t)) fail(line, `A dictionary cannot hold ${value.t} values`);
    this.learn(box.c, `dict:${key.t}:${value.t}`, line, box.c.slice(2));
    const [kt, vt] = dictTypes(this.facts.types.get(box.c)!);
    const v = this.temp(vt, value.c);
    const k = this.temp(kt, key.c);
    const i = this.temp('int', this.lookup('find', { c: box.c, t: this.facts.types.get(box.c)! }, { c: k, t: kt }, line));
    this.use('fail');
    this.line(`if (${i} < 0) {`);
    this.line(`  if (n${box.c} >= ${DICT_CAP}) pyrt_fail("MemoryError: dictionary is full on line ", ${line});`);
    this.line(`  ${i} = n${box.c};`);
    this.line(`  n${box.c} = ${i} + 1;`);
    this.line(`  ${box.c}[${i}] = ${k};`);
    this.line('}');
    this.line(`v${box.c}[${i}] = ${v};`);
  }

  private dictStore(box: Val, target: Extract<Expr, { k: 'index' }>, value: Expr): void {
    const v = this.value(value);
    const held = this.callsUser(value) ? { c: this.temp(v.t, v.c), t: v.t } : v;
    this.dictPut(box, this.value(target.index), held, target.line);
  }

  private dictMethod(e: Extract<Expr, { k: 'call' }>, m: string, box: Val, statement: boolean): Val {
    const vt = dictTypes(box.t)[1];
    switch (m) {
      case 'keys':
      case 'values':
        this.args(e, 0, 0, m);
        return { c: m === 'keys' ? box.c : `v${box.c}`, t: `list:${dictTypes(box.t)[m === 'keys' ? 0 : 1]}` };
      case 'get': {
        const [k, d] = this.args(e, 2, 2, 'get');
        const key = this.value(k!);
        const other = this.value(d!);
        if (vt !== '?' && other.t !== '?' && other.t !== vt) fail(e.line, `get() needs a ${vt} default, not ${other.t}`);
        const i = this.temp('int', this.lookup('find', box, key, e.line));
        return { c: `(${i} < 0 ? ${other.c} : v${box.c}[${i}])`, t: vt === '?' ? other.t : vt };
      }
      case 'pop': {
        const key = this.value(this.args(e, 1, 1, 'pop')[0]!);
        const i = this.temp('int', this.lookup('index', box, key, e.line));
        const out = this.temp(vt, `v${box.c}[${i}]`);
        const [kk, vk] = [this.kind(`list:${dictTypes(box.t)[0]}`, e.line), this.kind(`list:${vt}`, e.line)];
        this.line(`${this.call(`del_${kk}`, `pyrt_del_${kk}`, box.c, `n${box.c}`, i)};`);
        this.line(`${this.call(`del_${vk}`, `pyrt_del_${vk}`, `v${box.c}`, `n${box.c}`, i)};`);
        this.line(`n${box.c} = n${box.c} - 1;`);
        return { c: statement ? '' : out, t: vt };
      }
      case 'clear':
        this.args(e, 0, 0, m);
        if (!statement) fail(e.line, 'clear() does not return a value');
        return { c: `n${box.c} = 0`, t: 'none' };
      default:
        return fail(e.line, `'.${m}()' is not supported for a dictionary`);
    }
  }

  private lenOf(c: string): string {
    if (c.startsWith('vg_')) return `n${c.slice(1)}`;
    return this.facts.dyn.has(c) ? `n${c}` : String(this.facts.lengths.get(c) ?? 1);
  }

  /** Element type of a list: which helper family handles it */
  private kind(t: T, line: number): 'int' | 'float' | 'str' {
    const item = t.slice(5);
    if (item === 'float' || item === 'str') return item;
    if (item === 'int' || item === 'bool' || item === '?' || item === 'pin') return 'int';
    return fail(line, `This is not supported on a list of ${item}`);
  }

  /** Calls a list helper with (array, length, ...) */
  private listCall(op: string, list: Val, line: number, ...rest: Array<string | number>): string {
    const k = this.kind(list.t, line);
    if (!HELPERS[`${op}_${k}`]) fail(line, `${op}() is not supported on a list of ${k}`);
    return this.call(`${op}_${k}`, `pyrt_${op}_${k}`, list.c, this.lenOf(list.c), ...rest);
  }

  private contains(x: Expr, box: Expr, line: number): string {
    const list = this.value(box);
    if (isDict(list.t)) return `(${this.lookup('find', list, this.value(x), line)} >= 0)`;
    if (list.t !== '?' && !isList(list.t)) fail(line, "'in' works with lists and dictionaries");
    const v = this.value(x);
    if (list.t === '?') return '0';
    const item = list.t.slice(5);
    if (item !== '?' && v.t !== '?' && (item === 'str') !== (v.t === 'str')) fail(line, `'in' cannot look for a ${v.t} in a list of ${item}`);
    if (v.t === 'float' && item !== 'float') fail(line, "'in' cannot look for a decimal number in a list of whole numbers");
    return `(${this.listCall('find', list, line, v.c)} >= 0)`;
  }

  private listMethod(e: Extract<Expr, { k: 'call' }>, fn: Extract<Expr, { k: 'attr' }>, list: Val, statement: boolean): Val {
    const m = fn.name;
    const name = fn.obj.k === 'name' ? fn.obj.id : 'list';
    const none = (c: string): Val => {
      if (!statement) fail(e.line, `${m}() does not return a value`);
      return { c, t: 'none' };
    };
    const item = (x: Expr, grows: boolean): string => {
      const v = this.value(x);
      if (!['int', 'float', 'bool', 'str', 'pin', '?'].includes(v.t) && !isObj(v.t)) fail(e.line, `A list cannot hold ${v.t} values`);
      if (grows) this.learn(list.c, `list:${v.t}`, e.line, name);
      else if (v.t !== '?' && list.t !== 'list:?') this.expect(v, list.t === 'list:int' || list.t === 'list:bool' ? ['int', 'bool'] : [list.t.slice(5)], e.line, `${m}()`);
      return v.c;
    };
    const size = `n${list.c}`;
    const grow = () => {
      this.facts.dyn.add(list.c);
      this.use('fail');
      this.line(`if (${size} >= ${Math.max(LIST_CAP, this.facts.lengths.get(list.c) ?? 0)}) pyrt_fail("MemoryError: list is full on line ", ${e.line});`);
    };
    switch (m) {
      case 'append': {
        const v = item(this.args(e, 1, 1, m)[0]!, true);
        const held = this.temp((this.facts.types.get(list.c) ?? 'list:?').slice(5), v);
        grow();
        this.line(`${list.c}[${size}] = ${held};`);
        return none(`${size} = ${size} + 1`);
      }
      case 'insert': {
        const [i, x] = this.args(e, 2, 2, m);
        const at = this.int(i!, 'insert()');
        const v = item(x!, true);
        grow();
        this.line(`${this.listCall('ins', { c: list.c, t: this.facts.types.get(list.c) ?? list.t }, e.line, at, v)};`);
        return none(`${size} = ${size} + 1`);
      }
      case 'pop': {
        const a = this.args(e, 0, 1, m);
        this.facts.dyn.add(list.c);
        this.use('fail');
        this.line(`if (${size} == 0) pyrt_fail("IndexError: pop from empty list on line ", ${e.line});`);
        const at = a[0] ? this.call('idx', 'pyrt_idx', this.int(a[0], 'pop()'), size, e.line) : `${size} - 1`;
        const i = this.temp('int', at);
        const t = list.t.slice(5);
        const out = this.temp(t, `${list.c}[${i}]`);
        this.line(`${this.listCall('del', list, e.line, i)};`);
        this.line(`${size} = ${size} - 1;`);
        return { c: statement ? '' : out, t };
      }
      case 'remove': {
        this.facts.dyn.add(list.c);
        const v = item(this.args(e, 1, 1, m)[0]!, false);
        const i = this.temp('int', this.listCall('index', list, e.line, v, e.line));
        this.line(`${this.listCall('del', list, e.line, i)};`);
        return none(`${size} = ${size} - 1`);
      }
      case 'clear':
        this.args(e, 0, 0, m);
        this.facts.dyn.add(list.c);
        return none(`${size} = 0`);
      case 'index':
      case 'count': {
        const v = item(this.args(e, 1, 1, m)[0]!, false);
        return { c: this.listCall(m, list, e.line, v, ...(m === 'index' ? [e.line] : [])), t: 'int' };
      }
      case 'reverse':
        this.args(e, 0, 0, m);
        return none(this.listCall('reverse', list, e.line));
      case 'sort': {
        const a = this.args(e, 0, 0, m, ['reverse']);
        const down = e.kw[0]?.[1];
        return none(this.listCall('sort', list, e.line, down ? this.cond(down) : a.length));
      }
      default:
        return fail(e.line, `'.${m}()' is not supported for a list`);
    }
  }

  private element(e: Extract<Expr, { k: 'index' }>): Val {
    const list = this.value(e.obj);
    if (isDict(list.t)) {
      const i = this.lookup('index', list, this.value(e.index), e.line);
      return { c: `v${list.c}[${i}]`, t: dictTypes(list.t)[1] };
    }
    if (list.t !== '?' && !isList(list.t)) fail(e.line, 'Only lists and dictionaries can be indexed');
    const dyn = this.facts.dyn.has(list.c);
    const n = this.lenOf(list.c);
    // only literal indexes are judged at compile time; named ones raise when (and if) the line runs
    const fixed = !dyn && (e.index.k === 'int' || e.index.k === 'unary') ? this.constant(e.index) : undefined;
    let index: string;
    if (fixed !== undefined) {
      const size = Number(n);
      const i = fixed < 0 ? fixed + size : fixed;
      if (this.final && (i < 0 || i >= size)) fail(e.line, `IndexError: the list has ${size} elements`);
      index = String(Math.max(0, i));
    } else index = this.call('idx', 'pyrt_idx', this.int(e.index, 'A list index'), n, e.line);
    return { c: `${list.c}[${index}]`, t: list.t === '?' ? '?' : list.t.slice(5) };
  }

  private cond(e: Expr): string {
    if (e.k === 'boolop') this.noPop(e.right);
    if (e.k === 'boolop') return `(${this.cond(e.left)} ${e.op === 'and' ? '&&' : '||'} ${this.cond(e.right)})`;
    if (e.k === 'unary' && e.op === 'not') return `(!${this.cond(e.arg)})`;
    const v = this.value(e);
    this.expect(v, NUMERIC, e.line, 'A condition');
    return v.t === 'float' ? `(${v.c} != 0.0)` : v.c;
  }

  private binop(op: string, l: Val, r: Val, line: number): Val {
    const real = l.t === 'float' || r.t === 'float';
    if (!real && op !== '/') {
      const logical = (op === '&' || op === '|' || op === '^') && l.t === 'bool' && r.t === 'bool';
      const unknown = l.t === '?' || r.t === '?';
      return { c: this.arith(op, l.c, r.c, line), t: logical ? 'bool' : unknown ? '?' : 'int' };
    }
    const out = (c: string): Val => ({ c, t: 'float' });
    switch (op) {
      case '+':
      case '-':
      case '*': return out(`((float)${l.c} ${op} (float)${r.c})`);
      case '/': return out(this.call('fdiv', 'pyrt_fdiv', l.c, r.c, line));
      case '//': return out(this.call('ffloordiv', 'pyrt_ffloordiv', l.c, r.c, line));
      case '%': return out(this.call('fmod', 'pyrt_fmod', l.c, r.c, line));
      case '**':
        if (r.t === 'float') fail(line, 'A decimal exponent is not supported in **');
        return out(this.call('fpow', 'pyrt_fpow', l.c, r.c, line));
      default: return fail(line, `'${op}' needs whole numbers`);
    }
  }

  private arith(op: string, a: string, b: string, line: number): string {
    switch (op) {
      case '+': return this.call('add', 'pyrt_add', a, b, line);
      case '-': return this.call('sub', 'pyrt_sub', a, b, line);
      case '*': return this.call('mul', 'pyrt_mul', a, b, line);
      case '//': return this.call('floordiv', 'pyrt_floordiv', a, b, line);
      case '%': return this.call('mod', 'pyrt_mod', a, b, line);
      case '**': return this.call('pow', 'pyrt_pow', a, b, line);
      case '<<': return this.call('shl', 'pyrt_shl', a, b, line);
      case '>>': return this.call('shr', 'pyrt_shr', a, b, line);
      case '&':
      case '|':
      case '^': return `(${a} ${op} ${b})`;
      default:
        return fail(line, `'${op}' is not supported`);
    }
  }

  private value(e: Expr, statement = false): Val {
    switch (e.k) {
      case 'int':
        if (e.v > INT_MAX) fail(e.line, 'This number does not fit in 32 bits');
        return { c: String(e.v), t: 'int' };
      case 'bool':
        return { c: e.v ? '1' : '0', t: 'bool' };
      case 'excmsg':
        return { c: 'pyrt_msg', t: 'str' };
      case 'str':
        return { c: this.string(e.v, e.line), t: 'str' };
      case 'float':
        if (!Number.isFinite(Math.fround(e.v))) fail(e.line, 'This number is too large');
        return { c: floatLit(e.v), t: 'float' };
      case 'none':
        return fail(e.line, 'None is not supported as a value');
      case 'fstr':
        return fail(e.line, 'f-strings are only supported inside print()');
      case 'list':
        return fail(e.line, 'A list must be assigned to a variable first');
      case 'dict':
        return fail(e.line, 'A dictionary must be assigned to a variable first');
      case 'name':
        return this.variable(e.id, e.line);
      case 'index':
        return this.element(e);
      case 'attr':
        return this.attribute(e);
      case 'call':
        return this.callExpr(e, statement);
      case 'unary': {
        if (e.op === 'not') return { c: `(!${this.cond(e.arg)})`, t: 'bool' };
        if (e.op === '-' && e.arg.k === 'int') {
          if (e.arg.v > -INT_MIN) fail(e.line, 'This number does not fit in 32 bits');
          return { c: num(-e.arg.v), t: 'int' };
        }
        if (e.op === '-' && e.arg.k === 'float') return { c: `(-${this.value(e.arg).c})`, t: 'float' };
        const v = this.value(e.arg);
        this.expect(v, e.op === '~' ? ['int', 'bool'] : NUMERIC, e.line, `'${e.op}'`);
        const t = v.t === 'float' || v.t === '?' ? v.t : 'int';
        if (e.op === '+') return { c: v.c, t };
        return { c: e.op === '~' ? `(~${v.c})` : v.t === 'float' ? `(-${v.c})` : this.arith('-', '0', v.c, e.line), t };
      }
      case 'bin': {
        const l = this.value(e.left);
        const r = this.value(e.right);
        if (l.t === 'str' || r.t === 'str') fail(e.line, 'Strings can only be joined inside print()');
        this.expect(l, NUMERIC, e.line, `'${e.op}'`);
        this.expect(r, NUMERIC, e.line, `'${e.op}'`);
        return this.binop(e.op, l, r, e.line);
      }
      case 'compare': {
        if (e.rest[0]![0] === 'in' || e.rest[0]![0] === 'not in') {
          const c = this.contains(e.first, e.rest[0]![1], e.line);
          return { c: e.rest[0]![0] === 'in' ? c : `(!${c})`, t: 'bool' };
        }
        const items = [e.first, ...e.rest.map((x) => x[1])];
        items.slice(1, -1).forEach((m) => {
          if (m.k !== 'name' && m.k !== 'int' && m.k !== 'float') fail(e.line, 'The middle of a chained comparison must be a variable or number');
        });
        const vals = items.map((x) => this.value(x));
        vals.forEach((v) => this.expect(v, NUMERIC, e.line, 'A comparison'));
        const parts = e.rest.map(([op], i) => `(${vals[i]!.c} ${op} ${vals[i + 1]!.c})`);
        return { c: parts.length === 1 ? parts[0]! : `(${parts.join(' && ')})`, t: 'bool' };
      }
      case 'boolop': {
        this.noPop(e.right);
        const l = this.value(e.left);
        const r = this.value(e.right);
        for (const v of [l, r]) {
          if (v.t !== 'bool' && v.t !== '?') fail(e.line, `'${e.op}' on numbers is only supported in if/while conditions`);
        }
        return { c: `(${l.c} ${e.op === 'and' ? '&&' : '||'} ${r.c})`, t: 'bool' };
      }
      case 'ifexp': {
        this.noPop(e.then);
        this.noPop(e.other);
        const c = this.cond(e.cond);
        const a = this.value(e.then);
        const b = this.value(e.other);
        if (a.t !== b.t && a.t !== '?' && b.t !== '?') fail(e.line, 'Both sides of a conditional expression must have the same type');
        return { c: `(${c} ? ${a.c} : ${b.c})`, t: a.t === '?' ? b.t : a.t };
      }
    }
  }

  private variable(name: string, line: number): Val {
    const fn = this.scope.fn;
    if (this.fns.has(name)) fail(line, `'${name}' is a function; call it with ()`);
    if (this.classes.has(name)) fail(line, `'${name}' is a class; create one with ${name}(). To call a base class method use super()`);
    if (!fn?.locals.has(name) && !this.globals.has(name)) {
      fail(line, this.imports.has(name) ? `'${name}' cannot be used as a value` : `NameError: '${name}' is not defined`);
    }
    const c = this.cname(fn, name);
    if (!this.scope.assigned.has(c)) {
      if (fn && c.startsWith('g_')) this.mergeSet(this.facts.needs, fn.def.name, [c]);
      else fail(line, `'${name}' may be used before it is given a value`);
    }
    return { c, t: this.typeOf(c, line, name) };
  }

  private string(text: string, line: number): string {
    if (/[^\x20-\x7e\n\t]/.test(text) || text.includes('\\')) {
      fail(line, 'Only plain ASCII text is supported in strings (no backslashes)');
    }
    let out = text.replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t');
    // the sketch preprocessor renumbers "digitalWrite(33" even inside text on boards with pin aliases
    if (Object.keys(this.board.env?.aliases ?? {}).length) out = out.replace(/\(/g, '\\(');
    return `"${out}"`;
  }

  private callExpr(e: Extract<Expr, { k: 'call' }>, statement: boolean): Val {
    if (e.fn.k === 'name' && e.fn.id === 'super' && !this.fns.has('super')) {
      fail(e.line, 'super() only works as super().method(...) inside a method of a class with a base class');
    }
    if (e.fn.k === 'name' && this.fns.has(e.fn.id)) return this.userCall(e, this.fns.get(e.fn.id)!, statement);
    if (e.fn.k === 'name' && this.classes.has(e.fn.id)) return this.construct(e, this.classes.get(e.fn.id)!);
    const name = this.builtin(e.fn);
    if (name === undefined) {
      if (e.fn.k === 'attr') return this.method(e, e.fn, statement);
      return fail(e.line, e.fn.k === 'name' ? `NameError: '${e.fn.id}' is not defined (missing import?)` : 'This cannot be called');
    }
    const none = (c: string): Val => {
      if (!statement) fail(e.line, `${name.replace(/^\w+\./, '')}() does not return a value`);
      return { c, t: 'none' };
    };
    const one = () => this.int(this.args(e, 1, 1, name)[0]!, `${name}()`);
    switch (name) {
      case 'print':
        this.print(e);
        return none('');
      case 'math.sqrt':
      case 'math.fabs': {
        const v = this.number(this.args(e, 1, 1, name)[0]!, `${name}()`);
        return { c: `${name === 'math.sqrt' ? 'sqrt' : 'abs'}((float)${v.c})`, t: 'float' };
      }
      case 'math.floor':
      case 'math.ceil': {
        const v = this.number(this.args(e, 1, 1, name)[0]!, `${name}()`);
        return { c: v.t === 'float' ? `${name.slice(5)}(${v.c})` : v.c, t: 'int' };
      }
      case 'math.pow': {
        const [a, b] = this.args(e, 2, 2, name).map((x) => this.number(x, `${name}()`));
        return { c: `pow((float)${a!.c}, (float)${b!.c})`, t: 'float' };
      }
      case 'random.randint': {
        const [a, b] = this.args(e, 2, 2, name).map((x) => this.int(x, `${name}()`));
        return { c: `random(${a}, (${b}) + 1)`, t: 'int' };
      }
      case 'random.randrange': {
        const a = this.args(e, 1, 2, name).map((x) => this.int(x, `${name}()`));
        return { c: `random(${a.join(', ')})`, t: 'int' };
      }
      case 'random.seed':
        return none(`randomSeed(${one()})`);
      case 'random.choice': {
        const list = this.args(e, 1, 1, name)[0]!;
        this.imports.set('__randrange', 'random.randrange');
        const call = (id: string, x: Expr): Expr => ({ k: 'call', line: e.line, fn: { k: 'name', line: e.line, id }, args: [x], kw: [] });
        return this.value({ k: 'index', line: e.line, obj: list, index: call('__randrange', call('len', list)) });
      }
      case 'machine.Pin':
        return { c: this.newPin(e), t: 'pin' };
      case 'machine.PWM':
        return this.newPwm(e);
      case 'machine.I2C':
      case 'machine.SoftI2C':
        this.args(e, 0, 1, 'I2C', ['scl', 'sda', 'freq']);
        if (e.kw.some(([k]) => k !== 'freq')) this.warnings.push(`Note: line ${e.line}: I2C always uses the board's own SDA and SCL pins`);
        return { c: '0', t: 'i2c' };
      case 'dht.DHT11':
      case 'dht.DHT22': {
        const pin = this.devicePin(this.args(e, 1, 1, name)[0]!);
        const kind = name.slice(4);
        const obj = this.device('DHT', `pydht${pin}_${kind}`, (n) => `DHT ${n}(${pin}, ${kind});`);
        this.line(`${obj}.begin();`);
        return { c: '0', t: `${kind.toLowerCase()}:${obj}` };
      }
      case 'onewire.OneWire':
        return { c: '0', t: `onewire:${this.devicePin(this.args(e, 1, 1, name)[0]!)}` };
      case 'ds18x20.DS18X20': {
        const bus = this.value(this.args(e, 1, 1, name)[0]!);
        if (bus.t === '?' && !this.final) return { c: '0', t: '?' };
        if (!bus.t.startsWith('onewire:')) fail(e.line, 'DS18X20() needs a onewire.OneWire bus');
        const pin = bus.t.slice(8);
        this.device('OneWire', `pyow${pin}`, (n) => `OneWire ${n}(${pin});`);
        const obj = this.device('DallasTemperature', `pyds${pin}`, (n) => `DallasTemperature ${n}(&pyow${pin});`);
        this.line(`${obj}.begin();`);
        return { c: '0', t: `ds18:${obj}` };
      }
      case 'servo.Servo': {
        const obj = this.servo(this.devicePin(this.args(e, 1, 1, 'Servo')[0]!));
        return { c: '0', t: `servo:${obj}` };
      }
      case 'i2c_lcd.I2cLcd':
      case 'machine_i2c_lcd.I2cLcd':
      case 'pico_i2c_lcd.I2cLcd': {
        const [bus, ...rest] = this.args(e, 4, 4, 'I2cLcd');
        this.expect(this.value(bus!), ['i2c'], e.line, 'I2cLcd()');
        const [addr, rows, cols] = rest.map((x) => this.constant(x) ?? fail(e.line, 'The I2cLcd address and size must be constants'));
        this.headers.add('Wire');
        const obj = this.device('LiquidCrystal_I2C', `pylcd${addr}_${cols}x${rows}`, (n) => `LiquidCrystal_I2C ${n}(${addr}, ${cols}, ${rows});`);
        this.line(`${obj}.init();`);
        this.line(`${obj}.backlight();`);
        return { c: '0', t: `lcd:${obj}` };
      }
      case 'machine.ADC':
        return { c: String(this.adcPin(e)), t: 'adc' };
      case 'time.sleep':
        this.sleep(this.args(e, 1, 1, 'sleep')[0]!);
        return none('');
      case 'time.sleep_ms':
        return none(this.call('sleep', 'pyrt_sleep_ms', one()));
      case 'time.sleep_us':
        return none(`delayMicroseconds(${one()})`);
      case 'time.ticks_ms':
      case 'time.ticks_us':
        this.args(e, 0, 0, name);
        return { c: name.endsWith('ms') ? 'millis()' : 'micros()', t: 'int' };
      case 'time.ticks_diff':
      case 'time.ticks_add': {
        const [a, b] = this.args(e, 2, 2, name);
        const op = name.endsWith('diff') ? '-' : '+';
        return { c: `(${this.int(a!, name)} ${op} ${this.int(b!, name)})`, t: 'int' };
      }
      case 'micropython.const':
        return { c: one(), t: 'int' };
      case 'int': {
        const v = this.number(this.args(e, 1, 1, name)[0]!, 'int()');
        return { c: v.t === 'float' ? this.call('fint', 'pyrt_fint', v.c, e.line) : v.c, t: 'int' };
      }
      case 'float': {
        const v = this.number(this.args(e, 1, 1, name)[0]!, 'float()');
        return { c: `((float)${v.c})`, t: 'float' };
      }
      case 'round': {
        const a = this.args(e, 1, 2, name);
        const v = this.number(a[0]!, 'round()');
        if (!a[1]) return v.t === 'float' ? { c: this.call('round', 'pyrt_round', v.c, e.line), t: 'int' } : { c: v.c, t: v.t === '?' ? '?' : 'int' };
        const n = this.constant(a[1]);
        if (n === undefined || n < 0 || n > 6) fail(e.line, 'round() needs a constant number of places from 0 to 6');
        return v.t === 'float' ? { c: this.call('roundn', 'pyrt_roundn', v.c, n), t: 'float' } : { c: v.c, t: v.t === '?' ? '?' : 'int' };
      }
      case 'bool': {
        const v = this.number(this.args(e, 1, 1, name)[0]!, 'bool()');
        return { c: `(${v.c} != ${v.t === 'float' ? '0.0' : '0'})`, t: 'bool' };
      }
      case 'abs': {
        const v = this.number(this.args(e, 1, 1, name)[0]!, 'abs()');
        if (v.t === 'float') return { c: `abs(${v.c})`, t: 'float' };
        return { c: this.call('abs', 'pyrt_abs', v.c, e.line), t: v.t === '?' ? '?' : 'int' };
      }
      case 'sum':
      case 'min':
      case 'max': {
        if (name === 'sum' || e.args.length === 1) {
          const v = this.value(this.args(e, 1, 1, name)[0]!);
          if (v.t !== '?' && !isList(v.t)) fail(e.line, `${name}() needs a list`);
          if (v.t === '?') return { c: '0', t: '?' };
          const item = v.t.slice(5);
          return { c: this.listCall(name, v, e.line, e.line), t: item === 'bool' ? 'int' : item };
        }
        const list = this.args(e, 2, 8, name).map((a) => this.number(a, `${name}()`));
        const reals = list.filter((v) => v.t === 'float').length;
        const unknown = list.some((v) => v.t === '?');
        if (reals && !unknown && reals < list.length) fail(e.line, `${name}() cannot mix whole and decimal numbers; write 1.0 instead of 1`);
        return { c: list.map((v) => v.c).reduce((a, b) => `${name}(${a}, ${b})`), t: reals ? 'float' : unknown ? '?' : 'int' };
      }
      case 'len': {
        const v = this.value(this.args(e, 1, 1, 'len')[0]!);
        if (v.t !== '?' && !isList(v.t) && !isDict(v.t)) fail(e.line, 'len() is only supported for lists and dictionaries');
        return { c: this.lenOf(v.c), t: 'int' };
      }
      default:
        return fail(e.line, `'${name}' is not supported here`);
    }
  }

  private construct(e: Extract<Expr, { k: 'call' }>, cls: Cls): Val {
    if (!this.scope.fn && !this.scope.assigned.has(`def:${cls.name}`)) fail(e.line, `'${cls.name}' is used before it is defined`);
    const t = `obj:${cls.name}`;
    const n = `nobj${cls.index}`;
    this.use('fail');
    this.line(`if (${n} >= ${OBJ_CAP}) pyrt_fail("MemoryError: too many ${cls.name} objects on line ", ${e.line});`);
    const id = this.temp(t, n);
    this.line(`${n} = ${n} + 1;`);
    const init = this.fns.get(`${cls.name}.__init__`);
    if (init) this.line(`${this.userCall(e, init, true, { c: id, t }).c};`);
    else this.args(e, 0, 0, cls.name);
    return { c: id, t };
  }

  private classOf(obj: Val, line: number, name: string): Cls {
    const cls = this.classes.get(obj.t.slice(4));
    if (!isObj(obj.t) || !cls) fail(line, `'.${name}' is not supported for ${obj.t}`);
    return cls;
  }

  private attribute(e: Extract<Expr, { k: 'attr' }>): Val {
    const known = this.builtin(e);
    if (known === 'math.pi') return { c: floatLit(Math.PI), t: 'float' };
    if (known !== undefined) fail(e.line, `'.${e.name}' is not supported here`);
    const obj = this.value(e.obj);
    if (obj.t === '?' && !this.final) return { c: '0', t: '?' };
    const cls = this.classOf(obj, e.line, e.name);
    if (this.fns.has(`${cls.name}.${e.name}`)) fail(e.line, `'${e.name}' is a method; call it with ()`);
    if (!cls.attrs.has(e.name)) fail(e.line, `AttributeError: '${cls.name}' has no attribute '${e.name}' (set it in __init__)`);
    const c = `f${cls.index}_${e.name}`;
    return { c: `${c}[${obj.c}]`, t: this.typeOf(c, e.line, e.name) };
  }

  private attrStore(target: Extract<Expr, { k: 'attr' }>, value: Expr): void {
    const v = this.value(value);
    const held = this.callsUser(value) ? this.temp(v.t, v.c) : v.c;
    const obj = this.value(target.obj);
    if (obj.t === '?' && !this.final) return;
    const cls = this.classOf(obj, target.line, target.name);
    if (!cls.attrs.has(target.name)) fail(target.line, `'${cls.name}.${target.name}' must first be set in __init__`);
    if (!['int', 'float', 'bool', 'str', 'pin', 'pwm', 'adc', '?'].includes(v.t) && !isObj(v.t)) {
      fail(target.line, `An attribute cannot hold a ${v.t}`);
    }
    const c = `f${cls.index}_${target.name}`;
    this.learn(c, v.t, target.line, `${cls.name}.${target.name}`);
    this.line(`${c}[${obj.c}] = ${held};`);
  }

  private userCall(e: Extract<Expr, { k: 'call' }>, fn: Fn, statement: boolean, self?: Val): Val {
    const { name, params, line } = fn.def;
    const skip = self ? 1 : 0;
    const want = params.length - skip;
    const defaults = fn.def.defaults ?? [];
    const names = params.slice(skip);
    const given = this.args(e, 0, want, name, defaults.length ? names : []);
    const args: Expr[] = [];
    names.forEach((p, i) => {
      const value = given[i] ?? e.kw.find(([k]) => k === p)?.[1] ?? defaults[i + skip];
      if (value) args.push(value);
    });
    if (args.length !== want) this.args({ ...e, kw: [] }, want, want, name);
    const values = [...(self ? [self] : []), ...args.map((a) => this.value(a))].map((v, i) => {
      if (!['int', 'float', 'bool', 'str', 'pin', 'pwm', 'adc', '?'].includes(v.t) && !isObj(v.t)) fail(e.line, `A ${v.t} cannot be passed to a function`);
      this.learn(this.cname(fn, params[i]!), v.t, e.line, `parameter '${params[i]}'`);
      return v.c;
    });
    const caller = this.scope.fn;
    const needs = [...(this.facts.needs.get(name) ?? [])].filter((n) => !this.scope.assigned.has(n));
    if (caller) this.mergeSet(this.facts.needs, caller.def.name, needs);
    else {
      if (!this.scope.assigned.has(`def:${name}`)) fail(e.line, `'${name}' is called before it is defined`);
      if (needs.length) fail(e.line, `'${name}' uses '${needs[0]!.slice(2)}' before it is given a value`);
    }
    for (const g of this.facts.gives.get(name) ?? []) this.scope.assigned.add(g);
    const rt = this.returnType(fn);
    if (!statement) {
      if (rt === 'none') fail(e.line, `'${name}' does not return a value`);
      if (!returns(fn.def.body)) fail(line, `'${name}' must end with a return on every path`);
    }
    return { c: `${fn.c}(${values.join(', ')})`, t: rt };
  }

  private method(e: Extract<Expr, { k: 'call' }>, fn: Extract<Expr, { k: 'attr' }>, statement: boolean): Val {
    const obj = this.value(fn.obj);
    if (isList(obj.t)) return this.listMethod(e, fn, obj, statement);
    if (isDict(obj.t)) return this.dictMethod(e, fn.name, obj, statement);
    if (isObj(obj.t)) {
      const cls = this.classOf(obj, e.line, fn.name);
      const found = this.fns.get(`${cls.name}.${fn.name}`);
      if (!found) fail(e.line, `AttributeError: '${cls.name}' has no method '${fn.name}'`);
      return this.userCall(e, found, statement, obj);
    }
    if (obj.t === '?' && !this.final && this.callees(e).length) return { c: '0', t: '?' };
    const m = fn.name;
    const act = (c: string): Val => ({ c, t: 'none' });
    if (obj.t.includes(':')) return this.deviceMethod(e, m, obj.t) ?? fail(e.line, `'.${m}()' is not supported for ${obj.t.split(':')[0]}`);
    const set = (v: string | number) => act(this.call('pins', 'pyrt_pin_set', obj.c, v));
    if (obj.t === 'pin' || obj.t === '?') {
      if (m === 'value') {
        const a = this.args(e, 0, 1, 'value');
        return a[0] ? set(this.int(a[0], 'value()')) : { c: this.call('pins', 'pyrt_pin_get', obj.c), t: 'int' };
      }
      if (['on', 'off', 'high', 'low', 'toggle'].includes(m)) {
        this.args(e, 0, 0, m);
        if (m === 'toggle') return set(`!pyrt_out[${obj.c}]`);
        return set(m === 'on' || m === 'high' ? 1 : 0);
      }
    }
    if (obj.t === 'pwm' || obj.t === '?') {
      if (m === 'duty_u16' || m === 'duty') {
        if (m === 'duty' && !this.board.hasDuty) fail(e.line, 'This board has no duty(); use duty_u16()');
        const a = this.args(e, 1, 1, m);
        const helper = m === 'duty' ? 'duty10' : 'duty16';
        return act(this.call(helper, `pyrt_${helper}`, obj.c, this.int(a[0]!, `${m}()`), e.line));
      }
      if (m === 'freq') {
        this.frequency(this.args(e, 1, 1, 'freq')[0]!);
        return act('');
      }
      if (m === 'deinit') {
        this.args(e, 0, 0, m);
        return act(`digitalWrite(${obj.c}, 0)`);
      }
    }
    if (obj.t === 'adc' || obj.t === '?') {
      if (m === 'read_u16') {
        this.args(e, 0, 0, m);
        return { c: this.call('u16', 'pyrt_read_u16', obj.c), t: 'int' };
      }
      if (m === 'read') {
        this.args(e, 0, 0, m);
        const max = this.board.readMax;
        if (!max) fail(e.line, 'This board has no read(); use read_u16()');
        return { c: max === 1023 ? `analogRead(${obj.c})` : `(${this.call('u16', 'pyrt_read_u16', obj.c)} / 16)`, t: 'int' };
      }
    }
    return fail(e.line, `'.${m}()' is not supported for ${obj.t}`);
  }

  /** pop() is translated into statements, so it cannot sit where Python might skip it */
  private noPop(e: Expr): void {
    walkExpr(e, (x) => {
      if (x.k === 'call' && x.fn.k === 'attr' && x.fn.name === 'pop') fail(x.line, 'Put pop() on its own line, not inside and/or/if-else');
    });
  }

  private number(e: Expr, what: string): Val {
    const v = this.value(e);
    this.expect(v, NUMERIC, e.line, what);
    return v;
  }

  private frequency(e: Expr): void {
    const f = this.constant(e);
    if (f === undefined || f < 100) {
      fail(e.line, 'The PWM frequency is fixed in the simulator: only a constant freq() of 100 Hz or more is accepted');
    }
    const note = `Note: line ${e.line}: PWM frequency is fixed in the simulator, freq(${f}) has no effect`;
    this.warnings.push(note);
    this.line(`Serial.println(${this.string(note, e.line)});`);
  }

  private pinNumber(e: Expr): number {
    if (e.k === 'str') {
      const key = e.v.toUpperCase().replace('.', '_');
      const bit = this.board.names.get(key === 'LED' ? 'LED_BUILTIN' : key);
      if (bit === undefined) fail(e.line, `This board has no pin called '${e.v}'`);
      return bit;
    }
    const n = this.constant(e);
    if (n === undefined) fail(e.line, 'A pin number must be a constant');
    const bit = this.board.numbers.get(n);
    if (bit === undefined) {
      fail(e.line, this.board.numbers.size ? `This board has no usable GPIO ${n}` : "Name the pin on this board, for example Pin('PA5')");
    }
    return bit;
  }

  private staticPin(e: Expr): number | undefined {
    if (e.k === 'call' && this.builtin(e.fn) === 'machine.Pin' && e.args[0]) return this.pinNumber(e.args[0]);
    return undefined;
  }

  private pinConstant(e: Expr, what: 'Pin.IN' | 'Pin.OUT' | 'Pin.PULL_UP'): boolean {
    return this.builtin(e) === `machine.${what}`;
  }

  private newPin(e: Extract<Expr, { k: 'call' }>): string {
    const a = this.args(e, 1, 3, 'Pin', ['mode', 'pull', 'value']);
    const kw = new Map(e.kw);
    const bit = this.pinNumber(a[0]!);
    const mode = a[1] ?? kw.get('mode');
    const pull = a[2] ?? kw.get('pull');
    const value = kw.get('value');
    if (pull && !this.pinConstant(pull, 'Pin.PULL_UP')) fail(e.line, 'Only Pin.PULL_UP is simulated (no pull-down)');
    let code: number | undefined;
    if (mode) {
      if (this.pinConstant(mode, 'Pin.OUT')) code = 1;
      else if (this.pinConstant(mode, 'Pin.IN')) code = pull ? 2 : 0;
      else fail(e.line, 'The pin mode must be Pin.IN or Pin.OUT');
    } else if (pull) code = 2;
    this.use('pins');
    if (value) this.line(`pyrt_pin_set(${bit}, ${this.int(value, 'value=')});`);
    if (code !== undefined) this.line(`pyrt_pin_init(${bit}, ${code});`);
    return String(bit);
  }

  // ---------- simulated modules ----------

  private device(header: string, name: string, declare: (name: string) => string): string {
    this.headers.add(header);
    this.devices.set(name, declare(name));
    return name;
  }

  private devicePin(e: Expr): number {
    const bit = this.staticPin(e) ?? (e.k === 'name' ? this.pinOf.get(this.cname(this.scope.fn, e.id)) : undefined);
    return bit ?? this.pinNumber(e);
  }

  private servo(pin: number): string {
    const obj = this.device('Servo', `pysv${pin}`, (n) => `Servo ${n};`);
    this.line(`${obj}.attach(${pin});`);
    return obj;
  }

  /** A pulse width in microseconds; 0 leaves the shaft where it is */
  private pulse(obj: string, us: string): void {
    const t = this.temp('int', us);
    this.line(`if (${t} > 0) ${obj}.write(max(${t}, 544));`);
  }

  /** Methods of the module objects, or undefined when the object has no such method */
  private deviceMethod(e: Extract<Expr, { k: 'call' }>, m: string, type: string): Val | undefined {
    const [kind, obj] = type.split(':') as [string, string];
    const none = (c = ''): Val => ({ c, t: 'none' });
    const arg = (n = 1) => this.args(e, n, n, m);
    const int = (x: Expr) => this.int(x, `${m}()`);
    if (kind === 'dht11' || kind === 'dht22') {
      if (m === 'measure') {
        arg(0);
        this.use('fail');
        const t = this.temp('float', `${obj}.readTemperature()`);
        this.line(`if (${t} != ${t}) pyrt_fail("OSError: DHT sensor did not answer on line ", ${e.line});`);
        return none();
      }
      if (m === 'temperature' || m === 'humidity') {
        arg(0);
        const c = `${obj}.read${m === 'temperature' ? 'Temperature' : 'Humidity'}()`;
        return kind === 'dht11' ? { c: `(int)(${c})`, t: 'int' } : { c, t: 'float' };
      }
    } else if (kind === 'ds18') {
      if (m === 'convert_temp') {
        arg(0);
        return none(`${obj}.requestTemperatures()`);
      }
      if (m === 'read_temp') return { c: `${obj}.getTempCByIndex(${int(arg()[0]!)})`, t: 'float' };
    } else if (kind === 'servo') {
      if (m === 'write' || m === 'angle') return none(`${obj}.write(constrain(${int(arg()[0]!)}, 0, 180))`);
      if (m === 'write_us') {
        this.pulse(obj, int(arg()[0]!));
        return none();
      }
    } else if (kind === 'spwm') {
      if (m === 'duty_u16' || m === 'duty' || m === 'duty_ns') {
        if (m === 'duty' && !this.board.hasDuty) fail(e.line, 'This board has no duty(); use duty_u16()');
        const d = int(arg()[0]!);
        this.pulse(obj, m === 'duty_ns' ? `${d} / 1000` : `constrain(${d}, 0, ${m === 'duty' ? 1023 : 65535}) * 20000 / ${m === 'duty' ? 1023 : 65535}`);
        return none();
      }
      if (m === 'deinit') {
        arg(0);
        return none();
      }
    } else if (kind === 'lcd') {
      if (m === 'clear') {
        arg(0);
        return none(`${obj}.clear()`);
      }
      if (m === 'move_to') {
        const [x, y] = arg(2);
        return none(`${obj}.setCursor(${int(x!)}, ${int(y!)})`);
      }
      if (m === 'putstr' || m === 'putchar') {
        const v = this.value(arg()[0]!);
        this.expect(v, ['str'], e.line, `${m}()`);
        return none(`${obj}.print(${v.c})`);
      }
    }
    return undefined;
  }

  private newPwm(e: Extract<Expr, { k: 'call' }>): Val {
    const a = this.args(e, 1, 1, 'PWM', ['freq', 'duty', 'duty_u16']);
    const v = this.value(a[0]!);
    this.expect(v, ['pin'], e.line, 'PWM()');
    // 40 to 60 Hz is a hobby servo signal, which the Servo library produces
    const freq = e.kw.find(([k]) => k === 'freq')?.[1];
    const hz = freq ? this.constant(freq) : undefined;
    const wired = this.devicePin.bind(this);
    if (hz !== undefined && hz >= 40 && hz <= 60) {
      const out: Val = { c: v.c, t: `spwm:${this.servo(wired(a[0]!))}` };
      for (const [k, x] of e.kw) if (k !== 'freq') this.deviceMethod({ ...e, args: [x], kw: [] }, k, out.t);
      return out;
    }
    const pin = this.temp('int', v.c);
    for (const [k, x] of e.kw) {
      if (k === 'freq') this.frequency(x);
      else {
        if (k === 'duty' && !this.board.hasDuty) fail(e.line, 'This board has no duty; use duty_u16');
        const helper = k === 'duty' ? 'duty10' : 'duty16';
        this.line(`${this.call(helper, `pyrt_${helper}`, pin, this.int(x, k), e.line)};`);
      }
    }
    return { c: pin, t: 'pwm' };
  }

  private adcPin(e: Extract<Expr, { k: 'call' }>): number {
    const x = this.args(e, 1, 1, 'ADC')[0]!;
    let bit = this.staticPin(x);
    if (bit === undefined && x.k === 'name') bit = this.pinOf.get(this.cname(this.scope.fn, x.id));
    if (bit === undefined) {
      const n = this.constant(x);
      const channel = n === undefined ? undefined : this.board.adcChannels.get(n);
      if (channel !== undefined) return channel;
      bit = this.pinNumber(x);
    }
    const arg = this.board.adc.get(bit);
    if (arg === undefined) fail(e.line, 'This pin has no analog input');
    return arg;
  }

  private sleep(e: Expr): void {
    const fixed = e.k === 'float' ? e.v : this.constant(e);
    const emit = (v: Val) => {
      this.expect(v, NUMERIC, e.line, 'sleep()');
      if (v.t === 'float') this.line(`${this.call('sleepf', 'pyrt_sleep_f', v.c, e.line)};`);
      else this.line(`${this.call('sleeps', 'pyrt_sleep_s', v.c, e.line)};`);
    };
    if (fixed !== undefined) {
      const us = Math.round(fixed * 1e6);
      if (us < 0) fail(e.line, 'ValueError: sleep() cannot be negative');
      if (us > 2e12) fail(e.line, 'This sleep is too long');
      if (us >= 1000) this.line(`${this.call('sleep', 'pyrt_sleep_ms', Math.floor(us / 1000))};`);
      if (us % 1000) this.line(`delayMicroseconds(${us % 1000});`);
      return;
    }
    // sleep(x / 1000): milliseconds without needing decimals
    if (e.k === 'bin' && e.op === '/') {
      const d = this.constant(e.right);
      if (d !== undefined && d > 0 && 1000 % d === 0) {
        const left = this.number(e.left, 'sleep()');
        if (left.t === 'float') return emit(this.binop('/', left, { c: String(d), t: 'int' }, e.line));
        const ms = this.arith('*', left.c, String(1000 / d), e.line);
        this.line(`${this.call('sleep', 'pyrt_sleep_ms', ms)};`);
        return;
      }
    }
    emit(this.value(e));
  }

  private print(e: Extract<Expr, { k: 'call' }>): void {
    let sep = ' ';
    let end = '\n';
    for (const [k, v] of e.kw) {
      if ((k !== 'sep' && k !== 'end') || v.k !== 'str') fail(e.line, "print() only supports sep='...' and end='...'");
      if (k === 'sep') sep = v.v;
      else end = v.v;
    }
    const later: Array<() => void> = [];
    const text = (s: string) => {
      if (s) later.push(() => this.line(`Serial.print(${this.string(s, e.line)});`));
    };
    const hold = e.args.some((a) => this.callsUser(a));
    const item = (x: Expr): void => {
      if (x.k === 'str') return text(x.v);
      if (x.k === 'fstr') return x.parts.forEach((p) => (typeof p === 'string' ? text(p) : item(p)));
      if (x.k === 'call' && x.fn.k === 'name' && x.fn.id === '__fixed') {
        const n = this.number(x.args[0]!, 'a :.Nf format');
        const held = this.temp(n.t, n.c);
        later.push(() => this.line(`Serial.print((float)${held}, ${this.constant(x.args[1]!)});`));
        return;
      }
      if (x.k === 'call' && this.builtin(x.fn) === 'str') return item(this.args(x, 1, 1, 'str')[0]!);
      if (x.k === 'bin' && x.op === '+' && this.isText(x)) {
        for (const side of [x.left, x.right]) {
          if (this.final && !this.isText(side)) fail(x.line, 'Join text and numbers with str(), for example "v=" + str(v)');
          item(side);
        }
        return;
      }
      if (x.k === 'none') return text('None');
      const v = this.value(x);
      const c = hold && !isList(v.t) && !isDict(v.t) ? this.temp(v.t, v.c) : v.c;
      later.push(() => this.printValue(c, v.t, e.line));
    };
    e.args.forEach((a, i) => {
      if (i) text(sep);
      item(a);
    });
    text(end);
    later.forEach((emit) => emit());
  }

  private isText(x: Expr): boolean {
    if (x.k === 'attr' && x.obj.k === 'name') {
      const t = this.facts.types.get(this.cname(this.scope.fn, x.obj.id));
      const cls = t && isObj(t) ? this.classes.get(t.slice(4)) : undefined;
      return !!cls && this.facts.types.get(`f${cls.index}_${x.name}`) === 'str';
    }
    if (x.k === 'str' || x.k === 'fstr') return true;
    if (x.k === 'call') return this.builtin(x.fn) === 'str' || (x.fn.k === 'name' && this.facts.types.get(`ret_${x.fn.id}`) === 'str');
    if (x.k === 'name') return this.facts.types.get(this.cname(this.scope.fn, x.id)) === 'str';
    return x.k === 'bin' && x.op === '+' && this.isText(x.left);
  }

  private printValue(c: string, t: T, line: number): void {
    if (isObj(t)) fail(line, `print() of a ${t.slice(4)} object is not supported; print its attributes`);
    if (t === 'int' || t === '?') this.line(`Serial.print(${c});`);
    else if (t === 'float') this.line(`${this.call('pfloat', 'pyrt_print_float', c)};`);
    else if (t === 'bool') this.line(`if (${c}) Serial.print("True"); else Serial.print("False");`);
    else if (t === 'str') {
      // the compiler prints text only from literals and char* variables
      const s = /^[A-Za-z_]\w*$/.test(c) || c.startsWith('"') ? c : this.temp('str', c);
      this.line(`Serial.print(${s});`);
    } else if (t === 'list:int' || t === 'list:bool' || t === 'list:float') {
      const i = this.temp('int');
      this.line('Serial.print("[");');
      this.line(`for (${i} = 0; ${i} < ${this.lenOf(c)}; ${i} += 1) {`);
      this.indent++;
      this.line(`if (${i}) Serial.print(", ");`);
      this.printValue(`${c}[${i}]`, t.slice(5), line);
      this.indent--;
      this.line('}');
      this.line('Serial.print("]");');
    } else if (isDict(t)) {
      const [kt, vt] = dictTypes(t);
      const i = this.temp('int');
      const item = (x: string, type: T) => {
        if (type === 'str') this.line('Serial.print("\'");');
        this.printValue(x, type, line);
        if (type === 'str') this.line('Serial.print("\'");');
      };
      this.line('Serial.print("{");');
      this.line(`for (${i} = 0; ${i} < n${c}; ${i} += 1) {`);
      this.indent++;
      this.line(`if (${i}) Serial.print(", ");`);
      item(`${c}[${i}]`, kt);
      this.line('Serial.print(": ");');
      item(`v${c}[${i}]`, vt);
      this.indent--;
      this.line('}');
      this.line('Serial.print("}");');
    } else fail(line, `print() of a ${t} is not supported`);
  }
}

const snapshot = (f: Facts): string =>
  JSON.stringify([[...f.types], [...f.lengths], [...f.needs].map(([k, v]) => [k, [...v]]), [...f.gives].map(([k, v]) => [k, [...v]]), [...f.dyn]]);

/** Translates MicroPython for the board with MCU architecture `arch` into a sketch that the built-in compiler accepts */
export function compilePython(source: string, arch: string): PythonResult {
  try {
    const program = inherit(parsePython(source));
    const board = pyBoard(arch);
    const facts: Facts = { types: new Map(), lengths: new Map(), needs: new Map(), gives: new Map(), dyn: new Set() };
    for (let pass = 0; pass < 8; pass++) {
      const before = snapshot(facts);
      new Gen(program, board, facts, false).generate();
      if (snapshot(facts) === before) break;
    }
    const gen = new Gen(program, board, facts, true);
    const code = gen.generate();

    const built = compileArduinoCToRv32(code, board.env);
    const assembled = built.ok ? assembleRv32im(built.assembly) : null;
    if (!assembled?.ok) {
      const reason = (built.ok ? assembled?.errors[0]?.message : built.errors[0]?.message) ?? 'unknown error';
      return {
        ok: false,
        code: '',
        errors: [{ line: 1, col: 1, message: `The program could not be built (${reason}). Try moving code into functions.` }],
        warnings: [],
      };
    }
    return { ok: true, code, errors: [], warnings: gen.warnings };
  } catch (err) {
    // the source can come from a stranger's circuit file and is compiled as soon as the chip is selected, so nothing may
    // escape: very long 'elif', 'not' or '**' chains overflow the stack
    const error =
      err instanceof PyError
        ? { line: err.line, col: err.col, message: err.message.replace(/@\w+/g, '') }
        : { line: 1, col: 1, message: 'The program is too deeply nested or too complex to translate' };
    return { ok: false, code: '', errors: [error], warnings: [] };
  }
}
