/**
 * Bench file save / load. Loading treats the file as hostile: nothing is spread or merged from the input,
 * every field is rebuilt from validated values, and all counts and sizes are bounded.
 */
import { COMPONENT_CATALOG } from '../engine/catalog.ts';
import type { ComponentType, PropValue } from '../engine/types.ts';
import { boardPad, createBoard } from './boards.ts';
import { isValidFootprintId } from './footprints.ts';
import { isPinEndpoint, MAX_BOARDS, MAX_PARTS, pruneDangling } from './model.ts';
import { LEGACY_BENCH_SCHEMA } from '../store/legacyName.ts';
import { BENCH_SCHEMA,type BenchDoc, emptyBenchDoc, splitPadKey } from './types.ts';
import { normalizeRotation } from './units.ts';

export const MAX_BENCH_BYTES = 1_000_000;
const MAX_LINKS = 2000;
const ID = /^[A-Za-z0-9_-]{1,32}$/;
const PROP_KEY = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

export function serializeBench(doc: BenchDoc): string {
  return JSON.stringify(doc, null, 2);
}

class Invalid extends Error {}

function check(cond: unknown, why: string): asserts cond {
  if (!cond) throw new Invalid(why);
}

function obj(v: unknown, what: string): Record<string, unknown> {
  check(v !== null && typeof v === 'object' && !Array.isArray(v), `${what} must be an object`);
  return v as Record<string, unknown>;
}

function list(v: unknown, max: number, what: string): unknown[] {
  check(Array.isArray(v) && v.length <= max, `${what} must be a list of at most ${max}`);
  return v;
}

function id(v: unknown, what: string): string {
  check(typeof v === 'string' && ID.test(v) && !FORBIDDEN.has(v), `bad ${what} id`);
  return v;
}

function num(v: unknown, lo: number, hi: number, what: string): number {
  check(typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi, `${what} out of range`);
  return v;
}

function coord(v: unknown): number {
  return Math.round(num(v, -1e6, 1e6, 'coordinate'));
}

function text(v: unknown, max: number): string {
  check(typeof v === 'string', 'expected text');
  return v.slice(0, max);
}

function endpoint(v: unknown): string {
  check(typeof v === 'string' && v.length <= 64, 'bad connection end');
  check(isPinEndpoint(v) || splitPadKey(v) !== null, 'bad connection end');
  return v;
}

function unique(ids: string[], what: string): void {
  check(new Set(ids).size === ids.length, `duplicate ${what} id`);
}

function readProps(v: unknown): Record<string, PropValue> {
  const src = obj(v, 'props');
  const keys = Object.keys(src);
  check(keys.length <= 64, 'too many properties');
  const out: Record<string, PropValue> = {};
  for (const key of keys) {
    check(PROP_KEY.test(key) && !FORBIDDEN.has(key), 'bad property name');
    const value = src[key];
    check(
      typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value)) ||
        (typeof value === 'string' && value.length <= 200_000),
      `bad value for property ${key}`,
    );
    out[key] = value;
  }
  return out;
}

function build(raw: unknown): BenchDoc {
  const root = obj(raw, 'file');
  const knownSchema = root.schema === BENCH_SCHEMA || root.schema === LEGACY_BENCH_SCHEMA;
  check(knownSchema && root.version === 1, 'not a workbench file');
  const doc = emptyBenchDoc(text(root.name, 80));

  for (const item of list(root.boards, MAX_BOARDS, 'boards')) {
    const b = obj(item, 'board');
    const kind = b.kind;
    check(
      kind === 'perfboard' || kind === 'stripboard' || kind === 'breadboard' || kind === 'pcb' || kind === 'adapter',
      'unknown board kind',
    );
    const board = createBoard(
      id(b.id, 'board'),
      {
        kind,
        name: text(b.name, 40),
        cols: kind === 'adapter' ? undefined : num(b.cols, 1, 1000, 'cols'),
        rows: kind === 'adapter' ? undefined : num(b.rows, 1, 1000, 'rows'),
        strips: b.strips === 'v' ? 'v' : 'h',
        adapterFor: kind === 'adapter' && isValidFootprintId(b.adapterFor) ? b.adapterFor : undefined,
      },
      coord(b.x),
      coord(b.y),
    );
    check(!('error' in board), 'bad adapter board');
    board.cuts = list(b.cuts, 4800, 'cuts').filter(
      (c): c is string => typeof c === 'string' && kind === 'stripboard' && boardPad(board, c) !== null,
    );
    board.extraPads = list(b.extraPads, 512, 'pads').map((p) => {
      const v = obj(p, 'pad');
      return { x: coord(v.x), y: coord(v.y) };
    });
    doc.boards.push(board);
  }
  unique(doc.boards.map((b) => b.id), 'board');

  for (const item of list(root.parts, MAX_PARTS, 'parts')) {
    const p = obj(item, 'part');
    check(typeof p.type === 'string' && Object.prototype.hasOwnProperty.call(COMPONENT_CATALOG, p.type), 'unknown part type');
    check(isValidFootprintId(p.footprintId), 'unknown footprint');
    doc.parts.push({
      id: id(p.id, 'part'),
      label: text(p.label, 24),
      type: p.type as ComponentType,
      props: readProps(p.props),
      footprintId: p.footprintId,
      x: coord(p.x),
      y: coord(p.y),
      rotation: normalizeRotation(num(p.rotation, 0, 360, 'rotation')),
    });
  }
  unique(doc.parts.map((p) => p.id), 'part');

  for (const item of list(root.joints, 20_000, 'joints')) {
    const j = obj(item, 'joint');
    doc.joints.push({
      partId: id(j.partId, 'part'),
      pin: Math.floor(num(j.pin, 0, 255, 'pin')),
      quality: j.quality === 'cold' ? 'cold' : 'good',
    });
  }
  for (const item of list(root.bridges, MAX_LINKS, 'bridges')) {
    const b = obj(item, 'bridge');
    doc.bridges.push({ id: id(b.id, 'bridge'), a: endpoint(b.a), b: endpoint(b.b) });
  }
  for (const item of list(root.wires, MAX_LINKS, 'wires')) {
    const w = obj(item, 'wire');
    doc.wires.push({
      id: id(w.id, 'wire'),
      a: endpoint(w.a),
      b: endpoint(w.b),
      color: typeof w.color === 'string' && COLOR.test(w.color) ? w.color : '#e5e7eb',
      ohms: num(w.ohms, 0, 1e9, 'wire resistance'),
    });
  }
  for (const item of list(root.traces, MAX_LINKS, 'traces')) {
    const t = obj(item, 'trace');
    doc.traces.push({
      id: id(t.id, 'trace'),
      boardId: id(t.boardId, 'board'),
      a: endpoint(t.a),
      b: endpoint(t.b),
      via: list(t.via, 16, 'waypoints').map((p) => {
        const v = obj(p, 'waypoint');
        return { x: coord(v.x), y: coord(v.y) };
      }),
      ohms: num(t.ohms, 0, 1e9, 'trace resistance'),
    });
  }
  return pruneDangling(doc);
}

export function parseBench(json: string): { doc: BenchDoc } | { error: string } {
  if (typeof json !== 'string' || json.length > MAX_BENCH_BYTES) return { error: 'File is too large' };
  try {
    return { doc: build(JSON.parse(json) as unknown) };
  } catch (err) {
    return { error: err instanceof Invalid ? `Invalid bench file: ${err.message}` : 'Invalid bench file' };
  }
}
