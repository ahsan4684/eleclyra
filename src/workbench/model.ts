import { getComponentDef } from '../engine/catalog.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import type { ComponentType, PropValue } from '../engine/types.ts';
import {
  adapterLandingOrigin,
  BRIDGE_MAX_GAP,
  boardPad,
  boardPads,
  boardRect,
  createBoard,
  findPadOnBoard,
  type NewBoardSpec,
  type Pad,
  padRectOf,
} from './boards.ts';
import {
  type Footprint,
  padWorld,
  parseFootprint,
  placedBounds,
  placedRects,
  resolvePartFootprint,
} from './footprints.ts';
import {
  type BenchBoard,
  type BenchDoc,
  type BenchPart,
  type JointQuality,
  padKeyOf,
  splitPadKey,
} from './types.ts';
import { nextRotation, type Rect, rectContains, rectGap, rectsOverlap, type Rotation, snapToGrid } from './units.ts';

export type OpResult =
  | { ok: true; doc: BenchDoc; id?: string; note?: string }
  | { ok: false; error: string };

export const MAX_PARTS = 600;
export const MAX_BOARDS = 12;
export const FREE_SNAP = 127;
export const PCB_SNAP = 50;
export const COLLISION_MARGIN = 6;
export const SNAP_RADIUS = 450;

const fail = (error: string): OpResult => ({ ok: false, error });

export function cloneDoc(doc: BenchDoc): BenchDoc {
  return structuredClone(doc);
}

export function nextId(prefix: string, existing: Iterable<string>): string {
  let max = 0;
  for (const id of existing) {
    if (id.startsWith(prefix)) {
      const n = Number(id.slice(prefix.length));
      if (Number.isInteger(n) && n > max) max = n;
    }
  }
  return `${prefix}${max + 1}`;
}

const LABEL_PREFIX: Partial<Record<ComponentType, string>> = {
  resistor: 'R',
  capacitor: 'C',
  inductor: 'L',
  diode: 'D',
  led: 'LED',
  zener: 'DZ',
  npn_bjt: 'Q',
  pnp_bjt: 'Q',
  nmos: 'Q',
  pmos: 'Q',
  opamp: 'U',
  timer_555: 'U',
  battery: 'BAT',
  dc_source: 'V',
  func_gen: 'GEN',
  ground: 'GND',
  switch_spst: 'SW',
  pushbutton: 'SW',
  potentiometer: 'RV',
  dmm: 'DMM',
  custom_ic: 'IC',
};

export function nextLabel(type: ComponentType, parts: BenchPart[]): string {
  const prefix = LABEL_PREFIX[type] ?? 'U';
  const used = new Set(parts.map((p) => p.label));
  let i = 1;
  while (used.has(`${prefix}${i}`)) i++;
  return `${prefix}${i}`;
}

// ---------------------------------------------------------------------------------------------
// Geometry queries
// ---------------------------------------------------------------------------------------------

export function partFootprint(part: Pick<BenchPart, 'footprintId'>): Footprint | null {
  return parseFootprint(part.footprintId);
}

export function partPinWorld(part: BenchPart, pin: number): { x: number; y: number } | null {
  const fp = partFootprint(part);
  return fp ? padWorld(fp, pin, part.x, part.y, part.rotation) : null;
}

export function partRectsOf(part: Pick<BenchPart, 'footprintId' | 'x' | 'y' | 'rotation'>): { body: Rect; pads: Rect[] } | null {
  const fp = parseFootprint(part.footprintId);
  return fp ? placedRects(fp, part.x, part.y, part.rotation) : null;
}

export function partBounds(part: Pick<BenchPart, 'footprintId' | 'x' | 'y' | 'rotation'>): Rect | null {
  const fp = parseFootprint(part.footprintId);
  return fp ? placedBounds(fp, part.x, part.y, part.rotation) : null;
}

export function boardOf(doc: BenchDoc, id: string): BenchBoard | undefined {
  return doc.boards.find((b) => b.id === id);
}

