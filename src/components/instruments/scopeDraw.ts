/** Canvas rendering of the oscilloscope screen: graticule, phosphor traces, markers, cursors, XY and FFT. */
import type { Spectrum } from '../../analysis/fft.ts';
import { decimate } from '../../analysis/plotMath.ts';
import type { ProbeChannel, ProbeSampleFrame } from '../../engine/types.ts';
import { channelTrace, fftSpanOf, toDbv, type AcquireState, type Capture } from './acquire.ts';
import { formatHz, formatTime, formatVolts, measure, valueAt, type Measurements } from './measure.ts';
import type { ScopeSettings } from './scopeSettings.ts';

export const COLS = 10;
export const ROWS = 8;
/** Grid line (counted from the top) that is 0 V on the time screen */
export const ZERO_ROW = 5;
const AMBER = '#fbbf24';
const FONT = 'ui-monospace, monospace';

export interface ChannelPlot {
  t: number[];
  /** Values as displayed (mean removed when AC coupled) */
  v: number[];
  /** What was removed for AC coupling (V) */
  removed: number;
  stats: Measurements | null;
}

export type Plots = Array<ChannelPlot | null>;

/** Per-channel traces and measurements of a record. Frequency may look past the screen when it holds under a period. */
export function plotChannels(
  capture: Capture | null,
  probes: ProbeChannel[],
  coupling: ScopeSettings['coupling'],
  history: ProbeSampleFrame[],
): Plots {
  return probes.map((probe, ch) => {
    if (!capture || !probe.enabled || !probe.targetKey) return null;
    const trace = channelTrace(capture.frames, ch);
    if (trace.t.length < 2) return null;
    let stats = measure(trace);
    if (stats && stats.freq === null && stats.vpp >= 0.02) {
      const last = trace.t[trace.t.length - 1]!;
      const span = (capture.endT - capture.startT) * 5;
      let from = history.length - 1;
      while (from > 0 && history[from]!.t > last - span) from--;
      const long = measure(channelTrace(history.filter((f, i) => i >= from && f.t <= last), ch));
      if (long) stats = { ...stats, freq: long.freq, duty: long.duty };
    }
    const removed = coupling[ch] === 'ac' && stats ? stats.mean : 0;
    return { t: trace.t, v: removed ? trace.v.map((x) => x - removed) : trace.v, removed, stats };
  });
}

export function yOf(volts: number, probe: { vDiv: number; offset: number }, h: number): number {
  return (ZERO_ROW - (volts + probe.offset) / probe.vDiv) * (h / ROWS);
}

/** Voltage at a screen height for one channel (inverse of `yOf`). */
export function voltsAt(y: number, probe: { vDiv: number; offset: number }, h: number): number {
  return (ZERO_ROW - y / (h / ROWS)) * probe.vDiv - probe.offset;
}

function graticule(ctx: CanvasRenderingContext2D, w: number, h: number, zeroRow: number): void {
  const dx = w / COLS;
  const dy = h / ROWS;
  const bg = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.7);
  bg.addColorStop(0, '#07151a');
  bg.addColorStop(1, '#02060b');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(94, 160, 170, 0.20)';
  ctx.beginPath();
  for (let c = 1; c < COLS; c++) {
    ctx.moveTo(Math.round(c * dx) + 0.5, 0);
    ctx.lineTo(Math.round(c * dx) + 0.5, h);
  }
  for (let r = 1; r < ROWS; r++) {
    ctx.moveTo(0, Math.round(r * dy) + 0.5);
    ctx.lineTo(w, Math.round(r * dy) + 0.5);
  }
  ctx.stroke();

  // Centre column and zero line with five minor ticks per division
  const cx = Math.round((COLS / 2) * dx) + 0.5;
  const zy = Math.round(zeroRow * dy) + 0.5;
  ctx.strokeStyle = 'rgba(148, 197, 205, 0.45)';
  ctx.beginPath();
  ctx.moveTo(cx, 0);
  ctx.lineTo(cx, h);
  ctx.moveTo(0, zy);
  ctx.lineTo(w, zy);
  for (let i = 1; i < COLS * 5; i++) {
    const x = Math.round((i * dx) / 5) + 0.5;
    ctx.moveTo(x, zy - 2);
    ctx.lineTo(x, zy + 2);
  }
  for (let i = 1; i < ROWS * 5; i++) {
    const y = Math.round((i * dy) / 5) + 0.5;
    ctx.moveTo(cx - 2, y);
    ctx.lineTo(cx + 2, y);
  }
  ctx.stroke();
  ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
}

