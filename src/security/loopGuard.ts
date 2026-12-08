import { LIMITS } from './limits.ts';

/**
 * Best-effort CPU guard for the Custom IC script sandbox.
 *
 * `instrumentLoops()` tokenizes the (already transpiled) script and rewrites every
 * `while(cond)` / `for(init;cond;step)` header so that the loop condition first calls a budget
 * function: `while (G() && (cond))`. The budget function throws once a per-tick iteration or
 * wall-clock budget is exhausted, which aborts runaway loops such as `while(true){}`.
 *
 * It also enforces the *static policy* of the sandbox: no `import`, no `eval`, no `async/await`
 * (promise microtask loops can't be bounded), no `<!--` HTML-comment tricks.
 *
 * IMPORTANT: this is a safety net, NOT a security boundary. A determined attacker can still burn
 * CPU without a syntactic loop (exponential recursion, regex backtracking, huge builtin calls,
 * hand-written iterators), or confuse this tokenizer. Such a script freezes the simulation Worker
 * (not the page) until reload; there is no watchdog. See SECURITY.md.
 */

export class ScriptPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScriptPolicyError';
  }
}

export class ScriptBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScriptBudgetError';
  }
}

interface Tok {
  /** id | num | str | re | tpl | p(unctuator) */
  t: 'id' | 'num' | 'str' | 're' | 'tpl' | 'p';
  s: string;
  a: number;
  b: number;
  /** template chunk that ends in `${` (code follows) */
  open?: boolean;
}

const REGEX_AFTER_KEYWORDS = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await',
]);
const CONTROL_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

function isLineTerminator(c: number): boolean {
  return c === 10 || c === 13 || c === 0x2028 || c === 0x2029;
}
function isSpace(c: number): boolean {
  return (
    c === 32 || c === 9 || c === 11 || c === 12 || c === 0xa0 || c === 0xfeff || isLineTerminator(c) ||
    c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x202f || c === 0x205f || c === 0x3000
  );
}
function isIdStart(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36 || c === 92 || c > 0x7f;
}
function isIdPart(c: number): boolean {
  return isIdStart(c) || (c >= 48 && c <= 57) || c === 0x200c || c === 0x200d;
}
function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

function syntaxFail(msg: string, at: number): never {
  throw new ScriptPolicyError(`${msg} (at offset ${at})`);
}

