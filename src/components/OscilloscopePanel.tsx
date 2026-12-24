import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Activity, Camera, Crosshair, Download, Pause, Play, RotateCcw, X } from 'lucide-react';
import { downloadCsv, toCsv, type Cell } from '../analysis/csv.ts';
import type { Spectrum } from '../analysis/fft.ts';
import { getAllWorldPins } from '../engine/catalog.ts';
import { scopeBufferRef, useCircuitStore } from '../store/circuitStore.ts';
import { acquire, channelSpectrum, type AcquireState, type Capture, type TriggerMode } from './instruments/acquire.ts';
import { fileStem, savePng } from './instruments/exportFile.ts';
import { formatHz, formatVolts, valueAt, type Slope } from './instruments/measure.ts';
import { COLS, drawScope, plotChannels, voltsAt, yOf, type Plots } from './instruments/scopeDraw.ts';
import { useScopeSettings, type Coupling, type ScopeView } from './instruments/scopeSettings.ts';

interface OscilloscopePanelProps {
  embedded?: boolean;
}

const TIME_DIVS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 250];
const V_DIVS = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20];
const SELECT = 'rounded border border-slate-700 bg-slate-900 px-1 py-0.5 font-mono text-[11px] text-slate-200 outline-none focus:border-cyan-400';
const button = (active: boolean): string =>
  `flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium ${
    active ? 'border-amber-500/50 bg-amber-500/15 text-amber-300' : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-cyan-300'
  }`;

type Drag = 'x1' | 'x2' | 'y1' | 'y2' | 'level' | 'position' | null;

