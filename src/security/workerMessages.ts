import { LIMITS } from './limits.ts';

/**
 * Shape validation for messages crossing the page <-> simulation Worker boundary.
 *
 * Dedicated workers have no `origin` to check (only their creating page can post to them), so the
 * defence is structural: unknown message types and malformed payloads are dropped instead of
 * reaching the kernel. The page never posts with a wildcard targetOrigin (there is no window.postMessage
 * use in this code base; Worker.postMessage has no targetOrigin).
 */

const MAX_ID = 256;

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}
function isId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_ID;
}

/** Returns true when `msg` is a well-formed WorkerInMessage. */
export function isValidWorkerInMessage(msg: unknown): boolean {
  if (!isObj(msg) || typeof msg.type !== 'string') return false;
  switch (msg.type) {
    case 'load_circuit': {
      const doc = msg.document;
      return (
        isObj(doc) &&
        Array.isArray(doc.components) &&
        Array.isArray(doc.wires) &&
        doc.components.length <= LIMITS.maxComponents &&
        doc.wires.length <= LIMITS.maxWires &&
        typeof msg.resetState === 'boolean'
      );
    }
    case 'set_running':
      return typeof msg.running === 'boolean';
    case 'set_speed':
      return isFiniteNum(msg.speed);
    case 'step_once':
      return msg.dt === undefined || (isFiniteNum(msg.dt) && msg.dt > 0 && msg.dt < 1);
    case 'reset_sim':
      return true;
    case 'flash_mcu':
      return (
        isId(msg.componentId) &&
        typeof msg.code === 'string' &&
        msg.code.length <= LIMITS.maxSourceChars * 4 &&
        (msg.mode === 'c' || msg.mode === 'asm') &&
        isFiniteNum(msg.clockHz)
      );
    case 'flash_mcu_binary': {
      const fw = msg.firmware;
      return (
        isId(msg.componentId) &&
        isFiniteNum(msg.clockHz) &&
        isObj(fw) &&
        (fw.format === 'hex' || fw.format === 'elf' || fw.format === 'bin') &&
        typeof fw.data === 'string' &&
        fw.data.length <= LIMITS.maxFirmwareBase64Chars
      );
    }
    case 'compile_fpga':
      return isId(msg.componentId) && typeof msg.verilog === 'string' && msg.verilog.length <= LIMITS.maxSourceChars * 4;
    default:
      return false;
  }
}

/** Page-side check for messages coming back from the worker (use before touching `payload`). */
export function isValidWorkerOutMessage(msg: unknown): boolean {
  if (!isObj(msg)) return false;
  if (msg.type === 'ready') return true;
  if (msg.type === 'snapshot') {
    const p = msg.payload;
    return (
      isObj(p) &&
      isFiniteNum(p.simTime) &&
      isFiniteNum(p.stepCount) &&
      p.nodeVoltages instanceof ArrayBuffer &&
      p.wireCurrents instanceof ArrayBuffer
    );
  }
  return false;
}
