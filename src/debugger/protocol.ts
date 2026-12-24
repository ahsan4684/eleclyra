export type DebugCommand = 'continue' | 'pause' | 'step' | 'over' | 'out';

export type DebugInMessage =
  | { type: 'debug_command'; componentId: string; command: DebugCommand }
  | { type: 'debug_breakpoints'; componentId: string; lines: number[] };

export interface DebugVar {
  name: string;
  values: number[];
  isArray: boolean;
  /** Set for string pointers */
  text?: string;
  /** `text` is a number (float), so it is shown without quotes */
  numeric?: boolean;
  /** False before the declaration has run */
  set: boolean;
}

export interface DebugState {
  componentId: string;
  status: 'running' | 'paused' | 'halted';
  reason: 'breakpoint' | 'step' | 'pause' | 'end' | null;
  line: number | null;
  pc: number;
  /** Requested line -> line that really has code (null: none at or after it) */
  breakpoints: Array<{ line: number; bound: number | null }>;
  stack: Array<{ name: string; line: number | null }>;
  locals: DebugVar[];
  globals: DebugVar[];
  registers: number[];
  pins: Array<{ pinId: string; label: string; mode: 'in' | 'pullup' | 'out' | 'pwm'; high: boolean; duty: number }>;
}

export interface DebugStateMessage {
  type: 'debug_state';
  state: DebugState;
  /** True when the debugger itself just stopped the simulation */
  stopped: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const COMMANDS = ['continue', 'pause', 'step', 'over', 'out'];

export function isDebugInMessage(m: unknown): m is DebugInMessage {
  if (!isObj(m) || typeof m.componentId !== 'string' || m.componentId.length > 256) return false;
  if (m.type === 'debug_command') return COMMANDS.includes(m.command as string);
  return (
    m.type === 'debug_breakpoints' &&
    Array.isArray(m.lines) &&
    m.lines.length <= 500 &&
    m.lines.every((l) => Number.isInteger(l) && (l as number) > 0)
  );
}

export function isDebugStateMessage(m: unknown): m is DebugStateMessage {
  if (!isObj(m) || m.type !== 'debug_state' || !isObj(m.state)) return false;
  const s = m.state;
  return (
    typeof s.componentId === 'string' &&
    typeof s.status === 'string' &&
    typeof s.pc === 'number' &&
    [s.breakpoints, s.stack, s.locals, s.globals, s.registers, s.pins].every(Array.isArray)
  );
}
