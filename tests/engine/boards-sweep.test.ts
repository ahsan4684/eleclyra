import { describe, expect, it } from 'vitest';
import { boardGpio } from '../../src/engine/boardPinouts.ts';
import { BUILTIN_DEVICE_DEFS } from '../../src/engine/builtinDevices.ts';
import { COMPONENT_CATALOG, getAllWorldPins } from '../../src/engine/catalog.ts';
import { MCU_PIN_MAP } from '../../src/engine/mcu/mcuInstance.ts';
import { componentTypeToArchId, type McuComponentType } from '../../src/engine/mcu/registry.ts';
import { sketchBoard } from '../../src/engine/mcu/sketchMcu.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
import type { PlacedComponent, WireSegment } from '../../src/engine/types.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';
import { compilePython } from '../../src/python/compile.ts';
import { pyBoard } from '../../src/python/boards.ts';
import { assembleAvr } from '../../src/code/avrAsm.ts';
import { buildIntelHex } from '../../src/engine/mcu/firmwareParsers.ts';

const all = [...Object.values(BUILTIN_DEVICE_DEFS), ...Object.values(COMPONENT_CATALOG)].filter((d) => d.type.startsWith('mcu_'));

interface Pin { id: string; bit: number; adc?: number; names: string[] }

function pinsOf(arch: string): Pin[] {
  if (arch === 'rv32im') return Object.entries(MCU_PIN_MAP).map(([id, bit]) => ({ id, bit, adc: id[0] === 'a' ? bit - 14 : undefined, names: [id[0] === 'a' ? id.toUpperCase() : String(bit)] }));
  if (arch === 'arm_rp2040' || arch.startsWith('avr_')) {
    const s = sketchBoard(arch);
    return s.pins.filter((p) => !p.alias).map((p) => ({
      id: p.pinId,
      bit: p.bitIndex,
      adc: p.adcChannel,
      names: p.adcChannel === undefined ? [String(p.bitIndex)] : Object.entries(s.macros).filter(([k, v]) => /^A(DC)?\d+$/.test(k) && v === s.analogBase + p.adcChannel!).map(([k]) => k),
    }));
  }
  return boardGpio(arch).map((p) => ({ id: p.pinId, bit: p.bit, adc: p.adc, names: [/^a\d+$/.test(p.pinId) ? p.pinId.toUpperCase() : p.pinId.toUpperCase()] }));
}

