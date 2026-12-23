/** Line plot (SVG, crisp at any zoom) with labelled axes, a legend/readout row and a mouse or keyboard cursor. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { decimate, formatSI, logTicks, niceTicks, paddedRange } from './plotMath.ts';

/** Validated for the dark chart surface; assigned in this order, never cycled. */
export const TRACE_COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05'] as const;

export interface Trace {
  name: string;
  y: ArrayLike<number>;
  color?: string;
}

export interface PlotProps {
  title: string;
  /** Ascending */
  x: ArrayLike<number>;
  traces: Trace[];
  xLog?: boolean;
  xName: string;
  xUnit: string;
  yName: string;
  yUnit: string;
  height?: number;
  /** Sample under the cursor; share it between plots with the same x to link them */
  cursor: number | null;
  onCursor: (index: number | null) => void;
  /** Vertical reference lines */
  markers?: Array<{ x: number; label: string }>;
}

const PAD = { left: 72, right: 16, top: 10, bottom: 36 };

export function Plot(props: PlotProps) {
  const { title, x, traces, xLog, xName, xUnit, yName, yUnit, height = 240, cursor, onCursor, markers } = props;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const w = Math.floor(entry?.contentRect.width ?? 0);
      if (w > 0) setWidth(w);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const n = x.length;
  const xMin = x[0] ?? 0;
  const xMax = x[n - 1] ?? 1;
  const plotW = Math.max(40, width - PAD.left - PAD.right);
  const plotH = height - PAD.top - PAD.bottom;
  const frac = (v: number) => (xLog ? Math.log(v / xMin) / Math.log(xMax / xMin) : (v - xMin) / (xMax - xMin || 1));
  const px = (v: number) => PAD.left + frac(v) * plotW;

  const [yMin, yMax] = useMemo(() => {
    function* all() {
      for (const t of traces) for (let i = 0; i < t.y.length; i++) yield t.y[i]!;
    }
    return paddedRange(all());
  }, [traces]);
  const py = (v: number) => PAD.top + (1 - (v - yMin) / (yMax - yMin)) * plotH;

  const paths = traces.map((t) => {
    let d = '';
    let pen = false;
    for (const i of decimate(t.y, (k) => px(x[k]!))) {
      const v = t.y[i]!;
      if (!Number.isFinite(v)) {
        pen = false;
        continue;
      }
      d += `${pen ? 'L' : 'M'}${px(x[i]!).toFixed(1)} ${py(v).toFixed(1)}`;
      pen = true;
    }
    return d;
  });

  const decades = xLog ? logTicks(xMin, xMax) : null;
  const xTicks = decades ? decades.major : niceTicks(xMin, xMax, Math.max(3, Math.floor(plotW / 90)));
  const yTicks = niceTicks(yMin, yMax, Math.max(3, Math.floor(plotH / 34)));
  const at = cursor !== null && cursor >= 0 && cursor < n ? cursor : null;

  const moveTo = (clientX: number, rect: DOMRect) => {
    const f = Math.max(0, Math.min(1, (clientX - rect.left - PAD.left) / plotW));
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(frac(x[i]!) - f) < Math.abs(frac(x[best]!) - f)) best = i;
    onCursor(best);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? Math.max(1, Math.round(n / 20)) : 1;
    const from = at ?? Math.floor(n / 2);
    const to =
      e.key === 'ArrowLeft' ? from - step : e.key === 'ArrowRight' ? from + step : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
    if (to === null) return;
    e.preventDefault();
    e.stopPropagation();
    onCursor(Math.max(0, Math.min(n - 1, to)));
  };

  return (
    <figure className="rounded-lg border border-slate-800 bg-[#0b1120] p-2">
      <figcaption className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-1 text-[11px] text-slate-400">
        <span className="font-semibold text-slate-200">{title}</span>
        <span className="tabular-nums">
          {xName}: {at === null ? '—' : formatSI(x[at]!, xUnit)}
        </span>
        {traces.map((t, k) => (
          <span key={k} className="flex items-center gap-1.5 tabular-nums">
            <span aria-hidden className="h-0.5 w-3 rounded" style={{ background: t.color ?? TRACE_COLORS[k % 4] }} />
            {t.name}: <span className="text-slate-100">{at === null ? '—' : formatSI(t.y[at]!, yUnit)}</span>
          </span>
        ))}
      </figcaption>
      <div ref={box} className="w-full">
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={`${title}. ${yName} against ${xName}. Arrow keys move the cursor.`}
          tabIndex={0}
          onKeyDown={onKeyDown}
          onPointerMove={(e) => moveTo(e.clientX, e.currentTarget.getBoundingClientRect())}
          onPointerDown={(e) => moveTo(e.clientX, e.currentTarget.getBoundingClientRect())}
          className="block touch-none select-none outline-none focus-visible:ring-1 focus-visible:ring-cyan-400"
          fontSize={10}
        >
          {decades?.minor.map((v) => <line key={v} x1={px(v)} x2={px(v)} y1={PAD.top} y2={PAD.top + plotH} stroke="#141e33" />)}
          {xTicks.map((v) => (
            <g key={v}>
              <line x1={px(v)} x2={px(v)} y1={PAD.top} y2={PAD.top + plotH} stroke="#22304a" />
              <text x={px(v)} y={PAD.top + plotH + 14} textAnchor="middle" fill="#94a3b8">
                {formatSI(v, '', 3).replace(' ', '')}
              </text>
            </g>
          ))}
          {yTicks.map((v) => (
            <g key={v}>
              <line x1={PAD.left} x2={PAD.left + plotW} y1={py(v)} y2={py(v)} stroke="#22304a" />
              <text x={PAD.left - 6} y={py(v) + 3} textAnchor="end" fill="#94a3b8">
                {formatSI(Math.abs(v) < (yMax - yMin) * 1e-9 ? 0 : v, '', 4).replace(' ', '')}
              </text>
            </g>
          ))}
          <rect x={PAD.left} y={PAD.top} width={plotW} height={plotH} fill="none" stroke="#334155" />
          <text x={PAD.left + plotW / 2} y={height - 6} textAnchor="middle" fill="#cbd5e1">
            {xName}
            {xUnit ? ` (${xUnit})` : ''}
          </text>
          <text transform={`translate(12 ${PAD.top + plotH / 2}) rotate(-90)`} textAnchor="middle" fill="#cbd5e1">
            {yName}
            {yUnit ? ` (${yUnit})` : ''}
          </text>
          {markers
            ?.filter((m) => m.x >= xMin && m.x <= xMax)
            .map((m, k) => (
              <g key={k}>
                <line x1={px(m.x)} x2={px(m.x)} y1={PAD.top} y2={PAD.top + plotH} stroke="#94a3b8" strokeDasharray="4 3" />
                <text x={px(m.x) + (frac(m.x) > 0.8 ? -4 : 4)} y={PAD.top + 12} textAnchor={frac(m.x) > 0.8 ? 'end' : 'start'} fill="#e2e8f0">
                  {m.label}
                </text>
              </g>
            ))}
          {paths.map((d, k) => (
            <path key={k} d={d} fill="none" stroke={traces[k]!.color ?? TRACE_COLORS[k % 4]} strokeWidth={2} strokeLinejoin="round" />
          ))}
          {at !== null && (
            <g pointerEvents="none">
              <line x1={px(x[at]!)} x2={px(x[at]!)} y1={PAD.top} y2={PAD.top + plotH} stroke="#67e8f9" strokeWidth={1} />
              {traces.map((t, k) =>
                Number.isFinite(t.y[at]!) ? (
                  <circle key={k} cx={px(x[at]!)} cy={py(t.y[at]!)} r={4} fill={t.color ?? TRACE_COLORS[k % 4]} stroke="#0b1120" strokeWidth={2} />
                ) : null,
              )}
            </g>
          )}
        </svg>
      </div>
    </figure>
  );
}
