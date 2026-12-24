import { describe, expect, it } from 'vitest';
import { generateCode } from '../../src/blocks/generate.ts';
import { FUNCTIONS, num, variableNameProblem, withId, type Expr, type FunctionName, type Program, type Stmt } from '../../src/blocks/model.ts';
import { PALETTE } from '../../src/blocks/palette.ts';
import { boardPins } from '../../src/blocks/pins.ts';
import { parseProgram, serializeProgram } from '../../src/blocks/serialize.ts';
import { McuInstance } from '../../src/engine/mcu/mcuInstance.ts';
import { getRegisteredMcuArchitectures } from '../../src/engine/mcu/registry.ts';

/** One program holding every palette block, every value kind and every offered pin. */
function everything(arch: string): Program {
  const pins = boardPins(arch);
  const program: Program = { variables: [{ name: 'x', initial: -2147483648 }], setup: [], loop: [] };
  const call = (fn: FunctionName): Expr => ({ kind: 'call', fn, args: Array.from({ length: FUNCTIONS[fn] }, (_, i) => num(i + 1)) });
  const values: Expr[] = [
    ...(Object.keys(FUNCTIONS) as FunctionName[]).map(call),
    { kind: 'micros' },
    { kind: 'millis' },
    { kind: 'serialAvailable' },
    { kind: 'serialRead' },
    { kind: 'not', arg: { kind: 'logic', op: '||', left: num(0), right: { kind: 'math', op: '%', left: num(5), right: num(2) } } },
  ];
  for (const value of values) program.loop.push(withId({ kind: 'printValue', value, newline: true }));
  for (const p of pins.digital) {
    program.setup.push(withId({ kind: 'pinMode', pin: p.value, mode: 'OUTPUT' }));
    program.loop.push(withId({ kind: 'digitalWrite', pin: p.value, value: num(1) }));
  }
  for (const p of pins.analog) program.loop.push(withId({ kind: 'printValue', value: { kind: 'analogRead', pin: p.value }, newline: false }));
  // last: the palette's "wait" and "while" blocks hold the sketch up
  for (const item of PALETTE) program.loop.push(item.make(program, pins).stmt);
  return program;
}

describe('blocks on every supported board', () => {
  for (const desc of getRegisteredMcuArchitectures()) {
    it(`compiles and runs on ${desc.id}`, () => {
      const code = generateCode(everything(desc.id));
      const mcu = desc.createInstance!(desc.defaultClockHz);
      const res = mcu.loadSource(code, 'c', desc.defaultClockHz);
      expect(res.errors).toEqual([]);
      for (let t = 0; t < 20; t++) mcu.step(0.001);
      expect(mcu.getTelemetry().uartOutput).toContain('\n');
    });
  }

  it('functions give the right answers and survive saving', () => {
    const call = (fn: FunctionName, ...args: number[]): Stmt =>
      withId({ kind: 'printValue', value: { kind: 'call', fn, args: args.map(num) }, newline: true });
    const program: Program = {
      variables: [],
      setup: [call('map', 512, 0, 1024, 0, 100), call('constrain', 300, 0, 255), call('min', 4, -9), call('max', 4, -9), call('abs', -7), call('random', 6, 6), call('random', -3, -3)],
      loop: [],
    };
    const res = parseProgram(serializeProgram(program));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const mcu = new McuInstance(2_000_000);
    expect(mcu.compileAndLoad(generateCode(res.program), 'c', 2_000_000)).toBe(true);
    for (let t = 0; t < 30; t++) mcu.step(0.001);
    expect(mcu.getTelemetry().uartOutput.trim().split('\n')).toEqual(['50', '255', '-9', '4', '7', '6', '-3']);
  });

  it('every variable name the editor accepts compiles', () => {
    const names = ['int8_t', 'uint8_t', 'int32_t', 'size_t', 'final', 'override', 'nullptr', 'constexpr', 'yield', 'print', 'serial', 'string', 'digit', 'sda', 'scl', 'led', 'available', 'micro', 'pin', 'value', 'count'];
    const bad = names.filter((name) => {
      if (variableNameProblem(name)) return false;
      const program: Program = { variables: [{ name, initial: 1 }], setup: [], loop: [withId({ kind: 'changeVar', name, by: num(1) })] };
      return !new McuInstance(2_000_000).compileAndLoad(generateCode(program), 'c', 2_000_000);
    });
    expect(bad).toEqual([]);
  });
});