/** Runs one board with `volts` applied to some pins and every other pin loaded with 10 kΩ to ground */
function bench(deviceId: string | undefined, type: McuComponentType, code: string, mode: 'c' | 'asm', volts: Record<string, number>, loads: string[], ms: number, extra: Record<string, string> = {}) {
  const def = deviceId ? BUILTIN_DEVICE_DEFS[deviceId]! : COMPONENT_CATALOG[type];
  const u: PlacedComponent = { id: 'u1', type, label: 'U1', x: 400, y: 2000, rotation: 0, props: { ...def.defaultProps, code, mode, ...extra } };
  const world = getAllWorldPins(u);
  // the bare module has no regulator: 3V3 is its supply input
  if (deviceId === 'esp32_wroom32') volts = { ...volts, vdd: 3.3 };
  const comps: PlacedComponent[] = [u];
  const wires: WireSegment[] = [];
  let n = 0;
  const at = (pinId: string) => {
    const p = world.find((w) => w.pinId === pinId);
    expect(p, `${deviceId ?? type} has pin ${pinId}`).toBeDefined();
    return p!;
  };
  const gnd = world.find((w) => w.pinId === 'gnd')!;
  comps.push({ id: 'g', type: 'ground', label: 'GND', x: gnd.x, y: gnd.y + 20, rotation: 0, props: {} });
  const wire = (...points: Array<{ x: number; y: number }>) => wires.push({ id: `w${wires.length}`, points: points.map(({ x, y }) => ({ x, y })) });
  for (const pinId of [...Object.keys(volts), ...loads]) {
    n++;
    const v = volts[pinId];
    const comp: PlacedComponent = v === undefined
      ? { id: `x${n}`, type: 'resistor', label: `R${n}`, x: 2000 + n * 200, y: 100, rotation: 0, props: { resistance: 10000 } }
      : { id: `x${n}`, type: 'dc_source', label: `V${n}`, x: 2000 + n * 200, y: 100, rotation: 0, props: { voltage: v } };
    comps.push(comp);
    const [a, b] = getAllWorldPins(comp);
    const g: PlacedComponent = { id: `g${n}`, type: 'ground', label: 'GND', x: b!.x, y: b!.y + 20, rotation: 0, props: {} };
    comps.push(g);
    wire(b!, getAllWorldPins(g)[0]!);
    // out sideways, then over the top, so no segment runs across another pin
    const p = at(pinId);
    const x = u.x + (p.x < u.x ? -1 : 1) * (200 + n * 20);
    const y = -n * 40;
    wire(p, { x, y: p.y }, { x, y }, { x: a!.x, y }, a!);
  }
  const doc = { version: 1 as const, name: 't', components: comps, wires, probes: [] };
  const net = compileNetlist(doc.components, doc.wires);
  for (const id of [...loads, ...Object.keys(volts)]) expect(net.nodePins[net.pinToNode[`u1:${id}`]!], `${id} net`).toHaveLength(2);
  const kernel = new SimulationKernel(structuredClone(doc));
  const sums: Record<string, number> = {};
  let snap = kernel.getSnapshot();
  for (let i = 0; i < ms; i++) {
    snap = kernel.advance(0.00025, 50, 1e9);
    for (const pinId of loads) sums[pinId] = (sums[pinId] ?? 0) + snap.nodeVoltages[net.pinToNode[`u1:${pinId}`]!]! / ms;
  }
  return { tel: snap.mcuStates.u1!, avg: sums, now: (id: string) => snap.nodeVoltages[net.pinToNode[`u1:${id}`]!]! };
}

