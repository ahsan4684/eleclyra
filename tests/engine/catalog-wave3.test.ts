import { describe, expect, it } from 'vitest';
import { EXTRA_NAMED_PARTS } from '../../src/catalog/namedPartsExtra.ts';
import { getAllCatalogParts } from '../../src/catalog/parametricGenerator.ts';
import { SUBCATEGORY_BY_ID } from '../../src/catalog/taxonomy.ts';
import { BUILTIN_DEVICE_DEFS } from '../../src/engine/builtinDevices.ts';
import { getAllWorldPins } from '../../src/engine/catalog.ts';
import { WAVE3_ANALOG_IDS } from '../../src/engine/models/wave3Analog.ts';
import { createLogicState, evaluateWave3Logic, isWave3Logic, WAVE3_LOGIC_IDS } from '../../src/engine/models/wave3Digital.ts';
import { createEmptyProbes } from '../../src/engine/presets.ts';
import { At24Device } from '../../src/engine/protocol/devices/i2cDevices.ts';
import { crc8Sensirion, Hx711Device, Mcp23017Device, Mcp4921Device, Mcp9808Device, Pcf8591Device, Sht31Device, SpiMemoryDevice, Tmp102Device } from '../../src/engine/protocol/devices/wave3Bus.ts';
import { createProtocolDevice, isProtocolDevice } from '../../src/engine/protocol/registry.ts';
import type { ComponentType, PlacedComponent, PropValue, WireSegment } from '../../src/engine/types.ts';
import { WAVE3_DEVICE_DEFS } from '../../src/engine/wave3Devices.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';
import { resolveModelKind } from '../../src/view3d/helpers.ts';
import { Bench, I2cMaster, SpiMaster } from '../helpers/busMaster.ts';

// ---------------------------------------------------------------------------------------------
// Catalog integrity
// ---------------------------------------------------------------------------------------------
describe('wave 3 catalog integrity', () => {
  it('every new device has behaviour (logic, bus target or analog model) and an orderable part', () => {
    const analog = new Set(WAVE3_ANALOG_IDS);
    const named = new Set(EXTRA_NAMED_PARTS.map((p) => p.props.deviceId));
    for (const d of WAVE3_DEVICE_DEFS) {
      expect(isWave3Logic(d.deviceId) || isProtocolDevice(d.deviceId) || analog.has(d.deviceId), `${d.deviceId} has no behaviour`).toBe(true);
      expect(named.has(d.deviceId), `${d.deviceId} has no named part`).toBe(true);
      expect(new Set(d.pins.map((p) => p.id)).size, `${d.deviceId} pin ids`).toBe(d.pins.length);
      expect(new Set(d.pins.map((p) => `${p.dx},${p.dy}`)).size, `${d.deviceId} pin positions`).toBe(d.pins.length);
      if (isProtocolDevice(d.deviceId)) expect(createProtocolDevice(d.deviceId, 's')).not.toBeNull();
    }
    for (const id of [...WAVE3_LOGIC_IDS, ...analog]) expect(BUILTIN_DEVICE_DEFS[id], id).toBeDefined();
  });

  it('every part sits in a real leaf, every referenced deviceId exists, and ids stay unique', () => {
    const ids = new Set<string>();
    for (const p of getAllCatalogParts()) {
      expect(ids.has(p.id), p.id).toBe(false);
      ids.add(p.id);
    }
    for (const p of EXTRA_NAMED_PARTS) {
      expect(SUBCATEGORY_BY_ID[p.subcategoryId], `${p.mpn} ${p.subcategoryId}`).toBeDefined();
      if (p.props.deviceId) expect(BUILTIN_DEVICE_DEFS[String(p.props.deviceId)], p.mpn).toBeDefined();
    }
  });

  it('gets a sensible 3D body: chips, TO-92 and breakout modules', () => {
    const kind = (id: string) => {
      const d = BUILTIN_DEVICE_DEFS[id]!;
      const comp: PlacedComponent = { id: 'c', type: d.type, label: id, x: 0, y: 0, rotation: 0, props: { ...d.defaultProps } };
      return resolveModelKind(comp, d);
    };
    for (const id of ['ic_74hc74', 'ic_cd4051', 'ic_uln2003', 'w25q32', 'eep25lc256', 'mcp23017', 'mcp4921']) expect(kind(id), id).toBe('ic');
    for (const id of ['tp4056', 'hx711', 'tb6612', 'relay_mod', 'sht31']) expect(kind(id), id).toBe('sensor_module');
    expect(kind('ic_tl431')).toBe('to92');
  });

  it('parts that used a one-gate stand-in now run the real package', () => {
    const dev = (mpn: string) => EXTRA_NAMED_PARTS.find((p) => p.mpn === mpn)?.props.deviceId;
    expect([dev('74HC74'), dev('74HC161'), dev('CD4013BE'), dev('CD4052BE')]).toEqual(['ic_74hc74', 'ic_74hc161', 'ic_cd4013', 'ic_cd4052']);
  });
});