/** The pad (hole/land) directly under a part pin, or null if the lead is hanging in the air. */
export function padUnderPin(doc: BenchDoc, part: BenchPart, pin: number): Pad | null {
  const fp = partFootprint(part);
  const pad = fp?.pads[pin];
  const w = fp ? padWorld(fp, pin, part.x, part.y, part.rotation) : null;
  if (!fp || !pad || !w) return null;
  for (const board of doc.boards) {
    const hit = findPadOnBoard(board, w.x, w.y, pad.smd);
    if (hit) return hit;
  }
  return null;
}

/** All pads in the document: board pads plus PCB lands created under part pins. */
export function listAllPads(doc: BenchDoc): Pad[] {
  const out: Pad[] = [];
  const seen = new Set<string>();
  for (const b of doc.boards) {
    for (const p of boardPads(b)) {
      if (!seen.has(p.key)) {
        seen.add(p.key);
        out.push(p);
      }
    }
  }
  for (const part of doc.parts) {
    const fp = partFootprint(part);
    if (!fp) continue;
    for (let i = 0; i < fp.pinCount; i++) {
      const p = padUnderPin(doc, part, i);
      if (p && p.kind === 'pcb' && !seen.has(p.key)) {
        seen.add(p.key);
        out.push(p);
      }
    }
  }
  return out;
}

export function getPad(doc: BenchDoc, key: string): Pad | null {
  const sp = splitPadKey(key);
  if (!sp) return null;
  const board = boardOf(doc, sp.boardId);
  if (!board) return null;
  const pad = boardPad(board, sp.padId);
  if (!pad) return null;
  if (board.kind !== 'pcb') return pad;
  // PCB lands exist only where the user placed a pad or a pin sits
  for (const part of doc.parts) {
    const fp = partFootprint(part);
    if (!fp) continue;
    for (let i = 0; i < fp.pinCount; i++) {
      const u = padUnderPin(doc, part, i);
      if (u && u.key === key) return u;
    }
  }
  return board.extraPads.some((e) => boardPad(board, padKeyOfPcb(e))?.key === key) ? pad : null;
}

function padKeyOfPcb(e: { x: number; y: number }): string {
  return `p${Math.round(e.x / 5) * 5}_${Math.round(e.y / 5) * 5}`;
}

export function findPadAtPoint(doc: BenchDoc, x: number, y: number, tol = 90): Pad | null {
  let best: Pad | null = null;
  let bestD = tol;
  for (const b of doc.boards) {
    const r = boardRect(b);
    if (!rectContains({ x0: r.x0 - tol, y0: r.y0 - tol, x1: r.x1 + tol, y1: r.y1 + tol }, x, y)) continue;
    const consider = (p: Pad | null) => {
      if (!p) return;
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    };
    if (b.kind === 'pcb') {
      // bare copper is not a pad until the user adds one (lands under part pins are handled below)
      boardPads(b).forEach(consider);
      continue;
    }
    consider(findPadOnBoard(b, x, y, false, tol));
    consider(findPadOnBoard(b, x, y, true, Math.min(tol, 60)));
  }
  for (const part of doc.parts) {
    const fp = partFootprint(part);
    if (!fp) continue;
    for (let i = 0; i < fp.pinCount; i++) {
      const p = padUnderPin(doc, part, i);
      if (p && p.kind === 'pcb') {
        const d = Math.hypot(p.x - x, p.y - y);
        if (d < bestD) {
          bestD = d;
          best = p;
        }
      }
    }
  }
  return best;
}

export interface PinHit {
  part: BenchPart;
  pin: number;
  x: number;
  y: number;
}

