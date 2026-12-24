/** Lexer and parser for the MicroPython subset. Anything it does not recognise is an error with a line number. */

export class PyError extends Error {
  readonly line: number;
  readonly col: number;
  constructor(line: number, message: string, col = 1) {
    super(message);
    this.line = line;
    this.col = col;
  }
}

export type Expr = { line: number } & (
  | { k: 'int'; v: number }
  | { k: 'float'; v: number }
  | { k: 'str'; v: string }
  | { k: 'fstr'; parts: Array<string | Expr> }
  | { k: 'bool'; v: boolean }
  | { k: 'none' }
  /** The message of the exception being handled (for `except ... as name`) */
  | { k: 'excmsg' }
  | { k: 'name'; id: string }
  | { k: 'list'; items: Expr[] }
  | { k: 'dict'; items: Array<[Expr, Expr]> }
  | { k: 'attr'; obj: Expr; name: string }
  | { k: 'call'; fn: Expr; args: Expr[]; kw: Array<[string, Expr]> }
  | { k: 'index'; obj: Expr; index: Expr }
  | { k: 'unary'; op: '-' | '+' | '~' | 'not'; arg: Expr }
  | { k: 'bin'; op: string; left: Expr; right: Expr }
  | { k: 'compare'; first: Expr; rest: Array<[string, Expr]> }
  | { k: 'boolop'; op: 'and' | 'or'; left: Expr; right: Expr }
  | { k: 'ifexp'; cond: Expr; then: Expr; other: Expr }
);

/** One `except` clause; `types` is null for a bare `except:` */
export interface Handler {
  line: number;
  types: string[] | null;
  body: Stmt[];
}

export type Stmt = { line: number } & (
  | { k: 'expr'; value: Expr }
  | { k: 'assign'; target: Expr; value: Expr }
  | { k: 'aug'; target: Expr; op: string; value: Expr }
  | { k: 'if'; cond: Expr; body: Stmt[]; other: Stmt[] }
  | { k: 'while'; cond: Expr; body: Stmt[] }
  | { k: 'for'; target: string; iter: Expr; body: Stmt[] }
  | { k: 'def'; name: string; params: string[]; defaults?: Array<Expr | undefined>; body: Stmt[] }
  | { k: 'class'; name: string; base?: string; methods: Array<Extract<Stmt, { k: 'def' }>> }
  | { k: 'return'; value: Expr | null }
  | { k: 'try'; body: Stmt[]; handlers: Handler[]; other: Stmt[]; final: Stmt[] }
  | { k: 'raise'; type: string | null; message: Expr | null }
  | { k: 'break' }
  | { k: 'continue' }
  | { k: 'pass' }
  | { k: 'global'; names: string[] }
  | { k: 'import'; module: string; alias: string }
  | { k: 'from'; module: string; names: Array<[string, string]> }
);

type Kind = 'name' | 'int' | 'float' | 'str' | 'fstr' | 'op' | 'nl' | 'indent' | 'dedent' | 'eof';
interface Tok {
  kind: Kind;
  text: string;
  line: number;
  col: number;
}

const OPS = [
  '**=', '//=', '<<=', '>>=', '**', '//', '<<', '>>', '<=', '>=', '==', '!=', '->', ':=',
  '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
  '+', '-', '*', '/', '%', '&', '|', '^', '~', '<', '>', '=', '(', ')', '[', ']', '{', '}', ',', ':', '.', ';', '@',
];

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', '\\': '\\', '"': '"', "'": "'" };

