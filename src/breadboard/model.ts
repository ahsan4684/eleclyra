/**
 * Solderless-breadboard rules on top of the workbench document model. A breadboard project is an ordinary
 * `BenchDoc` whose boards are all breadboards, so footprints, netlist compilation and file validation are
 * shared with the soldering bench. Everything here is pure.
 */
import { boardPad, boardRect, findPadOnBoard, type Pad, padGroup } from '../workbench/boards.ts';
import { type Footprint, padWorld, parseFootprint } from '../workbench/footprints.ts';
import {
  addBoard,
  addWire,
  boardOf,
  findCollision,
  findPinAtPoint,
  getPad,
  movePart,
  type OpResult,
  padUnderPin,
  parsePinEndpoint,
  partPinWorld,
  type PartTemplate,
  placePart,
  rotatePart,
} from '../workbench/model.ts';
import { type BenchBoard, type BenchDoc, type BenchPart, emptyBenchDoc, splitPadKey } from '../workbench/types.ts';
import { PITCH_254, rectContains, rotateVec, type Rotation, snapToGrid, type Vec } from '../workbench/units.ts';

export const BOARD_SIZES = [
  { id: 'mini', label: 'Mini (17 columns)', cols: 17 },
  { id: 'half', label: 'Half (30 columns)', cols: 30 },
  { id: 'full', label: 'Full (63 columns)', cols: 63 },
] as const;

export const ROW_LETTERS = 'abcdefghij';

/** How far from a hole a lead may be dropped and still be pulled into it. */
const SNAP = 190;
/** Grid used for parts that lie next to the board. */
const LOOSE_GRID = 127;

export function newBreadboard(cols = 30, name = 'My Breadboard'): BenchDoc {
  const r = addBoard(emptyBenchDoc(name), { kind: 'breadboard', cols, name: 'Breadboard' });
  return r.ok ? r.doc : emptyBenchDoc(name);
}

export function isBreadboardDoc(doc: BenchDoc): boolean {
  return doc.boards.length > 0 && doc.boards.every((b) => b.kind === 'breadboard');
}

export function setColumns(doc: BenchDoc, boardId: string, cols: number): OpResult {
  const next = structuredClone(doc);
  const board = boardOf(next, boardId);
  if (!board) return { ok: false, error: 'No such board' };
  board.cols = Math.max(3, Math.min(80, Math.round(cols)));
  // Nothing may be cut off: seated leads and plugged wire ends must still have a hole.
  const lost =
    doc.wires.some((w) => [w.a, w.b].some((ep) => !parsePinEndpoint(ep) && !getPad(next, ep))) ||
    doc.parts.some((p) => {
      const fp = parseFootprint(p.footprintId);
      return fp?.pads.some((_, i) => padUnderPin(doc, p, i)?.boardId === boardId && !padUnderPin(next, p, i));
    });
  return lost ? { ok: false, error: 'Parts or wires use columns a smaller board does not have' } : { ok: true, doc: next };
}

/** Nearest hole (tie strip or power rail) to a point. */
export function holeAt(doc: BenchDoc, x: number, y: number, tol = 127): Pad | null {
  let best: Pad | null = null;
  let bestD = tol;
  for (const board of doc.boards) {
    const p = findPadOnBoard(board, x, y, false, tol);
    if (!p) continue;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d <= bestD) {
      best = p;
      bestD = d;
    }
  }
  return best;
}

export function boardAt(doc: BenchDoc, x: number, y: number): BenchBoard | undefined {
  return doc.boards.find((b) => rectContains(boardRect(b), x, y));
}

/** Screw-terminal parts (supplies, batteries, motors) sit beside the board and are wired to it. */
export function isOffBoardFootprint(footprintId: string): boolean {
  return parseFootprint(footprintId)?.family === 'TERM';
}

