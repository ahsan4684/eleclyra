import { describe, expect, it } from 'vitest';
import { boardGpio } from '../../src/engine/boardPinouts.ts';
import { BUILTIN_DEVICE_DEFS } from '../../src/engine/builtinDevices.ts';
import { getAllWorldPins } from '../../src/engine/catalog.ts';
import { migrateLegacyPinouts } from '../../src/engine/legacyPinouts.ts';
import { createVirtualMcu } from '../../src/engine/mcu/registry.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
import type { PlacedComponent, WireSegment } from '../../src/engine/types.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';

const boards = Object.entries(BUILTIN_DEVICE_DEFS).filter(([, d]) => d.type.startsWith('mcu_'));

const place = (deviceId: string, extra: Record<string, string | number | boolean> = {}): PlacedComponent => {
  const def = BUILTIN_DEVICE_DEFS[deviceId]!;
  return { id: 'u1', type: def.type, label: 'U1', x: 400, y: 600, rotation: 0, props: { ...def.defaultProps, ...extra } };
};

/** Board + one 10 kΩ probe resistor per tested pin, each resistor's far end grounded on the board */
function bench(comp: PlacedComponent, pinId: string) {
  const pin = getAllWorldPins(comp).find((p) => p.pinId === pinId)!;
  const r: PlacedComponent = { id: 'r1', type: 'resistor', label: 'R1', x: 1000, y: 100, rotation: 0, props: { resistance: 10000 } };
  const g: PlacedComponent = { id: 'g', type: 'ground', label: 'GND', x: 1200, y: 120, rotation: 0, props: {} };
  const wires: WireSegment[] = [
    { id: 'w1', points: [{ x: pin.x, y: pin.y }, { x: 900, y: pin.y }, { x: 900, y: 100 }, { x: 960, y: 100 }] },
    { id: 'w2', points: [{ x: 1040, y: 100 }, { x: 1200, y: 100 }] },
  ];
  return { version: 1 as const, name: 't', components: [comp, r, g], wires, probes: [] };
}

function voltageAt(comp: PlacedComponent, pinId: string, ms = 5): number {
  const doc = bench(comp, pinId);
  const net = compileNetlist(doc.components, doc.wires);
  const kernel = new SimulationKernel(structuredClone(doc));
  let snap = kernel.getSnapshot();
  for (let i = 0; i < ms; i++) snap = kernel.advance(0.001, 200, 1e9);
  return snap.nodeVoltages[net.pinToNode[`u1:${pinId}`]!]!;
}

describe('physical board pinouts', () => {
  it('every board has unique pin ids, and every firmware pin exists on the symbol with its own bit', () => {
    for (const [id, def] of boards) {
      const ids = def.pins.map((p) => p.id);
      expect(new Set(ids).size, id).toBe(ids.length);
      const spots = def.pins.map((p) => `${p.dx},${p.dy}`);
      expect(new Set(spots).size, `${id} pin positions`).toBe(spots.length);
      const arch = String(def.defaultProps.mcuArch);
      // the ESP-01 and D1 mini are the same chip as the NodeMCU with only a few pins brought out
      if (def.type === 'mcu_rv32' && id !== 'esp01' && id !== 'wemos_d1_mini') {
        const gpio = boardGpio(arch);
        const bits = gpio.map((g) => g.bit);
        expect(new Set(bits).size, `${id} bits`).toBe(bits.length);
        expect(Math.max(...bits), id).toBeLessThan(96); // bits above 31 live in the second GPIO bank
        for (const g of gpio) expect(ids, `${id} ${g.pinId}`).toContain(g.pinId);
        expect(createVirtualMcu('mcu_rv32', 1e6, { mcuArch: arch }).pinMappings.length).toBe(gpio.length);
      }
    }
  });

  it('boards show the real header pin counts', () => {
    const count = (id: string) => BUILTIN_DEVICE_DEFS[id]!.pins.length;
    expect(count('stm32f103')).toBe(40);
    expect(count('stm32f411')).toBe(40);
    expect(count('esp32_devkit')).toBe(30);
    expect(count('esp32_s3')).toBe(44);
    expect(count('esp32_c3')).toBe(16);
    expect(count('esp8266_nodemcu')).toBe(30);
    expect(count('arduino_nano')).toBe(30);
    expect(count('pic16f877a')).toBe(40);
    expect(count('at89c51')).toBe(40);
    expect(count('atmega328p_dip')).toBe(28);
    expect(count('msp430g2553')).toBe(20);
  });

  const blink = (pin: string) => `void setup(){ pinMode(${pin}, OUTPUT); digitalWrite(${pin}, HIGH); } void loop(){ delay(1); }`;

  it.each([
    ['stm32f103', 'PB12', 'pb12', 3.3],
    ['stm32f103', 'PC15', 'pc15', 3.3],
    ['stm32f411', 'PB2', 'pb2', 3.3],
    ['stm32f401', 'PC7', 'pc7', 3.3],
    ['esp32_devkit', '32', 'io32', 3.3],
    ['esp32_devkit', 'IO27', 'io27', 3.3],
    ['esp32_s3', '48', 'io48', 3.3],
    ['esp8266_nodemcu', 'D7', 'd7', 3.3],
    ['arduino_pro_mini', 'LED_BUILTIN', 'd13', 5],
    ['wemos_d1_mini', 'LED_BUILTIN', 'd4', 3.3],
    ['pic16f877a', 'RD7', 'rd7', 5],
    ['at89c51', 'P0_7', 'p0_7', 5],
    ['teensy40', '23', 'd23', 3.3],
  ])('%s drives %s from a C sketch', (board, name, pinId, vdd) => {
    expect(voltageAt(place(board, { code: blink(name) }), pinId)).toBeGreaterThan(vdd * 0.9);
  });

  it('every supply header pin is powered and every GND pin is ground', () => {
    const pill = place('stm32f103');
    expect(voltageAt(pill, '3v32')).toBeCloseTo(3.3, 1);
    expect(voltageAt(pill, '5v')).toBeCloseTo(5, 1);
    const net = compileNetlist([pill], []);
    for (const g of ['gnd', 'gnd2', 'gnd3']) expect(net.pinToNode[`u1:${g}`]).toBe(0);
  });

  it('re-attaches wires from files saved with the old short pinouts', () => {
    // old Blue Pill symbol: PA0 sat at (-80,-60) from the centre
    const comp: PlacedComponent = { id: 'u1', type: 'mcu_rv32', label: 'U1', x: 400, y: 600, rotation: 0, props: { deviceId: 'stm32f103' } };
    const wires: WireSegment[] = [{ id: 'w', points: [{ x: 320, y: 540 }, { x: 100, y: 540 }] }];
    const out = migrateLegacyPinouts([comp], wires);
    const pa0 = getAllWorldPins(out.components[0]!).find((p) => p.pinId === 'pa0')!;
    expect(out.wires[0]!.points[0]).toEqual({ x: pa0.x, y: pa0.y });
    expect(out.components[0]!.props.pinoutRev).toBe(2);
    // running it again changes nothing
    expect(migrateLegacyPinouts(out.components, out.wires)).toEqual(out);
  });
});
