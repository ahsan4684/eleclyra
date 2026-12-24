/** Pure helpers of the logic analyzer: idle tail for the decoders, pulse measurements and CSV rows. */
import type { LogicSampleEvent } from '../../engine/types.ts';

/**
 * The capture only stores changes. The decoders need to know the lines stayed as they are up to `now`, otherwise the
 * last byte of a burst is never decoded.
 */
export function withTail(samples: LogicSampleEvent[], now: number): LogicSampleEvent[] {
  const last = samples[samples.length - 1];
  return last && now > last.t ? [...samples, { t: now, bits: last.bits }] : samples;
}

export interface PulseInfo {
  level: 0 | 1;
  /** Length of the pulse under the cursor (s), null when one of its edges is not on record */
  width: number | null;
  /** Length of the period starting with that pulse (s) */
  period: number | null;
  /** High share of that period, 0…1 */
  duty: number | null;
}

export function pulseInfo(samples: LogicSampleEvent[], channel: number, at: number): PulseInfo | null {
  if (!samples.length || at < samples[0]!.t) return null;
  const bit = (i: number) => ((samples[i]!.bits >>> channel) & 1) as 0 | 1;
  const edges: number[] = [];
  for (let i = 1; i < samples.length; i++) if (bit(i) !== bit(i - 1)) edges.push(i);
  let k = -1;
  while (k + 1 < edges.length && samples[edges[k + 1]!]!.t <= at) k++;
  const level = k < 0 ? bit(0) : bit(edges[k]!);
  const time = (n: number): number | null => (n >= 0 && n < edges.length ? samples[edges[n]!]!.t : null);
  const start = time(k);
  const end = time(k + 1);
  const next = time(k + 2);
  const width = start !== null && end !== null ? end - start : null;
  const period = start !== null && next !== null ? next - start : null;
  const duty = period && width !== null ? (level ? width : period - width) / period : null;
  return { level, width, period, duty };
}

/** One row per recorded change: time and the level of every channel. */
export function logicRows(samples: LogicSampleEvent[], channels: number): number[][] {
  return samples.map((s) => [s.t, ...Array.from({ length: channels }, (_, c) => (s.bits >>> c) & 1)]);
}
