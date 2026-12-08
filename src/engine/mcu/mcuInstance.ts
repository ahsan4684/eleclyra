import type { MixedSignalDriver } from '../mna/mnaSolver.ts';
import type { CompiledNetlist, LogicValue, McuTelemetry, PlacedComponent } from '../types.ts';
import { boardCompileEnv } from '../boardPinouts.ts';
import { assembleRv32im } from './assembler.ts';
import { compileArduinoCToRv32 } from './compiler.ts';
import {
  decodeBase64ToBytes,
  FirmwareParseError,
  parseElf32,
  parseIntelHex,
} from './firmwareParsers.ts';
import { buildRv32Registers } from './registerMaps.ts';
import { getRv32iWasmBytes } from './rv32i_wasm_bytes.ts';
import {
  VirtualMCU,
  type FirmwareBinaryPayload,
  type FirmwareLoadResult,
  type McuArchitectureId,
  type McuPinMappingEntry,
} from './virtualMcu.ts';

// MMIO offsets within WASM linear memory (0x10100 + offset)
const REG_BASE = 0x10000;
const PC_OFF = 0x10080;
const HALTED_OFF = 0x10084;
const CYCLES_OFF = 0x10088;
const MMIO_BASE = 0x10100;
const OFF_GPIO_DIR = 0x00;
const OFF_GPIO_IN = 0x08;
const OFF_GPIO_PULLUP = 0x0c;
const OFF_PWM_ENABLE = 0x10;
const OFF_GPIO_EFF_OUT = 0x14;
const OFF_PWM_DUTY = 0x20;
const OFF_ADC_CH = 0x60;

// Pin name -> MCU GPIO bit index mapping
export const MCU_PIN_MAP: Record<string, number> = {
  d2: 2,
  d3: 3,
  d4: 4,
  d5: 5,
  d6: 6,
  d9: 9,
  d10: 10,
  d11: 11,
  d12: 12,
  d13: 13,
  a0: 14,
  a1: 15,
  a2: 16,
  // later header pins are appended: instruments list MCU pins in this order
  d0: 0,
  d1: 1,
  d7: 7,
  d8: 8,
  a3: 17,
  a4: 18,
  a5: 19,
};

let cachedWasmModule: WebAssembly.Module | null = null;

function getWasmModule(): WebAssembly.Module {
  if (!cachedWasmModule) {
    cachedWasmModule = new WebAssembly.Module(getRv32iWasmBytes());
  }
  return cachedWasmModule;
}

export const RV32_PIN_MAPPINGS: McuPinMappingEntry[] = Object.entries(MCU_PIN_MAP).map(
  ([pinId, bitIndex]) => ({
    pinId,
    gpioLabel: pinId.toUpperCase(),
    bitIndex,
    adcChannel: pinId.startsWith('a') ? Number.parseInt(pinId.slice(1), 10) : undefined,
    pwmChannel: ['d3', 'd5', 'd6', 'd9', 'd10', 'd11'].includes(pinId) ? bitIndex : undefined,
    roles: pinId.startsWith('a') ? ['gpio', 'adc'] : ['gpio', 'pwm'],
  }),
);

export interface McuBoardRuntimeProfile {
  architecture: McuArchitectureId;
  displayName: string;
  defaultVdd: number;
  pinMappings: McuPinMappingEntry[];
}

/**
 * Live WebAssembly instance of the RV32IM microcontroller core (parameterizable across 32-bit/16-bit/8-bit MCU boards).
 * Executes genuine RISC-V instructions compiled into WASM linear memory.
 */
export class McuInstance extends VirtualMCU {
  readonly architecture: McuArchitectureId;
  readonly displayName: string;
  readonly defaultVdd: number;
  readonly pinMappings: McuPinMappingEntry[];

  private instance: WebAssembly.Instance;
  private memBytes: Uint8Array;
  private memView: DataView;
  private stepCyclesFn: (cycles: number) => number;
  private resetCpuFn: (clockHz: number) => void;

  private uartLines: string[] = [];
  private currentUartLine = '';
  private sourceKey = '';
  private clockHz = 1_000_000;
  private compiledOk = false;
  private compileErrors: Array<{ line: number; col: number; message: string }> = [];
  private instructionCount = 0;
  private disassembly: string[] = [];
  private mode: 'c' | 'asm' | 'hex' | 'elf' | 'bin' = 'c';
  private firmwareName?: string;
  private programImage: Uint8Array | null = null;

