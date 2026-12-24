/**
 * "Build from current schematic": every part gets its own columns on a breadboard, then each net is wired
 * with jumpers. Ground and the first supply's positive node go on the power rails.
 */
import { getComponentDef } from '../engine/catalog.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import { compileNetlist } from '../engine/netlist.ts';
import type { CircuitDocument, PlacedComponent } from '../engine/types.ts';
import { boardPad } from '../workbench/boards.ts';
import { defaultFootprintId, resolvePartFootprint } from '../workbench/footprints.ts';
import { addBoard, padUnderPin, partBounds, placePart } from '../workbench/model.ts';
import { type BenchDoc, pinKeyOf } from '../workbench/types.ts';
import { PITCH_254, type Rotation } from '../workbench/units.ts';
import {
  addJumper,
  endpointPos,
  freeHole,
  isOffBoardFootprint,
  newBreadboard,
  occupancy,
  offBoardSpot,
  placeOnBoard,
} from './model.ts';

export interface BuildResult {
  doc: BenchDoc;
  /** Schematic component id -> breadboard part id */
  partOf: Record<string, string>;
  notes: string[];
}

const MAX_COLS = 80;
const SOURCES = new Set(['dc_source', 'battery', 'solar_cell', 'func_gen']);

export function breadboardFootprint(comp: Pick<PlacedComponent, 'type'>, pinCount: number): string {
  // A one-pin ground tag only needs a single hole.
  return comp.type === 'ground' ? 'HDR-1' : defaultFootprintId({ type: comp.type, pinCount });
}

interface Lead {
  ep: string;
  x: number;
  /** 't' = upper half of a board, 'b' = lower half, null = beside the board */
  half: 't' | 'b' | null;
  boardId: string | null;
}

