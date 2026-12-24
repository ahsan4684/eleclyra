import { create } from 'zustand';
import { isDebugStateMessage, type DebugCommand, type DebugInMessage, type DebugState, type DebugVar } from './protocol.ts';

interface WorkerLike {
  postMessage(msg: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}

let worker: WorkerLike | null = null;
let setRunning: (running: boolean) => void = () => {};

const post = (msg: DebugInMessage) => worker?.postMessage(msg);

interface DebuggerStore {
  states: Record<string, DebugState>;
  breakpoints: Record<string, number[]>;
  /** Variable names (or `name[2]`) the user wants to keep in view */
  watches: Record<string, string[]>;
  addWatch: (componentId: string, expression: string) => void;
  removeWatch: (componentId: string, expression: string) => void;
  toggleBreakpoint: (componentId: string, line: number) => void;
  watch: (componentId: string) => void;
  command: (componentId: string, command: DebugCommand) => void;
}

export const useDebuggerStore = create<DebuggerStore>((set, get) => ({
  states: {},
  breakpoints: {},
  watches: {},
  addWatch: (componentId, expression) => {
    const text = expression.replace(/\s+/g, '');
    const cur = get().watches[componentId] ?? [];
    if (text && !cur.includes(text)) set({ watches: { ...get().watches, [componentId]: [...cur, text] } });
  },
  removeWatch: (componentId, expression) =>
    set({ watches: { ...get().watches, [componentId]: (get().watches[componentId] ?? []).filter((w) => w !== expression) } }),
  toggleBreakpoint: (componentId, line) => {
    const cur = get().breakpoints[componentId] ?? [];
    const lines = cur.includes(line) ? cur.filter((l) => l !== line) : [...cur, line];
    set({ breakpoints: { ...get().breakpoints, [componentId]: lines } });
    post({ type: 'debug_breakpoints', componentId, lines });
  },
  watch: (componentId) => post({ type: 'debug_breakpoints', componentId, lines: get().breakpoints[componentId] ?? [] }),
  command: (componentId, command) => {
    if (command !== 'pause') setRunning(true);
    post({ type: 'debug_command', componentId, command });
  },
}));

/** The value of a watched name or array element: a local hides a global of the same name */
export function watchValue(state: DebugState | undefined, expression: string): DebugVar | null {
  const m = /^([A-Za-z_]\w*)(?:\[(\d+)\])?$/.exec(expression);
  if (!state || !m) return null;
  const found = [...state.locals].reverse().find((v) => v.name === m[1]) ?? state.globals.find((v) => v.name === m[1]);
  if (!found || m[2] === undefined) return found ?? null;
  const value = found.values[Number(m[2])];
  if (!found.isArray || value === undefined) return null;
  return { name: expression, values: [value], isArray: false, set: found.set };
}

/** Connects the debugger to the simulation worker (call once, when it is created) */
export function attachDebugger(target: WorkerLike, onRunning: (running: boolean) => void): void {
  worker = target;
  setRunning = onRunning;
  target.addEventListener('message', ({ data }) => {
    if (!isDebugStateMessage(data)) return;
    const { state, stopped } = data;
    useDebuggerStore.setState((s) => ({
      states: { ...s.states, [state.componentId]: state },
      // the worker drops breakpoints when another circuit is loaded
      breakpoints: { ...s.breakpoints, [state.componentId]: state.breakpoints.map((b) => b.line) },
    }));
    if (stopped) onRunning(false);
  });
}
