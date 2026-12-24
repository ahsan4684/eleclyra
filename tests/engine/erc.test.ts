import { describe, expect, it } from 'vitest';
import { stackComponents, routeNets, type NetSpec } from '../../src/engine/autoWire.ts';
import { PRESET_CIRCUITS } from '../../src/engine/presets.ts';
import { LESSONS } from '../../src/lessons/index.ts';
import { buildLessonDocument } from '../../src/lessons/layout.ts';
import type { CircuitDocument, ComponentType, PlacedComponent, PropValue } from '../../src/engine/types.ts';
import { runErc, type ErcRule } from '../../src/erc/index.ts';

const part = (id: string, type: ComponentType, props: Record<string, PropValue> = {}): PlacedComponent => ({
  id, type, label: id, x: 0, y: 0, rotation: 0, props,
});
const dev = (id: string, deviceId: string, props: Record<string, PropValue> = {}) => part(id, 'comparator', { deviceId, ...props });

/** `nets` are lists of "partId.pinId" */
function circuit(components: PlacedComponent[], nets: string[][]): CircuitDocument {
  const specs: NetSpec[] = nets.map((pins, i) => ({ name: `n${i}`, pins: pins.map((p) => p.split('.') as [string, string]) }));
  stackComponents(components, 400, 60, 120, 1, specs.length);
  return { version: 1, name: 't', components, wires: routeNets(components, specs), probes: [] };
}
const rules = (doc: CircuitDocument): ErcRule[] => runErc(doc).filter((p) => p.severity !== 'info').map((p) => p.rule);

const v = (id: string, voltage = 5) => part(id, 'dc_source', { voltage });
const gnd = () => part('g', 'ground');
const res = (id: string, resistance = 330) => part(id, 'resistor', { resistance });

describe('ERC on the demo circuits', () => {
  it.each(PRESET_CIRCUITS.map((p) => [p.id, p] as const))('%s has no errors or warnings', (_id, preset) => {
    const found = runErc(preset.document).filter((p) => p.severity !== 'info');
    expect(found.map((p) => `${p.severity} ${p.rule}: ${p.message}`)).toEqual([]);
  });
});

