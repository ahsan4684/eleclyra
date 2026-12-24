/** SVG drawing of boards, copper, solder and parts (all coordinates in bench units). */
import type { ComponentTelemetry } from '../engine/types.ts';
import { memo, type ReactNode } from 'react';
import { BUILTIN_DEVICE_DEFS } from '../engine/builtinDevices.ts';
import type { PropValue } from '../engine/types.ts';
import { boardPads, boardRect, type Pad, padGroup } from './boards.ts';
import { type Footprint, parseFootprint, placedRects } from './footprints.ts';
import { padUnderPin } from './model.ts';
import { type BenchBoard, type BenchDoc, type BenchPart, pinKeyOf } from './types.ts';
import { PITCH_254, type Rect } from './units.ts';

// ---------------------------------------------------------------------------------------------
// Shared paints. Every url() carries a plain fallback colour in case the defs are not mounted.
// ---------------------------------------------------------------------------------------------

export const LED_COLORS: Record<string, string> = {
  red: '#ef4444',
  green: '#22c55e',
  blue: '#3b82f6',
  cyan: '#22d3ee',
  amber: '#f59e0b',
  yellow: '#fde047',
  orange: '#fb923c',
  white: '#f8fafc',
  ir: '#9f1239',
  uv: '#a855f7',
};

const CYL_V = 'url(#bench-cyl-v) transparent';
const SHEEN = 'url(#bench-sheen) transparent';
const METAL = 'url(#bench-metal) #cbd5e1';

export function BenchDefs() {
  return (
    <defs>
      <linearGradient id="bench-cyl-v" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#000" stopOpacity="0.35" />
        <stop offset="0.3" stopColor="#fff" stopOpacity="0.45" />
        <stop offset="0.55" stopColor="#fff" stopOpacity="0" />
        <stop offset="1" stopColor="#000" stopOpacity="0.55" />
      </linearGradient>
      <linearGradient id="bench-sheen" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#fff" stopOpacity="0.22" />
        <stop offset="0.5" stopColor="#fff" stopOpacity="0" />
        <stop offset="1" stopColor="#000" stopOpacity="0.3" />
      </linearGradient>
      <linearGradient id="bench-metal" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#f8fafc" />
        <stop offset="0.5" stopColor="#cbd5e1" />
        <stop offset="1" stopColor="#64748b" />
      </linearGradient>
      <radialGradient id="bench-solder" cx="0.36" cy="0.33" r="0.7">
        <stop offset="0" stopColor="#ffffff" />
        <stop offset="0.3" stopColor="#e2e8f0" />
        <stop offset="0.75" stopColor="#94a3b8" />
        <stop offset="1" stopColor="#475569" />
      </radialGradient>
      {Object.entries(LED_COLORS).map(([name, c]) => (
        <radialGradient key={name} id={`bench-halo-${name}`}>
          <stop offset="0" stopColor={c} stopOpacity="1" />
          <stop offset="0.35" stopColor={c} stopOpacity="0.55" />
          <stop offset="1" stopColor={c} stopOpacity="0" />
        </radialGradient>
      ))}
    </defs>
  );
}

// ---------------------------------------------------------------------------------------------
// Value markings
// ---------------------------------------------------------------------------------------------

const BAND_COLORS = ['#111111', '#7c3f12', '#dc2626', '#f97316', '#facc15', '#16a34a', '#2563eb', '#7c3aed', '#9ca3af', '#f8fafc'];
const GOLD = '#d4af37';
const SILVER = '#c0c0c0';

/** Two significant digits and the power of ten: value = digits * 10^exp. */
function twoDigits(v: number): { digits: number; exp: number } {
  if (!Number.isFinite(v) || v <= 0) return { digits: 0, exp: 0 };
  let exp = Math.floor(Math.log10(v)) - 1;
  let digits = Math.round(v / 10 ** exp);
  if (digits >= 100) {
    digits = 10;
    exp += 1;
  }
  return { digits, exp };
}

/** Four-band colour code (digit, digit, multiplier, 5 % gold tolerance). */
export function resistorBands(ohms: number): string[] {
  const { digits, exp } = twoDigits(ohms);
  if (digits === 0) return [BAND_COLORS[0]!];
  const mult = exp === -1 ? GOLD : exp === -2 ? SILVER : BAND_COLORS[Math.max(0, Math.min(9, exp))]!;
  return [BAND_COLORS[Math.floor(digits / 10)]!, BAND_COLORS[digits % 10]!, mult, GOLD];
}

/** Three-character SMD resistor code: 330 -> "331", 4.7 -> "4R7". */
export function smdCode(ohms: number): string {
  const { digits, exp } = twoDigits(ohms);
  if (digits === 0) return '000';
  if (exp < -1) return `R${String(Math.round(ohms * 100)).padStart(2, '0')}`;
  if (exp === -1) return `${Math.floor(digits / 10)}R${digits % 10}`;
  return `${digits}${exp}`;
}

/** Engineering notation: 330 -> "330", 4700 -> "4k7", 1e-5 F -> "10µF". */
export function valueText(v: number, unit = ''): string {
  if (!Number.isFinite(v) || v <= 0) return `0${unit}`;
  const prefixes: Array<[number, string]> = [
    [1e6, 'M'],
    [1e3, 'k'],
    [1, ''],
    [1e-3, 'm'],
    [1e-6, 'µ'],
    [1e-9, 'n'],
    [1e-12, 'p'],
  ];
  const [scale, prefix] = prefixes.find(([s]) => v >= s * 0.9995) ?? [1e-12, 'p'];
  const n = String(Number((v / scale).toPrecision(3)));
  if (!unit && prefix && n.includes('.')) return n.replace('.', prefix);
  return `${n}${prefix}${unit}`;
}

const TYPE_MARKS: Record<string, string> = {
  timer_555: 'NE555',
  opamp: 'LM741',
  comparator: 'LM393',
  npn_bjt: '2N3904',
  pnp_bjt: '2N3906',
  darlington_npn: 'TIP122',
  nmos: '2N7000',
  pmos: 'BS250',
  nmos_depletion: 'LND150',
  jfet_n: '2N5457',
  igbt: 'IGBT',
  scr: 'C106',
  triac: 'BT136',
  ldo_reg: 'LM7805',
  mcu_avr: 'ATMEGA328P',
  mcu_rv32: 'RV32',
  mcu_rp2040: 'RP2040',
  fpga: 'ICE64',
  dff: '74HC74',
  jkff: '74HC73',
  counter4: '74HC393',
  mux4: '74HC153',
  inamp: 'INA128',
  buck_conv: 'LM2596',
  boost_conv: 'MT3608',
  charge_pump: '7660',
  adc_ic: 'ADC0804',
  dac_ic: 'DAC08',
  digipot: 'MCP4131',
  pll: 'CD4046',
  level_shifter: 'TXS0102',
  buffer_tristate: '74HC125',
  optocoupler: 'PC817',
  transceiver_bus: 'MAX485',
  usb_uart: 'CH340',
  res_array: '4610X',
  inductor: 'L',
};

const GATE_MARKS: Record<string, string> = { gate_and: '&', gate_nand: '& ○', gate_or: '≥1', gate_nor: '≥1 ○', gate_xor: '=1', gate_not: '1 ○' };

/** Short text printed on a chip or module body. */
export function partMarking(type: string, props: Record<string, PropValue>): string {
  const id = props.deviceId;
  if (typeof id === 'string' && Object.hasOwn(BUILTIN_DEVICE_DEFS, id)) {
    const words = BUILTIN_DEVICE_DEFS[id]!.name.split(/\s+/);
    const code = words.find((w) => /\d/.test(w) && w.length >= 4 && !/bit|kbit|mbit/i.test(w));
    return (code ?? words.slice(0, 2).join(' ')).replace(/[(),]/g, '').slice(0, 14);
  }
  return GATE_MARKS[type] ?? TYPE_MARKS[type] ?? type.replace(/_/g, ' ').toUpperCase().slice(0, 12);
}

// ---------------------------------------------------------------------------------------------
// Boards
// ---------------------------------------------------------------------------------------------

const SUBSTRATE: Record<BenchBoard['kind'], [string, string]> = {
  perfboard: ['#8d6331', '#5d3f1c'],
  stripboard: ['#8d6331', '#5d3f1c'],
  breadboard: ['#eceadf', '#a8a493'],
  pcb: ['#166534', '#052e16'],
  adapter: ['#1e40af', '#0f1f5c'],
};

function copperLines(board: BenchBoard, pads: Pad[]): Array<[Pad, Pad]> {
  const out: Array<[Pad, Pad]> = [];
  const last = new Map<string, Pad>();
  for (const p of pads) {
    const group = padGroup(board, p.id);
    const prev = last.get(group);
    if (prev) out.push([prev, p]);
    last.set(group, p);
  }
  return out;
}

