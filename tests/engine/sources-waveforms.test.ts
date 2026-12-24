import { describe, expect, it } from 'vitest';
import { COMPONENT_CATALOG, getComponentDef } from '../../src/engine/catalog.ts';
import { MnaSolver } from '../../src/engine/mna/mnaSolver.ts';
import { SOURCE_DEVICE_DEFS } from '../../src/engine/sources/defs.ts';
import { compileExpression } from '../../src/engine/sources/expression.ts';
import { parsePwl } from '../../src/engine/sources/waveforms.ts';
import { SOURCE_NAMED_PARTS } from '../../src/catalog/namedParts.ts';
import type { CompiledNetlist, ComponentType, PlacedComponent, PropValue } from '../../src/engine/types.ts';

type Part = [id: string, type: ComponentType, props: Record<string, PropValue>, pins: Record<string, number>];

/** Solves a circuit given as explicit pin → node numbers (0 = ground). */
function solve(parts: Part[], t = 0, dt = 1e-5, mna = new MnaSolver()) {
  const comps: PlacedComponent[] = parts.map(([id, type, props]) => ({ id, type, label: id, x: 0, y: 0, rotation: 0, props }));
  const pinToNode: Record<string, number> = {};
  let max = 0;
  for (const [id, , , pins] of parts) {
    for (const [pin, node] of Object.entries(pins)) {
      pinToNode[`${id}:${pin}`] = node;
      max = Math.max(max, node);
    }
  }
  const netlist: CompiledNetlist = { nodeCount: max + 1, hasGround: true, pinToNode, wireToNode: {}, nodePins: [], junctions: [], diagnostics: [] };
  return mna.step(comps, netlist, t, dt);
}

const load = (node: number, ohms = 1000, id = 'rl'): Part => [id, 'resistor', { resistance: ohms }, { a: node, b: 0 }];
const gen = (props: Record<string, PropValue>): Part => ['g', 'func_gen', { amplitude: 5, frequency: 1000, offset: 0, ...props }, { pos: 1, neg: 0 }];
const out = (props: Record<string, PropValue>, t: number) => solve([gen(props), load(1)], t).nodeVoltages[1]!;

describe('generator waveforms', () => {
  it('matches the expected values at a quarter period', () => {
    expect(out({ waveform: 'sine' }, 0.25e-3)).toBeCloseTo(5, 4);
    expect(out({ waveform: 'square' }, 0.25e-3)).toBeCloseTo(5, 4);
    expect(out({ waveform: 'triangle' }, 0.25e-3)).toBeCloseTo(0, 4);
    expect(out({ waveform: 'sawtooth' }, 0.25e-3)).toBeCloseTo(-2.5, 4);
    expect(out({ waveform: 'pulse', duty: 0.2 }, 0.25e-3)).toBeCloseTo(0, 4);
    expect(out({ waveform: 'pulse', duty: 0.3, offset: 1 }, 0.25e-3)).toBeCloseTo(6, 4);
    expect(out({ waveform: 'sine', phase: 90 }, 0)).toBeCloseTo(5, 4);
  });

  it('follows a PWL list, repeating it, with offset', () => {
    const p = { waveform: 'pwl', pwl: '0 0, 1m 4, 2m 4', pwlRepeat: true, offset: 1 };
    expect(out(p, 0.5e-3)).toBeCloseTo(3, 4);
    expect(out(p, 2.5e-3)).toBeCloseTo(3, 4);
    expect(out({ ...p, pwlRepeat: false }, 5e-3)).toBeCloseTo(5, 4);
    expect(parsePwl('1m 0, 0 1')).toBeNull();
  });

  it('current source follows its waveform and keeps DC behaviour', () => {
    const src = (props: Record<string, PropValue>): Part => ['i', 'current_source', props, { pos: 1, neg: 0 }];
    expect(solve([src({ current: 0.002 }), load(1)]).nodeVoltages[1]).toBeCloseTo(2, 3);
    const sine = solve([src({ waveform: 'sine', current: 0.001, amplitude: 0.002, frequency: 1000 }), load(1)], 0.25e-3);
    expect(sine.nodeVoltages[1]).toBeCloseTo(3, 3);
    expect(sine.pinCurrentsByComp.i![0]).toBeCloseTo(-0.003, 6);
  });

  it('mains gives the RMS voltage after the soft start', () => {
    const mains: Part = ['m', 'func_gen', { deviceId: 'src_mains', vrms: 230, frequency: 50, rSource: 0 }, { pos: 1, neg: 0 }];
    expect(solve([mains, load(1)], 0.105).nodeVoltages[1]).toBeCloseTo(230 * Math.SQRT2, 1);
    expect(solve([mains, load(1)], 0.005).nodeVoltages[1]).toBeCloseTo((230 * Math.SQRT2 * 5) / 40, 1);
  });

  it('noise is repeatable and has about the set RMS', () => {
    const n: Part = ['n', 'func_gen', { deviceId: 'src_noise', rms: 0.5, bandwidth: 5000, seed: 3 }, { pos: 1, neg: 0 }];
    let sum = 0;
    for (let k = 0; k < 4000; k++) sum += solve([n, load(1)], k * 1e-4).nodeVoltages[1]! ** 2;
    expect(Math.sqrt(sum / 4000)).toBeGreaterThan(0.47);
    expect(Math.sqrt(sum / 4000)).toBeLessThan(0.53);
    expect(solve([n, load(1)], 0.01).nodeVoltages[1]).toBe(solve([n, load(1)], 0.01).nodeVoltages[1]);
  });
});