export function OscilloscopePanel({ embedded = false }: OscilloscopePanelProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hoverRef = useRef({ x: 0, y: 0, active: false });
  const dragRef = useRef<Drag>(null);
  const captureRef = useRef<Capture | null>(null);
  const plotsRef = useRef<Plots>([null, null, null, null]);
  const spectrumRef = useRef<Spectrum | null>(null);
  const [plots, setPlots] = useState<Plots>([null, null, null, null]);
  const [masterVDiv, setMasterVDiv] = useState('custom');

  const settings = useScopeSettings();
  const doc = useCircuitStore((s) => s.document);
  const activeProbeIndex = useCircuitStore((s) => s.activeProbeIndex);
  const tool = useCircuitStore((s) => s.tool);
  const setTool = useCircuitStore((s) => s.setTool);
  const setActiveProbeIndex = useCircuitStore((s) => s.setActiveProbeIndex);
  const updateProbe = useCircuitStore((s) => s.updateProbe);
  const setShowOscilloscope = useCircuitStore((s) => s.setShowOscilloscope);

  const targetOptions = [
    ...doc.components.flatMap((comp) =>
      getAllWorldPins(comp, doc.customIcs).map((p) => ({ key: `${comp.id}:${p.pinId}`, label: `${comp.label}.${p.label}` })),
    ),
    ...doc.wires.map((w, idx) => ({ key: `wire:${w.id}`, label: `Wire #${idx + 1} (${w.id})` })),
  ];

  const probesRef = useRef(doc.probes);
  probesRef.current = doc.probes;

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const layer = document.createElement('canvas');
    let rafId = 0;
    let lastSlowMs = 0;

    const resize = () => {
      const r = canvas.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = layer.width = Math.round(r.width * dpr);
      canvas.height = layer.height = Math.round(r.height * dpr);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    const draw = (now: number) => {
      const r = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const s = useScopeSettings.getState();
      const probes = probesRef.current;
      const frames = scopeBufferRef.frames;

      let state: AcquireState | 'hold' = 'hold';
      if (s.held) {
        captureRef.current = s.held;
      } else {
        const next = acquire(
          frames,
          {
            mode: s.triggerMode,
            slope: s.slope,
            source: s.source,
            level: s.level,
            position: s.position,
            windowSec: (s.msPerDiv * COLS) / 1000,
          },
          captureRef.current,
          s.armT,
        );
        captureRef.current = next.capture;
        state = next.state;
        // Single shot: freeze on the first trigger
        if (next.state === 'stopped' && next.capture) s.set({ held: next.capture });
      }

      const capture = captureRef.current;
      plotsRef.current = plotChannels(capture, probes, s.coupling, s.held ? s.held.frames : frames);
      const slow = now - lastSlowMs > 200;
      if (slow) {
        lastSlowMs = now;
        setPlots(plotsRef.current);
        spectrumRef.current = s.view === 'fft' ? channelSpectrum(s.held ? s.held.frames : frames, s.fftChannel) : null;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawScope(ctx, r.width, r.height, {
        settings: s,
        probes,
        capture,
        plots: plotsRef.current,
        spectrum: spectrumRef.current,
        state: s.held && s.triggerMode === 'single' ? 'stopped' : state,
        hover: hoverRef.current,
        layer,
        dpr,
      });
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  const point = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height };
  };

  const hitTest = (x: number, y: number, w: number, h: number): Drag => {
    const s = useScopeSettings.getState();
    if (s.view !== 'yt') return null;
    if (y < 12 && Math.abs(x - s.position * w) < 10) return 'position';
    const source = doc.probes[s.source];
    const removed = plotsRef.current[s.source]?.removed ?? 0;
    if (source && x > w - 34 && Math.abs(y - yOf(s.level - removed, source, h)) < 9) return 'level';
    const c = s.cursors;
    if (!c.on) return null;
    const probe = doc.probes[c.channel] ?? doc.probes[0]!;
    if (Math.abs(x - c.x1 * w) < 6) return 'x1';
    if (Math.abs(x - c.x2 * w) < 6) return 'x2';
    if (Math.abs(y - yOf(c.y1 * probe.vDiv - probe.offset, probe, h)) < 6) return 'y1';
    if (Math.abs(y - yOf(c.y2 * probe.vDiv - probe.offset, probe, h)) < 6) return 'y2';
    return null;
  };

  const drag = (x: number, y: number, w: number, h: number) => {
    const s = useScopeSettings.getState();
    const fx = Math.max(0, Math.min(1, x / w));
    const cy = Math.max(0, Math.min(h, y));
    const kind = dragRef.current;
    if (kind === 'x1' || kind === 'x2') s.setCursors({ [kind]: fx });
    else if (kind === 'position') s.set({ position: Math.max(0.1, Math.min(0.9, fx)) });
    else if (kind === 'level') {
      const source = doc.probes[s.source]!;
      s.set({ level: Math.round((voltsAt(cy, source, h) + (plotsRef.current[s.source]?.removed ?? 0)) * 100) / 100 });
    } else if (kind === 'y1' || kind === 'y2') {
      const probe = doc.probes[s.cursors.channel] ?? doc.probes[0]!;
      s.setCursors({ [kind]: (voltsAt(cy, probe, h) + probe.offset) / probe.vDiv });
    }
  };

  const hold = () => settings.set({ held: settings.held ? null : captureRef.current, triggerMode: settings.triggerMode === 'single' && settings.held ? 'auto' : settings.triggerMode });

  const armSingle = () => {
    const last = scopeBufferRef.frames[scopeBufferRef.frames.length - 1];
    captureRef.current = null;
    settings.set({ triggerMode: 'single', held: null, armT: last?.t ?? 0 });
  };

  const setLevelHalf = () => {
    const plot = plotsRef.current[settings.source];
    if (plot?.stats) settings.set({ level: Math.round(((plot.stats.min + plot.stats.max) / 2) * 100) / 100 });
  };

  const exportCsv = () => {
    const stem = fileStem(doc.name);
    if (settings.view === 'fft') {
      const data = spectrumRef.current;
      if (!data) return;
      downloadCsv(`${stem}-fft.csv`, toCsv(['frequency_hz', 'amplitude_v_peak'], data.freq.map((f, k) => [f, data.amplitude[k]!])));
      return;
    }
    const capture = captureRef.current;
    if (!capture) return;
    const active = plotsRef.current.map((p, ch) => ({ p, ch })).filter((c) => c.p);
    const zero = capture.triggerT ?? capture.startT;
    const rows: Cell[][] = capture.frames.map((f) => [
      Number((f.t - zero).toFixed(9)),
      ...active.map(({ ch }) => (Number.isFinite(f.voltages[ch]!) ? f.voltages[ch]! : null)),
    ]);
    downloadCsv(`${stem}-scope.csv`, toCsv(['time_s', ...active.map(({ ch }) => `CH${ch + 1}_V`)], rows));
  };

  const exportPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const caption = plotsRef.current.flatMap((plot, ch) => {
      const st = plot?.stats;
      if (!st) return [];
      return [{
        text: `CH${ch + 1}  Vpp ${formatVolts(st.vpp)}  RMS ${formatVolts(st.rms)}  Mean ${formatVolts(st.mean)}  Freq ${formatHz(st.freq)}${st.duty === null ? '' : `  Duty ${(st.duty * 100).toFixed(1)} %`}`,
        color: doc.probes[ch]!.color,
      }];
    });
    savePng(canvas, `${fileStem(doc.name)}-scope.png`, caption);
  };

  const channelSelect = (label: string, value: number, onChange: (v: number) => void) => (
    <select aria-label={label} value={value} onChange={(e) => onChange(Number(e.target.value))} className={SELECT}>
      {doc.probes.map((p, i) => (
        <option key={p.id} value={i}>{p.id.toUpperCase()}</option>
      ))}
    </select>
  );

  return (
    <section
      className={
        embedded
          ? '@container flex h-full min-h-0 flex-1 flex-col overflow-hidden'
          : '@container glass-panel z-10 flex h-56 shrink-0 flex-col overflow-hidden rounded-xl border border-cyan-500/25 shadow-[0_8px_32px_rgba(0,0,0,0.6)]'
      }
    >
      <div className="scroller flex shrink-0 items-center gap-2 overflow-x-auto border-b border-slate-800/80 px-2 py-1 text-[11px] whitespace-nowrap text-slate-400 [scrollbar-width:thin] @min-[36rem]:flex-wrap">
        {!embedded && (
          <span className="flex items-center gap-1.5 font-bold tracking-wider text-cyan-300 uppercase">
            <Activity className="h-3.5 w-3.5" /> Oscilloscope
          </span>
        )}

        <div className="flex rounded border border-slate-800 bg-slate-950/70 p-0.5 text-[10px] font-semibold">
          {(['yt', 'xy', 'fft'] as ScopeView[]).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={settings.view === v}
              onClick={() => settings.set({ view: v })}
              className={`rounded px-1.5 py-0.5 ${settings.view === v ? 'bg-cyan-500/20 text-cyan-200' : 'hover:text-slate-200'}`}
            >
              {v === 'yt' ? 'Y-T' : v.toUpperCase()}
            </button>
          ))}
        </div>

        <label className="flex items-center gap-1">
          Time/div
          <select value={settings.msPerDiv} onChange={(e) => settings.set({ msPerDiv: Number(e.target.value), held: null })} className={SELECT}>
            {TIME_DIVS.map((v) => (
              <option key={v} value={v}>{v} ms</option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-1">
          Volts/div
          <select
            value={masterVDiv}
            onChange={(e) => {
              setMasterVDiv(e.target.value);
              if (e.target.value !== 'custom') doc.probes.forEach((_, i) => updateProbe(i, { vDiv: Number(e.target.value) }));
            }}
            className={SELECT}
          >
            <option value="custom">Per-Ch</option>
            {V_DIVS.map((v) => (
              <option key={v} value={v}>{v} V</option>
            ))}
          </select>
        </label>

        {settings.view === 'yt' && (
          <div className="flex items-center gap-1">
            Trig
            <select
              aria-label="Trigger mode"
              value={settings.triggerMode}
              onChange={(e) => (e.target.value === 'single' ? armSingle() : settings.set({ triggerMode: e.target.value as TriggerMode, held: null }))}
              className={SELECT}
            >
              <option value="auto">Auto</option>
              <option value="normal">Normal</option>
              <option value="single">Single</option>
            </select>
            <select aria-label="Trigger slope" value={settings.slope} onChange={(e) => settings.set({ slope: e.target.value as Slope })} className={SELECT}>
              <option value="rising">Rising ↑</option>
              <option value="falling">Falling ↓</option>
            </select>
            {channelSelect('Trigger source', settings.source, (source) => settings.set({ source }))}
            <input
              type="number"
              step={0.1}
              aria-label="Trigger level (V)"
              value={settings.level}
              onChange={(e) => settings.set({ level: Number(e.target.value) })}
              className={`${SELECT} w-14`}
            />
            <button type="button" onClick={setLevelHalf} className={button(false)} title="Set the trigger level to the middle of the signal">
              50%
            </button>
            {settings.triggerMode === 'single' && (
              <button type="button" onClick={armSingle} className={button(false)}>Arm</button>
            )}
          </div>
        )}

        {settings.view === 'xy' && (
          <div className="flex items-center gap-1">
            X {channelSelect('XY X channel', settings.xyX, (xyX) => settings.set({ xyX }))}
            Y {channelSelect('XY Y channel', settings.xyY, (xyY) => settings.set({ xyY }))}
          </div>
        )}

        {settings.view === 'fft' && (
          <div className="flex items-center gap-1">
            {channelSelect('FFT channel', settings.fftChannel, (fftChannel) => settings.set({ fftChannel }))}
            Span
            <select aria-label="FFT span" value={settings.fftSpan} onChange={(e) => settings.set({ fftSpan: Number(e.target.value) })} className={SELECT}>
              <option value={0}>Auto</option>
              <option value={100}>100 Hz</option>
              <option value={1000}>1 kHz</option>
              <option value={5000}>5 kHz</option>
              <option value={1e9}>Full</option>
            </select>
          </div>
        )}

        <div className="ml-auto flex items-center gap-1">
          {settings.view === 'yt' && (
            <>
              <button
                type="button"
                aria-pressed={settings.cursors.on}
                onClick={() => settings.setCursors({ on: !settings.cursors.on })}
                className={button(settings.cursors.on)}
                title="Time and voltage cursors (drag the dashed lines)"
              >
                <Crosshair className="h-3 w-3" /> Cursors
              </button>
              {settings.cursors.on && channelSelect('Cursor channel', settings.cursors.channel, (channel) => settings.setCursors({ channel }))}
              <button type="button" aria-pressed={settings.persist} onClick={() => settings.set({ persist: !settings.persist })} className={button(settings.persist)} title="Phosphor persistence">
                Persist
              </button>
            </>
          )}
          <button type="button" onClick={hold} className={button(Boolean(settings.held))}>
            {settings.held ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
            {settings.held ? 'Resume' : 'Hold'}
          </button>
          <button type="button" onClick={exportCsv} className={button(false)} title="Export the screen record as CSV">
            <Download className="h-3 w-3" /> CSV
          </button>
          <button type="button" onClick={exportPng} className={button(false)} title="Save the screen as PNG">
            <Camera className="h-3 w-3" /> PNG
          </button>
          <button
            type="button"
            onClick={() => {
              scopeBufferRef.clear();
              captureRef.current = null;
              settings.set({ held: null, armT: 0 });
            }}
            className={button(false)}
            title="Clear Waveform Buffer"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
          {!embedded && (
            <button type="button" onClick={() => setShowOscilloscope(false)} className="rounded p-1 hover:bg-slate-800 hover:text-slate-200" aria-label="Hide Oscilloscope">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1">
          <canvas
            ref={canvasRef}
            aria-label="Oscilloscope screen"
            onPointerDown={(e) => {
              const p = point(e);
              dragRef.current = hitTest(p.x, p.y, p.w, p.h);
              // A click on the empty time screen drops cursor A there; Shift+click hides the cursors
              if (!dragRef.current && settings.view === 'yt') {
                if (e.shiftKey) settings.setCursors({ on: false });
                else {
                  settings.setCursors({ on: true });
                  dragRef.current = 'x1';
                  drag(p.x, p.y, p.w, p.h);
                }
              }
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const p = point(e);
              hoverRef.current = { x: p.x, y: p.y, active: true };
              if (dragRef.current) drag(p.x, p.y, p.w, p.h);
            }}
            onPointerUp={() => {
              dragRef.current = null;
            }}
            onPointerLeave={() => {
              hoverRef.current.active = false;
            }}
            title="Drag cursors, trigger level or trigger position · Shift+Click hides cursors"
            className="absolute inset-0 block h-full w-full cursor-crosshair touch-none"
          />
        </div>

        <div className="scroller w-64 max-w-[45%] shrink-0 space-y-1 overflow-y-auto border-l border-slate-800/80 bg-slate-950/60 p-1.5">
          {doc.probes.map((probe, idx) => {
            const plot = plots[idx];
            const st = plot?.stats;
            const isAssigning = tool === 'probe' && activeProbeIndex === idx;
            return (
              <div key={probe.id} className="rounded border border-slate-800/90 border-l-2 bg-slate-900/60 px-1.5 py-1 text-[11px]" style={{ borderLeftColor: probe.color }}>
                <div className="flex items-center gap-1">
                  <label className="flex cursor-pointer items-center gap-1 font-mono font-bold">
                    <input type="checkbox" checked={probe.enabled} onChange={(e) => updateProbe(idx, { enabled: e.target.checked })} />
                    <span style={{ color: probe.color }}>{probe.id.toUpperCase()}</span>
                  </label>
                  <select
                    aria-label={`${probe.id} target node`}
                    value={probe.targetKey ?? ''}
                    onChange={(e) => updateProbe(idx, { targetKey: e.target.value || null, enabled: Boolean(e.target.value) })}
                    className="min-w-0 flex-1 truncate rounded border border-slate-700 bg-slate-950 px-1 py-0.5 font-mono text-[10px] text-slate-200"
                  >
                    <option value="">(Unwired)</option>
                    {targetOptions.map((opt) => (
                      <option key={opt.key} value={opt.key}>{opt.label}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveProbeIndex(idx);
                      setTool('probe');
                    }}
                    title="Click any pin or wire on schematic to attach probe"
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${isAssigning ? 'bg-rose-500/30 text-rose-200' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}`}
                  >
                    {isAssigning ? 'Click Wire' : 'Pick'}
                  </button>
                </div>
                {probe.enabled && probe.targetKey && (
                  <>
                    <div className="mt-1 flex items-center gap-1">
                      <select
                        aria-label={`${probe.id} V/div`}
                        value={probe.vDiv}
                        onChange={(e) => {
                          setMasterVDiv('custom');
                          updateProbe(idx, { vDiv: Number(e.target.value) });
                        }}
                        className={SELECT}
                      >
                        {V_DIVS.map((v) => (
                          <option key={v} value={v}>{v}V</option>
                        ))}
                      </select>
                      <button
                        type="button"
                        aria-label={`${probe.id} coupling`}
                        onClick={() => settings.set({ coupling: settings.coupling.map((c, i): Coupling => (i === idx ? (c === 'dc' ? 'ac' : 'dc') : c)) })}
                        className={button(settings.coupling[idx] === 'ac')}
                      >
                        {settings.coupling[idx] === 'ac' ? 'AC' : 'DC'}
                      </button>
                      <span className="ml-auto text-[10px] text-slate-500">Pos</span>
                      <button type="button" aria-label={`${probe.id} move up`} className={button(false)} onClick={() => updateProbe(idx, { offset: probe.offset + probe.vDiv / 2 })}>▲</button>
                      <button type="button" aria-label={`${probe.id} move down`} className={button(false)} onClick={() => updateProbe(idx, { offset: probe.offset - probe.vDiv / 2 })}>▼</button>
                    </div>
                    {st && (
                      <dl className="mt-1 grid grid-cols-2 gap-x-2 whitespace-nowrap font-mono text-[10px] tabular-nums">
                        {(
                          [
                            ['Vpp', formatVolts(st.vpp)],
                            ['RMS', formatVolts(st.rms)],
                            ['Mean', formatVolts(st.mean)],
                            ['Freq', st.freq === null ? 'DC' : formatHz(st.freq)],
                            ['Duty', st.duty === null ? '—' : `${(st.duty * 100).toFixed(1)} %`],
                            ['Max', formatVolts(st.max)],
                            ['Min', formatVolts(st.min)],
                            ['Now', formatVolts(valueAt(plot!, Infinity) + plot!.removed)],
                          ] as const
                        ).map(([name, value]) => (
                          <div key={name} className="flex justify-between gap-1">
                            <dt className="text-slate-500">{name}</dt>
                            <dd className="text-slate-200">{value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
