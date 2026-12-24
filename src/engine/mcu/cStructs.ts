/**
 * `struct` and simple `class` for the C subset, as a token rewrite. Every instance gets a number and every field is a
 * global array indexed by it, so a struct variable, `&` / `*` parameter or array element is just that `int`.
 * Methods become functions taking the number. No inheritance, nested structs or String fields.
 */
import type { MacroToken as Token } from './cExtras.ts';

type Fail = (at: Token, message: string) => never;

interface Field { name: string; type: Token[]; size: number; init?: Token[] }
interface Method { ret: Token[]; name: Token; params: Token[]; inits: Array<[Token, Token[]]>; body: Token[] }
interface Struct { name: string; fields: Field[]; methods: Map<string, Method>; ctor?: Method; count: number; values: Map<string, Token[][]> }
interface Var { s: Struct; array: boolean }

const OPEN = new Set(['(', '[', '{']);
const CLOSE = new Set([')', ']', '}']);
const QUALIFIERS = new Set(['const', 'static', 'volatile']);
const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=', '++', '--']);

const tok = (at: Token, text: string): Token => ({
  kind: /^\d/.test(text) ? 'num' : /^[A-Za-z_]/.test(text) ? 'ident' : text ? 'sym' : 'eof',
  text,
  line: at.line,
  col: at.col,
});
/** C source fragments and token runs, joined into tokens at one position */
const code = (at: Token, ...parts: Array<string | Token[]>): Token[] =>
  parts.flatMap((p) => (typeof p === 'string' ? p.split(' ').filter(Boolean).map((t) => tok(at, t)) : p));

function closing(t: Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < t.length; i++) {
    if (OPEN.has(t[i]!.text)) depth++;
    else if (CLOSE.has(t[i]!.text) && --depth === 0) return i;
  }
  return t.length - 1;
}

/** Index of the first of `stops` outside brackets, from `from` */
function until(t: Token[], from: number, stops: string[]): number {
  let depth = 0;
  let i = from;
  for (; i < t.length; i++) {
    const x = t[i]!.text;
    if (depth === 0 && stops.includes(x)) break;
    if (OPEN.has(x)) depth++;
    else if (CLOSE.has(x)) depth--;
  }
  return i;
}

function splitList(t: Token[]): Token[][] {
  const out: Token[][] = [];
  for (let i = 0; i < t.length; ) {
    const end = until(t, i, [',']);
    out.push(t.slice(i, end));
    i = end + 1;
  }
  return out;
}

function parseBody(s: Struct, body: Token[], fail: Fail, structs: Map<string, Struct>): void {
  for (let i = 0; i < body.length; ) {
    const t = body[i]!;
    if (['public', 'private', 'protected'].includes(t.text)) { i += 2; continue; }
    if (t.text === ';') { i++; continue; }
    const stop = until(body, i, ['(', ';', '=', ',', '[']);
    if (body[stop]?.text === '(') {
      const name = body[stop - 1]!;
      const close = closing(body, stop);
      let brace = close + 1;
      const inits: Method['inits'] = [];
      if (body[brace]?.text === ':') {
        for (brace++; brace < body.length && body[brace]!.text !== '{'; ) {
          const end = closing(body, brace + 1);
          inits.push([body[brace]!, body.slice(brace + 2, end)]);
          brace = end + 1;
          if (body[brace]?.text === ',') brace++;
        }
      } else brace = until(body, brace, ['{', ';']);
      if (body[brace]?.text !== '{') fail(name, 'Methods must be written inside the class');
      const end = closing(body, brace);
      const method: Method = { ret: body.slice(i, stop - 1), name, params: body.slice(stop + 1, close), inits, body: body.slice(brace, end + 1) };
      if (name.text === s.name) s.ctor = method;
      else s.methods.set(name.text, method);
      i = end + 1;
      continue;
    }
    const end = until(body, i, [';']);
    const decls = splitList(body.slice(i, end));
    let type = decls[0]!.slice(0, stop - i - 1);
    if (type.some((x) => structs.has(x.text))) fail(t, 'A struct inside a struct is not supported');
    if (type.some((x) => x.text === 'String')) fail(t, 'String fields are not supported; use const char*');
    type = type.filter((x) => x.text !== 'static' && x.text !== 'volatile');
    // `const` on pointed-to text is kept; a const scalar field still has to be filled in
    if (!type.some((x) => x.text === '*')) type = type.filter((x) => x.text !== 'const');
    decls.forEach((d, n) => {
      let k = n === 0 ? stop - i - 1 : 0;
      while (d[k]?.text === '*') k++;
      const name = d[k]!;
      let size = 1;
      if (d[k + 1]?.text === '[') size = Number(d[k + 2]?.text) || fail(name, 'A field array needs a number as its size');
      const eq = d.findIndex((x) => x.text === '=');
      s.fields.push({ name: name.text, type: [...type, ...(n === 0 ? [] : d.slice(0, k))], size, ...(eq >= 0 ? { init: d.slice(eq + 1) } : {}) });
    });
    i = end + 1;
  }
}