describe('dependent and behavioural sources', () => {
  const input: Part = ['v', 'dc_source', { voltage: 2 }, { pos: 1, neg: 0 }];
  const dep = (deviceId: string, extra: Record<string, PropValue> = {}): Part => ['d', 'comparator', { deviceId, ...extra }, { cp: 1, cn: 0, pos: 2, neg: 0 }];

  it('VCVS and VCCS', () => {
    expect(solve([input, dep('src_vcvs', { gain: 3 }), load(2)]).nodeVoltages[2]).toBeCloseTo(6, 3);
    expect(solve([input, dep('src_vccs', { gm: 0.002 }), load(2)]).nodeVoltages[2]).toBeCloseTo(4, 3);
  });

  it('CCVS and CCCS sense the input current', () => {
    // 2 V through 1 kΩ and the control input gives 2 mA
    const series: Part = ['rs', 'resistor', { resistance: 1000 }, { a: 1, b: 3 }];
    const d = (deviceId: string, extra: Record<string, PropValue>): Part => ['d', 'comparator', { deviceId, ...extra }, { cp: 3, cn: 0, pos: 2, neg: 0 }];
    expect(solve([input, series, d('src_ccvs', { r: 500 }), load(2)]).nodeVoltages[2]).toBeCloseTo(1, 3);
    expect(solve([input, series, d('src_cccs', { gain: 2 }), load(2)]).nodeVoltages[2]).toBeCloseTo(4, 3);
  });

  it('behavioural source evaluates its formula as voltage or current', () => {
    const b = (props: Record<string, PropValue>): Part => ['b', 'comparator', { deviceId: 'src_behavioral', ...props }, { in1: 1, in2: 1, pos: 2, neg: 0 }];
    expect(solve([input, b({ expr: 'v1*v2 + 1' }), load(2)]).nodeVoltages[2]).toBeCloseTo(5, 3);
    expect(solve([input, b({ expr: 'v1/1000', output: 'current' }), load(2)]).nodeVoltages[2]).toBeCloseTo(2, 3);
    expect(solve([input, b({ expr: 'alert(1)' }), load(2)]).failureReasonByComp.b).toContain('Formula error');
  });

  it('expression parser rejects anything outside the language', () => {
    expect(compileExpression('v1>1 ? limit(10*v1,-5,5) : 0')(2, 0, 0)).toBe(5);
    for (const bad of ['constructor', 'v1.x', '1+', 'min(1)', '('.repeat(100)]) expect(() => compileExpression(bad)).toThrow();
  });

  it('every source device is in the catalog and part list', () => {
    for (const [id, def] of Object.entries(SOURCE_DEVICE_DEFS)) {
      expect(getComponentDef({ id: 'x', type: def.type, label: 'x', x: 0, y: 0, rotation: 0, props: { deviceId: id } })).toBe(def);
      expect(SOURCE_NAMED_PARTS.some((p) => p.props.deviceId === id)).toBe(true);
      for (const pin of def.pins) expect(Math.abs(pin.dx % 20) + Math.abs(pin.dy % 20)).toBe(0);
    }
    expect(COMPONENT_CATALOG.func_gen.defaultProps.phase).toBe(0);
  });
});
