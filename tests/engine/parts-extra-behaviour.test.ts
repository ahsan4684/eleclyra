import { describe, expect, it } from 'vitest';
import { SUBCATEGORY_BY_ID } from '../../src/catalog/taxonomy.ts';
import { BUILTIN_DEVICE_DEFS } from '../../src/engine/builtinDevices.ts';
import { getAllWorldPins } from '../../src/engine/catalog.ts';
import { EXTRA_PARTS } from '../../src/engine/parts-extra/defs.ts';
import { ExtraLogicDevice, LOGIC_MODELS, necLevel } from '../../src/engine/parts-extra/logic.ts';
import { createEmptyProbes } from '../../src/engine/presets.ts';
import { createProtocolDevice, isProtocolDevice } from '../../src/engine/protocol/registry.ts';
import type { PlacedComponent, PropValue, WireSegment } from '../../src/engine/types.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';
import { Bench, I2cMaster } from '../helpers/busMaster.ts';

const ANALOG = ['sound_sensor', 'flame_sensor', 'rain_sensor', 'water_level', 'obstacle_ir', 'touch_ttp223', 'vibration_sw420', 'reed_module', 'l9110s', 'laser_ky008', 'vibration_motor', 'mq135_gas', 'mq7_co', 'mq3_alcohol', 'mq4_methane', 'mq5_lpg', 'mq8_h2', 'mq9_co_gas', 'water_tds', 'water_turbidity', 'temt_guva_uv', 'vibration_sw520'];

describe('extra parts: catalog integrity', () => {
  it('resolves, has behaviour, unique pins on the grid and a real taxonomy leaf', () => {
    for (const { def, leaf } of EXTRA_PARTS) {
      const id = def.deviceId;
      expect(BUILTIN_DEVICE_DEFS[id], id).toBe(def);
      expect(isProtocolDevice(id) || ANALOG.includes(id), `${id} has no behaviour`).toBe(true);
      expect(new Set(def.pins.map((p) => p.id)).size, id).toBe(def.pins.length);
      expect(new Set(def.pins.map((p) => `${p.dx},${p.dy}`)).size, id).toBe(def.pins.length);
      expect(def.pins.every((p) => p.dx % 20 === 0 && p.dy % 20 === 0), id).toBe(true);
      expect(SUBCATEGORY_BY_ID[leaf], `${id} ${leaf}`).toBeDefined();
    }
  });

  it('every logic output is a pin of the part', () => {
    for (const [id, model] of Object.entries(LOGIC_MODELS)) {
      const pins = BUILTIN_DEVICE_DEFS[id]!.pins.map((p) => p.id);
      for (const o of model.outs) expect(pins, `${id}.${o}`).toContain(o);
    }
  });
});

function chip(id: string, props: Record<string, PropValue> = {}) {
  const dev = new ExtraLogicDevice(LOGIC_MODELS[id]!);
  const levels: Record<string, number> = {};
  let t = 0;
  const step = (set: Record<string, number> = {}, dt = 1e-6) => {
    Object.assign(levels, set);
    t += dt;
    return dev.evaluate({ t, props, supply: 5, volts: () => 0, high: (p) => Boolean(levels[p]) });
  };
  const clock = (pin = 'clk') => {
    step({ [pin]: 0 });
    return step({ [pin]: 1 });
  };
  return { step, clock };
}
const nibble = (p: string, v: number, n = 4) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${p}${i}`, (v >> i) & 1]));
const value = (out: Record<string, string>, pins: string[]) => pins.reduce((v, p, i) => v + (out[p] === '1' ? 2 ** i : 0), 0);
const pinsOf = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}${i}`);