function lex(src: string): Tok[] {
  const toks: Tok[] = [];
  const indents = [0];
  let i = 0;
  let line = 1;
  let lineStart = 0;
  let depth = 0;
  let atLineStart = true;
  const push = (kind: Kind, text: string, col = i - lineStart + 1) => toks.push({ kind, text, line, col });

  while (i < src.length) {
    if (atLineStart && depth === 0) {
      let width = 0;
      while (src[i] === ' ' || src[i] === '\t' || src[i] === '\r') {
        if (src[i] === ' ') width++;
        else if (src[i] === '\t') width += 8 - (width % 8);
        i++;
      }
      if (i >= src.length) break;
      if (src[i] === '\n' || src[i] === '#') {
        while (i < src.length && src[i] !== '\n') i++;
        i++;
        line++;
        lineStart = i;
        continue;
      }
      if (width > indents[indents.length - 1]!) {
        indents.push(width);
        push('indent', '');
      }
      while (width < indents[indents.length - 1]!) {
        indents.pop();
        push('dedent', '');
      }
      if (width !== indents[indents.length - 1]) throw new PyError(line, 'Indentation does not match any outer level');
      atLineStart = false;
    }

    const ch = src[i]!;
    if (ch === '\n') {
      if (depth === 0) {
        push('nl', '');
        atLineStart = true;
      }
      i++;
      line++;
      lineStart = i;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++;
      continue;
    }
    if (ch === '#') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }

    const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i, i + 256))?.[0];
    const next = word ? src[i + word.length] : undefined;
    const prefixed = word !== undefined && (next === '"' || next === "'");
    if (ch === '"' || ch === "'" || prefixed) {
      const col = i - lineStart + 1;
      const startLine = line;
      let format = false;
      if (prefixed) {
        if (word !== 'f' && word !== 'F') throw new PyError(line, `'${word}' strings are not supported`);
        format = true;
        i++;
      }
      const q = src[i]!;
      const triple = src.startsWith(q.repeat(3), i);
      const end = triple ? q.repeat(3) : q;
      i += end.length;
      let text = '';
      while (!src.startsWith(end, i)) {
        if (i >= src.length || (!triple && src[i] === '\n')) throw new PyError(startLine, 'String is not closed');
        if (src[i] === '\\') {
          const e = ESCAPES[src[i + 1] ?? ''];
          if (e === undefined) throw new PyError(line, `String escape '\\${src[i + 1] ?? ''}' is not supported`);
          text += e;
          i += 2;
          continue;
        }
        if (src[i] === '\n') {
          line++;
          lineStart = i + 1;
        }
        text += src[i]!;
        i++;
      }
      i += end.length;
      toks.push({ kind: format ? 'fstr' : 'str', text, line: startLine, col });
      continue;
    }
    if (word) {
      push('name', word);
      i += word.length;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(\d[\d_]*)?(\.\d*)?([eE][+-]?\d+)?)/.exec(src.slice(i, i + 80))![0];
      const isFloat = !/^0[xXbBoO]/.test(m) && /[.eE]/.test(m);
      push(isFloat ? 'float' : 'int', m.replace(/_/g, ''));
      i += m.length;
      if (/[A-Za-z0-9_]/.test(src[i] ?? '')) throw new PyError(line, 'Invalid number');
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new PyError(line, ch === '\\' ? "Line continuation with '\\' is not supported; use parentheses" : `Unexpected character '${ch}'`);
    if (op === '(' || op === '[' || op === '{') depth++;
    if (op === ')' || op === ']' || op === '}') depth = Math.max(0, depth - 1);
    push('op', op);
    i += op.length;
  }
  if (depth > 0) throw new PyError(line, 'A bracket is not closed');
  if (!atLineStart) push('nl', '');
  while (indents.length > 1) {
    indents.pop();
    push('dedent', '');
  }
  push('eof', '');
  return toks;
}

const UNSUPPORTED = new Set([
  'with', 'lambda', 'yield', 'async', 'await', 'del', 'assert', 'nonlocal', 'match',
]);
const KEYWORDS = new Set([
  ...UNSUPPORTED,
  'False', 'None', 'True', 'and', 'as', 'class', 'try', 'except', 'finally', 'raise', 'break', 'continue', 'def', 'elif', 'else', 'for', 'from', 'global', 'if', 'import',
  'in', 'is', 'not', 'or', 'pass', 'return', 'while',
]);
// 'match' is only a soft keyword
KEYWORDS.delete('match');

class Parser {
  private pos = 0;
  private depth = 0;
  private toks: Tok[];
  constructor(toks: Tok[]) {
    this.toks = toks;
  }

