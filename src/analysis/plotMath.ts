/** Pure helpers for the analysis plots: number formatting, axis ticks and point reduction. */

const PREFIXES: Array<[number, string]> = [
  [1e9, 'G'],
  [1e6, 'M'],
  [1e3, 'k'],
  [1, ''],
  [1e-3, 'm'],
  [1e-6, 'µ'],
  [1e-9, 'n'],
  [1e-12, 'p'],
];

/** 0.0047 A → "4.7 mA". Units that take no prefix (dB, °, %) are printed plainly. */
export function formatSI(value: number, unit = '', digits = 4): string {
  if (!Number.isFinite(value)) return '—';
  const space = unit && unit !== '°' && unit !== '%' ? ' ' : '';
  const plain = (v: number) => String(Number(v.toPrecision(digits)));
  if (unit.startsWith('dB') || unit === '°' || unit === '%' || unit === '°C') {
    return `${plain(Math.abs(value) < (unit === '%' ? 1e-9 : 1e-3) ? 0 : value)}${space}${unit}`;
  }
  const mag = Math.abs(value);
  if (mag < 1e-13) return `0${space}${unit}`;
  const [scale, prefix] = PREFIXES.find(([s]) => mag >= s * 0.99995) ?? PREFIXES[PREFIXES.length - 1]!;
  return `${plain(value / scale)}${unit || prefix ? ' ' : ''}${prefix}${unit}`;
}

/** Round tick values covering [min, max] (1, 2, 5 steps). */
export function niceTicks(min: number, max: number, count = 6): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return [min];
  const raw = (max - min) / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm >= 5 ? 10 : norm >= 2 ? 5 : norm >= 1 ? 2 : 1) * mag;
  const ticks: number[] = [];
  for (let k = Math.ceil(min / step - 1e-9); k * step <= max + step * 1e-9; k++) ticks.push(k * step);
  return ticks;
}

/** Decade ticks (major) and 2…9 sub-ticks (minor) inside [min, max], for a log axis. */
export function logTicks(min: number, max: number): { major: number[]; minor: number[] } {
  const major: number[] = [];
  const minor: number[] = [];
  if (!(min > 0) || !(max > min)) return { major, minor };
  for (let d = Math.floor(Math.log10(min)); d <= Math.ceil(Math.log10(max)); d++) {
    for (let m = 1; m <= 9; m++) {
      const v = m * 10 ** d;
      if (v < min * (1 - 1e-9) || v > max * (1 + 1e-9)) continue;
      (m === 1 ? major : minor).push(v);
    }
  }
  return { major, minor };
}

/** Y range with a little head room; a flat trace gets a visible band around its value. */
export function paddedRange(values: Iterable<number>, minSpan = 1e-9): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (lo > hi) return [-1, 1];
  if (hi - lo < minSpan) {
    const pad = Math.max(Math.abs(hi) * 0.1, minSpan);
    return [lo - pad, hi + pad];
  }
  const pad = (hi - lo) * 0.06;
  return [lo - pad, hi + pad];
}

/**
 * Indices to draw so that long traces stay fast without losing spikes: the first, lowest, highest and last sample
 * of every pixel column. `px` maps a sample index to its horizontal pixel.
 */
export function decimate(y: ArrayLike<number>, px: (i: number) => number): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < y.length) {
    const column = Math.floor(px(i));
    let lo = i;
    let hi = i;
    let j = i + 1;
    for (; j < y.length && Math.floor(px(j)) === column; j++) {
      if (y[j]! < y[lo]!) lo = j;
      if (y[j]! > y[hi]!) hi = j;
    }
    for (const k of [i, Math.min(lo, hi), Math.max(lo, hi), j - 1]) {
      if (out[out.length - 1] !== k) out.push(k);
    }
    i = j;
  }
  return out;
}

/** Reads "4.7k", "10M", "100u", "1meg", "2e3"; returns NaN for anything else. */
export function parseSI(text: string): number {
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(meg|[pnuµmkKMG])?\s*(?:hz|v|a|s|ω|ohm)?\s*$/i.exec(text);
  if (!m) return NaN;
  const suffix = m[2] ?? '';
  const scale: Record<string, number> = { p: 1e-12, n: 1e-9, u: 1e-6, µ: 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9 };
  // only m and M differ by case (milli, mega); "10U" or "2N" must not silently lose their prefix
  const key = suffix === 'M' || suffix === 'G' ? suffix : suffix.toLowerCase() === 'g' ? 'G' : suffix.toLowerCase();
  return Number(m[1]) * (suffix.toLowerCase() === 'meg' ? 1e6 : (scale[key] ?? 1));
}