const circlePath = (x: number, y: number, r: number): string => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
const squarePath = (x: number, y: number, r: number): string => `M${x - r} ${y - r}h${2 * r}v${2 * r}h${-2 * r}Z`;
/** Upper-left quarter rim, used as the light glint on a ring or hole. */
const glintPath = (x: number, y: number, r: number): string => `M${x - r} ${y}a${r} ${r} 0 0 1 ${r} ${-r}`;

/** All pads are batched into a handful of paths, so even an 80x60 board stays a few DOM nodes. */
function BoardPads({ board, pads }: { board: BenchBoard; pads: Pad[] }) {
  let rects = '';
  let rings = '';
  let dead = '';
  let holes = '';
  let glint = '';
  let shade = '';
  const bread = board.kind === 'breadboard';
  for (const p of pads) {
    if (p.shape === 'rect') {
      rects += `M${p.x - p.w / 2} ${p.y - p.h / 2}h${p.w}v${p.h}h${-p.w}Z`;
    } else if (bread) {
      rings += squarePath(p.x, p.y, 78);
      holes += squarePath(p.x, p.y, 50);
      glint += `M${p.x - 78} ${p.y + 78}h156v-156`;
    } else {
      const r = p.w * 0.42;
      if (p.solderless) dead += circlePath(p.x, p.y, r);
      else rings += circlePath(p.x, p.y, r);
      holes += circlePath(p.x, p.y, p.w * 0.18);
      glint += glintPath(p.x, p.y, r - 14);
      shade += circlePath(p.x + 8, p.y + 12, r);
    }
  }
  return (
    <g>
      <path d={shade} fill="#000" opacity={0.3} />
      <path d={rects} fill="#e0b25a" stroke="#8a6420" strokeWidth={5} />
      <path d={rings} fill={bread ? '#d3d0c2' : '#dca84f'} stroke={bread ? '#b8b5a6' : '#8a6420'} strokeWidth={6} />
      <path d={dead} fill="#57534e" />
      <path d={holes} fill="#17130f" />
      <path d={glint} fill="none" stroke="#fff" strokeOpacity={bread ? 0.8 : 0.55} strokeWidth={bread ? 10 : 16} strokeLinecap="round" />
    </g>
  );
}

function BreadboardDecor({ board, r }: { board: BenchBoard; r: Rect }) {
  // Rows: e at 4 pitches, f one ravine (762) below it.
  const ravineY = board.y + 4 * PITCH_254 + 381;
  const lastRow = 8 * PITCH_254 + 762;
  const x0 = board.x - 127;
  const x1 = board.x + (board.cols - 1) * PITCH_254 + 127;
  const rails: Array<[number, string]> = [
    [board.y - 920, '#dc2626'],
    [board.y - 350, '#2563eb'],
    [board.y + lastRow + 350, '#dc2626'],
    [board.y + lastRow + 920, '#2563eb'],
  ];
  const cols: number[] = [];
  for (let c = 0; c < board.cols; c++) if (c === 0 || (c + 1) % 5 === 0) cols.push(c);
  return (
    <g pointerEvents="none">
      {rails.map(([y, color]) => (
        <line key={y} x1={x0} y1={y} x2={x1} y2={y} stroke={color} strokeWidth={28} />
      ))}
      <rect x={r.x0} y={ravineY - 150} width={r.x1 - r.x0} height={300} fill="#b9b5a4" />
      <path d={`M${r.x0} ${ravineY - 150}H${r.x1}`} stroke="#8d8976" strokeWidth={24} />
      <path d={`M${r.x0} ${ravineY + 150}H${r.x1}`} stroke="#fff" strokeWidth={24} />
      <g fill="#6b6757" fontSize={105} textAnchor="middle" dominantBaseline="middle" fontFamily="monospace">
        {cols.map((c) => (
          <text key={c} x={board.x + c * PITCH_254} y={ravineY}>
            {c + 1}
          </text>
        ))}
        {'abcdefghij'.split('').map((ch, row) => (
          <text key={ch} x={board.x - 178} y={board.y + (row < 5 ? row * PITCH_254 : 4 * PITCH_254 + 762 + (row - 5) * PITCH_254)}>
            {ch}
          </text>
        ))}
      </g>
    </g>
  );
}

function AdapterSilk({ board, pads }: { board: BenchBoard; pads: Pad[] }) {
  const lands = pads.filter((p) => p.kind === 'land');
  if (lands.length === 0) return null;
  const x0 = Math.min(...lands.map((p) => p.x - p.w / 2));
  const x1 = Math.max(...lands.map((p) => p.x + p.w / 2));
  const y0 = Math.min(...lands.map((p) => p.y - p.h / 2));
  const y1 = Math.max(...lands.map((p) => p.y + p.h / 2));
  return (
    <g pointerEvents="none" fill="#e2e8f0" fontSize={90} fontFamily="monospace" dominantBaseline="middle">
      <rect x={x0 - 40} y={y0 - 40} width={x1 - x0 + 80} height={y1 - y0 + 80} fill="none" stroke="#e2e8f0" strokeOpacity={0.6} strokeWidth={14} />
      <circle cx={lands[0]!.x - lands[0]!.w / 2 - 80} cy={lands[0]!.y} r={28} />
      {pads
        .filter((p) => p.kind === 'breakout')
        .map((p) => {
          const left = p.x <= board.x + 1;
          return (
            <text key={p.id} x={p.x + (left ? 130 : -130)} y={p.y} textAnchor={left ? 'start' : 'end'}>
              {p.label}
            </text>
          );
        })}
    </g>
  );
}

export const BoardArt = memo(function BoardArt({ board }: { board: BenchBoard }) {
  const r = boardRect(board);
  const pads = boardPads(board);
  const w = r.x1 - r.x0;
  const h = r.y1 - r.y0;
  const [hi, lo] = SUBSTRATE[board.kind];
  const grad = `bench-sub-${board.kind}`;
  const links = copperLines(board, pads)
    .map(([a, b]) => `M${a.x} ${a.y}L${b.x} ${b.y}`)
    .join('');
  const strip = board.kind === 'stripboard';
  const width = board.kind === 'adapter' ? 46 : strip ? 196 : 60;
  const mounts = (board.kind === 'perfboard' || strip) && board.cols > 5 && board.rows > 5;
  return (
    <g>
      <BenchDefs />
      <defs>
        <linearGradient id={grad} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={hi} />
          <stop offset="1" stopColor={lo} />
        </linearGradient>
        <pattern id="bench-weave" width={127} height={127} patternUnits="userSpaceOnUse">
          <path d="M0 32H127M0 95H127" stroke="#fff" strokeOpacity={0.045} strokeWidth={22} />
          <path d="M32 0V127M95 0V127" stroke="#000" strokeOpacity={0.07} strokeWidth={22} />
        </pattern>
      </defs>
      <rect x={r.x0 + 60} y={r.y0 + 90} width={w} height={h} rx={90} fill="#000" opacity={0.45} />
      <rect x={r.x0} y={r.y0} width={w} height={h} rx={80} fill={`url(#${grad}) ${lo}`} stroke="#0f172a" strokeWidth={20} />
      {board.kind !== 'breadboard' && <rect x={r.x0} y={r.y0} width={w} height={h} rx={80} fill="url(#bench-weave) transparent" />}
      <rect x={r.x0 + 26} y={r.y0 + 26} width={w - 52} height={h - 52} rx={60} fill="none" stroke="#fff" strokeOpacity={0.18} strokeWidth={14} />
      <text x={r.x0} y={r.y0 - 80} fontSize={150} fill="#94a3b8">
        {board.name}
      </text>
      {board.kind === 'breadboard' && <BreadboardDecor board={board} r={r} />}
      {links && board.kind === 'breadboard' && <path d={links} stroke="#8d8976" strokeWidth={40} strokeOpacity={0.28} />}
      {links && board.kind !== 'breadboard' && (
        <>
          <path d={links} stroke="#7a4a1c" strokeWidth={width + 14} strokeLinecap="round" fill="none" />
          <path d={links} stroke={board.kind === 'adapter' ? '#d9a45b' : '#c4813c'} strokeWidth={width} strokeLinecap="round" fill="none" />
          {strip && <path d={links} stroke="#f6c58a" strokeOpacity={0.35} strokeWidth={24} fill="none" transform="translate(-55 -55)" />}
        </>
      )}
      {mounts &&
        [
          [r.x0 + 105, r.y0 + 105],
          [r.x1 - 105, r.y0 + 105],
          [r.x0 + 105, r.y1 - 105],
          [r.x1 - 105, r.y1 - 105],
        ].map(([x, y]) => <circle key={`${x},${y}`} cx={x} cy={y} r={58} fill="#0f172a" stroke={METAL} strokeWidth={22} />)}
      <BoardPads board={board} pads={pads} />
      {board.kind === 'adapter' && <AdapterSilk board={board} pads={pads} />}
      {board.cuts.map((id) => {
        const p = pads.find((q) => q.id === id);
        return p ? (
          <g key={id}>
            <circle cx={p.x} cy={p.y} r={104} fill={lo} stroke="#d6a36a" strokeWidth={14} />
            <path d={`M${p.x - 62} ${p.y - 62}l124 124m0 -124l-124 124`} stroke="#f8fafc" strokeWidth={34} strokeLinecap="round" />
          </g>
        ) : null;
      })}
    </g>
  );
});