function tokenize(src: string): Tok[] {
  const n = src.length;
  const toks: Tok[] = [];
  const braceStack: boolean[] = []; // true => `${` template expression brace
  const parenStack: boolean[] = []; // true => paren opened by if/while/for/with
  let lastParenWasControl = false;
  let i = 0;

  const prevTok = (): Tok | undefined => toks[toks.length - 1];

  const regexAllowed = (): boolean => {
    const p = prevTok();
    if (!p) return true;
    switch (p.t) {
      case 'num':
      case 'str':
      case 're':
        return false;
      case 'tpl':
        return Boolean(p.open);
      case 'id':
        return REGEX_AFTER_KEYWORDS.has(p.s);
      case 'p': {
        if (p.s === ')') return lastParenWasControl;
        if (p.s === ']') return false;
        if (p.s === '++' || p.s === '--') {
          const pp = toks[toks.length - 2];
          const postfix = pp && (pp.t === 'id' || pp.s === ')' || pp.s === ']') && !(pp.t === 'id' && REGEX_AFTER_KEYWORDS.has(pp.s));
          return !postfix;
        }
        // '}' and every other punctuator: assume regex. A wrong guess here makes the scan hit
        // an unterminated regex => script is rejected (fail closed), never silently skipped.
        return true;
      }
    }
    return true;
  };

  const scanTemplate = (start: number, from: number): void => {
    // `from` points just after the opening '`' or the closing '}' of a `${...}` expression
    let j = from;
    for (;;) {
      if (j >= n) syntaxFail('Unterminated template literal', start);
      const c = src.charCodeAt(j);
      if (c === 92) {
        j += 2;
        continue;
      }
      if (c === 96) {
        toks.push({ t: 'tpl', s: src.slice(start, j + 1), a: start, b: j + 1 });
        i = j + 1;
        return;
      }
      if (c === 36 && src.charCodeAt(j + 1) === 123) {
        toks.push({ t: 'tpl', s: src.slice(start, j + 2), a: start, b: j + 2, open: true });
        braceStack.push(true);
        i = j + 2;
        return;
      }
      j++;
    }
  };

  while (i < n) {
    const c = src.charCodeAt(i);
    if (isSpace(c)) {
      i++;
      continue;
    }
    const ch = src[i]!;

    if (ch === '/') {
      const nx = src[i + 1];
      if (nx === '/') {
        i += 2;
        while (i < n && !isLineTerminator(src.charCodeAt(i))) i++;
        continue;
      }
      if (nx === '*') {
        const end = src.indexOf('*/', i + 2);
        if (end < 0) syntaxFail('Unterminated block comment', i);
        i = end + 2;
        continue;
      }
      if (regexAllowed()) {
        const start = i;
        i++;
        let inClass = false;
        for (;;) {
          if (i >= n) syntaxFail('Unterminated regular expression literal', start);
          const rc = src.charCodeAt(i);
          if (isLineTerminator(rc)) syntaxFail('Unterminated regular expression literal', start);
          if (rc === 92) {
            i += 2;
            continue;
          }
          if (rc === 91) inClass = true;
          else if (rc === 93) inClass = false;
          else if (rc === 47 && !inClass) {
            i++;
            break;
          }
          i++;
        }
        while (i < n && isIdPart(src.charCodeAt(i))) i++;
        toks.push({ t: 're', s: src.slice(start, i), a: start, b: i });
        continue;
      }
      toks.push({ t: 'p', s: '/', a: i, b: i + 1 });
      i++;
      continue;
    }

    if (isIdStart(c)) {
      const start = i;
      i++;
      while (i < n && isIdPart(src.charCodeAt(i))) i++;
      toks.push({ t: 'id', s: src.slice(start, i), a: start, b: i });
      continue;
    }

    if (isDigit(c) || (ch === '.' && isDigit(src.charCodeAt(i + 1)))) {
      const start = i;
      i++;
      while (i < n) {
        const d = src.charCodeAt(i);
        if (isIdPart(d) || d === 46) {
          i++;
        } else if ((d === 43 || d === 45) && /[eE]/.test(src[i - 1]!) && !/^0[xX]/.test(src.slice(start, start + 2))) {
          i++;
        } else break;
      }
      toks.push({ t: 'num', s: src.slice(start, i), a: start, b: i });
      continue;
    }

    if (ch === '"' || ch === "'") {
      const start = i;
      i++;
      for (;;) {
        if (i >= n) syntaxFail('Unterminated string literal', start);
        const sc = src.charCodeAt(i);
        if (sc === 92) {
          i += 2;
          continue;
        }
        if (sc === 10 || sc === 13) syntaxFail('Unterminated string literal', start);
        i++;
        if (src[i - 1] === ch) break;
      }
      toks.push({ t: 'str', s: src.slice(start, i), a: start, b: i });
      continue;
    }

    if (ch === '`') {
      scanTemplate(i, i + 1);
      continue;
    }

    // punctuators ------------------------------------------------------------------------
    if (ch === '{') {
      braceStack.push(false);
      toks.push({ t: 'p', s: '{', a: i, b: i + 1 });
      i++;
      continue;
    }
    if (ch === '}') {
      if (braceStack.length > 0 && braceStack.pop() === true) {
        scanTemplate(i, i + 1);
        continue;
      }
      toks.push({ t: 'p', s: '}', a: i, b: i + 1 });
      i++;
      continue;
    }
    if (ch === '(') {
      const p = prevTok();
      const afterDot = toks.length >= 2 && toks[toks.length - 2]!.t === 'p' && (toks[toks.length - 2]!.s === '.' || toks[toks.length - 2]!.s === '?.');
      parenStack.push(Boolean(p && p.t === 'id' && CONTROL_PAREN_KEYWORDS.has(p.s) && !afterDot));
      toks.push({ t: 'p', s: '(', a: i, b: i + 1 });
      i++;
      continue;
    }
    if (ch === ')') {
      lastParenWasControl = parenStack.pop() === true;
      toks.push({ t: 'p', s: ')', a: i, b: i + 1 });
      i++;
      continue;
    }
    if (ch === '?' && src[i + 1] === '.' && !isDigit(src.charCodeAt(i + 2))) {
      toks.push({ t: 'p', s: '?.', a: i, b: i + 2 });
      i += 2;
      continue;
    }
    if ((ch === '+' || ch === '-') && src[i + 1] === ch) {
      toks.push({ t: 'p', s: ch + ch, a: i, b: i + 2 });
      i += 2;
      continue;
    }
    toks.push({ t: 'p', s: ch, a: i, b: i + 1 });
    i++;
  }
  return toks;
}

function isMemberName(toks: Tok[], k: number): boolean {
  const prev = toks[k - 1];
  return Boolean(prev && prev.t === 'p' && (prev.s === '.' || prev.s === '?.'));
}

/**
 * Enforces the static sandbox policy and returns `src` with loop headers rewritten to call
 * `guardName()` (which must be in scope inside the compiled function).
 */
