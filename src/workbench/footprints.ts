import type { ComponentType } from '../engine/types.ts';
import { MIL, type Rect, type Rotation, rotateRect, rotateVec, translateRect } from './units.ts';

/**
 * Part footprints.
 *
 * Footprint ids are compact strings that fully describe the geometry (so a saved bench file never has to
 * embed geometry and a hostile file can't smuggle in giant shapes):
 *   AXIAL-400  RADIAL-100  0402 0603 0805 1206  SOT-23 SOT-23-5 SOT-23-6  TO-92 TO-220
 *   DIP-8 DIP-14 ...  SOIC-8 ...  SSOP-20  TSSOP-16  MSOP-8  QFN-16 ...  HDR-4  TERM-2
 *
 * Every footprint's ORIGIN is pin 1 (pad index 0): placing a part snaps pin 1 onto a hole/pad, and rotating a
 * part pivots about pin 1 so the part stays attached to the same hole while turning.
 */

export type PadShape = 'round' | 'rect';
export type BodyKind =
  | 'axial'
  | 'radial'
  | 'chip'
  | 'dip'
  | 'soic'
  | 'qfn'
  | 'sot'
  | 'to92'
  | 'to220'
  | 'header'
  | 'terminal';

export interface FootprintPad {
  index: number;
  /** Physical pin number, 1-based, as printed on the datasheet */
  label: string;
  /** Pad centre relative to the footprint origin (pin 1), bench units */
  x: number;
  y: number;
  /** Copper size, bench units (unrotated) */
  w: number;
  h: number;
  shape: PadShape;
  /** Surface-mount pads only land on PCB copper / adapter landings; through-hole leads need holes. */
  smd: boolean;
}

export interface Footprint {
  id: string;
  family: string;
  name: string;
  pinCount: number;
  smd: boolean;
  /** Smallest pad pitch (bench units) - drives solder-bridge adjacency */
  pitch: number;
  pads: FootprintPad[];
  /** Package body outline (courtyard), relative to origin */
  body: Rect;
  bodyKind: BodyKind;
  /** Rough package height in mm for the 3D view */
  heightMm: number;
}

export const MAX_FOOTPRINT_PINS = 200;

const cache = new Map<string, Footprint | null>();

function padRound(index: number, x: number, y: number, d: number): FootprintPad {
  return { index, label: String(index + 1), x, y, w: d, h: d, shape: 'round', smd: false };
}

function padSmd(index: number, x: number, y: number, w: number, h: number): FootprintPad {
  return { index, label: String(index + 1), x, y, w, h, shape: 'rect', smd: true };
}

function build(
  id: string,
  family: string,
  name: string,
  pads: FootprintPad[],
  body: Rect,
  bodyKind: BodyKind,
  heightMm: number,
): Footprint {
  let pitch = Number.POSITIVE_INFINITY;
  for (let i = 0; i < pads.length; i++) {
    for (let j = i + 1; j < pads.length; j++) {
      const a = pads[i]!;
      const b = pads[j]!;
      pitch = Math.min(pitch, Math.hypot(a.x - b.x, a.y - b.y));
    }
  }
  if (!Number.isFinite(pitch)) pitch = 254;
  return {
    id,
    family,
    name,
    pinCount: pads.length,
    smd: pads.every((p) => p.smd),
    pitch: Math.round(pitch),
    pads,
    body,
    bodyKind,
    heightMm,
  };
}

function dualRow(n: number, pitch: number, span: number, mk: (i: number, x: number, y: number) => FootprintPad): FootprintPad[] {
  const half = n / 2;
  const pads: FootprintPad[] = [];
  for (let i = 0; i < half; i++) pads.push(mk(i, 0, i * pitch));
  for (let j = 0; j < half; j++) {
    // counter-clockwise numbering: pin N/2+1 is bottom-right, pin N is top-right
    pads.push(mk(half + j, span, (half - 1 - j) * pitch));
  }
  return pads;
}

function makeDip(n: number): Footprint | null {
  if (!Number.isInteger(n) || n < 4 || n > MAX_FOOTPRINT_PINS || n % 2 !== 0) return null;
  const span = n > 24 ? 600 * MIL : 300 * MIL;
  const rowSpan = Math.round(span);
  const pads = dualRow(n, 254, rowSpan, (i, x, y) => ({ ...padRound(i, x, y, 160), shape: i === 0 ? 'rect' : 'round' }));
  const half = n / 2;
  return build(
    `DIP-${n}`,
    'DIP',
    `DIP-${n} (2.54 mm)`,
    pads,
    { x0: 120, y0: -127, x1: rowSpan - 120, y1: (half - 1) * 254 + 127 },
    'dip',
    3.3,
  );
}