// ---------------------------------------------------------------------------------------------
// Copper traces, solder bridges and jumper wires
// ---------------------------------------------------------------------------------------------

type Pt = { x: number; y: number };

export function TraceArt({ points }: { points: Pt[] }) {
  const pts = points.map((p) => `${p.x},${p.y}`).join(' ');
  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      <polyline points={pts} stroke="#7a4a1c" strokeWidth={66} />
      <polyline points={pts} stroke="#d9a44e" strokeWidth={50} />
      <polyline points={pts} stroke="#fde7b0" strokeOpacity={0.45} strokeWidth={14} />
    </g>
  );
}

export function BridgeArt({ a, b, width }: { a: Pt; b: Pt; width: number }) {
  const d = `M${a.x} ${a.y}L${b.x} ${b.y}`;
  return (
    <g strokeLinecap="round" fill="none">
      <path d={d} stroke="#475569" strokeWidth={width * 1.08} />
      <path d={d} stroke="#aebbcc" strokeWidth={width * 0.86} />
      <path d={d} stroke="#fff" strokeOpacity={0.8} strokeWidth={width * 0.22} transform={`translate(${-width * 0.14} ${-width * 0.18})`} />
    </g>
  );
}

/** Insulated jumper: slight sag (kept small so clicking the straight line still hits it), shadow and gloss. */
export function WireArt({ a, b, color }: { a: Pt; b: Pt; color: string }) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const sag = Math.min(70, len * 0.07);
  const flip = dx < 0 ? -1 : 1;
  const cx = (a.x + b.x) / 2 - (dy / len) * sag * flip;
  const cy = (a.y + b.y) / 2 + (dx / len) * sag * flip;
  const d = `M${a.x} ${a.y}Q${cx} ${cy} ${b.x} ${b.y}`;
  return (
    <g fill="none" strokeLinecap="round">
      <path d={d} stroke="#000" strokeOpacity={0.35} strokeWidth={70} transform="translate(35 55)" />
      <path d={d} stroke="#000" strokeOpacity={0.55} strokeWidth={72} />
      <path d={d} stroke={color} strokeWidth={58} />
      <path d={d} stroke="#fff" strokeOpacity={0.45} strokeWidth={14} transform="translate(-10 -12)" />
      {[a, b].map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y} r={64} fill="url(#bench-solder) #cbd5e1" />
      ))}
    </g>
  );
}

// ---------------------------------------------------------------------------------------------
// Part bodies (drawn in footprint coordinates, then rotated about pin 1)
// ---------------------------------------------------------------------------------------------

