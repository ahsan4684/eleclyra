/** Save/load of block programs as JSON. Loaded text is untrusted: everything is checked and rebuilt. */
import { LIMITS } from '../security/limits.ts';
import { isPlainRecord, parseJsonSafe } from '../security/safeJson.ts';
import {
  BLOCK_LIMITS,
  cleanText,
  COMPARE_OPS,
  FUNCTIONS,
  INT_MAX,
  INT_MIN,
  LOGIC_OPS,
  MATH_OPS,
  nextId,
  PIN_MODES,
  PIN_PATTERN,
  variableNameProblem,
  type Expr,
  type FunctionName,
  type Program,
  type Stmt,
  type StmtBody,
  type Variable,
} from './model.ts';

export const BLOCKS_SCHEMA = 'eleclyra.blocks.v1';

export function serializeProgram(program: Program): string {
  // `id` is an in-memory key only
  return JSON.stringify({ schema: BLOCKS_SCHEMA, ...program }, (key, value: unknown) => (key === 'id' ? undefined : value));
}

export type ParseResult = { ok: true; program: Program } | { ok: false; error: string };

class Invalid extends Error {}

const fail = (message: string): never => {
  throw new Invalid(message);
};

function oneOf<T extends string>(raw: unknown, allowed: readonly T[], what: string): T {
  return allowed.includes(raw as T) ? (raw as T) : fail(`Unknown ${what}.`);
}

const record = (raw: unknown, what: string): Record<string, unknown> =>
  isPlainRecord(raw) ? raw : fail(`Bad ${what}.`);

const int = (raw: unknown): number =>
  typeof raw === 'number' && Number.isInteger(raw) && raw >= INT_MIN && raw <= INT_MAX
    ? raw
    : fail('Numbers must be whole numbers that fit in 32 bits.');

const pin = (raw: unknown): string => (typeof raw === 'string' && PIN_PATTERN.test(raw) ? raw : fail('Bad pin name.'));