function makeSmdDual(
  family: 'SOIC' | 'SSOP' | 'TSSOP' | 'MSOP',
  n: number,
  pitch: number,
  span: number,
  padW: number,
  padH: number,
  bodyW: number,
  heightMm: number,
): Footprint | null {
  if (!Number.isInteger(n) || n < 4 || n > MAX_FOOTPRINT_PINS || n % 2 !== 0) return null;
  const pads = dualRow(n, pitch, span, (i, x, y) => padSmd(i, x, y, padW, padH));
  const half = n / 2;
  const bx0 = Math.round((span - bodyW) / 2);
  return build(
    `${family}-${n}`,
    family,
    `${family}-${n} (${(pitch / 100).toFixed(2)} mm pitch)`,
    pads,
    { x0: bx0, y0: -Math.round(pitch / 2), x1: bx0 + bodyW, y1: (half - 1) * pitch + Math.round(pitch / 2) },
    'soic',
    heightMm,
  );
}

function makeQfn(n: number): Footprint | null {
  if (!Number.isInteger(n) || n < 8 || n > MAX_FOOTPRINT_PINS || n % 4 !== 0) return null;
  const k = n / 4;
  const p = 50;
  const e = Math.round(p * 1.5);
  const side = (k - 1) * p + 2 * e;
  const along = Math.round(p * 0.55);
  const long = 80;
  const raw: Array<{ x: number; y: number; w: number; h: number }> = [];
  for (let i = 0; i < k; i++) raw.push({ x: 0, y: e + i * p, w: long, h: along }); // left, top->bottom
  for (let i = 0; i < k; i++) raw.push({ x: e + i * p, y: side, w: along, h: long }); // bottom, left->right
  for (let i = 0; i < k; i++) raw.push({ x: side, y: side - e - i * p, w: long, h: along }); // right, bottom->top
  for (let i = 0; i < k; i++) raw.push({ x: side - e - i * p, y: 0, w: along, h: long }); // top, right->left
  const pads = raw.map((r, i) => padSmd(i, r.x, r.y - e, r.w, r.h));
  return build(
    `QFN-${n}`,
    'QFN',
    `QFN-${n} (0.5 mm pitch)`,
    pads,
    { x0: 20, y0: 20 - e, x1: side - 20, y1: side - 20 - e },
    'qfn',
    0.9,
  );
}

const CHIP_SIZES: Record<string, { span: number; padW: number; padH: number; bodyW: number; bodyH: number; h: number }> = {
  '0402': { span: 100, padW: 50, padH: 55, bodyW: 100, bodyH: 50, h: 0.35 },
  '0603': { span: 160, padW: 85, padH: 100, bodyW: 160, bodyH: 80, h: 0.45 },
  '0805': { span: 200, padW: 100, padH: 145, bodyW: 200, bodyH: 125, h: 0.6 },
  '1206': { span: 300, padW: 120, padH: 175, bodyW: 320, bodyH: 160, h: 0.7 },
};

function makeChip(code: string): Footprint | null {
  const c = CHIP_SIZES[code];
  if (!c) return null;
  const pads = [padSmd(0, 0, 0, c.padW, c.padH), padSmd(1, c.span, 0, c.padW, c.padH)];
  return build(
    code,
    'CHIP',
    `${code} chip`,
    pads,
    { x0: Math.round((c.span - c.bodyW) / 2), y0: -Math.round(c.bodyH / 2), x1: Math.round((c.span + c.bodyW) / 2), y1: Math.round(c.bodyH / 2) },
    'chip',
    c.h,
  );
}

