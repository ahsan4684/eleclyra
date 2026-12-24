import { LIMITS } from '../../security/limits.ts';
import { createLoopBudget, instrumentLoops, type LoopBudget } from '../../security/loopGuard.ts';
import { compileScoped, lockdownRealm } from '../../security/realmLockdown.ts';
import type { MixedSignalDriver } from '../mna/mnaSolver.ts';
import type { CompiledNetlist, LogicValue, PlacedComponent, PropValue } from '../types.ts';
import type { CustomIcDefinition } from './types.ts';

export const HC_SR04_SCRIPT_TEMPLATE = `// HC-SR04 Ultrasonic Distance Sensor Behavioral Brain
// Trigger on TRIG (>=2V for >=10us) -> emits proportional ECHO pulse (58us/cm)
function onTick(pins, dt, state) {
  const vccOk = (pins.VCC - pins.GND) >= 3.0;
  if (!vccOk) {
    pins.ECHO = 0;
    return;
  }
  const trigHigh = pins.TRIG >= 2.0;
  if (trigHigh) {
    state.trigUs = (state.trigUs || 0) + dt * 1e6;
    if (state.trigUs >= 8) state.armed = true;
  } else {
    if (state.armed) {
      const distCm = Math.max(2, Math.min(400, Number(pins._param('distanceCm', 25))));
      state.echoRemSec = (distCm * 58) * 1e-6;
      state.armed = false;
    }
    state.trigUs = 0;
  }

  if ((state.echoRemSec || 0) > 0) {
    pins.ECHO = pins.VCC;
    state.echoRemSec -= dt;
  } else {
    pins.ECHO = 0;
  }
}
`;

export const DHT22_SCRIPT_TEMPLATE = `// DHT22 Digital Temp/Humidity 1-Wire Open-Drain Sensor
function onTick(pins, dt, state) {
  const vccOk = (pins.VDD - pins.GND) >= 3.0;
  if (!vccOk) {
    pins.DATA = 'Z';
    return;
  }
  if (pins.DATA < 1.0 && !state.txActive) {
    state.lowTime = (state.lowTime || 0) + dt;
  } else {
    if ((state.lowTime || 0) >= 0.0005 && !state.txActive) {
      state.txActive = true;
      state.bitTimer = 0;
    }
    state.lowTime = 0;
  }

  if (state.txActive) {
    state.bitTimer += dt;
    // Open-drain ACK pulse (~80us low) then release bus
    if (state.bitTimer < 0.00008) {
      pins.DATA = 0;
    } else {
      pins.DATA = 'Z';
      if (state.bitTimer > 0.0002) state.txActive = false;
    }
  } else {
    pins.DATA = 'Z';
  }
}
`;

export const DEFAULT_VERILOG_IC_TEMPLATE = `// Custom Behavioral Verilog IC
module custom_ic(
  input wire clk,
  input wire rst,
  input wire in0,
  input wire in1,
  output reg [1:0] q
);
  always @(posedge clk or posedge rst) begin
    if (rst) q <= 2'b00;
    else q <= q + {1'b0, in0 ^ in1};
  end
endmodule
`;

export const DEFAULT_SPICE_SUBCKT_TEMPLATE = `* Precision Differential Op-Amp Gain Stage
.subckt DIFF_AMP INP INN OUT GND
Rin INP INN 100k
Eamp MID GND INP INN 100k
Rout MID OUT 50
.ends
`;

interface CompiledScriptRunner {
  source: string;
  fn: (
    pins: Record<string, unknown>,
    dt: number,
    state: Record<string, number | boolean>,
    simTime: number,
    ...shadowedGlobals: undefined[]
  ) => unknown;
  error: string | null;
  /** CPU budget handle (loop guard); undefined for scripts that failed to compile. */
  budget?: LoopBudget;
}

