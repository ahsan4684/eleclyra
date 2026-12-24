import { describe, expect, it } from 'vitest';
import { compileNetlist } from '../../src/engine/netlist.ts';
import {
  buildProtocolLab,
  i2cConverterLabParts,
  i2cLabParts,
  oneWireSpiLabParts,
  PROTOCOL_SENSOR_PRESETS,
} from '../../src/engine/protocolPresets.ts';
import type { CircuitDocument } from '../../src/engine/types.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';

/**
 * Full co-simulation: real RV32 firmware bit-bangs I2C / SPI / 1-Wire through the MNA solver and the digital
 * engine into the protocol targets. Nothing is stubbed - the UART text the firmware prints is the proof.
 */
function run(doc: CircuitDocument, until: (uart: string) => boolean, maxSimSec: number, chunkSec = 0.005) {
  const kernel = new SimulationKernel(structuredClone(doc));
  let uart = '';
  let simT = 0;
  while (simT < maxSimSec) {
    const snap = kernel.advance(chunkSec, 2000, 1e9);
    simT += chunkSec;
    uart = snap.mcuStates['mcu1']?.uartOutput ?? '';
    if (until(uart)) break;
  }
  return { kernel, uart, simT, snap: kernel.getSnapshot() };
}

describe('auto-wired protocol labs have exactly the intended connectivity', () => {
  for (const [name, lab] of [
    ['i2c', i2cLabParts()],
    ['i2c-converter', i2cConverterLabParts()],
    ['onewire-spi', oneWireSpiLabParts()],
  ] as const) {
    it(`${name}: every net connects exactly its pins and nothing else`, () => {
      const doc = buildProtocolLab(name, lab);
      const net = compileNetlist(doc.components, doc.wires);
      expect(net.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const nodeOf = (c: string, p: string) => net.pinToNode[`${c}:${p}`];
      const seen = new Map<number, string>();
      for (const n of lab.nets) {
        const first = nodeOf(n.pins[0]![0], n.pins[0]![1]);
        expect(first, n.name).toBeDefined();
        for (const [c, p] of n.pins) expect(nodeOf(c, p), `${n.name} ${c}:${p}`).toBe(first);
        // two different nets must never share a node (GND is node 0 by ground symbol)
        const prev = seen.get(first!);
        expect(prev, `${n.name} merged with ${prev}`).toBeUndefined();
        seen.set(first!, n.name);
      }
    });
  }

  it('the presets are registered with valid documents', () => {
    expect(PROTOCOL_SENSOR_PRESETS.map((p) => p.id)).toEqual(['i2c-sensor-lab', 'i2c-converter-lab', 'onewire-spi-lab']);
  });
});

describe('I2C converter lab: digital → analog → digital through the solver', () => {
  it('MCP4725 volts are digitised by the ADS1115 and the PCF8574 sinks the LED', () => {
    const doc = buildProtocolLab('conv', i2cConverterLabParts());
    const net = compileNetlist(doc.components, doc.wires);
    const { uart, kernel } = run(doc, (u) => u.split('\n').filter((l) => l.startsWith('DAC=3072')).length >= 2, 3, 0.005);
    const rows = uart
      .split('\n')
      .map((l) => /^DAC=(\d+) ADC_mV=(-?\d+) PCF=(\d+)$/.exec(l)) // the last line may still be printing
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => ({ code: Number(m[1]), mv: Number(m[2]), pcf: Number(m[3]) }));
    expect(rows.length).toBeGreaterThanOrEqual(5);
    const expectMv = (code: number) => (3300 * code) / 4096;
    for (const r of rows) {
      expect(Math.abs(r.mv - expectMv(r.code)), `code ${r.code}`).toBeLessThanOrEqual(6);
    }
    expect(rows.filter((r) => r.code === 1024).every((r) => r.pcf === 254)).toBe(true);
    expect(rows.filter((r) => r.code === 2048).every((r) => r.pcf === 255)).toBe(true);
    expect(rows.filter((r) => r.code === 3072).every((r) => r.pcf === 253)).toBe(true);

    // The DAC output is a real node in the solver: its voltage matches the last written code
    const v = kernel.getSnapshot().nodeVoltages[net.pinToNode['dac:out']!]!;
    expect(v).toBeGreaterThan(0.7);
    expect(v).toBeLessThan(2.6);
  }, 240_000);
});