function makeSot23(pins: 3 | 5 | 6): Footprint {
  const pitch = 95;
  const rows = 240;
  const w = 60;
  const h = 100;
  const pads: FootprintPad[] = [];
  if (pins === 3) {
    pads.push(padSmd(0, 0, 0, w, h), padSmd(1, 2 * pitch, 0, w, h), padSmd(2, pitch, -rows, w, h));
  } else {
    const bottom = 3;
    for (let i = 0; i < bottom; i++) pads.push(padSmd(i, i * pitch, 0, w, h));
    const topCount = pins - bottom;
    // pin 4 is top-right, then moving left
    const topXs = pins === 5 ? [2 * pitch, 0] : [2 * pitch, pitch, 0];
    for (let j = 0; j < topCount; j++) pads.push(padSmd(bottom + j, topXs[j]!, -rows, w, h));
  }
  return build(
    pins === 3 ? 'SOT-23' : `SOT-23-${pins}`,
    'SOT-23',
    pins === 3 ? 'SOT-23' : `SOT-23-${pins}`,
    pads,
    { x0: 10, y0: -rows + 50, x1: 2 * pitch - 10, y1: -50 },
    'sot',
    1.1,
  );
}

function makeAxial(milSpan: number): Footprint | null {
  if (!Number.isInteger(milSpan) || milSpan < 100 || milSpan > 1200 || milSpan % 100 !== 0) return null;
  const span = Math.round(milSpan * MIL);
  const pads = [padRound(0, 0, 0, 180), padRound(1, span, 0, 180)];
  return build(
    `AXIAL-${milSpan}`,
    'AXIAL',
    `Axial ${milSpan} mil`,
    pads,
    { x0: Math.round(span * 0.2), y0: -125, x1: Math.round(span * 0.8), y1: 125 },
    'axial',
    2.5,
  );
}

function makeRadial(milSpan: number): Footprint | null {
  if (!Number.isInteger(milSpan) || milSpan < 100 || milSpan > 800 || milSpan % 100 !== 0) return null;
  const span = Math.round(milSpan * MIL);
  const pads = [padRound(0, 0, 0, 170), padRound(1, span, 0, 170)];
  const cx = Math.round(span / 2);
  return build(
    `RADIAL-${milSpan}`,
    'RADIAL',
    `Radial ${milSpan} mil`,
    pads,
    { x0: cx - 250, y0: -250, x1: cx + 250, y1: 250 },
    'radial',
    milSpan >= 200 ? 11 : 5.5,
  );
}

function makeTo92(): Footprint {
  const pads = [padRound(0, 0, 0, 160), padRound(1, 254, 0, 160), padRound(2, 508, 0, 160)];
  return build('TO-92', 'TO', 'TO-92 (kinked 2.54 mm)', pads, { x0: 0, y0: -430, x1: 508, y1: -100 }, 'to92', 4.5);
}

function makeTo220(): Footprint {
  const pads = [padRound(0, 0, 0, 200), padRound(1, 254, 0, 200), padRound(2, 508, 0, 200)];
  return build('TO-220', 'TO', 'TO-220', pads, { x0: -250, y0: -1500, x1: 760, y1: -250 }, 'to220', 9);
}

function makeHeader(n: number): Footprint | null {
  if (!Number.isInteger(n) || n < 1 || n > MAX_FOOTPRINT_PINS) return null;
  const pads = Array.from({ length: n }, (_, i) => padRound(i, i * 254, 0, 170));
  return build(`HDR-${n}`, 'HDR', `Header 1x${n} (2.54 mm)`, pads, { x0: -127, y0: -127, x1: (n - 1) * 254 + 127, y1: 127 }, 'header', 8.5);
}

function makeTerminal(n: number): Footprint | null {
  if (!Number.isInteger(n) || n < 1 || n > 8) return null;
  const pads = Array.from({ length: n }, (_, i) => padRound(i, i * 508, 0, 240));
  return build(`TERM-${n}`, 'TERM', `Terminal ${n}-way (5.08 mm)`, pads, { x0: -254, y0: -300, x1: (n - 1) * 508 + 254, y1: 500 }, 'terminal', 10);
}

/** Parses a footprint id; returns null for anything that is not a known, in-range footprint. */
export function parseFootprint(rawId: string): Footprint | null {
  if (typeof rawId !== 'string' || rawId.length === 0 || rawId.length > 16) return null;
  if (cache.has(rawId)) return cache.get(rawId) ?? null;
  const fp = parseUncached(rawId);
  cache.set(rawId, fp);
  return fp;
}