/** Offset from pin 1 to the middle of the pads once rotated. */
export function centerOffset(fp: Footprint, rotation: Rotation): Vec {
  const xs = fp.pads.map((p) => p.x);
  const ys = fp.pads.map((p) => p.y);
  return rotateVec((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2, rotation);
}

export interface Snapped {
  x: number;
  y: number;
  rotation: Rotation;
}

/** True when two leads of the part sit in the same connected strip or rail, which shorts them out. */
export function shortedLeads(doc: BenchDoc, part: Pick<BenchPart, 'footprintId' | 'x' | 'y' | 'rotation'>): boolean {
  const fp = parseFootprint(part.footprintId);
  if (!fp) return false;
  const seen = new Set<string>();
  return fp.pads.some((_, i) => {
    const pad = padUnderPin(doc, part as BenchPart, i);
    const board = pad && boardOf(doc, pad.boardId);
    if (!pad || !board) return false;
    const key = `${pad.boardId}:${padGroup(board, pad.id)}`;
    return seen.size === seen.add(key).size;
  });
}

/** Every lead is in a hole and no two share a strip. */
function goodSpot(doc: BenchDoc, footprintId: string, at: Snapped): boolean {
  const part = { footprintId, ...at } as BenchPart;
  return unseatedPins(doc, part) === 0 && !shortedLeads(doc, part);
}

/** The closest good position up to two holes up or down (e.g. across the centre gap). */
function unshorted(doc: BenchDoc, footprintId: string, at: Snapped): Snapped {
  for (const step of [1, -1, 2, -2]) {
    const next = { ...at, y: at.y + step * PITCH_254 };
    if (goodSpot(doc, footprintId, next)) return next;
  }
  return at;
}

/** Where a part whose middle is dragged to `center` ends up. DIP packages always straddle the centre gap. */
export function snapPart(doc: BenchDoc, footprintId: string, center: Vec, rotation: Rotation): Snapped {
  const fp = parseFootprint(footprintId);
  if (!fp) return { x: center.x, y: center.y, rotation };
  const board = boardAt(doc, center.x, center.y);
  if (board && fp.family === 'DIP') {
    const rot: Rotation = rotation === 90 || rotation === 180 ? 90 : 270;
    const half = fp.pinCount / 2;
    const wide = (fp.pads[fp.pinCount - 1]?.x ?? 0) > 3 * PITCH_254;
    const row = wide ? (rot === 270 ? 6 : 2) : rot === 270 ? 5 : 4;
    const lo = rot === 270 ? 0 : half - 1;
    const hi = rot === 270 ? board.cols - half : board.cols - 1;
    const col = Math.max(lo, Math.min(hi, Math.round((center.x - centerOffset(fp, rot).x - board.x) / PITCH_254)));
    const hole = boardPad(board, `c${Math.max(0, col)}r${row}`);
    if (hole) return { x: hole.x, y: hole.y, rotation: rot };
  }
  const off = centerOffset(fp, rotation);
  const want = { x: center.x - off.x, y: center.y - off.y };
  if (board) {
    const hole = holeAt(doc, want.x, want.y, SNAP);
    if (hole) {
      const at = { x: hole.x, y: hole.y, rotation };
      // A part standing upright often lands with both leads in one strip, or one in the gap.
      return rotation % 180 === 90 && !goodSpot(doc, footprintId, at) ? unshorted(doc, footprintId, at) : at;
    }
  }
  return { x: snapToGrid(want.x, LOOSE_GRID), y: snapToGrid(want.y, LOOSE_GRID), rotation };
}

/** Number of leads hanging in the air. */
export function unseatedPins(doc: BenchDoc, part: BenchPart): number {
  const fp = parseFootprint(part.footprintId);
  if (!fp) return 0;
  return fp.pads.reduce((n, _, i) => n + (padUnderPin(doc, part, i) ? 0 : 1), 0);
}

function seatingNote(doc: BenchDoc, partId: string): string | undefined {
  const part = doc.parts.find((p) => p.id === partId);
  if (!part || isOffBoardFootprint(part.footprintId)) return undefined;
  const loose = unseatedPins(doc, part);
  if (loose > 0) return `${part.label}: ${loose} lead${loose > 1 ? 's are' : ' is'} not in a hole`;
  return shortedLeads(doc, part) ? `${part.label}: leads share a strip, so they are shorted. Rotate it.` : undefined;
}

export function placeOnBoard(doc: BenchDoc, tpl: PartTemplate, center: Vec, rotation: Rotation = 0): OpResult {
  const at = snapPart(doc, tpl.footprintId, center, rotation);
  const r = placePart(doc, tpl, at, at.rotation, { snap: false });
  if (!r.ok) return r;
  return { ...r, note: seatingNote(r.doc, r.id!) };
}

export function moveOnBoard(doc: BenchDoc, partId: string, center: Vec): OpResult {
  const part = doc.parts.find((p) => p.id === partId);
  if (!part) return { ok: false, error: 'No such part' };
  const at = snapPart(doc, part.footprintId, center, part.rotation);
  let base = doc;
  if (at.rotation !== part.rotation) {
    base = structuredClone(doc);
    base.parts.find((p) => p.id === partId)!.rotation = at.rotation;
  }
  const r = movePart(base, partId, { x: at.x, y: at.y }, { snap: false });
  return r.ok ? { ...r, note: seatingNote(r.doc, partId) } : r;
}

export function partCenter(part: BenchPart): Vec {
  const fp = parseFootprint(part.footprintId);
  if (!fp) return { x: part.x, y: part.y };
  const off = centerOffset(fp, part.rotation);
  return { x: part.x + off.x, y: part.y + off.y };
}

export function rotateOnBoard(doc: BenchDoc, partId: string): OpResult {
  const part = doc.parts.find((p) => p.id === partId);
  if (!part) return { ok: false, error: 'No such part' };
  if (parseFootprint(part.footprintId)?.family === 'DIP' && boardAt(doc, part.x, part.y)) {
    const center = partCenter(part);
    const rotation: Rotation = part.rotation === 270 ? 90 : 270;
    const at = snapPart(doc, part.footprintId, center, rotation);
    const next = structuredClone(doc);
    const p = next.parts.find((q) => q.id === partId)!;
    Object.assign(p, { x: at.x, y: at.y, rotation: at.rotation });
    const hit = findCollision(next, p, p.id);
    return hit ? { ok: false, error: `Overlaps ${hit.label}` } : { ok: true, doc: next };
  }
  const r = rotatePart(doc, partId);
  return r.ok ? { ...r, note: seatingNote(r.doc, partId) } : r;
}

// ---------------------------------------------------------------------------------------------
// Holes and jumper wires
// ---------------------------------------------------------------------------------------------

/** Pad key -> id of the part or wire whose metal is in that hole. */
export function occupancy(doc: BenchDoc): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of doc.parts) {
    const fp = parseFootprint(part.footprintId);
    if (!fp) continue;
    for (let i = 0; i < fp.pinCount; i++) {
      const pad = padUnderPin(doc, part, i);
      if (pad) out.set(pad.key, part.id);
    }
  }
  for (const w of doc.wires) {
    for (const ep of [w.a, w.b]) if (!parsePinEndpoint(ep)) out.set(ep, w.id);
  }
  return out;
}

