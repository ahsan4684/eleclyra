import { parseFootprint, type PadShape } from './footprints.ts';
import { type BenchBoard, type BoardKind, padKeyOf } from './types.ts';
import { PITCH_254, type Rect, rectContains } from './units.ts';

/** Maximum board dimensions (validated on import as well). */
export const MAX_BOARD_COLS = 80;
export const MAX_BOARD_ROWS = 60;

export type PadKind = 'hole' | 'rail' | 'land' | 'breakout' | 'pcb';

export interface Pad {
  /** `boardId:padId` */
  key: string;
  boardId: string;
  id: string;
  /** World position (bench units) */
  x: number;
  y: number;
  w: number;
  h: number;
  shape: PadShape;
  kind: PadKind;
  /** Through-hole leads can land here */
  th: boolean;
  /** Surface-mount pads can land here */
  smd: boolean;
  /** Solderless contact (breadboard): pins connect on insertion, no solder required */
  solderless: boolean;
  /** Local copper pitch used for solder-bridge adjacency */
  pitch: number;
  label: string;
}

export const BRIDGE_MAX_GAP = 80; // 0.8 mm of free space between copper edges is bridgeable with a blob of solder

// Breadboard geometry (hole rows relative to board.y)
const BB_RAIL_Y = { t0: -762, t1: -508 };
const BB_RAVINE = 762; // 7.62 mm between hole row e and f so a 0.3" DIP straddles it
const bbRowY = (r: number): number => (r < 5 ? r * PITCH_254 : 4 * PITCH_254 + BB_RAVINE + (r - 5) * PITCH_254);
const BB_LAST_ROW_Y = bbRowY(9);
const BB_RAIL_Y_BOTTOM = { b0: BB_LAST_ROW_Y + 508, b1: BB_LAST_ROW_Y + 762 };

export function clampInt(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

export interface NewBoardSpec {
  kind: BoardKind;
  name?: string;
  cols?: number;
  rows?: number;
  strips?: 'h' | 'v';
  adapterFor?: string;
}

export const DEFAULT_BOARD_SIZES: Record<BoardKind, { cols: number; rows: number }> = {
  perfboard: { cols: 24, rows: 16 },
  stripboard: { cols: 24, rows: 16 },
  breadboard: { cols: 30, rows: 10 },
  pcb: { cols: 36, rows: 22 },
  adapter: { cols: 0, rows: 0 },
};

export const BOARD_LABELS: Record<BoardKind, string> = {
  perfboard: 'Perfboard',
  stripboard: 'Stripboard',
  breadboard: 'Solderless breadboard',
  pcb: 'Bare PCB',
  adapter: 'SMD adapter',
};

export function createBoard(id: string, spec: NewBoardSpec, x: number, y: number): BenchBoard | { error: string } {
  const def = DEFAULT_BOARD_SIZES[spec.kind];
  if (spec.kind === 'adapter') {
    const fp = spec.adapterFor ? parseFootprint(spec.adapterFor) : null;
    if (!fp || !fp.smd || fp.pinCount < 3) return { error: 'Adapter boards need a surface-mount footprint (e.g. SOIC-8, QFN-16)' };
    return {
      id,
      kind: 'adapter',
      name: spec.name ?? `${fp.id} adapter`,
      x,
      y,
      cols: 0,
      rows: 0,
      strips: 'h',
      cuts: [],
      extraPads: [],
      adapterFor: fp.id,
    };
  }
  return {
    id,
    kind: spec.kind,
    name: spec.name ?? BOARD_LABELS[spec.kind],
    x,
    y,
    cols: clampInt(spec.cols ?? def.cols, 3, MAX_BOARD_COLS),
    rows: spec.kind === 'breadboard' ? 10 : clampInt(spec.rows ?? def.rows, 3, MAX_BOARD_ROWS),
    strips: spec.strips ?? 'h',
    cuts: [],
    extraPads: [],
  };
}

// ---------------------------------------------------------------------------------------------
// Adapter geometry
// ---------------------------------------------------------------------------------------------

interface AdapterLayout {
  rowSpan: number;
  leftCount: number;
  rightCount: number;
  /** World position of landing pin 1 relative to board origin */
  landX: number;
  landY: number;
  rect: Rect; // board-local
}

const adapterCache = new Map<string, AdapterLayout>();

function adapterLayout(fpId: string): AdapterLayout | null {
  const hit = adapterCache.get(fpId);
  if (hit) return hit;
  const fp = parseFootprint(fpId);
  if (!fp) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of fp.pads) {
    x0 = Math.min(x0, p.x - p.w / 2);
    x1 = Math.max(x1, p.x + p.w / 2);
    y0 = Math.min(y0, p.y - p.h / 2);
    y1 = Math.max(y1, p.y + p.h / 2);
  }
  const landW = x1 - x0;
  const landH = y1 - y0;
  const rowSpan = Math.max(4 * PITCH_254, Math.ceil((landW + 600) / PITCH_254) * PITCH_254);
  const leftCount = Math.ceil(fp.pinCount / 2);
  const rightCount = fp.pinCount - leftCount;
  const holesH = (leftCount - 1) * PITCH_254;
  const colH = Math.max(holesH, Math.ceil((landH + 400) / PITCH_254) * PITCH_254);
  const landX = Math.round(rowSpan / 2 - (x0 + x1) / 2);
  const landY = Math.round(colH / 2 - (y0 + y1) / 2);
  const layout: AdapterLayout = {
    rowSpan,
    leftCount,
    rightCount,
    landX,
    landY,
    rect: { x0: -PITCH_254, y0: -PITCH_254, x1: rowSpan + PITCH_254, y1: colH + PITCH_254 },
  };
  adapterCache.set(fpId, layout);
  return layout;
}

