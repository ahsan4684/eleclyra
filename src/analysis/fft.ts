/** Radix-2 FFT and the amplitude spectrum of a uniformly sampled signal. */

export type WindowKind = 'hann' | 'blackmanharris' | 'rect';

/** In-place complex FFT; the length must be a power of two. */
export function fftInPlace(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  if (n !== im.length || (n & (n - 1)) !== 0) throw new Error('FFT length must be a power of two.');
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    for (let k = 0; k < half; k++) {
      const a = (-2 * Math.PI * k) / len;
      const wr = Math.cos(a);
      const wi = Math.sin(a);
      for (let i = k; i < n; i += len) {
        const j = i + half;
        const tr = re[j]! * wr - im[j]! * wi;
        const ti = re[j]! * wi + im[j]! * wr;
        re[j] = re[i]! - tr;
        im[j] = im[i]! - ti;
        re[i] = re[i]! + tr;
        im[i] = im[i]! + ti;
      }
    }
  }
}

/** Half width of each window's main lobe, in bins. */
const LOBE: Record<WindowKind, number> = { rect: 1, hann: 2, blackmanharris: 4 };

function windowValue(kind: WindowKind, i: number, n: number): number {
  const x = (2 * Math.PI * i) / n;
  if (kind === 'hann') return 0.5 - 0.5 * Math.cos(x);
  if (kind === 'blackmanharris') {
    return 0.35875 - 0.48829 * Math.cos(x) + 0.14128 * Math.cos(2 * x) - 0.01168 * Math.cos(3 * x);
  }
  return 1;
}

export interface Spectrum {
  /** Bin frequencies, 0 … fs/2 */
  freq: number[];
  /** Peak amplitude of each bin (V); bin 0 is the mean */
  amplitude: number[];
  /** Mean of the signal */
  dc: number;
  /** RMS of the signal with the mean removed */
  acRms: number;
  /** Strongest tone, or null for a flat signal */
  fundamental: { freq: number; amplitude: number } | null;
  /** Harmonics 2…10 relative to the fundamental, in percent; null when they cannot be separated */
  thdPercent: number | null;
}

export function spectrum(samples: ArrayLike<number>, sampleRate: number, window: WindowKind = 'hann'): Spectrum {
  const n = samples.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += samples[i]!;
  mean /= n;

  const re = new Float64Array(n);
  const im = new Float64Array(n);
  let gain = 0;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const x = samples[i]! - mean;
    const w = windowValue(window, i, n);
    gain += w;
    sq += x * x;
    re[i] = x * w;
  }
  fftInPlace(re, im);

  const half = n / 2;
  const freq: number[] = new Array(half + 1);
  const amplitude: number[] = new Array(half + 1);
  for (let k = 0; k <= half; k++) {
    freq[k] = (k * sampleRate) / n;
    const scale = (k === 0 || k === half ? 1 : 2) / gain;
    amplitude[k] = Math.hypot(re[k]!, im[k]!) * scale;
  }
  amplitude[0] = Math.abs(mean);

  const lobe = LOBE[window];
  let peak = 0;
  for (let k = lobe; k < half; k++) if (peak === 0 || amplitude[k]! > amplitude[peak]!) peak = k;
  const acRms = Math.sqrt(sq / n);
  let fundamental: Spectrum['fundamental'] = null;
  let thdPercent: number | null = null;

  if (peak > 0 && amplitude[peak]! > 1e-9 && acRms > 1e-9) {
    // Parabola through the log magnitudes around the peak: sub-bin frequency and amplitude
    const [a, b, c] = [amplitude[peak - 1]!, amplitude[peak]!, amplitude[peak + 1]!].map((v) => Math.log(Math.max(v, 1e-30))) as [
      number,
      number,
      number,
    ];
    const den = a - 2 * b + c;
    const delta = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
    fundamental = { freq: ((peak + delta) * sampleRate) / n, amplitude: Math.exp(b - 0.25 * (a - c) * delta) };

    const exact = peak + delta;
    if (exact > 2 * lobe + 1) {
      const power = (centre: number) => {
        let sum = 0;
        for (let k = Math.round(centre) - lobe; k <= Math.round(centre) + lobe; k++) {
          if (k > 0 && k <= half) sum += amplitude[k]! ** 2;
        }
        return sum;
      };
      let harmonics = 0;
      let count = 0;
      for (let h = 2; h <= 10 && h * exact <= half - lobe; h++) {
        harmonics += power(h * exact);
        count++;
      }
      if (count > 0) thdPercent = 100 * Math.sqrt(harmonics / power(exact));
    }
  }
  return { freq, amplitude, dc: mean, acRms, fundamental, thdPercent };
}