function parseUncached(id: string): Footprint | null {
  if (CHIP_SIZES[id]) return makeChip(id);
  let m = /^(DIP|SOIC|SSOP|TSSOP|MSOP|QFN|HDR|TERM|AXIAL|RADIAL)-(\d{1,4})$/.exec(id);
  if (m) {
    const n = Number(m[2]);
    switch (m[1]) {
      case 'DIP':
        return makeDip(n);
      case 'SOIC':
        return makeSmdDual('SOIC', n, 127, 540, 150, 60, 390, 1.6);
      case 'SSOP':
        return makeSmdDual('SSOP', n, 65, 700, 150, 40, 530, 1.7);
      case 'TSSOP':
        return makeSmdDual('TSSOP', n, 65, 580, 150, 40, 440, 1.1);
      case 'MSOP':
        return makeSmdDual('MSOP', n, 65, 400, 100, 40, 300, 1.1);
      case 'QFN':
        return makeQfn(n);
      case 'HDR':
        return makeHeader(n);
      case 'TERM':
        return makeTerminal(n);
      case 'AXIAL':
        return makeAxial(n);
      case 'RADIAL':
        return makeRadial(n);
    }
  }
  m = /^SOT-23(?:-(5|6))?$/.exec(id);
  if (m) return makeSot23(m[1] ? (Number(m[1]) as 5 | 6) : 3);
  if (id === 'TO-92') return makeTo92();
  if (id === 'TO-220') return makeTo220();
  return null;
}

export function isValidFootprintId(id: unknown): id is string {
  return typeof id === 'string' && parseFootprint(id) !== null;
}

// ---------------------------------------------------------------------------------------------
// Library / defaults
// ---------------------------------------------------------------------------------------------

const DUAL_SIZES: Record<string, number[]> = {
  SOIC: [8, 14, 16, 18, 20, 24, 28],
  SSOP: [8, 14, 16, 20, 24, 28, 30],
  TSSOP: [8, 14, 16, 20, 24, 28],
  MSOP: [8, 10],
  QFN: [16, 20, 24, 28, 32, 40, 48],
};

/** Footprints that can host a part with `pinCount` electrical pins (>= pins, not absurdly larger). */
export function listFootprintsFor(pinCount: number): string[] {
  const n = Math.max(1, Math.floor(pinCount));
  const out: string[] = [];
  const add = (id: string) => {
    const fp = parseFootprint(id);
    if (fp && fp.pinCount >= n && !out.includes(id)) out.push(id);
  };
  if (n <= 2) {
    ['AXIAL-300', 'AXIAL-400', 'AXIAL-500', 'RADIAL-100', 'RADIAL-200', '0402', '0603', '0805', '1206'].forEach(add);
  }
  if (n <= 3) {
    ['TO-92', 'TO-220', 'SOT-23'].forEach(add);
  }
  if (n <= 6) {
    ['SOT-23-5', 'SOT-23-6'].forEach(add);
  }
  const maxExtra = Math.max(5, n); // 3-pin op-amps must still be offered DIP-8 / SOIC-8
  for (let m = 4; m <= MAX_FOOTPRINT_PINS; m += 2) {
    if (m >= n && m <= n + maxExtra && (n > 3 || m >= 6)) add(`DIP-${m}`);
  }
  for (const [fam, sizes] of Object.entries(DUAL_SIZES)) {
    for (const m of sizes) if (m >= n && m <= n + maxExtra && n > 2) add(`${fam}-${m}`);
  }
  if (n >= 1) {
    add(`HDR-${Math.max(n, 1)}`);
    if (n <= 8) add(`TERM-${n}`);
  }
  return out;
}

const THREE_PIN_DISCRETE = new Set<ComponentType>([
  'npn_bjt',
  'pnp_bjt',
  'darlington_npn',
  'nmos',
  'pmos',
  'nmos_depletion',
  'jfet_n',
  'igbt',
  'scr',
  'triac',
  'ldo_reg',
]);

const TERMINAL_TYPES = new Set<ComponentType>([
  'battery',
  'dc_source',
  'func_gen',
  'current_source',
  'solar_cell',
  'dc_motor',
  'solenoid',
  'ground',
]);

