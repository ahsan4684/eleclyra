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
  | { k: 'def'; name: string; params: string[]; body: Stmt[] }
  | { k: 'class'; name: string; methods: Array<Extract<Stmt, { k: 'def' }>> }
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

  private statement(): Stmt[] {
    const t = this.peek();
    const line = t.line;
    if (t.kind === 'indent') this.fail('Unexpected indent');
    if (t.kind === 'op' && t.text === '@') this.fail('Decorators are not supported');
    if (this.eat('if')) return [this.ifRest(line)];
    if (this.eat('while')) {
      const cond = this.expr();
      const body = this.block();
      if (this.is('else')) this.fail("'while ... else' is not supported");
      return [{ k: 'while', line, cond, body }];
    }
    if (this.eat('for')) {
      const target = this.ident();
      if (this.is(',')) this.fail('Only one loop variable is supported');
      this.expect('in');
      const iter = this.expr();
      const body = this.block();
      if (this.is('else')) this.fail("'for ... else' is not supported");
      return [{ k: 'for', line, target, iter, body }];
    }
    if (this.eat('class')) return [this.classRest(line)];
    if (this.eat('try')) return [this.tryRest(line)];
    if (this.eat('def')) {
      const name = this.ident();
      this.expect('(');
      const params: string[] = [];
      while (!this.eat(')')) {
        if (this.is('*') || this.is('**')) this.fail('*args and **kwargs are not supported');
        const p = this.ident();
        if (params.includes(p)) this.fail(`Parameter '${p}' is repeated`);
        params.push(p);
        if (this.is('=')) this.fail('Default parameter values are not supported');
        if (this.is(':')) this.fail('Type annotations are not supported');
        if (!this.eat(',')) {
          this.expect(')');
          break;
        }
      }
      if (this.is('->')) this.fail('Type annotations are not supported');
      return [{ k: 'def', line, name, params, body: this.block() }];
    }
    return this.simpleLine();
  }

  private classRest(line: number): Stmt {
    const name = this.ident();
    if (this.eat('(')) {
      this.eat('object');
      if (!this.eat(')')) this.fail('Inheritance is not supported');
    }
    const methods: Array<Extract<Stmt, { k: 'def' }>> = [];
    for (const s of this.block()) {
      if (s.k === 'def') methods.push(s);
      else if (!(s.k === 'pass' || (s.k === 'expr' && s.value.k === 'str'))) {
        throw new PyError(s.line, 'A class can only contain methods (set attributes with self.name in __init__)');
      }
    }
    return { k: 'class', line, name, methods };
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
        if (this.is(':')) this.fail('Slicing is not supported');
        const index = this.expr();
        if (this.is(':')) this.fail('Slicing is not supported');
        this.expect(']');
        e = { k: 'index', line, obj: e, index };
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
        if (this.is('for')) this.fail('List comprehensions are not supported; use [0] * n');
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
        const code = s.slice(i + 1, end);
        if (/[:{]|![^=]|=\s*$/.test(code)) this.fail('Format specifiers in f-strings are not supported', t);
        const toks = lex(code.trim()).map((x) => ({ ...x, line: t.line }));
        const sub = new Parser(toks);
        const e = sub.expr();
        if (sub.peek().kind !== 'nl') this.fail(`Cannot read '{${code}}' in f-string`, t);
        if (lit) parts.push(lit);
        lit = '';
        parts.push(e);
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
