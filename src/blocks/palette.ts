/** The blocks offered in the palette, and what each one starts with. */
import { num, variableNameProblem, withId, type Expr, type Program, type Stmt } from './model.ts';
import type { BoardPins } from './pins.ts';

export type Category = 'Pins' | 'Time & Serial' | 'Variables' | 'Control';

export interface PaletteItem {
  id: string;
  label: string;
  category: Category;
  hint: string;
  /** Returns the new block, plus a variable to add first when the block needs one and there is none. */
  make: (program: Program, pins: BoardPins) => { stmt: Stmt; newVariable?: string };
}

export const CATEGORIES: Category[] = ['Pins', 'Time & Serial', 'Variables', 'Control'];

export const CATEGORY_STYLE: Record<Category, { bar: string; chip: string; title: string }> = {
  Pins: { bar: 'border-l-cyan-400', chip: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200', title: 'text-cyan-300' },
  'Time & Serial': {
    bar: 'border-l-emerald-400',
    chip: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200',
    title: 'text-emerald-300',
  },
  Variables: {
    bar: 'border-l-violet-400',
    chip: 'border-violet-500/40 bg-violet-500/10 text-violet-200',
    title: 'text-violet-300',
  },
  Control: { bar: 'border-l-amber-400', chip: 'border-amber-500/40 bg-amber-500/10 text-amber-200', title: 'text-amber-300' },
};

/** A free variable name, e.g. x, x2, x3. */
export function freeName(program: Program, base = 'x'): string {
  const taken = new Set(program.variables.map((v) => v.name));
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base}${i}`;
    if (!taken.has(name) && !variableNameProblem(name)) return name;
  }
}

const high: Expr = { kind: 'level', value: 'HIGH' };
const firstPin = (pins: BoardPins) => pins.digital[0]!.value;
const firstAnalog = (pins: BoardPins) => pins.analog[0]?.value ?? 'A0';

function withVariable(program: Program, make: (name: string) => Stmt): { stmt: Stmt; newVariable?: string } {
  const existing = program.variables[0]?.name;
  if (existing) return { stmt: make(existing) };
  const name = freeName(program);
  return { stmt: make(name), newVariable: name };
}

export const PALETTE: PaletteItem[] = [
  {
    id: 'pinMode',
    label: 'Pin mode',
    category: 'Pins',
    hint: 'Set a pin as input or output (usually in setup)',
    make: (_p, pins) => ({ stmt: withId({ kind: 'pinMode', pin: firstPin(pins), mode: 'OUTPUT' }) }),
  },
  {
    id: 'digitalWrite',
    label: 'Digital write',
    category: 'Pins',
    hint: 'Switch a pin HIGH or LOW',
    make: (_p, pins) => ({ stmt: withId({ kind: 'digitalWrite', pin: firstPin(pins), value: high }) }),
  },
  {
    id: 'pwmWrite',
    label: 'PWM write',
    category: 'Pins',
    hint: 'Dim or set speed: 0 (off) to 255 (full)',
    make: (_p, pins) => ({ stmt: withId({ kind: 'pwmWrite', pin: pins.digital.some((o) => o.value === '9') ? '9' : firstPin(pins), value: num(128) }) }),
  },
  {
    id: 'digitalRead',
    label: 'Digital read',
    category: 'Pins',
    hint: 'Store whether a pin is HIGH (1) or LOW (0) in a variable',
    make: (p, pins) => withVariable(p, (name) => withId({ kind: 'setVar', name, value: { kind: 'digitalRead', pin: pins.digital.some((o) => o.value === '2') ? '2' : firstPin(pins) } })),
  },
  {
    id: 'analogRead',
    label: 'Analog read',
    category: 'Pins',
    hint: 'Store a voltage reading (0 to 1023) in a variable',
    make: (p, pins) => withVariable(p, (name) => withId({ kind: 'setVar', name, value: { kind: 'analogRead', pin: firstAnalog(pins) } })),
  },
  {
    id: 'tone',
    label: 'Play tone',
    category: 'Pins',
    hint: 'Sound a buzzer: pitch in hertz, for some milliseconds',
    make: (_p, pins) => ({ stmt: withId({ kind: 'tone', pin: firstPin(pins), freq: num(440), ms: num(200) }) }),
  },
  {
    id: 'noTone',
    label: 'Stop tone',
    category: 'Pins',
    hint: 'Silence the buzzer',
    make: (_p, pins) => ({ stmt: withId({ kind: 'noTone', pin: firstPin(pins) }) }),
  },
  {
    id: 'wait',
    label: 'Wait',
    category: 'Time & Serial',
    hint: 'Pause, in milliseconds (1000 = 1 second)',
    make: () => ({ stmt: withId({ kind: 'wait', ms: num(500) }) }),
  },
  {
    id: 'printText',
    label: 'Print text',
    category: 'Time & Serial',
    hint: 'Send words to the serial monitor',
    make: () => ({ stmt: withId({ kind: 'printText', text: 'Hello', newline: true }) }),
  },
  {
    id: 'printValue',
    label: 'Print value',
    category: 'Time & Serial',
    hint: 'Send a number, variable or reading to the serial monitor',
    make: (p, pins) => ({
      stmt: withId({
        kind: 'printValue',
        value: p.variables[0] ? { kind: 'var', name: p.variables[0].name } : { kind: 'analogRead', pin: firstAnalog(pins) },
        newline: true,
      }),
    }),
  },
  {
    id: 'setVar',
    label: 'Set variable',
    category: 'Variables',
    hint: 'Store a value or a calculation',
    make: (p) => withVariable(p, (name) => withId({ kind: 'setVar', name, value: num(0) })),
  },
  {
    id: 'changeVar',
    label: 'Change variable',
    category: 'Variables',
    hint: 'Add to a variable (use a negative number to subtract)',
    make: (p) => withVariable(p, (name) => withId({ kind: 'changeVar', name, by: num(1) })),
  },
  {
    id: 'random',
    label: 'Random number',
    category: 'Variables',
    hint: 'Store a random number between two values',
    make: (p) => withVariable(p, (name) => withId({ kind: 'setVar', name, value: { kind: 'call', fn: 'random', args: [num(1), num(10)] } })),
  },
  {
    id: 'map',
    label: 'Map range',
    category: 'Variables',
    hint: 'Rescale a reading, e.g. 0-1023 to 0-255',
    make: (p, pins) =>
      withVariable(p, (name) =>
        withId({ kind: 'setVar', name, value: { kind: 'call', fn: 'map', args: [{ kind: 'analogRead', pin: firstAnalog(pins) }, num(0), num(1023), num(0), num(255)] } }),
      ),
  },
  {
    id: 'serialRead',
    label: 'Serial read',
    category: 'Time & Serial',
    hint: 'Store the next character typed in the serial monitor (-1 when there is none)',
    make: (p) => withVariable(p, (name) => withId({ kind: 'setVar', name, value: { kind: 'serialRead' } })),
  },
  {
    id: 'if',
    label: 'If',
    category: 'Control',
    hint: 'Run blocks only when something is true',
    make: (_p, pins) => ({
      stmt: withId({ kind: 'if', cond: { kind: 'compare', op: '>', left: { kind: 'analogRead', pin: firstAnalog(pins) }, right: num(512) }, then: [], else: null }),
    }),
  },
  {
    id: 'ifElse',
    label: 'If / else',
    category: 'Control',
    hint: 'Do one thing when true, another when not',
    make: (_p, pins) => ({
      stmt: withId({ kind: 'if', cond: { kind: 'compare', op: '==', left: { kind: 'digitalRead', pin: pins.digital.some((o) => o.value === '2') ? '2' : firstPin(pins) }, right: high }, then: [], else: [] }),
    }),
  },
  {
    id: 'repeat',
    label: 'Repeat',
    category: 'Control',
    hint: 'Run blocks a number of times',
    make: () => ({ stmt: withId({ kind: 'repeat', count: num(10), body: [] }) }),
  },
  {
    id: 'while',
    label: 'While',
    category: 'Control',
    hint: 'Run blocks as long as something is true',
    make: (_p, pins) => ({
      stmt: withId({ kind: 'while', cond: { kind: 'compare', op: '==', left: { kind: 'digitalRead', pin: pins.digital.some((o) => o.value === '2') ? '2' : firstPin(pins) }, right: { kind: 'level', value: 'LOW' } }, body: [] }),
    }),
  },
  {
    id: 'for',
    label: 'Count loop',
    category: 'Control',
    hint: 'Count a variable from one number to another, running blocks each time',
    make: (p) => withVariable(p, (name) => withId({ kind: 'for', name, from: num(1), to: num(10), body: [] })),
  },
  {
    id: 'break',
    label: 'Break',
    category: 'Control',
    hint: 'Leave the loop early (put it inside a loop)',
    make: () => ({ stmt: withId({ kind: 'break' }) }),
  },
];
