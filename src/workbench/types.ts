import type { ComponentType, PropValue } from '../engine/types.ts';
import type { Rotation, Vec } from './units.ts';

export const BENCH_SCHEMA = 'eleclyra.bench.v1' as const;

export type BoardKind = 'perfboard' | 'stripboard' | 'breadboard' | 'pcb' | 'adapter';

export interface BenchBoard {
  id: string;
  kind: BoardKind;
  name: string;
  /** Position of hole (0,0) (grid boards) / top-left corner (pcb) in bench units */
  x: number;
  y: number;
  /** Holes across (grid boards) / 2.54 mm cells across (pcb) */
  cols: number;
  rows: number;
  /** Stripboard copper direction: 'h' = strips run along rows, 'v' = along columns */
  strips: 'h' | 'v';
  /** Stripboard track cuts, as hole ids (e.g. "c4r2") */
  cuts: string[];
  /** Extra stand-alone copper pads placed by the user on a bare PCB, board-local coordinates */
  extraPads: Vec[];
  /** Adapter boards: the SMD footprint whose landing pattern is broken out to 2.54 mm holes */
  adapterFor?: string;
}

export interface BenchPart {
  id: string;
  label: string;
  type: ComponentType;
  props: Record<string, PropValue>;
  footprintId: string;
  /** World position of pin 1 (footprint origin), bench units */
  x: number;
  y: number;
  rotation: Rotation;
}

export type JointQuality = 'good' | 'cold';

/** A solder joint between a part pin and the pad/hole directly beneath it. */
export interface BenchJoint {
  partId: string;
  /** Footprint pad index (0-based) */
  pin: number;
  quality: JointQuality;
}

/** A blob of solder across two adjacent pads. */
export interface BenchBridge {
  id: string;
  /** Pad keys (`boardId:padId`) */
  a: string;
  b: string;
}

/** A flying jumper wire soldered between any two pads. */
export interface BenchWire {
  id: string;
  a: string;
  b: string;
  color: string;
  /** Wire resistance in ohms; 0 = ideal */
  ohms: number;
}

/** A copper trace on a bare PCB between two of its pads. */
export interface BenchTrace {
  id: string;
  boardId: string;
  a: string;
  b: string;
  /** Intermediate waypoints (bench world coordinates) */
  via: Vec[];
  ohms: number;
}

export interface BenchDoc {
  schema: typeof BENCH_SCHEMA;
  version: 1;
  name: string;
  boards: BenchBoard[];
  parts: BenchPart[];
  joints: BenchJoint[];
  bridges: BenchBridge[];
  wires: BenchWire[];
  traces: BenchTrace[];
}

export type DiagnosticSeverity = 'info' | 'warn' | 'error';

export interface BenchDiagnostic {
  severity: DiagnosticSeverity;
  code: string;
  message: string;
  partId?: string;
  pin?: number;
  padKey?: string;
}

/** Resistance used for a cold (dry) solder joint */
export const COLD_JOINT_OHMS = 5000;

export function emptyBenchDoc(name = 'Untitled Bench'): BenchDoc {
  return {
    schema: BENCH_SCHEMA,
    version: 1,
    name,
    boards: [],
    parts: [],
    joints: [],
    bridges: [],
    wires: [],
    traces: [],
  };
}

export function padKeyOf(boardId: string, padId: string): string {
  return `${boardId}:${padId}`;
}

export function splitPadKey(key: string): { boardId: string; padId: string } | null {
  const i = key.indexOf(':');
  if (i <= 0 || i === key.length - 1) return null;
  return { boardId: key.slice(0, i), padId: key.slice(i + 1) };
}

export function pinKeyOf(partId: string, pin: number): string {
  return `${partId}.${pin}`;
}
