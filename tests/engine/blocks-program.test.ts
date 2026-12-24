import { describe, expect, it } from 'vitest';
import { generateCode, isGeneratedByBlocks, programWarnings } from '../../src/blocks/generate.ts';
import { num, starterProgram, variableNameProblem, withId, type Expr, type Program, type Stmt } from '../../src/blocks/model.ts';
import { duplicateBlock, indent, insertAt, locate, moveBy, moveTo, outdent, removeBlock } from '../../src/blocks/ops.ts';
import { PALETTE } from '../../src/blocks/palette.ts';
import { boardPins } from '../../src/blocks/pins.ts';
import { BLOCKS_SCHEMA, parseProgram, serializeProgram } from '../../src/blocks/serialize.ts';
import { boardCompileEnv } from '../../src/engine/boardPinouts.ts';
import { assembleRv32im } from '../../src/engine/mcu/assembler.ts';
import { compileArduinoCToRv32 } from '../../src/engine/mcu/compiler.ts';
import { McuInstance } from '../../src/engine/mcu/mcuInstance.ts';

function build(code: string, arch?: string): string[] {
  const c = compileArduinoCToRv32(code, arch ? boardCompileEnv(arch) : undefined);
  if (!c.ok) return c.errors.map((e) => `${e.line}: ${e.message}`);
  return assembleRv32im(c.assembly).errors.map((e) => e.message);
}

function run(program: Program, seconds = 0.05) {
  const mcu = new McuInstance(2_000_000);
  expect(mcu.compileAndLoad(generateCode(program), 'c', 2_000_000)).toBe(true);
  for (let t = 0; t < seconds; t += 0.001) mcu.step(0.001);
  return mcu.getTelemetry();
}

const v = (name: string): Expr => ({ kind: 'var', name });
const print = (value: Expr): Stmt => withId({ kind: 'printValue', value, newline: true });
/** Runs `setup` once and returns the printed lines. */
const output = (setup: Stmt[], variables: Program['variables'] = []) => run({ variables, setup, loop: [] }).uartOutput.split('\n');