  private peek(o = 0): Tok {
    return this.toks[Math.min(this.pos + o, this.toks.length - 1)]!;
  }
  private next(): Tok {
    const t = this.peek();
    if (t.kind !== 'eof') this.pos++;
    return t;
  }
  private is(text: string): boolean {
    const t = this.peek();
    return (t.kind === 'op' || t.kind === 'name') && t.text === text;
  }
  private eat(text: string): boolean {
    if (!this.is(text)) return false;
    this.pos++;
    return true;
  }
  private fail(message: string, t = this.peek()): never {
    throw new PyError(t.line, message, t.col);
  }
  private expect(text: string): void {
    if (!this.eat(text)) this.fail(`Expected '${text}' but found '${this.peek().text || 'end of line'}'`);
  }
  private ident(): string {
    const t = this.next();
    if (t.kind !== 'name' || KEYWORDS.has(t.text)) this.fail(`Expected a name, found '${t.text || 'end of line'}'`, t);
    return t.text;
  }
  private dotted(): string {
    let name = this.ident();
    while (this.eat('.')) name += `.${this.ident()}`;
    return name;
  }

  program(): Stmt[] {
    const out: Stmt[] = [];
    while (this.peek().kind !== 'eof') out.push(...this.statement());
    return out;
  }

  private block(): Stmt[] {
    this.expect(':');
    if (this.peek().kind !== 'nl') return this.simpleLine();
    this.next();
    if (this.peek().kind !== 'indent') this.fail('Expected an indented block');
    this.next();
    if (++this.depth > 20) this.fail('Blocks are nested too deeply');
    const out: Stmt[] = [];
    while (this.peek().kind !== 'dedent' && this.peek().kind !== 'eof') out.push(...this.statement());
    this.next();
    this.depth--;
    return out;
  }

  /** Loops that build the lists of comprehensions and slices, placed before the statement that uses them */
  private pre: Stmt[] = [];
  private lists = 0;

  private statement(): Stmt[] {
    const outer = this.pre;
    this.pre = [];
    const out = this.plainStatement();
    const [only] = out;
    // `b = [...]` builds straight into `b`, unless the comprehension reads `b` itself
    if (only?.k === 'assign' && only.target.k === 'name' && only.value.k === 'name' && only.value.id.startsWith('__c')) {
      const temp = only.value.id;
      const name = only.target.id;
      if (!JSON.stringify(this.pre).includes(`"id":${JSON.stringify(name)}`)) {
        const retarget = (e: Expr): void => {
          if (e.k === 'name' && e.id === temp) e.id = name;
        };
        for (const s of this.pre) {
          if (s.k === 'assign') retarget(s.target);
          if (s.k !== 'for') continue;
          for (const inner of s.body.flatMap((x) => (x.k === 'if' ? x.body : [x]))) {
            if (inner.k === 'expr' && inner.value.k === 'call' && inner.value.fn.k === 'attr') retarget(inner.value.fn.obj);
          }
        }
        out.length = 0;
      }
    }
    const all = [...this.pre, ...out];
    this.pre = outer;
    return all;
  }

  /** `[item for name in iter if cond]`: returns the variable that holds the list */
  private comprehension(line: number, item: Expr, name: string, iter: Expr, cond: Expr | null): Expr {
    const list = `__c${++this.lists}`;
    const own = `${name}${list}`;
    // the loop variable is private to the comprehension
    const rename = <T>(node: T): T => {
      if (Array.isArray(node)) return node.map(rename) as T;
      if (!node || typeof node !== 'object') return node;
      const copy = Object.fromEntries(Object.entries(node).map(([k, v]) => [k, rename(v)])) as Record<string, unknown>;
      if (copy.k === 'name' && copy.id === name) copy.id = own;
      return copy as T;
    };
    const target: Expr = { k: 'name', line, id: list };
    const append: Stmt = { k: 'expr', line, value: { k: 'call', line, fn: { k: 'attr', line, obj: target, name: 'append' }, args: [rename(item)], kw: [] } };
    const body: Stmt[] = cond ? [{ k: 'if', line, cond: rename(cond), body: [append], other: [] }] : [append];
    this.pre.push({ k: 'assign', line, target, value: { k: 'list', line, items: [] } }, { k: 'for', line, target: own, iter, body });
    return target;
  }