describe('extra logic chips', () => {
  it.each([
    ['ic_74hc10', ['a', 'b', 'c'], (v: number) => v !== 7],
    ['ic_74hc11', ['a', 'b', 'c'], (v: number) => v === 7],
    ['ic_74hc27', ['a', 'b', 'c'], (v: number) => v === 0],
    ['ic_74hc20', ['a', 'b', 'c', 'd'], (v: number) => v !== 15],
    ['ic_74hc21', ['a', 'b', 'c', 'd'], (v: number) => v === 15],
    ['ic_74hc132', ['a', 'b'], (v: number) => v !== 3],
    ['ic_cd4093', ['a', 'b'], (v: number) => v !== 3],
    ['ic_cd4081', ['a', 'b'], (v: number) => v === 3],
    ['ic_cd4071', ['a', 'b'], (v: number) => v !== 0],
    ['ic_cd4070', ['a', 'b'], (v: number) => v === 1 || v === 2],
    ['ic_cd4049', ['a'], (v: number) => v === 0],
    ['ic_cd4050', ['a'], (v: number) => v === 1],
  ])('%s truth table', (id, inputs, fn) => {
    const c = chip(id);
    for (let v = 0; v < 1 << inputs.length; v++) {
      const out = c.step(Object.fromEntries(inputs.map((p, i) => [`${p}1`, (v >> i) & 1])));
      expect(out.y1, `${id} ${v}`).toBe(fn(v) ? '1' : '0');
    }
  });

  it('multiplexers, decoders and the priority encoder', () => {
    expect(chip('ic_74hc157').step({ a1: 0, b1: 1, s: 1 }).y1).toBe('1');
    expect(chip('ic_74hc157').step({ a1: 1, s: 0, e: 1 }).y1).toBe('0');
    expect(chip('ic_74hc153').step({ a2: 1, s1: 1, s0: 0 }).y1).toBe('1');
    expect(chip('ic_74hc139').step({ a0_1: 1, a1_1: 1 })).toMatchObject({ ya0: '1', ya3: '0', yb0: '0' });
    expect(value(chip('ic_74hc42').step(nibble('a', 7)), pinsOf('y', 10))).toBe(1023 - 128);
    const idle = Object.fromEntries(pinsOf('i', 8).map((p) => [p, 1]));
    const enc = chip('ic_74hc148');
    expect(enc.step(idle)).toMatchObject({ gs: '1', eo: '0' });
    const out = enc.step({ i5: 0, i2: 0 });
    expect(value(out, ['a0', 'a1', 'a2'])).toBe(2); // ~5
    expect(out).toMatchObject({ gs: '0', eo: '1' });
  });

  it('tri-state buffers', () => {
    expect(chip('ic_74hc541').step({ a3: 1 }).y3).toBe('1');
    expect(chip('ic_74hc541').step({ oe2: 1 }).y3).toBe('Z');
    expect(chip('ic_74hc240').step({ aa0: 1 })).toMatchObject({ ya0: '0', ya1: '1' });
    expect(chip('ic_74hc240').step({ oe1: 1 })).toMatchObject({ ya0: 'Z', yb0: '1' });
  });

  it('74HC194 loads, shifts both ways and clears', () => {
    const c = chip('ic_74hc194');
    c.step({ mr: 1, s0: 1, s1: 1, ...nibble('d', 5), clk: 0 });
    expect(value(c.clock(), pinsOf('q', 4))).toBe(5);
    c.step({ s1: 0, dsr: 0 });
    expect(value(c.clock(), pinsOf('q', 4))).toBe(10);
    c.step({ s0: 0, s1: 1, dsl: 1 });
    expect(value(c.clock(), pinsOf('q', 4))).toBe(13);
    expect(value(c.step({ mr: 0 }), pinsOf('q', 4))).toBe(0);
  });

  it('CD4020 / CD4024 count falling edges', () => {
    for (const id of ['ic_cd4020', 'ic_cd4024']) {
      const c = chip(id);
      let out = c.step({ clk: 0 });
      for (let i = 0; i < 24; i++) {
        c.step({ clk: 1 });
        out = c.step({ clk: 0 });
      }
      expect([out.q4, out.q5, out.q6], id).toEqual(['1', '1', '0']);
      expect(c.step({ rst: 1 }).q4).toBe('0');
    }
  });

  it('CD4060 counts an external clock on RS and can run from a crystal frequency', () => {
    const c = chip('ic_cd4060');
    let out = c.step({ rs: 0 });
    for (let i = 0; i < 24; i++) {
      c.step({ rs: 1 });
      out = c.step({ rs: 0 });
    }
    expect([out.q4, out.q5, out.q6, out.rtc, out.ctc]).toEqual(['1', '1', '0', '1', '0']);
    expect(c.step({ rst: 1 }).q4).toBe('0');

    const x = chip('ic_cd4060', { crystalHz: 32768 });
    x.step();
    expect(x.step({}, 0.26).q14).toBe('1'); // 32768 Hz / 2^14 = 2 Hz
    expect(x.step({}, 0.26).q14).toBe('0');
  });

  it('CD4060 oscillates with its datasheet R/C network and counts', () => {
    const part = (id: string, type: PlacedComponent['type'], x: number, props: Record<string, PropValue> = {}): PlacedComponent =>
      ({ id, type, label: id, x, y: 0, rotation: 0, props });
    const components = [
      part('v', 'dc_source', 0, { voltage: 5 }),
      part('g', 'ground', 1000),
      part('u', 'comparator', 2000, { deviceId: 'ic_cd4060', vdd: 5 }),
      part('rt', 'resistor', 3000, { resistance: 100e3 }),
      part('rs', 'resistor', 4000, { resistance: 1e6 }),
      part('c', 'capacitor', 5000, { capacitance: 100e-9 }),
    ];
    const nets = ['v:pos u:vcc', 'v:neg g:gnd u:gnd u:rst', 'u:ctc c:a', 'u:rtc rt:a', 'u:rs rs:a', 'c:b rt:b rs:b'];
    const wires: WireSegment[] = nets.flatMap((net, n) =>
      net.split(' ').map((end, i) => {
        const [id, pin] = end.split(':') as [string, string];
        const p = getAllWorldPins(components.find((c) => c.id === id)!).find((q) => q.pinId === pin)!;
        return { id: `w${n}_${i}`, points: [{ x: p.x, y: p.y }, { x: 9000 + n * 2000, y: 30000 + n * 7000 }] };
      }),
    );
    const kernel = new SimulationKernel({ version: 1, name: 'x', components, wires, probes: createEmptyProbes() });
    let prev = false;
    let rises = 0;
    for (let i = 0; i < 1000; i++) {
      const snap = kernel.advance(0.001, 25, 2000);
      const high = (snap.nodeVoltages[snap.netlist.pinToNode['u:q4']!] ?? 0) > 2.5;
      if (high && !prev) rises++;
      prev = high;
    }
    // about 1 / (2.2 RT CT) = 45 Hz, so Q4 (divide by 16) rises 2 to 4 times in one second
    expect(rises).toBeGreaterThanOrEqual(2);
    expect(rises).toBeLessThanOrEqual(4);
  });

  it('IR receiver emits a decodable NEC frame when a key is pressed', () => {
    const c = chip('ir_remote_rx', { button: '5', pressed: true });
    expect(c.step().out).toBe('0'); // leader mark
    expect(c.step({}, 0.01).out).toBe('1'); // leader space
    // decode the waveform by the distance between falling edges
    const falls: number[] = [];
    let prev = 1;
    for (let us = 0; us < 80_000; us += 25) {
      const v = necLevel(us, 0, 0x1c);
      if (prev === 1 && v === 0) falls.push(us);
      prev = v;
    }
    const bits = falls.slice(2).map((f, i) => (f - falls[i + 1]! > 1700 ? 1 : 0));
    const byte = (k: number) => bits.slice(k * 8, k * 8 + 8).reduce<number>((v, b, i) => v | (b << i), 0);
    expect(bits.length).toBe(32);
    expect([byte(0), byte(1), byte(2), byte(3)]).toEqual([0x00, 0xff, 0x1c, 0xe3]);
  });
});

