import { GRID_SIZE } from '../types.ts';
import type {
  CustomIcBrainMode,
  CustomIcDefinition,
  CustomIcPackageType,
  CustomIcPinDef,
  CustomIcPinSide,
} from './types.ts';

function snapGrid(val: number): number {
  return Math.round(val / GRID_SIZE) * GRID_SIZE;
}

function makeEvenGridHalfSpan(neededPixels: number, minHalf: number): number {
  const half = Math.max(minHalf, Math.ceil(neededPixels / 2));
  // Ensure body edge sits cleanly on multiples of GRID_SIZE (20px)
  return Math.ceil(half / GRID_SIZE) * GRID_SIZE;
}

export interface DraftPinInput {
  id?: string;
  label: string;
  domain: CustomIcPinDef['domain'];
  direction: CustomIcPinDef['direction'];
  side?: CustomIcPinSide;
}

export function sanitizePinId(raw: string, used: Set<string>, idx: number): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  let base = clean || `p${idx + 1}`;
  if (/^[0-9]/.test(base)) base = `p_${base}`;
  let cand = base;
  let n = 2;
  while (used.has(cand)) {
    cand = `${base}_${n++}`;
  }
  used.add(cand);
  return cand;
}

/**
 * Generates grid-aligned DIP, QFP, BGA, or Custom package geometry and pin coordinates.
 * Every pin coordinate is a strict multiple of GRID_SIZE (20px) for clean Manhattan wire snapping.
 */
