/** Pure waveform math of the oscilloscope: automatic measurements, trigger search, acquisition and resampling. */

export interface Trace {
  t: ArrayLike<number>;
  v: ArrayLike<number>;
}

export interface Measurements {
  min: number;
  max: number;
  vpp: number;
  /** Time-weighted mean; over whole cycles when the signal is periodic */
  mean: number;
  /** True RMS including the DC part */
  rms: number;
  /** Hz; null when fewer than two rising edges are on record */
  freq: number | null;
  /** High time share of a period (0…1); null like `freq` */
  duty: number | null;
}

/** Signals smaller than this peak to peak are treated as DC (no frequency). */
const MIN_PERIODIC_VPP = 0.02;

export type Slope = 'rising' | 'falling';

/**
 * Interpolated instants where the trace crosses `level`. A crossing counts only after the signal has first been
 * `hysteresis` beyond the level on the other side, so noise on the level does not count twice.
 */
export function findCrossings(trace: Trace, level: number, slope: Slope, hysteresis: number): number[] {
  const { t, v } = trace;
  const sign = slope === 'rising' ? 1 : -1;
  const out: number[] = [];
  let armed = false;
  let cross = 0;
  let pending = false;
  for (let i = 0; i < v.length; i++) {
    const d = (v[i]! - level) * sign;
    if (d < 0 && i + 1 < v.length && (v[i + 1]! - level) * sign >= 0) {
      cross = t[i]! + ((t[i + 1]! - t[i]!) * -d) / ((v[i + 1]! - v[i]!) * sign);
      pending = true;
    }
    if (d <= -hysteresis) {
      armed = true;
    } else if (armed && pending && d >= 0 && d >= hysteresis) {
      out.push(cross);
      armed = false;
      pending = false;
    }
  }
  return out;
}

/** Linear interpolation of the trace at time `at`, clamped to its ends. */
export function valueAt(trace: Trace, at: number): number {
  const { t, v } = trace;
  const n = t.length;
  if (n === 0) return NaN;
  if (at <= t[0]!) return v[0]!;
  if (at >= t[n - 1]!) return v[n - 1]!;
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (t[mid]! <= at) lo = mid;
    else hi = mid;
  }
  const span = t[hi]! - t[lo]!;
  return span > 0 ? v[lo]! + ((v[hi]! - v[lo]!) * (at - t[lo]!)) / span : v[lo]!;
}

/** Trapezoidal mean and RMS between two instants. */
function integrate(trace: Trace, from: number, to: number): { mean: number; rms: number } {
  const { t, v } = trace;
  let prevT = from;
  let prevV = valueAt(trace, from);
  let s1 = 0;
  let s2 = 0;
  const step = (nextT: number, nextV: number) => {
    const dt = nextT - prevT;
    s1 += ((prevV + nextV) / 2) * dt;
    s2 += ((prevV * prevV + nextV * nextV) / 2) * dt;
    prevT = nextT;
    prevV = nextV;
  };
  for (let i = 0; i < t.length; i++) {
    if (t[i]! > from && t[i]! < to) step(t[i]!, v[i]!);
  }
  step(to, valueAt(trace, to));
  const span = to - from;
  if (!(span > 0)) return { mean: prevV, rms: Math.abs(prevV) };
  return { mean: s1 / span, rms: Math.sqrt(Math.max(0, s2 / span)) };
}

export function measure(trace: Trace): Measurements | null {
  const { t, v } = trace;
  const n = v.length;
  if (n < 2) return null;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < n; i++) {
    if (v[i]! < min) min = v[i]!;
    if (v[i]! > max) max = v[i]!;
  }
  const vpp = max - min;
  let from = t[0]!;
  let to = t[n - 1]!;
  let freq: number | null = null;
  let duty: number | null = null;

  if (vpp >= MIN_PERIODIC_VPP) {
    const mid = (min + max) / 2;
    const rises = findCrossings(trace, mid, 'rising', vpp * 0.1);
    if (rises.length >= 2) {
      from = rises[0]!;
      to = rises[rises.length - 1]!;
      freq = (rises.length - 1) / (to - from);
      const falls = findCrossings(trace, mid, 'falling', vpp * 0.1);
      let high = 0;
      let f = 0;
      for (let r = 0; r + 1 < rises.length; r++) {
        while (f < falls.length && falls[f]! <= rises[r]!) f++;
        if (f < falls.length && falls[f]! < rises[r + 1]!) high += falls[f]! - rises[r]!;
      }
      duty = high / (to - from);
    }
  }
  return { min, max, vpp, ...integrate(trace, from, to), freq, duty };
}

/**
 * Most recent trigger instant inside [minT, maxT], or null. The hysteresis is a small share of the signal so that
 * a slow noisy edge does not fire twice.
 */
export function findTrigger(trace: Trace, level: number, slope: Slope, minT: number, maxT: number): number | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < trace.v.length; i++) {
    const x = trace.v[i]!;
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  if (!(hi > lo)) return null;
  const hits = findCrossings(trace, level, slope, Math.min((hi - lo) * 0.02, 0.1));
  for (let i = hits.length - 1; i >= 0; i--) {
    const h = hits[i]!;
    if (h <= maxT && h >= minT) return h;
  }
  return null;
}

/** `count` equally spaced samples covering [from, to). */
export function resample(trace: Trace, from: number, to: number, count: number): Float64Array {
  const out = new Float64Array(count);
  const { t, v } = trace;
  const n = t.length;
  let j = 0;
  for (let i = 0; i < count; i++) {
    const at = from + ((to - from) * i) / count;
    while (j + 2 < n && t[j + 1]! <= at) j++;
    if (at <= t[0]!) out[i] = v[0]!;
    else if (at >= t[n - 1]!) out[i] = v[n - 1]!;
    else {
      const span = t[j + 1]! - t[j]!;
      out[i] = span > 0 ? v[j]! + ((v[j + 1]! - v[j]!) * (at - t[j]!)) / span : v[j]!;
    }
  }
  return out;
}

export function formatTime(sec: number): string {
  if (!Number.isFinite(sec)) return '—';
  const abs = Math.abs(sec);
  if (abs < 1e-9) return '0 s';
  if (abs < 1e-3) return `${(sec * 1e6).toFixed(abs < 1e-5 ? 1 : 0)} µs`;
  if (abs < 1) return `${(sec * 1e3).toFixed(2)} ms`;
  return `${sec.toFixed(3)} s`;
}

export function formatHz(hz: number | null): string {
  if (hz === null || !Number.isFinite(hz) || hz <= 0) return '—';
  if (hz >= 1e6) return `${(hz / 1e6).toFixed(3)} MHz`;
  if (hz >= 1000) return `${(hz / 1000).toFixed(3)} kHz`;
  return `${hz.toFixed(hz < 10 ? 2 : 1)} Hz`;
}

export function formatVolts(v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (Math.abs(v) < 0.0005) return '0.00 V';
  if (Math.abs(v) < 1) return `${(v * 1000).toFixed(0)} mV`;
  return `${v.toFixed(2)} V`;
}
