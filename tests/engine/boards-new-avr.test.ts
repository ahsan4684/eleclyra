import { describe, expect, it } from 'vitest';
import { BUILTIN_DEVICE_DEFS } from '../../src/engine/builtinDevices.ts';
import { getAllWorldPins } from '../../src/engine/catalog.ts';
import { buildIntelHex } from '../../src/engine/mcu/firmwareParsers.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
import type { PlacedComponent, WireSegment } from '../../src/engine/types.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';

// I/O addresses of DDRx / PORTx on the ATmega32A
const REGS = { a: [0x1a, 0x1b], b: [0x17, 0x18], c: [0x14, 0x15], d: [0x11, 0x12] } as const;

/** SBI DDRx,n; SBI PORTx,n; RJMP . */
function driveHigh(port: keyof typeof REGS, bit: number): string {
  const [ddr, out] = REGS[port];
  const words = [0x9a00 | (ddr << 3) | bit, 0x9a00 | (out << 3) | bit, 0xcfff];
  return buildIntelHex(new Uint8Array(words.flatMap((w) => [w & 0xff, w >> 8])), 0);
}

function voltageAt(pinId: string, hex: string): number {
  const def = BUILTIN_DEVICE_DEFS.atmega32a_dip!;
  const u: PlacedComponent = { id: 'u1', type: def.type, label: 'U1', x: 400, y: 600, rotation: 0, props: { ...def.defaultProps, firmwareData: hex, firmwareFormat: 'hex' } };
  const pin = getAllWorldPins(u).find((p) => p.pinId === pinId)!;
  const r: PlacedComponent = { id: 'r1', type: 'resistor', label: 'R1', x: 1000, y: 100, rotation: 0, props: { resistance: 10000 } };
  const g: PlacedComponent = { id: 'g', type: 'ground', label: 'GND', x: 1200, y: 120, rotation: 0, props: {} };
  const wires: WireSegment[] = [
    { id: 'w1', points: [{ x: pin.x, y: pin.y }, { x: 900, y: pin.y }, { x: 900, y: 100 }, { x: 960, y: 100 }] },
    { id: 'w2', points: [{ x: 1040, y: 100 }, { x: 1200, y: 100 }] },
  ];
  const doc = { version: 1 as const, name: 't', components: [u, r, g], wires, probes: [] };
  const net = compileNetlist(doc.components, doc.wires);
  const kernel = new SimulationKernel(structuredClone(doc));
  let snap = kernel.getSnapshot();
  for (let i = 0; i < 3; i++) snap = kernel.advance(0.001, 200, 1e9);
  return snap.nodeVoltages[net.pinToNode[`u1:${pinId}`]!]!;
}

describe('ATmega32A DIP-40', () => {
  it('has the datasheet pin order', () => {
    const ids = BUILTIN_DEVICE_DEFS.atmega32a_dip!.pins.map((p) => p.id);
    expect(ids).toHaveLength(40);
    expect([0, 9, 10, 13, 20, 30, 31, 39].map((i) => ids[i])).toEqual(['pb0', '5v', 'gnd', 'pd0', 'pa0', '5v2', 'pc7', 'pd7']);
  });

  const gpio = (['a', 'b', 'c', 'd'] as const).flatMap((p) => Array.from({ length: 8 }, (_, b) => [`p${p}${b}`, p, b] as const));
  it.each(gpio)('%s is driven by a hex image', (pinId, port, bit) => {
    expect(voltageAt(pinId, driveHigh(port, bit))).toBeGreaterThan(4.5);
  });
});
