/** SVG drawing of boards, copper, solder and parts (all coordinates in bench units). */
import { memo } from 'react';
import { boardPads, boardRect, type Pad, padGroup } from './boards.ts';
import { parseFootprint, placedRects } from './footprints.ts';
import { padUnderPin } from './model.ts';
import { type BenchBoard, type BenchDoc, type BenchPart, pinKeyOf } from './types.ts';

const SUBSTRATE: Record<BenchBoard['kind'], string> = {
  perfboard: '#7c5a2e',
  stripboard: '#7c5a2e',
  breadboard: '#d6d3c4',
  pcb: '#14532d',
  adapter: '#1e3a8a',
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

export const BoardArt = memo(function BoardArt({ board }: { board: BenchBoard }) {
  const r = boardRect(board);
  const pads = boardPads(board);
  return (
    <g>
      <rect x={r.x0} y={r.y0} width={r.x1 - r.x0} height={r.y1 - r.y0} rx={80} fill={SUBSTRATE[board.kind]} stroke="#0f172a" strokeWidth={20} />
      <text x={r.x0} y={r.y0 - 60} fontSize={150} fill="#94a3b8">
        {board.name}
      </text>
      {copperLines(board, pads).map(([a, b]) => (
        <line
          key={`${a.id}-${b.id}`}
          x1={a.x}
          y1={a.y}
          x2={b.x}
          y2={b.y}
          stroke={board.kind === 'breadboard' ? '#a8a29e' : '#c2813f'}
          strokeWidth={board.kind === 'adapter' ? 40 : board.kind === 'stripboard' ? 190 : 60}
          opacity={0.8}
        />
      ))}
      {pads.map((p) =>
        p.shape === 'rect' ? (
          <rect key={p.id} x={p.x - p.w / 2} y={p.y - p.h / 2} width={p.w} height={p.h} fill="#d4a24c" />
        ) : (
          <g key={p.id}>
            <circle cx={p.x} cy={p.y} r={p.w * 0.42} fill={p.solderless ? '#57534e' : '#d4a24c'} />
            <circle cx={p.x} cy={p.y} r={p.w * 0.18} fill="#1c1917" />
          </g>
        ),
      )}
      {board.cuts.map((id) => {
        const p = pads.find((q) => q.id === id);
        return p ? (
          <path key={id} d={`M${p.x - 90} ${p.y - 90}l180 180m0 -180l-180 180`} stroke="#f8fafc" strokeWidth={45} />
        ) : null;
      })}
    </g>
  );
});

const BODY_FILL: Record<string, string> = {
  axial: '#c9a46b',
  radial: '#475569',
  chip: '#27272a',
  dip: '#18181b',
  soic: '#18181b',
  qfn: '#18181b',
  sot: '#18181b',
  to92: '#18181b',
  to220: '#18181b',
  header: '#111827',
  terminal: '#166534',
};

export type PinState = 'soldered' | 'cold' | 'inserted' | 'open' | 'air';

export function pinState(doc: BenchDoc, joints: Map<string, 'good' | 'cold'>, part: BenchPart, pin: number): PinState {
  const pad = padUnderPin(doc, part, pin);
  if (!pad) return 'air';
  if (pad.solderless) return 'inserted';
  const q = joints.get(pinKeyOf(part.id, pin));
  return q === 'good' ? 'soldered' : q === 'cold' ? 'cold' : 'open';
}

export function PartArt({
  doc,
  joints,
  part,
  selected,
  glow = 0,
  burned = false,
}: {
  doc: BenchDoc;
  joints: Map<string, 'good' | 'cold'>;
  part: BenchPart;
  selected: boolean;
  glow?: number;
  burned?: boolean;
}) {
  const fp = parseFootprint(part.footprintId);
  if (!fp) return null;
  const { body, pads } = placedRects(fp, part.x, part.y, part.rotation);
  const cx = (body.x0 + body.x1) / 2;
  const cy = (body.y0 + body.y1) / 2;
  const size = Math.max(60, Math.min(170, (body.x1 - body.x0) / 4));
  const color = typeof part.props.color === 'string' ? part.props.color : 'red';
  return (
    <g data-part={part.label}>
      {glow > 0.02 && <circle cx={cx} cy={cy} r={420} fill={color === 'white' ? '#f8fafc' : color === 'amber' ? '#f59e0b' : color} opacity={Math.min(0.6, glow * 0.6)} />}
      <rect
        x={body.x0}
        y={body.y0}
        width={body.x1 - body.x0}
        height={body.y1 - body.y0}
        rx={fp.bodyKind === 'radial' ? 250 : 30}
        fill={burned ? '#7f1d1d' : BODY_FILL[fp.bodyKind]}
        fillOpacity={0.85}
        stroke={selected ? '#22d3ee' : '#a1a1aa'}
        strokeWidth={selected ? 50 : 10}
      />
      {pads.map((r, i) => {
        const x = (r.x0 + r.x1) / 2;
        const y = (r.y0 + r.y1) / 2;
        const w = r.x1 - r.x0;
        const h = r.y1 - r.y0;
        const rad = Math.min(w, h) / 2;
        const state = pinState(doc, joints, part, i);
        return (
          <g key={i} data-pin={`${part.label}.${i + 1}`} data-state={state}>
            {state === 'soldered' || state === 'cold' ? (
              <>
                <circle cx={x} cy={y} r={rad * 1.15} fill={state === 'cold' ? '#78716c' : '#cbd5e1'} />
                <circle cx={x - rad * 0.3} cy={y - rad * 0.3} r={rad * 0.3} fill={state === 'cold' ? '#f97316' : '#ffffff'} />
              </>
            ) : (
              <>
                <rect x={r.x0} y={r.y0} width={w} height={h} rx={fp.pads[i]!.smd ? 0 : rad} fill={state === 'inserted' ? '#4ade80' : '#94a3b8'} fillOpacity={0.55} />
                {state !== 'inserted' && (
                  <circle cx={x} cy={y} r={rad * 0.9} fill="none" stroke={state === 'air' ? '#facc15' : '#ef4444'} strokeWidth={Math.max(8, rad * 0.35)} />
                )}
              </>
            )}
          </g>
        );
      })}
      <text x={cx} y={cy} fontSize={size} textAnchor="middle" dominantBaseline="middle" fill="#f8fafc" stroke="#000" strokeWidth={size / 8} paintOrder="stroke">
        {part.label}
      </text>
    </g>
  );
}
