/**
 * Common Arduino features the core C subset lacks: function macros, enum, 2D arrays (all rewritten on the token
 * stream before parsing) and a library of helpers (text, random, tone, shiftOut, math, formatting) written in the
 * subset itself. compiler.ts appends the library only to sketches that call into it.
 */

export interface MacroToken {
  kind: 'ident' | 'num' | 'str' | 'char' | 'sym' | 'eof';
  text: string;
  line: number;
  col: number;
}

export interface FnMacro {
  params: string[];
  body: MacroToken[];
}

/** Arduino's function-like macros. `body` is C source; parameters are substituted token by token. */
export const BUILTIN_FN_MACROS: Record<string, [string[], string]> = {
  F: [['x'], '(x)'],
  bit: [['n'], '(1 << (n))'],
  bitRead: [['v', 'b'], '(((v) >> (b)) & 1)'],
  bitSet: [['v', 'b'], '((v) |= (1 << (b)))'],
  bitClear: [['v', 'b'], '((v) &= ~(1 << (b)))'],
  bitWrite: [['v', 'b', 'x'], '((v) = (x) ? ((v) | (1 << (b))) : ((v) & ~(1 << (b))))'],
  lowByte: [['w'], '((w) & 255)'],
  highByte: [['w'], '(((w) >> 8) & 255)'],
  word: [['h', 'l'], '((((h) & 255) << 8) | ((l) & 255))'],
  sq: [['x'], '((x) * (x))'],
  digitalPinToInterrupt: [['p'], '(p)'],
};

/** Replaces calls of function-like macros; the result keeps the position of the call */
export function expandFnMacros(tokens: MacroToken[], macros: Map<string, FnMacro>, active: Set<string> = new Set()): MacroToken[] {
  const out: MacroToken[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const macro = t.kind === 'ident' && !active.has(t.text) ? macros.get(t.text) : undefined;
    // `void sq(int x)` declares a function of the same name, it does not use the macro
    if (!macro || tokens[i + 1]?.text !== '(' || tokens[i - 1]?.text === '.') {
      out.push(t);
      continue;
    }
    const args: MacroToken[][] = [[]];
    let depth = 0;
    let j = i + 1;
    for (; j < tokens.length; j++) {
      const a = tokens[j]!;
      if (a.text === '(' || a.text === '[' || a.text === '{') {
        if (depth++ === 0) continue;
      } else if (a.text === ')' || a.text === ']' || a.text === '}') {
        if (--depth === 0) break;
      } else if (a.text === ',' && depth === 1) {
        args.push([]);
        continue;
      }
      args[args.length - 1]!.push(a);
    }
    if (j >= tokens.length || (args.length !== macro.params.length && !(macro.params.length === 0 && args[0]!.length === 0))) {
      out.push(t);
      continue;
    }
    const expanded = args.map((a) => expandFnMacros(a, macros, active));
    const body = macro.body.flatMap((b) => {
      const p = b.kind === 'ident' ? macro.params.indexOf(b.text) : -1;
      return p >= 0 ? expanded[p]! : [{ ...b, line: t.line, col: t.col }];
    });
    out.push(...expandFnMacros(body, macros, new Set([...active, t.text])));
    i = j;
  }
  return out;
}

const tok = (at: MacroToken, text: string): MacroToken => ({
  kind: /^\d/.test(text) ? 'num' : /^[A-Za-z_]/.test(text) ? 'ident' : 'sym',
  text,
  line: at.line,
  col: at.col,
});

/** Index of the bracket closing the one at `open` */
function closing(tokens: MacroToken[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    const x = tokens[i]!.text;
    if (x === '(' || x === '[' || x === '{') depth++;
    else if (x === ')' || x === ']' || x === '}') {
      if (--depth === 0) return i;
    }
  }
  return -1;
}