  /** `a[lo:hi:step]` as a new list; the step has to be a constant */
  private slice(line: number, list: Expr, lo: Expr | null, hi: Expr | null, step: Expr | null): Expr {
    if (list.k !== 'name' && list.k !== 'attr') this.fail('Only a list variable can be sliced');
    const literal = step === null ? 1 : step.k === 'int' ? step.v : step.k === 'unary' && step.op === '-' && step.arg.k === 'int' ? -step.arg.v : 0;
    if (!literal) this.fail('A slice step must be a constant number other than 0');
    const back = literal < 0;
    const int = (v: number): Expr => (v < 0 ? { k: 'unary', line, op: '-', arg: { k: 'int', line, v: -v } } : { k: 'int', line, v });
    const call = (fn: string, args: Expr[]): Expr => ({ k: 'call', line, fn: { k: 'name', line, id: fn }, args, kw: [] });
    const length = call('len', [list]);
    const add = (a: Expr, b: Expr): Expr => ({ k: 'bin', line, op: '+', left: a, right: b });
    const bound = (e: Expr | null, missing: Expr): Expr => {
      if (!e) return missing;
      const wrapped: Expr = { k: 'ifexp', line, cond: { k: 'compare', line, first: e, rest: [['<', int(0)]] }, then: add(e, length), other: e };
      return call('max', [call('min', [wrapped, back ? add(length, int(-1)) : length]), int(back ? -1 : 0)]);
    };
    const from = bound(lo, back ? add(length, int(-1)) : int(0));
    const to = bound(hi, back ? int(-1) : length);
    const index = `__s${this.lists}`;
    const at: Expr = { k: 'name', line, id: index };
    return this.comprehension(line, { k: 'index', line, obj: list, index: at }, index, call('range', [from, to, int(literal)]), null);
  }

  private plainStatement(): Stmt[] {
    const t = this.peek();
    const line = t.line;
    if (t.kind === 'indent') this.fail('Unexpected indent');
    if (t.kind === 'op' && t.text === '@') this.fail('Decorators are not supported');
    if (this.eat('if')) return [this.ifRest(line)];
    if (this.eat('while')) {
      const before = this.pre.length;
      const cond = this.expr();
      if (this.pre.length !== before) this.fail('A comprehension or slice cannot be in a while condition');
      const body = this.block();
      if (this.is('else')) this.fail("'while ... else' is not supported");
      return [{ k: 'while', line, cond, body }];
    }
    if (this.eat('for')) {
      let target = this.ident();
      let second: string | undefined;
      if (this.eat(',')) second = this.ident();
      if (this.is(',')) this.fail('At most two loop variables are supported');
      this.expect('in');
      let iter = this.expr();
      let body = this.block();
      if (second !== undefined || (iter.k === 'call' && iter.fn.k === 'name' && iter.fn.id === 'enumerate')) {
        ({ target, iter, body } = this.pairLoop(line, target, second, iter, body));
      }
      if (this.is('else')) this.fail("'for ... else' is not supported");
      return [{ k: 'for', line, target, iter, body }];
    }
    if (this.eat('class')) return [this.classRest(line)];
    if (this.eat('try')) return [this.tryRest(line)];
    if (this.eat('def')) {
      const name = this.ident();
      this.expect('(');
      const params: string[] = [];
      const defaults: Array<Expr | undefined> = [];
      while (!this.eat(')')) {
        if (this.is('*') || this.is('**')) this.fail('*args and **kwargs are not supported');
        const p = this.ident();
        if (params.includes(p)) this.fail(`Parameter '${p}' is repeated`);
        params.push(p);
        if (this.eat('=')) {
          const value = this.expr();
          const literal = value.k === 'unary' && value.op === '-' ? value.arg : value;
          if (!['int', 'float', 'str', 'bool'].includes(literal.k)) this.fail('A default value must be a number, text, True or False');
          defaults[params.length - 1] = value;
        } else if (defaults.length) this.fail(`Parameter '${p}' needs a default value too`);
        if (this.is(':')) this.fail('Type annotations are not supported');
        if (!this.eat(',')) {
          this.expect(')');
          break;
        }
      }
      if (this.is('->')) this.fail('Type annotations are not supported');
      return [{ k: 'def', line, name, params, defaults, body: this.block() }];
    }
    return this.simpleLine();
  }

