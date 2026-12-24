import { create } from 'zustand';
import { isDebugStateMessage, type DebugCommand, type DebugInMessage, type DebugState } from './protocol.ts';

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
  toggleBreakpoint: (componentId: string, line: number) => void;
  watch: (componentId: string) => void;
  command: (componentId: string, command: DebugCommand) => void;
}

export const useDebuggerStore = create<DebuggerStore>((set, get) => ({
  states: {},
  breakpoints: {},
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
