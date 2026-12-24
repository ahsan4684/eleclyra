/** Every built-in demo, simulated, must visibly do what its name says. */
import { describe, expect, it } from 'vitest';
import { autoDetectChannelMapping, decodeAllProtocols } from '../analyzer/protocolDecoder.ts';
import { FEATURED_DEMOS, PRESET_CIRCUITS } from '../presets.ts';
import type { LogicSampleEvent } from '../types.ts';
import { SimulationKernel, type KernelSnapshot } from './simKernel.ts';

const load = (id: string) => new SimulationKernel(structuredClone(PRESET_CIRCUITS.find((p) => p.id === id)!.document));

/** Advances in `dt` chunks, up to `max` of them, until `done`; every chunk must converge. */
function run(k: SimulationKernel, dt: number, max: number, done: (s: KernelSnapshot) => boolean = () => false) {
  let snap = k.getSnapshot();
  const snaps: KernelSnapshot[] = [];
  const samples: LogicSampleEvent[] = [];
  for (let i = 0; i < max; i++) {
    snap = k.advance(dt, 2000, 5000);
    expect(snap.converged, `converged at t=${snap.simTime}`).toBe(true);
    snaps.push(snap);
    samples.push(...snap.logicSamples);
    if (done(snap)) break;
  }
  return { snap, snaps, samples };
}

const uart = (s: KernelSnapshot) => s.mcuStates['mcu1']?.uartOutput ?? '';
const bright = (s: KernelSnapshot, id: string) => s.componentTelemetry[id]?.brightness ?? 0;
const volts = (s: KernelSnapshot, pin: string) => s.nodeVoltages[s.netlist.pinToNode[pin]!]!;
const span = (v: number[]) => Math.max(...v) - Math.min(...v);
const segments = (s: KernelSnapshot) =>
  (s.componentTelemetry['seg1']?.pinCurrents ?? []).slice(0, 7).map((i) => (Math.abs(i) > 0.001 ? '1' : '0')).join('');

const blinks = (snaps: KernelSnapshot[], id: string) => {
  const b = snaps.map((s) => bright(s, id));
  expect(Math.max(...b), `${id} lights`).toBeGreaterThan(0.2);
  expect(Math.min(...b), `${id} goes dark`).toBeLessThan(0.05);
};

const prints = (id: string, lines: RegExp[], max = 600) => {
  const { snap, samples, snaps } = run(load(id), 0.01, max, (s) => lines.every((r) => r.test(uart(s))));
  for (const r of lines) expect(uart(snap)).toMatch(r);
  return { snap, samples, snaps };
};

