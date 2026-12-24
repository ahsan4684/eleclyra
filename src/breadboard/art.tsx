/** SVG drawing of the breadboard, its parts and jumpers. Coordinates are bench units (0.01 mm). */
import { memo } from 'react';
import { boardPad, boardPads, boardRect } from '../workbench/boards.ts';
import { parseFootprint } from '../workbench/footprints.ts';
import type { BenchBoard, BenchPart } from '../workbench/types.ts';
import { rotateVec, type Vec } from '../workbench/units.ts';
import { ROW_LETTERS } from './model.ts';

export const BreadboardArt = memo(function BreadboardArt({ board }: { board: BenchBoard }) {
  const r = boardRect(board);
  const pads = boardPads(board);
  const holes = pads.map((p) => `M${p.x - 55} ${p.y - 55}h110v110h-110z`).join('');
  const rowY = (row: number) => boardPad(board, `c0r${row}`)!.y;
  const railY = (id: string) => boardPad(board, `${id}c0`)!.y;
  const x0 = board.x - 130;
  const x1 = board.x + (board.cols - 1) * 254 + 130;
  const mid = (rowY(4) + rowY(5)) / 2;
  const columns = Array.from({ length: board.cols }, (_, c) => c).filter((c) => c === 0 || (c + 1) % 5 === 0);
  return (
    <g>
      <rect x={r.x0 + 40} y={r.y0 + 70} width={r.x1 - r.x0} height={r.y1 - r.y0} rx={120} fill="#000" opacity={0.35} />
      <rect x={r.x0} y={r.y0} width={r.x1 - r.x0} height={r.y1 - r.y0} rx={120} fill="#ece8dc" stroke="#b9b3a2" strokeWidth={20} />
      <rect x={r.x0 + 60} y={mid - 140} width={r.x1 - r.x0 - 120} height={280} rx={50} fill="#cfc9b8" />
      {(['t', 'b'] as const).map((side) => {
        const plus = railY(`${side}0`);
        const minus = railY(`${side}1`);
        return (
          <g key={side} fontSize={200} textAnchor="middle" dominantBaseline="middle" fontWeight={700}>
            <line x1={x0} x2={x1} y1={plus - 130} y2={plus - 130} stroke="#dc2626" strokeWidth={35} />
            <line x1={x0} x2={x1} y1={minus + 130} y2={minus + 130} stroke="#2563eb" strokeWidth={35} />
            <text x={r.x0 + 100} y={plus} fill="#dc2626">+</text>
            <text x={r.x0 + 100} y={minus} fill="#2563eb">−</text>
          </g>
        );
      })}
      <g fontSize={120} fill="#6b6556" textAnchor="middle" dominantBaseline="middle">
        {[...ROW_LETTERS].map((letter, row) => (
          <g key={letter}>
            <text x={board.x - 180} y={rowY(row)}>{letter}</text>
            <text x={x1 + 50} y={rowY(row)}>{letter}</text>
          </g>
        ))}
        {columns.map((c) => (
          <g key={c}>
            <text x={board.x + c * 254} y={rowY(0) - 200}>{c + 1}</text>
            <text x={board.x + c * 254} y={rowY(9) + 210}>{c + 1}</text>
          </g>
        ))}
      </g>
      <path d={holes} fill="#3b362e" stroke="#a8a290" strokeWidth={18} />
    </g>
  );
});

const BAND = ['#111', '#7b3f00', '#dc2626', '#f97316', '#facc15', '#16a34a', '#2563eb', '#7c3aed', '#9ca3af', '#fff'];

export function bandColors(ohms: number): string[] {
  if (!(ohms >= 1) || !Number.isFinite(ohms)) return [BAND[0]!];
  let exp = Math.floor(Math.log10(ohms)) - 1;
  let two = Math.round(ohms / 10 ** exp);
  if (two >= 100) {
    two = Math.round(two / 10);
    exp++;
  }
  return [BAND[Math.floor(two / 10)]!, BAND[two % 10]!, BAND[exp] ?? '#d4af37', '#d4af37'];
}

export function eng(v: number, unit: string): string {
  if (!Number.isFinite(v)) return '-';
  const a = Math.abs(v);
  if (a < 1e-12) return `0 ${unit}`;
  const steps: Array<[number, string]> = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']];
  const [scale, prefix] = steps.find(([s]) => a >= s * 0.9995) ?? steps[steps.length - 1]!;
  return `${Number((v / scale).toPrecision(3))} ${prefix}${unit}`;
}

export function valueText(part: BenchPart): string {
  const p = part.props;
  const n = (key: string, unit: string) => (typeof p[key] === 'number' ? eng(p[key], unit) : '');
  switch (part.type) {
    case 'resistor':
    case 'potentiometer':
      return n('resistance', 'Ω');
    case 'capacitor':
      return n('capacitance', 'F');
    case 'inductor':
      return n('inductance', 'H');
    case 'dc_source':
    case 'battery':
      return n('voltage', 'V');
    case 'zener':
      return n('vz', 'V');
    default:
      return '';
  }
}