  /** `for i, x in enumerate(a)`, `zip(a, b)` and `d.items()`, rewritten as one-variable loops */
  private pairLoop(line: number, first: string, second: string | undefined, iter: Expr, body: Stmt[]): { target: string; iter: Expr; body: Stmt[] } {
    const name = (id: string): Expr => ({ k: 'name', line, id });
    const set = (id: string, value: Expr): Stmt => ({ k: 'assign', line, target: name(id), value });
    const call = (fn: string, args: Expr[]): Expr => ({ k: 'call', line, fn: name(fn), args, kw: [] });
    const item = (obj: Expr, index: Expr): Expr => ({ k: 'index', line, obj, index });
    const plain = (e: Expr | undefined): Expr => (e?.k === 'name' || e?.k === 'attr' ? e : this.fail('enumerate(), zip() and items() need a variable here'));
    if (second !== undefined && iter.k === 'call' && iter.fn.k === 'attr' && iter.fn.name === 'items' && !iter.args.length) {
      const dict = plain(iter.fn.obj);
      return { target: first, iter: dict, body: [set(second, item(dict, name(first))), ...body] };
    }
    const fn = iter.k === 'call' && iter.fn.k === 'name' ? iter.fn.id : '';
    if (second !== undefined && iter.k === 'call' && fn === 'enumerate' && iter.args.length >= 1 && iter.args.length <= 2) {
      const list = plain(iter.args[0]);
      const index = `__n${line}`;
      const start = iter.args[1] ?? iter.kw[0]?.[1];
      const counter: Expr = start ? { k: 'bin', line, op: '+', left: name(index), right: start } : name(index);
      return { target: index, iter: call('range', [call('len', [list])]), body: [set(first, counter), set(second, item(list, name(index))), ...body] };
    }
    if (second !== undefined && iter.k === 'call' && fn === 'zip' && iter.args.length === 2) {
      const [a, b] = [plain(iter.args[0]), plain(iter.args[1])];
      const index = `__n${line}`;
      const shortest = call('min', [call('len', [a]), call('len', [b])]);
      return { target: index, iter: call('range', [shortest]), body: [set(first, item(a, name(index))), set(second, item(b, name(index))), ...body] };
    }
    return this.fail('Two loop variables work with enumerate(), zip() and .items()');
  }

  private classRest(line: number): Stmt {
    const name = this.ident();
    let base: string | undefined;
    if (this.eat('(') && !this.eat(')')) {
      base = this.ident();
      if (this.eat(',')) this.fail('Multiple inheritance is not supported (a class can have one base class)');
      if (!this.eat(')')) this.fail('The base class must be a plain class name (no keywords or module.Class)');
      if (base === 'object') base = undefined;
    }
    const methods: Array<Extract<Stmt, { k: 'def' }>> = [];
    for (const s of this.block()) {
      if (s.k === 'def') methods.push(s);
      else if (!(s.k === 'pass' || (s.k === 'expr' && s.value.k === 'str'))) {
        throw new PyError(s.line, 'A class can only contain methods (set attributes with self.name in __init__)');
      }
    }
    return { k: 'class', line, name, base, methods };
  }

  private tryRest(line: number): Stmt {
    const body = this.block();
    const handlers: Handler[] = [];
    while (this.is('except')) {
      const at = this.next().line;
      let types: string[] | null = null;
      let name: string | null = null;
      if (handlers.some((h) => !h.types)) this.fail("A bare 'except:' must be the last one");
      if (!this.is(':')) {
        if (this.eat('(')) {
          types = [this.ident()];
          while (this.eat(',') && !this.is(')')) types.push(this.ident());
          this.expect(')');
        } else types = [this.ident()];
        if (this.eat('as')) name = this.ident();
      }
      const inner = this.block();
      if (name) inner.unshift({ k: 'assign', line: at, target: { k: 'name', line: at, id: name }, value: { k: 'excmsg', line: at } });
      handlers.push({ line: at, types, body: inner });
    }
    let other: Stmt[] = [];
    if (this.is('else')) {
      if (!handlers.length) this.fail("'else' needs an 'except' before it");
      this.next();
      other = this.block();
    }
    const final = this.eat('finally') ? this.block() : [];
    if (!handlers.length && !final.length) throw new PyError(line, "'try' needs an 'except' or 'finally' block");
    return { k: 'try', line, body, handlers, other, final };
  }