export function buildFromSchematic(
  source: CircuitDocument,
  customIcs: Record<string, CustomIcDefinition> = {},
): BuildResult | { error: string } {
  if (source.components.length === 0) return { error: 'The schematic is empty' };
  const ics = { ...(source.customIcs ?? {}), ...customIcs };
  const netlist = compileNetlist(source.components, source.wires, ics);
  const notes: string[] = [];
  const partOf: Record<string, string> = {};
  let doc = newBreadboard(MAX_COLS, source.name.slice(0, 80));

  const pinsOf = (c: PlacedComponent) => getComponentDef(c, ics).pins.map((p) => p.id);
  const ordered = source.components
    .filter((c) => c.type !== 'ground')
    .sort((a, b) => a.x - b.x || a.y - b.y);

  // ------------------------------------------------------------------ parts on the board
  let boardIndex = 0;
  const cursor = { t: 2, b: 2 };
  const offBoard: PlacedComponent[] = [];
  const footprints = new Map<string, string>();
  for (const comp of ordered) {
    const footprintId = breadboardFootprint(comp, pinsOf(comp).length);
    const resolved = resolvePartFootprint(footprintId, pinsOf(comp), { type: comp.type });
    if ('error' in resolved) {
      notes.push(`${comp.label} left out: too many pins for a breadboard`);
      continue;
    }
    footprints.set(comp.id, footprintId);
    if (isOffBoardFootprint(footprintId)) {
      offBoard.push(comp);
      continue;
    }
    const fp = resolved.footprint;
    const dip = fp.family === 'DIP';
    const wide = dip && (fp.pads[fp.pinCount - 1]?.x ?? 0) > 3 * PITCH_254;
    const rotation: Rotation = dip ? 270 : 0;
    const probe = partBounds({ footprintId, x: 0, y: 0, rotation })!;
    const minCol = Math.floor(probe.x0 / PITCH_254);

    let placed = false;
    for (let attempt = 0; attempt < 2 && !placed; attempt++) {
      const board = doc.boards[boardIndex]!;
      const half: 't' | 'b' = dip || fp.bodyKind === 'to220' || cursor.t <= cursor.b ? 't' : 'b';
      const row = dip ? (wide ? 6 : 5) : half === 't' ? 2 : 7;
      for (let col = dip ? Math.max(cursor.t, cursor.b) : cursor[half]; col < board.cols && !placed; col++) {
        const pin1 = boardPad(board, `c${col - Math.min(0, minCol)}r${row}`);
        if (!pin1) break;
        const r = placePart(doc, { type: comp.type, label: comp.label.slice(0, 24), props: comp.props, footprintId }, pin1, rotation, { snap: false });
        if (!r.ok) continue;
        const part = r.doc.parts[r.doc.parts.length - 1]!;
        if (fp.pads.some((_, i) => !padUnderPin(r.doc, part, i))) continue;
        doc = r.doc;
        partOf[comp.id] = part.id;
        placed = true;
        const next = Math.ceil((partBounds(part)!.x1 - board.x) / PITCH_254) + 1;
        if (dip) cursor.t = cursor.b = next;
        else cursor[half] = next;
      }
      if (!placed && attempt === 0) {
        const added = addBoard(doc, { kind: 'breadboard', cols: MAX_COLS, name: `Breadboard ${doc.boards.length + 1}` });
        if (!added.ok) break;
        doc = added.doc;
        boardIndex++;
        cursor.t = cursor.b = 2;
      }
    }
    if (!placed) notes.push(`${comp.label} left out: no room for it`);
  }

  // A single board only needs to be as long as the parts on it.
  if (doc.boards.length === 1) doc.boards[0]!.cols = Math.max(30, Math.min(MAX_COLS, Math.max(cursor.t, cursor.b) + 2));

  // ------------------------------------------------------------------ parts beside the board
  for (const comp of offBoard) {
    const footprintId = footprints.get(comp.id)!;
    const r = placeOnBoard(doc, { type: comp.type, label: comp.label.slice(0, 24), props: comp.props, footprintId }, offBoardSpot(doc, footprintId));
    if (!r.ok) {
      notes.push(`${comp.label} left out: ${r.error}`);
      continue;
    }
    doc = r.doc;
    partOf[comp.id] = r.id!;
  }

  // ------------------------------------------------------------------ nets
  const nets = new Map<number, Array<{ partId: string; pin: number }>>();
  for (const comp of ordered) {
    const partId = partOf[comp.id];
    if (!partId) continue;
    const resolved = resolvePartFootprint(footprints.get(comp.id)!, pinsOf(comp), { type: comp.type });
    if ('error' in resolved) continue;
    resolved.pinIds.forEach((pinId, pin) => {
      const node = pinId === null ? undefined : netlist.pinToNode[`${comp.id}:${pinId}`];
      if (node === undefined) return;
      const list = nets.get(node) ?? [];
      list.push({ partId, pin });
      nets.set(node, list);
    });
  }

  const supply = ordered.find((c) => SOURCES.has(c.type) && partOf[c.id]);
  const powerNet = supply ? netlist.pinToNode[`${supply.id}:pos`] : undefined;
  const grounds = source.components.filter((c) => c.type === 'ground');
  const groundNet = nets.has(0) || grounds.length > 0 ? 0 : supply ? netlist.pinToNode[`${supply.id}:neg`] : undefined;

  const taken = occupancy(doc);
  const lead = (partId: string, pin: number): Lead => {
    const part = doc.parts.find((p) => p.id === partId)!;
    const pad = padUnderPin(doc, part, pin);
    if (!pad) return { ep: `@${pinKeyOf(partId, pin)}`, x: endpointPos(doc, `@${pinKeyOf(partId, pin)}`)?.x ?? 0, half: null, boardId: null };
    return { ep: pad.key, x: pad.x, half: Number(/r(\d+)$/.exec(pad.id)?.[1] ?? 0) < 5 ? 't' : 'b', boardId: pad.boardId };
  };
  /** Claims a free hole connected to the lead (lead terminals beside the board take the wire directly). */
  const tap = (l: Lead): string | null => {
    if (l.half === null) return l.ep;
    const key = freeHole(doc, taken, l.ep);
    if (key) taken.set(key, 'wire');
    return key;
  };
  const railHole = (boardId: string, line: string, x: number): string | null => {
    const board = doc.boards.find((b) => b.id === boardId)!;
    const col = Math.max(0, Math.min(board.cols - 1, Math.round((x - board.x) / PITCH_254)));
    const key = freeHole(doc, taken, `${boardId}:${line}c${col}`);
    if (key) taken.set(key, 'wire');
    return key;
  };
  let failed = 0;
  const jumper = (a: string | null, b: string | null, color?: string) => {
    const r = a && b ? addJumper(doc, a, b, color) : null;
    if (r?.ok) doc = r.doc;
    else failed++;
  };

  /** Puts a net on one rail line ('0' = +, '1' = -), bridging every rail strip it uses. */
  const toRail = (node: number, line: '0' | '1', groundSymbol: boolean) => {
    const leads = (nets.get(node) ?? []).map((n) => lead(n.partId, n.pin));
    if (leads.length + (groundSymbol ? 1 : 0) < 2) return;
    const color = line === '0' ? '#ef4444' : '#1f2937';
    const first = doc.boards[0]!.id;
    const used = new Set<string>();
    if (groundSymbol) {
      const hole = railHole(first, `t${line}`, doc.boards[0]!.x);
      const pad = hole ? boardPad(doc.boards[0]!, hole.slice(hole.indexOf(':') + 1)) : null;
      const r = pad
        ? placePart(doc, { type: 'ground', label: grounds[0]!.label.slice(0, 24), props: grounds[0]!.props, footprintId: 'HDR-1' }, pad, 0, { snap: false })
        : null;
      if (r?.ok) {
        doc = r.doc;
        for (const g of grounds) partOf[g.id] = r.id!;
        used.add(`${first}:t${line}`);
      }
    }
    for (const l of leads) {
      const boardId = l.boardId ?? first;
      const rail = `${l.half ?? 't'}${line}`;
      used.add(`${boardId}:${rail}`);
      jumper(tap(l), railHole(boardId, rail, l.x), color);
    }
    // Join the separate rail strips this net uses.
    const strips = [...used];
    strips.slice(1).forEach((strip) => {
      const [a, lineA] = strips[0]!.split(':') as [string, string];
      const [b, lineB] = strip.split(':') as [string, string];
      const x = (id: string) => doc.boards.find((q) => q.id === id)!.cols * PITCH_254;
      jumper(railHole(a, lineA, x(a)), railHole(b, lineB, x(b)), color);
    });
  };

  if (groundNet !== undefined) toRail(groundNet, '1', grounds.length > 0);
  if (powerNet !== undefined && powerNet !== groundNet) toRail(powerNet, '0', false);
  for (const [node, members] of nets) {
    if (node === groundNet || node === powerNet || members.length < 2) continue;
    const leads = members.map((n) => lead(n.partId, n.pin)).sort((a, b) => a.x - b.x);
    // A chain needs at most two free holes per strip.
    for (let i = 1; i < leads.length; i++) jumper(tap(leads[i - 1]!), tap(leads[i]!));
  }
  if (failed > 0) notes.push(`${failed} connection${failed > 1 ? 's' : ''} could not be wired (strip full)`);
  if (doc.parts.length === 0) return { error: 'Nothing in this schematic fits on a breadboard' };
  return { doc, partOf, notes };
}