export function instrumentLoops(src: string, guardName: string): string {
  if (src.includes('<!--')) throw new ScriptPolicyError('HTML-style comments are not allowed in sandboxed scripts');
  // Checked on the raw text, not the tokens: dynamic import() is syntax that no realm lockdown can
  // remove, and the tokenizer below can be fooled into reading it as part of a regex literal.
  // The `import` keyword cannot be spelled with unicode escapes, so this is exhaustive.
  if (/(?<![$\w])import(?:\s|\/\*[\s\S]*?\*\/|\/\/.*\s)*[(.]/.test(src)) {
    throw new ScriptPolicyError('import / dynamic import() is not allowed in sandboxed scripts');
  }
  const toks = tokenize(src);
  const edits: Array<{ pos: number; text: string }> = [];

  for (let k = 0; k < toks.length; k++) {
    const tk = toks[k]!;
    if (tk.t !== 'id' || isMemberName(toks, k)) continue;

    switch (tk.s) {
      case 'import':
        throw new ScriptPolicyError('import / dynamic import() is not allowed in sandboxed scripts');
      case 'eval':
        throw new ScriptPolicyError('eval() is forbidden in sandboxed scripts');
      case 'async':
      case 'await':
        throw new ScriptPolicyError("'async' / 'await' are not allowed in sandboxed scripts (unboundable microtask loops)");
      default:
        break;
    }

    if (tk.s !== 'while' && tk.s !== 'for') continue;
    const open = toks[k + 1];
    if (!open || open.t !== 'p' || open.s !== '(') continue;

    // matching ')'
    let depth = 0;
    let close = -1;
    for (let j = k + 1; j < toks.length; j++) {
      const t = toks[j]!;
      if (t.t !== 'p') continue;
      if (t.s === '(') depth++;
      else if (t.s === ')') {
        depth--;
        if (depth === 0) {
          close = j;
          break;
        }
      }
    }
    if (close < 0) syntaxFail('Unbalanced parentheses', open.a);

    if (tk.s === 'while') {
      if (close === k + 2) continue; // empty header: not a loop (e.g. method named `while`)
      edits.push({ pos: toks[k + 2]!.a, text: `${guardName}() && (` });
      edits.push({ pos: toks[close]!.a, text: ')' });
      continue;
    }

    // for(...): only classic three-clause loops need a guard; for-in/of iterate finite data
    const semis: number[] = [];
    let d = 0;
    for (let j = k + 2; j < close; j++) {
      const t = toks[j]!;
      if (t.t !== 'p') continue;
      if (t.s === '(' || t.s === '[' || t.s === '{') d++;
      else if (t.s === ')' || t.s === ']' || t.s === '}') d--;
      else if (t.s === ';' && d === 0) semis.push(j);
    }
    if (semis.length !== 2) continue;
    const [s1, s2] = semis as [number, number];
    if (s2 === s1 + 1) {
      edits.push({ pos: toks[s2]!.a, text: `${guardName}()` });
    } else {
      edits.push({ pos: toks[s1 + 1]!.a, text: `${guardName}() && (` });
      edits.push({ pos: toks[s2]!.a, text: ')' });
    }
  }

  if (edits.length === 0) return src;
  edits.sort((x, y) => y.pos - x.pos);
  let out = src;
  for (const e of edits) out = out.slice(0, e.pos) + e.text + out.slice(e.pos);
  return out;
}

export interface LoopBudget {
  /** Function injected into the script as the guard. Returns `true` or throws ScriptBudgetError. */
  check: () => true;
  /** Call before each onTick() invocation. */
  begin: () => void;
  /** Iterations executed since begin(). */
  iterations: () => number;
  /** Milliseconds since the first guarded iteration of this tick (0 when no loop ran). */
  elapsedMs: () => number;
  /** True once a budget was exceeded (stays true; cannot be cleared by script try/catch). */
  tripped: () => boolean;
}

export function createLoopBudget(
  maxIterations: number = LIMITS.scriptLoopIterationsPerTick,
  maxWallMs: number = LIMITS.scriptWallMsPerTick,
): LoopBudget {
  let count = 0;
  let startMs = 0;
  let trippedFlag = false;
  const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const check = (): true => {
    count++;
    if (count === 1) startMs = now();
    if (count > maxIterations) {
      trippedFlag = true;
      throw new ScriptBudgetError(`Script exceeded the ${maxIterations} loop-iteration budget for one tick`);
    }
    if ((count & 1023) === 0 && now() - startMs > maxWallMs) {
      trippedFlag = true;
      throw new ScriptBudgetError(`Script exceeded the ${maxWallMs} ms wall-clock budget for one tick`);
    }
    return true;
  };
  return {
    check,
    begin: () => {
      count = 0;
      startMs = 0;
    },
    iterations: () => count,
    elapsedMs: () => (count > 0 ? now() - startMs : 0),
    tripped: () => trippedFlag,
  };
}