interface Ctx {
  fp: Footprint;
  type: string;
  props: Record<string, PropValue>;
  rotation: number;
  burned: boolean;
  lit: boolean;
  b: Rect;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

const num = (v: PropValue | undefined, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** Printed text along the long side of a body, never upside down. */
function Print({ c, text, x = c.cx, y = c.cy, size, fill = '#cbd5e1' }: { c: Ctx; text: string; x?: number; y?: number; size?: number; fill?: string }) {
  const turned = c.rotation === 90 || c.rotation === 270;
  const worldW = turned ? c.h : c.w;
  const worldH = turned ? c.w : c.h;
  const tall = worldH > worldW * 1.15;
  const along = tall ? worldH : worldW;
  const across = tall ? worldW : worldH;
  const fit = Math.min(size ?? 150, across * 0.6, (along * 0.65) / (Math.max(1, text.length) * 0.62));
  return (
    <text
      transform={`translate(${x} ${y}) rotate(${(tall ? -90 : 0) - c.rotation})`}
      fontSize={Math.max(28, fit)}
      fontFamily="ui-monospace, monospace"
      fontWeight={600}
      textAnchor="middle"
      dominantBaseline="central"
      fill={fill}
    >
      {text}
    </text>
  );
}

function Box({ b, fill, rx = 30, stroke = '#000', sheen = true }: { b: Rect; fill: string; rx?: number; stroke?: string; sheen?: boolean }) {
  const p = { x: b.x0, y: b.y0, width: b.x1 - b.x0, height: b.y1 - b.y0, rx };
  return (
    <>
      <rect {...p} fill={fill} stroke={stroke} strokeOpacity={0.6} strokeWidth={10} />
      {sheen && <rect {...p} fill={SHEEN} />}
    </>
  );
}

const inset = (b: Rect, d: number): Rect => ({ x0: b.x0 + d, y0: b.y0 + d, x1: b.x1 - d, y1: b.y1 - d });

function Leads({ d, width = 55 }: { d: string; width?: number }) {
  return (
    <g fill="none" strokeLinecap="round">
      <path d={d} stroke="#64748b" strokeWidth={width} />
      <path d={d} stroke="#e2e8f0" strokeWidth={width * 0.45} />
    </g>
  );
}

/** Legs from each pad to the nearest point of the package body. */
function legPath(c: Ctx): string {
  return c.fp.pads
    .map((p) => `M${p.x} ${p.y}L${Math.max(c.b.x0, Math.min(c.b.x1, p.x))} ${Math.max(c.b.y0, Math.min(c.b.y1, p.y))}`)
    .join('');
}

function ledColor(c: Ctx): string {
  const name = typeof c.props.color === 'string' && Object.hasOwn(LED_COLORS, c.props.color) ? c.props.color : 'red';
  return c.burned ? '#57534e' : LED_COLORS[name]!;
}

/** Cylindrical body across the middle of a two-lead axial part. */
function Barrel({ c, fill, dumbbell = false, opacity = 1 }: { c: Ctx; fill: string; dumbbell?: boolean; opacity?: number }) {
  const { b, h, w } = c;
  const bulb = w * 0.24;
  const waist = dumbbell ? h * 0.09 : 0;
  const d = dumbbell
    ? `M${b.x0 + 60} ${b.y0}H${b.x0 + bulb}l40 ${waist}H${b.x1 - bulb - 40}l40 ${-waist}H${b.x1 - 60}Q${b.x1} ${b.y0} ${b.x1} ${c.cy}Q${b.x1} ${b.y1} ${b.x1 - 60} ${b.y1}H${b.x1 - bulb}l-40 ${-waist}H${b.x0 + bulb + 40}l-40 ${waist}H${b.x0 + 60}Q${b.x0} ${b.y1} ${b.x0} ${c.cy}Q${b.x0} ${b.y0} ${b.x0 + 60} ${b.y0}Z`
    : `M${b.x0 + 40} ${b.y0}H${b.x1 - 40}Q${b.x1} ${b.y0} ${b.x1} ${c.cy}Q${b.x1} ${b.y1} ${b.x1 - 40} ${b.y1}H${b.x0 + 40}Q${b.x0} ${b.y1} ${b.x0} ${c.cy}Q${b.x0} ${b.y0} ${b.x0 + 40} ${b.y0}Z`;
  return (
    <>
      <path d={d} fill={fill} fillOpacity={opacity} stroke="#000" strokeOpacity={0.45} strokeWidth={10} />
      <path d={d} fill={CYL_V} />
    </>
  );
}

function bands(c: Ctx, colors: string[]): ReactNode {
  const { b, w } = c;
  const width = w * 0.075;
  const xs = [0.14, 0.33, 0.47, 0.79];
  return colors.map((color, i) => (
    <rect key={i} x={b.x0 + w * xs[i]!} y={b.y0 + (i === 0 || i === 3 ? 6 : c.h * 0.09)} width={width} height={c.h - (i === 0 || i === 3 ? 12 : c.h * 0.18)} fill={color} />
  ));
}

function discPart(c: Ctx, r: number, fill: string, extra?: ReactNode): ReactNode {
  return (
    <>
      <circle cx={c.cx + 25} cy={c.cy + 40} r={r} fill="#000" opacity={0.3} />
      <circle cx={c.cx} cy={c.cy} r={r} fill={fill} stroke="#000" strokeOpacity={0.5} strokeWidth={12} />
      <circle cx={c.cx} cy={c.cy} r={r} fill={SHEEN} />
      {extra}
    </>
  );
}

function ledDome(c: Ctx, r: number): ReactNode {
  const color = ledColor(c);
  const k = r * 0.72;
  return (
    <>
      <circle cx={c.cx + 25} cy={c.cy + 40} r={r} fill="#000" opacity={0.3} />
      {/* flange with a flat on the cathode (pin 2) side */}
      <path
        d={`M${c.cx + k} ${c.cy - r * 0.694}A${r} ${r} 0 1 0 ${c.cx + k} ${c.cy + r * 0.694}Z`}
        fill={color}
        fillOpacity={0.75}
        stroke="#000"
        strokeOpacity={0.45}
        strokeWidth={12}
      />
      <circle cx={c.cx} cy={c.cy} r={r * 0.68} fill={color} stroke="#fff" strokeOpacity={0.25} strokeWidth={10} />
      <circle cx={c.cx} cy={c.cy} r={r * 0.68} fill={SHEEN} />
      {c.lit && <circle cx={c.cx} cy={c.cy} r={r * 0.4} fill="#fff" opacity={0.75} />}
      <ellipse cx={c.cx - r * 0.25} cy={c.cy - r * 0.3} rx={r * 0.18} ry={r * 0.11} fill="#fff" opacity={0.75} />
    </>
  );
}

function axialArt(c: Ctx): ReactNode {
  const { type, props, b, w, h, cx, cy, fp } = c;
  const leads = <Leads d={`M${fp.pads[0]!.x} ${fp.pads[0]!.y}L${fp.pads[1]!.x} ${fp.pads[1]!.y}`} />;
  const wrap = (body: ReactNode) => (
    <>
      {leads}
      <rect x={b.x0 + 20} y={b.y0 + 50} width={w - 40} height={h} rx={h / 3} fill="#000" opacity={0.3} />
      {body}
    </>
  );
  const band = (at: number, color: string, width = 0.12) => <rect x={b.x0 + w * at} y={b.y0 + 6} width={w * width} height={h - 12} fill={color} />;
  switch (type) {
    case 'resistor': {
      const ohms = num(props.resistance, 220);
      return wrap(
        <>
          <Barrel c={c} fill={c.burned ? '#3f2a1d' : '#d9b77c'} dumbbell />
          {bands(c, resistorBands(ohms))}
        </>,
      );
    }
    case 'inductor':
      return wrap(
        <>
          <Barrel c={c} fill="#2f855a" dumbbell />
          {bands(c, resistorBands(num(props.inductance, 0.01) * 1e6))}
        </>,
      );
    case 'diode':
    case 'tvs_diode':
    case 'varactor':
    case 'tunnel_diode':
    case 'zener':
    case 'diac': {
      const glass = type === 'zener' ? '#e2632c' : type === 'diac' ? '#3b82c4' : type === 'varactor' ? '#b45309' : '#1f2023';
      return wrap(
        <>
          <Barrel c={c} fill={glass} />
          {type !== 'diac' && band(0.74, type === 'zener' ? '#111' : '#d4d4d8')}
          {type === 'tunnel_diode' && band(0.2, '#d4af37')}
        </>,
      );
    }
    case 'fuse':
      return wrap(
        <>
          <Barrel c={c} fill="#bae6fd" opacity={0.35} />
          <path d={`M${b.x0 + 60} ${cy}q${w / 4} -45 ${w / 2 - 60} 0t${w / 2 - 60} 0`} fill="none" stroke={c.burned ? '#1c1917' : '#e2e8f0'} strokeWidth={18} strokeDasharray={c.burned ? '90 80' : undefined} />
          <rect x={b.x0} y={b.y0} width={w * 0.18} height={h} rx={30} fill={METAL} />
          <rect x={b.x1 - w * 0.18} y={b.y0} width={w * 0.18} height={h} rx={30} fill={METAL} />
          {c.burned && <circle cx={cx} cy={cy} r={h * 0.3} fill="#000" opacity={0.6} />}
        </>,
      );
    case 'ptc_fuse':
      return wrap(discPart(c, h * 0.85, '#eab308'));
    case 'varistor':
      return wrap(discPart(c, h * 0.95, '#1d4ed8'));
    case 'thermistor':
      return wrap(discPart(c, h * 0.75, '#1f2937', <circle cx={cx} cy={cy} r={h * 0.25} fill="#4b5563" />));
    case 'ldr':
      return wrap(
        discPart(
          c,
          h,
          '#e8d8b0',
          <path d={`M${cx - h * 0.6} ${cy - h * 0.5}h${h * 1.2}v${h * 0.33}h${-h * 1.2}v${h * 0.33}h${h * 1.2}v${h * 0.34}h${-h * 1.2}`} fill="none" stroke="#c2410c" strokeWidth={28} />,
        ),
      );
    case 'capacitor':
      return wrap(
        <>
          <Barrel c={c} fill="#1d4ed8" />
          {band(0.72, '#cbd5e1')}
          <Print c={c} text={valueText(num(props.capacitance, 1e-5), 'F')} x={b.x0 + w * 0.42} size={110} />
        </>,
      );
    case 'led':
    case 'photodiode':
      return wrap(ledDome(c, h * 1.3));
    case 'switch_spst': {
      const closed = props.closed !== false;
      return (
        <>
          {leads}
          <Box b={b} fill="#1e293b" rx={50} />
          <rect x={b.x0 + w * 0.1} y={cy - 70} width={w * 0.8} height={140} rx={70} fill="#0f172a" />
          <circle cx={closed ? b.x1 - w * 0.25 : b.x0 + w * 0.25} cy={cy} r={95} fill={closed ? '#4ade80' : '#94a3b8'} stroke="#000" strokeWidth={14} />
        </>
      );
    }
    case 'pushbutton':
      return (
        <>
          {leads}
          <Box b={inset(b, -20)} fill="#334155" rx={45} />
          <circle cx={cx} cy={cy} r={h * 0.42} fill={props.pressed === true ? '#7f1d1d' : '#dc2626'} stroke="#000" strokeWidth={16} />
          <circle cx={cx} cy={cy} r={h * 0.42} fill={SHEEN} />
        </>
      );
    case 'breaker':
      return (
        <>
          {leads}
          <Box b={b} fill="#27272a" rx={40} />
          <circle cx={cx} cy={cy} r={h * 0.32} fill="#dc2626" />
        </>
      );
    case 'gate_not':
      return wrap(
        <>
          <Box b={b} fill="#18181b" />
          <path d={`M${cx - 80} ${cy - 75}L${cx + 60} ${cy}L${cx - 80} ${cy + 75}Z`} fill="none" stroke="#e2e8f0" strokeWidth={20} />
          <circle cx={cx + 90} cy={cy} r={24} fill="none" stroke="#e2e8f0" strokeWidth={18} />
        </>,
      );
    default:
      return wrap(
        <>
          <Box b={b} fill="#1f2937" rx={60} />
          <Print c={c} text={partMarking(type, props)} size={110} />
        </>,
      );
  }
}

function radialArt(c: Ctx): ReactNode {
  const { type, props, cx, cy, fp, b } = c;
  const leads = <Leads d={fp.pads.map((p) => `M${p.x} ${p.y}L${cx} ${cy}`).join('')} />;
  const r = c.w / 2;
  if (type === 'led' || type === 'photodiode') {
    if (type === 'photodiode') {
      return (
        <>
          {leads}
          {discPart(c, r, '#27272a', <rect x={cx - 90} y={cy - 90} width={180} height={180} fill="#475569" stroke="#d4af37" strokeWidth={20} />)}
        </>
      );
    }
    return (
      <>
        {leads}
        {ledDome(c, r)}
      </>
    );
  }
  if (type === 'capacitor') {
    const f = num(props.capacitance, 1e-5);
    if (f < 1e-6) {
      return (
        <>
          {leads}
          <ellipse cx={cx + 20} cy={cy + 35} rx={r} ry={r * 0.6} fill="#000" opacity={0.3} />
          <ellipse cx={cx} cy={cy} rx={r} ry={r * 0.6} fill="#e08a2e" stroke="#000" strokeOpacity={0.4} strokeWidth={12} />
          <ellipse cx={cx} cy={cy} rx={r} ry={r * 0.6} fill={SHEEN} />
          <Print c={c} text={smdCode(f * 1e12)} y={cy + r * 0.42} size={85} fill="#3b1d04" />
        </>
      );
    }
    return (
      <>
        {leads}
        {discPart(
          c,
          r,
          '#1e3a8a',
          <>
            {/* negative stripe on the pin 2 side */}
            <path d={`M${cx + r * 0.62} ${cy - r * 0.78}A${r} ${r} 0 0 1 ${cx + r * 0.62} ${cy + r * 0.78}Z`} fill="#cbd5e1" />
            <path d={`M${cx + r * 0.7} ${cy}h${r * 0.22}`} stroke="#1e3a8a" strokeWidth={30} />
            <circle cx={cx - r * 0.06} cy={cy} r={r * 0.64} fill={METAL} />
            <path d={`M${cx - r * 0.45} ${cy}h${r * 0.78}M${cx - r * 0.06} ${cy - r * 0.39}v${r * 0.78}`} stroke="#64748b" strokeWidth={14} />
          </>,
        )}
        <Print c={c} text={valueText(f, 'F')} y={cy + r * 0.56} size={100} fill="#f8fafc" />
      </>
    );
  }
  if (type === 'inductor') {
    return (
      <>
        {leads}
        {discPart(
          c,
          r,
          '#3f3f46',
          <>
            <circle cx={cx} cy={cy} r={r * 0.66} fill="none" stroke="#c2703a" strokeWidth={r * 0.34} />
            <circle cx={cx} cy={cy} r={r * 0.66} fill="none" stroke="#f0a868" strokeWidth={r * 0.34} strokeDasharray="22 38" />
            <circle cx={cx} cy={cy} r={r * 0.34} fill="#27272a" />
          </>,
        )}
      </>
    );
  }
  if (type === 'resistor' || type === 'switch_spst' || type === 'pushbutton') {
    return (
      <>
        {leads}
        {discPart(c, r * 0.8, type === 'resistor' ? '#d9b77c' : '#334155', type === 'resistor' ? resistorBands(num(props.resistance, 220)).map((color, i) => (
          <circle key={i} cx={cx} cy={cy} r={r * (0.68 - i * 0.16)} fill="none" stroke={color} strokeWidth={r * 0.1} />
        )) : <circle cx={cx} cy={cy} r={r * 0.4} fill="#dc2626" />)}
      </>
    );
  }
  return (
    <>
      {leads}
      <Box b={inset(b, 30)} fill="#1f2937" rx={r} />
      <Print c={c} text={partMarking(type, props)} size={110} />
    </>
  );
}

function chipArt(c: Ctx): ReactNode {
  const { type, props, b, w, h, fp } = c;
  const color = type === 'capacitor' ? '#b08b5a' : type === 'led' ? '#f1f5f9' : '#18181b';
  return (
    <>
      <rect x={b.x0} y={b.y0 + 18} width={w} height={h} rx={10} fill="#000" opacity={0.3} />
      <Box b={b} fill={color} rx={10} />
      {fp.pads.map((p, i) => {
        const capW = Math.min(p.w * 0.55, w * 0.22);
        return <rect key={i} x={p.x < c.cx ? b.x0 : b.x1 - capW} y={b.y0} width={capW} height={h} fill={METAL} />;
      })}
      {type === 'led' && (
        <>
          <rect x={c.cx - w * 0.2} y={b.y0 + h * 0.15} width={w * 0.4} height={h * 0.7} rx={h * 0.25} fill={ledColor(c)} />
          {c.lit && <circle cx={c.cx} cy={c.cy} r={h * 0.2} fill="#fff" opacity={0.85} />}
        </>
      )}
      {type === 'resistor' && <Print c={c} text={smdCode(num(props.resistance, 220))} size={h * 0.6} fill="#f1f5f9" />}
    </>
  );
}

function icArt(c: Ctx): ReactNode {
  const { b, w, h, fp, props, type } = c;
  const notch = Math.min(70, w * 0.16);
  const mid = c.cx;
  return (
    <>
      <Leads d={legPath(c)} width={fp.bodyKind === 'qfn' ? 18 : fp.bodyKind === 'soic' ? fp.pads[0]!.h * 0.8 : 80} />
      <rect x={b.x0 + 30} y={b.y0 + 45} width={w} height={h} rx={30} fill="#000" opacity={0.35} />
      <Box b={b} fill={c.burned ? '#3b0d0d' : '#1c1c20'} rx={fp.bodyKind === 'qfn' ? 12 : 30} />
      <rect x={b.x0 + 20} y={b.y0 + 20} width={w - 40} height={h - 40} rx={20} fill="none" stroke="#fff" strokeOpacity={0.08} strokeWidth={10} />
      {fp.bodyKind !== 'qfn' && <path d={`M${mid - notch} ${b.y0}a${notch} ${notch} 0 0 0 ${2 * notch} 0Z`} fill="#000" opacity={0.75} />}
      <circle cx={b.x0 + w * 0.16} cy={b.y0 + Math.min(90, h * 0.14)} r={Math.min(32, w * 0.07)} fill="#d4d4d8" opacity={0.8} />
      <Print c={c} text={partMarking(type, props)} />
      {c.burned && <circle cx={c.cx} cy={c.cy} r={Math.min(w, h) * 0.3} fill="#000" opacity={0.7} />}
    </>
  );
}

const DIGIT_SEGMENTS = 'M-90 -200H90M110 -180V-20M110 20V180M90 200H-90M-110 180V20M-110 -20V-180M-90 0H90';

/** Displays, electromechanics and breakout modules that live on DIP-sized footprints. Returns null for plain chips. */
function moduleArt(c: Ctx): ReactNode | null {
  const { type, props, b, w, h, cx, cy } = c;
  const id = typeof props.deviceId === 'string' ? props.deviceId : '';
  const name = id && Object.hasOwn(BUILTIN_DEVICE_DEFS, id) ? BUILTIN_DEVICE_DEFS[id]!.name : '';
  const legs = <Leads d={legPath(c)} width={70} />;
  const r = Math.min(w, h) / 2;
  const base = (fill: string, children?: ReactNode, rx = 40) => (
    <>
      {legs}
      <rect x={b.x0 + 30} y={b.y0 + 45} width={w} height={h} rx={rx} fill="#000" opacity={0.35} />
      <Box b={b} fill={fill} rx={rx} />
      {children}
    </>
  );
  if (type === 'seven_seg') {
    return base(
      '#111113',
      <path transform={`translate(${cx} ${cy}) scale(${Math.min(w / 340, h / 500)}) skewX(-6)`} d={DIGIT_SEGMENTS} stroke={ledColor(c)} strokeOpacity={c.lit ? 1 : 0.28} strokeWidth={46} strokeLinecap="round" fill="none" />,
    );
  }
  if (type === 'lcd_16x2') {
    const matrix = /matrix/i.test(name);
    const oled = /oled/i.test(name);
    const s = inset(b, Math.min(w, h) * 0.1);
    return base(
      matrix ? '#18181b' : '#14532d',
      <>
        {matrix ? (
          Array.from({ length: 64 }, (_, i) => (
            <circle key={i} cx={b.x0 + ((i % 8) + 0.5) * (w / 8)} cy={b.y0 + (Math.floor(i / 8) + 0.5) * (h / 8)} r={Math.min(w, h) / 22} fill="#7f1d1d" />
          ))
        ) : (
          <>
            <Box b={s} fill={oled ? '#020617' : '#84cc16'} rx={20} />
            <Print c={c} text={oled ? 'OLED 128x64' : 'LCD 16x2'} size={110} fill={oled ? '#38bdf8' : '#1a2e05'} />
          </>
        )}
      </>,
    );
  }
  if (type === 'relay') {
    return base('#1d4ed8', <Print c={c} text="SRD-05VDC" size={120} fill="#f8fafc" />, 50);
  }
  if (type === 'dip_switch4') {
    return base(
      '#b91c1c',
      [0, 1, 2, 3].map((i) => {
        const on = props[`sw${i}`] === true;
        const y = b.y0 + ((i + 0.5) * h) / 4;
        return (
          <g key={i}>
            <rect x={b.x0 + w * 0.18} y={y - 55} width={w * 0.64} height={110} rx={20} fill="#450a0a" />
            <rect x={b.x0 + w * (on ? 0.52 : 0.2)} y={y - 45} width={w * 0.28} height={90} rx={14} fill="#f8fafc" />
          </g>
        );
      }),
    );
  }
  if (type === 'keypad_4x4') {
    return base(
      '#1f2937',
      Array.from({ length: 16 }, (_, i) => (
        <rect key={i} x={b.x0 + (i % 4) * (w / 4) + w * 0.03} y={b.y0 + Math.floor(i / 4) * (h / 4) + h * 0.03} width={w * 0.19} height={h * 0.19} rx={25} fill={num(props.pressedKey, -1) === i ? '#22d3ee' : '#cbd5e1'} />
      )),
    );
  }
  if (type === 'rotary_switch' || type === 'potentiometer') {
    const turn = type === 'potentiometer' ? -135 + 270 * num(props.wiper, 0.5) : num(props.position, 0) * 45 - 70;
    return base(
      '#1d4ed8',
      <>
        <circle cx={cx} cy={cy} r={r * 0.75} fill={METAL} stroke="#334155" strokeWidth={16} />
        <path transform={`rotate(${turn} ${cx} ${cy})`} d={`M${cx} ${cy}v${-r * 0.65}`} stroke="#0f172a" strokeWidth={50} strokeLinecap="round" />
      </>,
    );
  }
  if (type.startsWith('transformer') || type === 'coupled_inductor') {
    return base(
      '#475569',
      <>
        <Box b={{ x0: b.x0 + w * 0.12, y0: b.y0 + h * 0.18, x1: b.x1 - w * 0.12, y1: b.y1 - h * 0.18 }} fill="#ca8a04" rx={60} />
        <path d={`M${cx} ${b.y0 + h * 0.18}v${h * 0.64}`} stroke="#713f12" strokeWidth={30} />
      </>,
    );
  }
  if (type === 'bridge_rectifier') {
    return base('#1c1c20', <Print c={c} text="+ ~ ~ -" size={130} />);
  }
  if (type === 'xtal_osc') {
    return base(METAL, <Print c={c} text="16.000" size={120} fill="#334155" />, r * 0.7);
  }
  if (!name) return null;
  const gas = /^mq\d/.test(id);
  const probe = id === 'water_tds' || id === 'water_turbidity';
  if (gas || probe || id === 'water_flow') {
    const value = gas ? `${num(props.levelPct, 0)}%` : id === 'water_tds' ? `${num(props.ppm, 0)} ppm` : id === 'water_turbidity' ? `${num(props.ntu, 0)} NTU` : `${num(props.flowLpm, 0)} L/min`;
    const y = cy - h * 0.14;
    const s = r * 0.62;
    return base(
      gas ? '#1d4ed8' : probe ? '#0f766e' : '#18181b',
      <g data-art={gas ? 'gas' : id}>
        {gas ? (
          // the sintered mesh can of an MQ sensor
          <>
            <circle cx={cx} cy={y} r={s} fill={METAL} stroke="#64748b" strokeWidth={16} />
            <circle cx={cx} cy={y} r={s * 0.68} fill="#a16207" />
            <path d={[-0.3, 0, 0.3].map((k) => `M${cx - s * 0.55} ${y + s * k}h${s * 1.1}M${cx + s * k} ${y - s * 0.55}v${s * 1.1}`).join('')} stroke="#e7e5e4" strokeWidth={10} />
          </>
        ) : probe ? (
          // two electrodes (TDS) or the facing windows of an optical fork (turbidity)
          <>
            <rect x={cx - s * 0.75} y={y - s} width={s * 0.45} height={s * 1.9} rx={id === 'water_tds' ? s * 0.22 : 12} fill={id === 'water_tds' ? METAL : '#e2e8f0'} />
            <rect x={cx + s * 0.3} y={y - s} width={s * 0.45} height={s * 1.9} rx={id === 'water_tds' ? s * 0.22 : 12} fill={id === 'water_tds' ? METAL : '#e2e8f0'} />
          </>
        ) : (
          // inline turbine: pipe stubs, round housing and rotor
          <>
            <rect x={b.x0} y={y - s * 0.45} width={w} height={s * 0.9} fill="#3f3f46" />
            <circle cx={cx} cy={y} r={s} fill="#27272a" stroke="#71717a" strokeWidth={20} />
            <path d={`M${cx - s * 0.7} ${y}h${s * 1.4}M${cx} ${y - s * 0.7}v${s * 1.4}`} stroke="#d4d4d8" strokeWidth={36} strokeLinecap="round" />
          </>
        )}
        <Print c={c} text={gas ? partMarking(type, props) : value} y={cy + h * 0.24} size={95} fill="#f8fafc" />
        {gas && <Print c={c} text={value} y={cy + h * 0.4} size={85} fill="#fde047" />}
      </g>,
    );
  }
  const board = /esp32|esp8266|esp-01|nano|leonardo|mega|pill|nucleo|teensy|launchpad|evb|devkit/i.test(name);
  if (board) {
    const s = Math.min(w, h) * 0.42;
    return base(
      /pill|esp/i.test(name) ? '#18181b' : /nucleo/i.test(name) ? '#e2e8f0' : '#0e5a7a',
      <>
        <rect x={cx - s / 2} y={b.y0} width={s} height={s * 0.7} rx={14} fill={METAL} />
        <rect x={cx - s / 2} y={cy - s / 2} width={s} height={s} rx={14} fill="#09090b" stroke="#52525b" strokeWidth={10} />
        <Print c={c} text={name.split(/\s+/).slice(0, 2).join(' ')} y={b.y1 - h * 0.16} size={95} fill={/nucleo/i.test(name) ? '#0f172a' : '#f1f5f9'} />
      </>,
    );
  }
  if (/header|terminal block|connector|jack|receptacle|charger|adapter|jst|d-sub|rj45|sma/i.test(name)) {
    const terminal = /terminal/i.test(name);
    return base(
      terminal ? '#15803d' : /header|jst|idc/i.test(name) ? '#111827' : '#94a3b8',
      <>
        {c.fp.pads.map((p, i) => {
          const x = Math.max(b.x0 + 60, Math.min(b.x1 - 60, p.x));
          return <rect key={i} x={x - 38} y={p.y - 38} width={76} height={76} rx={terminal ? 38 : 8} fill={terminal ? METAL : '#e3b341'} />;
        })}
        <Print c={c} text={partMarking(type, props)} size={90} fill={terminal || /header|jst|idc/i.test(name) ? '#f8fafc' : '#0f172a'} />
      </>,
      16,
    );
  }
  if (/sensor|module|motor driver|h-bridge|gps|transceiver|reader|radio|bluetooth|relay|monitor|converter|joystick|encoder|rtc/i.test(name)) {
    const colors = ['#1d4ed8', '#7e22ce', '#047857', '#b91c1c'];
    const s = Math.min(w, h) * 0.45;
    return base(
      colors[id.length % colors.length]!,
      <>
        <rect x={cx - s / 2} y={cy - h * 0.22 - s / 2} width={s} height={s} rx={/pir|ultrasonic|gas|sr04|mq-2/i.test(name) ? s / 2 : 20} fill="#cbd5e1" stroke="#475569" strokeWidth={14} />
        <circle cx={cx} cy={cy - h * 0.22} r={s * 0.18} fill="#334155" />
        <Print c={c} text={partMarking(type, props)} y={cy + h * 0.2} size={110} fill="#f8fafc" />
      </>,
    );
  }
  return null;
}

function terminalArt(c: Ctx): ReactNode {
  const { b, w, h, fp, type, props } = c;
  const mark: Record<string, string> = {
    dc_source: `${num(props.voltage, 5)}V DC`,
    battery: `BATT ${num(props.voltage, 3.7)}V`,
    func_gen: 'FUNC ~',
    current_source: 'I SRC',
    solar_cell: 'SOLAR',
    ground: 'GND',
    dc_motor: 'MOTOR',
    solenoid: 'SOLENOID',
    clock: 'CLK',
    logic_in: 'LOGIC IN',
    logic_probe: 'PROBE',
  };
  const text = mark[type] ?? partMarking(type, props);
  return (
    <>
      <rect x={b.x0 + 30} y={b.y0 + 50} width={w} height={h} rx={40} fill="#000" opacity={0.35} />
      <Box b={b} fill="#15803d" rx={40} />
      <path d={`M${b.x0 + 30} ${b.y0 + h * 0.62}H${b.x1 - 30}`} stroke="#052e16" strokeWidth={20} />
      {fp.pads.map((p, i) => (
        <g key={i}>
          <circle cx={p.x} cy={p.y} r={175} fill={METAL} stroke="#14532d" strokeWidth={24} />
          <path d={`M${p.x - 115} ${p.y + 115}L${p.x + 115} ${p.y - 115}`} stroke="#475569" strokeWidth={40} />
        </g>
      ))}
      <Print c={c} text={text} y={b.y0 + h * 0.8} size={130} fill="#f0fdf4" />
      {fp.pinCount === 2 && (type === 'dc_source' || type === 'battery' || type === 'solar_cell') && (
        <>
          <Print c={c} text="+" x={fp.pads[0]!.x} y={b.y0 + 62} size={140} fill="#fecaca" />
          <Print c={c} text="-" x={fp.pads[1]!.x} y={b.y0 + 62} size={140} fill="#f0fdf4" />
        </>
      )}
    </>
  );
}

function headerArt(c: Ctx): ReactNode {
  const { b, fp, type, props, w, h } = c;
  if (type === 'potentiometer' || type === 'rotary_switch' || type === 'xtal_osc') return moduleArt(c);
  const gate = GATE_MARKS[type];
  return (
    <>
      <rect x={b.x0 + 20} y={b.y0 + 40} width={w} height={h} rx={20} fill="#000" opacity={0.35} />
      <Box b={b} fill={type === 'servo_motor' ? '#1d4ed8' : gate ? '#1c1c20' : '#141a26'} rx={20} />
      {fp.pads.map((p, i) => (
        <rect key={i} x={p.x - 62} y={p.y - 62} width={124} height={124} rx={12} fill="#e3b341" stroke="#7c5a10" strokeWidth={10} />
      ))}
      {(gate ?? (type !== 'dmm' && fp.pinCount > 3)) && <Print c={c} text={partMarking(type, props)} size={100} />}
    </>
  );
}

function transistorArt(c: Ctx): ReactNode {
  const { b, w, h, cx, fp, type, props } = c;
  const mark = partMarking(type, props);
  if (fp.bodyKind === 'to92') {
    // D-shaped package seen from above: flat face towards the leads
    const d = `M${b.x0 - 30} ${b.y1}V${b.y0 + h * 0.5}C${b.x0 - 30} ${b.y0 - h * 0.15} ${b.x1 + 30} ${b.y0 - h * 0.15} ${b.x1 + 30} ${b.y0 + h * 0.5}V${b.y1}Z`;
    return (
      <>
        <Leads d={fp.pads.map((p) => `M${p.x} ${p.y}L${cx + (p.x - cx) * 0.55} ${b.y1 - 20}`).join('')} />
        <path d={d} fill="#000" opacity={0.3} transform="translate(30 45)" />
        <path d={d} fill={c.burned ? '#3b0d0d' : '#1c1c20'} stroke="#000" strokeWidth={10} />
        <path d={d} fill={SHEEN} />
        <Print c={c} text={mark} size={120} />
      </>
    );
  }
  const tabH = h * 0.36;
  return (
    <>
      <Leads d={fp.pads.map((p) => `M${p.x} ${p.y}L${p.x} ${b.y1 - 20}`).join('')} width={90} />
      <rect x={b.x0 + 35} y={b.y0 + 55} width={w} height={h} rx={40} fill="#000" opacity={0.35} />
      <rect x={b.x0} y={b.y0} width={w} height={tabH + 60} rx={40} fill={METAL} stroke="#475569" strokeWidth={12} />
      <circle cx={cx} cy={b.y0 + tabH / 2} r={Math.min(150, tabH * 0.33)} fill="#0f172a" stroke="#94a3b8" strokeWidth={24} />
      <Box b={{ ...b, y0: b.y0 + tabH }} fill={c.burned ? '#3b0d0d' : '#1c1c20'} rx={30} />
      <Print c={c} text={mark} y={b.y0 + tabH + (h - tabH) / 2} size={160} />
    </>
  );
}

function sotArt(c: Ctx): ReactNode {
  return (
    <>
      <Leads d={legPath(c)} width={50} />
      <rect x={c.b.x0 + 15} y={c.b.y0 + 25} width={c.w} height={c.h} rx={12} fill="#000" opacity={0.3} />
      <Box b={c.b} fill="#1c1c20" rx={12} />
      <Print c={c} text={partMarking(c.type, c.props)} size={55} />
    </>
  );
}

function bodyArt(c: Ctx): ReactNode {
  switch (c.fp.bodyKind) {
    case 'axial':
      return axialArt(c);
    case 'radial':
      return radialArt(c);
    case 'chip':
      return chipArt(c);
    case 'dip':
    case 'soic':
    case 'qfn':
      return moduleArt(c) ?? icArt(c);
    case 'sot':
      return sotArt(c);
    case 'to92':
    case 'to220':
      return transistorArt(c);
    case 'header':
      return headerArt(c);
    case 'terminal':
      return terminalArt(c);
  }
}

interface BodyProps {
  footprintId: string;
  type: string;
  props: Record<string, PropValue>;
  rotation: number;
  burned: boolean;
  lit: boolean;
}

/** Memoized so that simulation ticks and drags do not redraw unchanged packages. */
const PartBody = memo(function PartBody({ footprintId, type, props, rotation, burned, lit }: BodyProps) {
  const fp = parseFootprint(footprintId);
  if (!fp) return null;
  const b = fp.body;
  return (
    <g pointerEvents="none">
      {bodyArt({ fp, type, props, rotation, burned, lit, b, w: b.x1 - b.x0, h: b.y1 - b.y0, cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2 })}
    </g>
  );
});

// ---------------------------------------------------------------------------------------------
// Placed part: body, solder joints and designator
// ---------------------------------------------------------------------------------------------

export type PinState = 'soldered' | 'cold' | 'inserted' | 'open' | 'air';

export function pinState(doc: BenchDoc, joints: Map<string, 'good' | 'cold'>, part: BenchPart, pin: number): PinState {
  const pad = padUnderPin(doc, part, pin);
  if (!pad) return 'air';
  if (pad.solderless) return 'inserted';
  const q = joints.get(pinKeyOf(part.id, pin));
  return q === 'good' ? 'soldered' : q === 'cold' ? 'cold' : 'open';
}

/** One lead as seen from above: a shiny fillet, a dull lumpy blob, or a bare wire end with a status ring. */
function Joint({ x, y, rad, smd, state }: { x: number; y: number; rad: number; smd: boolean; state: PinState }) {
  if (state === 'soldered') {
    return (
      <>
        {smd ? (
          <rect x={x - rad} y={y - rad} width={rad * 2} height={rad * 2} rx={rad * 0.7} fill="url(#bench-solder) #cbd5e1" />
        ) : (
          <circle cx={x} cy={y} r={rad * 1.12} fill="url(#bench-solder) #cbd5e1" stroke="#334155" strokeWidth={rad * 0.1} />
        )}
        {!smd && <circle cx={x} cy={y} r={rad * 0.28} fill="#94a3b8" />}
        <ellipse cx={x - rad * 0.38} cy={y - rad * 0.42} rx={rad * 0.26} ry={rad * 0.16} fill="#fff" />
      </>
    );
  }
  if (state === 'cold') {
    const r = rad * 1.15;
    return (
      <>
        <path
          d={`M${x - r} ${y}Q${x - r * 0.9} ${y - r * 1.1} ${x - r * 0.1} ${y - r * 0.8}Q${x + r} ${y - r * 1.2} ${x + r * 0.9} ${y}Q${x + r * 1.1} ${y + r} ${x} ${y + r * 0.85}Q${x - r} ${y + r * 1.1} ${x - r} ${y}Z`}
          fill="#8b8680"
          stroke="#44403c"
          strokeWidth={rad * 0.18}
        />
        <circle cx={x - rad * 0.3} cy={y - rad * 0.3} r={rad * 0.3} fill="#f97316" />
      </>
    );
  }
  return (
    <>
      {smd ? (
        <rect x={x - rad} y={y - rad} width={rad * 2} height={rad * 2} fill={state === 'inserted' ? '#4ade80' : '#cbd5e1'} fillOpacity={0.55} />
      ) : (
        <circle cx={x} cy={y} r={rad * 0.45} fill={METAL} stroke="#334155" strokeWidth={rad * 0.1} />
      )}
      <circle
        cx={x}
        cy={y}
        r={rad * 0.85}
        fill="none"
        stroke={state === 'inserted' ? '#4ade80' : state === 'air' ? '#facc15' : '#ef4444'}
        strokeOpacity={state === 'inserted' ? 0.7 : 1}
        strokeWidth={Math.max(8, rad * (state === 'inserted' ? 0.2 : 0.3))}
      />
    </>
  );
}

/** What the running simulation shows on a part: shaft, servo horn, relay contact, screen. Drawn over the body. */
function LiveArt({ type, tel, cx, cy, w, h, running, flow = 0 }: { type: string; tel: ComponentTelemetry; cx: number; cy: number; w: number; h: number; running: boolean; flow?: number }) {
  const r = Math.max(150, Math.min(w, h) * 0.36);
  const d = tel.display;
  const lines = d?.kind === 'charlcd' ? (d.on ? d.lines : null) : d ? null : tel.lcdLines;
  const screen = (sw: number, sh: number, fill: string, children: ReactNode) => (
    <g data-live="screen" pointerEvents="none">
      <rect x={cx - sw / 2} y={cy - sh / 2} width={sw} height={sh} rx={20} fill={fill} stroke="#000" strokeWidth={12} />
      {children}
    </g>
  );
  if (lines && (lines[0] || lines[1])) {
    const sw = Math.max(900, w * 0.85);
    const fs = sw / 10.5;
    return screen(sw, fs * 2.7, '#1d4ed8', lines.map((t, i) => (
      <text key={i} x={cx - sw * 0.46} y={cy + (i - 0.5) * fs * 1.15} fontSize={fs} fontFamily="ui-monospace, Consolas, monospace" fill="#f8fafc" dominantBaseline="middle" xmlSpace="preserve" textLength={t ? (sw * 0.92 * Math.min(16, t.length)) / 16 : undefined} lengthAdjust="spacingAndGlyphs">
        {t.slice(0, 16)}
      </text>
    )));
  }
  if (d?.kind === 'oled') {
    const sw = Math.max(1000, w * 0.85);
    const px = sw / 128;
    let path = '';
    if (d.on) {
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 128; x++) {
          const on = (col: number) => ((d.pixels[(y >> 3) * 128 + col]! >> (y & 7)) & 1) === 1;
          if (!on(x)) continue;
          const from = x;
          while (x + 1 < 128 && on(x + 1)) x++;
          path += `M${cx - sw / 2 + from * px} ${cy - 32 * px + y * px}h${(x - from + 1) * px}v${px}h${-(x - from + 1) * px}z`;
        }
      }
    }
    return screen(sw, 64 * px, '#020617', <path d={path} fill="#e2f3ff" />);
  }
  if (d?.kind === 'matrix') {
    const s = Math.max(500, Math.min(w, h) * 0.9);
    return screen(s, s, '#18181b', d.rows.slice(0, 8).flatMap((bits, row) =>
      Array.from({ length: 8 }, (_, col) => (
        <circle key={`${row}.${col}`} cx={cx - s / 2 + ((col + 0.5) * s) / 8} cy={cy - s / 2 + ((row + 0.5) * s) / 8} r={s / 22} fill={(bits >> (7 - col)) & 1 ? '#ff3b30' : '#4c1d1d'} />
      )),
    ));
  }
  if (d?.kind === 'seg4') {
    const sw = Math.max(800, w * 0.85);
    const u = sw / 24;
    // segments a..g as [x, y, w, h] inside a 4 x 8 unit digit cell
    const SEGS = [[0.5, 0, 3, 0.7], [3.3, 0.5, 0.7, 3.2], [3.3, 4.3, 0.7, 3.2], [0.5, 7.3, 3, 0.7], [0, 4.3, 0.7, 3.2], [0, 0.5, 0.7, 3.2], [0.5, 3.65, 3, 0.7]] as const;
    return screen(sw, u * 10, '#140808', d.digits.slice(0, 4).flatMap((bits, i) =>
      SEGS.map(([x, y, a, b], s) => (
        <rect key={`${i}.${s}`} x={cx - sw / 2 + u * (1.5 + i * 5.5 + x)} y={cy - u * 4 + u * y} width={u * a} height={u * b} fill={d.on && bits & (1 << s) ? '#ff3b30' : '#3a1414'} />
      )),
    ));
  }
  if (flow > 0 && running) {
    // turbine of the inline flow meter: faster with more litres per minute
    const y = cy - h * 0.14;
    const s = (Math.min(w, h) / 2) * 0.55;
    return (
      <g data-live="flow" pointerEvents="none">
        <g>
          <path d={`M${cx - s} ${y}h${2 * s}M${cx} ${y - s}v${2 * s}`} stroke="#38bdf8" strokeWidth={44} strokeLinecap="round" />
          <animateTransform key={flow} attributeName="transform" type="rotate" from={`0 ${cx} ${y}`} to={`360 ${cx} ${y}`} dur={`${Math.max(0.3, 6 / flow).toFixed(2)}s`} repeatCount="indefinite" />
        </g>
      </g>
    );
  }
  if (tel.motorRpm !== undefined && type === 'servo_motor') {
    // the solver reports a servo's horn angle (0..180 degrees) in this field
    return (
      <g data-live="servo" pointerEvents="none" transform={`rotate(${tel.motorRpm - 90} ${cx} ${cy})`}>
        <path d={`M${cx} ${cy}v${-r * 1.7}`} stroke="#f8fafc" strokeWidth={r * 0.35} strokeLinecap="round" />
        <circle cx={cx} cy={cy} r={r * 0.3} fill="#c7ccd4" stroke="#334155" strokeWidth={14} />
      </g>
    );
  }
  if (tel.motorRpm !== undefined) {
    const turns = Math.min(Math.abs(tel.motorRpm) * 0.001, 2.5); // turns per second, slow enough to see
    // coarse steps, so that rpm jitter does not restart the animation
    const dur = turns > 0.05 ? (1 / (Math.round(turns * 4) / 4 || 0.1)).toFixed(2) : null;
    return (
      <g data-live="motor" pointerEvents="none">
        <circle cx={cx} cy={cy} r={r} fill="#0f172a" opacity={0.55} />
        <g>
          {[0, 120, 240].map((a) => (
            <path key={a} transform={`rotate(${a} ${cx} ${cy})`} d={`M${cx} ${cy}q${r * 0.55} ${-r * 0.35} 0 ${-r * 0.92}q${-r * 0.3} ${r * 0.4} 0 ${r * 0.92}`} fill="#f97316" />
          ))}
          {running && dur && <animateTransform key={`${dur}${Math.sign(tel.motorRpm)}`} attributeName="transform" type="rotate" from={`0 ${cx} ${cy}`} to={`${360 * Math.sign(tel.motorRpm)} ${cx} ${cy}`} dur={`${dur}s`} repeatCount="indefinite" />}
        </g>
        <circle cx={cx} cy={cy} r={r * 0.18} fill="#e2e8f0" />
      </g>
    );
  }
  if (tel.relayClosed !== undefined) {
    return <circle data-live="relay" cx={cx} cy={cy + h * 0.28} r={70} fill={tel.relayClosed ? '#4ade80' : '#1e293b'} stroke="#f8fafc" strokeWidth={14} pointerEvents="none" />;
  }
  return null;
}

