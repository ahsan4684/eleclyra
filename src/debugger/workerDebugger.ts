import { McuInstance } from '../engine/mcu/mcuInstance.ts';
import { SketchCapableMcu } from '../engine/mcu/sketchMcu.ts';
import type { VirtualMCU } from '../engine/mcu/virtualMcu.ts';
import type { SimulationKernel } from '../engine/worker/simKernel.ts';
import { isDebugInMessage, type DebugStateMessage } from './protocol.ts';
import { DebugSession } from './session.ts';

export interface DebuggerHost {
  kernel(): SimulationKernel | null;
  post(msg: DebugStateMessage): void;
  /** Starts or stops the simulation loop */
  setRunning(running: boolean): void;
  emitSnapshot(): void;
}

/** Worker side of the debugger: owns the sessions and answers debug messages */
export function createWorkerDebugger(host: DebuggerHost) {
  const sessions = new Map<string, DebugSession>();
  let lastPost = 0;

  const hook = {
    beforeAdvance(mcus: ReadonlyMap<string, VirtualMCU>): void {
      for (const s of sessions.values()) {
        const found = mcus.get(s.componentId);
        // AVR and RP2040 boards run sketches on an inner built-in core; uploaded binaries have none
        const mcu = found instanceof SketchCapableMcu ? found['sketch'] : found;
        s.attach(mcu instanceof McuInstance ? mcu : null);
      }
    },
    shouldStop: () => [...sessions.values()].some((s) => s.hasStop),
  };

  const sync = () => {
    const k = host.kernel();
    if (!k || sessions.size === 0) return;
    k.debug = hook;
    hook.beforeAdvance(k['mcus']);
  };

  const post = (s: DebugSession, stopped = false) => host.post({ type: 'debug_state', state: s.snapshot(), stopped });

  /** Reports breakpoint hits; true when the simulation has to stop */
  const takeStops = (): boolean => {
    let any = false;
    for (const s of sessions.values()) {
      if (!s.takeStop()) continue;
      any = true;
      post(s, true);
    }
    return any;
  };

  return {
    /** True when the message was a debugger message (and has been handled) */
    handle(msg: unknown): boolean {
      if (!isDebugInMessage(msg)) return false;
      let s = sessions.get(msg.componentId);
      if (!s) sessions.set(msg.componentId, (s = new DebugSession(msg.componentId)));
      sync();
      if (msg.type === 'debug_breakpoints') s.setBreakpoints(msg.lines);
      else {
        s.command(msg.command);
        if (msg.command === 'pause') {
          host.setRunning(false);
          host.emitSnapshot();
          post(s, true);
          return true;
        }
        host.setRunning(true);
      }
      post(s);
      return true;
    },

    /** Call with every ordinary simulation message before it is processed */
    before(msg: { type: string; running?: boolean }): void {
      if ((msg.type === 'set_running' && msg.running) || msg.type === 'step_once') {
        for (const s of sessions.values()) if (s.held) s.command('continue');
      }
      sync();
    },

    /** ... and after it */
    after(msg: { type: string; running?: boolean; resetState?: boolean; document?: { components: Array<{ id: string; props: Record<string, unknown> }> } }): void {
      if (msg.type === 'load_circuit' && msg.resetState) {
        // another circuit reuses ids such as mcu1: forget sessions whose sketch is gone
        for (const [id, s] of sessions) {
          const comp = msg.document?.components.find((c) => c.id === id);
          if (s.program && comp?.props.code !== s.program.source) {
            s.attach(null);
            sessions.delete(id);
          }
        }
      }
      sync();
      if (msg.type === 'set_running' && !msg.running) for (const s of sessions.values()) if (!s.held) s.command('pause');
      if (!takeStops() && msg.type !== 'load_circuit') for (const s of sessions.values()) post(s);
    },

    /** After each frame; true when a breakpoint or finished step must stop the run */
    afterTick(): boolean {
      const stopped = takeStops();
      if (!stopped && performance.now() - lastPost > 250) {
        lastPost = performance.now();
        for (const s of sessions.values()) post(s);
      }
      return stopped;
    },

    /** Stepping runs at least at real time, so slow-motion presets do not stall it */
    speed(speed: number): number {
      return [...sessions.values()].some((s) => s.stepping) ? Math.max(1, speed) : speed;
    },
  };
}