/** Glow of a CRT trace: two soft wide strokes under a thin bright one. */
function phosphor(ctx: CanvasRenderingContext2D, path: Path2D, color: string): void {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = color;
  for (const [width, alpha] of [
    [7, 0.07],
    [3.2, 0.22],
    [1.3, 1],
  ] as const) {
    ctx.lineWidth = width;
    ctx.globalAlpha = alpha;
    ctx.stroke(path);
  }
  ctx.restore();
}

function tag(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, align: CanvasTextAlign = 'left'): void {
  ctx.font = `700 9px ${FONT}`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function card(ctx: CanvasRenderingContext2D, lines: Array<{ text: string; color: string }>, x: number, y: number, w: number, h: number): void {
  if (!lines.length) return;
  ctx.font = `600 10px ${FONT}`;
  const boxW = Math.max(...lines.map((l) => ctx.measureText(l.text).width)) + 14;
  const lineH = 12;
  const boxH = lines.length * lineH + 6;
  const bx = x + boxW > w - 4 ? Math.max(4, x - boxW - 16) : x;
  const by = Math.max(4, Math.min(h - boxH - 4, y));
  ctx.fillStyle = 'rgba(3, 9, 16, 0.9)';
  ctx.strokeStyle = 'rgba(103, 232, 249, 0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(bx, by, boxW, boxH, 4);
  ctx.fill();
  ctx.stroke();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  lines.forEach((l, i) => {
    ctx.fillStyle = l.color;
    ctx.fillText(l.text, bx + 7, by + 3 + lineH * (i + 0.5));
  });
}

function dashed(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, color: string): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();
}

export interface ScopeScreen {
  settings: ScopeSettings;
  probes: ProbeChannel[];
  capture: Capture | null;
  plots: Plots;
  spectrum: Spectrum | null;
  state: AcquireState | 'hold';
  hover: { x: number; y: number; active: boolean };
  /** Offscreen layer used for persistence, the same size as the screen in device pixels */
  layer: HTMLCanvasElement | null;
  dpr: number;
}