export function normalizePackageName(raw: string): string | null {
  const s = raw.toUpperCase().replace(/\s+/g, '');
  let m = /^(?:P?DIP|CDIP)-?(\d+)/.exec(s);
  if (m) return `DIP-${m[1]}`;
  m = /^(?:SOIC|SO)-?(\d+)/.exec(s);
  if (m) return `SOIC-${m[1]}`;
  m = /^(SSOP|TSSOP|MSOP)-?(\d+)/.exec(s);
  if (m) return `${m[1]}-${m[2]}`;
  m = /^VSSOP-?(\d+)/.exec(s);
  if (m) return `MSOP-${m[1]}`;
  m = /^(?:QFN|VQFN|DFN)-?(\d+)/.exec(s);
  if (m) return `QFN-${m[1]}`;
  m = /^SOT-?23-?(\d)?$/.exec(s);
  if (m) return m[1] ? `SOT-23-${m[1]}` : 'SOT-23';
  m = /^SOT-?23-?(\d)/.exec(s);
  if (m) return `SOT-23-${m[1]}`;
  if (s.startsWith('TO-92')) return 'TO-92';
  if (/^TO-?(220|247|263|3P)/.test(s)) return 'TO-220';
  if (s.startsWith('DO-41')) return 'AXIAL-400';
  if (s.startsWith('DO-35')) return 'AXIAL-300';
  if (s.startsWith('SOD-123')) return '1206';
  if (CHIP_SIZES[s]) return s;
  if (s === 'RADIAL' || s.startsWith('RADIAL')) return 'RADIAL-100';
  m = /^(?:SIP|HDR|HEADER)-?(\d+)/.exec(s);
  if (m) return `HDR-${m[1]}`;
  return null;
}

export interface DefaultFootprintInput {
  type: ComponentType;
  pinCount: number;
  packageName?: string;
}

/** Chooses a sensible footprint for a part (catalog package name first, then by archetype). */
export function defaultFootprintId({ type, pinCount, packageName }: DefaultFootprintInput): string {
  if (packageName) {
    const norm = normalizePackageName(packageName);
    if (norm) {
      const fp = parseFootprint(norm);
      if (fp && fp.pinCount >= pinCount) return norm;
    }
  }
  if (type === 'ground') return 'TERM-1';
  if (TERMINAL_TYPES.has(type) && pinCount <= 8) return `TERM-${Math.max(1, pinCount)}`;
  if (pinCount <= 1) return 'TERM-1';
  if (pinCount === 2) {
    if (type === 'capacitor' || type === 'led' || type === 'photodiode') return 'RADIAL-100';
    return 'AXIAL-400';
  }
  if (pinCount === 3) {
    if (type === 'potentiometer') return 'HDR-3';
    if (type === 'opamp' || type === 'comparator') return 'DIP-8';
    if (THREE_PIN_DISCRETE.has(type)) return type === 'ldo_reg' ? 'TO-220' : 'TO-92';
    return 'HDR-3';
  }
  const even = pinCount + (pinCount % 2);
  if (even <= MAX_FOOTPRINT_PINS) return `DIP-${Math.max(4, even)}`;
  return `HDR-${Math.min(pinCount, MAX_FOOTPRINT_PINS)}`;
}

// ---------------------------------------------------------------------------------------------
// Pin mapping (electrical pin id <-> physical pad)
// ---------------------------------------------------------------------------------------------

type PinMapKey = string;

/** Real-world pinouts keyed `${type}|${family}`; `null` = pad has no electrical function in our model. */
const PIN_MAPS: Record<PinMapKey, Array<string | null>> = {
  'timer_555|DIP': ['gnd', 'trig', 'out', 'reset', 'ctrl', 'thres', 'disch', 'vcc'],
  'timer_555|SOIC': ['gnd', 'trig', 'out', 'reset', 'ctrl', 'thres', 'disch', 'vcc'],
  'timer_555|MSOP': ['gnd', 'trig', 'out', 'reset', 'ctrl', 'thres', 'disch', 'vcc'],
  'opamp|DIP': ['out', 'inn', 'inp', null, null, null, null, null],
  'opamp|SOIC': ['out', 'inn', 'inp', null, null, null, null, null],
  'opamp|MSOP': ['out', 'inn', 'inp', null, null, null, null, null],
  'comparator|DIP': ['out', 'inn', 'inp', null, null, null, null, null],
  'comparator|SOIC': ['out', 'inn', 'inp', null, null, null, null, null],
  'npn_bjt|TO': ['e', 'b', 'c'],
  'pnp_bjt|TO': ['e', 'b', 'c'],
  'nmos|TO': ['s', 'g', 'd'],
  'pmos|TO': ['s', 'g', 'd'],
};