  private ifRest(line: number): Stmt {
    const cond = this.expr();
    const body = this.block();
    let other: Stmt[] = [];
    const l = this.peek().line;
    if (this.eat('elif')) other = [this.ifRest(l)];
    else if (this.eat('else')) other = this.block();
    return { k: 'if', line, cond, body, other };
  }

  private simpleLine(): Stmt[] {
    const out = [this.simple()];
    while (this.eat(';')) {
      if (this.peek().kind === 'nl') break;
      out.push(this.simple());
    }
    if (this.peek().kind !== 'nl') this.fail(`Unexpected '${this.peek().text}'`);
    this.next();
    return out;
  }

  private simple(): Stmt {
    const t = this.peek();
    const line = t.line;
    if (t.kind === 'name' && UNSUPPORTED.has(t.text) && !(t.text === 'match' && this.peek(1).text === '=')) {
      this.fail(`'${t.text}' is not supported in this MicroPython subset`);
    }
    if (this.eat('pass')) return { k: 'pass', line };
    if (this.eat('raise')) {
      if (this.peek().kind === 'nl' || this.is(';')) return { k: 'raise', line, type: null, message: null };
      const type = this.ident();
      let message: Expr | null = null;
      if (this.eat('(') && !this.eat(')')) {
        message = this.expr();
        this.expect(')');
      }
      if (this.is('from')) this.fail("'raise ... from' is not supported");
      return { k: 'raise', line, type, message };
    }
    if (this.eat('break')) return { k: 'break', line };
    if (this.eat('continue')) return { k: 'continue', line };
    if (this.eat('return')) {
      const empty = this.peek().kind === 'nl' || this.is(';');
      const value = empty ? null : this.expr();
      if (this.is(',')) this.fail('Returning several values is not supported');
      return { k: 'return', line, value };
    }
    if (this.eat('global')) {
      const names = [this.ident()];
      while (this.eat(',')) names.push(this.ident());
      return { k: 'global', line, names };
    }
    if (this.eat('import')) {
      const module = this.dotted();
      const alias = this.eat('as') ? this.ident() : module;
      if (this.is(',')) this.fail('Import one module per line');
      return { k: 'import', line, module, alias };
    }
    if (this.eat('from')) {
      const module = this.dotted();
      this.expect('import');
      const names: Array<[string, string]> = [];
      if (this.eat('*')) names.push(['*', '*']);
      else {
        const paren = this.eat('(');
        do {
          if (paren && this.is(')')) break;
          const name = this.ident();
          names.push([name, this.eat('as') ? this.ident() : name]);
        } while (this.eat(','));
        if (paren) this.expect(')');
      }
      return { k: 'from', line, module, names };
    }

    const target = this.expr();
    if (this.is(',')) this.fail('Tuples and multiple assignment are not supported');
    if (this.eat('=')) {
      const value = this.expr();
      if (this.is('=')) this.fail('Chained assignment is not supported');
      if (this.is(',')) this.fail('Tuples are not supported');
      return { k: 'assign', line, target, value };
    }
    const op = this.peek();
    if (op.kind === 'op' && /^(\+|-|\*|\/|\/\/|%|\*\*|&|\||\^|<<|>>)=$/.test(op.text)) {
      this.next();
      return { k: 'aug', line, target, op: op.text.slice(0, -1), value: this.expr() };
    }
    if (op.text === ':' || op.text === ':=') this.fail('Type annotations and := are not supported');
    return { k: 'expr', line, value: target };
  }

  expr(): Expr {
    if (++this.depth > 60) this.fail('Expression is too complex');
    const line = this.peek().line;
    let e = this.orExpr();
    if (this.eat('if')) {
      const cond = this.orExpr();
      this.expect('else');
      e = { k: 'ifexp', line, cond, then: e, other: this.expr() };
    }
    this.depth--;
    return e;
  }

