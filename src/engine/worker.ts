import { lockdownRealm } from '../security/realmLockdown.ts';
import { createWorkerDebugger } from '../debugger/workerDebugger.ts';
import { isValidWorkerInMessage } from '../security/workerMessages.ts';
import { DEFAULT_PROBE_COLORS } from './presets.ts';
import type { CircuitDocument } from './types.ts';
import type { SerializedSimSnapshot, WorkerInMessage, WorkerOutMessage } from './worker/protocol.ts';
import { SimulationKernel } from './worker/simKernel.ts';

void DEFAULT_PROBE_COLORS;

let kernel: SimulationKernel | null = null;
let running = false;
let speed = 1.0;
let lastWallTime = performance.now();
let stepsThisSecond = 0;
let lastStepCounter = 0;
let stepsPerSec = 0;
let workerLoadPct = 0;
let deliveredFraction = 1;
let lastFpsSample = performance.now();
let timerId: ReturnType<typeof setTimeout> | null = null;

function emitSnapshot(snap: ReturnType<SimulationKernel['getSnapshot']>): void {
  // Copy into transferable ArrayBuffers so worker -> UI transfer is zero-copy
  const vCopy = new Float64Array(snap.nodeVoltages);
  const wCopy = new Float64Array(snap.wireCurrents);

  const payload: SerializedSimSnapshot = {
    simTime: snap.simTime,
    stepCount: snap.stepCount,
    converged: snap.converged,
    nrIterations: snap.nrIterations,
    running,
    speed,
    achievedSpeed: running ? speed * deliveredFraction : speed,
    stepsPerSec,
    workerLoadPct,
    nodeVoltages: vCopy.buffer,
    wireCurrents: wCopy.buffer,
    pinToNode: snap.netlist.pinToNode,
    wireToNode: snap.netlist.wireToNode,
    junctions: snap.netlist.junctions,
    componentTelemetry: snap.componentTelemetry,
    mcuStates: snap.mcuStates,
    fpgaStates: snap.fpgaStates,
    probeFrames: snap.probeFrames,
    logicChannels: snap.logicChannels,
    logicSamples: snap.logicSamples,
    diagnostics: snap.netlist.diagnostics,
  };

  const msg: WorkerOutMessage = { type: 'snapshot', payload };
  self.postMessage(msg, [vCopy.buffer, wCopy.buffer]);
}

const debug = createWorkerDebugger({
  kernel: () => kernel,
  post: (msg) => self.postMessage(msg),
  setRunning: (r) => {
    running = r;
    ensureLoop();
  },
  emitSnapshot: () => {
    if (kernel) emitSnapshot(kernel.getSnapshot());
  },
});

function tick(): void {
  timerId = null;
  if (!running || !kernel) return;

  const now = performance.now();
  const wallDt = Math.min(0.033, Math.max(0.004, (now - lastWallTime) / 1000));
  lastWallTime = now;

  const targetSimDt = wallDt * debug.speed(speed);
  const simBefore = kernel.simTime;
  const snap = kernel.advance(targetSimDt, 280, 11);
  // how much of the requested speed the frame really delivered (1 = all of it), smoothed
  const delivered = targetSimDt > 0 ? Math.min(1, (kernel.simTime - simBefore) / targetSimDt) : 1;
  deliveredFraction = deliveredFraction * 0.8 + delivered * 0.2;

  const busyMs = performance.now() - now;
  const instLoad = Math.min(100, Math.round((busyMs / 16.667) * 100));
  workerLoadPct = Math.round(workerLoadPct * 0.7 + instLoad * 0.3);

  stepsThisSecond += snap.stepCount - lastStepCounter;
  lastStepCounter = snap.stepCount;
  if (now - lastFpsSample >= 500) {
    stepsPerSec = Math.round((stepsThisSecond * 1000) / (now - lastFpsSample));
    stepsThisSecond = 0;
    lastFpsSample = now;
  }

  if (debug.afterTick()) running = false;
  emitSnapshot(snap);

  if (running) {
    // Schedule next frame (~60Hz)
    const elapsed = performance.now() - now;
    const delay = Math.max(1, Math.round(16 - elapsed));
    timerId = setTimeout(tick, delay);
  }
}

function ensureLoop(): void {
  if (running && timerId === null) {
    lastWallTime = performance.now();
    timerId = setTimeout(tick, 0);
  } else if (!running && timerId !== null) {
    clearTimeout(timerId);
    timerId = null;
  }
}

// Lock the realm *before* any user script can run: removes network/loader globals and disables
// string-to-code (Function/eval) so Custom IC scripts cannot escape their parameter shadowing.
lockdownRealm(globalThis as unknown as Record<string, unknown>);

self.onmessage = (event: MessageEvent<WorkerInMessage>) => {
  const msg = event.data;
  if (debug.handle(msg)) return;
  if (!isValidWorkerInMessage(msg)) return; // drop malformed / unknown messages
  debug.before(msg);
  switch (msg.type) {
    case 'load_circuit': {
      const doc: CircuitDocument = msg.document;
      if (!kernel) {
        kernel = new SimulationKernel(doc);
      } else {
        kernel.loadDocument(doc, msg.resetState);
      }
      if (msg.resetState) {
        lastStepCounter = 0;
        stepsThisSecond = 0;
        stepsPerSec = 0;
        workerLoadPct = 0;
      }
      // Run one small initialization tick if paused on fresh circuit so initial DC/LED/netlist diagnostics show up immediately
      if (!running) {
        const snap = kernel.advance(msg.resetState ? 1e-4 : 1e-5, 1, 8);
        emitSnapshot(snap);
      }
      break;
    }

    case 'set_running': {
      running = msg.running;
      if (!running) {
        workerLoadPct = 0;
        stepsPerSec = 0;
      }
      if (!running && kernel) {
        emitSnapshot(kernel.getSnapshot());
      }
      ensureLoop();
      break;
    }

    case 'set_speed': {
      speed = Math.max(0.0005, Math.min(20, msg.speed));
      break;
    }

    case 'step_once': {
      if (!kernel) break;
      running = false;
      ensureLoop();
      const dt = msg.dt ?? kernel.chooseSubStep(1e-4);
      const snap = kernel.advance(dt, 1, 10);
      emitSnapshot(snap);
      break;
    }

    case 'reset_sim': {
      if (!kernel) break;
      kernel.reset();
      lastStepCounter = 0;
      stepsThisSecond = 0;
      stepsPerSec = 0;
      workerLoadPct = 0;
      const snap = kernel.advance(1e-5, 1, 8);
      emitSnapshot(snap);
      break;
    }

    case 'flash_mcu': {
      if (!kernel) break;
      kernel.flashMcu(msg.componentId, msg.code, msg.mode, msg.clockHz);
      if (!running) {
        emitSnapshot(kernel.getSnapshot());
      }
      break;
    }

    case 'flash_mcu_binary': {
      if (!kernel) break;
      kernel.flashMcuBinary(msg.componentId, msg.firmware, msg.clockHz);
      if (!running) {
        emitSnapshot(kernel.getSnapshot());
      }
      break;
    }

    case 'serial_write': {
      if (!kernel) break;
      kernel.serialWrite(msg.componentId, msg.text);
      break;
    }

    case 'compile_fpga': {
      if (!kernel) break;
      kernel.compileFpga(msg.componentId, msg.verilog);
      if (!running) {
        emitSnapshot(kernel.getSnapshot());
      }
      break;
    }
  }
  debug.after(msg);
};

self.postMessage({ type: 'ready' } satisfies WorkerOutMessage);