export function findPinAtPoint(doc: BenchDoc, x: number, y: number, tol = 90): PinHit | null {
  let best: PinHit | null = null;
  let bestD = tol;
  for (const part of doc.parts) {
    const fp = partFootprint(part);
    if (!fp) continue;
    for (let i = 0; i < fp.pinCount; i++) {
      const w = padWorld(fp, i, part.x, part.y, part.rotation);
      if (!w) continue;
      const pad = fp.pads[i]!;
      const d = Math.hypot(w.x - x, w.y - y);
      const reach = Math.max(tol * 0.5, Math.min(tol, Math.max(pad.w, pad.h) * 0.75));
      if (d <= reach && d < bestD + 1e-9) {
        bestD = d;
        best = { part, pin: i, x: w.x, y: w.y };
      }
    }
  }
  return best;
}

export function findPartAtPoint(doc: BenchDoc, x: number, y: number): BenchPart | undefined {
  // topmost = last placed
  for (let i = doc.parts.length - 1; i >= 0; i--) {
    const part = doc.parts[i]!;
    const r = partRectsOf(part);
    if (!r) continue;
    if (rectContains(r.body, x, y) || r.pads.some((p) => rectContains(p, x, y))) return part;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Placement rules
// ---------------------------------------------------------------------------------------------

export function inPcb(doc: BenchDoc, x: number, y: number): boolean {
  return doc.boards.some((b) => b.kind === 'pcb' && rectContains(boardRect(b), x, y));
}

export interface PlacementCandidate {
  footprintId: string;
  x: number;
  y: number;
  rotation: Rotation;
}

/**
 * Snaps a desired pin-1 position: magnetically onto the nearest compatible hole/landing within SNAP_RADIUS,
 * otherwise to the 1.27 mm grid (0.5 mm over a bare PCB).
 */
export function snapPlacement(
  doc: BenchDoc,
  footprintId: string,
  desired: { x: number; y: number },
): { x: number; y: number; snappedTo: string | null } {
  const fp = parseFootprint(footprintId);
  const smd = fp?.pads[0]?.smd ?? false;
  let best: { x: number; y: number; key: string } | null = null;
  let bestD = SNAP_RADIUS;
  for (const b of doc.boards) {
    if (b.kind === 'adapter' && smd) {
      const o = adapterLandingOrigin(b);
      if (o) {
        const d = Math.hypot(o.x - desired.x, o.y - desired.y);
        if (d < bestD) {
          bestD = d;
          best = { x: o.x, y: o.y, key: padKeyOf(b.id, 'L1') };
        }
      }
      continue;
    }
    if (b.kind === 'pcb') {
      for (const e of b.extraPads) {
        const px = b.x + Math.round(e.x / 5) * 5;
        const py = b.y + Math.round(e.y / 5) * 5;
        const d = Math.hypot(px - desired.x, py - desired.y);
        if (d < bestD) {
          bestD = d;
          best = { x: px, y: py, key: padKeyOfPcb(e) };
        }
      }
      continue;
    }
    const r = boardRect(b);
    if (!rectContains({ x0: r.x0 - SNAP_RADIUS, y0: r.y0 - SNAP_RADIUS, x1: r.x1 + SNAP_RADIUS, y1: r.y1 + SNAP_RADIUS }, desired.x, desired.y)) continue;
    const p = findPadOnBoard(b, desired.x, desired.y, smd, SNAP_RADIUS);
    if (p && !(smd && p.kind !== 'land')) {
      const d = Math.hypot(p.x - desired.x, p.y - desired.y);
      if (d < bestD) {
        bestD = d;
        best = { x: p.x, y: p.y, key: p.key };
      }
    }
  }
  if (best) return { x: best.x, y: best.y, snappedTo: best.key };
  const step = inPcb(doc, desired.x, desired.y) ? PCB_SNAP : FREE_SNAP;
  return { x: snapToGrid(desired.x, step), y: snapToGrid(desired.y, step), snappedTo: null };
}

/** True if the candidate overlaps another part (body/pad overlap). */
export function findCollision(doc: BenchDoc, cand: PlacementCandidate, ignoreId?: string): BenchPart | undefined {
  const mine = partRectsOf(cand);
  if (!mine) return undefined;
  const mineAll = [mine.body, ...mine.pads];
  const mb = partBounds(cand)!;
  for (const other of doc.parts) {
    if (other.id === ignoreId) continue;
    const theirs = partRectsOf(other);
    const ob = partBounds(other);
    if (!theirs || !ob || !rectsOverlap(mb, ob, COLLISION_MARGIN)) continue;
    const theirAll = [theirs.body, ...theirs.pads];
    for (const a of mineAll) for (const b of theirAll) if (rectsOverlap(a, b, COLLISION_MARGIN)) return other;
  }
  return undefined;
}

export interface PartTemplate {
  type: ComponentType;
  label?: string;
  props: Record<string, PropValue>;
  footprintId: string;
}

export function pinIdsOfTemplate(
  type: ComponentType,
  props: Record<string, PropValue>,
  customIcs?: Record<string, CustomIcDefinition>,
): string[] {
  const def = getComponentDef({ id: 'x', type, label: 'x', x: 0, y: 0, rotation: 0, props }, customIcs);
  return def.pins.map((p) => p.id);
}

// ---------------------------------------------------------------------------------------------
// Operations (pure: return a new doc)
// ---------------------------------------------------------------------------------------------

export function addBoard(doc: BenchDoc, spec: NewBoardSpec): OpResult {
  if (doc.boards.length >= MAX_BOARDS) return fail(`At most ${MAX_BOARDS} boards`);
  const next = cloneDoc(doc);
  const id = nextId('b', next.boards.map((b) => b.id));
  // lay boards out in a column with 10 mm gaps
  let y = 0;
  for (const b of next.boards) y = Math.max(y, boardRect(b).y1 + 1000);
  const board = createBoard(id, spec, 0, y);
  if ('error' in board) return fail(board.error);
  if (board.kind === 'breadboard') board.y += 762 + 254;
  next.boards.push(board);
  return { ok: true, doc: next, id };
}

export function removeBoard(doc: BenchDoc, boardId: string): OpResult {
  if (!boardOf(doc, boardId)) return fail('No such board');
  const next = cloneDoc(doc);
  next.boards = next.boards.filter((b) => b.id !== boardId);
  return { ok: true, doc: pruneDangling(next) };
}

export function placePart(
  doc: BenchDoc,
  tpl: PartTemplate,
  at: { x: number; y: number },
  rotation: Rotation = 0,
  opts: { snap?: boolean } = {},
): OpResult {
  if (doc.parts.length >= MAX_PARTS) return fail(`At most ${MAX_PARTS} parts`);
  const fp = parseFootprint(tpl.footprintId);
  if (!fp) return fail(`Unknown footprint ${tpl.footprintId}`);
  const snapped = opts.snap === false ? { x: at.x, y: at.y } : snapPlacement(doc, tpl.footprintId, at);
  const cand: PlacementCandidate = { footprintId: tpl.footprintId, x: snapped.x, y: snapped.y, rotation };
  const hit = findCollision(doc, cand);
  if (hit) return fail(`Overlaps ${hit.label}`);
  const next = cloneDoc(doc);
  const id = nextId('p', next.parts.map((p) => p.id));
  next.parts.push({
    id,
    label: tpl.label ?? nextLabel(tpl.type, next.parts),
    type: tpl.type,
    props: structuredClone(tpl.props),
    footprintId: tpl.footprintId,
    x: cand.x,
    y: cand.y,
    rotation,
  });
  return { ok: true, doc: next, id };
}

function dropJointsOf(doc: BenchDoc, partId: string): number {
  const before = doc.joints.length;
  doc.joints = doc.joints.filter((j) => j.partId !== partId);
  return before - doc.joints.length;
}

export function movePart(doc: BenchDoc, partId: string, to: { x: number; y: number }, opts: { snap?: boolean } = {}): OpResult {
  const part = doc.parts.find((p) => p.id === partId);
  if (!part) return fail('No such part');
  const snapped = opts.snap === false ? to : snapPlacement(doc, part.footprintId, to);
  if (snapped.x === part.x && snapped.y === part.y) return { ok: true, doc };
  const hit = findCollision(doc, { footprintId: part.footprintId, x: snapped.x, y: snapped.y, rotation: part.rotation }, part.id);
  if (hit) return fail(`Overlaps ${hit.label}`);
  const next = cloneDoc(doc);
  const p = next.parts.find((q) => q.id === partId)!;
  p.x = snapped.x;
  p.y = snapped.y;
  const dropped = dropJointsOf(next, partId);
  return {
    ok: true,
    doc: pruneDangling(next),
    note: dropped > 0 ? `Moving ${p.label} pulled ${dropped} solder joint${dropped > 1 ? 's' : ''} apart` : undefined,
  };
}

export function rotatePart(doc: BenchDoc, partId: string): OpResult {
  const part = doc.parts.find((p) => p.id === partId);
  if (!part) return fail('No such part');
  const rotation = nextRotation(part.rotation);
  const hit = findCollision(doc, { footprintId: part.footprintId, x: part.x, y: part.y, rotation }, part.id);
  if (hit) return fail(`Overlaps ${hit.label}`);
  const next = cloneDoc(doc);
  const p = next.parts.find((q) => q.id === partId)!;
  p.rotation = rotation;
  dropJointsOf(next, partId);
  return { ok: true, doc: pruneDangling(next) };
}

export function removePart(doc: BenchDoc, partId: string): OpResult {
  if (!doc.parts.some((p) => p.id === partId)) return fail('No such part');
  const next = cloneDoc(doc);
  next.parts = next.parts.filter((p) => p.id !== partId);
  dropJointsOf(next, partId);
  return { ok: true, doc: pruneDangling(next) };
}

export function updatePart(
  doc: BenchDoc,
  partId: string,
  patch: { props?: Record<string, PropValue>; label?: string; footprintId?: string },
  customIcs?: Record<string, CustomIcDefinition>,
): OpResult {
  const part = doc.parts.find((p) => p.id === partId);
  if (!part) return fail('No such part');
  const next = cloneDoc(doc);
  const p = next.parts.find((q) => q.id === partId)!;
  if (patch.props) p.props = { ...p.props, ...patch.props };
  if (patch.label !== undefined) p.label = patch.label.slice(0, 24);
  if (patch.footprintId && patch.footprintId !== p.footprintId) {
    const res = resolvePartFootprint(patch.footprintId, pinIdsOfTemplate(p.type, p.props, customIcs), { type: p.type });
    if ('error' in res) return fail(res.error);
    const hit = findCollision(next, { footprintId: patch.footprintId, x: p.x, y: p.y, rotation: p.rotation }, p.id);
    if (hit) return fail(`Overlaps ${hit.label}`);
    p.footprintId = patch.footprintId;
    dropJointsOf(next, partId);
  }
  return { ok: true, doc: pruneDangling(next) };
}

export function addJoint(doc: BenchDoc, partId: string, pin: number, quality: JointQuality = 'good'): OpResult {
  const part = doc.parts.find((p) => p.id === partId);
  if (!part) return fail('No such part');
  const fp = partFootprint(part);
  if (!fp || pin < 0 || pin >= fp.pinCount) return fail('No such pin');
  const pad = padUnderPin(doc, part, pin);
  if (!pad) return fail(`${part.label} pin ${pin + 1} is not over a pad or hole`);
  if (pad.solderless) return fail('Solderless breadboard contacts need no solder');
  const next = cloneDoc(doc);
  const existing = next.joints.find((j) => j.partId === partId && j.pin === pin);
  if (existing) existing.quality = quality;
  else next.joints.push({ partId, pin, quality });
  return { ok: true, doc: next };
}

export function removeJoint(doc: BenchDoc, partId: string, pin: number): OpResult {
  if (!doc.joints.some((j) => j.partId === partId && j.pin === pin)) return fail('No solder joint there');
  const next = cloneDoc(doc);
  next.joints = next.joints.filter((j) => !(j.partId === partId && j.pin === pin));
  return { ok: true, doc: next };
}

/** Solders every not-yet-soldered pin of the given parts (all parts when omitted) that sits on a solderable pad. */
export function solderAll(doc: BenchDoc, partIds?: string[]): OpResult {
  const next = cloneDoc(doc);
  let added = 0;
  for (const part of next.parts) {
    if (partIds && !partIds.includes(part.id)) continue;
    const fp = partFootprint(part);
    if (!fp) continue;
    for (let pin = 0; pin < fp.pinCount; pin++) {
      if (next.joints.some((j) => j.partId === part.id && j.pin === pin)) continue;
      const pad = padUnderPin(next, part, pin);
      if (!pad || pad.solderless) continue;
      next.joints.push({ partId: part.id, pin, quality: 'good' });
      added++;
    }
  }
  if (added === 0) return fail('Nothing to solder: no unsoldered pin is sitting on a pad');
  return { ok: true, doc: next, note: `Soldered ${added} joint${added > 1 ? 's' : ''}` };
}

export function isBridgeable(a: Pad, b: Pad): boolean {
  if (a.key === b.key || a.boardId !== b.boardId) return false;
  if (a.solderless || b.solderless) return false;
  return rectGap(padRectOf(a), padRectOf(b)) <= BRIDGE_MAX_GAP;
}

export function addBridge(doc: BenchDoc, a: string, b: string): OpResult {
  const pa = getPad(doc, a);
  const pb = getPad(doc, b);
  if (!pa || !pb) return fail('Both ends of a solder bridge must be pads');
  if (!isBridgeable(pa, pb)) return fail('Pads are too far apart to bridge with a solder blob (use a jumper wire)');
  if (doc.bridges.some((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a))) return fail('Already bridged');
  const next = cloneDoc(doc);
  const id = nextId('sb', next.bridges.map((x) => x.id));
  next.bridges.push({ id, a, b });
  return { ok: true, doc: next, id };
}

export function removeBridge(doc: BenchDoc, id: string): OpResult {
  if (!doc.bridges.some((b) => b.id === id)) return fail('No such bridge');
  const next = cloneDoc(doc);
  next.bridges = next.bridges.filter((b) => b.id !== id);
  return { ok: true, doc: next };
}

/** Endpoint syntax: a pad key (`b1:c3r2`) or a part pin lead (`@p4.2` = part p4, pad index 2). */
export function isPinEndpoint(ep: string): boolean {
  return /^@[A-Za-z0-9_-]{1,32}\.\d{1,3}$/.test(ep);
}

export function parsePinEndpoint(ep: string): { partId: string; pin: number } | null {
  const m = /^@([A-Za-z0-9_-]{1,32})\.(\d{1,3})$/.exec(ep);
  return m ? { partId: m[1]!, pin: Number(m[2]) } : null;
}

function endpointValid(doc: BenchDoc, ep: string): boolean {
  if (isPinEndpoint(ep)) {
    const pp = parsePinEndpoint(ep)!;
    const part = doc.parts.find((p) => p.id === pp.partId);
    const fp = part ? partFootprint(part) : null;
    return Boolean(fp && pp.pin < fp.pinCount);
  }
  return getPad(doc, ep) !== null;
}

const WIRE_COLORS = ['#ef4444', '#3b82f6', '#22c55e', '#eab308', '#a855f7', '#f97316', '#e5e7eb', '#14b8a6'];

export function addWire(doc: BenchDoc, a: string, b: string, opts: { color?: string; ohms?: number } = {}): OpResult {
  if (a === b) return fail('A jumper needs two different ends');
  if (!endpointValid(doc, a) || !endpointValid(doc, b)) return fail('Jumper ends must be pads or part leads');
  if (doc.wires.length >= 2000) return fail('Too many jumper wires');
  const next = cloneDoc(doc);
  const id = nextId('w', next.wires.map((w) => w.id));
  next.wires.push({
    id,
    a,
    b,
    color: opts.color ?? WIRE_COLORS[next.wires.length % WIRE_COLORS.length]!,
    ohms: Math.max(0, opts.ohms ?? 0),
  });
  return { ok: true, doc: next, id };
}

export function removeWire(doc: BenchDoc, id: string): OpResult {
  if (!doc.wires.some((w) => w.id === id)) return fail('No such wire');
  const next = cloneDoc(doc);
  next.wires = next.wires.filter((w) => w.id !== id);
  return { ok: true, doc: next };
}

export function addTrace(doc: BenchDoc, a: string, b: string, via: Array<{ x: number; y: number }> = [], ohms = 0): OpResult {
  const pa = getPad(doc, a);
  const pb = getPad(doc, b);
  if (!pa || !pb) return fail('Traces connect two pads');
  if (pa.boardId !== pb.boardId) return fail('A trace cannot leave its board - use a jumper wire');
  const board = boardOf(doc, pa.boardId)!;
  if (board.kind !== 'pcb') return fail('Copper traces can only be drawn on a bare PCB');
  if (pa.key === pb.key) return fail('A trace needs two different pads');
  const next = cloneDoc(doc);
  const id = nextId('t', next.traces.map((t) => t.id));
  next.traces.push({ id, boardId: board.id, a, b, via: via.slice(0, 16).map((v) => ({ x: Math.round(v.x), y: Math.round(v.y) })), ohms: Math.max(0, ohms) });
  return { ok: true, doc: next, id };
}

export function removeTrace(doc: BenchDoc, id: string): OpResult {
  if (!doc.traces.some((t) => t.id === id)) return fail('No such trace');
  const next = cloneDoc(doc);
  next.traces = next.traces.filter((t) => t.id !== id);
  return { ok: true, doc: next };
}

/** Toggles a cut in a stripboard track at a hole. */
export function toggleCut(doc: BenchDoc, padKey: string): OpResult {
  const sp = splitPadKey(padKey);
  const board = sp ? boardOf(doc, sp.boardId) : undefined;
  if (!sp || !board || board.kind !== 'stripboard') return fail('Track cuts only apply to stripboard');
  if (!boardPad(board, sp.padId)) return fail('No such hole');
  const next = cloneDoc(doc);
  const nb = boardOf(next, board.id)!;
  nb.cuts = nb.cuts.includes(sp.padId) ? nb.cuts.filter((c) => c !== sp.padId) : [...nb.cuts, sp.padId];
  return { ok: true, doc: next };
}

export function addExtraPad(doc: BenchDoc, boardId: string, world: { x: number; y: number }): OpResult {
  const board = boardOf(doc, boardId);
  if (!board || board.kind !== 'pcb') return fail('Extra pads go on a bare PCB');
  const lx = Math.round((world.x - board.x) / 5) * 5;
  const ly = Math.round((world.y - board.y) / 5) * 5;
  if (board.extraPads.some((e) => padKeyOfPcb(e) === `p${lx}_${ly}`)) return fail('Pad already there');
  if (board.extraPads.length >= 512) return fail('Too many pads');
  const next = cloneDoc(doc);
  boardOf(next, boardId)!.extraPads.push({ x: lx, y: ly });
  return { ok: true, doc: next };
}

/** Removes anything that references things that no longer exist. */
export function pruneDangling(doc: BenchDoc): BenchDoc {
  const partIds = new Set(doc.parts.map((p) => p.id));
  doc.joints = doc.joints.filter((j) => {
    if (!partIds.has(j.partId)) return false;
    const part = doc.parts.find((p) => p.id === j.partId)!;
    const fp = partFootprint(part);
    return Boolean(fp && j.pin < fp.pinCount && padUnderPin(doc, part, j.pin));
  });
  doc.bridges = doc.bridges.filter((b) => getPad(doc, b.a) && getPad(doc, b.b));
  doc.wires = doc.wires.filter((w) => endpointValid(doc, w.a) && endpointValid(doc, w.b));
  doc.traces = doc.traces.filter((t) => {
    const b = boardOf(doc, t.boardId);
    return Boolean(b && getPad(doc, t.a) && getPad(doc, t.b));
  });
  return doc;
}
