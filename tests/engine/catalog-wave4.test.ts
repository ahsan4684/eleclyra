import { describe, expect, it } from 'vitest';
import { CURATED_NAMED_PARTS } from '../../src/catalog/namedParts.ts';
import { BUILTIN_DEVICE_DEFS } from '../../src/engine/builtinDevices.ts';
import { getAllWorldPins } from '../../src/engine/catalog.ts';
import { nmeaGga } from '../../src/engine/models/wave3Digital.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
import type { PlacedComponent, WireSegment } from '../../src/engine/types.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';

/** One device with chosen pins tied to fixed voltages through 100 Ω; returns the voltage at `read` */
function measure(deviceId: string, drive: Record<string, number>, read: string, extra: Record<string, number> = {}): number {
  const def = BUILTIN_DEVICE_DEFS[deviceId]!;
  const uut: PlacedComponent = { id: 'u', type: def.type, label: 'U', x: 0, y: 0, rotation: 0, props: { ...def.defaultProps, ...extra } };
  const pins = getAllWorldPins(uut);
  const components: PlacedComponent[] = [uut];
  const wires: WireSegment[] = [];
  const at = (id: string) => pins.find((p) => p.pinId === id)!;
  let lane = 0;
  const attach = (pinId: string, volts: number | null) => {
    const pin = at(pinId);
    const y = 800 + 120 * lane;
    const out = pin.x < 0 ? -400 - 20 * lane : 400 + 20 * lane;
    lane++;
    const r: PlacedComponent = { id: `r${lane}`, type: 'resistor', label: 'R', x: 1000, y, rotation: 0, props: { resistance: volts === null ? 10000 : 100 } };
    components.push(r);
    wires.push({ id: `w${lane}`, points: [{ x: pin.x, y: pin.y }, { x: out, y: pin.y }, { x: out, y }, { x: 960, y }] });
    if (volts === null || volts === 0) {
      components.push({ id: `g${lane}`, type: 'ground', label: 'G', x: 1100, y: y + 20, rotation: 0, props: {} });
      wires.push({ id: `wg${lane}`, points: [{ x: 1040, y }, { x: 1100, y }] });
    } else {
      components.push(
        { id: `v${lane}`, type: 'dc_source', label: 'V', x: 1200, y: y + 40, rotation: 0, props: { voltage: volts } },
        { id: `g${lane}`, type: 'ground', label: 'G', x: 1200, y: y + 100, rotation: 0, props: {} },
      );
      wires.push({ id: `wv${lane}`, points: [{ x: 1040, y }, { x: 1200, y }] });
    }
  };
  for (const [pinId, volts] of Object.entries(drive)) attach(pinId, volts);
  attach(read, null);
  const net = compileNetlist(components, wires);
  const kernel = new SimulationKernel({ version: 1, name: 't', components, wires, probes: [] });
  let snap = kernel.getSnapshot();
  for (let i = 0; i < 5; i++) snap = kernel.advance(0.001, 200, 1e9);
  return snap.nodeVoltages[net.pinToNode[`u:${read}`]!]!;
}

describe('wave 4 parts', () => {
  const power = { vcc: 5, gnd: 0 };
  it.each([
    ['ic_74hc00', true, true, false],
    ['ic_74hc00', true, false, true],
    ['ic_74hc08', true, true, true],
    ['ic_74hc32', false, true, true],
    ['ic_74hc86', true, true, false],
    ['ic_74hc02', false, false, true],
    ['ic_cd4011', true, true, false],
  ])('%s gate 4 with inputs %s %s gives %s', (id, a, b, y) => {
    const v = measure(id, { ...power, a4: a ? 5 : 0, b4: b ? 5 : 0 }, 'y4');
    expect(v > 2.5).toBe(y);
  });

  it('74HC04 inverts all the way on gate 6', () => {
    expect(measure('ic_74hc04', { ...power, a6: 0 }, 'y6')).toBeGreaterThan(4);
    expect(measure('ic_74hc04', { ...power, a6: 5 }, 'y6')).toBeLessThan(1);
  });

  it('negative regulators hold their rating and drop out gracefully', () => {
    // the bench's 100 Ω ground lead lifts the regulator's reference by up to ~0.4 V with its quiescent current
    expect(Math.abs(measure('reg_7905', { gnd: 0, in: -9 }, 'out') + 5)).toBeLessThan(0.4);
    expect(Math.abs(measure('reg_7912', { gnd: 0, in: -18 }, 'out') + 12)).toBeLessThan(0.45);
    expect(measure('reg_7912', { gnd: 0, in: -9 }, 'out')).toBeGreaterThan(-7.5);
  });

  it('plug-in supplies and the triple half-bridge drive their outputs', () => {
    expect(measure('psu_usb', { gnd: 0 }, 'out')).toBeCloseTo(5, 1);
    expect(measure('psu_adapter', { gnd: 0 }, 'out', { volts: 9 })).toBeCloseTo(9, 1);
    expect(measure('drv8313', { vm: 12, gnd: 0, in2: 5, en2: 5 }, 'out2')).toBeGreaterThan(11);
    expect(measure('drv8313', { vm: 12, gnd: 0, in2: 5, en2: 0 }, 'out2')).toBeLessThan(0.1);
  });

  it('GPS sentences carry a correct checksum and the position', () => {
    const s = nmeaGga(3661, 31.5204, 74.3587);
    const [, body, sum] = /^\$(.*)\*([0-9A-F]{2})\r\n$/.exec(s)!;
    let x = 0;
    for (const ch of body!) x ^= ch.charCodeAt(0);
    expect(x.toString(16).toUpperCase().padStart(2, '0')).toBe(sum);
    expect(body).toContain('GPGGA,010101,3131.2240,N,07421.5220,E');
  });

  it('every new device is in the catalog and has unique pins', () => {
    const ids = new Set(CURATED_NAMED_PARTS.map((p) => p.props.deviceId));
    for (const id of ['ic_74hc00', 'conn_pin40', 'conn_usbc', 'psu_usb', 'reg_lm337', 'motor_bldc', 'drv8313', 'gps_neo6m', 'rf_nrf24', 'esp01']) {
      expect(ids.has(id), id).toBe(true);
      const pins = BUILTIN_DEVICE_DEFS[id]!.pins.map((p) => p.id);
      expect(new Set(pins).size).toBe(pins.length);
    }
    expect(BUILTIN_DEVICE_DEFS.conn_pin40!.pins).toHaveLength(40);
  });
});