/** Splits at commas that are not inside brackets */
function splitList(tokens: MacroToken[]): MacroToken[][] {
  const parts: MacroToken[][] = [[]];
  let depth = 0;
  for (const t of tokens) {
    if (t.text === '(' || t.text === '[' || t.text === '{') depth++;
    else if (t.text === ')' || t.text === ']' || t.text === '}') depth--;
    if (t.text === ',' && depth === 0) parts.push([]);
    else parts[parts.length - 1]!.push(t);
  }
  return parts.filter((p) => p.length > 0);
}

/** `enum Name { A, B = 5 } var;` becomes `const int` declarations, and `Name` means `int` afterwards */
export function lowerEnums(tokens: MacroToken[]): MacroToken[] {
  if (!tokens.some((t) => t.text === 'enum')) return tokens;
  const names = new Set<string>();
  const out: MacroToken[] = [];
  for (let i = 0; i < tokens.length; i++) {
    let j = i;
    const typedef = tokens[j]!.text === 'typedef' && tokens[j + 1]?.text === 'enum';
    if (typedef) j++;
    if (tokens[j]!.text !== 'enum') {
      out.push(tokens[i]!);
      continue;
    }
    const at = tokens[j]!;
    j++;
    if (tokens[j]?.text === 'class' || tokens[j]?.text === 'struct') j++;
    let name: string | undefined;
    if (tokens[j]?.kind === 'ident') name = tokens[j++]!.text;
    if (tokens[j]?.text === ':') j += 2;
    const end = tokens[j]?.text === '{' ? closing(tokens, j) : -1;
    if (end < 0) {
      // `enum Name var;`
      out.push(tok(at, 'int'));
      i = j - 1;
      continue;
    }
    if (name) names.add(name);
    let previous = '';
    for (const item of splitList(tokens.slice(j + 1, end))) {
      const value = item[1]?.text === '=' ? item.slice(2) : previous ? [tok(item[0]!, previous), tok(item[0]!, '+'), tok(item[0]!, '1')] : [tok(item[0]!, '0')];
      out.push(tok(at, 'const'), tok(at, 'int'), item[0]!, tok(at, '='), ...value, tok(at, ';'));
      previous = item[0]!.text;
    }
    let k = end + 1;
    if (typedef && tokens[k]?.kind === 'ident') names.add(tokens[k++]!.text);
    if (tokens[k]?.text === ';') i = k;
    else {
      out.push(tok(at, 'int'));
      i = k - 1;
    }
  }
  const result: MacroToken[] = [];
  for (let i = 0; i < out.length; i++) {
    const t = out[i]!;
    if (t.kind === 'ident' && names.has(t.text)) {
      if (out[i + 1]?.text === ':' && out[i + 2]?.text === ':') i += 2;
      else result.push(tok(t, 'int'));
    } else result.push(t);
  }
  return result;
}

const ELEMENT_TYPES = new Set(['int', 'long', 'short', 'char', 'bool', 'byte', 'float', 'uint8_t', 'int8_t', 'uint16_t', 'int16_t', 'uint32_t', 'int32_t', 'unsigned']);