describe.each(all.map((d) => [('deviceId' in d ? (d as { deviceId: string }).deviceId : d.type), d] as const))('%s', (name, def) => {
  const type = def.type as McuComponentType;
  const deviceId = BUILTIN_DEVICE_DEFS[name] ? name : undefined;
  const arch = componentTypeToArchId(type, def.defaultProps);
  const onSymbol = new Set(def.pins.map((p) => p.id));
  const pins = pinsOf(arch).filter((p) => onSymbol.has(p.id));
  // the ESP8266 A0 pin and the Nano A6/A7 pins are ADC inputs only
  const gpio = pins.filter((p) => !(arch === 'esp8266' && p.id === 'a0') && !(arch === 'avr_nano' && /^a[67]$/.test(p.id)));
  const vdd = ['mcu_rp2040'].includes(type) || /esp|stm32|msp|teensy/.test(arch) ? 3.3 : 5;
  const adc = pins.filter((p) => p.adc !== undefined);
  const volts = Object.fromEntries(adc.map((p, i) => [p.id, ((i % 9) + 1) * (vdd / 10)]));
  const check = (out: string, labels: string[]) => {
    const line = out.split('\n').filter((l) => l.startsWith('v')).filter((l) => l.split(' ').length === labels.length + 1 && !l.split(' ').includes('')).at(-2);
    expect(line, out.slice(0, 200)).toBeDefined();
    line!.split(' ').slice(1).forEach((s, i) => {
      const want = (volts[labels[i]!]! / vdd);
      // full scale is 1023 for analogRead()
      expect(Math.abs(Number(s) / 1023 - want), `${labels[i]} read ${s}`).toBeLessThan(0.01);
    });
  };

  it('C sketch: analogRead on every ADC pin by its printed name', () => {
    if (!adc.length) return;
    for (const which of [0, 1]) {
      const list = adc.filter((p) => p.names[which] ?? (which === 0));
      if (!list.length) continue;
      const code = `void setup(){ Serial.begin(9600); } void loop(){ Serial.print("v"); ${list.map((p) => `Serial.print(" "); Serial.print(analogRead(${p.names[which]}));`).join(' ')} Serial.println(""); delay(3); }`;
      const r = bench(deviceId, type, code, 'c', volts, [], 40);
      expect(r.tel.compileErrors).toEqual([]);
      check(r.tel.uartOutput, list.map((p) => p.id));
    }
  });

  it('C sketch: digitalWrite reaches every GPIO pin', () => {
    const code = `void setup(){ ${gpio.map((p) => `pinMode(${p.names[0]}, OUTPUT); digitalWrite(${p.names[0]}, HIGH);`).join(' ')} } void loop(){ delay(1); }`;
    const r = bench(deviceId, type, code, 'c', {}, gpio.map((p) => p.id), 12);
    expect(r.tel.compileErrors).toEqual([]);
    expect(gpio.filter((p) => r.now(p.id) < vdd * 0.9).map((p) => p.id)).toEqual([]);
  });

  it('C sketch: analogWrite gives a duty-cycled level on every GPIO pin', () => {
    const bad: string[] = [];
    for (let k = 0; k < gpio.length; k += 16) {
      const group = gpio.slice(k, k + 16);
      const code = `void setup(){ ${group.map((p) => `analogWrite(${p.names[0]}, 64);`).join(' ')} } void loop(){ delay(1); }`;
      const r = bench(deviceId, type, code, 'c', {}, group.map((p) => p.id), 80);
      for (const p of group) if (Math.abs(r.avg[p.id]! / vdd - 0.25) > 0.08) bad.push(`${p.id}=${r.avg[p.id]!.toFixed(2)}`);
    }
    expect(bad).toEqual([]);
  });

  it('Python: ADC and Pin through the Code panel translation', () => {
    const b = pyBoard(arch);
    const ref = (p: Pin) => {
      for (const [num, bit] of b.numbers) if (bit === p.bit) return String(num);
      for (const [nm, bit] of b.names) if (bit === p.bit) return `"${nm}"`;
      return String(p.bit);
    };
    const lines = adc.map((p, i) => `a${i} = ADC(Pin(${ref(p)}))`);
    const py = `from machine import Pin, ADC\nimport time\n${lines.join('\n')}\nwhile True:\n    print("v"${adc.map((_, i) => `, a${i}.read_u16() // 64`).join('')})\n    time.sleep_ms(3)\n`;
    const res = compilePython(py, arch);
    expect(res.errors).toEqual([]);
    const r = bench(deviceId, type, res.code, 'c', volts, [], 40);
    expect(r.tel.compileErrors).toEqual([]);
    check(r.tel.uartOutput, adc.map((p) => p.id));
  });

  // the Code panel offers assembly for RV32-core parts and for the ATmega328P register map (CodeStudioPanel ASM_ARCHS)
  it.runIf(type === 'mcu_rv32')('RV32 assembly drives a pin', () => {
    const p = gpio[0]!;
    const asm = `li t0, 0x40000000\nli t1, ${2 ** p.bit}\nsw t1, 0(t0)\nsw t1, 4(t0)\nloop: j loop`;
    const r = bench(deviceId, type, asm, 'asm', {}, [p.id], 8);
    expect(r.tel.compileErrors).toEqual([]);
    expect(r.now(p.id)).toBeGreaterThan(vdd * 0.9);
  });

  it.runIf(['avr_atmega328p', 'avr_nano', 'avr_leonardo'].includes(arch))('AVR assembly is assembled and flashed onto D13', () => {
    const res = assembleAvr('sbi DDRB, 5\nsbi PORTB, 5\nhere: rjmp here');
    expect(res.errors).toEqual([]);
    const r = bench(deviceId, type, '', 'c', {}, ['d13'], 4, { firmwareData: buildIntelHex(res.bytes), firmwareFormat: 'hex' });
    expect(r.now('d13')).toBeGreaterThan(4.5);
  });
});