/** Every hole that is internally connected to this one (the 5-hole strip, or the whole rail). */
export function connectedHoles(doc: BenchDoc, key: string): Pad[] {
  const sp = splitPadKey(key);
  const board = sp ? boardOf(doc, sp.boardId) : undefined;
  if (!sp || !board || !boardPad(board, sp.padId)) return [];
  const group = padGroup(board, sp.padId);
  const ids: string[] = [];
  const grid = /^c(\d+)r\d+$/.exec(sp.padId);
  if (grid) for (let r = 0; r < 10; r++) ids.push(`c${grid[1]}r${r}`);
  else for (let c = 0; c < board.cols; c++) ids.push(`${sp.padId.slice(0, 2)}c${c}`);
  return ids.filter((id) => padGroup(board, id) === group).map((id) => boardPad(board, id)!);
}

/** The hole itself when free, otherwise the closest free hole connected to it. */
export function freeHole(doc: BenchDoc, taken: ReadonlyMap<string, string> | ReadonlySet<string>, key: string): string | null {
  if (!taken.has(key)) return getPad(doc, key) ? key : null;
  const here = getPad(doc, key);
  if (!here) return null;
  let best: string | null = null;
  let bestD = Infinity;
  for (const pad of connectedHoles(doc, key)) {
    const d = Math.hypot(pad.x - here.x, pad.y - here.y);
    if (!taken.has(pad.key) && d < bestD) {
      best = pad.key;
      bestD = d;
    }
  }
  return best;
}

/** What a jumper dropped at this point plugs into: a terminal of an off-board part, or a hole. */
export function endpointAt(doc: BenchDoc, taken: ReadonlyMap<string, string>, at: Vec, tol = 127): string | null {
  const pin = findPinAtPoint(doc, at.x, at.y, Math.max(tol, 180));
  if (pin && !padUnderPin(doc, pin.part, pin.pin)) return `@${pin.part.id}.${pin.pin}`;
  const hole = holeAt(doc, at.x, at.y, tol);
  return hole ? freeHole(doc, taken, hole.key) : null;
}