  constructor(clockHz = 1_000_000, profile?: McuBoardRuntimeProfile) {
    super();
    this.architecture = profile?.architecture ?? 'rv32im';
    this.displayName = profile?.displayName ?? 'EleclyraUno RV32IM (WASM)';
    this.defaultVdd = profile?.defaultVdd ?? 5.0;
    this.pinMappings = profile?.pinMappings ?? RV32_PIN_MAPPINGS;
    this.clockHz = clockHz;
    const mod = getWasmModule();
    this.instance = new WebAssembly.Instance(mod, {
      env: {
        uart_putc: (byteVal: number) => {
          const ch = byteVal & 0xff;
          if (ch === 10) {
            this.uartLines.push(this.currentUartLine);
            if (this.uartLines.length > 80) this.uartLines.shift();
            this.currentUartLine = '';
          } else if (ch !== 13) {
            this.currentUartLine += String.fromCharCode(ch);
            if (this.currentUartLine.length > 256) {
              this.uartLines.push(this.currentUartLine);
              this.currentUartLine = '';
            }
          }
        },
      },
    });
    const exports = this.instance.exports as {
      memory: WebAssembly.Memory;
      step_cycles: (n: number) => number;
      reset_cpu: (hz: number) => void;
    };
    this.memBytes = new Uint8Array(exports.memory.buffer);
    this.memView = new DataView(exports.memory.buffer);
    this.stepCyclesFn = exports.step_cycles;
    this.resetCpuFn = exports.reset_cpu;
    this.resetCpuFn(this.clockHz);
  }

  compileAndLoad(source: string, mode: 'c' | 'asm', clockHz: number): boolean {
    const key = `${mode}::${clockHz}::${source}`;
    if (key === this.sourceKey) return this.compiledOk;
    this.sourceKey = key;
    this.mode = mode;
    this.firmwareName = undefined;
    this.clockHz = Math.max(1000, clockHz);

    let asmText = source;
    if (mode === 'c') {
      const cRes = compileArduinoCToRv32(source, boardCompileEnv(this.architecture));
      if (!cRes.ok) {
        this.compiledOk = false;
        this.compileErrors = cRes.errors;
        this.instructionCount = 0;
        this.disassembly = [];
        this.programImage = null;
        this.reset();
        return false;
      }
      asmText = cRes.assembly;
    }

    const asmRes = assembleRv32im(asmText);
    if (!asmRes.ok) {
      this.compiledOk = false;
      this.compileErrors = asmRes.errors;
      this.instructionCount = 0;
      this.disassembly = [];
      this.programImage = null;
      this.reset();
      return false;
    }

    this.compiledOk = true;
    this.compileErrors = [];
    this.instructionCount = asmRes.instructionCount;
    this.disassembly = asmRes.disassembly.slice(0, 128);
    this.programImage = asmRes.image;
    this.reset();
    return true;
  }

  loadSource(code: string, mode: 'c' | 'asm', clockHz: number): FirmwareLoadResult {
    const ok = this.compileAndLoad(code, mode, clockHz);
    return { ok, errors: this.compileErrors };
  }

  loadBinary(payload: FirmwareBinaryPayload, clockHz: number): FirmwareLoadResult {
    this.clockHz = Math.max(1000, clockHz);
    this.mode = payload.format;
    this.firmwareName = payload.fileName;
    this.sourceKey = `bin::${payload.format}::${payload.fileName ?? ''}::${payload.data.slice(0, 64)}::${payload.data.length}`;

    try {
      let image: Uint8Array;
      if (payload.format === 'hex') {
        image = parseIntelHex(payload.data).bytes;
      } else if (payload.format === 'elf') {
        image = parseElf32(decodeBase64ToBytes(payload.data)).bytes;
      } else {
        image = decodeBase64ToBytes(payload.data);
      }

      this.programImage = image.subarray(0, 0x10000);
      this.compiledOk = true;
      this.compileErrors = [];
      this.instructionCount = Math.floor(this.programImage.length / 4);
      this.disassembly = [`// Binary loaded: ${payload.fileName ?? payload.format} (${this.programImage.length} bytes)`];
      this.reset();
      return { ok: true, errors: [] };
    } catch (err) {
      const message =
        err instanceof FirmwareParseError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Invalid RV32 firmware image.';
      this.compiledOk = false;
      this.compileErrors = [{ line: 1, col: 1, message }];
      this.instructionCount = 0;
      this.programImage = null;
      this.reset();
      return { ok: false, errors: this.compileErrors };
    }
  }

  reset(): void {
    this.uartLines = [];
    this.currentUartLine = '';
    this.memBytes.fill(0, 0, 0x10000);
    if (this.programImage) {
      this.memBytes.set(this.programImage.subarray(0, 0x10000), 0);
    }
    this.resetCpuFn(this.clockHz);
  }