function i2c(id: string, props: Record<string, PropValue> = {}) {
  const bus = new Bench();
  const dev = createProtocolDevice(id, 's')!;
  const attached = bus.attach(dev, { scl: 'scl', sda: 'sda' }, { props, supply: 3.3 });
  return { bus, attached, m: new I2cMaster(bus) };
}

describe('extra I2C modules', () => {
  it('ADXL345 reports id and acceleration once measuring', () => {
    const { m } = i2c('adxl345', { accelX: 0.5, accelZ: -1 });
    expect(m.readRegs(0x53, 0x00, 1)).toEqual([0xe5]);
    expect(m.readRegs(0x53, 0x32, 2)).toEqual([0, 0]);
    m.write(0x53, [0x2d, 0x08]);
    const d = m.readRegs(0x53, 0x32, 6)!;
    const s16 = (i: number) => (((d[i]! | (d[i + 1]! << 8)) << 16) >> 16);
    expect([s16(0), s16(2), s16(4)]).toEqual([128, 0, -256]);
  });

  it('DS1307 keeps and accepts BCD time', () => {
    const { m, bus } = i2c('ds1307', { rtcStart: '2025-03-04T05:06:07Z' });
    expect(m.readRegs(0x68, 0, 3)).toEqual([0x07, 0x06, 0x05]);
    m.write(0x68, [0, 0x58, 0x59, 0x23]);
    bus.idle(3);
    expect(m.readRegs(0x68, 0, 3)).toEqual([0x01, 0x00, 0x00]);
    m.write(0x68, [8, 0xab]);
    expect(m.readRegs(0x68, 8, 1)).toEqual([0xab]);
  });

  it('AHT20 converts humidity and temperature', () => {
    const { m, bus } = i2c('aht20', { tempC: 30, humidityPct: 60 });
    m.write(0x38, [0xac, 0x33, 0x00]);
    expect(m.readRegs(0x38, null, 1)![0]! & 0x80).toBe(0x80);
    bus.idle(0.1);
    const d = m.readRegs(0x38, null, 7)!;
    expect(d[0]! & 0x80).toBe(0);
    const h = (d[1]! << 12) | (d[2]! << 4) | (d[3]! >> 4);
    const t = ((d[3]! & 0xf) << 16) | (d[4]! << 8) | d[5]!;
    expect((h / 0x100000) * 100).toBeCloseTo(60, 1);
    expect((t / 0x100000) * 200 - 50).toBeCloseTo(30, 1);
  });

  it('MLX90614 returns object and ambient temperature', () => {
    const { m } = i2c('mlx90614', { tempC: 20, objectTempC: 100 });
    const read = (reg: number) => {
      const d = m.readRegs(0x5a, reg, 3)!;
      return (d[0]! | (d[1]! << 8)) * 0.02 - 273.15;
    };
    expect(read(0x07)).toBeCloseTo(100, 1);
    expect(read(0x06)).toBeCloseTo(20, 1);
  });

  it('PCA9685 produces the programmed duty cycle', () => {
    const { m, bus, attached } = i2c('pca9685');
    m.write(0x40, [0x00, 0x20]); // wake, auto-increment
    m.write(0x40, [0x06, 0, 0, 0x00, 0x04]); // channel 0: on 0, off 1024 of 4096
    let high = 0;
    for (let i = 0; i < 1000; i++) {
      bus.step();
      if (attached.drive.pwm0 === '1') high++;
    }
    expect(high / 1000).toBeGreaterThan(0.2);
    expect(high / 1000).toBeLessThan(0.3);
    expect(attached.drive.pwm1).toBe('0');
  });

  it('TCS34725 reports the colour of the light', () => {
    const { m } = i2c('tcs34725', { red: 200, green: 50, blue: 10 });
    expect(m.readRegs(0x29, 0x80 | 0x12, 1)).toEqual([0x44]);
    m.write(0x29, [0x80, 0x03]);
    m.write(0x29, [0x81, 0x00]);
    const d = m.readRegs(0x29, 0xa0 | 0x14, 8)!;
    const word = (i: number) => d[i]! | (d[i + 1]! << 8);
    expect(word(2)).toBeGreaterThan(word(4));
    expect(word(4)).toBeGreaterThan(word(6));
    expect(word(0)).toBeGreaterThan(word(2));
  });
});

