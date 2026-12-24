import { useState } from 'react';
import { Download } from 'lucide-react';
import { downloadCsv, toCsv } from '../../analysis/csv.ts';
import { formatSI, niceTicks, paddedRange } from '../../analysis/plotMath.ts';
import { useCircuitStore } from '../../store/circuitStore.ts';
import { formatTime } from './measure.ts';
import { parseSerial } from './serialParse.ts';

const COLORS = ['#22d3ee', '#fbbf24', '#4ade80', '#f472b6', '#a78bfa', '#fb923c'];
const W = 1000;
const H = 200;

/** Graph of the numbers a microcontroller prints on its serial port. */
export function SerialPlotter() {
  const mcuStates = useCircuitStore((s) => s.mcuStates);
  const components = useCircuitStore((s) => s.document.components);
  const [chosen, setChosen] = useState('');
  const [held, setHeld] = useState<Array<{ t: number; text: string }> | null>(null);

  const ids = Object.keys(mcuStates);
  const id = ids.includes(chosen) ? chosen : (ids.find((i) => mcuStates[i]!.uartLog?.length) ?? ids[0]);
  const log = held ?? (id ? (mcuStates[id]!.uartLog ?? []) : []);
  const series = parseSerial(log);

  let t0 = Infinity;
  let t1 = -Infinity;
  for (const s of series) {
    t0 = Math.min(t0, s.t[0]!);
    t1 = Math.max(t1, s.t[s.t.length - 1]!);
  }
  const [lo, hi] = paddedRange(series.flatMap((s) => s.v));
  const x = (t: number) => ((t - t0) / (t1 - t0 || 1)) * W;
  const y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
  const ticks = niceTicks(lo, hi, 4);

  return (
    <section className="flex h-full min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-800/80 px-2 py-1 text-[11px] text-slate-400">
        <select
          aria-label="Serial plotter source"
          value={id ?? ''}
          onChange={(e) => {
            setChosen(e.target.value);
            setHeld(null);
          }}
          className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 font-mono text-slate-200"
        >
          {ids.length === 0 && <option value="">No microcontroller</option>}
          {ids.map((i) => (
            <option key={i} value={i}>{components.find((c) => c.id === i)?.label ?? i}</option>
          ))}
        </select>
        {series.map((s, i) => (
          <span key={s.name} className="font-mono" style={{ color: COLORS[i] }}>
            ● {s.name} {formatSI(s.v[s.v.length - 1]!)}
          </span>
        ))}
        <button type="button" onClick={() => setHeld(held ? null : log)} className="ml-auto rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-slate-300">
          {held ? 'Resume' : 'Hold'}
        </button>
        <button
          type="button"
          disabled={!series.length}
          onClick={() =>
            downloadCsv('serial-plot.csv', toCsv(['time_s', 'series', 'value'], series.flatMap((s) => s.v.map((v, i) => [s.t[i]!, s.name, v]))))
          }
          className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-slate-300 disabled:opacity-40"
        >
          <Download className="h-3 w-3" /> CSV
        </button>
      </div>
      {series.length === 0 ? (
        <p className="m-auto px-4 text-center text-xs text-slate-500">
          No numbers yet. Run a sketch that prints with Serial.println(value) or "name:value".
        </p>
      ) : (
        <div className="relative min-h-0 flex-1 bg-[#040a10]">
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full" role="img" aria-label="Serial plot">
            {ticks.map((v) => (
              <line key={v} x1={0} x2={W} y1={y(v)} y2={y(v)} stroke="rgba(94,160,170,0.2)" vectorEffect="non-scaling-stroke" />
            ))}
            {series.map((s, i) => (
              <polyline
                key={s.name}
                fill="none"
                stroke={COLORS[i]}
                strokeWidth={1.5}
                vectorEffect="non-scaling-stroke"
                points={s.v.map((v, k) => `${x(s.t[k]!)},${y(v)}`).join(' ')}
              />
            ))}
          </svg>
          {ticks.map((v) => (
            <span key={v} className="pointer-events-none absolute left-1 -translate-y-1/2 font-mono text-[9px] text-slate-500" style={{ top: `${(y(v) / H) * 100}%` }}>
              {formatSI(v)}
            </span>
          ))}
          <span className="absolute right-1 bottom-0 font-mono text-[9px] text-slate-500">
            {formatTime(t0)} to {formatTime(t1)}
          </span>
        </div>
      )}
    </section>
  );
}