function drawTime(ctx: CanvasRenderingContext2D, w: number, h: number, s: ScopeScreen): void {
  const { settings, probes, capture, plots } = s;
  const windowSec = (settings.msPerDiv * COLS) / 1000;
  const startT = capture?.startT ?? 0;

  let target = ctx;
  const layerCtx = settings.persist ? s.layer?.getContext('2d') : null;
  if (layerCtx) {
    layerCtx.setTransform(1, 0, 0, 1, 0, 0);
    layerCtx.globalCompositeOperation = 'destination-out';
    layerCtx.fillStyle = 'rgba(0, 0, 0, 0.12)';
    layerCtx.fillRect(0, 0, s.layer!.width, s.layer!.height);
    layerCtx.globalCompositeOperation = 'source-over';
    layerCtx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
    target = layerCtx;
  }

  plots.forEach((plot, ch) => {
    if (!plot) return;
    const probe = probes[ch]!;
    const px = (i: number) => ((plot.t[i]! - startT) / windowSec) * w;
    const path = new Path2D();
    decimate(plot.v, px).forEach((i, n) => {
      if (n === 0) path.moveTo(px(i), yOf(plot.v[i]!, probe, h));
      else path.lineTo(px(i), yOf(plot.v[i]!, probe, h));
    });
    phosphor(target, path, probe.color);
  });
  if (layerCtx) ctx.drawImage(s.layer!, 0, 0, w, h);

  // Ground markers
  probes.forEach((probe, ch) => {
    if (!probe.enabled || !probe.targetKey) return;
    const y = Math.max(5, Math.min(h - 5, yOf(0, probe, h)));
    ctx.fillStyle = probe.color;
    ctx.beginPath();
    ctx.moveTo(0, y - 6);
    ctx.lineTo(9, y - 6);
    ctx.lineTo(14, y);
    ctx.lineTo(9, y + 6);
    ctx.lineTo(0, y + 6);
    ctx.fill();
    tag(ctx, String(ch + 1), 5, y + 0.5, '#02060b', 'center');
  });

  // Trigger level (right edge) and trigger position (top edge)
  const source = probes[settings.source];
  if (source) {
    const y = Math.max(0, Math.min(h, yOf(settings.level - (plots[settings.source]?.removed ?? 0), source, h)));
    dashed(ctx, w - 34, y, w, y, source.color);
    ctx.fillStyle = source.color;
    ctx.beginPath();
    ctx.moveTo(w - 12, y);
    ctx.lineTo(w - 7, y - 6);
    ctx.lineTo(w, y - 6);
    ctx.lineTo(w, y + 6);
    ctx.lineTo(w - 7, y + 6);
    ctx.fill();
    tag(ctx, 'T', w - 4, y + 0.5, '#02060b', 'center');
  }
  const tx = settings.position * w;
  ctx.fillStyle = '#fb923c';
  ctx.beginPath();
  ctx.moveTo(tx - 6, 0);
  ctx.lineTo(tx + 6, 0);
  ctx.lineTo(tx, 8);
  ctx.fill();

  const c = settings.cursors;
  if (c.on) {
    const probe = probes[c.channel] ?? probes[0]!;
    const times = [c.x1, c.x2].map((x) => (x - settings.position) * windowSec);
    const volts = [c.y1, c.y2].map((d) => d * probe.vDiv - probe.offset);
    (['A', 'B'] as const).forEach((name, i) => {
      const x = [c.x1, c.x2][i]! * w;
      const y = yOf(volts[i]!, probe, h);
      dashed(ctx, x, 0, x, h, AMBER);
      dashed(ctx, 0, y, w, y, 'rgba(251, 191, 36, 0.65)');
      tag(ctx, name, x + 3, h - 24, AMBER);
      tag(ctx, `V${name}`, w - 46, y - 6, AMBER);
    });
    const dt = times[1]! - times[0]!;
    card(
      ctx,
      [
        { text: `A ${formatTime(times[0]!)}   B ${formatTime(times[1]!)}`, color: '#e2e8f0' },
        { text: `ΔT ${formatTime(dt)}   1/ΔT ${formatHz(dt ? 1 / Math.abs(dt) : null)}`, color: AMBER },
        { text: `${probe.id.toUpperCase()} VA ${formatVolts(volts[0]!)}   VB ${formatVolts(volts[1]!)}`, color: probe.color },
        { text: `ΔV ${formatVolts(volts[1]! - volts[0]!)}`, color: AMBER },
      ],
      18,
      6,
      w,
      h,
    );
  }

  const hc = s.hover;
  if (hc.active && capture && !c.on) {
    const at = startT + (hc.x / w) * windowSec;
    dashed(ctx, hc.x, 0, hc.x, h, 'rgba(103, 232, 249, 0.55)');
    const lines = [{ text: `t = ${formatTime(at - startT - settings.position * windowSec)}`, color: '#e2e8f0' }];
    plots.forEach((plot, ch) => {
      if (!plot || at < plot.t[0]! || at > plot.t[plot.t.length - 1]!) return;
      const probe = probes[ch]!;
      const v = valueAt(plot, at);
      ctx.fillStyle = probe.color;
      ctx.beginPath();
      ctx.arc(hc.x, yOf(v, probe, h), 3, 0, Math.PI * 2);
      ctx.fill();
      lines.push({ text: `${probe.id.toUpperCase()} ${formatVolts(v)}`, color: probe.color });
    });
    card(ctx, lines, hc.x + 10, hc.y - 20, w, h);
  }

  // Settings bar along the bottom, like the readout of a bench scope
  let x = 18;
  const y = h - 8;
  const put = (text: string, color: string) => {
    ctx.font = `700 9px ${FONT}`;
    const width = ctx.measureText(text).width;
    ctx.fillStyle = 'rgba(2, 6, 11, 0.8)';
    ctx.fillRect(x - 3, y - 6, width + 6, 12);
    tag(ctx, text, x, y, color);
    x += width + 12;
  };
  probes.forEach((probe, ch) => {
    if (!probe.enabled || !probe.targetKey) return;
    put(`CH${ch + 1} ${probe.vDiv}V${settings.coupling[ch] === 'ac' ? ' AC' : ''}`, probe.color);
  });
  put(`M ${settings.msPerDiv}ms`, '#e2e8f0');
  if (source) put(`T ${settings.slope === 'rising' ? '↑' : '↓'} CH${settings.source + 1} ${formatVolts(settings.level)}`, '#fb923c');
}

