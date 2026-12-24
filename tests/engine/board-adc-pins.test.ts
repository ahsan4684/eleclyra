import { describe, expect, it } from 'vitest';
import { boardGpio } from '../../src/engine/boardPinouts.ts';
import type { McuInstance } from '../../src/engine/mcu/mcuInstance.ts';
import { createVirtualMcu } from '../../src/engine/mcu/registry.ts';
import type { CompiledNetlist, PlacedComponent } from '../../src/engine/types.ts';
import { compilePython } from '../../src/python/compile.ts';

const BOARDS = ['esp32', 'esp32_s3', 'esp32_c3', 'stm32f103', 'stm32f401', 'stm32f411', 'msp430g2553', 'pic16f877a'];

/** Every ADC pin gets its own voltage; returns what the program printed */
function read(arch: string, code: string, volts: Record<string, number>): string[] {
  const comp: PlacedComponent = { id: 'mcu', type: 'mcu_rv32', label: 'U1', x: 0, y: 0, rotation: 0, props: { mcuArch: arch } };
  const mcu = createVirtualMcu('mcu_rv32', 2_000_000, comp.props);
  expect(mcu.loadSource(code, 'c', 2_000_000).errors).toEqual([]);
  const ids = boardGpio(arch).map((p) => p.pinId);
  const netlist = {
    nodeCount: ids.length + 1,
    pinToNode: Object.fromEntries(ids.map((id, i) => [`mcu:${id}`, i + 1])),
    nodePins: Object.fromEntries(ids.map((id, i) => [i + 1, [`mcu:${id}`, 'x']])),
  } as unknown as CompiledNetlist;
  const v = new Float64Array(netlist.nodeCount);
  for (const [pin, value] of Object.entries(volts)) v[netlist.pinToNode[`mcu:${pin}`]!] = value;
  for (let i = 0; i < 100; i++) {
    mcu.syncInputsFromMna(comp, netlist, v);
    mcu.step(0.0005);
  }
  return mcu.getTelemetry().uartOutput.replace(/\r/g, '').trim().split('\n');
}

describe('analogRead on every ADC pin of the named boards', () => {
  it.each(BOARDS)('%s reads each pin separately, from C and Python', (arch) => {
    const pins = [...new Map(boardGpio(arch).filter((p) => p.adc !== undefined).map((p) => [p.bit, p])).values()];
    const volts = Object.fromEntries(pins.map((p, i) => [p.pinId, ((i + 1) / (pins.length + 1)) * 3.3]));
    const names = pins.map((p) => p.pinId.toUpperCase());
    const c = `void setup() { Serial.begin(9600); delay(5); ${names.map((n) => `Serial.println(analogRead(${n}));`).join(' ')} }\nvoid loop() {}`;
    const got = read(arch, c, volts).map(Number);
    expect(new Set(got).size).toBe(pins.length);
    expect(got).toEqual([...got].sort((a, b) => a - b));
    const py = compilePython(`from machine import Pin, ADC\nimport time\ntime.sleep_ms(5)\n${names.map((n) => `print(ADC(Pin("${n}")).read_u16() // 64)`).join('\n')}\n`, arch);
    if (py.errors.length === 0) expect(read(arch, py.code, volts).map(Number)).toEqual(got);
  });

  it('drives PIC RE2 and ESP32 IO0', () => {
    for (const [arch, pin] of [['pic16f877a', 'RE2'], ['esp32', 'IO0']] as const) {
      const c = `void setup() { Serial.begin(9600); pinMode(${pin}, OUTPUT); digitalWrite(${pin}, HIGH); delay(5); Serial.println(digitalRead(${pin})); }\nvoid loop() {}`;
      expect(read(arch, c, { [pin.toLowerCase()]: 0 })).toEqual(['1']);
    }
  });
});

describe('readPins', () => {
  it('sees pins numbered 32 and above', () => {
    const mcu = createVirtualMcu('mcu_rv32', 2_000_000, { mcuArch: 'pic16f877a' }) as McuInstance;
    const c = 'void setup() { pinMode(RE2, OUTPUT); digitalWrite(RE2, HIGH); }\nvoid loop() {}';
    expect(mcu.loadSource(c, 'c', 2_000_000).errors).toEqual([]);
    mcu.step(0.005);
    expect(mcu.readPins().find((p) => p.pinId === 're2')).toMatchObject({ mode: 'out', high: true });
  });
});
