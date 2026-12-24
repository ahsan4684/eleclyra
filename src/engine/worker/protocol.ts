import type { FirmwareBinaryPayload } from '../mcu/virtualMcu.ts';
import type {
  CircuitDocument,
  ComponentTelemetry,
  FpgaTelemetry,
  LogicChannelMeta,
  LogicSampleEvent,
  McuTelemetry,
  NetDiagnostic,
  ProbeSampleFrame,
} from '../types.ts';

export type WorkerInMessage =
  | { type: 'load_circuit'; document: CircuitDocument; resetState: boolean }
  | { type: 'set_running'; running: boolean }
  | { type: 'set_speed'; speed: number }
  | { type: 'step_once'; dt?: number }
  | { type: 'reset_sim' }
  | { type: 'flash_mcu'; componentId: string; code: string; mode: 'c' | 'asm'; clockHz: number }
  | { type: 'flash_mcu_binary'; componentId: string; firmware: FirmwareBinaryPayload; clockHz: number }
  | { type: 'serial_write'; componentId: string; text: string }
  | { type: 'compile_fpga'; componentId: string; verilog: string };

export interface SerializedSimSnapshot {
  simTime: number;
  stepCount: number;
  converged: boolean;
  nrIterations: number;
  running: boolean;
  speed: number;
  /** Speed the simulation really ran at; below `speed` when the frame could not hold all the steps */
  achievedSpeed: number;
  stepsPerSec: number;
  workerLoadPct: number;
  nodeVoltages: ArrayBuffer;
  wireCurrents: ArrayBuffer;
  pinToNode: Record<string, number>;
  wireToNode: Record<string, number>;
  junctions: Array<{ x: number; y: number }>;
  componentTelemetry: Record<string, ComponentTelemetry>;
  mcuStates: Record<string, McuTelemetry>;
  fpgaStates: Record<string, FpgaTelemetry>;
  probeFrames: ProbeSampleFrame[];
  logicChannels: LogicChannelMeta[];
  logicSamples: LogicSampleEvent[];
  diagnostics: NetDiagnostic[];
}

export type WorkerOutMessage =
  | { type: 'snapshot'; payload: SerializedSimSnapshot }
  | { type: 'ready' };