export function parseProgram(text: string): ParseResult {
  try {
    if (typeof text !== 'string' || text.length > Math.min(BLOCK_LIMITS.maxFileChars, LIMITS.maxPropStringChars)) {
      return { ok: false, error: 'The block file is too large.' };
    }
    const root = record(parseJsonSafe(text, { label: 'Block program', maxDepth: 48, maxNodes: 50_000 }), 'block file');
    if (root.schema !== BLOCKS_SCHEMA) return { ok: false, error: 'This is not an Eleclyra block program.' };

    const rawVars = Array.isArray(root.variables) ? root.variables : fail('Missing variable list.');
    if (rawVars.length > BLOCK_LIMITS.maxVariables) fail('Too many variables.');
    const variables: Variable[] = rawVars.map((raw) => {
      const v = record(raw, 'variable');
      const name = typeof v.name === 'string' ? v.name : fail('Bad variable name.');
      const problem = variableNameProblem(name);
      if (problem) fail(problem);
      return { name, initial: int(v.initial) };
    });
    const names = new Set(variables.map((v) => v.name));
    if (names.size !== variables.length) fail('Two variables have the same name.');

    const variable = (raw: unknown): string =>
      typeof raw === 'string' && names.has(raw) ? raw : fail('A block uses a variable that does not exist.');

    const expr = (raw: unknown, depth: number): Expr => {
      if (depth > BLOCK_LIMITS.maxExprDepth) fail('A value is nested too deeply.');
      const e = record(raw, 'value');
      switch (e.kind) {
        case 'num':
          return { kind: 'num', value: int(e.value) };
        case 'level':
          return { kind: 'level', value: oneOf(e.value, ['HIGH', 'LOW'] as const, 'level') };
        case 'var':
          return { kind: 'var', name: variable(e.name) };
        case 'digitalRead':
        case 'analogRead':
          return { kind: e.kind, pin: pin(e.pin) };
        case 'millis':
        case 'micros':
        case 'serialAvailable':
        case 'serialRead':
          return { kind: e.kind };
        case 'call': {
          const fn = oneOf(e.fn, Object.keys(FUNCTIONS) as FunctionName[], 'function');
          const args = e.args;
          if (!Array.isArray(args) || args.length !== FUNCTIONS[fn]) return fail('Bad function values.');
          return { kind: 'call', fn, args: args.map((a: unknown) => expr(a, depth + 1)) };
        }
        case 'math':
          return { kind: 'math', op: oneOf(e.op, MATH_OPS, 'math sign'), left: expr(e.left, depth + 1), right: expr(e.right, depth + 1) };
        case 'compare':
          return { kind: 'compare', op: oneOf(e.op, COMPARE_OPS, 'comparison'), left: expr(e.left, depth + 1), right: expr(e.right, depth + 1) };
        case 'logic':
          return { kind: 'logic', op: oneOf(e.op, LOGIC_OPS, 'and/or'), left: expr(e.left, depth + 1), right: expr(e.right, depth + 1) };
        case 'not':
          return { kind: 'not', arg: expr(e.arg, depth + 1) };
        default:
          return fail('Unknown value type.');
      }
    };
    const value = (raw: unknown) => expr(raw, 1);

    let count = 0;
    const list = (raw: unknown, depth: number): Stmt[] => {
      if (!Array.isArray(raw)) fail('Bad block list.');
      if (depth > BLOCK_LIMITS.maxDepth) fail('Blocks are nested too deeply.');
      return (raw as unknown[]).map((item) => {
        if (++count > BLOCK_LIMITS.maxBlocks) fail('Too many blocks.');
        return { ...stmt(record(item, 'block'), depth), id: nextId() };
      });
    };
    const stmt = (s: Record<string, unknown>, depth: number): StmtBody => {
      switch (s.kind) {
        case 'pinMode':
          return { kind: 'pinMode', pin: pin(s.pin), mode: oneOf(s.mode, PIN_MODES, 'pin mode') };
        case 'digitalWrite':
        case 'pwmWrite':
          return { kind: s.kind, pin: pin(s.pin), value: value(s.value) };
        case 'wait':
          return { kind: 'wait', ms: value(s.ms) };
        case 'printText':
          return { kind: 'printText', text: typeof s.text === 'string' ? cleanText(s.text) : fail('Bad text.'), newline: s.newline === true };
        case 'printValue':
          return { kind: 'printValue', value: value(s.value), newline: s.newline === true };
        case 'setVar':
          return { kind: 'setVar', name: variable(s.name), value: value(s.value) };
        case 'changeVar':
          return { kind: 'changeVar', name: variable(s.name), by: value(s.by) };
        case 'if':
          return {
            kind: 'if',
            cond: value(s.cond),
            then: list(s.then, depth + 1),
            else: s.else === null || s.else === undefined ? null : list(s.else, depth + 1),
          };
        case 'repeat':
          return { kind: 'repeat', count: value(s.count), body: list(s.body, depth + 1) };
        case 'while':
          return { kind: 'while', cond: value(s.cond), body: list(s.body, depth + 1) };
        case 'for':
          return { kind: 'for', name: variable(s.name), from: value(s.from), to: value(s.to), body: list(s.body, depth + 1) };
        case 'break':
          return { kind: 'break' };
        case 'tone':
          return { kind: 'tone', pin: pin(s.pin), freq: value(s.freq), ms: value(s.ms) };
        case 'noTone':
          return { kind: 'noTone', pin: pin(s.pin) };
        default:
          return fail('Unknown block type.');
      }
    };

    return { ok: true, program: { variables, setup: list(root.setup, 1), loop: list(root.loop, 1) } };
  } catch (err) {
    if (err instanceof SyntaxError) return { ok: false, error: 'The file is not valid JSON.' };
    return { ok: false, error: err instanceof Error ? err.message : 'Could not read the block program.' };
  }
}
