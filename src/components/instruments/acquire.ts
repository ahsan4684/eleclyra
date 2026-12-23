/** Turns the raw probe frames into the record the oscilloscope screen shows (trigger alignment, modes). */
import type { ProbeSampleFrame } from '../../engine/types.ts';
import { spectrum, type Spectrum } from '../../analysis/fft.ts';
import { findTrigger, resample, type Slope, type Trace } from './measure.ts';

export type TriggerMode = 'auto' | 'normal' | 'single';

export interface AcquireSettings {
  mode: TriggerMode;
  slope: Slope;
  source: number;
  level: number;
  /** Where the trigger instant sits on the screen (0 = left edge, 1 = right edge) */
  position: number;
  windowSec: number;
}

export interface Capture {
  frames: ProbeSampleFrame[];
  startT: number;
  endT: number;
  /** Trigger instant, null for a free-running record */
  triggerT: number | null;
}

export type AcquireState = 'auto' | 'triggered' | 'waiting' | 'armed' | 'stopped';

export interface Acquisition {
  capture: Capture | null;
  state: AcquireState;
}

/** Index of the last frame at or before `t` (0 when all are later). */
export function indexAt(frames: ProbeSampleFrame[], t: number): number {
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid]!.t <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The finite samples of one channel from frame `from` to frame `to` (both included). */
export function channelTrace(frames: ProbeSampleFrame[], ch: number, from = 0, to = frames.length - 1): Trace & { t: number[]; v: number[] } {
  const t: number[] = [];
  const v: number[] = [];
  for (let i = Math.max(0, from); i <= to && i < frames.length; i++) {
    const x = frames[i]!.voltages[ch]!;
    if (!Number.isFinite(x)) continue;
    t.push(frames[i]!.t);
    v.push(x);
  }
  return { t, v };
}

function record(frames: ProbeSampleFrame[], startT: number, endT: number, triggerT: number | null): Capture {
  const from = indexAt(frames, startT);
  const to = Math.min(frames.length - 1, indexAt(frames, endT) + 1);
  return { frames: frames.slice(from, to + 1), startT, endT, triggerT };
}

/**
 * One acquisition step.
 * auto: trigger when possible, otherwise roll freely. normal: keep the previous record until the next trigger.
 * single: wait for the first trigger after `armT`, then stop on it.
 */
export function acquire(
  frames: ProbeSampleFrame[],
  s: AcquireSettings,
  previous: Capture | null,
  armT: number,
): Acquisition {
  if (frames.length < 2) return { capture: null, state: s.mode === 'auto' ? 'auto' : s.mode === 'normal' ? 'waiting' : 'armed' };
  const latest = frames[frames.length - 1]!.t;
  // A simulation reset restarts time: a record from the "future" is stale
  const held = previous && previous.endT <= latest + s.windowSec ? previous : null;

  const post = s.windowSec * (1 - s.position);
  const maxT = latest - post;
  let minT = latest - s.windowSec * 2.5 - post;
  if (s.mode === 'single') minT = Math.max(minT, armT > latest ? -Infinity : armT);
  const from = indexAt(frames, minT - s.windowSec * 0.5);
  const hit = findTrigger(channelTrace(frames, s.source, from), s.level, s.slope, minT, maxT);

  if (hit !== null) {
    const startT = hit - s.windowSec * s.position;
    return { capture: record(frames, startT, startT + s.windowSec, hit), state: s.mode === 'single' ? 'stopped' : 'triggered' };
  }
  if (s.mode === 'auto') return { capture: record(frames, latest - s.windowSec, latest, null), state: 'auto' };
  return { capture: held, state: s.mode === 'normal' ? 'waiting' : 'armed' };
}

/** Amplitude spectrum of one channel over the newest samples (resampled to a uniform power-of-two record). */
export function channelSpectrum(frames: ProbeSampleFrame[], ch: number, maxPoints = 8192): Spectrum | null {
  const trace = channelTrace(frames, ch);
  const n = trace.t.length;
  if (n < 64) return null;
  const dt = (trace.t[n - 1]! - trace.t[0]!) / (n - 1);
  if (!(dt > 0)) return null;
  let size = 64;
  while (size * 2 <= Math.min(n, maxPoints)) size *= 2;
  const end = trace.t[n - 1]! + dt;
  return spectrum(resample(trace, end - size * dt, end, size), 1 / dt);
}

/** Highest frequency of the FFT screen: the chosen span, or one that shows about ten harmonics. */
export function fftSpanOf(data: Spectrum, chosen: number): number {
  const nyquist = data.freq[data.freq.length - 1]!;
  if (chosen > 0) return Math.min(chosen, nyquist);
  if (!data.fundamental) return nyquist;
  const want = data.fundamental.freq * 10;
  const mag = 10 ** Math.floor(Math.log10(want));
  const step = [1, 2, 5, 10].find((s) => s * mag >= want * 0.999)!;
  return Math.min(step * mag, nyquist);
}

/** Bin amplitude (V peak) in dB relative to 1 V rms. */
export function toDbv(amplitude: number): number {
  return 20 * Math.log10(Math.max(amplitude / Math.SQRT2, 1e-9));
}
