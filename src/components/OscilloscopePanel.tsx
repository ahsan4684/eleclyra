import { useEffect, useRef, useState } from 'react';
import { Activity, Crosshair, Pause, Play, RotateCcw, X } from 'lucide-react';
import { getAllWorldPins } from '../engine/catalog.ts';
import type { ProbeSampleFrame } from '../engine/types.ts';
import { scopeBufferRef, useCircuitStore } from '../store/circuitStore.ts';

interface ChannelStats {
  min: number;
  max: number;
  avg: number;
  freqHz: number;
}

interface OscilloscopePanelProps {
  embedded?: boolean;
}

function formatScopeTime(sec: number): string {
  const abs = Math.abs(sec);
  if (abs < 1e-3) return `${(sec * 1e6).toFixed(0)}µs`;
  if (abs < 1) return `${(sec * 1e3).toFixed(2)}ms`;
  return `${sec.toFixed(3)}s`;
}

function sampleTraceAt(frames: ProbeSampleFrame[], ch: number, t: number): number {
  if (frames.length === 0) return NaN;
  if (t <= frames[0]!.t) return frames[0]!.voltages[ch]!;
  const n = frames.length;
  if (t >= frames[n - 1]!.t) return frames[n - 1]!.voltages[ch]!;
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid]!.t <= t) lo = mid;
    else hi = mid;
  }
  const f0 = frames[lo]!;
  const f1 = frames[hi]!;
  const v0 = f0.voltages[ch]!;
  const v1 = f1.voltages[ch]!;
  if (!Number.isFinite(v0) || !Number.isFinite(v1)) return v0;
  const span = f1.t - f0.t;
  if (span <= 0) return v0;
  const frac = (t - f0.t) / span;
  return v0 + (v1 - v0) * frac;
}

