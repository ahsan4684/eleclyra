import { describe, expect, it } from 'vitest';
import { evaluateBuiltinDigitalDevice, type BuiltinDigitalState } from '../models/builtinDigitalDevices.ts';
import { createLogicState, evaluateWave3Logic } from '../models/wave3Digital.ts';
import { stepTimer555 } from '../models/analogIcs.ts';
import { ExtraLogicDevice, LOGIC_MODELS } from '../parts-extra/logic.ts';
import type { ProtocolContext } from '../protocol/types.ts';
import type { LogicValue, PlacedComponent } from '../types.ts';

type Pins = Record<string, number>;

/** Datasheet behaviour of the digital ICs, pin level in -> pin level out */
function builtin(id: string) {
  const states = new Map<string, BuiltinDigitalState>();
  const comp = { id: 'u', props: {} } as unknown as PlacedComponent;
  return (pins: Pins) => {
    const out: Record<string, LogicValue> = {};
    evaluateBuiltinDigitalDevice(comp, id, 0, (p) => (pins[p] ? '1' : '0'), (p, v) => (out[p] = v), states);
    return out;
  };
}

function wave3(id: string) {
  const st = createLogicState();
  return (pins: Pins) =>
    evaluateWave3Logic(id, [], { t: 0, props: {}, supply: 5, volts: () => 0, high: (p) => Boolean(pins[p]) }, st);
}

function extra(id: string) {
  const dev = new ExtraLogicDevice(LOGIC_MODELS[id]!) as unknown as { run(c: ProtocolContext): Record<string, LogicValue> };
  return (pins: Pins) => dev.run({ t: 0, props: {}, high: (p: string) => Boolean(pins[p]) } as unknown as ProtocolContext);
}

const AB: [number, number][] = [[0, 0], [0, 1], [1, 0], [1, 1]];

describe('gate packages', () => {
  const quads: [string, string][] = [
    ['ic_74hc00', '1110'], ['ic_cd4011', '1110'], ['ic_74hc02', '1000'], ['ic_cd4001', '1000'],
    ['ic_74hc08', '0001'], ['ic_74hc32', '0111'], ['ic_74hc86', '0110'],
  ];
  const extras: [string, string][] = [
    ['ic_74hc132', '1110'], ['ic_cd4093', '1110'], ['ic_cd4081', '0001'], ['ic_cd4071', '0111'], ['ic_cd4070', '0110'],
  ];
  for (const [list, make] of [[quads, wave3], [extras, extra]] as const) {
    for (const [id, table] of list) {
      it(id, () => {
        for (const n of [1, 2, 3, 4]) {
          const run = make(id);
          expect(AB.map(([a, b]) => run({ [`a${n}`]: a, [`b${n}`]: b })[`y${n}`]).join('')).toBe(table);
        }
      });
    }
  }
  it('inverters', () => {
    for (const id of ['ic_74hc04', 'ic_74hc14', 'ic_cd4069']) {
      expect(wave3(id)({ a1: 1 })).toMatchObject({ y1: '0', y2: '1', y6: '1' });
    }
  });
});