export function lowerStructs(tokens: Token[], fail: Fail): Token[] {
  if (!tokens.some((t) => t.text === 'struct' || t.text === 'class')) return tokens;
  const structs = new Map<string, Struct>();
  const rest: Token[] = [];
  for (let i = 0; i < tokens.length; i++) {
    let j = i;
    const typedef = tokens[j]!.text === 'typedef' && tokens[j + 1]?.text === 'struct';
    if (typedef) j++;
    const word = tokens[j]!.text;
    const named = tokens[j + 1]?.kind === 'ident';
    const brace = named ? j + 2 : j + 1;
    if ((word !== 'struct' && word !== 'class') || tokens[brace]?.text !== '{') {
      rest.push(tokens[i]!);
      continue;
    }
    const end = closing(tokens, brace);
    let k = end + 1;
    const alias = typedef && tokens[k]?.kind === 'ident' ? tokens[k++]!.text : undefined;
    const name = alias ?? (named ? tokens[j + 1]!.text : fail(tokens[j]!, 'Give the struct a name'));
    const s: Struct = { name, fields: [], methods: new Map(), count: 0, values: new Map() };
    parseBody(s, tokens.slice(brace + 1, end), fail, structs);
    structs.set(name, s);
    if (named) structs.set(tokens[j + 1]!.text, s);
    if (tokens[k]?.text === ';') i = k;
    else {
      rest.push(tok(tokens[j]!, name));
      i = k - 1;
    }
  }
  if (!structs.size) return tokens;

  const globals = new Map<string, Var>();
  const setupCalls: Token[] = [];
  let poolsAt = -1;

  const copy = (at: Token, s: Struct, to: Token[], from: Token[]): Token[] =>
    s.fields.flatMap((f) =>
      f.size === 1
        ? code(at, `${s.name}__${f.name} [`, to, `] = ${s.name}__${f.name} [`, from, '] ;')
        : code(at, `for ( int __c = 0 ; __c < ${f.size} ; __c ++ ) ${s.name}__${f.name} [ (`, to, `) * ${f.size} + __c ] = ${s.name}__${f.name} [ (`, from, `) * ${f.size} + __c ] ;`),
    );

  /** Rewrites a run of tokens; `scopes` holds the struct variables in sight, `self` the class of a method body */
  const rewrite = (list: Token[], scopes: Array<Map<string, Var>>, self: Struct | null, locals: Set<string>, top: boolean): Token[] => {
    const out: Token[] = [];
    const lookup = (name: string): Var | undefined => {
      for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i]!.has(name)) return scopes[i]!.get(name);
      return locals.has(name) ? undefined : globals.get(name);
    };
    const sub = (from: number, to: number) => rewrite(list.slice(from, to), scopes, self, locals, false);
    let depth = 0;
    for (let i = 0; i < list.length; i++) {
      const t = list[i]!;
      const next = list[i + 1]?.text;
      const prev = list[i - 1]?.text;
      if (t.text === '{') { depth++; scopes.push(new Map()); }
      else if (t.text === '}') { depth--; scopes.pop(); }

      // a function: its struct parameters are in scope in its body
      if (top && depth === 0 && t.kind === 'ident' && next === '(') {
        const close = closing(list, i + 1);
        if (list[close + 1]?.text === '{') {
          const end = closing(list, close + 1);
          out.push(t, ...fn(t, list.slice(i + 2, close), list.slice(close + 1, end + 1), null, []));
          i = end;
          continue;
        }
      }

      const s = structs.get(t.text);
      if (s && prev !== '.' && prev !== '->') {
        let j = i + 1;
        while (list[j]?.text === '*' || list[j]?.text === '&') j++;
        const name = list[j];
        if (name?.kind === 'ident' && list[j + 1]?.text === '(' && top && depth === 0 && list[closing(list, j + 1) + 1]?.text === '{') {
          out.push(tok(t, 'int')); // function returning a struct
          i = j - 1;
          continue;
        }
        if (name?.kind === 'ident') {
          while (out.length && (QUALIFIERS.has(out[out.length - 1]!.text) || out[out.length - 1]!.text === 'struct')) out.pop();
          const global = top && depth === 0;
          if (global && poolsAt < 0) poolsAt = out.length;
          if (list[j + 1]?.text === ':') {
            scopes[scopes.length - 1]!.set(name.text, { s, array: false });
            out.push(tok(t, 'int'));
            i = j - 1;
            continue;
          }
          const end = until(list, i + 1, [';']);
          for (const d of splitList(list.slice(i + 1, end))) out.push(...declare(s, d, global, scopes, self, locals));
          i = end;
          continue;
        }
      }
      if (t.text === 'struct' && structs.has(next ?? '')) continue;
      if (t.kind !== 'ident') { out.push(t); continue; }

      // inside a method: bare field and method names belong to `this`
      let ref: { s: Struct; id: Token[] } | null = null;
      let j = i + 1;
      if (self && t.text === 'this') {
        if (next !== '.' && next !== '->') { out.push(tok(t, '__this')); continue; }
        ref = { s: self, id: [tok(t, '__this')] };
      } else if (self && prev !== '.' && prev !== '->' && !locals.has(t.text) && !lookup(t.text)) {
        const field = self.fields.find((f) => f.name === t.text);
        if (field) {
          if (field.size > 1) {
            if (next !== '[') fail(t, `Use '${t.text}' with an index`);
            const close = closing(list, i + 1);
            out.push(...code(t, `${self.name}__${field.name} [ __this * ${field.size} + (`, sub(i + 2, close), ') ]'));
            i = close;
          } else out.push(...code(t, `${self.name}__${field.name} [ __this ]`));
          continue;
        }
        if (self.methods.has(t.text) && next === '(') {
          out.push(...code(t, `${self.name}__${t.text} (`, list[i + 2]?.text === ')' ? '__this' : '__this ,'));
          i++;
          continue;
        }
      }
      if (!ref) {
        const v = prev === '.' || prev === '->' ? undefined : lookup(t.text);
        if (!v) { out.push(t); continue; }
        let id: Token[] = [t];
        if (v.array && next === '[') {
          const close = closing(list, i + 1);
          id = [t, ...code(t, '[', sub(i + 2, close), ']')];
          j = close + 1;
        }
        // `a = b;` copies the fields
        const starts = prev === undefined || [';', '{', '}', ')', 'else'].includes(prev);
        if (starts && list[j]?.text === '=' && (!v.array || id.length > 1)) {
          const end = until(list, j, [';']);
          out.push(...code(t, '{ int __src =', sub(j + 1, end), ';', copy(t, v.s, id, [tok(t, '__src')]), '}'));
          i = end;
          continue;
        }
        const op = list[j]?.text;
        if (op !== '.' && op !== '->') { out.push(...id); i = j - 1; continue; }
        ref = { s: v.s, id };
      }
      const member = list[j + 1]!;
      const field = ref.s.fields.find((f) => f.name === member.text);
      if (list[j + 2]?.text === '(' && ref.s.methods.has(member.text)) {
        out.push(...code(member, `${ref.s.name}__${member.text} (`, ref.id, list[j + 3]?.text === ')' ? '' : ','));
        i = j + 2;
        continue;
      }
      if (!field) fail(member, `'${ref.s.name}' has no member '${member.text}'`);
      if (field.size > 1) {
        if (list[j + 2]?.text !== '[') fail(member, `Use '${member.text}' with an index`);
        const close = closing(list, j + 2);
        out.push(...code(member, `${ref.s.name}__${field.name} [ (`, ref.id, `) * ${field.size} + (`, sub(j + 3, close), ') ]'));
        i = close;
      } else {
        out.push(...code(member, `${ref.s.name}__${field.name} [`, ref.id, ']'));
        i = j + 1;
      }
    }
    return out;
  };

  /** `name`, `name[n]`, `name = {..}`, `name(args)` of struct type `s` */
  const declare = (s: Struct, d: Token[], global: boolean, scopes: Array<Map<string, Var>>, self: Struct | null, locals: Set<string>): Token[] => {
    let k = 0;
    while (d[k]?.text === '*' || d[k]?.text === '&') k++;
    const name = d[k]!;
    const array = d[k + 1]?.text === '[';
    const close = array ? closing(d, k + 1) : k;
    const value = d[close + 1]?.text === '=' ? d.slice(close + 2) : [];
    const sub = (x: Token[]) => rewrite(x, scopes, self, locals, false);
    const scope = global ? globals : scopes[scopes.length - 1]!;
    const register = () => scope.set(name.text, { s, array });
    if (k > 0) {
      const init = value.filter((x) => x.text !== '&');
      const out = code(name, 'int', [name], init.length ? '=' : '', sub(init), ';');
      register();
      return out;
    }
    const braces = value[0]?.text === '{' ? splitList(value.slice(1, -1)) : null;
    let count = 1;
    if (array) {
      const size = d.slice(k + 2, close);
      count = size.length ? Number(size[0]!.text) || fail(name, 'A struct array needs a number as its size') : (braces?.length ?? 0);
      if (!count) fail(name, 'A struct array needs a size');
    }
    const first = s.count;
    s.count += count;
    const ids = Array.from({ length: count }, (_, n) => String(first + n));
    const out = code(name, 'int', [name], array ? `[ ${count} ] = { ${ids.join(' , ')} } ;` : `= ${first} ;`);
    const copied = !array && value.length > 0 && !braces;
    const rows = array ? (braces ?? []).map((r) => splitList(r.slice(1, -1))) : [braces ?? []];
    const args = d[close + 1]?.text === '(' || (d[close + 1]?.text === '{' && s.ctor) ? d.slice(close + 2, -1) : null;
    const after: Token[] = [];
    if (copied) after.push(...code(name, '{ int __src =', sub(value), ';', copy(name, s, [tok(name, String(first))], [tok(name, '__src')]), '}'));
    for (let n = 0; n < count && !copied; n++) {
      s.fields.forEach((f, at) => {
        const item = (s.ctor ? undefined : rows[n]?.[at]) ?? f.init;
        if (f.size > 1) {
          if (item) fail(name, `Field '${f.name}' cannot be given a value here`);
          return;
        }
        if (global) {
          const values = s.values.get(f.name) ?? [];
          values[first + n] = item ?? [tok(name, '0')];
          s.values.set(f.name, values);
        } else after.push(...code(name, `${s.name}__${f.name} [ ${first + n} ] =`, item ? sub(item) : '0', ';'));
      });
      if (s.ctor) {
        const row = array ? (braces?.[n] ?? []) : (args ?? []);
        const given = sub(row[0]?.text === '{' ? row.slice(1, -1) : row);
        const call = code(name, `${s.name}__ctor ( ${first + n}`, given.length ? ',' : '', given, ') ;');
        (global ? setupCalls : after).push(...call);
      }
    }
    register();
    return [...out, ...after];
  };

  /** Parameter list and body of a function or method */
  const fn = (at: Token, params: Token[], body: Token[], self: Struct | null, inits: Method['inits']): Token[] => {
    const scope = new Map<string, Var>();
    const locals = new Set<string>();
    const head: Token[][] = self ? [code(at, 'int __this')] : [];
    const entry: Token[] = [];
    for (const p of splitList(params)) {
      const eq = p.findIndex((x) => x.text === '=');
      const decl = eq >= 0 ? p.slice(0, eq) : p;
      const array = decl[decl.length - 1]?.text === ']';
      const name = decl[array ? decl.findIndex((x) => x.text === '[') - 1 : decl.length - 1]!;
      const s = decl.map((x) => structs.get(x.text)).find(Boolean);
      if (decl.length > 1) locals.add(name.text);
      if (!s) { head.push(p); continue; }
      scope.set(name.text, { s, array });
      const reference = array || decl.some((x) => x.text === '&' || x.text === '*');
      // passed by value and changed inside: work on a copy
      const changed = !reference && body.some((x, i) => x.text === name.text && body[i + 1]?.text === '.' && ASSIGN.has(body[i + 3]?.text ?? ''));
      head.push(code(name, 'int', [name], array ? '[ ]' : ''));
      if (changed) {
        const slot = String(s.count++);
        entry.push(...copy(name, s, [tok(name, slot)], [name]), ...code(name, '', [name], `= ${slot} ;`));
      }
    }
    for (const [field, value] of inits) {
      if (!self!.fields.some((f) => f.name === field.text)) fail(field, `'${self!.name}' has no member '${field.text}'`);
      entry.push(...code(field, `${self!.name}__${field.text} [ __this ] =`, rewrite(value, [scope], null, locals, false), ';'));
    }
    // names declared inside the body hide fields of the same name
    if (self) body.forEach((x, i) => { if (i && ['int', 'float', 'long', 'char', 'bool', 'byte'].includes(body[i - 1]!.text)) locals.add(x.text); });
    const inner = rewrite(body.slice(1, -1), [scope, new Map()], self, locals, false);
    const joined = head.flatMap((p, i) => (i ? [tok(at, ','), ...p] : p));
    return [tok(at, '('), ...joined, tok(at, ')'), body[0]!, ...entry, ...inner, body[body.length - 1]!];
  };

  const eof = rest.pop()!;
  const main = rewrite(rest, [new Map()], null, new Set(), true);
  const methods: Token[] = [];
  for (const s of new Set(structs.values())) {
    for (const m of [...s.methods.values(), ...(s.ctor ? [s.ctor] : [])]) {
      const ctor = m === s.ctor;
      const ret = ctor ? code(m.name, 'void') : m.ret.flatMap((x) => (structs.has(x.text) ? [tok(x, 'int')] : [x]));
      methods.push(...ret, tok(m.name, `${s.name}__${ctor ? 'ctor' : m.name.text}`), ...fn(m.name, m.params, m.body, s, m.inits));
    }
  }
  // the pools are sized now that everything has been declared
  const pools: Token[] = [];
  for (const s of new Set(structs.values())) {
    const count = Math.max(1, s.count);
    for (const f of s.fields) {
      const values = s.values.get(f.name);
      pools.push(...code(eof, '', f.type, `${s.name}__${f.name} [ ${count * f.size} ]`));
      if (values) {
        const list = Array.from({ length: count }, (_, n) => values[n] ?? [tok(eof, '0')]);
        pools.push(...code(eof, '= {', list.flatMap((v, n) => (n ? [tok(eof, ','), ...v] : v)), '}'));
      }
      pools.push(tok(eof, ';'));
    }
  }
  const at = poolsAt < 0 ? main.length : poolsAt;
  const result = [...main.slice(0, at), ...pools, ...main.slice(at), ...methods, eof];
  if (setupCalls.length) {
    const setup = result.findIndex((t, i) => t.text === 'setup' && result[i + 1]?.text === '(');
    const brace = setup < 0 ? -1 : until(result, closing(result, setup + 1) + 1, ['{']);
    if (brace < 0) fail(eof, 'Objects with a constructor need setup()');
    result.splice(brace + 1, 0, ...setupCalls);
  }
  return result;
}