/** Strips basic TypeScript annotations so JS/TS `onTick(pins, dt, state)` runs smoothly cleanly in Worker */
export function transpileLightTypeScript(src: string): string {
  // Collapse absurd whitespace runs first: several regexes below are quadratic on them (ReDoS).
  src = src.replace(/\s{256,}/g, '\n');
  return src
    .replace(/^\s*export\s+/gm, '')
    .replace(/\binterface\s+[A-Za-z_]\w*\s*\{[\s\S]*?\}/g, '')
    .replace(/\btype\s+[A-Za-z_]\w*\s*=\s*[^;\n]+;?/g, '')
    .replace(/(function\s+\w+\s*\()([^)]*)\)/g, (_m, head: string, params: string) => {
      const cleanParams = params
        .split(',')
        .map((p) => p.replace(/:\s*[^=,)]+/g, '').trim())
        .join(', ');
      return `${head}${cleanParams})`;
    })
    .replace(/\)\s*:\s*[A-Za-z_<>[\]|&\s{}.,]+(?=\s*\{)/g, ')')
    .replace(/(\b(?:const|let|var)\s+[A-Za-z_]\w*)\s*:\s*[^=;,\n]+/g, '$1')
    .replace(/\s+as\s+[A-Za-z_<>[\]|&\s]+/g, '');
}

/**
 * Identifiers shadowed (as `undefined` parameters) inside every script. This is only the *first*
 * layer; the realm lockdown (src/security/realmLockdown.ts) is what stops constructor-walking
 * escapes such as `pins.write.constructor('return self')()`.
 */
const SANDBOX_BLOCKED_NAMES = [
  'window',
  'self',
  'globalThis',
  'document',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'WebTransport',
  'EventSource',
  'Worker',
  'SharedWorker',
  'importScripts',
  'navigator',
  'location',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'caches',
  'BroadcastChannel',
  'MessageChannel',
  'postMessage',
  'addEventListener',
  'removeEventListener',
  'dispatchEvent',
  'setTimeout',
  'setInterval',
  'setImmediate',
  'queueMicrotask',
  'requestAnimationFrame',
  'Promise',
  'WebAssembly',
  'Atomics',
  'SharedArrayBuffer',
  'process',
  'require',
  'Function',
] as const;

interface ScriptCompiler {
  compile(params: readonly string[], body: string): (...args: any[]) => unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Present in a locked realm: puts the shared builtins back before source is examined. */
  restore?(): void;
}

let defaultCompiler: ScriptCompiler | null = null;

function isDedicatedWorkerScope(): boolean {
  const WGS = (globalThis as { WorkerGlobalScope?: new () => unknown }).WorkerGlobalScope;
  return typeof WGS === 'function' && globalThis instanceof (WGS as unknown as new () => object);
}

/**
 * Picks where script code may be created/executed:
 *  - dedicated Worker (the simulation worker): realm is locked down first, then compiled;
 *  - page main thread: parse-only (syntax check for the Studio); the returned function refuses to run;
 *  - Node (unit tests): scoped identifiers but no realm lockdown (tests exercise that via vm contexts).
 */
function getDefaultCompiler(): ScriptCompiler {
  if (defaultCompiler) return defaultCompiler;
  if (isDedicatedWorkerScope()) {
    defaultCompiler = lockdownRealm(globalThis as unknown as Record<string, unknown>);
  } else if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    defaultCompiler = {
      compile(params, body) {
        try {
          // Parse only. Never invoked on the main thread.
          new Function(...params, body);
        } catch (err) {
          // A CSP without 'unsafe-eval' (our production policy) blocks even parsing: that is fine.
          if (!(err instanceof EvalError)) throw err;
        }
        return () => {
          throw new Error('Custom IC scripts execute only inside the sandboxed simulation worker.');
        };
      },
    };
  } else {
    defaultCompiler = { compile: (params, body) => compileScoped(Function, params, body) };
  }
  return defaultCompiler;
}

