/** Turns a block program into Arduino-style C that the built-in compiler (and avr-gcc) accept. */
import { childLists, exprChildren, type Expr, type Program, type Stmt } from './model.ts';
import { locations } from './ops.ts';

export const BLOCKS_HEADER = '// Made with Eleclyra Blocks';

/** True when a sketch came from this editor, so replacing it loses no hand-written code. */
export const isGeneratedByBlocks = (code: string): boolean => code.trimStart().startsWith(BLOCKS_HEADER);

export function exprToC(e: Expr, nested = false): string {
  const wrap = (s: string) => (nested ? `(${s})` : s);
  switch (e.kind) {
    case 'num':
      return e.value < 0 ? wrap(String(e.value)) : String(e.value);
    case 'level':
      return e.value;
    case 'var':
      return e.name;
    case 'digitalRead':
      return `digitalRead(${e.pin})`;
    case 'analogRead':
      return `analogRead(${e.pin})`;
    case 'millis':
      return 'millis()';
    case 'micros':
      return 'micros()';
    case 'serialAvailable':
      return 'Serial.available()';
    case 'serialRead':
      return 'Serial.read()';
    case 'call':
      return `${e.fn === 'random' ? 'blkRandom' : e.fn}(${e.args.map((a) => exprToC(a)).join(', ')})`;
    case 'math':
    case 'compare':
    case 'logic':
      return wrap(`${exprToC(e.left, true)} ${e.op} ${exprToC(e.right, true)}`);
    case 'not':
      return `!${exprToC(e.arg, true)}`;
  }
}

/** A double-quoted C string literal for already cleaned printable ASCII text. */
const cString = (text: string): string => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** The built-in compiler has no random(), so the sketch brings its own. Both ends can come up. */
const RANDOM_HELPER = [
  'long blkSeed = 1;',
  'long blkRandom(long low, long high) {',
  '  if (high <= low) return low;',
  '  blkSeed = blkSeed * 1103515245 + 12345 + micros();',
  '  long r = (blkSeed >> 8) % (high - low + 1);',
  '  if (r < 0) r += high - low + 1;',
  '  return low + r;',
  '}',
  '',
];

export function generateCode(program: Program): string {
  let repeats = 0;
  const lines: string[] = [BLOCKS_HEADER];

  const emit = (list: Stmt[], indent: string, inLoop = false) => {
    for (const s of list) {
      switch (s.kind) {
        case 'pinMode':
          lines.push(`${indent}pinMode(${s.pin}, ${s.mode});`);
          break;
        case 'digitalWrite':
          lines.push(`${indent}digitalWrite(${s.pin}, ${exprToC(s.value)});`);
          break;
        case 'pwmWrite':
          lines.push(`${indent}analogWrite(${s.pin}, ${exprToC(s.value)});`);
          break;
        case 'wait':
          lines.push(`${indent}delay(${exprToC(s.ms)});`);
          break;
        case 'printText':
          lines.push(`${indent}Serial.${s.newline ? 'println' : 'print'}(${cString(s.text)});`);
          break;
        case 'printValue':
          lines.push(`${indent}Serial.${s.newline ? 'println' : 'print'}(${exprToC(s.value)});`);
          break;
        case 'setVar':
          lines.push(`${indent}${s.name} = ${exprToC(s.value)};`);
          break;
        case 'changeVar':
          lines.push(`${indent}${s.name} += ${exprToC(s.by)};`);
          break;
        case 'tone':
          lines.push(`${indent}tone(${s.pin}, ${exprToC(s.freq)}, ${exprToC(s.ms)});`);
          break;
        case 'noTone':
          lines.push(`${indent}noTone(${s.pin});`);
          break;
        case 'break':
          lines.push(`${indent}${inLoop ? 'break;' : '// stop loop: not inside a loop'}`);
          break;
        case 'for':
          lines.push(`${indent}for (${s.name} = ${exprToC(s.from)}; ${s.name} <= ${exprToC(s.to)}; ${s.name}++) {`);
          emit(s.body, `${indent}  `, true);
          lines.push(`${indent}}`);
          break;
        case 'if':
          lines.push(`${indent}if (${exprToC(s.cond)}) {`);
          emit(s.then, `${indent}  `, inLoop);
          if (s.else) {
            lines.push(`${indent}} else {`);
            emit(s.else, `${indent}  `, inLoop);
          }
          lines.push(`${indent}}`);
          break;
        case 'while':
          lines.push(`${indent}while (${exprToC(s.cond)}) {`);
          emit(s.body, `${indent}  `, true);
          lines.push(`${indent}}`);
          break;
        case 'repeat': {
          const i = `rep${++repeats}`;
          // A changing count is read once, so "repeat n times" stays n even if the blocks inside change n
          const head =
            s.count.kind === 'num'
              ? `for (long ${i} = 0; ${i} < ${exprToC(s.count)}; ${i}++) {`
              : `for (long ${i} = 0, ${i}Max = ${exprToC(s.count)}; ${i} < ${i}Max; ${i}++) {`;
          lines.push(indent + head);
          emit(s.body, `${indent}  `, true);
          lines.push(`${indent}}`);
          break;
        }
      }
    }
  };

  // `long` is 32-bit on every supported board (`int` is only 16-bit on AVR)
  for (const v of program.variables) lines.push(`long ${v.name} = ${v.initial};`);
  if (program.variables.length > 0) lines.push('');

  let random = false;
  let serial = false;
  for (const { stmt } of locations(program)) {
    if (stmt.kind === 'printText' || stmt.kind === 'printValue') serial = true;
    for (const e of stmtExprs(stmt)) {
      walkExpr(e, (x) => {
        if (x.kind === 'call' && x.fn === 'random') random = true;
        if (x.kind === 'serialRead' || x.kind === 'serialAvailable') serial = true;
      });
    }
  }
  if (random) lines.push(...RANDOM_HELPER);

  lines.push('void setup() {');
  if (serial) {
    lines.push('  Serial.begin(9600);');
  }
  emit(program.setup, '  ');
  lines.push('}', '', 'void loop() {');
  emit(program.loop, '  ');
  lines.push('}', '');
  return lines.join('\n');
}