/** World position of an adapter's landing pin 1 (where the chip's origin should go). */
export function adapterLandingOrigin(board: BenchBoard): { x: number; y: number } | null {
  if (board.kind !== 'adapter' || !board.adapterFor) return null;
  const lay = adapterLayout(board.adapterFor);
  return lay ? { x: board.x + lay.landX, y: board.y + lay.landY } : null;
}

function adapterPads(board: BenchBoard): Pad[] {
  if (!board.adapterFor) return [];
  const fp = parseFootprint(board.adapterFor);
  const lay = adapterLayout(board.adapterFor);
  if (!fp || !lay) return [];
  const pads: Pad[] = [];
  for (const p of fp.pads) {
    const id = `L${p.index + 1}`;
    pads.push({
      key: padKeyOf(board.id, id),
      boardId: board.id,
      id,
      x: board.x + lay.landX + p.x,
      y: board.y + lay.landY + p.y,
      w: p.w,
      h: p.h,
      shape: 'rect',
      kind: 'land',
      th: false,
      smd: true,
      solderless: false,
      pitch: fp.pitch,
      label: `${p.index + 1}`,
    });
  }
  for (let i = 0; i < fp.pinCount; i++) {
    const hp = adapterHolePos(lay, i);
    const id = `H${i + 1}`;
    pads.push({
      key: padKeyOf(board.id, id),
      boardId: board.id,
      id,
      x: board.x + hp.x,
      y: board.y + hp.y,
      w: 200,
      h: 200,
      shape: 'round',
      kind: 'breakout',
      th: true,
      smd: false,
      solderless: false,
      pitch: PITCH_254,
      label: `${i + 1}`,
    });
  }
  return pads;
}

function adapterHolePos(lay: AdapterLayout, i: number): { x: number; y: number } {
  if (i < lay.leftCount) return { x: 0, y: i * PITCH_254 };
  const j = i - lay.leftCount;
  return { x: lay.rowSpan, y: (lay.rightCount - 1 - j) * PITCH_254 };
}

// ---------------------------------------------------------------------------------------------
// Rectangles
// ---------------------------------------------------------------------------------------------

