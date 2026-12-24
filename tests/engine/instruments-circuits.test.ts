import { describe, expect, it } from 'vitest';
import { channelSpectrum, channelTrace } from '../../src/components/instruments/acquire.ts';
import { pulseInfo, withTail } from '../../src/components/instruments/logicMath.ts';
import { measure } from '../../src/components/instruments/measure.ts';
import { decodeUart, estimateUartBaud } from '../../src/engine/analyzer/protocolDecoder.ts';
import { getAllWorldPins } from '../../src/engine/catalog.ts';
import { createEmptyProbes } from '../../src/engine/presets.ts';
import type { ComponentType, LogicSampleEvent, PlacedComponent, ProbeSampleFrame, PropValue } from '../../src/engine/types.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';

type Spec = [id: string, type: ComponentType, props?: Record<string, PropValue>];

/** Generator, ground and the given parts, simulated with probes on the listed pins. */
function run(specs: Spec[], links: Array<[string, string]>, probeKeys: string[], seconds: number) {
  const components: PlacedComponent[] = specs.map(([id, type, props], i) => ({
    id, type, label: id, x: i * 260, y: ((i * i * 130) % 970) + i * 10, rotation: 0, props: { ...(props ?? {}) },
  }));
  const pos = (key: string) => {
    const [cid, pid] = key.split(':');
    const p = getAllWorldPins(components.find((c) => c.id === cid)!).find((q) => q.pinId === pid)!;
    return { x: p.x, y: p.y };
  };
  const wires = links.map(([a, b], i) => ({ id: `w${i}`, points: [pos(a), pos(b)] }));
  const probes = createEmptyProbes().map((p, i) => ({ ...p, targetKey: probeKeys[i] ?? null }));
  const kernel = new SimulationKernel({ version: 1, name: 'bench', components, wires, probes });
  const frames: ProbeSampleFrame[] = [];
  const logic: LogicSampleEvent[] = [];
  let now = 0;
  for (let t = 0; t < seconds - 1e-9; t += 0.002) {
    const snap = kernel.advance(0.002, 400, 5000);
    frames.push(...snap.probeFrames);
    logic.push(...snap.logicSamples);
    now = frames[frames.length - 1]!.t;
  }
  return { frames, logic, now };
}

const gen = (props: Record<string, PropValue>): Spec => ['V', 'func_gen', { amplitude: 5, frequency: 100, offset: 0, ...props }];
const loaded: Array<[string, string]> = [['V:pos', 'R:a'], ['R:b', 'G:gnd'], ['V:neg', 'G:gnd']];
const scope = (props: Record<string, PropValue>) => {
  const r = run([gen(props), ['R', 'resistor', { resistance: 1000 }], ['G', 'ground']], loaded, ['V:pos'], 0.1);
  return { m: measure(channelTrace(r.frames, 0))!, frames: r.frames };
};

describe('oscilloscope on the signal generator', () => {
  it.each([
    ['sine', 5 / Math.SQRT2],
    ['square', 5],
    ['triangle', 5 / Math.sqrt(3)],
    ['sawtooth', 5 / Math.sqrt(3)],
  ])('reads %s', (waveform, rms) => {
    const { m } = scope({ waveform });
    expect(m.vpp).toBeCloseTo(10, 0);
    expect(m.freq!).toBeCloseTo(100, 0);
    expect(m.rms).toBeCloseTo(rms, 1);
    expect(m.mean).toBeCloseTo(0, 1);
  });
  it('reads pulse duty, offset and the FFT tone', () => {
    const p = scope({ waveform: 'pulse', duty: 0.25 });
    expect(p.m.duty!).toBeCloseTo(0.25, 2);
    expect(p.m.mean).toBeCloseTo(1.25, 1);
    const s = scope({ waveform: 'sine', offset: 2 });
    expect(s.m.mean).toBeCloseTo(2, 1);
    expect(channelSpectrum(s.frames, 0)!.fundamental!.freq).toBeCloseTo(100, -1);
  });
  it('reads an RC low-pass at its corner frequency', () => {
    const r = run(
      [gen({ waveform: 'sine' }), ['R', 'resistor', { resistance: 1591.55 }], ['C', 'capacitor', { capacitance: 1e-6 }], ['G', 'ground']],
      [['V:pos', 'R:a'], ['R:b', 'C:a'], ['C:b', 'G:gnd'], ['V:neg', 'G:gnd']],
      ['R:b'],
      0.1,
    );
    const settled = r.frames.filter((f) => f.t > 0.05);
    expect(measure(channelTrace(settled, 0))!.vpp / 10).toBeCloseTo(Math.SQRT1_2, 2);
  });
});

describe('logic analyzer on the signal generator', () => {
  it('measures a pulse train and decodes a UART byte', () => {
    const bit = 1 / 1200;
    // idle, start, 0x55 LSB first, stop, idle
    const levels = [1, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 1, 1];
    const pwl = levels.map((l, i) => `${(i * bit).toFixed(7)} ${l * 5} ${((i + 1) * bit - 1e-6).toFixed(7)} ${l * 5}`).join(', ');
    const { logic, now } = run(
      [gen({ waveform: 'pwl', pwl }), ['P', 'logic_probe'], ['G', 'ground']],
      [['V:pos', 'P:in'], ['V:neg', 'G:gnd']],
      [],
      0.014,
    );
    const samples = withTail(logic, now);
    expect(estimateUartBaud(samples, 0)).toBe(1200);
    expect(decodeUart(samples, 0, 0, 'TX').map((p) => p.bytes![0])).toEqual([0x55]);
    const pulse = pulseInfo(samples, 0, 3.5 * bit)!;
    expect(Math.abs(pulse.width! - bit)).toBeLessThan(1e-4); // edges land on simulator time steps
    expect(pulse.duty!).toBeCloseTo(0.5, 1);
  });
});