describe('clocked and decoder ICs', () => {
  it('74HC138 selects one active-low output only when enabled', () => {
    const run = builtin('ic_74hc138');
    for (let n = 0; n < 8; n++) {
      const out = run({ e3: 1, a0: n & 1, a1: n & 2, a2: n & 4 });
      for (let i = 0; i < 8; i++) expect(out[`y${i}`]).toBe(i === n ? '0' : '1');
    }
    expect(Object.values(run({ e3: 0 })).join('')).toBe('11111111');
    expect(Object.values(run({ e3: 1, e1: 1 })).join('')).toBe('11111111');
  });

  it('74HC595 with both clocks tied lags one pulse; Q7\' follows the shift register', () => {
    const run = builtin('ic_74hc595');
    const base = { mr: 1, ds: 1 };
    run(base);
    expect(run({ ...base, shcp: 1, stcp: 1 }).q0).toBe('0');
    run(base);
    expect(run({ ...base, shcp: 1, stcp: 1 }).q0).toBe('1');
    for (let i = 0; i < 6; i++) {
      run(base);
      run({ ...base, shcp: 1 });
    }
    expect(run(base).q7s).toBe('1');
    expect(run(base).q7).toBe('0');
  });

  it('74HC165 also clocks on CE while CP is low, and CE high blocks CP', () => {
    const run = builtin('ic_74hc165');
    run({ pl: 0, d6: 1 });
    run({ pl: 1 });
    expect(run({ pl: 1, ce: 1 }).q7).toBe('1');
    run({ pl: 0, d6: 1, ce: 1 });
    run({ pl: 1, ce: 1 });
    expect(run({ pl: 1, ce: 1, cp: 1 }).q7).toBe('0');
  });

  for (const id of ['ic_cd4017', 'ic_cd4026']) {
    it(`${id} counts on clock rise or inhibit fall`, () => {
      const chip = builtin(id);
      const run = (pins: Pins) => chip({ dei: 1, ...pins });
      const zero = run({});
      expect(run({ clk: 1, inh: 1 })).toEqual(zero);
      const one = run({ clk: 1 });
      expect(one).not.toEqual(zero);
      expect(run({ clk: 1 })).toEqual(one);
    });
  }

  it('74HC74 and CD4013 set, clear and clock', () => {
    const a = wave3('ic_74hc74');
    const idle = { pre1: 1, clr1: 1 };
    expect(a({ ...idle, pre1: 0 })).toMatchObject({ q1: '1', qn1: '0' });
    expect(a({ ...idle, clr1: 0 })).toMatchObject({ q1: '0', qn1: '1' });
    expect(a({})).toMatchObject({ q1: '1', qn1: '1' });
    a({ ...idle, d1: 1 });
    expect(a({ ...idle, d1: 1, clk1: 1 }).q1).toBe('1');
    const b = wave3('ic_cd4013');
    expect(b({ s1: 1 }).q1).toBe('1');
    expect(b({ r1: 1 }).q1).toBe('0');
  });

  it('74HC151, 74HC283 and 74HC85', () => {
    expect(wave3('ic_74hc151')({ s0: 1, s2: 1, d5: 1 })).toEqual({ y: '1', yn: '0' });
    expect(wave3('ic_74hc151')({ e: 1, d0: 1 })).toEqual({ y: '0', yn: '1' });
    expect(wave3('ic_74hc283')({ a0: 1, a3: 1, b3: 1, cin: 1 })).toEqual({ s0: '0', s1: '1', s2: '0', s3: '0', cout: '1' });
    expect(wave3('ic_74hc85')({})).toEqual({ ogt: '1', olt: '1', oeq: '0' });
    expect(wave3('ic_74hc85')({ ieq: 1 })).toEqual({ ogt: '0', olt: '0', oeq: '1' });
  });

  it('74HC139, 74HC42, 74HC148 and 74HC194', () => {
    expect(extra('ic_74hc139')({ a1_1: 1 })).toMatchObject({ ya2: '0', ya0: '1', yb0: '0' });
    expect(Object.values(extra('ic_74hc42')({ a1: 1, a3: 1 })).join('')).toBe('1111111111');
    expect(extra('ic_74hc148')({ i0: 1, i1: 1, i2: 1, i3: 1, i4: 1, i5: 1, i6: 1, i7: 1 }))
      .toEqual({ a0: '1', a1: '1', a2: '1', gs: '1', eo: '0' });
    const sr = extra('ic_74hc194');
    sr({ mr: 1, s0: 1, dsr: 1 });
    expect(sr({ mr: 1, s0: 1, dsr: 1, clk: 1 })).toEqual({ q0: '1', q1: '0', q2: '0', q3: '0' });
  });

  it('NE555 trigger, threshold and reset', () => {
    const t = (trig: number, thresh: number, reset: number, prev: boolean) =>
      stepTimer555(9, 0, trig, thresh, reset, null, prev).outHigh;
    expect(t(2, 2, 9, false)).toBe(true);
    expect(t(4, 7, 9, true)).toBe(false);
    expect(t(4, 4, 9, true)).toBe(true);
    expect(t(2, 2, 0, true)).toBe(false);
  });
});