describe('1-Wire + SPI lab firmware ↔ DS18B20 / MAX6675 / MCP3008', () => {
  // finished lines only: the run can stop while the last line is still being printed
  const lines = (uart: string, prefix: string) => uart.split('\n').slice(0, -1).filter((l) => l.startsWith(prefix));

  it('reads a CRC-checked DS18B20, a MAX6675 and an MCP3008 over real timing', () => {
    const doc = buildProtocolLab('ow-spi', oneWireSpiLabParts());
    const { uart } = run(doc, (u) => lines(u, 'MCP3008').length >= 2, 4, 0.01);
    expect(uart).toContain('1-Wire + SPI lab ready');
    for (const l of lines(uart, 'DS18B20')) expect(l).toBe('DS18B20 T=21.50 C (CRC ok)');
    for (const l of lines(uart, 'MAX6675')) expect(l).toBe('MAX6675 T=312.25 C');
    for (const l of lines(uart, 'MCP3008')) {
      const code = Number(/CH0=(\d+)/.exec(l)![1]);
      expect(Math.abs(code - 512)).toBeLessThanOrEqual(2);
    }
  }, 240_000);

  it('follows live edits: sub-zero temperature, thermocouple fault and a moved potentiometer', () => {
    const doc = buildProtocolLab('ow-spi-live', oneWireSpiLabParts());
    const kernel = new SimulationKernel(structuredClone(doc));
    const uartAfter = (marker: string, maxSec: number): string => {
      for (let t = 0; t < maxSec; t += 0.01) {
        const snap = kernel.advance(0.01, 2000, 1e9);
        const u = snap.mcuStates['mcu1']?.uartOutput ?? '';
        if (u.split('\n').filter((l) => l.startsWith(marker)).length >= 1) return u;
      }
      return kernel.getSnapshot().mcuStates['mcu1']?.uartOutput ?? '';
    };
    uartAfter('MCP3008', 3); // finish the first loop
    const edit = (id: string, props: Record<string, number | string | boolean>) => {
      const c = doc.components.find((x) => x.id === id)!;
      Object.assign(c.props, props);
      kernel.loadDocument(structuredClone(doc), false);
    };
    edit('ds', { tempC: -10.5 });
    edit('tc', { open: true });
    edit('pot', { wiper: 0.75 }); // wiper position is measured from terminal 1 (3.3 V), so 0.75 → 25 % of the rail
    const u0 = kernel.getSnapshot().mcuStates['mcu1']!.uartOutput.split('\n').length;
    // run until a complete new loop (all three lines) has been printed after the edits
    let uart = '';
    for (let t = 0; t < 4; t += 0.01) {
      uart = kernel.advance(0.01, 2000, 1e9).mcuStates['mcu1']!.uartOutput;
      if (uart.split('\n').length >= u0 + 4) break;
    }
    const tail = uart.split('\n').slice(u0).join('\n'); // only lines printed after the edits
    expect(tail).toContain('DS18B20 T=-10.50 C (CRC ok)');
    expect(tail).toContain('MAX6675 T=open thermocouple');
    const code = Number(/MCP3008 CH0=(\d+)/.exec(tail)![1]);
    expect(Math.abs(code - 256)).toBeLessThanOrEqual(3);
  }, 240_000);
});

describe('I2C sensor lab firmware ↔ real I2C targets', () => {
  const lines = (uart: string, prefix: string) => uart.split('\n').filter((l) => l.startsWith(prefix));

  it('reads every sensor with correct values over real I2C bits', () => {
    const doc = buildProtocolLab('i2c', i2cLabParts());
    // three full firmware loops: the EEPROM boot counter must reach 3 and the RTC must have moved on
    const { uart } = run(doc, (u) => lines(u, 'AT24C256').length >= 3 && lines(u, 'BH1750').length >= 3, 6);
    expect(uart).toContain('I2C sensor lab ready');

    // BMP280: calibration trim + raw ADC + datasheet integer compensation done by *firmware*
    for (const l of lines(uart, 'BMP280')) expect(l).toMatch(/^BMP280 T=23\.(49|50|51) C$/);

    // MPU6050: ±2 g range → 16384 LSB/g; set via props (0.25, -0.5, 0.8 g)
    const mpu = lines(uart, 'MPU6050')[0]!;
    const [x, y, z] = [...mpu.matchAll(/[xyz]=(-?\d+)/g)].map((m) => Number(m[1]));
    expect(Math.abs(x! - 4096)).toBeLessThanOrEqual(1);
    expect(Math.abs(y! + 8192)).toBeLessThanOrEqual(1);
    expect(Math.abs(z! - 13107)).toBeLessThanOrEqual(1);

    // AT24C256: non-volatile counter incremented through real writes, with ACK polling during the 5 ms cycle
    const boots = lines(uart, 'AT24C256').map((l) => Number(/boot count=(\d+)/.exec(l)![1]));
    expect(boots.slice(0, 3)).toEqual([1, 2, 3]);
    for (const l of lines(uart, 'AT24C256')) {
      const polls = Number(/ACK polls=(\d+)/.exec(l)![1]);
      expect(polls).toBeGreaterThanOrEqual(1); // the part really NACKs while it programs
      expect(polls).toBeLessThan(100);
    }

    // BH1750: 340 lx → raw 408 → 340 lx back through the firmware's raw*10/12
    const lux = Number(/lux=(\d+)/.exec(lines(uart, 'BH1750')[0]!)![1]);
    expect(Math.abs(lux - 340)).toBeLessThanOrEqual(3);

    // DS3231 really counts simulated seconds (starts at 00:00:00)
    const secs = lines(uart, 'DS3231').map((l) => Number(/:(\d+)$/.exec(l)![1]));
    expect(secs[0]).toBe(0);
    expect(secs[secs.length - 1]!).toBeGreaterThanOrEqual(1);
  }, 240_000);

  it('a missing part NACKs: removing the BMP280 makes the firmware report it', () => {
    const lab = i2cLabParts();
    lab.components = lab.components.filter((c) => c.id !== 'bmp');
    lab.nets = lab.nets.map((n) => ({ ...n, pins: n.pins.filter(([c]) => c !== 'bmp') }));
    const doc = buildProtocolLab('i2c-nobmp', lab);
    const { uart } = run(doc, (u) => u.includes('DS3231 time'), 3);
    // nothing answers on 0x76 → address NACK is reported, while the other parts keep working
    expect(uart).toContain('BMP280 NACK');
    expect(uart).toMatch(/DS3231 time=0:0:0/);
  }, 120_000);
});