/** Builds the vetted function body (policy-checked, loop-instrumented, strict mode). */
function buildScriptBody(source: string, guardName: string): string {
  if (source.length > LIMITS.maxScriptSourceChars) {
    throw new Error(`Script is too large (${source.length} > ${LIMITS.maxScriptSourceChars} characters)`);
  }
  if (/(?<![.$\w])eval\s*\(/.test(source)) {
    throw new Error('eval() is forbidden in sandboxed scripts');
  }
  const cleanJs = instrumentLoops(transpileLightTypeScript(source), guardName);
  const hasNamedOnTick = /\bfunction\s+onTick\b/.test(cleanJs);
  return hasNamedOnTick
    ? `'use strict';\n${cleanJs}\nreturn onTick(pins, dt, state, simTime);`
    : `'use strict';\n${cleanJs}`;
}

export function compileBehavioralScript(
  source: string,
  options: { compiler?: ScriptCompiler } = {},
): CompiledScriptRunner {
  try {
    const compiler = options.compiler ?? getDefaultCompiler();
    // First, so the policy checks below run on untampered builtins.
    compiler.restore?.();
    // Unguessable per compile, so a script cannot redeclare the guard to switch it off.
    const guardName = `$$eleclyraGuard_${Math.random().toString(36).slice(2, 10)}`;
    const body = buildScriptBody(source, guardName);
    const budget = createLoopBudget();
    const raw = compiler.compile(['pins', 'dt', 'state', 'simTime', guardName, ...SANDBOX_BLOCKED_NAMES], body);
    const fn: CompiledScriptRunner['fn'] = (pins, dt, state, simTime) => {
      budget.begin();
      return raw(pins, dt, state, simTime, budget.check);
    };
    return { source, fn, error: null, budget };
  } catch (err) {
    return {
      source,
      fn: () => undefined,
      error: describeError(err),
    };
  }
}

/** A script chooses what it throws: reading it must not be able to throw into the simulator. */
function describeError(err: unknown): string {
  try {
    return String(err instanceof Error ? err.message : err).slice(0, 500);
  } catch {
    return 'Script threw an unreadable error';
  }
}

interface PinOutputSpec {
  analogVoltage?: number;
  state: LogicValue;
  rOut: number;
  pullup?: boolean;
}

/**
 * Runtime manager executing sandboxed `onTick(pins, dt, state)` Custom ICs in the Web Worker.
 */
export class CustomScriptEngine {
  private compiledCache = new Map<string, CompiledScriptRunner>();
  private instanceStates = new Map<string, Record<string, number | boolean>>();

  reset(): void {
    this.instanceStates.clear();
    // Drop compiled runners so scripts disabled by the CPU guard get a fresh chance.
    this.compiledCache.clear();
  }

  private getRunner(icId: string, source: string): CompiledScriptRunner {
    const cached = this.compiledCache.get(icId);
    if (cached && cached.source === source) return cached;
    const compiled = compileBehavioralScript(source);
    this.compiledCache.set(icId, compiled);
    return compiled;
  }

  stepComponent(
    comp: PlacedComponent,
    ic: CustomIcDefinition,
    netlist: CompiledNetlist,
    nodeVoltages: Float64Array,
    dtSec: number,
    simTimeSec: number,
  ): { drivers: MixedSignalDriver[]; logicStates: Record<string, LogicValue>; error: string | null } {
    const src = String(comp.props.script ?? ic.script?.source ?? '');
    const runner = this.getRunner(comp.id + '::' + ic.id, src);
    if (runner.error) {
      return { drivers: [], logicStates: {}, error: runner.error };
    }

    let state = this.instanceStates.get(comp.id);
    if (!state) {
      state = {};
      this.instanceStates.set(comp.id, state);
    }

    const outputs = new Map<string, PinOutputSpec>();
    const readVoltages: Record<string, number> = {};
    for (const p of ic.pins) {
      const node = netlist.pinToNode[`${comp.id}:${p.id}`] ?? 0;
      readVoltages[p.id] = nodeVoltages[node] ?? 0;
    }

    // Script-supplied electrical values are clamped: NaN / 0 ohm / 1e300 V would poison the MNA matrix.
    const clampV = (v: number): number => (Number.isFinite(v) ? Math.max(-1e4, Math.min(1e4, v)) : 0);
    const clampR = (r: unknown): number => {
      const n = Number(r);
      return Number.isFinite(n) ? Math.max(0.01, Math.min(1e9, n)) : 30;
    };
    const assignPin = (pinId: string, val: unknown, rOutOverrideRaw?: number) => {
      const rOutOverride = rOutOverrideRaw === undefined ? undefined : clampR(rOutOverrideRaw);
      if (val === 'Z' || val === null || val === undefined) {
        outputs.set(pinId, { state: 'Z', rOut: 1e7 });
        return;
      }
      if (typeof val === 'number' && Number.isFinite(val)) {
        const cv = clampV(val);
        outputs.set(pinId, {
          analogVoltage: cv,
          state: cv >= 2.0 ? '1' : '0',
          rOut: rOutOverride ?? 30,
        });
        return;
      }
      if (typeof val === 'boolean') {
        const vdd = Number(comp.props.vdd ?? 5.0);
        outputs.set(pinId, {
          analogVoltage: val ? vdd : 0,
          state: val ? '1' : '0',
          rOut: rOutOverride ?? 30,
        });
        return;
      }
      if (val === '1' || val === '0') {
        const vdd = Number(comp.props.vdd ?? 5.0);
        outputs.set(pinId, {
          analogVoltage: val === '1' ? vdd : 0,
          state: val,
          rOut: rOutOverride ?? 30,
        });
        return;
      }
      if (typeof val === 'object') {
        const spec = val as Record<string, unknown>;
        if (spec.z || spec.hiZ) {
          outputs.set(pinId, { state: 'Z', rOut: 1e7, pullup: Boolean(spec.pullup) });
        } else {
          const v = clampV(Number(spec.voltage ?? spec.v ?? 0));
          outputs.set(pinId, {
            analogVoltage: v,
            state: v >= 2.0 ? '1' : '0',
            rOut: clampR(spec.resistance ?? spec.rOut ?? 30),
            pullup: Boolean(spec.pullup),
          });
        }
      }
    };

    const pinsObj: Record<string, unknown> = {
      _param: (key: string, fallback: number | string | boolean) => {
        // Own properties only: `_param('__proto__')` must not hand out a prototype object.
        const own = (o: Record<string, PropValue> | undefined) =>
          o && Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined;
        return own(comp.props) ?? own(ic.script?.defaultParams) ?? fallback;
      },
      write: (pinId: string, volts: number, rOut = 30) => assignPin(pinId, volts, rOut),
      hiZ: (pinId: string) => assignPin(pinId, 'Z'),
      openDrain: (pinId: string, driveLow: boolean) => assignPin(pinId, driveLow ? 0 : 'Z'),
      high: (pinId: string) => (readVoltages[pinId] ?? 0) >= 2.0,
    };

    for (const p of ic.pins) {
      const definePinAccessor = (key: string) => {
        if (key in pinsObj) return;
        Object.defineProperty(pinsObj, key, {
          enumerable: true,
          configurable: true,
          get: () => readVoltages[p.id] ?? 0,
          set: (v: unknown) => assignPin(p.id, v),
        });
      };
      definePinAccessor(p.id);
      definePinAccessor(p.label);
    }

    let execErr: string | null = null;
    try {
      const ret = runner.fn(pinsObj, dtSec, state, simTimeSec);
      if (ret && typeof ret === 'object' && !Array.isArray(ret)) {
        for (const [k, v] of Object.entries(ret as Record<string, unknown>)) {
          const matchingPin = ic.pins.find((p) => p.id === k || p.label === k);
          if (matchingPin) assignPin(matchingPin.id, v);
        }
      }
    } catch (err) {
      execErr = describeError(err);
    }

    // CPU / memory containment (best effort, see src/security/loopGuard.ts and SECURITY.md)
    const budget = runner.budget;
    if (budget) {
      const slow = budget.iterations() > 0 && budget.elapsedMs() > LIMITS.scriptWallMsPerTick;
      if (budget.tripped() || slow) {
        runner.error = `Script disabled: exceeded its per-tick CPU budget (${execErr ?? 'slow loop'}). Edit the script or reset the simulation to re-enable.`;
        execErr = runner.error;
        outputs.clear();
      }
    }
    if (Object.keys(state).length > LIMITS.scriptStateMaxKeys) {
      for (const k of Object.keys(state)) delete state[k];
      runner.error = `Script disabled: its persistent state exceeded ${LIMITS.scriptStateMaxKeys} keys.`;
      execErr = runner.error;
      outputs.clear();
    }

    const drivers: MixedSignalDriver[] = [];
    const logicStates: Record<string, LogicValue> = {};
    for (const p of ic.pins) {
      const node = netlist.pinToNode[`${comp.id}:${p.id}`] ?? 0;
      const spec = outputs.get(p.id);
      if (spec) {
        logicStates[p.id] = spec.state;
        if (node > 0) {
          drivers.push({
            compId: comp.id,
            pinId: p.id,
            node,
            state: spec.state,
            vdd: Number(comp.props.vdd ?? 5.0),
            rOut: spec.rOut,
            pullup: spec.pullup,
            analogVoltage: spec.analogVoltage,
          });
        }
      } else {
        const v = readVoltages[p.id] ?? 0;
        logicStates[p.id] = v >= 2.0 ? '1' : v <= 0.8 ? '0' : 'X';
      }
    }

    return { drivers, logicStates, error: execErr };
  }
}