const checks: Record<string, () => void> = {
  'mcu-pwm-blink': () => {
    const k = load('mcu-pwm-blink');
    let seen = 0;
    const { snaps } = run(k, 0.01, 300, (s) => {
      seen |= bright(s, 'led_blink') > 0.2 ? 1 : bright(s, 'led_blink') < 0.05 ? 2 : 0;
      return seen === 3;
    });
    blinks(snaps, 'led_blink');
    expect(volts(snaps.at(-1)!, 'c_filt:a')).toBeGreaterThan(1.5);
  },
  'fpga-verilog-counter': () => {
    const { snaps } = run(load('fpga-verilog-counter'), 0.1, 60);
    expect(new Set(snaps.map((s) => s.fpgaStates['fpga1']?.regValues['count'])).size).toBeGreaterThanOrEqual(8);
    expect(new Set(snaps.map(segments)).size).toBeGreaterThanOrEqual(8);
  },
  'mixed-signal-adc-mosfet': () => {
    const doc = structuredClone(PRESET_CIRCUITS.find((p) => p.id === 'mixed-signal-adc-mosfet')!.document);
    const k = new SimulationKernel(doc);
    const led = doc.components.find((c) => c.type === 'led')!.id;
    const at = (wiper: number) => {
      doc.components.find((c) => c.id === 'pot1')!.props.wiper = wiper;
      k.loadDocument(doc, false);
      const { snaps } = run(k, 0.001, 30);
      return snaps.reduce((sum, s) => sum + bright(s, led), 0) / snaps.length;
    };
    expect(at(0.9)).toBeGreaterThan(at(0.1) + 0.1);
  },
  'ac-rectifier-filter': () => {
    const { snaps } = run(load('ac-rectifier-filter'), 0.001, 40);
    const out = snaps.slice(15).map((s) => volts(s, 'd1:k'));
    expect(Math.min(...out)).toBeGreaterThan(2.5);
    expect(span(out)).toBeLessThan(2);
    expect(Math.min(...snaps.map((s) => volts(s, 'd1:a')))).toBeLessThan(-3);
  },
  'bjt-astable-multivibrator': () => {
    const { snaps } = run(load('bjt-astable-multivibrator'), 0.01, 150);
    const late = snaps.slice(50);
    blinks(late, 'led1');
    blinks(late, 'led2');
    const q1 = late.map((s) => volts(s, 'q1:c') > volts(s, 'q2:c'));
    expect(q1.filter((v, i) => i && v !== q1[i - 1]).length).toBeGreaterThanOrEqual(2);
  },
  'protocol-bus-lab': () => {
    const { snap, samples } = run(load('protocol-bus-lab'), 0.009, 5);
    const d = decodeAllProtocols(snap.logicChannels, samples, autoDetectChannelMapping(snap.logicChannels, samples));
    for (const p of ['UART', 'I2C', 'SPI']) expect(d.map((x) => x.protocol)).toContain(p);
  },
  'avr-led-pwm-demo': () => {
    const k = load('avr-led-pwm-demo');
    let seen = 0;
    const { snaps } = run(k, 0.005, 600, (s) => {
      seen |= bright(s, 'led_blink') > 0.2 ? 1 : bright(s, 'led_blink') < 0.05 ? 2 : 0;
      return seen === 3 && s.simTime > 0.05;
    });
    blinks(snaps, 'led_blink');
    expect(uart(snaps.at(-1)!)).toContain('ATmega328P PWM');
    const amps = snaps.map((s) => Math.abs(s.componentTelemetry['l_motor']?.pinCurrents?.[0] ?? 0));
    expect(Math.max(...amps), 'motor current').toBeGreaterThan(0.05);
  },
  'mcu-fpga-spi-demo': () => {
    const { snap, samples, snaps } = run(load('mcu-fpga-spi-demo'), 0.0005, 60);
    expect(uart(snap)).toContain('SPI TX=55 RX=165');
    const d = decodeAllProtocols(snap.logicChannels, samples, autoDetectChannelMapping(snap.logicChannels, samples));
    expect(d.find((p) => p.protocol === 'SPI')?.summary).toContain('0xA5');
    expect(snaps.some((s) => segments(s).includes('1'))).toBe(true);
  },
  'opamp-oscillator-demo': () => {
    const { snaps } = run(load('opamp-oscillator-demo'), 0.001, 40);
    const input = span(snaps.map((s) => volts(s, 'gen1:pos')));
    expect(span(snaps.map((s) => volts(s, 'op1:out')))).toBeGreaterThan(Math.max(6, input));
  },
  'i2c-sensor-lab': () => {
    prints('i2c-sensor-lab', [/BMP280 T=23\.\d+ C/, /DS3231 time=\d+:/, /MPU6050 acc raw x=-?\d/, /AT24C256 boot count=\d/, /BH1750 lux=3\d\d/]);
  },
  'i2c-converter-lab': () => {
    const { snaps } = prints('i2c-converter-lab', [/(DAC=\d+ ADC_mV=\d+ PCF=\d+[\s\S]*){4}/]);
    const rows = [...uart(snaps.at(-1)!).matchAll(/DAC=(\d+) ADC_mV=(\d+)/g)];
    expect(new Set(rows.map((r) => r[1])).size).toBeGreaterThan(2);
    for (const r of rows) expect(Math.abs(Number(r[2]) - (Number(r[1]) * 3300) / 4096)).toBeLessThan(60);
    blinks(snaps, 'led1');
  },
  'onewire-spi-lab': () => {
    prints('onewire-spi-lab', [/DS18B20 T=21\.50 C \(CRC ok\)/, /MAX6675 T=312\.25 C/, /MCP3008 CH0=5\d\d/]);
  },
  'micropython-blink': () => {
    const { snaps } = prints('micropython-blink', [/blink 3/]);
    blinks(snaps, 'led1');
  },
  'wire-lcd-hello': () => {
    const { snap } = prints('wire-lcd-hello', [/LCD ready/]);
    const first = run(load('wire-lcd-hello'), 0.01, 100).snap;
    expect(JSON.stringify(first)).toContain('Hello, Eleclyra');
    expect(snap.mcuStates['mcu1']?.compiled).toBe(true);
  },
  'serial-input-led': () => {
    const k = load('serial-input-led');
    run(k, 0.01, 2);
    k.serialWrite('mcu1', '1');
    expect(bright(run(k, 0.01, 3).snap, 'led1')).toBeGreaterThan(0.1);
    k.serialWrite('mcu1', '0');
    const off = run(k, 0.01, 3).snap;
    expect(bright(off, 'led1')).toBeLessThan(0.05);
    expect(uart(off)).toContain('LED off');
  },
  'python-class-blink': () => {
    const { snaps } = prints('python-class-blink', [/fast 6/, /slow 2/]);
    blinks(snaps, 'led1');
    blinks(snaps, 'led2');
  },
  'water-level-alarm': () => {
    const doc = structuredClone(PRESET_CIRCUITS.find((p) => p.id === 'water-level-alarm')!.document);
    const k = new SimulationKernel(doc);
    const wet = run(k, 0.01, 60).snap;
    expect(bright(wet, 'led1')).toBeGreaterThan(0.1);
    expect(uart(wet)).toMatch(/Water=\d{3}/);
    doc.components.find((c) => c.id === 'water')!.props.levelPct = 0;
    k.loadDocument(doc, false);
    expect(bright(run(k, 0.01, 60).snap, 'led1')).toBeLessThan(0.05);
  },
  'fpga-display-ticks': () => {
    const { snap, snaps } = run(load('fpga-display-ticks'), 0.05, 40);
    blinks(snaps, 'led1');
    expect(snap.fpgaStates['fpga1']?.displayLog).toContain('tick 3');
  },
  'cd4060-blinker': () => {
    const { snaps } = run(load('cd4060-blinker'), 0.02, 60);
    blinks(snaps, 'led1');
    blinks(snaps, 'led2');
  },
};

describe('every built-in demo does what its name says', () => {
  it('has a behaviour check for each preset and featured demo', () => {
    expect(Object.keys(checks).sort()).toEqual(PRESET_CIRCUITS.map((p) => p.id).sort());
    for (const d of FEATURED_DEMOS) expect(checks).toHaveProperty([d.id]);
  });

  it.each(PRESET_CIRCUITS.map((p) => p.id))(
    '%s',
    (id) => {
      const net = load(id).getSnapshot().netlist;
      expect(net.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      checks[id]!();
    },
    90_000,
  );
});