  /**
   * Samples MNA node voltages into GPIO_IN and 10-bit ADC_CH[0..2] registers in WASM memory.
   */
  syncInputsFromMna(
    comp: PlacedComponent,
    netlist: CompiledNetlist,
    nodeVoltages: Float64Array,
  ): void {
    const gpioDir = this.memView.getUint32(MMIO_BASE + OFF_GPIO_DIR, true);
    let gpioIn = 0;

    const threshV = this.defaultVdd * 0.5;
    for (const mapping of this.pinMappings) {
      const bitIdx = mapping.bitIndex & 31;
      const node = netlist.pinToNode[`${comp.id}:${mapping.pinId}`] ?? 0;
      const v = nodeVoltages[node] ?? 0;
      if (((gpioDir >>> bitIdx) & 1) === 0) {
        if (v >= threshV) gpioIn |= 1 << bitIdx;
      } else {
        const eff = this.memView.getUint32(MMIO_BASE + OFF_GPIO_EFF_OUT, true);
        if ((eff >>> bitIdx) & 1) gpioIn |= 1 << bitIdx;
      }

      if (mapping.adcChannel !== undefined) {
        const adc = Math.max(0, Math.min(1023, Math.round((v / this.defaultVdd) * 1023)));
        this.memView.setInt32(MMIO_BASE + OFF_ADC_CH + (mapping.adcChannel % 6) * 4, adc, true);
      }
    }

    this.memView.setUint32(MMIO_BASE + OFF_GPIO_IN, gpioIn >>> 0, true);
  }

  step(dtSec: number): void {
    if (!this.compiledOk) return;
    const cycles = Math.max(1, Math.min(200_000, Math.round(dtSec * this.clockHz)));
    this.stepCyclesFn(cycles);
  }

  getMnaDrivers(comp: PlacedComponent, netlist: CompiledNetlist): MixedSignalDriver[] {
    const drivers: MixedSignalDriver[] = [];
    const gpioDir = this.memView.getUint32(MMIO_BASE + OFF_GPIO_DIR, true);
    const gpioEffOut = this.memView.getUint32(MMIO_BASE + OFF_GPIO_EFF_OUT, true);
    const gpioPullup = this.memView.getUint32(MMIO_BASE + OFF_GPIO_PULLUP, true);

    for (const mapping of this.pinMappings) {
      const bitIdx = mapping.bitIndex & 31;
      const node = netlist.pinToNode[`${comp.id}:${mapping.pinId}`] ?? 0;
      if (node <= 0) continue;
      const isOut = ((gpioDir >>> bitIdx) & 1) === 1;
      const isPullup = ((gpioPullup >>> bitIdx) & 1) === 1;
      const state: LogicValue = isOut ? (((gpioEffOut >>> bitIdx) & 1) === 1 ? '1' : '0') : 'Z';
      drivers.push({
        compId: comp.id,
        pinId: mapping.pinId,
        node,
        state,
        vdd: this.defaultVdd,
        rOut: isOut ? 25 : 1e7,
        pullup: !isOut && isPullup,
      });
    }
    return drivers;
  }

  getTelemetry(): McuTelemetry {
    const registers: number[] = [];
    for (let r = 0; r < 32; r++) {
      registers.push(this.memView.getInt32(REG_BASE + r * 4, true));
    }
    const pwmDuty: number[] = [];
    for (let p = 0; p < 16; p++) {
      pwmDuty.push(this.memView.getInt32(MMIO_BASE + OFF_PWM_DUTY + p * 4, true));
    }
    const adcValues: number[] = [];
    for (let c = 0; c < 6; c++) {
      adcValues.push(this.memView.getInt32(MMIO_BASE + OFF_ADC_CH + c * 4, true));
    }
    const cyclesLo = this.memView.getUint32(CYCLES_OFF, true);
    const cyclesHi = this.memView.getUint32(CYCLES_OFF + 4, true);
    const cycles = cyclesHi * 4294967296 + cyclesLo;
    const uartOutput = [...this.uartLines, this.currentUartLine].filter((s) => s.length > 0).join('\n');

    const pc = this.memView.getUint32(PC_OFF, true);
    const regMap = buildRv32Registers(registers, pc, cyclesLo, this.memView.getUint32(HALTED_OFF, true), {
      readU32: (off) => this.memView.getUint32(MMIO_BASE + off, true),
    });

    return {
      pc,
      cycles,
      registers,
      regMap,
      gpioDir: this.memView.getUint32(MMIO_BASE + OFF_GPIO_DIR, true),
      gpioOut: this.memView.getUint32(MMIO_BASE + OFF_GPIO_EFF_OUT, true),
      gpioIn: this.memView.getUint32(MMIO_BASE + OFF_GPIO_IN, true),
      pwmDuty,
      adcValues,
      uartOutput,
      compiled: this.compiledOk,
      compileErrors: this.compileErrors,
      instructionCount: this.instructionCount,
      disassembly: this.disassembly,
      mode: this.mode,
      arch: this.architecture,
      firmwareName: this.firmwareName,
    };
  }

  /** Direct read helper for unit tests */
  readHalted(): number {
    return this.memView.getInt32(HALTED_OFF, true);
  }

  readPwmEnable(): number {
    return this.memView.getUint32(MMIO_BASE + OFF_PWM_ENABLE, true);
  }
}
