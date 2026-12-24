import { UartLog } from './uartLog.ts';
import type { MixedSignalDriver } from '../mna/mnaSolver.ts';
import type { CompiledNetlist, LogicValue, McuTelemetry, PlacedComponent } from '../types.ts';
import { boardCompileEnv, firmwareGpio, type BoardCompileEnv } from '../boardPinouts.ts';
import type { DebugProgram, McuDebugHook } from '../../debugger/types.ts';
import { assembleRv32im } from './assembler.ts';
import { compileArduinoCToRv32 } from './compiler.ts';
import { linkPinRuntime } from './pinRuntime.ts';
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
const OFF_PWM_DUTY = 0x100;
const OFF_ADC_CH = 0x60;
/** ADC block of boards with more than 8 channels (read by their board runtime) */
const OFF_ADC_WIDE = 0x280;
const PWM_DIV_OFF = 0x10094;
/** One word per Servo object, (pin + 1) << 16 | pulse width in us; the 20 ms pulse train is generated here */
const OFF_SERVO = 0x380;
/** Serial RX ring: bytes written (host), bytes read (guest), then 64 data bytes */
const OFF_RX_HEAD = 0x300;
const OFF_RX_TAIL = 0x304;
const OFF_RX_BUF = 0x310;
const SERVO_SLOTS = 16;
/** Per LED strip: (pin + 1) << 16 | pixel count, then the address of its colours in RAM */
const OFF_STRIP = 0x3c0;
const STRIP_SLOTS = 4;
const EEPROM_BYTES = 1024;
const SERVO_PERIOD_SEC = 0.02;
/** MMIO offset of a 32-pin GPIO bank */
const bankBase = (bank: number): number => MMIO_BASE + (bank === 0 ? 0 : 0x300 + bank * 0x20);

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
  /** Set when the core stands in for another chip (AVR / RP2040 boards running an Arduino sketch) */
  sketch?: {
    env: BoardCompileEnv;
    /** Swaps in the board's GPIO runtime routines */
    link: (assembly: string) => string;
    /** Core cycles per 1/256 of a PWM period */
    pwmDivider: (clockHz: number) => number;
  };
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

  private uart = new UartLog();
  private rxPending: number[] = [];
  private sourceKey = '';
  private clockHz = 1_000_000;
  private compiledOk = false;
  private compileErrors: Array<{ line: number; col: number; message: string }> = [];
  private instructionCount = 0;
  private disassembly: string[] = [];
  private mode: 'c' | 'asm' | 'hex' | 'elf' | 'bin' = 'c';
  private firmwareName?: string;
  private programImage: Uint8Array | null = null;
  /** EEPROM.h cells as the running program stores them; they outlive restarts and new uploads */
  private eeprom = new Uint8Array(EEPROM_BYTES);
  /** Where the running program keeps them in RAM */
  private eepromAt: number | undefined;
  private readonly sketch: McuBoardRuntimeProfile['sketch'];
  /** Pin numbers with an ADC on a named board; the index is the pin's slot in the wide ADC registers */
  private readonly boardAdc: number[];
  /** pinMappings plus pins only another package of the chip has */
  private readonly ioPins: McuPinMappingEntry[];
  /** Source and symbols of the running sketch; null for uploaded binaries and failed builds */
  debugProgram: DebugProgram | null = null;
  /** When set (src/debugger), it executes the cycles instead of the free run */
  debugHook: McuDebugHook | null = null;

  constructor(clockHz = 1_000_000, profile?: McuBoardRuntimeProfile) {
    super();
    this.architecture = profile?.architecture ?? 'rv32im';
    this.displayName = profile?.displayName ?? 'EleclyraUno RV32IM (WASM)';
    this.defaultVdd = profile?.defaultVdd ?? 5.0;
    this.pinMappings = profile?.pinMappings ?? RV32_PIN_MAPPINGS;
    this.clockHz = clockHz;
    this.sketch = profile?.sketch;
    const named = !this.sketch && boardCompileEnv(this.architecture) !== undefined;
    const extra = named
      ? firmwareGpio(this.architecture)
          .filter((g) => !this.pinMappings.some((p) => p.pinId === g.pinId))
          .map((g): McuPinMappingEntry => ({ pinId: g.pinId, gpioLabel: g.label, bitIndex: g.bit, adcChannel: g.adc, roles: ['gpio', 'adc', 'pwm'] }))
      : [];
    this.ioPins = [...this.pinMappings, ...extra];
    this.boardAdc = named ? [...new Set(this.ioPins.filter((p) => p.adcChannel !== undefined).map((p) => p.bitIndex))] : [];
    const mod = getWasmModule();
    this.instance = new WebAssembly.Instance(mod, {
      env: {
        uart_putc: (byteVal: number) => {
          this.uart.put(byteVal & 0xff);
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

  private fail(errors: Array<{ line: number; col: number; message: string }>): false {
    this.compiledOk = false;
    this.compileErrors = errors;
    this.instructionCount = 0;
    this.disassembly = [];
    this.dropProgram();
    this.programImage = null;
    this.reset();
    return false;
  }

  compileAndLoad(source: string, mode: 'c' | 'asm', clockHz: number): boolean {
    const key = `${mode}::${clockHz}::${source}`;
    if (key === this.sourceKey) return this.compiledOk;
    this.sourceKey = key;
    this.mode = mode;
    this.firmwareName = undefined;
    this.clockHz = Math.max(1000, clockHz);

    let asmText = source;
    let cDebug: DebugProgram['c'];
    this.debugProgram = null;
    if (mode === 'c') {
      const cRes = compileArduinoCToRv32(source, this.sketch?.env ?? boardCompileEnv(this.architecture));
      if (!cRes.ok) {
        const bareMetal = this.sketch && /#include\s*<(avr|util|pico|hardware)\/|\b(DDR|PORT|PIN)[A-L]\b|volatile\s+uint32_t\s*\*/.test(source);
        const hint = 'Register-level C is not supported by the built-in compiler (upload a .hex/.elf instead). ';
        return this.fail(bareMetal ? cRes.errors.map((e) => ({ ...e, message: hint + e.message })) : cRes.errors);
      }
      asmText = cRes.assembly;
      cDebug = cRes.debug;
      if (this.sketch) {
        if (!/^fn_(setup|loop|main):/m.test(asmText)) {
          return this.fail([{ line: 1, col: 1, message: 'Not an Arduino sketch: it needs setup() and loop().' }]);
        }
        asmText = this.sketch.link(asmText);
      } else if (boardCompileEnv(this.architecture)) {
        asmText = linkPinRuntime(asmText, this.boardAdc, this.ioPins);
      }
    } else if (this.sketch) {
      return this.fail([{ line: 1, col: 1, message: 'Assembly is not supported on this board: write an Arduino sketch or upload a .hex/.elf.' }]);
    }

    const asmRes = assembleRv32im(asmText);
    if (!asmRes.ok) return this.fail(asmRes.errors);

    this.compiledOk = true;
    this.compileErrors = [];
    this.instructionCount = asmRes.instructionCount;
    this.disassembly = asmRes.disassembly.slice(0, 128);
    this.dropProgram();
    this.eepromAt = asmRes.labels?.get('_g___ee_mem');
    this.programImage = asmRes.image;
    this.debugProgram = { mode, source, asm: asmText, c: cDebug, labels: asmRes.labels ?? new Map(), codeLines: asmRes.codeLines ?? [] };
    this.restart();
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
    this.debugProgram = null;
    this.sourceKey = `bin::${payload.format}::${payload.fileName ?? ''}::${payload.data.slice(0, 64)}::${payload.data.length}`;

    this.dropProgram();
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

  private saveEeprom(): void {
    if (this.eepromAt !== undefined) this.eeprom.set(this.memBytes.subarray(this.eepromAt, this.eepromAt + EEPROM_BYTES));
  }

  /** Before another program replaces this one in memory */
  private dropProgram(): void {
    this.saveEeprom();
    this.eepromAt = undefined;
  }

  eraseEeprom(): void {
    this.eeprom.fill(0);
    if (this.eepromAt !== undefined) this.memBytes.fill(0, this.eepromAt, this.eepromAt + EEPROM_BYTES);
  }

  ledStrips(): Array<{ pinId: string; pixels: number[] }> {
    const strips: Array<{ pinId: string; pixels: number[] }> = [];
    for (let i = 0; i < STRIP_SLOTS; i++) {
      const word = this.memView.getUint32(MMIO_BASE + OFF_STRIP + i * 8, true);
      const at = this.memView.getUint32(MMIO_BASE + OFF_STRIP + i * 8 + 4, true);
      const count = word & 0xffff;
      const mapping = this.ioPins.find((p) => p.bitIndex === (word >>> 16) - 1);
      if (!mapping || at + count * 4 > 0x10000) continue;
      strips.push({ pinId: mapping.pinId, pixels: Array.from({ length: count }, (_, k) => this.memView.getUint32(at + k * 4, true)) });
    }
    return strips;
  }

  reset(): void {
    this.saveEeprom();
    this.restart();
  }

  private restart(): void {
    this.uart.clear();
    this.rxPending = [];
    this.memView.setUint32(MMIO_BASE + OFF_RX_HEAD, 0, true);
    this.memView.setUint32(MMIO_BASE + OFF_RX_TAIL, 0, true);
    this.memBytes.fill(0, 0, 0x10000);
    if (this.programImage) {
      this.memBytes.set(this.programImage.subarray(0, 0x10000), 0);
    }
    if (this.eepromAt !== undefined) this.memBytes.set(this.eeprom, this.eepromAt);
    this.resetCpuFn(this.clockHz);
    if (this.sketch) this.memView.setUint32(PWM_DIV_OFF, this.sketch.pwmDivider(this.clockHz), true);
    this.debugHook?.reset();
  }

  /**
   * Samples MNA node voltages into GPIO_IN and 10-bit ADC_CH[0..2] registers in WASM memory.
   */
  syncInputsFromMna(
    comp: PlacedComponent,
    netlist: CompiledNetlist,
    nodeVoltages: Float64Array,
  ): void {
    const gpioIn = [0, 0, 0];
    const threshV = this.defaultVdd * 0.5;
    for (const mapping of this.ioPins) {
      const bank = mapping.bitIndex >>> 5;
      const bitIdx = mapping.bitIndex & 31;
      const node = netlist.pinToNode[`${comp.id}:${mapping.pinId}`] ?? 0;
      if (mapping.alias && (netlist.nodePins[node]?.length ?? 0) < 2) continue;
      const v = nodeVoltages[node] ?? 0;
      const isOut = (this.memView.getUint32(bankBase(bank) + OFF_GPIO_DIR, true) >>> bitIdx) & 1;
      const high = isOut
        ? (this.memView.getUint32(bankBase(bank) + OFF_GPIO_EFF_OUT, true) >>> bitIdx) & 1
        : v >= threshV;
      if (high) gpioIn[bank] = gpioIn[bank]! | (1 << bitIdx);

      if (mapping.adcChannel !== undefined) {
        const adc = Math.max(0, Math.min(1023, Math.round((v / this.defaultVdd) * 1023)));
        if (mapping.adcChannel < 8) {
          this.memView.setInt32(MMIO_BASE + OFF_ADC_CH + mapping.adcChannel * 4, adc, true);
        }
        if (this.sketch) this.memView.setInt32(MMIO_BASE + OFF_ADC_WIDE + (mapping.adcChannel & 15) * 4, adc, true);
        const slot = this.boardAdc.indexOf(mapping.bitIndex);
        if (slot >= 0) this.memView.setInt32(MMIO_BASE + OFF_ADC_WIDE + slot * 4, adc, true);
      }
    }

    for (let bank = 0; bank < 3; bank++) {
      this.memView.setUint32(bankBase(bank) + OFF_GPIO_IN, gpioIn[bank]! >>> 0, true);
    }
  }

  serialWrite(text: string): void {
    this.rxPending.push(...new TextEncoder().encode(text));
  }

  step(dtSec: number): void {
    if (!this.compiledOk) return;
    this.uart.now += dtSec;
    let head = this.memView.getUint32(MMIO_BASE + OFF_RX_HEAD, true);
    const tail = this.memView.getUint32(MMIO_BASE + OFF_RX_TAIL, true);
    while (this.rxPending.length > 0 && head - tail < 64) {
      this.memBytes[MMIO_BASE + OFF_RX_BUF + (head++ & 63)] = this.rxPending.shift()!;
    }
    this.memView.setUint32(MMIO_BASE + OFF_RX_HEAD, head, true);
    const cycles = Math.max(1, Math.min(200_000, Math.round(dtSec * this.clockHz)));
    if (this.debugHook) this.debugHook.run(cycles);
    else this.stepCyclesFn(cycles);
  }

  getMnaDrivers(comp: PlacedComponent, netlist: CompiledNetlist): MixedSignalDriver[] {
    const drivers: MixedSignalDriver[] = [];
    for (const mapping of this.ioPins) {
      const base = bankBase(mapping.bitIndex >>> 5);
      const bitIdx = mapping.bitIndex & 31;
      const node = netlist.pinToNode[`${comp.id}:${mapping.pinId}`] ?? 0;
      if (node <= 0) continue;
      if (mapping.alias && (netlist.nodePins[node]?.length ?? 0) < 2) continue;
      const isOut = ((this.memView.getUint32(base + OFF_GPIO_DIR, true) >>> bitIdx) & 1) === 1;
      const isPullup = ((this.memView.getUint32(base + OFF_GPIO_PULLUP, true) >>> bitIdx) & 1) === 1;
      let servoUs = 0;
      for (let i = 0; i < SERVO_SLOTS; i++) {
        const word = this.memView.getUint32(MMIO_BASE + OFF_SERVO + i * 4, true);
        if (word >>> 16 === mapping.bitIndex + 1) servoUs = word & 0xffff;
      }
      const high = servoUs
        ? this.uart.now % SERVO_PERIOD_SEC < servoUs * 1e-6
        : ((this.memView.getUint32(base + OFF_GPIO_EFF_OUT, true) >>> bitIdx) & 1) === 1;
      const state: LogicValue = isOut ? (high ? '1' : '0') : 'Z';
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
    for (let p = 0; p < 32; p++) {
      pwmDuty.push(this.memView.getInt32(MMIO_BASE + OFF_PWM_DUTY + p * 4, true));
    }
    const adcValues: number[] = [];
    for (let c = 0; c < 6; c++) {
      adcValues.push(this.memView.getInt32(MMIO_BASE + OFF_ADC_CH + c * 4, true));
    }
    const cyclesLo = this.memView.getUint32(CYCLES_OFF, true);
    const cyclesHi = this.memView.getUint32(CYCLES_OFF + 4, true);
    const cycles = cyclesHi * 4294967296 + cyclesLo;
    const uartOutput = this.uart.text();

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
      uartLog: this.uart.entries(),
      compiled: this.compiledOk,
      compileErrors: this.compileErrors,
      instructionCount: this.instructionCount,
      disassembly: this.disassembly,
      mode: this.mode,
      arch: this.architecture,
      firmwareName: this.firmwareName,
    };
  }

  /** Debugger access: execute one instruction (returns 0 once the CPU has halted) */
  stepInstruction(): number {
    return this.stepCyclesFn(1);
  }
  readPc(): number {
    return this.memView.getUint32(PC_OFF, true);
  }
  readReg(index: number): number {
    return this.memView.getInt32(REG_BASE + index * 4, true);
  }
  readRam(addr: number, bytes: 1 | 4 = 4): number {
    return bytes === 1 ? this.memBytes[addr & 0xffff]! : this.memView.getInt32(addr & 0xfffc, true);
  }
  /** Pin directions, levels and PWM duty as the firmware currently drives them */
  readPins(): Array<{ pinId: string; label: string; mode: 'in' | 'pullup' | 'out' | 'pwm'; high: boolean; duty: number }> {
    // pins 32 and up are in further banks
    const word = (off: number, bank: number) => this.memView.getUint32(bankBase(bank) + off, true);
    const offsets = [OFF_GPIO_DIR, OFF_GPIO_IN, OFF_GPIO_PULLUP, OFF_PWM_ENABLE, OFF_GPIO_EFF_OUT];
    return this.ioPins.map((m) => {
      const [dir, inp, pullup, pwm, out] = offsets.map((off) => word(off, m.bitIndex >>> 5));
      const bit = m.bitIndex & 31;
      const on = (v: number | undefined) => (((v ?? 0) >>> bit) & 1) === 1;
      const mode = on(dir) ? (on(pwm) ? 'pwm' : 'out') : on(pullup) ? 'pullup' : 'in';
      return {
        pinId: m.pinId,
        label: m.gpioLabel,
        mode,
        high: on(on(dir) ? out : inp),
        duty: mode === 'pwm' ? this.memView.getInt32(MMIO_BASE + OFF_PWM_DUTY + m.bitIndex * 4, true) : 0,
      };
    });
  }

  /** Direct read helper for unit tests */
  readHalted(): number {
    return this.memView.getInt32(HALTED_OFF, true);
  }

  readPwmEnable(): number {
    return this.memView.getUint32(MMIO_BASE + OFF_PWM_ENABLE, true);
  }
}
