import { describe, expect, it } from 'vitest';
import { acquire, channelSpectrum, channelTrace, type AcquireSettings } from '../../src/components/instruments/acquire.ts';
import { barFraction, lcdCells } from '../../src/components/instruments/dmmFace.tsx';
import { pulseInfo, withTail } from '../../src/components/instruments/logicMath.ts';
import { findCrossings, measure } from '../../src/components/instruments/measure.ts';
import { parseSerial } from '../../src/components/instruments/serialParse.ts';
import type { ProbeSampleFrame } from '../../src/engine/types.ts';

const DT = 1 / 24000;
/** 1 kHz sine, 2 V amplitude on 1 V offset; channel 2 is a 25 % duty square wave. */
const frames: ProbeSampleFrame[] = Array.from({ length: 2400 }, (_, i) => ({
  t: i * DT,
  voltages: [1 + 2 * Math.sin((2 * Math.PI * 1000 * i) / 24000), i % 24 < 6 ? 5 : 0, NaN, NaN],
}));
const settings: AcquireSettings = { mode: 'auto', slope: 'rising', source: 0, level: 1, position: 0.5, windowSec: 0.01 };

describe('scope measurements', () => {
  it('reads a sine', () => {
    const m = measure(channelTrace(frames, 0))!;
    expect(m.vpp).toBeCloseTo(4, 2);
    expect(m.mean).toBeCloseTo(1, 2);
    expect(m.rms).toBeCloseTo(Math.sqrt(1 + 2), 2);
    expect(m.freq!).toBeCloseTo(1000, 0);
    expect(m.duty!).toBeCloseTo(0.5, 2);
  });
  it('reads frequency and duty of a pulse train and none for DC', () => {
    const m = measure(channelTrace(frames, 1))!;
    expect(m.freq!).toBeCloseTo(1000, 0);
    expect(m.duty!).toBeCloseTo(0.25, 2);
    expect(measure({ t: [0, 1, 2], v: [3, 3, 3] })!.freq).toBeNull();
  });
  it('ignores noise smaller than the hysteresis', () => {
    expect(findCrossings({ t: [0, 1, 2, 3, 4, 5], v: [0, 1.05, 0.98, 1.02, 2, 2] }, 1, 'rising', 0.5)).toHaveLength(1);
  });
  it('triggers on the rising edge at the chosen position', () => {
    const a = acquire(frames, settings, null, 0);
    expect(a.state).toBe('triggered');
    const hit = a.capture!.triggerT!;
    expect((hit * 1000) % 1).toBeCloseTo(0, 2);
    expect(hit - a.capture!.startT).toBeCloseTo(0.005, 9);
  });
  it('rolls in auto and waits in normal when the level is out of reach', () => {
    expect(acquire(frames, { ...settings, level: 9 }, null, 0).state).toBe('auto');
    expect(acquire(frames, { ...settings, level: 9, mode: 'normal' }, null, 0)).toEqual({ capture: null, state: 'waiting' });
    expect(acquire(frames, { ...settings, mode: 'single' }, null, 0.05).capture!.triggerT!).toBeGreaterThanOrEqual(0.05);
  });
  it('finds the tone with the FFT', () => {
    const s = channelSpectrum(frames, 0)!;
    expect(s.fundamental!.freq).toBeCloseTo(1000, -1);
    expect(s.fundamental!.amplitude).toBeCloseTo(2, 1);
  });
});

describe('logic, serial and meter helpers', () => {
  const samples = [{ t: 0, bits: 0 }, { t: 1, bits: 1 }, { t: 2, bits: 0 }, { t: 5, bits: 1 }];
  it('measures the pulse under the cursor', () => {
    expect(pulseInfo(samples, 0, 1.5)).toEqual({ level: 1, width: 1, period: 4, duty: 0.25 });
    expect(pulseInfo(samples, 0, 0.5)!.width).toBeNull();
  });
  it('adds an idle tail only after the last change', () => {
    expect(withTail(samples, 7).at(-1)).toEqual({ t: 7, bits: 1 });
    expect(withTail(samples, 5)).toBe(samples);
  });
  it('parses printed numbers', () => {
    const s = parseSerial([{ t: 0, text: 'temp:23.5 hum=40' }, { t: 1, text: 'temp:24 hum=41' }]);
    expect(s.map((x) => [x.name, x.v])).toEqual([['temp', [23.5, 24]], ['hum', [40, 41]]]);
    expect(parseSerial([{ t: 0, text: '1,2 ready v2' }]).map((x) => x.v)).toEqual([[1], [2]]);
  });
  it('lays out LCD digits and the bar graph', () => {
    expect(lcdCells('5.00').map((c) => c.dot)).toEqual([true, false, false]);
    expect(lcdCells('OL')[1]!.segments).toBe('def');
    expect(barFraction(-3, 6, false)).toBe(0.5);
    expect(barFraction(0, 6, true)).toBe(1);
  });
});