/** `int g[R][C]` is stored flat: `g[R*C]`, and `g[r][c]` becomes `g[(r)*(C)+(c)]` */
export function lowerGrids(tokens: MacroToken[]): MacroToken[] {
  if (!tokens.some((t, i) => t.text === ']' && tokens[i + 1]?.text === '[')) return tokens;
  const columns = new Map<string, MacroToken[]>();
  const out: MacroToken[] = [];
  const wrap = (at: MacroToken, part: MacroToken[]) => [tok(at, '('), ...part, tok(at, ')')];
  const rewrite = (list: MacroToken[]) => {
    for (let i = 0; i < list.length; i++) {
      const t = list[i]!;
      const first = t.kind === 'ident' && list[i + 1]?.text === '[' ? closing(list, i + 1) : -1;
      const second = first > 0 && list[first + 1]?.text === '[' ? closing(list, first + 1) : -1;
      if (second < 0) {
        out.push(t);
        continue;
      }
      const a = list.slice(i + 2, first);
      const b = list.slice(first + 2, second);
      const declared = ELEMENT_TYPES.has(list[i - 1]?.text ?? '');
      if (declared && b.length > 0) {
        columns.set(t.text, b);
        const braces = list[second + 1]?.text === '=' && list[second + 2]?.text === '{';
        const end = braces ? closing(list, second + 2) : -1;
        const rows = end > 0 ? splitList(list.slice(second + 3, end)) : [];
        const nested = rows.length > 0 && rows.every((r) => r[0]!.text === '{');
        const count = a.length ? a : nested ? [tok(t, String(rows.length))] : [];
        out.push(t, tok(t, '['), ...(count.length ? [...wrap(t, count), tok(t, '*'), ...wrap(t, b)] : []), tok(t, ']'));
        i = second;
        if (end < 0) continue;
        const width = b.length === 1 ? Number(b[0]!.text) : Number.NaN;
        const items = nested
          ? rows.flatMap((row) => {
              const cells = splitList(row.slice(1, -1));
              while (cells.length < width) cells.push([tok(t, '0')]);
              return cells;
            })
          : rows;
        out.push(tok(t, '='), tok(t, '{'), ...items.flatMap((c, n) => (n ? [tok(t, ','), ...c] : c)), tok(t, '}'));
        i = end;
        continue;
      }
      const width = columns.get(t.text);
      if (!width) {
        out.push(t);
        continue;
      }
      out.push(t, tok(t, '['));
      rewrite(wrap(t, a));
      out.push(tok(t, '*'), ...wrap(t, width), tok(t, '+'));
      rewrite(wrap(t, b));
      out.push(tok(t, ']'));
      i = second;
    }
  };
  rewrite(tokens);
  return out;
}

export interface ExtraFn {
  fn: string;
  /** Parameter kinds: i = integer, f = float, s = text */
  args: string;
  ret: 'int' | 'uint' | 'float' | 'String' | 'void' | 'char';
}

const x = (fn: string, args: string, ret: ExtraFn['ret']): ExtraFn => ({ fn, args, ret });

/** Sketch-level name -> library function; a user function of the same name wins */
export const EXTRA_FUNCTIONS: Record<string, ExtraFn[]> = {
  random: [x('__random', 'i', 'int'), x('__random2', 'ii', 'int')],
  randomSeed: [x('__randomSeed', 'i', 'void')],
  tone: [x('__tone', 'ii', 'void'), x('__tone_for', 'iii', 'void')],
  noTone: [x('__noTone', 'i', 'void')],
  shiftOut: [x('__shiftOut', 'iiii', 'void')],
  shiftIn: [x('__shiftIn', 'iii', 'int')],
  pulseIn: [x('__pulseIn', 'ii', 'uint'), x('__pulseIn3', 'iii', 'uint')],
  strlen: [x('__s_len', 's', 'int')],
  strcpy: [x('__strcpy', 'ss', 'void')],
  strcat: [x('__s_cat', 'ss', 'void')],
  strcmp: [x('__strcmp', 'ss', 'int')],
  strncmp: [x('__strncmp', 'ssi', 'int')],
  atoi: [x('__toInt', 's', 'int')],
  atol: [x('__toInt', 's', 'int')],
  atof: [x('__toFloat', 's', 'float')],
  isDigit: [x('__isDigit', 'i', 'int')],
  isAlpha: [x('__isAlpha', 'i', 'int')],
  isAlphaNumeric: [x('__isAlnum', 'i', 'int')],
  isSpace: [x('__isSpace', 'i', 'int')],
  isUpperCase: [x('__isUpper', 'i', 'int')],
  isLowerCase: [x('__isLower', 'i', 'int')],
  toupper: [x('__toUpper', 'i', 'char')],
  tolower: [x('__toLower', 'i', 'char')],
  sqrt: [x('__sqrt', 'f', 'float')],
  pow: [x('__pow', 'ff', 'float')],
  round: [x('__round', 'f', 'int')],
  floor: [x('__floor', 'f', 'int')],
  ceil: [x('__ceil', 'f', 'int')],
  itoa: [x('__itoa', 'isi', 'void')],
  dtostrf: [x('__dtostrf', 'fiis', 'void')],
  '.indexOf': [x('__indexOf', 'si', 'int'), x('__indexOfFrom', 'sii', 'int')],
  '.substring': [x('__substring', 'si', 'String'), x('__substring2', 'sii', 'String')],
  '.toInt': [x('__toInt', 's', 'int')],
  '.toFloat': [x('__toFloat', 's', 'float')],
  '.toUpperCase': [x('__upperAll', 's', 'void')],
  '.toLowerCase': [x('__lowerAll', 's', 'void')],
  '.trim': [x('__trim', 's', 'void')],
  '.charAt': [x('__charAt', 'si', 'char')],
  '.startsWith': [x('__startsWith', 'ss', 'int')],
  '.endsWith': [x('__endsWith', 'ss', 'int')],
  '.equals': [x('__equals', 'ss', 'int')],
};