export function boardRect(board: BenchBoard): Rect {
  switch (board.kind) {
    case 'perfboard':
    case 'stripboard':
      return {
        x0: board.x - PITCH_254,
        y0: board.y - PITCH_254,
        x1: board.x + board.cols * PITCH_254,
        y1: board.y + board.rows * PITCH_254,
      };
    case 'breadboard':
      return {
        x0: board.x - PITCH_254,
        y0: board.y + BB_RAIL_Y.t0 - PITCH_254,
        x1: board.x + board.cols * PITCH_254,
        y1: board.y + BB_RAIL_Y_BOTTOM.b1 + PITCH_254,
      };
    case 'pcb':
      return { x0: board.x, y0: board.y, x1: board.x + board.cols * PITCH_254, y1: board.y + board.rows * PITCH_254 };
    case 'adapter': {
      const lay = board.adapterFor ? adapterLayout(board.adapterFor) : null;
      if (!lay) return { x0: board.x, y0: board.y, x1: board.x + 1, y1: board.y + 1 };
      return {
        x0: board.x + lay.rect.x0,
        y0: board.y + lay.rect.y0,
        x1: board.x + lay.rect.x1,
        y1: board.y + lay.rect.y1,
      };
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Pads
// ---------------------------------------------------------------------------------------------

const GRID_ID = /^c(\d{1,3})r(\d{1,3})$/;
const BB_RAIL_ID = /^([tb])([01])c(\d{1,3})$/;
const PCB_ID = /^p(-?\d{1,7})_(-?\d{1,7})$/;
const ADAPTER_ID = /^([LH])(\d{1,3})$/;

export function gridPadId(col: number, row: number): string {
  return `c${col}r${row}`;
}

export function pcbPadId(lx: number, ly: number): string {
  return `p${lx}_${ly}`;
}

export function snapPcbCoord(v: number): number {
  return Math.round(v / 5) * 5 + 0;
}

function gridPad(board: BenchBoard, col: number, row: number): Pad {
  const id = gridPadId(col, row);
  const stripboard = board.kind === 'stripboard';
  const breadboard = board.kind === 'breadboard';
  const y = breadboard ? board.y + bbRowY(row) : board.y + row * PITCH_254;
  const d = breadboard ? 130 : 200;
  return {
    key: padKeyOf(board.id, id),
    boardId: board.id,
    id,
    x: board.x + col * PITCH_254,
    y,
    w: d,
    h: stripboard && board.strips === 'h' ? 200 : d,
    shape: 'round',
    kind: 'hole',
    th: true,
    smd: false,
    solderless: breadboard,
    pitch: PITCH_254,
    label: breadboard ? `${String.fromCharCode(97 + row)}${col + 1}` : `${col + 1},${row + 1}`,
  };
}

function railPad(board: BenchBoard, side: 't' | 'b', line: 0 | 1, col: number): Pad {
  const id = `${side}${line}c${col}`;
  const y = side === 't' ? BB_RAIL_Y[line === 0 ? 't0' : 't1'] : BB_RAIL_Y_BOTTOM[line === 0 ? 'b0' : 'b1'];
  return {
    key: padKeyOf(board.id, id),
    boardId: board.id,
    id,
    x: board.x + col * PITCH_254,
    y: board.y + y,
    w: 130,
    h: 130,
    shape: 'round',
    kind: 'rail',
    th: true,
    smd: false,
    solderless: true,
    pitch: PITCH_254,
    label: `${side === 't' ? 'top' : 'bot'} rail ${line === 0 ? '+' : '-'}`,
  };
}

function pcbPad(board: BenchBoard, lx: number, ly: number): Pad {
  const id = pcbPadId(lx, ly);
  return {
    key: padKeyOf(board.id, id),
    boardId: board.id,
    id,
    x: board.x + lx,
    y: board.y + ly,
    w: 160,
    h: 160,
    shape: 'round',
    kind: 'pcb',
    th: true,
    smd: true,
    solderless: false,
    pitch: 127,
    label: `pad`,
  };
}

/** Resolves a pad id to a pad (grid/adapter pads are validated against the board, pcb pads are positional). */
export function boardPad(board: BenchBoard, padId: string): Pad | null {
  let m: RegExpExecArray | null;
  if (board.kind === 'perfboard' || board.kind === 'stripboard') {
    m = GRID_ID.exec(padId);
    if (!m) return null;
    const c = Number(m[1]);
    const r = Number(m[2]);
    return c < board.cols && r < board.rows ? gridPad(board, c, r) : null;
  }
  if (board.kind === 'breadboard') {
    m = GRID_ID.exec(padId);
    if (m) {
      const c = Number(m[1]);
      const r = Number(m[2]);
      return c < board.cols && r < 10 ? gridPad(board, c, r) : null;
    }
    m = BB_RAIL_ID.exec(padId);
    if (m) {
      const c = Number(m[3]);
      return c < board.cols ? railPad(board, m[1] as 't' | 'b', Number(m[2]) as 0 | 1, c) : null;
    }
    return null;
  }
  if (board.kind === 'pcb') {
    m = PCB_ID.exec(padId);
    if (!m) return null;
    const lx = Number(m[1]);
    const ly = Number(m[2]);
    return lx >= 0 && ly >= 0 && lx <= board.cols * PITCH_254 && ly <= board.rows * PITCH_254 ? pcbPad(board, lx, ly) : null;
  }
  if (board.kind === 'adapter') {
    m = ADAPTER_ID.exec(padId);
    if (!m) return null;
    const fp = board.adapterFor ? parseFootprint(board.adapterFor) : null;
    if (!fp) return null;
    const idx = Number(m[2]);
    if (idx < 1 || idx > fp.pinCount) return null;
    return adapterPads(board).find((p) => p.id === padId) ?? null;
  }
  return null;
}

/** Every pad that physically exists on a board (PCB: only the user-placed pads - lands under pins are added by the doc layer). */
export function boardPads(board: BenchBoard): Pad[] {
  const out: Pad[] = [];
  if (board.kind === 'perfboard' || board.kind === 'stripboard') {
    for (let r = 0; r < board.rows; r++) for (let c = 0; c < board.cols; c++) out.push(gridPad(board, c, r));
  } else if (board.kind === 'breadboard') {
    for (let r = 0; r < 10; r++) for (let c = 0; c < board.cols; c++) out.push(gridPad(board, c, r));
    for (let c = 0; c < board.cols; c++) {
      out.push(railPad(board, 't', 0, c), railPad(board, 't', 1, c), railPad(board, 'b', 0, c), railPad(board, 'b', 1, c));
    }
  } else if (board.kind === 'adapter') {
    out.push(...adapterPads(board));
  } else {
    for (const p of board.extraPads) out.push(pcbPad(board, snapPcbCoord(p.x), snapPcbCoord(p.y)));
  }
  return out;
}

/**
 * Canonical connectivity group of a pad: pads of one group are joined by board copper (stripboard strips between
 * cuts, breadboard 5-hole columns and power rails, adapter landing<->breakout). Unconnected pads are their own group.
 */
export function padGroup(board: BenchBoard, padId: string): string {
  const b = board.id;
  if (board.kind === 'stripboard') {
    const m = GRID_ID.exec(padId);
    if (m) {
      const c = Number(m[1]);
      const r = Number(m[2]);
      const cuts = board.cuts;
      if (cuts.includes(padId)) return `${b}|x|${padId}`;
      if (board.strips === 'h') {
        let seg = 0;
        for (const cut of cuts) {
          const cm = GRID_ID.exec(cut);
          if (cm && Number(cm[2]) === r && Number(cm[1]) < c) seg++;
        }
        return `${b}|sh|${r}|${seg}`;
      }
      let seg = 0;
      for (const cut of cuts) {
        const cm = GRID_ID.exec(cut);
        if (cm && Number(cm[1]) === c && Number(cm[2]) < r) seg++;
      }
      return `${b}|sv|${c}|${seg}`;
    }
  } else if (board.kind === 'breadboard') {
    let m = GRID_ID.exec(padId);
    if (m) return `${b}|col|${m[1]}|${Number(m[2]) < 5 ? 0 : 1}`;
    m = BB_RAIL_ID.exec(padId);
    if (m) return `${b}|rail|${m[1]}${m[2]}`;
  } else if (board.kind === 'adapter') {
    const m = ADAPTER_ID.exec(padId);
    if (m) return `${b}|adp|${m[2]}`;
  }
  return `${b}|pad|${padId}`;
}

/** The nearest compatible pad of `board` within tolerance of a point, or null. */
export function findPadOnBoard(
  board: BenchBoard,
  x: number,
  y: number,
  smd: boolean,
  tol?: number,
): Pad | null {
  if (board.kind === 'perfboard' || board.kind === 'stripboard') {
    if (smd) return null;
    const c = Math.round((x - board.x) / PITCH_254);
    const r = Math.round((y - board.y) / PITCH_254);
    if (c < 0 || r < 0 || c >= board.cols || r >= board.rows) return null;
    const p = gridPad(board, c, r);
    return Math.hypot(p.x - x, p.y - y) <= (tol ?? 80) ? p : null;
  }
  if (board.kind === 'breadboard') {
    if (smd) return null;
    const c = Math.round((x - board.x) / PITCH_254);
    if (c < 0 || c >= board.cols) return null;
    let best: Pad | null = null;
    let bestD = tol ?? 80;
    const consider = (p: Pad) => {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d <= bestD) {
        best = p;
        bestD = d;
      }
    };
    for (let r = 0; r < 10; r++) consider(gridPad(board, c, r));
    consider(railPad(board, 't', 0, c));
    consider(railPad(board, 't', 1, c));
    consider(railPad(board, 'b', 0, c));
    consider(railPad(board, 'b', 1, c));
    return best;
  }
  if (board.kind === 'adapter') {
    let best: Pad | null = null;
    let bestD = tol ?? (smd ? 30 : 80);
    for (const p of adapterPads(board)) {
      if (smd ? !p.smd : !p.th) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      if (d <= bestD) {
        best = p;
        bestD = d;
      }
    }
    return best;
  }
  // bare PCB: a pin anywhere over copper creates / shares a land
  const r = boardRect(board);
  if (!rectContains({ x0: r.x0 + 40, y0: r.y0 + 40, x1: r.x1 - 40, y1: r.y1 - 40 }, x, y)) return null;
  for (const e of board.extraPads) {
    if (Math.hypot(board.x + e.x - x, board.y + e.y - y) <= (tol ?? 45)) {
      return pcbPad(board, snapPcbCoord(e.x), snapPcbCoord(e.y));
    }
  }
  return pcbPad(board, snapPcbCoord(x - board.x), snapPcbCoord(y - board.y));
}

export function padRectOf(p: Pad): Rect {
  return { x0: p.x - p.w / 2, y0: p.y - p.h / 2, x1: p.x + p.w / 2, y1: p.y + p.h / 2 };
}
