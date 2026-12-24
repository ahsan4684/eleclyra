import { useEffect, useRef, useState } from 'react';
import { Binary, Download, Pause, Play, RotateCcw, SlidersHorizontal, Wand2, X } from 'lucide-react';
import { decodeAllProtocols } from '../engine/analyzer/protocolDecoder.ts';
import { exportLogicCaptureToVcd } from '../engine/analyzer/vcd.ts';
import type { DecodedProtocolPacket, LogicChannelMeta, LogicSampleEvent } from '../engine/types.ts';
import { logicBufferRef, scopeBufferRef, useCircuitStore } from '../store/circuitStore.ts';
import { downloadCsv, toCsv } from '../analysis/csv.ts';
import { fileStem, savePng } from './instruments/exportFile.ts';
import { logicRows, pulseInfo, withTail } from './instruments/logicMath.ts';
import { formatHz, formatTime } from './instruments/measure.ts';

interface LogicAnalyzerPanelProps {
  embedded?: boolean;
  onPacketCountChange?: (count: number) => void;
}

const LANE_COLORS = [
  '#00f0ff',
  '#f43f5e',
  '#10b981',
  '#f59e0b',
  '#a855f7',
  '#38bdf8',
  '#fb923c',
  '#22d3ee',
];

export function LogicAnalyzerPanel({
  embedded = false,
  onPacketCountChange,
}: LogicAnalyzerPanelProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frozenCaptureRef = useRef<{
    channels: LogicChannelMeta[];
    samples: LogicSampleEvent[];
    now: number;
  } | null>(null);
  const hoverXRef = useRef<{ x: number; y: number; active: boolean }>({ x: 0, y: 0, active: false });
  const cursorsRef = useRef<{ a: number | null; b: number | null }>({ a: null, b: null });
  const viewRef = useRef({ startT: 0, span: 1, labelW: 92, waveW: 1 });
  const scrollRef = useRef(0);
  const selectedPacketRef = useRef<string | null>(null);
  const decodedPacketsRef = useRef<DecodedProtocolPacket[]>([]);

  const [windowMs, setWindowMs] = useState(25);
  const [frozen, setFrozen] = useState(false);
  const [showMapper, setShowMapper] = useState(false);
  const [filterProto, setFilterProto] = useState<'ALL' | 'UART' | 'I2C' | 'SPI'>('ALL');
  const [selectedPacketId, setSelectedPacketId] = useState<string | null>(null);
  const [packets, setPackets] = useState<DecodedProtocolPacket[]>([]);

  const documentName = useCircuitStore((s) => s.document.name);
  const logicChannels = useCircuitStore((s) => s.logicChannels);
  const logicMapping = useCircuitStore((s) => s.logicMapping);
  const setLogicMapping = useCircuitStore((s) => s.setLogicMapping);
  const autoDetectLogicMapping = useCircuitStore((s) => s.autoDetectLogicMapping);
  const setShowInstrumentsDock = useCircuitStore((s) => s.setShowInstrumentsDock);

  selectedPacketRef.current = selectedPacketId;

  const optsRef = useRef({
    windowMs,
    frozen,
    logicMapping,
    filterProto,
  });
  optsRef.current = {
    windowMs,
    frozen,
    logicMapping,
    filterProto,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastDecodeMs = 0;
    let lastSignature = '';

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
      const { windowMs: winMs, frozen: isFrozen, logicMapping: mapping, filterProto: protoFilter } =
        optsRef.current;

      const cap =
        isFrozen && frozenCaptureRef.current
          ? frozenCaptureRef.current
          : { channels: logicBufferRef.channels, samples: logicBufferRef.samples };

      const { channels, samples } = cap;
      const now2 =
        isFrozen && frozenCaptureRef.current
          ? frozenCaptureRef.current.now
          : (scopeBufferRef.frames[scopeBufferRef.frames.length - 1]?.t ?? 0);
      const lastT = samples[samples.length - 1]?.t ?? 0;
      // Changes on new samples, a new pin mapping, or once the lines have been idle long enough to end a frame
      const signature = `${samples.length}|${lastT}|${now2 - lastT > 0.02}|${JSON.stringify(mapping)}`;

      // Refresh decoded UART / I2C / SPI packets cleanly (~6Hz or when samples grow)
      if (now - lastDecodeMs > 160 && signature !== lastSignature) {
        lastDecodeMs = now;
        lastSignature = signature;
        const decoded = decodeAllProtocols(channels, withTail(samples, now2), mapping);
        decodedPacketsRef.current = decoded;
        setPackets(decoded);
        onPacketCountChange?.(decoded.length);
      }

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Deep OLED logic background
      ctx.fillStyle = '#040812';
      ctx.fillRect(0, 0, w, h);

      const labelW = 92;
      const waveW = Math.max(40, w - labelW);
      const topOverlayH = 22;

      // Left channel sidebar separator
      ctx.fillStyle = 'rgba(10, 17, 34, 0.9)';
      ctx.fillRect(0, 0, labelW, h);
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(labelW, 0);
      ctx.lineTo(labelW, h);
      ctx.stroke();

      // Time grid vertical lines
      const cols = 8;
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.08)';
      for (let c = 1; c < cols; c++) {
        const gx = labelW + (c / cols) * waveW;
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, h);
        ctx.stroke();
      }

      if (channels.length === 0 || samples.length === 0) {
        ctx.fillStyle = '#64748b';
        ctx.font = '11px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('Waiting for digital pin transitions...', labelW + waveW / 2, h / 2);
        ctx.restore();
        rafId = requestAnimationFrame(draw);
        return;
      }

      const latestT = samples[samples.length - 1]!.t;
      const windowSec = winMs / 1000;
      const windowStartT = Math.max(0, latestT - windowSec);
      const span = Math.max(1e-6, latestT - windowStartT);

      // Binary search starting event at or just before windowStartT
      let lo = 0;
      let hi = samples.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (samples[mid]!.t < windowStartT) lo = mid + 1;
        else hi = mid;
      }
      const startIdx = Math.max(0, lo - 1);

      viewRef.current = { startT: windowStartT, span, labelW, waveW };
      // Lanes keep a readable height; the rest of the channels are reached with the mouse wheel
      const laneAreaH = Math.max(36, h - topOverlayH - 6);
      const visibleCount = Math.min(channels.length, Math.max(1, Math.floor(laneAreaH / 20)));
      const first = Math.min(scrollRef.current, channels.length - visibleCount);
      scrollRef.current = first;
      const laneH = laneAreaH / visibleCount;

      // Top bar decoded protocol packet overlay ribbons
      ctx.fillStyle = 'rgba(15, 23, 42, 0.75)';
      ctx.fillRect(labelW, 0, waveW, topOverlayH);
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.5)';
      ctx.beginPath();
      ctx.moveTo(labelW, topOverlayH);
      ctx.lineTo(w, topOverlayH);
      ctx.stroke();

      const allDecoded = decodedPacketsRef.current;
      for (let i = 0; i < allDecoded.length; i++) {
        const pkt = allDecoded[i]!;
        if (protoFilter !== 'ALL' && pkt.protocol !== protoFilter) continue;
        if (pkt.tEnd < windowStartT || pkt.tStart > latestT) continue;
        const x1 = labelW + Math.max(0, ((pkt.tStart - windowStartT) / span) * waveW);
        const x2 = labelW + Math.min(waveW, ((pkt.tEnd - windowStartT) / span) * waveW);
        const pw = Math.max(14, x2 - x1);

        const isSel = selectedPacketRef.current === pkt.id;
        const bg =
          pkt.protocol === 'UART'
            ? 'rgba(0, 240, 255, 0.22)'
            : pkt.protocol === 'I2C'
              ? 'rgba(16, 185, 129, 0.24)'
              : 'rgba(245, 158, 11, 0.24)';
        const border =
          pkt.protocol === 'UART'
            ? '#00f0ff'
            : pkt.protocol === 'I2C'
              ? '#10b981'
              : '#f59e0b';

        ctx.fillStyle = bg;
        ctx.strokeStyle = isSel ? '#ffffff' : border;
        ctx.lineWidth = isSel ? 1.5 : 1;
        ctx.beginPath();
        ctx.roundRect(x1, 3, pw, topOverlayH - 6, 3);
        ctx.fill();
        ctx.stroke();

        if (pw >= 24) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(x1 + 2, 3, pw - 4, topOverlayH - 6);
          ctx.clip();
          ctx.fillStyle = '#f8fafc';
          ctx.font = 'bold 9px ui-monospace, monospace';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(pkt.summary, x1 + 4, topOverlayH / 2);
          ctx.restore();
        }
      }

      ctx.fillStyle = '#94a3b8';
      ctx.font = 'bold 9px ui-monospace, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('BUS DECODE', 8, topOverlayH / 2);

      // Draw each digital square trace lane
      for (let row = 0; row < visibleCount; row++) {
        const bitIdx = first + row;
        const ch = channels[bitIdx]!;
        const color = LANE_COLORS[bitIdx % LANE_COLORS.length]!;
        const yTop = topOverlayH + 3 + row * laneH;
        const yHigh = yTop + Math.max(3, laneH * 0.2);
        const yLow = yTop + Math.max(8, laneH * 0.8);

        if (bitIdx % 2) {
          ctx.fillStyle = 'rgba(148, 163, 184, 0.05)';
          ctx.fillRect(0, yTop, w, laneH);
        }
        // Subtle lane divider
        if (row > 0) {
          ctx.strokeStyle = 'rgba(30, 41, 59, 0.55)';
          ctx.beginPath();
          ctx.moveTo(0, yTop);
          ctx.lineTo(w, yTop);
          ctx.stroke();
        }

        // Channel label
        ctx.fillStyle = color;
        ctx.font = '600 10px ui-monospace, monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(ch.label.slice(0, 11), 8, (yHigh + yLow) / 2);

        // Square-wave step transitions
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        ctx.beginPath();

        let prevBit = (samples[startIdx]!.bits >>> bitIdx) & 1;
        let lastX = labelW;
        let lastY = prevBit === 1 ? yHigh : yLow;
        ctx.moveTo(lastX, lastY);

        for (let k = startIdx + 1; k < samples.length; k++) {
          const ev = samples[k]!;
          if (ev.t > latestT) break;
          const x = labelW + ((ev.t - windowStartT) / span) * waveW;
          const bit = (ev.bits >>> bitIdx) & 1;
          if (bit !== prevBit) {
            ctx.lineTo(x, lastY);
            const nextY = bit === 1 ? yHigh : yLow;
            ctx.lineTo(x, nextY);
            lastX = x;
            lastY = nextY;
            prevBit = bit;
          }
        }
        ctx.lineTo(w, lastY);
        ctx.stroke();
      }

      // Time cursors A and B
      const { a: ta, b: tb } = cursorsRef.current;
      ctx.font = '700 9px ui-monospace, monospace';
      ctx.textAlign = 'left';
      for (const [name, t] of [['A', ta], ['B', tb]] as const) {
        if (t === null || t < windowStartT || t > latestT) continue;
        const x = labelW + ((t - windowStartT) / span) * waveW;
        ctx.fillStyle = '#fbbf24';
        ctx.fillRect(x, topOverlayH, 1, h - topOverlayH);
        ctx.fillText(name, x + 3, topOverlayH + 7);
      }

      // Hover cursor: time, and the pulse of the lane under the pointer
      const hc = hoverXRef.current;
      const lines: string[] = [];
      if (ta !== null && tb !== null) {
        const dt = tb - ta;
        lines.push(`ΔT ${formatTime(dt)}  ${formatHz(dt ? 1 / Math.abs(dt) : null)}`);
      }
      if (hc.active && hc.x >= labelW) {
        const cx = Math.min(w, hc.x);
        const hoverT = windowStartT + ((cx - labelW) / waveW) * span;
        ctx.save();
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.5)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(cx, 0);
        ctx.lineTo(cx, h);
        ctx.stroke();
        ctx.restore();
        lines.push(`t ${formatTime(hoverT)}`);
        const row = Math.floor((hc.y - topOverlayH - 3) / laneH);
        const info = row >= 0 && row < visibleCount ? pulseInfo(samples, first + row, hoverT) : null;
        if (info?.width != null) lines.push(`${info.level ? 'high' : 'low'} ${formatTime(info.width)}`);
        if (info?.period) lines.push(`${formatHz(1 / info.period)}  duty ${((info.duty ?? 0) * 100).toFixed(0)} %`);
      }
      if (channels.length > visibleCount) lines.push(`lanes ${first + 1}-${first + visibleCount}/${channels.length} (wheel)`);
      if (lines.length) {
        const text = lines.join('   ');
        ctx.font = '600 10px ui-monospace, monospace';
        const tw = ctx.measureText(text).width + 10;
        ctx.fillStyle = 'rgba(6, 10, 20, 0.92)';
        ctx.fillRect(w - tw - 4, h - 18, tw, 15);
        ctx.fillStyle = '#67e8f9';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, w - tw + 1, h - 10);
      }

      ctx.restore();
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [onPacketCountChange]);

  const handleExportVcd = () => {
    const cap =
      frozen && frozenCaptureRef.current
        ? frozenCaptureRef.current
        : { channels: logicBufferRef.channels, samples: logicBufferRef.samples };
    const vcd = exportLogicCaptureToVcd(cap.channels, cap.samples, documentName);
    const blob = new Blob([vcd], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = window.document.createElement('a');
    a.href = url;
    a.download = `${documentName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.vcd`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportCsv = () => {
    const cap = frozen && frozenCaptureRef.current ? frozenCaptureRef.current : logicBufferRef;
    const csv = toCsv(['time_s', ...cap.channels.map((c) => c.label)], logicRows(cap.samples, cap.channels.length));
    downloadCsv(`${fileStem(documentName)}-logic.csv`, csv);
  };

  const visiblePackets =
    filterProto === 'ALL' ? packets : packets.filter((p) => p.protocol === filterProto);

  const spiModeValue = String(logicMapping.spiCpol * 2 + logicMapping.spiCpha);

  return (
    <section
      className={
        embedded
          ? 'flex h-full min-h-0 flex-1 flex-col overflow-hidden'
          : 'glass-panel z-10 flex h-56 shrink-0 flex-col overflow-hidden rounded-xl border border-emerald-500/25 shadow-[0_8px_32px_rgba(0,0,0,0.6)]'
      }
    >
      {/* Logic Analyzer Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-3 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {!embedded && (
            <>
              <span className="flex items-center gap-1.5 font-bold tracking-wider text-emerald-300 uppercase">
                <Binary className="h-3.5 w-3.5" /> Logic Analyzer
              </span>
              <div className="h-4 w-px bg-slate-800" />
            </>
          )}

          <label className="flex items-center gap-1 text-[11px] text-slate-400">
            <span>Span</span>
            <select
              value={windowMs}
              onChange={(e) => setWindowMs(Number(e.target.value))}
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-slate-200 outline-none focus:border-cyan-400"
            >
              <option value={2}>2 ms</option>
              <option value={10}>10 ms</option>
              <option value={25}>25 ms</option>
              <option value={50}>50 ms</option>
              <option value={100}>100 ms</option>
              <option value={250}>250 ms</option>
            </select>
          </label>

          {/* Protocol Filter Pills */}
          <div className="flex items-center rounded border border-slate-800 bg-slate-950/70 p-0.5 text-[10px] font-semibold">
            {(['ALL', 'UART', 'I2C', 'SPI'] as const).map((proto) => (
              <button
                key={proto}
                type="button"
                onClick={() => setFilterProto(proto)}
                className={`rounded px-1.5 py-0.5 transition ${
                  filterProto === proto
                    ? 'bg-cyan-500/20 text-cyan-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {proto}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowMapper((v) => !v)}
            className={`flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${
              showMapper
                ? 'border-purple-400/50 bg-purple-500/15 text-purple-200'
                : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-cyan-300'
            }`}
            title="Configure UART / I2C / SPI pin assignments"
          >
            <SlidersHorizontal className="h-3 w-3" /> Bus Pins
          </button>

          <button
            type="button"
            onClick={() => autoDetectLogicMapping()}
            className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] font-medium text-emerald-300 hover:border-emerald-500/40 hover:bg-emerald-500/10"
            title="Auto-detect UART, I2C, and SPI signals from pins"
          >
            <Wand2 className="h-3 w-3" /> Auto-Detect
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleExportVcd}
            className="flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-0.5 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/20"
            title="Export standard IEEE 1364 .vcd capture file"
          >
            <Download className="h-3 w-3" /> Export .vcd
          </button>
          <button type="button" onClick={exportCsv} className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300 hover:text-cyan-300" title="Export the capture as CSV">
            CSV
          </button>
          <button
            type="button"
            onClick={() => {
              if (canvasRef.current) savePng(canvasRef.current, `${fileStem(documentName)}-logic.png`, []);
            }}
            className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300 hover:text-cyan-300"
            title="Save the screen as PNG"
          >
            PNG
          </button>
          <button
            type="button"
            onClick={() => {
              if (!frozen) {
                frozenCaptureRef.current = {
                  channels: [...logicBufferRef.channels],
                  samples: [...logicBufferRef.samples],
                  now: scopeBufferRef.frames[scopeBufferRef.frames.length - 1]?.t ?? 0,
                };
                setFrozen(true);
              } else {
                frozenCaptureRef.current = null;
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
              logicBufferRef.clear();
              decodedPacketsRef.current = [];
              setPackets([]);
              onPacketCountChange?.(0);
            }}
            className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-400 hover:text-slate-200"
            title="Clear Logic Capture"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
          {!embedded && (
            <button
              type="button"
              onClick={() => setShowInstrumentsDock(false)}
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              aria-label="Hide Logic Analyzer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Bus Pin Mapping Bar */}
      {showMapper && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-950/85 px-3 py-1.5 text-[10px]">
          <label className="flex items-center gap-1 text-cyan-300">
            UART TX
            <select
              value={logicMapping.uartTx ?? ''}
              onChange={(e) => setLogicMapping({ uartTx: e.target.value || null })}
              className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 font-mono text-slate-200"
            >
              <option value="">Off</option>
              {logicChannels.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1 text-cyan-300">
            RX
            <select
              value={logicMapping.uartRx ?? ''}
              onChange={(e) => setLogicMapping({ uartRx: e.target.value || null })}
              className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 font-mono text-slate-200"
            >
              <option value="">Off</option>
              {logicChannels.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1 text-slate-400">
            Baud
            <select
              value={logicMapping.uartBaud}
              onChange={(e) => setLogicMapping({ uartBaud: Number(e.target.value) })}
              className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 font-mono text-slate-200"
            >
              <option value={0}>Auto</option>
              <option value={2400}>2400</option>
              <option value={4800}>4800</option>
              <option value={9600}>9600</option>
              <option value={19200}>19200</option>
              <option value={115200}>115200</option>
            </select>
          </label>

          <span className="h-3 w-px bg-slate-800" />
          <label className="flex items-center gap-1 text-emerald-300">
            I2C SCL
            <select
              value={logicMapping.i2cScl ?? ''}
              onChange={(e) => setLogicMapping({ i2cScl: e.target.value || null })}
              className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 font-mono text-slate-200"
            >
              <option value="">Off</option>
              {logicChannels.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1 text-emerald-300">
            SDA
            <select
              value={logicMapping.i2cSda ?? ''}
              onChange={(e) => setLogicMapping({ i2cSda: e.target.value || null })}
              className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 font-mono text-slate-200"
            >
              <option value="">Off</option>
              {logicChannels.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </select>
          </label>

          <span className="h-3 w-px bg-slate-800" />
          <label className="flex items-center gap-1 text-amber-300">
            SPI SCK
            <select
              value={logicMapping.spiClk ?? ''}
              onChange={(e) => setLogicMapping({ spiClk: e.target.value || null })}
              className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 font-mono text-slate-200"
            >
              <option value="">Off</option>
              {logicChannels.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1 text-amber-300">
            MOSI
            <select
              value={logicMapping.spiMosi ?? ''}
              onChange={(e) => setLogicMapping({ spiMosi: e.target.value || null })}
              className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 font-mono text-slate-200"
            >
              <option value="">Off</option>
              {logicChannels.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1 text-amber-300">
            MISO
            <select
              value={logicMapping.spiMiso ?? ''}
              onChange={(e) => setLogicMapping({ spiMiso: e.target.value || null })}
              className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 font-mono text-slate-200"
            >
              <option value="">Off</option>
              {logicChannels.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1 text-amber-300">
            CS
            <select
              value={logicMapping.spiCs ?? ''}
              onChange={(e) => setLogicMapping({ spiCs: e.target.value || null })}
              className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 font-mono text-slate-200"
            >
              <option value="">None</option>
              {logicChannels.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1 text-slate-400">
            Mode
            <select
              value={spiModeValue}
              onChange={(e) => {
                const m = Number(e.target.value);
                setLogicMapping({
                  spiCpol: ((m >> 1) & 1) as 0 | 1,
                  spiCpha: (m & 1) as 0 | 1,
                });
              }}
              className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 font-mono text-slate-200"
            >
              <option value="0">0 (CPOL0/CPHA0)</option>
              <option value="1">1 (CPOL0/CPHA1)</option>
              <option value="2">2 (CPOL1/CPHA0)</option>
              <option value="3">3 (CPOL1/CPHA1)</option>
            </select>
          </label>
        </div>
      )}

      {/* Split Timing Waveform Canvas + Scrolling Protocol Packet Timeline Table */}
      <div className="flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1">
          <canvas
            ref={canvasRef}
            onPointerMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              hoverXRef.current.x = e.clientX - r.left;
              hoverXRef.current.y = e.clientY - r.top;
              hoverXRef.current.active = true;
            }}
            onPointerLeave={() => {
              hoverXRef.current.active = false;
            }}
            onClick={(e) => {
              const v = viewRef.current;
              const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
              if (x < v.labelW) {
                cursorsRef.current = { a: null, b: null };
                return;
              }
              const t = v.startT + ((x - v.labelW) / v.waveW) * v.span;
              cursorsRef.current[e.shiftKey ? 'b' : 'a'] = t;
            }}
            onWheel={(e) => {
              scrollRef.current = Math.max(0, scrollRef.current + Math.sign(e.deltaY));
            }}
            title="Click: cursor A · Shift+click: cursor B · click the labels to clear · wheel scrolls lanes"
            className="absolute inset-0 block h-full w-full cursor-crosshair"
          />
        </div>

        {/* Semantic Scrolling Packet Timeline Table */}
        <div
          tabIndex={0}
          role="region"
          aria-label="Decoded Protocol Packets"
          className="eleclyra-table-wrap scroller w-[360px] shrink-0 border-l border-slate-800/80 bg-slate-950/75"
        >
          <table className="eleclyra-table text-left font-mono text-[10px]">
            <thead className="bg-slate-900/95 text-[9px] font-bold tracking-wider text-slate-400 uppercase">
              <tr>
                <th className="w-16 border-b border-slate-800 px-2 py-1.5">Time</th>
                <th className="w-12 border-b border-slate-800 px-1.5 py-1.5">Bus</th>
                <th className="border-b border-slate-800 px-2 py-1.5">Decoded Frame</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 tabular-nums">
              {visiblePackets.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-3 py-6 text-center text-slate-500">
                    No {filterProto === 'ALL' ? 'protocol' : filterProto} packets captured yet.
                  </td>
                </tr>
              ) : (
                visiblePackets
                  .slice(-80)
                  .reverse()
                  .map((pkt) => {
                    const isSel = selectedPacketId === pkt.id;
                    const badgeCls =
                      pkt.protocol === 'UART'
                        ? 'bg-cyan-500/20 text-cyan-300'
                        : pkt.protocol === 'I2C'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-amber-500/20 text-amber-300';
                    return (
                      <tr
                        key={pkt.id}
                        onClick={() => setSelectedPacketId(isSel ? null : pkt.id)}
                        className={`cursor-pointer transition ${
                          isSel ? 'bg-cyan-500/15' : 'hover:bg-slate-900/70'
                        }`}
                      >
                        <td className="eleclyra-cell-ellipsis px-2 py-1 text-slate-400" title={pkt.details}>
                          {formatTime(pkt.tStart)}
                        </td>
                        <td className="px-1.5 py-1">
                          <span className={`rounded px-1 py-0.5 text-[9px] font-bold ${badgeCls}`}>
                            {pkt.protocol}
                          </span>
                        </td>
                        <td
                          className={`eleclyra-cell-ellipsis px-2 py-1 ${
                            pkt.severity === 'warn' ? 'text-amber-300' : 'text-slate-200'
                          }`}
                          title={pkt.details}
                        >
                          {pkt.summary}
                        </td>
                      </tr>
                    );
                  })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