/** Every value used by a block (not including values of blocks inside it). */
export function stmtExprs(s: Stmt): Expr[] {
  switch (s.kind) {
    case 'digitalWrite':
    case 'pwmWrite':
    case 'printValue':
    case 'setVar':
      return [s.value];
    case 'changeVar':
      return [s.by];
    case 'wait':
      return [s.ms];
    case 'for':
      return [s.from, s.to];
    case 'tone':
      return [s.freq, s.ms];
    case 'if':
    case 'while':
      return [s.cond];
    case 'repeat':
      return [s.count];
    default:
      return [];
  }
}

export function walkExpr(e: Expr, visit: (e: Expr) => void): void {
  visit(e);
  for (const child of exprChildren(e)) walkExpr(child, visit);
}

/** How many blocks use each variable. */
export function variableUses(program: Program): Map<string, number> {
  const uses = new Map<string, number>();
  const add = (name: string) => uses.set(name, (uses.get(name) ?? 0) + 1);
  for (const { stmt } of locations(program)) {
    if (stmt.kind === 'setVar' || stmt.kind === 'changeVar' || stmt.kind === 'for') add(stmt.name);
    for (const e of stmtExprs(stmt)) walkExpr(e, (x) => x.kind === 'var' && add(x.name));
  }
  return uses;
}

/** Friendly hints about likely mistakes. The program still generates. */
export function programWarnings(program: Program, knownPins?: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  const modes = new Map<string, Set<string>>();
  const all = locations(program);
  for (const { stmt } of all) {
    if (stmt.kind === 'pinMode') {
      if (!modes.has(stmt.pin)) modes.set(stmt.pin, new Set());
      modes.get(stmt.pin)!.add(stmt.mode);
    }
  }
  const checkPin = (pin: string) => {
    if (knownPins && !knownPins.has(pin)) out.add(`Pin ${pin} is not on this board.`);
  };
  const needMode = (pin: string, ok: string[], want: string) => {
    if (!ok.some((m) => modes.get(pin)?.has(m))) out.add(`Pin ${pin}: add "pin mode ${want}" in setup.`);
  };
  for (const { stmt } of all) {
    if (stmt.kind === 'pinMode') checkPin(stmt.pin);
    if (stmt.kind === 'digitalWrite' || stmt.kind === 'pwmWrite' || stmt.kind === 'tone' || stmt.kind === 'noTone') checkPin(stmt.pin);
    if (stmt.kind === 'digitalWrite') needMode(stmt.pin, ['OUTPUT'], 'OUTPUT');
    for (const e of stmtExprs(stmt)) {
      walkExpr(e, (x) => {
        if (x.kind === 'analogRead') checkPin(x.pin);
        if (x.kind === 'digitalRead') {
          checkPin(x.pin);
          needMode(x.pin, ['INPUT', 'INPUT_PULLUP', 'OUTPUT'], 'INPUT');
        }
      });
    }
    if ((stmt.kind === 'if' || stmt.kind === 'repeat' || stmt.kind === 'while' || stmt.kind === 'for') && childLists(stmt)[0]!.list.length === 0) {
      out.add(`An empty "${stmt.kind}" block does nothing.`);
    }
  }
  return [...out];
}