const SOT23_MAPS: Record<string, Array<string | null>> = {
  npn_bjt: ['b', 'e', 'c'],
  pnp_bjt: ['b', 'e', 'c'],
  nmos: ['g', 's', 'd'],
  pmos: ['g', 's', 'd'],
};

const TO220_MAPS: Record<string, Array<string | null>> = {
  npn_bjt: ['b', 'c', 'e'],
  pnp_bjt: ['b', 'c', 'e'],
  nmos: ['g', 'd', 's'],
  pmos: ['g', 'd', 's'],
};

export interface ResolvedFootprint {
  footprint: Footprint;
  /** pinIds[padIndex] = electrical pin id of the component, or null if the pad is not connected inside the part */
  pinIds: Array<string | null>;
}

export interface ResolveContext {
  type: ComponentType;
}

export function resolvePartFootprint(
  footprintId: string,
  defPinIds: string[],
  ctx: ResolveContext,
): ResolvedFootprint | { error: string } {
  const footprint = parseFootprint(footprintId);
  if (!footprint) return { error: `Unknown footprint '${footprintId}'` };
  // Boards saved before all their ground pins existed keep their smaller footprint: the extra grounds are the
  // same copper as `gnd`, so they can go without a pad.
  if (ctx.type === 'mcu_rp2040' && footprint.pinCount < defPinIds.length) {
    const needed = defPinIds.filter((id) => !/^gnd[4-8]$/.test(id));
    if (needed.length <= footprint.pinCount) defPinIds = needed;
  }
  if (footprint.pinCount < defPinIds.length) {
    return { error: `${footprint.id} has ${footprint.pinCount} pads but the part needs ${defPinIds.length}` };
  }
  let map: Array<string | null> | undefined;
  const key = `${ctx.type}|${footprint.family}`;
  if (footprint.family === 'SOT-23') {
    map = footprint.pinCount === 5 && (ctx.type === 'opamp' || ctx.type === 'comparator')
      ? ['out', null, 'inp', 'inn', null]
      : footprint.pinCount === 3
        ? SOT23_MAPS[ctx.type]
        : undefined;
  } else if (footprint.family === 'TO' && footprint.id === 'TO-220') {
    map = TO220_MAPS[ctx.type];
  } else {
    map = PIN_MAPS[key];
  }
  if (map && map.length > 0) {
    const ids = new Set(defPinIds);
    const named = map.filter((x): x is string => x !== null);
    if (named.every((n) => ids.has(n)) && named.length === defPinIds.length) {
      const padded: Array<string | null> = [];
      for (let i = 0; i < footprint.pinCount; i++) padded.push(map[i] ?? null);
      return { footprint, pinIds: padded };
    }
  }
  const pinIds: Array<string | null> = [];
  for (let i = 0; i < footprint.pinCount; i++) pinIds.push(defPinIds[i] ?? null);
  return { footprint, pinIds };
}

// ---------------------------------------------------------------------------------------------
// Placed geometry helpers
// ---------------------------------------------------------------------------------------------

export function padRect(pad: FootprintPad): Rect {
  return { x0: pad.x - pad.w / 2, y0: pad.y - pad.h / 2, x1: pad.x + pad.w / 2, y1: pad.y + pad.h / 2 };
}

/** World position of a footprint pad for a placement (origin = pin 1 position, rotated about pin 1). */
export function padWorld(fp: Footprint, padIndex: number, x: number, y: number, rotation: Rotation): { x: number; y: number } | null {
  const pad = fp.pads[padIndex];
  if (!pad) return null;
  const r = rotateVec(pad.x, pad.y, rotation);
  return { x: x + r.x, y: y + r.y };
}

/** All collision rectangles of a placed footprint: body outline plus each pad (world coordinates). */
export function placedRects(fp: Footprint, x: number, y: number, rotation: Rotation): { body: Rect; pads: Rect[] } {
  const body = translateRect(rotateRect(fp.body, rotation), x, y);
  const pads = fp.pads.map((p) => translateRect(rotateRect(padRect(p), rotation), x, y));
  return { body, pads };
}

export function placedBounds(fp: Footprint, x: number, y: number, rotation: Rotation): Rect {
  const { body, pads } = placedRects(fp, x, y, rotation);
  let r = { ...body };
  for (const p of pads) {
    r = { x0: Math.min(r.x0, p.x0), y0: Math.min(r.y0, p.y0), x1: Math.max(r.x1, p.x1), y1: Math.max(r.y1, p.y1) };
  }
  return r;
}