function drawXy(ctx: CanvasRenderingContext2D, w: number, h: number, s: ScopeScreen): void {
  const { settings, probes, plots } = s;
  const a = plots[settings.xyX];
  const b = plots[settings.xyY];
  if (!a || !b) {
    tag(ctx, 'XY needs two connected channels (pick X and Y above)', w / 2, h / 2 - 12, '#94a3b8', 'center');
    return;
  }
  const px = probes[settings.xyX]!;
  const py = probes[settings.xyY]!;
  const path = new Path2D();
  const stride = Math.max(1, Math.floor(a.t.length / 4000));
  for (let i = 0; i < a.t.length; i += stride) {
    const x = (COLS / 2 + (a.v[i]! + px.offset) / px.vDiv) * (w / COLS);
    const y = (ROWS / 2 - (valueAt(b, a.t[i]!) + py.offset) / py.vDiv) * (h / ROWS);
    if (i === 0) path.moveTo(x, y);
    else path.lineTo(x, y);
  }
  phosphor(ctx, path, '#4ade80');
  tag(ctx, `X CH${settings.xyX + 1} ${px.vDiv}V/div`, 6, h - 8, px.color);
  tag(ctx, `Y CH${settings.xyY + 1} ${py.vDiv}V/div`, 130, h - 8, py.color);
}

function drawFft(ctx: CanvasRenderingContext2D, w: number, h: number, s: ScopeScreen): void {
  const data = s.spectrum;
  const probe = s.probes[s.settings.fftChannel];
  if (!data || !probe) {
    tag(ctx, 'FFT needs a connected channel with data', w / 2, h / 2 - 12, '#94a3b8', 'center');
    return;
  }
  const span = fftSpanOf(data, s.settings.fftSpan);
  let peakDb = -Infinity;
  for (let k = 1; k < data.amplitude.length; k++) peakDb = Math.max(peakDb, toDbv(data.amplitude[k]!));
  const top = Math.max(-20, Math.ceil((peakDb + 6) / 10) * 10);
  const yDb = (db: number) => Math.min(h, ((top - db) / 10) * (h / ROWS));

  // One point per pixel column: the strongest bin in it, so narrow peaks never vanish
  const path = new Path2D();
  let column = -1;
  let best = -Infinity;
  let started = false;
  const flush = () => {
    if (column < 0) return;
    if (started) path.lineTo(column, yDb(best));
    else path.moveTo(column, yDb(best));
    started = true;
  };
  for (let k = 0; k < data.freq.length && data.freq[k]! <= span; k++) {
    const x = Math.round((data.freq[k]! / span) * w);
    if (x !== column) {
      flush();
      column = x;
      best = -Infinity;
    }
    best = Math.max(best, toDbv(data.amplitude[k]!));
  }
  flush();
  phosphor(ctx, path, probe.color);

  for (let r = 1; r < ROWS; r += 2) tag(ctx, `${top - r * 10} dBV`, 4, (r * h) / ROWS - 6, '#64748b');
  const f = data.fundamental;
  if (f && f.freq <= span) {
    const x = (f.freq / span) * w;
    const y = yDb(toDbv(f.amplitude));
    ctx.fillStyle = AMBER;
    ctx.beginPath();
    ctx.moveTo(x, y - 2);
    ctx.lineTo(x - 5, y - 10);
    ctx.lineTo(x + 5, y - 10);
    ctx.fill();
    card(
      ctx,
      [
        { text: `Peak ${formatHz(f.freq)}`, color: AMBER },
        { text: `${toDbv(f.amplitude).toFixed(1)} dBV (${formatVolts(f.amplitude)} pk)`, color: '#e2e8f0' },
        ...(data.thdPercent !== null ? [{ text: `THD ${data.thdPercent.toFixed(1)} %`, color: '#e2e8f0' }] : []),
      ],
      w - 8,
      6,
      w,
      h,
    );
  }
  tag(ctx, `CH${s.settings.fftChannel + 1} FFT · Hann · ${formatHz(span / COLS)}/div · 10 dB/div`, 6, h - 8, probe.color);
}

export function drawScope(ctx: CanvasRenderingContext2D, w: number, h: number, s: ScopeScreen): void {
  const view = s.settings.view;
  graticule(ctx, w, h, view === 'yt' ? ZERO_ROW : view === 'xy' ? ROWS / 2 : ROWS);
  if (view === 'yt') drawTime(ctx, w, h, s);
  else if (view === 'xy') drawXy(ctx, w, h, s);
  else drawFft(ctx, w, h, s);

  const label = { auto: 'AUTO', triggered: "TRIG'D", waiting: 'WAIT', armed: 'ARMED', stopped: 'STOP', hold: 'HOLD' }[s.state];
  const color = s.state === 'triggered' || s.state === 'auto' ? '#4ade80' : s.state === 'stopped' || s.state === 'hold' ? '#fb7185' : AMBER;
  if (view === 'yt') tag(ctx, label, w - 6, h - 8, color, 'right');
  if (!s.plots.some(Boolean)) {
    tag(ctx, 'No signal: press Pick on a channel, then click a pin or wire', w / 2, h / 2 - 12, '#94a3b8', 'center');
  }
}