  private orExpr(): Expr {
    let left = this.andExpr();
    while (this.is('or')) {
      const line = this.next().line;
      left = { k: 'boolop', line, op: 'or', left, right: this.andExpr() };
    }
    return left;
  }

  private andExpr(): Expr {
    let left = this.notExpr();
    while (this.is('and')) {
      const line = this.next().line;
      left = { k: 'boolop', line, op: 'and', left, right: this.notExpr() };
    }
    return left;
  }

  private notExpr(): Expr {
    if (this.is('not')) {
      const line = this.next().line;
      return { k: 'unary', line, op: 'not', arg: this.notExpr() };
    }
    return this.comparison();
  }

  private comparison(): Expr {
    const first = this.binary(0);
    const rest: Array<[string, Expr]> = [];
    for (;;) {
      if (this.is('is')) this.fail("'is' tests are not supported");
      const t = this.peek();
      const not = this.is('not') && this.peek(1).text === 'in';
      if (not || this.is('in')) {
        if (rest.length) this.fail("'in' cannot be chained with comparisons");
        this.next();
        if (not) this.next();
        rest.push([not ? 'not in' : 'in', this.binary(0)]);
        const after = this.peek().text;
        if (['<', '>', '<=', '>=', '==', '!=', 'in', 'not', 'is'].includes(after)) this.fail("'in' cannot be chained with comparisons");
        break;
      }
      if (t.kind !== 'op' || !['<', '>', '<=', '>=', '==', '!='].includes(t.text)) break;
      this.next();
      rest.push([t.text, this.binary(0)]);
    }
    return rest.length ? { k: 'compare', line: first.line, first, rest } : first;
  }

  private binary(level: number): Expr {
    const LEVELS = [['|'], ['^'], ['&'], ['<<', '>>'], ['+', '-'], ['*', '/', '//', '%']];
    const ops = LEVELS[level];
    if (!ops) return this.unary();
    let left = this.binary(level + 1);
    let n = 0;
    while (this.peek().kind === 'op' && ops.includes(this.peek().text)) {
      if (++n > 60) this.fail('Expression is too long; split it into several lines');
      const t = this.next();
      left = { k: 'bin', line: t.line, op: t.text, left, right: this.binary(level + 1) };
    }
    return left;
  }

  private unary(): Expr {
    const t = this.peek();
    if (t.kind === 'op' && (t.text === '-' || t.text === '+' || t.text === '~')) {
      this.next();
      if (++this.depth > 60) this.fail('Expression is too complex');
      const arg = this.unary();
      this.depth--;
      return { k: 'unary', line: t.line, op: t.text, arg };
    }
    const base = this.postfix();
    if (this.is('**')) {
      const line = this.next().line;
      return { k: 'bin', line, op: '**', left: base, right: this.unary() };
    }
    return base;
  }

  private postfix(): Expr {
    let e = this.atom();
    for (let n = 0; ; n++) {
      if (n > 30) this.fail('Expression is too long');
      const line = this.peek().line;
      if (this.eat('.')) {
        e = { k: 'attr', line, obj: e, name: this.ident() };
      } else if (this.eat('(')) {
        const args: Expr[] = [];
        const kw: Array<[string, Expr]> = [];
        while (!this.eat(')')) {
          if (this.is('*') || this.is('**')) this.fail('Argument unpacking is not supported');
          if (this.peek().kind === 'name' && this.peek(1).text === '=') {
            const name = this.ident();
            this.next();
            kw.push([name, this.expr()]);
          } else {
            if (kw.length) this.fail('A positional argument follows a keyword argument');
            args.push(this.expr());
          }
          if (this.is('for')) this.fail('Comprehensions and generators are not supported');
          if (!this.eat(',')) {
            this.expect(')');
            break;
          }
        }
        e = { k: 'call', line: e.line, fn: e, args, kw };
      } else if (this.eat('[')) {
        const part = (): Expr | null => (this.is(':') || this.is(']') ? null : this.expr());
        const first = part();
        if (this.eat(':')) {
          const stop = part();
          const step = this.eat(':') ? part() : null;
          this.expect(']');
          e = this.slice(line, e, first, stop, step);
        } else {
          this.expect(']');
          e = { k: 'index', line, obj: e, index: first ?? this.fail('An index is missing') };
        }
      } else return e;
    }
  }

