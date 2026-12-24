/** LCD parts of the bench multimeter: seven-segment digits and the analog bar graph. */

/** Lit segments (a top, b/c right, d bottom, e/f left, g middle) of the characters the meter shows. */
const SEGMENTS: Record<string, string> = {
  '0': 'abcdef', '1': 'bc', '2': 'abdeg', '3': 'abcdg', '4': 'bcfg',
  '5': 'acdfg', '6': 'acdefg', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg',
  '-': 'g', O: 'abcdef', L: 'def', ' ': '',
};

const SHAPES: Record<string, string> = {
  a: '3,0 17,0 14,4 6,4',
  b: '18,1 18,15 14,13 14,5',
  c: '18,17 18,31 14,27 14,19',
  d: '6,28 14,28 17,32 3,32',
  e: '2,17 6,19 6,27 2,31',
  f: '2,1 6,5 6,13 2,15',
  g: '3,16 6,14 14,14 17,16 14,18 6,18',
};

export interface LcdCell {
  segments: string;
  /** A decimal point after this digit */
  dot: boolean;
}

export function lcdCells(text: string): LcdCell[] {
  const cells: LcdCell[] = [];
  for (const ch of text) {
    if (ch === '.') {
      const last = cells[cells.length - 1];
      if (last) last.dot = true;
    } else {
      cells.push({ segments: SEGMENTS[ch] ?? '', dot: false });
    }
  }
  return cells;
}

export function SevenSegment({ text }: { text: string }) {
  const cells = lcdCells(text);
  return (
    <svg role="img" aria-label={text} viewBox={`0 0 ${cells.length * 24} 33`} className="h-11 max-w-full" style={{ transform: 'skewX(-4deg)' }}>
      {cells.map((cell, i) => (
        <g key={i} transform={`translate(${i * 24} 0)`}>
          {Object.entries(SHAPES).map(([name, points]) => (
            <polygon key={name} points={points} fill="#1b2616" opacity={cell.segments.includes(name) ? 1 : 0.07} />
          ))}
          <rect x={19.5} y={28.5} width={3.5} height={3.5} fill="#1b2616" opacity={cell.dot ? 1 : 0.07} />
        </g>
      ))}
    </svg>
  );
}

/** Share of the range in use, 0…1 (full when overloaded). */
export function barFraction(value: number, fullScale: number, overload: boolean): number {
  if (overload) return 1;
  if (!Number.isFinite(value) || !(fullScale > 0)) return 0;
  return Math.min(1, Math.abs(value) / fullScale);
}

export function BarGraph({ fraction }: { fraction: number }) {
  const lit = Math.round(fraction * 40);
  return (
    <div aria-hidden className="flex h-1.5 gap-px">
      {Array.from({ length: 40 }, (_, i) => (
        <span key={i} className="flex-1 bg-[#1b2616]" style={{ opacity: i < lit ? 0.9 : 0.1 }} />
      ))}
    </div>
  );
}