/** One part powered from 5 V, optionally with inputs tied to the rail; returns pin voltages */
function volts(id: string, props: Record<string, PropValue>, high: string[] = []) {
  const def = BUILTIN_DEVICE_DEFS[id]!;
  const make = (cid: string, type: PlacedComponent['type'], x: number, p: Record<string, PropValue>): PlacedComponent => ({ id: cid, type, label: cid, x, y: 0, rotation: 0, props: p });
  const components = [make('u', def.type, 0, { ...def.defaultProps, ...props }), make('v', 'dc_source', 1000, { voltage: 5 }), make('g', 'ground', 2000, {})];
  const at = (cid: string, pin: string) => getAllWorldPins(components.find((c) => c.id === cid)!).find((w) => w.pinId === pin)!;
  const wires: WireSegment[] = [];
  const join = (cid: string, pin: string, hub: { x: number; y: number }) => {
    const p = at(cid, pin);
    wires.push({ id: `w${wires.length}`, points: [{ x: p.x, y: p.y }, hub] });
  };
  join('v', 'pos', { x: -4000, y: 30000 });
  join('u', 'vcc', { x: -4000, y: 30000 });
  for (const pin of high) join('u', pin, { x: -4000, y: 30000 });
  for (const [cid, pin] of [['v', 'neg'], ['u', 'gnd'], ['g', 'gnd']] as const) join(cid, pin, { x: -9000, y: 34000 });
  const kernel = new SimulationKernel({ version: 1, name: 'x', components, wires, probes: createEmptyProbes() });
  let snap = kernel.getSnapshot();
  for (let i = 0; i < 4; i++) snap = kernel.advance(0.001, 25, 2000);
  expect(snap.converged).toBe(true);
  // unconnected outputs still have their own node
  return (pin: string) => snap.nodeVoltages[snap.netlist.pinToNode[`u:${pin}`]!] ?? 0;
}