describe('block programs compile and run', () => {
  it('every palette block compiles, for the Uno layout and for boards', () => {
    for (const arch of [undefined, 'esp32', 'stm32f103', 'msp430g2553']) {
      const pins = boardPins(arch);
      for (const item of PALETTE) {
        const empty: Program = { variables: [], setup: [], loop: [] };
        const { stmt, newVariable } = item.make(empty, pins);
        const program: Program = { variables: newVariable ? [{ name: newVariable, initial: 0 }] : [], setup: [], loop: [stmt] };
        expect(build(generateCode(program), arch), `${item.id} ${arch}`).toEqual([]);
      }
    }
  });

  it('every offered pin name is known to the compiler', () => {
    for (const arch of ['esp32', 'esp32_s3', 'esp8266', 'stm32f103', 'stm32f411', 'stm32f401', 'pic16f877a', 'intel_8051', 'msp430g2553', 'teensy40']) {
      const pins = boardPins(arch);
      const loop: Stmt[] = [
        ...pins.digital.map((p) => withId({ kind: 'digitalWrite' as const, pin: p.value, value: num(1) })),
        ...pins.analog.map((p) => print({ kind: 'analogRead', pin: p.value })),
      ];
      expect(build(generateCode({ variables: [], setup: [], loop }), arch), arch).toEqual([]);
    }
  });

  it('the starter program blinks', () => {
    expect(generateCode(starterProgram())).toContain('digitalWrite(LED_BUILTIN, HIGH);');
    const tel = run(starterProgram(), 0.01);
    expect(tel.gpioDir & (1 << 13)).not.toBe(0);
    expect(tel.gpioOut & (1 << 13)).not.toBe(0);
  });

  it('math, comparisons, logic and variables give the right numbers', () => {
    const math = (op: '+' | '-' | '*' | '/' | '%', l: number, r: number): Expr => ({ kind: 'math', op, left: num(l), right: num(r) });
    const cmp = (op: '==' | '!=' | '<' | '<=' | '>' | '>=', l: number, r: number): Expr => ({ kind: 'compare', op, left: num(l), right: num(r) });
    const lines = output(
      [
        print(math('+', 2, 3)),
        print(math('-', 2, -5)),
        print(math('*', -4, 6)),
        print(math('/', 17, 5)),
        print(math('%', 17, 5)),
        print({ kind: 'math', op: '*', left: math('+', 1, 2), right: math('-', 10, 4) }),
        print(cmp('==', 1, 1)),
        print(cmp('!=', 1, 1)),
        print(cmp('<', 1, 2)),
        print(cmp('<=', 3, 2)),
        print(cmp('>', 3, 2)),
        print(cmp('>=', 1, 2)),
        print({ kind: 'logic', op: '&&', left: num(1), right: num(0) }),
        print({ kind: 'logic', op: '||', left: num(1), right: num(0) }),
        print({ kind: 'not', arg: cmp('>', 3, 2) }),
        withId({ kind: 'setVar', name: 'total', value: num(100000) }),
        withId({ kind: 'changeVar', name: 'total', by: num(-1) }),
        print(v('total')),
        print({ kind: 'level', value: 'HIGH' }),
      ],
      [{ name: 'total', initial: -7 }],
    );
    expect(lines).toEqual(['5', '7', '-24', '3', '2', '18', '1', '0', '1', '0', '1', '0', '0', '1', '0', '99999', '1']);
  });

  it('if / else, repeat (nested, variable count) and while', () => {
    const add = (name: string, by: number): Stmt => withId({ kind: 'changeVar', name, by: num(by) });
    const lines = output(
      [
        withId({ kind: 'repeat', count: num(3), body: [withId({ kind: 'repeat', count: num(4), body: [add('a', 1)] })] }),
        print(v('a')),
        // the count is read once, even though the body changes it
        withId({ kind: 'repeat', count: v('n'), body: [add('n', 1)] }),
        print(v('n')),
        withId({ kind: 'while', cond: { kind: 'compare', op: '>', left: v('a'), right: num(2) }, body: [add('a', -5)] }),
        print(v('a')),
        withId({
          kind: 'if',
          cond: { kind: 'compare', op: '<', left: v('a'), right: num(0) },
          then: [withId({ kind: 'printText', text: 'neg "q" \\ ; # // D13', newline: true })],
          else: [withId({ kind: 'printText', text: 'pos', newline: true })],
        }),
        withId({ kind: 'if', cond: num(0), then: [print(num(1))], else: null }),
        withId({ kind: 'wait', ms: num(1) }),
        print({ kind: 'compare', op: '>=', left: { kind: 'millis' }, right: num(1) }),
      ],
      [{ name: 'a', initial: 0 }, { name: 'n', initial: 4 }],
    );
    expect(lines).toEqual(['12', '8', '2', 'pos', '1']);
    expect(output([withId({ kind: 'printText', text: 'neg "q" \\ ; # // D13', newline: true })])).toEqual(['neg "q" \\ ; # // D13']);
  });

  it('pin mode, digital read, analog read and PWM', () => {
    const tel = run({
      variables: [{ name: 'x', initial: 0 }],
      setup: [
        withId({ kind: 'pinMode', pin: '2', mode: 'INPUT_PULLUP' }),
        withId({ kind: 'pinMode', pin: '9', mode: 'OUTPUT' }),
      ],
      loop: [
        withId({ kind: 'setVar', name: 'x', value: { kind: 'digitalRead', pin: '2' } }),
        print({ kind: 'analogRead', pin: 'A0' }),
        withId({ kind: 'pwmWrite', pin: '9', value: num(128) }),
        withId({ kind: 'wait', ms: num(10) }),
      ],
    });
    expect(tel.gpioDir & (1 << 9)).not.toBe(0);
    expect(tel.pwmDuty[9]).toBe(128);
    expect(tel.uartOutput.startsWith('0')).toBe(true);
  });

  // Conditional branches only reach 4 KiB, so this guards the compiler against very big if bodies
  it('a very large if body still jumps correctly', () => {
    const body = Array.from({ length: 250 }, () =>
      withId({ kind: 'changeVar' as const, name: 'a', by: { kind: 'math' as const, op: '+' as const, left: num(0), right: num(1) } }),
    );
    const lines = output(
      [withId({ kind: 'if', cond: num(0), then: body, else: null }), withId({ kind: 'if', cond: num(1), then: body, else: null }), print(v('a'))],
      [{ name: 'a', initial: 0 }],
    );
    expect(lines).toEqual(['250']);
  });
});