// ---------------------------------------------------------------------------------------------
// Logic truth tables
// ---------------------------------------------------------------------------------------------
function logic(deviceId: string, props: Record<string, PropValue> = {}) {
  const st = createLogicState();
  const levels: Record<string, boolean> = {};
  // unwired active-low controls are pulled up, as on the schematic
  for (const p of ['pre1', 'clr1', 'pre2', 'clr2', 'clr', 'load', 'enp', 'ent', 'mr', 'lt', 'bi', 'rbi', 'cd1', 'cd2']) levels[p] = true;
  if (deviceId === 'ic_cd4538') levels.b1 = true;
  let t = 0;
  let supply = 5;
  const step = (set: Record<string, boolean | number> = {}, dt = 1e-6, vcc = supply) => {
    supply = vcc;
    for (const [k, v] of Object.entries(set)) levels[k] = Boolean(v);
    t += dt;
    return evaluateWave3Logic(deviceId, ['q0'], { t, props, supply, volts: () => 0, high: (p) => levels[p] ?? false }, st);
  };
  const clock = (pin = 'clk') => {
    step({ [pin]: 0 });
    return step({ [pin]: 1 });
  };
  return { step, clock };
}
const value = (out: Record<string, string>, pins: string[]) => pins.reduce((v, p, i) => v + (out[p] === '1' ? 2 ** i : 0), 0);
const nibble = (prefix: string, v: number, n = 4) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${prefix}${i}`, (v >> i) & 1]));
const Q = ['q0', 'q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7'];
const segments = (out: Record<string, string>, lit = '1') => ['a', 'b', 'c', 'd', 'e', 'f', 'g'].filter((s) => out[s] === lit).join('');

describe('wave 3 logic', () => {
  it('74HC74: edge capture, asynchronous preset/clear, both-asserted state', () => {
    const d = logic('ic_74hc74');
    d.step({ d1: 1, clk1: 0 });
    expect(d.step({ clk1: 1 }).q1).toBe('1');
    expect(d.step({ d1: 0 }).q1).toBe('1');
    expect(d.step({ clr1: 0 }).q1).toBe('0');
    expect(d.step({ clr1: 1, pre1: 0 }).q1).toBe('1');
    expect(d.step({ clr1: 0 })).toMatchObject({ q1: '1', qn1: '1' });
  });

  it('74HC161 loads synchronously, counts and carries; 163 clears only on the clock', () => {
    const c = logic('ic_74hc161');
    c.step({ ...nibble('d', 13), load: 0, clk: 0 });
    expect(value(c.step({ clk: 1 }), Q.slice(0, 4))).toBe(13);
    c.step({ load: 1 });
    c.clock();
    const at15 = c.clock();
    expect([value(at15, Q.slice(0, 4)), at15.rco]).toEqual([15, '1']);
    expect(value(c.clock(), Q.slice(0, 4))).toBe(0);
    c.clock();
    expect(value(c.step({ clr: 0 }), Q.slice(0, 4))).toBe(0);
    const s = logic('ic_74hc163');
    s.step({ clk: 0 });
    s.clock();
    expect(value(s.step({ clr: 0 }), Q.slice(0, 4))).toBe(1);
    expect(value(s.clock(), Q.slice(0, 4))).toBe(0);
  });

  it('74HC283 adds and 74HC85 compares, including the cascade inputs', () => {
    const add = logic('ic_74hc283').step({ ...nibble('a', 9), ...nibble('b', 8), cin: 1 });
    expect([value(add, ['s0', 's1', 's2', 's3']), add.cout]).toEqual([2, '1']);
    const cmp = logic('ic_74hc85');
    expect(cmp.step({ ...nibble('a', 7), ...nibble('b', 5), ieq: 1 })).toEqual({ ogt: '1', olt: '0', oeq: '0' });
    expect(cmp.step(nibble('b', 7))).toEqual({ ogt: '0', olt: '0', oeq: '1' });
    expect(cmp.step({ ieq: 0, ilt: 1 })).toEqual({ ogt: '0', olt: '1', oeq: '0' });
  });

  it('CD4511 decodes, latches and blanks; 74LS47 sinks active-low segments', () => {
    const d = logic('ic_cd4511');
    expect(segments(d.step({ ...nibble('d', 4), le: 0 }))).toBe('bcfg');
    d.step({ le: 1 });
    expect(segments(d.step(nibble('d', 8)))).toBe('bcfg');
    expect(segments(d.step({ le: 0, ...nibble('d', 12) }))).toBe('');
    expect(segments(d.step({ lt: 0 }))).toBe('abcdefg');
    expect(segments(logic('ic_74ls47').step(nibble('d', 1)), '0')).toBe('bc');
  });

  it('CD4094 strobes the shifted byte to its outputs; TPIC6B595 sinks the latched ones', () => {
    const s = logic('ic_cd4094');
    s.step({ oe: 1, str: 0, clk: 0 });
    let out = {} as Record<string, string>;
    for (const bit of [1, 0, 1, 1, 0, 0, 1, 0]) {
      s.step({ d: bit, clk: 0 });
      out = s.step({ clk: 1 });
    }
    expect(value(out, Q)).toBe(0);
    expect(value(s.step({ str: 1 }), Q)).toBe(0b10110010);
    expect(s.step({ oe: 0 }).q1).toBe('Z');
    const p = logic('ic_tpic6b595');
    p.step({ srclr: 1, srck: 0, rck: 0, g: 0, ser: 1 });
    p.clock('srck');
    expect(p.clock('rck')).toMatchObject({ q0: '0', q1: 'Z' });
  });

  it('CD4538 produces an R x C pulse', () => {
    const m = logic('ic_cd4538', { rExt: 100_000, cExt: 1e-6 });
    m.step({ a1: 0 });
    expect(m.step({ a1: 1 }).q1).toBe('1');
    expect(m.step({}, 0.09).q1).toBe('1');
    expect(m.step({}, 0.02).q1).toBe('0');
  });

  it('supervisor holds reset through the delay; watchdog fires without kicks', () => {
    const s = logic('ic_supervisor', { vth: 4.63, delayMs: 200 });
    expect(s.step().rst).toBe('0');
    expect(s.step({}, 0.25).rst).toBe('1');
    expect(s.step({}, 0.01, 4.4).rst).toBe('0');
    expect(s.step({}, 0.01, 5).rst).toBe('0');
    expect(s.step({}, 0.25).rst).toBe('1');
    const w = logic('ic_watchdog', { vth: 4.5, delayMs: 100, timeoutMs: 500 });
    w.step();
    expect(w.step({}, 0.2).rst).toBe('1');
    expect(w.step({ wdi: 1 }, 0.4).rst).toBe('1');
    expect(w.step({ wdi: 0 }, 0.4).rst).toBe('1');
    expect(w.step({}, 0.6).rst).toBe('0');
    expect(w.step({}, 0.15).rst).toBe('1');
  });
});

// ---------------------------------------------------------------------------------------------
// End to end through the netlist, digital engine and MNA solver
// ---------------------------------------------------------------------------------------------
type Part = [id: string, kind: string, props?: Record<string, PropValue>];

/** Builds a circuit from nets of `comp:pin` names; `0` is the ground net. */
function rig(parts: Part[], nets: string[][]) {
  const components: PlacedComponent[] = [...parts, ['g', 'ground'] as Part].map(([id, kind, props], i) => {
    const def = BUILTIN_DEVICE_DEFS[kind];
    return {
      id,
      type: (def?.type ?? kind) as ComponentType,
      label: id,
      x: i * 1000,
      y: (i * i * 1380) % 7900,
      rotation: 0,
      props: { ...def?.defaultProps, ...props },
    };
  });
  const at = (ref: string) => {
    const [id, pin] = ref.split(':') as [string, string];
    const p = getAllWorldPins(components.find((c) => c.id === id)!).find((w) => w.pinId === pin);
    expect(p, ref).toBeDefined();
    return { x: p!.x, y: p!.y };
  };
  const wires: WireSegment[] = nets.flatMap((net, n) => {
    const refs = net.flatMap((r) => (r === '0' ? ['g:gnd'] : [r]));
    const hub = { x: -4000 - 913 * n * n - 177 * n, y: 30000 + 1999 * n };
    return refs.map((r, k) => ({ id: `w${n}_${k}`, points: [at(r), hub] }));
  });
  const doc = { version: 1 as const, name: 'wave3', components, wires, probes: createEmptyProbes() };
  const kernel = new SimulationKernel(doc);
  let snap = kernel.getSnapshot();
  const run = (steps = 4) => {
    for (let i = 0; i < steps; i++) snap = kernel.advance(0.001, 25, 2000);
    expect(snap.converged).toBe(true);
    return api;
  };
  const api = {
    run,
    v: (ref: string) => snap.nodeVoltages[snap.netlist.pinToNode[ref]!]!,
    set(id: string, props: Record<string, PropValue>) {
      Object.assign(components.find((c) => c.id === id)!.props, props);
      kernel.loadDocument(doc, false);
      return run();
    },
  };
  return run();
}
const V = (id: string, voltage: number): Part => [id, 'dc_source', { voltage }];
const R = (id: string, resistance: number): Part => [id, 'resistor', { resistance, maxPower: 50 }];

describe('wave 3 smoke test', () => {
  it.each(WAVE3_DEVICE_DEFS.map((d) => [d.deviceId, d] as const))('%s converges with every pin loaded', (id, def) => {
    const parts: Part[] = [V('v', 5), ['u', id]];
    const hi = ['v:pos'];
    const lo = ['v:neg', '0'];
    const nets: string[][] = [hi, lo];
    def.pins.forEach((p, i) => {
      if (/^(gnd|com|vee)$/.test(p.id) && p.domain === 'power') lo.push(`u:${p.id}`);
      else if (p.domain === 'power') hi.push(`u:${p.id}`);
      else {
        parts.push(R(`r${i}`, 4700));
        (i % 2 ? hi : lo).push(`r${i}:b`);
        nets.push([`u:${p.id}`, `r${i}:a`]);
      }
    });
    const c = rig(parts, nets);
    // a plug-in adapter is a source of its own and may exceed the bench's 5 V
    const ceiling = id === 'psu_adapter' ? 25 : 6;
    for (const p of def.pins) {
      expect(c.v(`u:${p.id}`), p.id).toBeGreaterThan(-1);
      expect(c.v(`u:${p.id}`), p.id).toBeLessThan(ceiling);
    }
  });
});

describe('wave 3 analog behaviour in the solver', () => {
  it('TL431 regulates a programmed 5 V from 12 V', () => {
    const c = rig(
      [V('v', 12), ['u', 'ic_tl431'], R('rs', 330), R('r1', 10_000), R('r2', 10_000), R('rl', 1000)],
      [['v:neg', '0', 'u:a', 'r2:b', 'rl:b'], ['v:pos', 'rs:a'], ['rs:b', 'u:k', 'r1:a', 'rl:a'], ['r1:b', 'r2:a', 'u:ref']],
    );
    expect(c.v('u:k')).toBeCloseTo(4.99, 1);
  });

  it('current-sense amplifier: OUT = gain x shunt voltage', () => {
    const c = rig(
      [V('v', 5), V('bus', 12), ['u', 'ic_csa', { gain: 50 }], R('sh', 0.1), R('rl', 24)],
      [['v:neg', 'bus:neg', '0', 'u:gnd', 'u:ref', 'rl:b'], ['v:pos', 'u:vs'], ['bus:pos', 'sh:a', 'u:inp'], ['sh:b', 'u:inn', 'rl:a']],
    );
    expect(c.v('u:out')).toBeCloseTo(50 * 0.1 * (12 / 24.1), 2);
  });

  it('CD4051 routes the selected channel', () => {
    const c = rig(
      [V('v', 5), V('s1', 1), V('s2', 3), ['sel', 'dc_source', { voltage: 0 }], ['u', 'ic_cd4051'], R('rl', 100_000)],
      [['v:neg', 's1:neg', 's2:neg', 'sel:neg', '0', 'u:gnd', 'u:vee', 'u:b', 'u:c', 'u:inh', 'rl:b'], ['v:pos', 'u:vcc'], ['sel:pos', 'u:a'], ['s1:pos', 'u:y0'], ['s2:pos', 'u:y1'], ['u:com', 'rl:a']],
    );
    expect(c.v('u:com')).toBeCloseTo(1, 1);
    expect(c.set('sel', { voltage: 5 }).v('u:com')).toBeCloseTo(3, 1);
  });

  it('ULN2003 saturates near 0.9 V when driven and floats otherwise', () => {
    const c = rig(
      [V('v', 12), V('in', 5), ['u', 'ic_uln2003'], R('rl', 110)],
      [['v:neg', 'in:neg', '0', 'u:gnd'], ['v:pos', 'u:com', 'rl:a'], ['rl:b', 'u:out1'], ['in:pos', 'u:in1']],
    );
    expect(c.v('u:out1')).toBeGreaterThan(0.7);
    expect(c.v('u:out1')).toBeLessThan(1.1);
    expect(c.set('in', { voltage: 0 }).v('u:out1')).toBeGreaterThan(11.5);
  });

  it('TB6612 reverses the motor voltage; relay module is active low', () => {
    const c = rig(
      [V('vm', 9), V('v', 5), V('a', 5), V('b', 0), ['u', 'tb6612'], R('m', 50), ['k', 'relay_mod'], R('rk', 1000)],
      [['vm:neg', 'v:neg', 'a:neg', 'b:neg', '0', 'u:gnd', 'k:gnd', 'k:in', 'rk:b'], ['vm:pos', 'u:vm', 'k:com'], ['v:pos', 'u:vcc', 'u:stby', 'u:pwma', 'k:vcc'], ['a:pos', 'u:ain1'], ['b:pos', 'u:ain2'], ['u:ao1', 'm:a'], ['u:ao2', 'm:b'], ['k:no', 'rk:a']],
    );
    expect(c.v('u:ao1') - c.v('u:ao2')).toBeGreaterThan(8.5);
    expect(c.v('k:no')).toBeGreaterThan(8.9);
    c.set('a', { voltage: 0 }).set('b', { voltage: 5 });
    expect(c.v('u:ao1') - c.v('u:ao2')).toBeLessThan(-8.5);
  });

  it('TP4056 charges at constant current and stops at 4.2 V', () => {
    const c = rig(
      [V('v', 5), ['bat', 'dc_source', { voltage: 3.6 }], R('rb', 1), ['u', 'tp4056', { chargeA: 0.5 }]],
      [['v:neg', 'bat:neg', '0', 'u:gnd'], ['v:pos', 'u:vcc'], ['u:bat', 'rb:a'], ['rb:b', 'bat:pos']],
    );
    expect(c.v('u:bat') - 3.6).toBeCloseTo(0.5, 1);
    const open = rig([V('v', 5), R('rl', 10_000), ['u', 'tp4056']], [['v:neg', '0', 'u:gnd', 'rl:b'], ['v:pos', 'u:vcc'], ['u:bat', 'rl:a']]);
    expect(open.v('u:bat')).toBeCloseTo(4.2, 1);
  });

  it('IR2104 drives the high or the low gate; load cell bridge is ratiometric', () => {
    const c = rig(
      [V('v', 12), V('in', 5), ['u', 'ic_ir2104'], ['lc', 'load_cell', { loadKg: 2.5, capacityKg: 5, sensitivity: 2 }]],
      [['v:neg', 'in:neg', '0', 'u:com', 'u:vs', 'lc:en'], ['v:pos', 'u:vcc', 'u:vb', 'lc:ep'], ['in:pos', 'u:in']],
    );
    expect(c.v('u:ho')).toBeGreaterThan(11.5);
    expect(c.v('u:lo')).toBeLessThan(0.1);
    expect(c.v('lc:ap') - c.v('lc:an')).toBeCloseTo(12 * 0.001, 4);
    expect(c.set('in', { voltage: 0 }).v('u:lo')).toBeGreaterThan(11.5);
  });

  it('LM3914 lights a bar proportional to the input', () => {
    const nets = [['v:neg', 's:neg', '0', 'u:gnd', 'u:rlo'], ['v:pos', 'u:vcc', 'r3:a', 'r8:a'], ['u:rhi', 'u:refout'], ['s:pos', 'u:sig'], ['u:l3', 'r3:b'], ['u:l8', 'r8:b']];
    const c = rig([V('v', 5), V('s', 0.6), ['u', 'ic_lm3914'], R('r3', 330), R('r8', 330)], nets);
    expect(c.v('u:l3')).toBeLessThan(2);
    expect(c.v('u:l8')).toBeGreaterThan(4.9);
  });

  it('74HC74 and CD4511 work through the digital engine from a 5 V rail', () => {
    const c = rig(
      [V('v', 5), ['clk', 'logic_in', { state: false }], ['ff', 'ic_74hc74'], ['dec', 'ic_cd4511']],
      [['v:neg', '0', 'ff:gnd', 'dec:gnd', 'dec:le', 'dec:d1', 'dec:d2', 'dec:d3'], ['v:pos', 'ff:vcc', 'dec:vcc'], ['clk:out', 'ff:clk1'], ['ff:qn1', 'ff:d1'], ['ff:q1', 'dec:d0']],
    );
    expect(c.v('ff:q1')).toBeLessThan(0.5);
    expect(c.v('dec:a')).toBeGreaterThan(4); // "0"
    c.set('clk', { state: true });
    expect(c.v('ff:q1')).toBeGreaterThan(4);
    expect(c.v('dec:a')).toBeLessThan(0.5); // "1"
    expect(c.v('dec:b')).toBeGreaterThan(4);
    c.set('clk', { state: false }).set('clk', { state: true });
    expect(c.v('ff:q1')).toBeLessThan(0.5);
  });
});

// ---------------------------------------------------------------------------------------------
// Bus devices
// ---------------------------------------------------------------------------------------------
function spiBench(dev: SpiMemoryDevice) {
  const bench = new Bench(10);
  bench.attach(dev, { cs: 'cs', sck: 'sck', si: 'si', so: 'so' });
  const spi = new SpiMaster(bench, 30, { cs: 'cs', sck: 'sck', mosi: 'si', miso: 'so' });
  bench.wait(100);
  return { bench, spi };
}

describe('wave 3 bus devices', () => {
  it('W25Q flash: JEDEC id, write enable, page program, AND semantics, sector erase, busy', () => {
    const { bench, spi } = spiBench(createProtocolDevice('w25q32', 's') as SpiMemoryDevice);
    expect(spi.transfer(0x9f000000, 32) & 0xffffff).toBe(0xef4016);
    spi.transfer(0x02000100 * 256 + 0x5a, 40); // without WREN: ignored
    const read = () => spi.transfer(0x03000100 * 256, 40) & 0xff;
    expect(read()).toBe(0xff);
    spi.transfer(0x06, 8);
    spi.transfer(0x02000100 * 256 + 0x5a, 40);
    bench.idle(0.002);
    expect(read()).toBe(0x5a);
    spi.transfer(0x06, 8);
    spi.transfer(0x02000100 * 256 + 0x0f, 40);
    bench.idle(0.002);
    expect(read()).toBe(0x0a);
    spi.transfer(0x06, 8);
    spi.transfer(0x20000000, 32);
    expect(spi.transfer(0x0500, 16) & 1).toBe(1); // busy during the 45 ms erase
    bench.idle(0.06);
    expect(spi.transfer(0x0500, 16) & 3).toBe(0);
    expect(read()).toBe(0xff);
  });

  it('25LC EEPROM overwrites after its write cycle; SPI SRAM needs no write enable', () => {
    const e = spiBench(createProtocolDevice('eep25lc256', 's') as SpiMemoryDevice);
    for (const v of [0x0f, 0xf0]) {
      e.spi.transfer(0x06, 8);
      e.spi.transfer(0x020010 * 256 + v, 32);
      e.bench.idle(0.006);
    }
    expect(e.spi.transfer(0x030010 * 256, 32) & 0xff).toBe(0xf0);
    const s = spiBench(createProtocolDevice('sram23lc1024', 's') as SpiMemoryDevice);
    s.spi.transfer(0x02000020 * 256 + 0x77, 40);
    expect(s.spi.transfer(0x03000020 * 256, 40) & 0xff).toBe(0x77);
  });

  it('MCP4921 latches code, gain and shutdown on CS rising', () => {
    const bench = new Bench(10);
    const a = bench.attach(new Mcp4921Device(), { cs: 'cs', sck: 'sck', si: 'si' });
    const spi = new SpiMaster(bench, 30, { cs: 'cs', sck: 'sck', mosi: 'si', miso: 'so' });
    bench.wait(100);
    spi.transfer(0x3000 | 0x800, 16);
    expect([a.props._dacCode, a.props._dacGain, a.props._dacPd]).toEqual([0x800, 1, 0]);
  });

  it('HX711: DOUT signals ready and shifts out the bridge voltage as 24-bit two’s complement', () => {
    const bench = new Bench(10);
    const fullScale = (0.5 * (5 - 0.1)) / 128;
    bench.master.sck = 'low';
    bench.attach(new Hx711Device(), { sck: 'sck', dout: 'dout' }, { supply: 5, volts: { inp: 0, inn: fullScale / 4 }, props: { rateHz: 80 } });
    const readOnce = () => {
      bench.idle(0.02);
      expect(bench.level('dout')).toBe(false);
      let v = 0;
      for (let i = 0; i < 25; i++) {
        bench.master.sck = 'high';
        bench.wait(30);
        if (i < 24) v = v * 2 + (bench.level('dout') ? 1 : 0);
        bench.master.sck = 'low';
        bench.wait(30);
      }
      return v >= 0x800000 ? v - 0x1000000 : v;
    };
    expect(readOnce()).toBe(-0x200000);
    expect(bench.level('dout')).toBe(true);
    expect(readOnce()).toBe(-0x200000);
  });

  it('I2C parts answer with their real register formats', () => {
    const bench = new Bench(10);
    const m = new I2cMaster(bench, 40);
    const bus = { scl: 'scl', sda: 'sda' };
    bench.attach(new Tmp102Device(), { ...bus }, { props: { tempC: -10 } });
    bench.attach(new Mcp9808Device(), { ...bus }, { props: { tempC: 25.25 } });
    bench.attach(new Sht31Device(), { ...bus }, { props: { tempC: 30, humidityPct: 60 } });
    bench.master.hi = 'high';
    const exp = bench.attach(new Mcp23017Device(), { ...bus, reset: 'hi' });
    const adc = bench.attach(new Pcf8591Device(), { ...bus, a0: 'hi' }, { volts: { ain1: 1.65 } });
    bench.attach(new At24Device({ sizeBytes: 8192, addrBytes: 2, pageSize: 8192, writeSec: 0 }), { ...bus, a2: 'hi' });
    bench.idle(0.001);

    expect(m.readRegs(0x48, 0, 2)).toEqual([0xf6, 0x00]);
    const t = m.readRegs(0x18, 5, 2)!;
    expect((((t[0]! & 0x1f) << 8) | t[1]!) / 16).toBe(25.25);

    expect(crc8Sensirion([0xbe, 0xef])).toBe(0x92); // datasheet vector
    m.write(0x44, [0x24, 0x00]);
    bench.idle(0.02);
    const sht = m.readRegs(0x44, null, 6)!;
    expect(-45 + (175 * ((sht[0]! << 8) | sht[1]!)) / 65535).toBeCloseTo(30, 1);
    expect((100 * ((sht[3]! << 8) | sht[4]!)) / 65535).toBeCloseTo(60, 1);
    expect(crc8Sensirion([sht[3]!, sht[4]!])).toBe(sht[5]);

    m.write(0x20, [0x00, 0x00]); // port A all outputs
    m.write(0x20, [0x14, 0xa5]);
    expect([exp.drive.gpa0, exp.drive.gpa1, exp.drive.gpb0]).toEqual(['1', '0', 'Z']);

    m.write(0x49, [0x41, 0x80]); // channel 1, DAC enabled
    expect(m.readRegs(0x49, null, 2)![1]).toBe(128);
    expect([adc.props._dacPd, adc.props._dacCode]).toEqual([0, 0x80]);

    m.write(0x54, [0x00, 0x01, 0x42]);
    m.write(0x54, [0x00, 0x01]); // FRAM answers at once, no write cycle
    expect(m.readRegs(0x54, null, 1)).toEqual([0x42]);
  });
});