/** The fields of the telemetry that `LiveArt` draws: each snapshot brings new objects with mostly the same values. */
function sameLive(a?: ComponentTelemetry, b?: ComponentTelemetry): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.motorRpm === b.motorRpm &&
    a.relayClosed === b.relayClosed &&
    JSON.stringify(a.display) === JSON.stringify(b.display) &&
    JSON.stringify(a.lcdLines) === JSON.stringify(b.lcdLines)
  );
}

export const PartArt = memo(PartArtImpl, (a, b) =>
  a.doc === b.doc &&
  a.joints === b.joints &&
  a.part === b.part &&
  a.selected === b.selected &&
  a.glow === b.glow &&
  a.burned === b.burned &&
  a.running === b.running &&
  sameLive(a.tel, b.tel),
);

function PartArtImpl({
  doc,
  joints,
  part,
  selected,
  glow = 0,
  burned = false,
  tel,
  running = false,
}: {
  doc: BenchDoc;
  joints: Map<string, 'good' | 'cold'>;
  part: BenchPart;
  selected: boolean;
  glow?: number;
  burned?: boolean;
  tel?: ComponentTelemetry;
  running?: boolean;
}) {
  const fp = parseFootprint(part.footprintId);
  if (!fp) return null;
  const { body, pads } = placedRects(fp, part.x, part.y, part.rotation);
  const cx = (body.x0 + body.x1) / 2;
  const cy = (body.y0 + body.y1) / 2;
  const bw = body.x1 - body.x0;
  const bh = body.y1 - body.y0;
  // big packages carry their designator inside the top edge, small ones just above
  const big = Math.min(bw, bh) >= 500 && Math.max(bw, bh) >= 700;
  const size = big ? 120 : 100;
  const color = typeof part.props.color === 'string' && Object.hasOwn(LED_COLORS, part.props.color) ? part.props.color : 'red';
  const lit = glow > 0.02 && !burned;
  return (
    <g data-part={part.label}>
      {selected && (
        <rect x={body.x0 - 70} y={body.y0 - 70} width={bw + 140} height={bh + 140} rx={90} fill="#22d3ee" fillOpacity={0.14} stroke="#22d3ee" strokeWidth={40} strokeDasharray="140 70" />
      )}
      <g transform={`translate(${part.x} ${part.y}) rotate(${part.rotation})`}>
        <PartBody footprintId={part.footprintId} type={part.type} props={part.props} rotation={part.rotation} burned={burned} lit={lit} />
      </g>
      {pads.map((r, i) => {
        const state = pinState(doc, joints, part, i);
        return (
          <g key={i} data-pin={`${part.label}.${i + 1}`} data-state={state}>
            <Joint x={(r.x0 + r.x1) / 2} y={(r.y0 + r.y1) / 2} rad={Math.min(r.x1 - r.x0, r.y1 - r.y0) / 2} smd={fp.pads[i]!.smd} state={state} />
          </g>
        );
      })}
      {/* the selected part names its legs by number, printed just outside each pad */}
      {selected &&
        pads.length > 1 &&
        pads.length <= 48 &&
        pads.map((r, i) => {
          const x = (r.x0 + r.x1) / 2;
          const y = (r.y0 + r.y1) / 2;
          const sideways = Math.abs(x - cx) * bh > Math.abs(y - cy) * bw;
          return (
            <text
              key={i}
              x={sideways ? x + Math.sign(x - cx) * 130 : x}
              y={sideways ? y : y + (y < cy ? -130 : 130)}
              fontSize={90}
              fontWeight={700}
              textAnchor="middle"
              dominantBaseline="middle"
              fill="#fde047"
              stroke="#000"
              strokeWidth={20}
              paintOrder="stroke"
              pointerEvents="none"
            >
              {i + 1}
            </text>
          );
        })}
      {tel && !burned && <LiveArt type={part.type} tel={tel} cx={cx} cy={cy} w={bw} h={bh} running={running} flow={part.props.deviceId === 'water_flow' ? num(part.props.flowLpm, 0) : 0} />}
      {lit && (
        <circle cx={cx} cy={cy} r={300 + 400 * Math.min(1, glow)} fill={`url(#bench-halo-${color}) ${LED_COLORS[color]}`} opacity={Math.min(0.85, 0.3 + glow * 0.6)} pointerEvents="none" />
      )}
      <text
        x={cx}
        y={big ? body.y0 + 190 : body.y0 - 70}
        fontSize={size}
        fontWeight={700}
        textAnchor="middle"
        dominantBaseline="middle"
        fill={selected ? '#67e8f9' : '#f8fafc'}
        stroke="#000"
        strokeWidth={size / 5}
        strokeLinejoin="round"
        paintOrder="stroke"
        pointerEvents="none"
      >
        {part.label}
      </text>
    </g>
  );
}
