/** Turns printed serial lines ("23.5", "temp:23.5 hum=40", "1,2,3") into plot series. */

export interface SerialSeries {
  name: string;
  t: number[];
  v: number[];
}

const FIELD = /(?:([A-Za-z_][\w ]{0,15}?)\s*[:=]\s*)?(?<![\w.])([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(?![\w.])/gi;

export function parseSerial(log: Array<{ t: number; text: string }>, maxSeries = 6, maxPoints = 600): SerialSeries[] {
  const series = new Map<string, SerialSeries>();
  for (const line of log.slice(-maxPoints)) {
    let n = 0;
    for (const m of line.text.slice(0, 200).matchAll(FIELD)) {
      const value = Number(m[2]);
      const name = m[1]?.trim() || `value ${++n}`;
      if (!Number.isFinite(value)) continue;
      let s = series.get(name);
      if (!s) {
        if (series.size >= maxSeries) continue;
        series.set(name, (s = { name, t: [], v: [] }));
      }
      s.t.push(line.t);
      s.v.push(value);
    }
  }
  return [...series.values()];
}