export const EXTRA_RUNTIME = `
unsigned __seed = 1;
int __tone_pin = -1;
unsigned long __tone_end;

void __randomSeed(int s) { __seed = s; if (__seed == 0) __seed = 1; }
int __random(int limit) {
  if (limit <= 0) return 0;
  __seed = __seed * 1103515245 + 12345;
  return (__seed >> 8) % limit;
}
int __random2(int lo, int hi) {
  if (lo >= hi) return lo;
  return lo + __random(hi - lo);
}
void __tone(int pin, int hz) { __tone_pin = -1; if (hz > 0) analogWrite(pin, 128); }
void __noTone(int pin) { __tone_pin = -1; digitalWrite(pin, 0); }
void __tone_for(int pin, int hz, int ms) {
  __tone(pin, hz);
  __tone_pin = pin;
  __tone_end = millis() + ms;
}
// delay() of a sketch that uses tone() with a duration: the tone stops on time
void __tone_delay(int ms) {
  if (__tone_pin >= 0) {
    int left = __tone_end - millis();
    if (left <= ms) {
      if (left > 0) { delay(left); ms -= left; }
      __noTone(__tone_pin);
    }
  }
  delay(ms);
}
void __shiftOut(int data, int clock, int order, int value) {
  for (int i = 0; i < 8; i++) {
    int b = order ? 7 - i : i;
    digitalWrite(data, (value >> b) & 1);
    digitalWrite(clock, 1);
    digitalWrite(clock, 0);
  }
}
int __shiftIn(int data, int clock, int order) {
  int value = 0;
  for (int i = 0; i < 8; i++) {
    digitalWrite(clock, 1);
    int b = order ? 7 - i : i;
    value |= digitalRead(data) << b;
    digitalWrite(clock, 0);
  }
  return value;
}
unsigned __pulseIn3(int pin, int level, int timeout) {
  unsigned long start = micros();
  unsigned long limit = timeout;
  while (digitalRead(pin) == level) if (micros() - start >= limit) return 0;
  while (digitalRead(pin) != level) if (micros() - start >= limit) return 0;
  unsigned long rise = micros();
  while (digitalRead(pin) == level) if (micros() - start >= limit) return 0;
  return micros() - rise;
}
unsigned __pulseIn(int pin, int level) { return __pulseIn3(pin, level, 1000000); }

void __strcpy(char *d, char *s) { int i = 0; while (s[i]) { d[i] = s[i]; i++; } d[i] = 0; }
int __strcmp(char *a, char *b) {
  int i = 0;
  while (a[i] && a[i] == b[i]) i++;
  return a[i] - b[i];
}
int __strncmp(char *a, char *b, int n) {
  for (int i = 0; i < n; i++) {
    if (a[i] != b[i]) return a[i] - b[i];
    if (a[i] == 0) return 0;
  }
  return 0;
}
int __isDigit(int c) { return c >= '0' && c <= '9'; }
int __isUpper(int c) { return c >= 'A' && c <= 'Z'; }
int __isLower(int c) { return c >= 'a' && c <= 'z'; }
int __isAlpha(int c) { return __isUpper(c) || __isLower(c); }
int __isAlnum(int c) { return __isAlpha(c) || __isDigit(c); }
int __isSpace(int c) { return c == 32 || (c >= 9 && c <= 13); }
char __toUpper(int c) { if (__isLower(c)) return c - 32; return c; }
char __toLower(int c) { if (__isUpper(c)) return c + 32; return c; }

int __toInt(char *s) {
  int i = 0;
  while (__isSpace(s[i])) i++;
  int sign = 1;
  if (s[i] == '-') { sign = -1; i++; } else if (s[i] == '+') i++;
  int v = 0;
  while (__isDigit(s[i])) { v = v * 10 + (s[i] - '0'); i++; }
  return sign * v;
}
float __toFloat(char *s) {
  int i = 0;
  while (__isSpace(s[i])) i++;
  float sign = 1;
  if (s[i] == '-') { sign = -1; i++; } else if (s[i] == '+') i++;
  float v = 0;
  float scale = 1;
  while (__isDigit(s[i])) { v = v * 10 + (s[i] - '0'); i++; }
  if (s[i] == '.') {
    i++;
    while (__isDigit(s[i])) { v = v * 10 + (s[i] - '0'); scale = scale * 10; i++; }
  }
  return sign * v / scale;
}

int __indexOfFrom(char *s, int c, int from) {
  int n = __s_len(s);
  if (from < 0) from = 0;
  for (int i = from; i < n; i++) if (s[i] == c) return i;
  return -1;
}
int __indexOf(char *s, int c) { return __indexOfFrom(s, c, 0); }
String __substring2(char *s, int from, int to) {
  String out = "";
  int n = __s_len(s);
  if (from < 0) from = 0;
  if (to > n) to = n;
  for (int i = from; i < to; i++) { char ch = s[i]; out += ch; }
  return out;
}
String __substring(char *s, int from) { return __substring2(s, from, 127); }
char __charAt(char *s, int i) { if (i < 0 || i >= __s_len(s)) return 0; return s[i]; }
void __upperAll(char *s) { for (int i = 0; s[i]; i++) s[i] = __toUpper(s[i]); }
void __lowerAll(char *s) { for (int i = 0; s[i]; i++) s[i] = __toLower(s[i]); }
void __trim(char *s) {
  int n = __s_len(s);
  while (n > 0 && __isSpace(s[n - 1])) n--;
  int a = 0;
  while (a < n && __isSpace(s[a])) a++;
  for (int i = a; i < n; i++) s[i - a] = s[i];
  s[n - a] = 0;
}
int __startsWith(char *s, char *p) { return __strncmp(s, p, __s_len(p)) == 0; }
int __endsWith(char *s, char *p) {
  int n = __s_len(s) - __s_len(p);
  if (n < 0) return 0;
  for (int i = 0; p[i]; i++) if (s[n + i] != p[i]) return 0;
  return 1;
}
int __equals(char *a, char *b) { return __strcmp(a, b) == 0; }

float __sqrt(float v) {
  if (v <= 0) return 0;
  float g = v;
  if (g < 1) g = 1;
  for (int i = 0; i < 80; i++) {
    float next = (g + v / g) * 0.5;
    if (next >= g) break;
    g = next;
  }
  return g;
}
float __pow(float b, float e) {
  int n = e;
  float left = e - n;
  float r = 1;
  int k = n;
  if (k < 0) k = -k;
  if (k > 200) k = 200;
  for (int i = 0; i < k; i++) r = r * b;
  if (n < 0) r = 1 / r;
  if (left != 0) {
    if (left == 0.5) r = r * __sqrt(b);
    else if (left == -0.5) r = r / __sqrt(b);
    else __halt("Error: pow() only supports whole and .5 exponents");
  }
  return r;
}
int __round(float v) { if (v < 0) return v - 0.5; return v + 0.5; }
int __floor(float v) { int i = v; if (i > v) i--; return i; }
int __ceil(float v) { int i = v; if (i < v) i++; return i; }

// Formatting: text is appended to \`d\`, never past 127 characters
void __fmt_pad(char *d, char *text, int width, int zero) {
  int pad = width - __s_len(text);
  if (width < 0) {
    __s_cat(d, text);
    pad = -width - __s_len(text);
    while (pad > 0) { __s_catc(d, 32); pad--; }
    return;
  }
  int i = 0;
  if (zero && text[0] == '-') { __s_catc(d, '-'); i = 1; }
  while (pad > 0) { __s_catc(d, zero ? '0' : ' '); pad--; }
  while (text[i]) { __s_catc(d, text[i]); i++; }
}
void __fmt_base(char *d, unsigned v, int base, int width, int zero, int upper) {
  char t[36];
  char out[36];
  int n = 0;
  do {
    int digit = v % base;
    if (digit < 10) t[n] = '0' + digit;
    else t[n] = (upper ? 'A' : 'a') + digit - 10;
    n++;
    v = v / base;
  } while (v != 0);
  for (int i = 0; i < n; i++) out[i] = t[n - 1 - i];
  out[n] = 0;
  __fmt_pad(d, out, width, zero);
}
void __fmt_int(char *d, int v, int width, int zero) {
  char t[36];
  t[0] = 0;
  unsigned u = v;
  if (v < 0) { __s_catc(t, '-'); u = 0u - u; }
  __fmt_base(t, u, 10, 0, 0, 0);
  __fmt_pad(d, t, width, zero);
}
void __fmt_float(char *d, float v, int digits, int width, int zero) {
  char t[48];
  t[0] = 0;
  if (v != v) __s_cat(t, "nan");
  else {
    if (v < 0) { __s_catc(t, '-'); v = -v; }
    if (digits > 7) digits = 7;
    int scale = 1;
    for (int i = 0; i < digits; i++) scale = scale * 10;
    if (v > 4000000000.0) __s_cat(t, "ovf");
    else {
      unsigned whole = v;
      float part = v - whole;
      unsigned frac = part * scale + 0.5;
      if (frac >= scale) { whole++; frac -= scale; }
      __fmt_base(t, whole, 10, 0, 0, 0);
      if (digits > 0) {
        __s_catc(t, '.');
        __fmt_base(t, frac, 10, digits, 1, 0);
      }
    }
  }
  __fmt_pad(d, t, width, zero);
}
void __itoa(int v, char *d, int base) {
  d[0] = 0;
  if (base == 10) __fmt_int(d, v, 0, 0);
  else __fmt_base(d, v, base, 0, 0, 0);
}
void __dtostrf(float v, int width, int digits, char *d) { d[0] = 0; __fmt_float(d, v, digits, width, 0); }
void __fmt_str(char *d, char *s, int width) { __fmt_pad(d, s, width, 0); }
void __fmt_char(char *d, int c) { __s_catc(d, c); }
`;

export type FormatPart =
  | { text: string }
  | { spec: string; width: number; zero: boolean; precision: number | null };

/** Splits a printf format (as written in the source, quotes included); null when it uses something unsupported */
export function parseFormat(raw: string): FormatPart[] | null {
  const body = raw.slice(1, -1);
  const parts: FormatPart[] = [];
  const re = /%(-?)(0?)(\d*)(?:\.(\d+))?(?:l|h)?([a-zA-Z%])/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    if (m.index > last) parts.push({ text: body.slice(last, m.index) });
    last = re.lastIndex;
    const spec = m[5]!;
    if (spec === '%') parts.push({ text: '%' });
    else if (!'diuxXobcsf'.includes(spec)) return null;
    else {
      const width = Number(m[3] || 0) * (m[1] ? -1 : 1);
      parts.push({ spec, width, zero: m[2] === '0' && !m[1], precision: m[4] === undefined ? null : Number(m[4]) });
    }
  }
  if (last < body.length) parts.push({ text: body.slice(last) });
  return parts;
}