export function buildPackageLayout(
  packageType: CustomIcPackageType,
  rawPins: DraftPinInput[],
): { width: number; height: number; pins: CustomIcPinDef[] } {
  const list = rawPins.length > 0
    ? rawPins
    : [
        { label: 'IN', domain: 'analog' as const, direction: 'in' as const },
        { label: 'OUT', domain: 'analog' as const, direction: 'out' as const },
      ];

  const usedIds = new Set<string>();
  const normalized = list.map((p, i) => ({
    id: p.id && !usedIds.has(p.id) ? (usedIds.add(p.id), p.id) : sanitizePinId(p.label, usedIds, i),
    label: (p.label || `P${i + 1}`).trim().slice(0, 10),
    domain: p.domain,
    direction: p.direction,
    pinNumber: i + 1,
    side: p.side,
  }));

  if (packageType === 'dip') {
    const leftCount = Math.ceil(normalized.length / 2);
    const rightCount = normalized.length - leftCount;
    const rows = Math.max(2, leftCount, rightCount);
    const pitch = GRID_SIZE;
    const halfH = makeEvenGridHalfSpan((rows - 1) * pitch + GRID_SIZE * 2, 40);
    const halfW = 60;
    const startY = snapGrid(-((rows - 1) * pitch) / 2);

    const pins: CustomIcPinDef[] = normalized.map((p, idx) => {
      if (idx < leftCount) {
        return {
          ...p,
          dx: -halfW,
          dy: startY + idx * pitch,
          side: 'left',
        };
      }
      // Classic counter-clockwise DIP numbering (bottom-right goes up)
      const rightIdx = idx - leftCount;
      const yPos = startY + (rows - 1 - rightIdx) * pitch;
      return {
        ...p,
        dx: halfW,
        dy: yPos,
        side: 'right',
      };
    });

    return { width: halfW * 2, height: halfH * 2, pins };
  }

  if (packageType === 'qfp' || packageType === 'bga') {
    const n = normalized.length;
    const perSide = Math.max(1, Math.ceil(n / 4));
    const span = Math.max(100, (perSide + 2) * GRID_SIZE);
    const half = makeEvenGridHalfSpan(span, 60);

    const sideSlots = (count: number): number[] => {
      if (count <= 0) return [];
      const start = snapGrid(-((count - 1) * GRID_SIZE) / 2);
      return Array.from({ length: count }, (_, i) => start + i * GRID_SIZE);
    };

    const sides: CustomIcPinSide[] = ['left', 'bottom', 'right', 'top'];
    const sideBuckets: Record<CustomIcPinSide, typeof normalized> = {
      left: [],
      bottom: [],
      right: [],
      top: [],
    };
    normalized.forEach((p, idx) => {
      const targetSide = sides[Math.min(3, Math.floor(idx / perSide))]!;
      sideBuckets[targetSide].push(p);
    });

    const pins: CustomIcPinDef[] = [];
    for (const s of sides) {
      const bucket = sideBuckets[s];
      const offsets = sideSlots(bucket.length);
      bucket.forEach((p, i) => {
        const off = offsets[i]!;
        if (s === 'left') pins.push({ ...p, dx: -half, dy: off, side: 'left' });
        else if (s === 'bottom') pins.push({ ...p, dx: off, dy: half, side: 'bottom' });
        else if (s === 'right') pins.push({ ...p, dx: half, dy: -off, side: 'right' });
        else pins.push({ ...p, dx: -off, dy: -half, side: 'top' });
      });
    }
    pins.sort((a, b) => a.pinNumber - b.pinNumber);
    return { width: half * 2, height: half * 2, pins };
  }

  // 'custom': honor user-chosen side ('left' | 'right' | 'top' | 'bottom') defaulting alternate L/R
  const buckets: Record<CustomIcPinSide, typeof normalized> = {
    left: [],
    right: [],
    top: [],
    bottom: [],
  };
  normalized.forEach((p, i) => {
    const s = p.side ?? (i % 2 === 0 ? 'left' : 'right');
    buckets[s].push(p);
  });

  const maxVert = Math.max(2, buckets.left.length, buckets.right.length);
  const maxHoriz = Math.max(2, buckets.top.length, buckets.bottom.length);
  const halfW = makeEvenGridHalfSpan((maxHoriz + 2) * GRID_SIZE, 60);
  const halfH = makeEvenGridHalfSpan((maxVert + 2) * GRID_SIZE, 40);

  const placeRow = (count: number) => {
    const start = snapGrid(-((count - 1) * GRID_SIZE) / 2);
    return Array.from({ length: count }, (_, i) => start + i * GRID_SIZE);
  };

  const pins: CustomIcPinDef[] = [];
  (['left', 'right', 'top', 'bottom'] as const).forEach((s) => {
    const bucket = buckets[s];
    const offs = placeRow(bucket.length);
    bucket.forEach((p, i) => {
      const off = offs[i]!;
      if (s === 'left') pins.push({ ...p, dx: -halfW, dy: off, side: 'left' });
      else if (s === 'right') pins.push({ ...p, dx: halfW, dy: off, side: 'right' });
      else if (s === 'top') pins.push({ ...p, dx: off, dy: -halfH, side: 'top' });
      else pins.push({ ...p, dx: off, dy: halfH, side: 'bottom' });
    });
  });
  pins.sort((a, b) => a.pinNumber - b.pinNumber);

  return { width: halfW * 2, height: halfH * 2, pins };
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function getBrainAccentColor(mode: CustomIcBrainMode): string {
  switch (mode) {
    case 'subcircuit':
      return '#00f0ff';
    case 'script':
      return '#10b981';
    case 'verilog':
      return '#a855f7';
    case 'spice':
      return '#f59e0b';
  }
}

/**
 * Generates a self-contained SVG symbol string for `.ic.json` export & safe gallery previews.
 */
export function buildCustomIcSvg(
  ic: Pick<CustomIcDefinition, 'shortName' | 'packageType' | 'width' | 'height' | 'pins' | 'brainMode' | 'accentColor'>,
): string {
  const accent = ic.accentColor ?? getBrainAccentColor(ic.brainMode);
  const pad = 28;
  const vbX = -ic.width / 2 - pad;
  const vbY = -ic.height / 2 - pad;
  const vbW = ic.width + pad * 2;
  const vbH = ic.height + pad * 2;
  const hw = ic.width / 2 - 12;
  const hh = ic.height / 2 - 10;

  const pinMarkup = ic.pins
    .map((p) => {
      const bx = p.dx <= -hw ? -hw : p.dx >= hw ? hw : p.dx;
      const by = p.dy <= -hh ? -hh : p.dy >= hh ? hh : p.dy;
      const tx = p.dx < -hw + 2 ? -hw + 5 : p.dx > hw - 2 ? hw - 5 : p.dx;
      const ty = p.dx < -hw + 2 || p.dx > hw - 2 ? p.dy + 3 : p.dy < 0 ? -hh + 11 : hh - 5;
      const anchor = p.dx < -hw + 2 ? 'start' : p.dx > hw - 2 ? 'end' : 'middle';
      return (
        `<line x1="${p.dx}" y1="${p.dy}" x2="${bx}" y2="${by}" stroke="#64748b" stroke-width="2"/>` +
        `<circle cx="${p.dx}" cy="${p.dy}" r="3" fill="#060911" stroke="${accent}" stroke-width="1.4"/>` +
        `<text x="${tx}" y="${ty}" fill="#cbd5e1" font-family="ui-monospace, monospace" font-size="8.5" text-anchor="${anchor}">${escapeXml(p.label)}</text>`
      );
    })
    .join('');

  const bgaBalls =
    ic.packageType === 'bga'
      ? [-12, 0, 12]
          .flatMap((x) =>
            [-12, 0, 12].map(
              (y) => `<circle cx="${x}" cy="${y + 8}" r="1.8" fill="${accent}" fill-opacity="0.45"/>`,
            ),
          )
          .join('')
      : '';

  const notch =
    ic.packageType === 'dip'
      ? `<path d="M -8 ${-hh} A 8 8 0 0 0 8 ${-hh}" fill="none" stroke="${accent}" stroke-width="1.5"/>`
      : `<circle cx="${-hw + 8}" cy="${-hh + 8}" r="2.2" fill="${accent}"/>`;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbX} ${vbY} ${vbW} ${vbH}" width="${vbW}" height="${vbH}">` +
    `<rect x="${-hw}" y="${-hh}" width="${hw * 2}" height="${hh * 2}" rx="6" fill="#090f1d" stroke="${accent}" stroke-width="2"/>` +
    notch +
    bgaBalls +
    pinMarkup +
    `<text x="0" y="${-hh + 15}" fill="${accent}" font-family="ui-monospace, monospace" font-size="9.5" font-weight="bold" text-anchor="middle">${escapeXml(ic.shortName)}</text>` +
    `<text x="0" y="${hh - 14}" fill="#94a3b8" font-family="ui-monospace, monospace" font-size="7.5" text-anchor="middle">${ic.brainMode.toUpperCase()}</text>` +
    `</svg>`
  );
}