const LED_COLORS: Record<string, string> = {
  red: '#ef4444', green: '#22c55e', blue: '#3b82f6', yellow: '#facc15', amber: '#f59e0b', orange: '#f97316',
  white: '#f8fafc', cyan: '#22d3ee', ir: '#7f1d1d', uv: '#8b5cf6',
};

export interface PartArtProps {
  part: BenchPart;
  pinIds: Array<string | null>;
  selected: boolean;
  brightness: number;
  burned: boolean;
}

export const PartArt = memo(function PartArt({ part, pinIds, selected, brightness, burned }: PartArtProps) {
  const fp = parseFootprint(part.footprintId);
  if (!fp) return null;
  const { body, pads } = fp;
  const cx = (body.x0 + body.x1) / 2;
  const cy = (body.y0 + body.y1) / 2;
  const w = body.x1 - body.x0;
  const h = body.y1 - body.y0;
  const world = (x: number, y: number): Vec => {
    const v = rotateVec(x, y, part.rotation);
    return { x: part.x + v.x, y: part.y + v.y };
  };
  const center = world(cx, cy);
  const two = pads.length === 2;
  const last = pads[pads.length - 1]!;
  const span = two ? last.x : 0;
  const legs = two ? <line x1={0} y1={0} x2={span} y2={0} stroke="#9ca3af" strokeWidth={55} strokeLinecap="round" /> : null;
  const box = (fill: string, rx = 60) => <rect x={body.x0} y={body.y0} width={w} height={h} rx={rx} fill={fill} stroke="#0008" strokeWidth={15} />;

  const shape = () => {
    if (part.type === 'resistor') {
      const bands = bandColors(Number(part.props.resistance));
      return (
        <>
          {legs}
          <rect x={span / 2 - 300} y={-105} width={600} height={210} rx={90} fill="#d9b77e" stroke="#8a6d3b" strokeWidth={14} />
          {bands.map((c, i) => <rect key={i} x={span / 2 - 210 + i * 110 + (i === 3 ? 50 : 0)} y={-105} width={55} height={210} fill={c} />)}
        </>
      );
    }
    if (part.type === 'diode' || part.type === 'zener') {
      return (
        <>
          {legs}
          <rect x={span / 2 - 260} y={-100} width={520} height={200} rx={40} fill={part.type === 'zener' ? '#c2410c' : '#1f2937'} />
          <rect x={span / 2 + 130} y={-100} width={70} height={200} fill="#e5e7eb" />
        </>
      );
    }
    if (part.type === 'led') {
      const color = LED_COLORS[String(part.props.color)] ?? '#ef4444';
      return (
        <>
          {legs}
          {brightness > 0.02 && <circle cx={span / 2} cy={0} r={300 + 350 * Math.min(1, brightness)} fill={color} opacity={0.15 + 0.3 * Math.min(1, brightness)} />}
          <circle cx={span / 2} cy={0} r={230} fill={color} fillOpacity={0.55 + 0.45 * Math.min(1, brightness)} stroke={color} strokeWidth={40} />
          <line x1={span / 2 + 215} x2={span / 2 + 215} y1={-110} y2={110} stroke="#0f172a" strokeWidth={45} />
          <circle cx={span / 2 - 70} cy={-70} r={55} fill="#fff" opacity={0.6 + 0.4 * Math.min(1, brightness)} />
        </>
      );
    }
    if (part.type === 'capacitor') {
      const can = Number(part.props.capacitance) >= 1e-6;
      return (
        <>
          {legs}
          <circle cx={span / 2} cy={0} r={can ? 240 : 170} fill={can ? '#1e3a8a' : '#d97706'} stroke="#0008" strokeWidth={20} />
          {can && <circle cx={span / 2} cy={0} r={160} fill="#cbd5e1" />}
        </>
      );
    }
    if (part.type === 'pushbutton') {
      return (
        <>
          {legs}
          <rect x={span / 2 - 300} y={-300} width={600} height={600} rx={60} fill="#374151" stroke="#111827" strokeWidth={20} />
          <circle cx={span / 2} cy={0} r={part.props.pressed ? 150 : 180} fill={part.props.pressed ? '#991b1b' : '#ef4444'} />
        </>
      );
    }
    if (part.type === 'switch_spst') {
      return (
        <>
          {legs}
          <rect x={span / 2 - 350} y={-160} width={700} height={320} rx={60} fill="#475569" />
          <rect x={span / 2 + (part.props.closed ? 20 : -270)} y={-120} width={250} height={240} rx={40} fill={part.props.closed ? '#4ade80' : '#e2e8f0'} />
        </>
      );
    }
    if (part.type === 'potentiometer') {
      const mid = last.x / 2;
      const angle = (Number(part.props.wiper ?? 0.5) - 0.5) * 270;
      return (
        <>
          <rect x={mid - 330} y={-330} width={660} height={660} rx={90} fill="#1d4ed8" stroke="#0008" strokeWidth={20} />
          <circle cx={mid} cy={0} r={220} fill="#e2e8f0" />
          <line x1={mid} y1={0} x2={mid} y2={-210} stroke="#0f172a" strokeWidth={60} transform={`rotate(${angle} ${mid} 0)`} />
        </>
      );
    }
    if (part.type === 'ground') {
      return <path d="M0 0v180M-170 180h340M-110 260h220M-50 340h100" stroke="#111827" strokeWidth={50} fill="none" />;
    }
    if (fp.bodyKind === 'terminal') {
      return (
        <>
          {box(part.type === 'dc_motor' ? '#475569' : '#166534', 120)}
          {pinIds.map((id, i) => (
            <g key={i}>
              <circle cx={pads[i]!.x} cy={0} r={120} fill={id === 'pos' ? '#dc2626' : id === 'neg' ? '#111827' : '#d4af37'} stroke="#e5e7eb" strokeWidth={25} />
              <text x={pads[i]!.x} y={230} fontSize={130} textAnchor="middle" fill="#fff">{id === 'pos' ? '+' : id === 'neg' ? '−' : id}</text>
            </g>
          ))}
        </>
      );
    }
    if (fp.bodyKind === 'to92') {
      return (
        <>
          {pads.map((p) => <line key={p.index} x1={p.x} y1={0} x2={p.x} y2={-200} stroke="#9ca3af" strokeWidth={50} />)}
          <path d="M0 -150h508v-80a254 220 0 0 0 -508 0z" fill="#18181b" />
        </>
      );
    }
    return (
      <>
        {pads.map((p) => <rect key={p.index} x={p.x - 55} y={p.y - 55} width={110} height={110} fill="#cbd5e1" />)}
        {box(fp.bodyKind === 'header' ? '#0e4f6e' : '#1f2024')}
        {fp.bodyKind === 'dip' && <circle cx={cx} cy={body.y0} r={90} fill="#3f3f46" />}
        {fp.bodyKind === 'dip' && <circle cx={120 + 90} cy={0} r={40} fill="#e5e7eb" />}
      </>
    );
  };

  const pinNames = (fp.bodyKind === 'dip' || fp.bodyKind === 'header') && part.type !== 'potentiometer' && part.type !== 'ground';
  return (
    <g data-part={part.label}>
      <g transform={`translate(${part.x} ${part.y}) rotate(${part.rotation})`}>
        {shape()}
        {pads.map((p) => <circle key={p.index} cx={p.x} cy={p.y} r={50} fill="#d1d5db" />)}
        {selected && (
          <rect x={Math.min(body.x0, 0) - 90} y={Math.min(body.y0, 0) - 90} width={Math.max(body.x1, last.x) - Math.min(body.x0, 0) + 180} height={Math.max(body.y1, 0) - Math.min(body.y0, 0) + 180} rx={90} fill="none" stroke="#06b6d4" strokeWidth={45} strokeDasharray="130 80" />
        )}
      </g>
      {pinNames &&
        pads.map((p, i) => {
          const inward = fp.bodyKind === 'dip' ? (p.x === 0 ? 190 : -190) : 0;
          const at = world(p.x + inward, p.y);
          return (
            <text key={i} x={at.x} y={at.y} fontSize={80} fill="#e2e8f0" textAnchor="middle" dominantBaseline="middle" transform={`rotate(-90 ${at.x} ${at.y})`}>
              {(pinIds[i] ?? '').slice(0, 5)}
            </text>
          );
        })}
      {burned && <path d={`M${center.x - 200} ${center.y - 200}l400 400m0 -400l-400 400`} stroke="#ef4444" strokeWidth={90} />}
      <text
        x={center.x}
        y={center.y + (fp.bodyKind === 'terminal' ? -540 : two ? 340 : 0)}
        fontSize={140}
        fontWeight={700}
        textAnchor="middle"
        dominantBaseline="middle"
        fill="#fff"
        stroke="#0f172a"
        strokeWidth={35}
        paintOrder="stroke"
      >
        {part.type === 'ground' ? '' : [part.label, valueText(part)].filter(Boolean).join(' · ')}
      </text>
    </g>
  );
});

/** A jumper drawn as a slightly arched insulated wire with a plug at each end. */
export function Jumper({ a, b, color, selected }: { a: Vec; b: Vec; color: string; selected: boolean }) {
  const lift = Math.min(700, 120 + Math.hypot(b.x - a.x, b.y - a.y) * 0.16);
  const d = `M${a.x} ${a.y}Q${(a.x + b.x) / 2} ${(a.y + b.y) / 2 - lift} ${b.x} ${b.y}`;
  return (
    <g fill="none" strokeLinecap="round">
      <path d={d} stroke="#000" strokeWidth={110} opacity={0.18} transform="translate(30 60)" />
      {selected && <path d={d} stroke="#06b6d4" strokeWidth={170} opacity={0.8} />}
      {/* dark edge keeps crossing and side-by-side jumpers apart */}
      <path d={d} stroke="#0f172a" strokeWidth={115} />
      <path d={d} stroke={color} strokeWidth={85} />
      <path d={d} stroke="#fff" strokeWidth={20} opacity={0.35} />
      {[a, b].map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={75} fill={color} stroke="#0f172a" strokeWidth={25} />)}
    </g>
  );
}