  private atom(): Expr {
    const t = this.next();
    const line = t.line;
    if (t.kind === 'int') {
      if (/^0\d/.test(t.text) && /[1-9]/.test(t.text)) this.fail('Leading zeros are not allowed in numbers', t);
      return { k: 'int', line, v: Number(t.text) };
    }
    if (t.kind === 'float') return { k: 'float', line, v: Number(t.text) };
    if (t.kind === 'str' || t.kind === 'fstr') {
      if (this.peek().kind === 'str' || this.peek().kind === 'fstr') this.fail('Join strings with + inside print()');
      return t.kind === 'str' ? { k: 'str', line, v: t.text } : { k: 'fstr', line, parts: this.fstring(t) };
    }
    if (t.kind === 'name') {
      if (t.text === 'True' || t.text === 'False') return { k: 'bool', line, v: t.text === 'True' };
      if (t.text === 'None') return { k: 'none', line };
      if (KEYWORDS.has(t.text)) this.fail(`'${t.text}' is not supported here`, t);
      return { k: 'name', line, id: t.text };
    }
    if (t.text === '(') {
      const e = this.expr();
      if (this.is(',')) this.fail('Tuples are not supported');
      this.expect(')');
      return e;
    }
    if (t.text === '[') {
      const items: Expr[] = [];
      while (!this.eat(']')) {
        items.push(this.expr());
        if (items.length === 1 && this.eat('for')) {
          const name = this.ident();
          this.expect('in');
          const iter = this.orExpr();
          const cond = this.eat('if') ? this.orExpr() : null;
          if (this.is('for')) this.fail('Only one for in a comprehension is supported');
          this.expect(']');
          return this.comprehension(line, items[0]!, name, iter, cond);
        }
        if (!this.eat(',')) {
          this.expect(']');
          break;
        }
      }
      return { k: 'list', line, items };
    }
    if (t.text === '{') {
      const items: Array<[Expr, Expr]> = [];
      while (!this.eat('}')) {
        const key = this.expr();
        if (!this.eat(':')) this.fail('Sets are not supported', t);
        items.push([key, this.expr()]);
        if (this.is('for')) this.fail('Dictionary comprehensions are not supported');
        if (!this.eat(',')) {
          this.expect('}');
          break;
        }
      }
      return { k: 'dict', line, items };
    }
    this.fail(`Unexpected '${t.text || 'end of line'}'`, t);
  }

  private fstring(t: Tok): Array<string | Expr> {
    const parts: Array<string | Expr> = [];
    let lit = '';
    const s = t.text;
    for (let i = 0; i < s.length; i++) {
      const c = s[i]!;
      if ((c === '{' || c === '}') && s[i + 1] === c) {
        lit += c;
        i++;
      } else if (c === '}') {
        this.fail("Single '}' in f-string", t);
      } else if (c === '{') {
        const end = s.indexOf('}', i + 1);
        if (end < 0) this.fail("'{' in f-string is not closed", t);
        let code = s.slice(i + 1, end);
        const places = /:\s*\.([0-7])f$/.exec(code);
        if (places) code = code.slice(0, places.index);
        if (/[:{]|![^=]|=\s*$/.test(code)) this.fail('Format specifiers in f-strings are not supported', t);
        const toks = lex(code.trim()).map((x) => ({ ...x, line: t.line }));
        const sub = new Parser(toks);
        const e = sub.expr();
        if (sub.peek().kind !== 'nl') this.fail(`Cannot read '{${code}}' in f-string`, t);
        if (lit) parts.push(lit);
        lit = '';
        parts.push(places ? { k: 'call', line: t.line, fn: { k: 'name', line: t.line, id: '__fixed' }, args: [e, { k: 'int', line: t.line, v: Number(places[1]) }], kw: [] } : e);
        i = end;
      } else lit += c;
    }
    if (lit) parts.push(lit);
    return parts;
  }
}

export function parsePython(source: string): Stmt[] {
  if (source.length > 64 * 1024) throw new PyError(1, 'The program is larger than 64 KB');
  return new Parser(lex(source)).program();
}