export function endpointPos(doc: BenchDoc, ep: string): Vec | null {
  const pin = parsePinEndpoint(ep);
  if (!pin) return getPad(doc, ep);
  const part = doc.parts.find((p) => p.id === pin.partId);
  return part ? partPinWorld(part, pin.pin) : null;
}

export const JUMPER_COLORS = [
  { name: 'Green', value: '#22c55e' },
  { name: 'Yellow', value: '#eab308' },
  { name: 'Blue', value: '#3b82f6' },
  { name: 'Orange', value: '#f97316' },
  { name: 'Purple', value: '#a855f7' },
  { name: 'White', value: '#e5e7eb' },
  { name: 'Red', value: '#ef4444' },
  { name: 'Black', value: '#1f2937' },
] as const;

const RAIL_PAD = /:[tb]([01])c\d+$/;

/** Red for anything touching a + rail, black for a - rail, otherwise cycle through the signal colours. */
export function autoColor(doc: BenchDoc, a: string, b: string): string {
  const rail = RAIL_PAD.exec(a) ?? RAIL_PAD.exec(b);
  if (rail) return rail[1] === '0' ? '#ef4444' : '#1f2937';
  return JUMPER_COLORS[doc.wires.length % 6]!.value;
}

export function addJumper(doc: BenchDoc, a: string, b: string, color?: string): OpResult {
  return addWire(doc, a, b, { color: color ?? autoColor(doc, a, b) });
}

// ---------------------------------------------------------------------------------------------
// Off-board parts and power
// ---------------------------------------------------------------------------------------------

/** A free spot above the first board for a supply / motor; returns the desired middle of the part. */
export function offBoardSpot(doc: BenchDoc, footprintId: string): Vec {
  const board = doc.boards[0];
  const fp = parseFootprint(footprintId);
  if (!board || !fp) return { x: 0, y: 0 };
  const top = boardRect(board).y0;
  const off = centerOffset(fp, 0);
  const perRow = Math.max(2, Math.floor((board.cols * PITCH_254) / 1600));
  for (let i = 0; i < 200; i++) {
    const center = { x: board.x + 500 + (i % perRow) * 1600, y: top - 900 - Math.floor(i / perRow) * 1400 };
    const at = { x: snapToGrid(center.x - off.x, LOOSE_GRID), y: snapToGrid(center.y - off.y, LOOSE_GRID) };
    if (!findCollision(doc, { footprintId, ...at, rotation: 0 })) return center;
  }
  return { x: board.x, y: top - 900 };
}

/** Adds a bench supply beside the board and feeds both pairs of power rails from it. */
export function addPowerSupply(doc: BenchDoc, voltage = 5): OpResult {
  const board = doc.boards[0];
  if (!board) return { ok: false, error: 'No board' };
  const placed = placeOnBoard(doc, { type: 'dc_source', props: { voltage }, footprintId: 'TERM-2' }, offBoardSpot(doc, 'TERM-2'));
  if (!placed.ok) return placed;
  let next = placed.doc;
  const hole = (line: string, col: number) => freeHole(next, occupancy(next), `${board.id}:${line}c${col}`);
  const last = board.cols - 1;
  const runs: Array<[() => string | null, () => string | null]> = [
    [() => `@${placed.id}.0`, () => hole('t0', 0)],
    [() => `@${placed.id}.1`, () => hole('t1', 1)],
    [() => hole('t0', last), () => hole('b0', last)],
    [() => hole('t1', last - 1), () => hole('b1', last - 1)],
  ];
  for (const [from, to] of runs) {
    const a = from();
    const b = to();
    if (!a || !b) continue;
    const r = addJumper(next, a, b);
    if (r.ok) next = r.doc;
  }
  return { ok: true, doc: next, id: placed.id, note: `${voltage} V supply feeding both rail pairs` };
}

export function pinPosition(part: BenchPart, pin: number): Vec | null {
  const fp = parseFootprint(part.footprintId);
  return fp ? padWorld(fp, pin, part.x, part.y, part.rotation) : null;
}
