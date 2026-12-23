import type { PlacedComponent, WaveformType } from '../types.ts';
import { evalWaveform } from '../mna/devices.ts';

export type PwlPoint = [t: number, v: number];

const SUFFIX: Record<string, number> = { p: 1e-12, n: 1e-9, u: 1e-6, µ: 1e-6, m: 1e-3, k: 1e3, meg: 1e6, g: 1e9 };
const NUMBER = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(meg|[pnuµmkg])?[sva]?$/i;
export const MAX_PWL_POINTS = 1000;

/** `10`, `2.5m`, `3us`, `1meg` … or NaN. As in SPICE, `M` is milli and `meg` is mega. */
export function parseSi(token: string): number {
  const m = NUMBER.exec(token);
  if (!m) return NaN;
  return Number(m[1]) * (m[2] ? SUFFIX[m[2].toLowerCase()]! : 1);
}

const pwlCache = new Map<string, PwlPoint[] | null>();

/** Parses "t0 v0, t1 v1, …" (times must not decrease). Returns null when the text is not a valid point list. */
export function parsePwl(text: string): PwlPoint[] | null {
  const hit = pwlCache.get(text);
  if (hit !== undefined) return hit;
  const tokens = text.slice(0, 20000).split(/[\s,;:()]+/).filter(Boolean);
  let points: PwlPoint[] | null = [];
  if (tokens.length < 2 || tokens.length % 2 !== 0 || tokens.length > MAX_PWL_POINTS * 2) points = null;
  for (let i = 0; points && i < tokens.length; i += 2) {
    const t = parseSi(tokens[i]!);
    const v = parseSi(tokens[i + 1]!);
    const prev = points[points.length - 1];
    if (!Number.isFinite(t) || !Number.isFinite(v) || t < 0 || (prev && t < prev[0])) points = null;
    else points.push([t, v]);
  }
  if (pwlCache.size >= 64) pwlCache.clear();
  pwlCache.set(text, points);
  return points;
}

/** Linear interpolation; holds the first / last value outside the list, or repeats with the last time as period. */
export function evalPwl(points: PwlPoint[], t: number, repeat: boolean): number {
  const last = points[points.length - 1]!;
  const x = repeat && last[0] > 0 ? t % last[0] : t;
  if (x >= last[0]) return last[1];
  if (x <= points[0]![0]) return points[0]![1];
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid]![0] <= x) lo = mid;
    else hi = mid;
  }
  const [t0, v0] = points[lo]!;
  const [t1, v1] = points[hi]!;
  return t1 === t0 ? v1 : v0 + ((v1 - v0) * (x - t0)) / (t1 - t0);
}

const num = (comp: PlacedComponent, key: string, fallback: number): number => {
  const v = Number(comp.props[key] ?? fallback);
  return Number.isFinite(v) ? v : fallback;
};

/** Periodic shape of a generator, including phase shift and PWL. `amplitude` and `offset` are in volts or amps. */
export function shapeValue(comp: PlacedComponent, t: number, amplitude: number, offset: number): number {
  const waveform = String(comp.props.waveform ?? 'sine');
  if (waveform === 'pwl') {
    const points = parsePwl(String(comp.props.pwl ?? ''));
    return offset + (points ? evalPwl(points, t, Boolean(comp.props.pwlRepeat)) : 0);
  }
  const frequency = num(comp, 'frequency', 120);
  const shift = num(comp, 'phase', 0) / 360 / Math.max(0.01, frequency);
  const known = ['sine', 'square', 'triangle', 'sawtooth', 'pulse'].includes(waveform) ? (waveform as WaveformType) : 'sine';
  return evalWaveform(known, t + shift, frequency, amplitude, offset, num(comp, 'duty', 0.5));
}

/** Uniform (0,1) value that depends only on (seed, index), so repeated solves of one time step agree. */
function hash01(seed: number, index: number): number {
  let h = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(index | 0, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  h ^= h >>> 16;
  return ((h >>> 0) + 0.5) / 4294967296;
}

/** Band-limited noise held for 1 / (2·bandwidth) seconds per sample. */
export function noiseValue(comp: PlacedComponent, t: number): number {
  const rms = num(comp, 'rms', 0.1);
  const rate = 2 * Math.max(1, num(comp, 'bandwidth', 1000));
  const seed = num(comp, 'seed', 1);
  const k = Math.floor(t * rate + 1e-6);
  const u = hash01(seed, 2 * k);
  const n =
    comp.props.distribution === 'uniform'
      ? Math.sqrt(3) * (2 * u - 1)
      : Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * hash01(seed, 2 * k + 1));
  return num(comp, 'offset', 0) + rms * n;
}

/** Mains sine (RMS setting) with an amplitude ramp that avoids transformer and capacitor inrush. */
export function mainsValue(comp: PlacedComponent, t: number): number {
  const ramp = num(comp, 'softStartMs', 40) / 1000;
  const k = ramp > 0 ? Math.min(1, Math.max(0, t / ramp)) : 1;
  const phase = (num(comp, 'phase', 0) * Math.PI) / 180;
  return k * Math.SQRT2 * num(comp, 'vrms', 230) * Math.sin(2 * Math.PI * num(comp, 'frequency', 50) * t + phase);
}