export function OscilloscopePanel({ embedded = false }: OscilloscopePanelProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frozenFramesRef = useRef<ProbeSampleFrame[] | null>(null);
  const hoverCursorRef = useRef<{ x: number; y: number; active: boolean }>({
    x: 0,
    y: 0,
    active: false,
  });
  const pinnedRefTimeRef = useRef<number | null>(null);
  const windowInfoRef = useRef<{ startT: number; secSpan: number }>({
    startT: 0,
    secSpan: 0.05,
  });
  const statsRef = useRef<Array<ChannelStats | null>>([null, null, null, null]);

  const [msPerDiv, setMsPerDiv] = useState(2);
  const [masterVDiv, setMasterVDiv] = useState<string>('custom');
  const [frozen, setFrozen] = useState(false);
  const [triggerMode, setTriggerMode] = useState<'auto' | 'rising' | 'falling'>('rising');
  const [triggerSourceIdx, setTriggerSourceIdx] = useState(0);
  const [triggerLevel, setTriggerLevel] = useState(1.5);
  const [hasPinnedCursor, setHasPinnedCursor] = useState(false);
  const [stats, setStats] = useState<Array<ChannelStats | null>>([null, null, null, null]);

  const document = useCircuitStore((s) => s.document);
  const activeProbeIndex = useCircuitStore((s) => s.activeProbeIndex);
  const tool = useCircuitStore((s) => s.tool);
  const setTool = useCircuitStore((s) => s.setTool);
  const setActiveProbeIndex = useCircuitStore((s) => s.setActiveProbeIndex);
  const updateProbe = useCircuitStore((s) => s.updateProbe);
  const setShowOscilloscope = useCircuitStore((s) => s.setShowOscilloscope);

  // Build selectable component pins + wire nets for probe attachment dropdown
  const targetOptions = [
    ...document.components.flatMap((comp) =>
      getAllWorldPins(comp, document.customIcs).map((p) => ({
        key: `${comp.id}:${p.pinId}`,
        label: `${comp.label}.${p.label}`,
      })),
    ),
    ...document.wires.map((w, idx) => ({
      key: `wire:${w.id}`,
      label: `Wire #${idx + 1} (${w.id})`,
    })),
  ];

  // Latest settings ref for 60fps Canvas loop
  const optsRef = useRef({
    msPerDiv,
    frozen,
    triggerMode,
    triggerSourceIdx,
    triggerLevel,
    probes: document.probes,
  });
  optsRef.current = {
    msPerDiv,
    frozen,
    triggerMode,
    triggerSourceIdx,
    triggerLevel,
    probes: document.probes,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastStatsMs = 0;

    const resize = () => {
      const r = canvas.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    const draw = (now: number) => {
      const r = canvas.getBoundingClientRect();
      const w = r.width;
      const h = r.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const {
        msPerDiv: mpd,
        triggerMode: trigMode,
        triggerSourceIdx: trigIdx,
        triggerLevel: trigLvl,
        probes,
      } = optsRef.current;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Deep CRT/OLED graticule background
      ctx.fillStyle = '#040812';
      ctx.fillRect(0, 0, w, h);

      const cols = 10;
      const rows = 6;
      const dx = w / cols;
      const dy = h / rows;

      ctx.strokeStyle = 'rgba(56, 189, 248, 0.11)';
      ctx.lineWidth = 1;
      for (let c = 1; c < cols; c++) {
        ctx.beginPath();
        ctx.moveTo(c * dx, 0);
        ctx.lineTo(c * dx, h);
        ctx.stroke();
      }
      for (let row = 1; row < rows; row++) {
        ctx.beginPath();
        ctx.moveTo(0, row * dy);
        ctx.lineTo(w, row * dy);
        ctx.stroke();
      }

      // 0V center baseline
      const zeroY = h * 0.62;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
      ctx.beginPath();
      ctx.moveTo(0, zeroY);
      ctx.lineTo(w, zeroY);
      ctx.stroke();

      const frames =
        optsRef.current.frozen && frozenFramesRef.current
          ? frozenFramesRef.current
          : scopeBufferRef.frames;
      const windowSec = (mpd * cols) / 1000;

      if (frames.length >= 2) {
        const latestT = frames[frames.length - 1]!.t;
        let windowEndT = latestT;

        // Edge trigger alignment (anchor trigger crossing at 20% from left edge)
        if (trigMode !== 'auto') {
          const searchMinT = Math.max(0, latestT - windowSec * 2.5);
          for (let i = frames.length - 2; i >= 1; i--) {
            const fCurr = frames[i]!;
            const fNext = frames[i + 1]!;
            if (fCurr.t < searchMinT) break;
            if (latestT - fCurr.t < windowSec * 0.2) continue;
            const v0 = fCurr.voltages[trigIdx]!;
            const v1 = fNext.voltages[trigIdx]!;
            if (!Number.isFinite(v0) || !Number.isFinite(v1)) continue;
            const hit =
              trigMode === 'rising'
                ? v0 < trigLvl && v1 >= trigLvl
                : v0 > trigLvl && v1 <= trigLvl;
            if (hit) {
              windowEndT = fCurr.t + windowSec * 0.8;
              if (windowEndT > latestT) windowEndT = latestT;
              break;
            }
          }
        }

        const windowStartT = windowEndT - windowSec;
        windowInfoRef.current.startT = windowStartT;
        windowInfoRef.current.secSpan = windowSec;

        // Binary search start index
        let lo = 0;
        let hi = frames.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (frames[mid]!.t < windowStartT) lo = mid + 1;
          else hi = mid;
        }
        const startIdx = Math.max(0, lo - 1);

        // Trigger level dashed indicator
        if (trigMode !== 'auto') {
          const trigCh = probes[trigIdx];
          const vDiv = trigCh?.vDiv ?? 2;
          const trigY = zeroY - (trigLvl / vDiv) * dy;
          if (trigY >= 0 && trigY <= h) {
            ctx.save();
            ctx.strokeStyle = 'rgba(244, 63, 94, 0.45)';
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(0, trigY);
            ctx.lineTo(w, trigY);
            ctx.stroke();
            ctx.restore();
          }
        }

        const nextStats: Array<ChannelStats | null> = [null, null, null, null];

        for (let ch = 0; ch < 4; ch++) {
          const probe = probes[ch];
          if (!probe || !probe.enabled || !probe.targetKey) continue;

          ctx.strokeStyle = probe.color;
          ctx.lineWidth = 1.85;
          ctx.beginPath();
          let started = false;
          let minV = Infinity;
          let maxV = -Infinity;
          let sumV = 0;
          let count = 0;
          let crossings = 0;
          let prevMidAbove: boolean | null = null;
          let firstCrossT = -1;
          let lastCrossT = -1;

          // Decimate safely if > 2000 samples in window
          const spanCount = frames.length - startIdx;
          const stride = Math.max(1, Math.floor(spanCount / Math.max(400, w * 1.5)));

          for (let i = startIdx; i < frames.length; i += stride) {
            const f = frames[i]!;
            if (f.t > windowEndT) break;
            const v = f.voltages[ch]!;
            if (!Number.isFinite(v)) continue;

            const px = ((f.t - windowStartT) / windowSec) * w;
            const py = zeroY - ((v + probe.offset) / probe.vDiv) * dy;

            if (!started) {
              ctx.moveTo(px, py);
              started = true;
            } else {
              ctx.lineTo(px, py);
            }

            if (v < minV) minV = v;
            if (v > maxV) maxV = v;
            sumV += v;
            count++;
          }
          ctx.stroke();

          if (count > 2) {
            const mid = (minV + maxV) * 0.5;
            if (maxV - minV > 0.2) {
              for (let i = startIdx; i < frames.length; i++) {
                const f = frames[i]!;
                if (f.t > windowEndT) break;
                const v = f.voltages[ch]!;
                if (!Number.isFinite(v)) continue;
                const above = v >= mid;
                if (prevMidAbove === false && above) {
                  crossings++;
                  if (firstCrossT < 0) firstCrossT = f.t;
                  lastCrossT = f.t;
                }
                prevMidAbove = above;
              }
            }
            const freqHz =
              crossings >= 2 && lastCrossT > firstCrossT
                ? (crossings - 1) / (lastCrossT - firstCrossT)
                : 0;
            nextStats[ch] = {
              min: minV,
              max: maxV,
              avg: sumV / count,
              freqHz,
            };
          }
        }

        statsRef.current = nextStats;
        if (now - lastStatsMs > 180) {
          lastStatsMs = now;
          setStats(nextStats);
        }

        // Pinned reference delta cursor T1
        const pinnedT = pinnedRefTimeRef.current;
        if (pinnedT !== null && pinnedT >= windowStartT && pinnedT <= windowEndT) {
          const pinX = ((pinnedT - windowStartT) / windowSec) * w;
          ctx.save();
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.8)';
          ctx.lineWidth = 1.25;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(pinX, 0);
          ctx.lineTo(pinX, h);
          ctx.stroke();
          ctx.fillStyle = '#f59e0b';
          ctx.font = 'bold 9px ui-monospace, monospace';
          ctx.fillText('T1', Math.min(w - 18, pinX + 4), 11);
          ctx.restore();
        }

        // Live 60fps interactive hover crosshair cursor showing exact voltage and frequency
        const hc = hoverCursorRef.current;
        if (hc.active && w > 20 && h > 20) {
          const cx = Math.max(0, Math.min(w, hc.x));
          const cy = Math.max(0, Math.min(h, hc.y));
          const hoverT = windowStartT + (cx / w) * windowSec;

          ctx.save();
          ctx.strokeStyle = 'rgba(0, 240, 255, 0.55)';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(cx, 0);
          ctx.lineTo(cx, h);
          ctx.stroke();

          ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
          ctx.beginPath();
          ctx.moveTo(0, cy);
          ctx.lineTo(w, cy);
          ctx.stroke();
          ctx.setLineDash([]);

          const hudLines: Array<{ text: string; color: string }> = [
            { text: `t = ${formatScopeTime(hoverT)}`, color: '#e2e8f0' },
          ];

          if (pinnedT !== null) {
            const dt = hoverT - pinnedT;
            const fDelta = Math.abs(dt) > 1e-9 ? 1 / Math.abs(dt) : 0;
            const fLabel = fDelta >= 1000 ? `${(fDelta / 1000).toFixed(2)}kHz` : `${fDelta.toFixed(1)}Hz`;
            hudLines.push({
              text: `Δt ${formatScopeTime(dt)} (${fLabel})`,
              color: '#fbbf24',
            });
          }

          for (let ch = 0; ch < 4; ch++) {
            const probe = probes[ch];
            if (!probe || !probe.enabled || !probe.targetKey) continue;
            const vSample = sampleTraceAt(frames, ch, hoverT);
            if (!Number.isFinite(vSample)) continue;

            const py = zeroY - ((vSample + probe.offset) / probe.vDiv) * dy;
            if (py >= -6 && py <= h + 6) {
              ctx.fillStyle = probe.color;
              ctx.beginPath();
              ctx.arc(cx, py, 3.6, 0, Math.PI * 2);
              ctx.fill();
              ctx.strokeStyle = '#040812';
              ctx.lineWidth = 1.2;
              ctx.stroke();
            }

            const fHz = nextStats[ch]?.freqHz ?? 0;
            const freqTag = fHz >= 1000 ? `${(fHz / 1000).toFixed(2)}kHz` : fHz > 0 ? `${fHz.toFixed(1)}Hz` : 'DC';
            hudLines.push({
              text: `${probe.id.toUpperCase()} ${vSample >= 0 ? '+' : ''}${vSample.toFixed(2)}V · ${freqTag}`,
              color: probe.color,
            });
          }

          // Floating crosshair HUD card clamped inside viewport
          ctx.font = '600 10px ui-monospace, monospace';
          let boxW = 0;
          for (const ln of hudLines) {
            boxW = Math.max(boxW, ctx.measureText(ln.text).width);
          }
          boxW += 16;
          const lineH = 14;
          const boxH = hudLines.length * lineH + 8;
          const bx = cx + boxW + 14 > w ? Math.max(6, cx - boxW - 10) : cx + 10;
          const by = Math.max(6, Math.min(h - boxH - 6, cy - boxH / 2));

          ctx.fillStyle = 'rgba(6, 10, 20, 0.92)';
          ctx.strokeStyle = 'rgba(0, 240, 255, 0.45)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(bx, by, boxW, boxH, 5);
          ctx.fill();
          ctx.stroke();

          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          for (let li = 0; li < hudLines.length; li++) {
            ctx.fillStyle = hudLines[li]!.color;
            ctx.fillText(hudLines[li]!.text, bx + 8, by + 11 + li * lineH);
          }

          ctx.restore();
        }
      }

      ctx.restore();
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  const handleMasterVDivChange = (val: string) => {
    setMasterVDiv(val);
    if (val === 'custom') return;
    const vDiv = Number(val);
    document.probes.forEach((_, idx) => updateProbe(idx, { vDiv }));
  };

  return (
    <section
      className={
        embedded
          ? 'flex h-full min-h-0 flex-1 flex-col overflow-hidden'
          : 'glass-panel z-10 flex h-56 shrink-0 flex-col overflow-hidden rounded-xl border border-cyan-500/25 shadow-[0_8px_32px_rgba(0,0,0,0.6)]'
      }
    >
      {/* Scope Header Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-3 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {!embedded && (
            <>
              <span className="flex items-center gap-1.5 font-bold tracking-wider text-cyan-300 uppercase">
                <Activity className="h-3.5 w-3.5" /> Oscilloscope
              </span>
              <div className="h-4 w-px bg-slate-800" />
            </>
          )}

          <label className="flex items-center gap-1 text-[11px] text-slate-400">
            <span>Time/div</span>
            <select
              value={msPerDiv}
              onChange={(e) => setMsPerDiv(Number(e.target.value))}
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-slate-200 outline-none focus:border-cyan-400"
            >
              <option value={0.1}>0.1 ms</option>
              <option value={0.2}>0.2 ms</option>
              <option value={0.5}>0.5 ms</option>
              <option value={2}>2 ms</option>
              <option value={5}>5 ms</option>
              <option value={20}>20 ms</option>
              <option value={100}>100 ms</option>
              <option value={250}>250 ms</option>
            </select>
          </label>

          <label className="flex items-center gap-1 text-[11px] text-slate-400">
            <span>Volts/div</span>
            <select
              value={masterVDiv}
              onChange={(e) => handleMasterVDivChange(e.target.value)}
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-slate-200 outline-none focus:border-cyan-400"
            >
              <option value="custom">Per-Ch</option>
              <option value="0.2">0.2 V</option>
              <option value="0.5">0.5 V</option>
              <option value="1">1 V</option>
              <option value="2">2 V</option>
              <option value="5">5 V</option>
              <option value="10">10 V</option>
            </select>
          </label>

          <label className="flex items-center gap-1 text-[11px] text-slate-400">
            <span>Trig</span>
            <select
              value={triggerMode}
              onChange={(e) => setTriggerMode(e.target.value as 'auto' | 'rising' | 'falling')}
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-slate-200 outline-none focus:border-cyan-400"
            >
              <option value="auto">Auto</option>
              <option value="rising">Rising ↑</option>
              <option value="falling">Falling ↓</option>
            </select>
          </label>

          {triggerMode !== 'auto' && (
            <div className="flex items-center gap-1 text-[11px] text-slate-400">
              <select
                value={triggerSourceIdx}
                onChange={(e) => setTriggerSourceIdx(Number(e.target.value))}
                className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 font-mono text-[11px] text-slate-200"
              >
                {document.probes.map((p, idx) => (
                  <option key={p.id} value={idx}>
                    {p.id.toUpperCase()}
                  </option>
                ))}
              </select>
              <input
                type="number"
                step={0.25}
                value={triggerLevel}
                onChange={(e) => setTriggerLevel(Number(e.target.value))}
                className="w-14 rounded border border-slate-700 bg-slate-900 px-1 py-0.5 font-mono text-[11px] text-rose-300"
                title="Trigger Voltage Level (V)"
              />
              <span>V</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {hasPinnedCursor && (
            <button
              type="button"
              onClick={() => {
                pinnedRefTimeRef.current = null;
                setHasPinnedCursor(false);
              }}
              className="flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300 hover:bg-amber-500/20"
              title="Clear Δt reference cursor (or click canvas)"
            >
              <Crosshair className="h-3 w-3" /> Clear T1
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (!frozen) {
                frozenFramesRef.current = [...scopeBufferRef.frames];
                setFrozen(true);
              } else {
                frozenFramesRef.current = null;
                setFrozen(false);
              }
            }}
            className={`flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${
              frozen
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-cyan-300'
            }`}
          >
            {frozen ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
            {frozen ? 'Resume' : 'Hold'}
          </button>
          <button
            type="button"
            onClick={() => {
              scopeBufferRef.clear();
              pinnedRefTimeRef.current = null;
              setHasPinnedCursor(false);
            }}
            className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-400 hover:text-slate-200"
            title="Clear Waveform Buffer"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
          {!embedded && (
            <button
              type="button"
              onClick={() => setShowOscilloscope(false)}
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              aria-label="Hide Oscilloscope"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Main Scope Viewport + Channel Strip */}
      <div className="flex min-h-0 flex-1">
        <div className="relative flex-1">
          <canvas
            ref={canvasRef}
            onPointerMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              hoverCursorRef.current.x = e.clientX - r.left;
              hoverCursorRef.current.y = e.clientY - r.top;
              hoverCursorRef.current.active = true;
            }}
            onPointerLeave={() => {
              hoverCursorRef.current.active = false;
            }}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              if (r.width <= 0) return;
              const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
              if (pinnedRefTimeRef.current !== null && e.shiftKey) {
                pinnedRefTimeRef.current = null;
                setHasPinnedCursor(false);
              } else {
                pinnedRefTimeRef.current =
                  windowInfoRef.current.startT + frac * windowInfoRef.current.secSpan;
                setHasPinnedCursor(true);
              }
            }}
            title="Hover for live V/Hz cursor · Click to pin Δt T1 cursor (Shift+Click clears)"
            className="block h-full w-full cursor-crosshair"
          />
        </div>

        {/* Channel Controls & Live Measurements */}
        <div className="scroller w-80 shrink-0 space-y-1 overflow-y-auto border-l border-slate-800/80 bg-slate-950/60 p-2">
          {document.probes.map((probe, idx) => {
            const st = stats[idx];
            const isAssigning = tool === 'probe' && activeProbeIndex === idx;
            return (
              <div
                key={probe.id}
                className="rounded border border-slate-800/90 bg-slate-900/60 px-2 py-1 text-[11px]"
              >
                <div className="flex items-center justify-between gap-1">
                  <label className="flex cursor-pointer items-center gap-1.5 font-mono font-bold">
                    <input
                      type="checkbox"
                      checked={probe.enabled}
                      onChange={(e) => updateProbe(idx, { enabled: e.target.checked })}
                    />
                    <span style={{ color: probe.color }}>{probe.id.toUpperCase()}</span>
                  </label>

                  <select
                    aria-label={`${probe.id} target node`}
                    value={probe.targetKey ?? ''}
                    onChange={(e) =>
                      updateProbe(idx, {
                        targetKey: e.target.value || null,
                        enabled: Boolean(e.target.value),
                      })
                    }
                    className="max-w-[110px] truncate rounded border border-slate-700 bg-slate-950 px-1 py-0.5 font-mono text-[10px] text-slate-200"
                  >
                    <option value="">(Unwired)</option>
                    {targetOptions.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.label}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label={`${probe.id} V/div`}
                    value={probe.vDiv}
                    onChange={(e) => {
                      setMasterVDiv('custom');
                      updateProbe(idx, { vDiv: Number(e.target.value) });
                    }}
                    className="rounded border border-slate-700 bg-slate-950 px-1 py-0.5 font-mono text-[10px] text-slate-300"
                  >
                    <option value={0.2}>0.2V</option>
                    <option value={0.5}>0.5V</option>
                    <option value={1}>1V</option>
                    <option value={2}>2V</option>
                    <option value={5}>5V</option>
                    <option value={10}>10V</option>
                  </select>

                  <button
                    type="button"
                    onClick={() => {
                      setActiveProbeIndex(idx);
                      setTool('probe');
                    }}
                    title="Click any pin or wire on schematic to attach probe"
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      isAssigning
                        ? 'bg-rose-500/30 text-rose-200'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {isAssigning ? 'Click Wire' : 'Pick'}
                  </button>
                </div>

                {probe.enabled && st && (
                  <div className="mt-0.5 flex items-center justify-between font-mono text-[10px] text-slate-400 tabular-nums">
                    <span>
                      Vpp {(st.max - st.min).toFixed(2)}V · Avg {st.avg.toFixed(2)}V
                    </span>
                    <span className="text-cyan-300">
                      {st.freqHz > 0 ? `${st.freqHz.toFixed(1)} Hz` : 'DC'}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