describe('ERC rules', () => {
  it('accepts an LED with a resistor and reports nothing', () => {
    const doc = circuit(
      [v('v'), res('r'), part('d', 'led', { color: 'red' }), gnd()],
      [['v.pos', 'r.a'], ['r.b', 'd.a'], ['d.k', 'v.neg', 'g.gnd']],
    );
    expect(runErc(doc)).toEqual([]);
  });

  it('flags an LED without a resistor, and a backwards LED', () => {
    const bare = circuit([v('v'), part('d', 'led', { color: 'red' }), gnd()], [['v.pos', 'd.a'], ['d.k', 'v.neg', 'g.gnd']]);
    expect(rules(bare)).toContain('led-no-resistor');
    const back = circuit(
      [v('v'), res('r'), part('d', 'led'), gnd()],
      [['v.pos', 'r.a'], ['r.b', 'd.k'], ['d.a', 'v.neg', 'g.gnd']],
    );
    expect(rules(back)).toEqual(['led-reversed']);
  });

  it('flags an LED straight on a board pin', () => {
    const doc = circuit([part('u', 'mcu_avr'), part('d', 'led', { color: 'red' })], [['u.d13', 'd.a'], ['d.k', 'u.gnd']]);
    expect(rules(doc)).toEqual(['led-no-resistor']);
  });

  it('flags shorted and fighting sources', () => {
    const short = circuit([v('v'), gnd()], [['v.pos', 'v.neg', 'g.gnd']]);
    expect(rules(short)).toContain('source-short');
    const switched = circuit(
      [v('v'), part('s', 'switch_spst', { closed: true }), gnd()],
      [['v.pos', 's.a'], ['s.b', 'v.neg', 'g.gnd']],
    );
    expect(rules(switched)).toEqual(['source-short']);
    const fight = circuit([v('a', 5), v('b', 9), gnd()], [['a.pos', 'b.pos'], ['a.neg', 'b.neg', 'g.gnd']]);
    expect(rules(fight)).toEqual(['source-conflict']);
    const rails = circuit([part('u', 'mcu_avr')], [['u.5v', 'u.3v3']]);
    expect(rules(rails)).toContain('source-conflict');
  });

  it('flags a missing ground', () => {
    const doc = circuit([v('v'), res('r')], [['v.pos', 'r.a'], ['r.b', 'v.neg']]);
    expect(rules(doc)).toEqual(['no-ground']);
  });

  it('flags one-ended parts', () => {
    const doc = circuit([v('v'), res('r'), gnd()], [['v.pos', 'r.a'], ['v.neg', 'g.gnd']]);
    expect(rules(doc)).toEqual(['open-pin']);
  });

  it('flags unpowered and wrongly powered chips', () => {
    const chip = () => dev('u', 'ic_74hc00', { vdd: 5 });
    const open = circuit([v('v'), chip(), gnd()], [['v.pos', 'u.a1', 'u.b1'], ['v.neg', 'g.gnd', 'u.gnd']]);
    expect(rules(open)).toContain('unpowered');
    const over = circuit([v('v', 12), chip(), gnd()], [['v.pos', 'u.vcc', 'u.a1', 'u.b1'], ['v.neg', 'g.gnd', 'u.gnd']]);
    expect(rules(over)).toEqual(['supply-voltage']);
    const radio = circuit([part('m', 'mcu_avr'), dev('rf', 'rf_nrf24')], [['m.5v', 'rf.vcc'], ['m.gnd', 'rf.gnd']]);
    expect(rules(radio)).toEqual(['supply-voltage']);
    // fed through a resistor or a switch is not "unpowered"
    const fed = circuit(
      [v('v'), res('r', 10), dev('u', 'ic_74hc00'), gnd()],
      [['v.pos', 'r.a'], ['r.b', 'u.vcc'], ['v.neg', 'g.gnd', 'u.gnd']],
    );
    expect(rules(fed)).toEqual([]);
  });

  it('flags outputs driving each other or a rail', () => {
    const two = circuit([part('a', 'logic_in'), part('b', 'clock')], [['a.out', 'b.out']]);
    expect(rules(two)).toEqual(['output-conflict']);
    const rail = circuit([part('a', 'logic_in'), gnd()], [['a.out', 'g.gnd']]);
    expect(rules(rail)).toEqual(['output-conflict']);
  });

  it('flags floating logic inputs, including behind an open button', () => {
    const open = circuit(
      [part('a', 'logic_in'), part('n', 'gate_and'), part('p', 'logic_probe')],
      [['a.out', 'n.a'], ['n.y', 'p.in']],
    );
    expect(rules(open)).toEqual(['floating-input']);
    const nets = [['v.pos', 'b.a'], ['b.b', 'n.a'], ['n.y', 'p.in'], ['v.neg', 'g.gnd']];
    const button = () => [v('v'), part('b', 'pushbutton'), part('n', 'gate_not'), part('p', 'logic_probe'), gnd()];
    expect(rules(circuit(button(), nets))).toEqual(['floating-input']);
    const pulled = circuit([...button(), res('r', 10000)], [...nets, ['r.a', 'n.a'], ['r.b', 'g.gnd']]);
    expect(rules(pulled)).toEqual([]);
  });

  it('checks polarised capacitors', () => {
    const cap = (props: Record<string, PropValue>) =>
      circuit(
        [v('v', 12), part('c', 'capacitor', { capacitance: 1e-5, ...props }), gnd()],
        [['v.pos', 'c.b'], ['c.a', 'v.neg', 'g.gnd']],
      );
    expect(rules(cap({ capType: 'electrolytic' }))).toEqual(['cap-reversed']);
    expect(rules(cap({}))).toEqual([]);
    expect(rules(cap({ ratedVoltage: 6 }))).toEqual(['cap-voltage']);
  });

  it('flags I2C without pull-ups and duplicate addresses', () => {
    const bus = (second: PlacedComponent, pullups: boolean) =>
      circuit(
        [
          part('m', 'mcu_avr'),
          dev('rtc', 'ds3231', { onboardPullup: false }),
          second,
          ...(pullups ? [res('r1', 4700), res('r2', 4700)] : []),
        ],
        [
          ['m.a4', 'rtc.sda', `${second.id}.sda`, ...(pullups ? ['r1.a'] : [])],
          ['m.a5', 'rtc.scl', `${second.id}.scl`, ...(pullups ? ['r2.a'] : [])],
          ['m.3v3', 'rtc.vcc', `${second.id}.vcc`, ...(pullups ? ['r1.b', 'r2.b'] : [])],
          ['m.gnd', 'rtc.gnd', `${second.id}.gnd`],
        ],
      );
    const imu = dev('imu', 'mpu6050', { onboardPullup: false });
    expect(rules(bus(imu, false))).toContain('i2c-pullup');
    // MPU6050 with AD0 unwired answers at 0x68, the same as the DS3231
    expect(rules(bus(dev('imu', 'mpu6050', { onboardPullup: false }), true))).toEqual(['i2c-address']);
  });

  it('reports a freshly placed part only as a hint', () => {
    const doc = circuit([res('r')], []);
    expect(runErc(doc).map((p) => [p.rule, p.severity])).toEqual([['not-wired', 'info']]);
  });
});

describe('ERC coil and board pin rules', () => {
  const sw = (extra: PlacedComponent[], extraNets: string[][]) =>
    circuit(
      [v('v'), part('k', 'dc_motor', { resistance: 50 }), part('q', 'nmos'), part('b', 'logic_in'), gnd(), ...extra],
      [['v.pos', 'k.pos', ...(extraNets[0] ?? [])], ['k.neg', 'q.d', ...(extraNets[1] ?? [])], ['b.out', 'q.g'], ['q.s', 'v.neg', 'g.gnd']],
    );

  it('wants a flyback diode the right way round', () => {
    expect(rules(sw([], []))).toEqual(['flyback-missing']);
    expect(rules(sw([part('d', 'diode')], [['d.k'], ['d.a']]))).toEqual([]);
    expect(rules(sw([part('d', 'diode')], [['d.a'], ['d.k']]))).toContain('flyback-reversed');
  });

  it('flags too much pin current and too high a pin voltage', () => {
    const load = (ohms: number) => circuit([part('u', 'mcu_avr'), res('r', ohms)], [['u.d13', 'r.a'], ['r.b', 'u.gnd']]);
    expect(rules(load(47))).toEqual(['pin-current']);
    expect(rules(load(330))).toEqual([]);
    const hot = circuit([v('v', 12), part('u', 'mcu_avr')], [['v.pos', 'u.d2'], ['v.neg', 'u.gnd']]);
    expect(rules(hot)).toContain('pin-voltage');
  });
});

describe('ERC raises no false alarms on the lessons', () => {
  const docs: Array<[string, CircuitDocument]> = [
    ...LESSONS.map((l) => [l.id, buildLessonDocument(l)] as [string, CircuitDocument]),
  ];
  it.each(docs)('%s', (_id, doc) => {
    expect(runErc(doc).filter((p) => p.severity !== 'info').map((p) => `${p.rule}: ${p.message}`)).toEqual([]);
  });
});