describe('editing', () => {
  const ids = (l: Stmt[]) => l.map((s) => s.id);

  it('moves, nests, duplicates and deletes without losing blocks', () => {
    const p = starterProgram();
    const loop = ids(p.loop);
    const ifBlock = withId({ kind: 'if' as const, cond: num(1), then: [] as Stmt[], else: null });
    let q = insertAt(p, 'loop', 0, ifBlock);
    q = indent(q, loop[0]!);
    expect(locate(q, loop[0]!)?.key).toBe(`${ifBlock.id}:then`);
    // a block cannot go inside itself
    expect(moveTo(q, ifBlock.id, `${ifBlock.id}:then`, 0)).toBe(q);
    q = outdent(q, loop[0]!);
    expect(ids(q.loop).slice(0, 2)).toEqual([ifBlock.id, loop[0]]);
    q = moveBy(q, loop[0]!, 1);
    expect(ids(q.loop).slice(1, 3)).toEqual([loop[1], loop[0]]);
    const dup = duplicateBlock(q, ifBlock.id);
    expect(dup.program.loop).toHaveLength(q.loop.length + 1);
    expect(dup.id).not.toBe(ifBlock.id);
    expect(removeBlock(dup.program, dup.id!).loop).toEqual(q.loop);
    expect(ids(p.loop)).toEqual(loop);
  });

  it('limits nesting depth', () => {
    let p: Program = { variables: [], setup: [], loop: [] };
    let key: `${number}:body` | 'loop' = 'loop';
    for (let i = 0; i < 10; i++) {
      const block: Stmt = withId({ kind: 'repeat', count: num(1), body: [] });
      p = insertAt(p, key, 0, block);
      if (locate(p, block.id)) key = `${block.id}:body`;
    }
    expect(parseProgram(serializeProgram(p)).ok).toBe(true);
  });

  it('warns about likely mistakes', () => {
    const p: Program = { variables: [], setup: [], loop: [withId({ kind: 'digitalWrite', pin: 'PA5', value: num(1) })] };
    expect(programWarnings(p, boardPins().known)).toEqual(['Pin PA5 is not on this board.', 'Pin PA5: add "pin mode OUTPUT" in setup.']);
    expect(programWarnings(starterProgram(), boardPins().known)).toEqual([]);
  });

  it('marks its sketches and rejects unusable variable names', () => {
    expect(isGeneratedByBlocks(generateCode(starterProgram()))).toBe(true);
    expect(isGeneratedByBlocks('void setup() {}')).toBe(false);
    for (const bad of ['', '1a', 'D13', 'for', 'long', 'delay', 'rep1', 'a b']) expect(variableNameProblem(bad), bad).not.toBeNull();
    expect(variableNameProblem('count_2')).toBeNull();
  });
});

describe('save and load', () => {
  it('round-trips, without saving in-memory ids', () => {
    const p = starterProgram();
    const json = serializeProgram(p);
    expect(json).not.toContain('"id"');
    const res = parseProgram(json);
    expect(res.ok && generateCode(res.program)).toBe(generateCode(p));
  });

  it('refuses bad or hostile files', () => {
    const file = (extra: object) => JSON.stringify({ schema: 'eleclyra.blocks.v1', variables: [], setup: [], loop: [], ...extra });
    const bad = [
      'nope',
      '{}',
      '[1]',
      '{"__proto__":{}}',
      file({ loop: [{ kind: 'system' }] }),
      file({ loop: [{ kind: 'digitalWrite', pin: '1); evil(', value: { kind: 'num', value: 1 } }] }),
      file({ loop: [{ kind: 'wait', ms: { kind: 'var', name: 'ghost' } }] }),
      file({ loop: [{ kind: 'wait', ms: { kind: 'num', value: 1.5 } }] }),
      file({ variables: [{ name: 'x;y', initial: 0 }] }),
      file({ variables: [{ name: 'a', initial: 0 }, { name: 'a', initial: 1 }] }),
      file({ loop: Array.from({ length: 400 }, () => ({ kind: 'wait', ms: { kind: 'num', value: 1 } })) }),
      'x'.repeat(600 * 1024),
    ];
    for (const text of bad) expect(parseProgram(text).ok, text.slice(0, 80)).toBe(false);
  });

  it('cleans printed text from a file', () => {
    const res = parseProgram(
      JSON.stringify({ schema: 'eleclyra.blocks.v1', variables: [], setup: [{ kind: 'printText', text: 'a\n"); x\u00e9', newline: true }], loop: [] }),
    );
    expect(res.ok && res.program.setup[0]).toMatchObject({ text: 'a?"); x?' });
    expect(res.ok && build(generateCode(res.program))).toEqual([]);
  });
});

describe('tone, count loop and break blocks', () => {
  it('generate C that compiles, and survive saving', () => {
    const json = JSON.stringify({
      schema: BLOCKS_SCHEMA,
      variables: [{ name: 'x', initial: 0 }],
      setup: [{ kind: 'noTone', pin: '8' }],
      loop: [
        {
          kind: 'for',
          name: 'x',
          from: { kind: 'num', value: 1 },
          to: { kind: 'num', value: 5 },
          body: [{ kind: 'tone', pin: '8', freq: { kind: 'num', value: 440 }, ms: { kind: 'num', value: 100 } }, { kind: 'break' }],
        },
        { kind: 'break' },
      ],
    });
    const res = parseProgram(json);
    if (!res.ok) throw new Error(res.error);
    const code = generateCode(res.program);
    expect(code).toContain('for (x = 1; x <= 5; x++) {');
    expect(code).toContain('tone(8, 440, 100);');
    expect(code).toContain('// stop loop: not inside a loop');
    expect(compileArduinoCToRv32(code).errors).toEqual([]);
    expect(parseProgram(serializeProgram(res.program)).ok).toBe(true);
  });
});