describe('extra sensor and driver modules', () => {
  it('analog modules follow their inputs', () => {
    expect(volts('sound_sensor', { levelPct: 80 })('do')).toBeGreaterThan(4);
    expect(volts('sound_sensor', { levelPct: 10 })('do')).toBeLessThan(0.5);
    expect(volts('flame_sensor', { levelPct: 90 })('do')).toBeLessThan(0.5);
    expect(volts('flame_sensor', { levelPct: 0 })('ao')).toBeCloseTo(5, 0);
    expect(volts('rain_sensor', { levelPct: 80 })('ao')).toBeLessThan(2);
    expect(volts('water_level', { levelPct: 100 })('s')).toBeCloseTo(4.25, 0);
  });

  it('digital-output modules', () => {
    expect(volts('obstacle_ir', { distanceCm: 5 })('out')).toBeLessThan(0.5);
    expect(volts('obstacle_ir', { distanceCm: 40 })('out')).toBeGreaterThan(4);
    for (const [id, key] of [['touch_ttp223', 'touched'], ['vibration_sw420', 'vibration']] as const) {
      expect(volts(id, { [key]: true })('out'), id).toBeGreaterThan(4);
      expect(volts(id, { [key]: false })('out'), id).toBeLessThan(0.5);
    }
    expect(volts('reed_module', { magnet: true })('out')).toBeLessThan(0.5);
  });

  it('L9110S drives forward and stops on equal inputs', () => {
    const fwd = volts('l9110s', {}, ['aia']);
    expect(fwd('oa1') - fwd('oa2')).toBeGreaterThan(3.5);
    const stop = volts('l9110s', {}, ['aia', 'aib']);
    expect(Math.abs(stop('oa1') - stop('oa2'))).toBeLessThan(0.1);
  });
});

describe('extra parts: gas, water, UV and tilt modules', () => {
  it('MQ-3/4/5/8/9 raise AO with the gas level and pull DO low past the threshold', () => {
    for (const id of ['mq3_alcohol', 'mq4_methane', 'mq5_lpg', 'mq8_h2', 'mq9_co_gas']) {
      const clean = volts(id, { levelPct: 3 });
      const gas = volts(id, { levelPct: 80 });
      expect(gas('ao'), id).toBeGreaterThan(clean('ao') + 2);
      expect(clean('do'), id).toBeGreaterThan(4);
      expect(gas('do'), id).toBeLessThan(0.5);
    }
  });

  it('analog water and UV sensors follow their calibration', () => {
    expect(volts('water_tds', { ppm: 0 })('ao')).toBeLessThan(0.05);
    expect(volts('water_tds', { ppm: 1000 })('ao')).toBeGreaterThan(2.1);
    expect(volts('water_turbidity', { ntu: 0 })('ao')).toBeCloseTo(4.1, 1);
    expect(volts('water_turbidity', { ntu: 3000 })('ao')).toBeCloseTo(1.1, 1);
    expect(volts('temt_guva_uv', { uvIndex: 5 })('out')).toBeCloseTo(0.5, 2);
    expect(volts('vibration_sw520', { tilted: true })('out')).toBeGreaterThan(4);
    expect(volts('vibration_sw520', { tilted: false })('out')).toBeLessThan(0.5);
  });

  it('YF-S201 pulses at 7.5 Hz per litre per minute', () => {
    const count = (flowLpm: number) => {
      const c = chip('water_flow', { flowLpm });
      let prev = '0';
      let rises = 0;
      for (let i = 0; i < 1000; i++) {
        const out = c.step({}, 0.001).out!;
        if (out === '1' && prev === '0') rises++;
        prev = out;
      }
      return rises;
    };
    expect(count(0)).toBe(0);
    expect(Math.abs(count(10) - 75)).toBeLessThanOrEqual(1);
  });
});
