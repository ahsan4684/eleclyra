/**
 * Arduino sketches on the AVR and RP2040 boards: there is no avr-gcc in the browser, so the source is compiled with the
 * built-in RV32 compiler and run with the board's own pin numbering. Uploaded binaries still run on avr8js / rp2040js.
 */
import { DEFAULT_AVR_C_CODE, DEFAULT_RP2040_C_CODE } from '../catalog.ts';
import type { MixedSignalDriver } from '../mna/mnaSolver.ts';
import type { CompiledNetlist, McuTelemetry, PlacedComponent } from '../types.ts';
import { McuInstance } from './mcuInstance.ts';
import {
  VirtualMCU,
  type FirmwareBinaryPayload,
  type FirmwareLoadResult,
  type McuArchitectureId,
  type McuPinMappingEntry,
} from './virtualMcu.ts';

export interface SketchBoard {
  /** Component pin id -> sketch pin number (the GPIO bit of the core) */
  pins: McuPinMappingEntry[];
  macros: Record<string, number>;
  /** analogRead(n): n >= analogBase means channel n - analogBase, smaller n is the channel itself */
  analogBase: number;
  /** Digital use of a number that lives on another pin (ATtiny A1..A3, Leonardo A6..A11) */
  remap?: Record<number, number>;
}

const pin = (pinId: string, bit: number, adc?: number, alias?: boolean): McuPinMappingEntry => ({
  pinId,
  gpioLabel: pinId.toUpperCase(),
  bitIndex: bit,
  ...(adc !== undefined ? { adcChannel: adc } : {}),
  ...(alias ? { alias } : {}),
  roles: adc !== undefined ? ['gpio', 'adc'] : ['gpio', 'pwm'],
});

const NO_PIN = 95;

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i);
const analogMacros = (count: number, base: number): Record<string, number> =>
  Object.fromEntries(range(count).map((i) => [`A${i}`, base + i]));
const digitalMacros = (count: number): Record<string, number> => Object.fromEntries(range(count).map((i) => [`D${i}`, i]));

/** Uno numbering: d0..d13, a0..a5 = 14..19 */
function unoBoard(extra: McuPinMappingEntry[] = [], channels = 6): SketchBoard {
  return {
    pins: [...range(14).map((i) => pin(`d${i}`, i)), ...range(6).map((i) => pin(`a${i}`, 14 + i, i)), ...extra],
    macros: { LED_BUILTIN: 13, ...digitalMacros(14), ...analogMacros(channels, 14) },
    analogBase: 14,
  };
}

/** Mega 2560 numbering: d0..d53 (d20/d21 are the SDA/SCL pins), a0..a15 = 54..69 */
function megaBoard(): SketchBoard {
  return {
    pins: [
      ...range(54).map((i) => pin(`d${i}`, i)),
      pin('sda', 20),
      pin('scl', 21),
      ...range(16).map((i) => pin(`a${i}`, 54 + i, i)),
    ],
    macros: { LED_BUILTIN: 13, SDA: 20, SCL: 21, ...digitalMacros(54), ...analogMacros(16, 54) },
    analogBase: 54,
  };
}

/** MightyCore "standard" pinout of the 40-pin ATmega16/32: PB=0-7, PD=8-15, PC=16-23, PA=24-31 (A0-A7) */
function mightyBoard(): SketchBoard {
  const port = (letter: string, base: number, adc: boolean) =>
    range(8).map((i) => pin(`p${letter}${i}`, base + i, adc ? i : undefined));
  return {
    pins: [...port('b', 0, false), ...port('d', 8, false), ...port('c', 16, false), ...port('a', 24, true)],
    macros: { LED_BUILTIN: 0, SCL: 16, SDA: 17, ...analogMacros(8, 24) },
    analogBase: 24,
  };
}

export function sketchBoard(arch: string): SketchBoard {
  switch (arch) {
    case 'arm_rp2040':
      return {
        pins: [
          ...[...range(23), 25].map((i) => pin(`gp${i}`, i)),
          pin('adc0', 26, 0),
          pin('adc1', 27, 1),
          pin('adc2', 28, 2),
        ],
        macros: {
          LED_BUILTIN: 25,
          ...Object.fromEntries([...range(23), 25].map((i) => [`GP${i}`, i])),
          ADC0: 26,
          ADC1: 27,
          ADC2: 28,
          ...analogMacros(3, 26),
        },
        analogBase: 26,
      };
    case 'avr_mega':
    case 'avr_atmega2560':
      return megaBoard();
    case 'avr_atmega32':
    case 'avr_atmega16':
      return mightyBoard();
    case 'avr_nano': {
      // A6/A7 are analog-input only: digital use of 20/21 goes to a GPIO bit no pin is mapped to
      const b = unoBoard([pin('a6', 20, 6), pin('a7', 21, 7)], 8);
      b.remap = { 20: NO_PIN, 21: NO_PIN };
      return b;
    }
    case 'avr_leonardo': {
      const b = unoBoard([pin('sda', 2, undefined, true), pin('scl', 3, undefined, true)]);
      // A6..A11 share D4, D6, D8, D9, D10, D12
      b.remap = {};
      [4, 6, 8, 9, 10, 12].forEach((d, i) => {
        const entry = b.pins.find((p) => p.pinId === `d${d}`)!;
        entry.adcChannel = 6 + i;
        b.macros[`A${6 + i}`] = 20 + i;
        b.remap![20 + i] = d; // digital use of A6..A11 goes to that pin
      });
      return b;
    }
    case 'avr_attiny85':
      return {
        pins: [pin('pb0', 0), pin('pb1', 1), pin('pb2', 2, 1), pin('pb3', 3, 3), pin('pb4', 4, 2)],
        macros: { LED_BUILTIN: 1, PB0: 0, PB1: 1, PB2: 2, PB3: 3, PB4: 4, A1: 15, A2: 16, A3: 17 },
        analogBase: 14,
        remap: { 15: 2, 16: 4, 17: 3 },
      };
    default:
      return unoBoard();
  }
}

/** [SDA, SCL] sketch pin numbers used by Wire */
function i2cPins(arch: string): [number, number] {
  switch (arch) {
    case 'arm_rp2040':
      return [4, 5];
    case 'avr_mega':
    case 'avr_atmega2560':
      return [20, 21];
    case 'avr_atmega32':
    case 'avr_atmega16':
      return [17, 16];
    case 'avr_leonardo':
      return [2, 3];
    case 'avr_attiny85':
      return [0, 2];
    default:
      return [18, 19];
  }
}

const ROUTINES = ['pinMode', 'digitalWrite', 'digitalRead', 'analogRead', 'analogWrite'];

/** GPIO runtime for any pin 0..95. Clobbers only t0-t4 (like the built-in routines), a0/a1 are preserved. */
function boardRuntime(board: SketchBoard): string {
  // t2 = pin number after remapping
  const pinInT2 = (label: string): string => {
    let out = '  mv t2, a0\n';
    for (const [from, to] of Object.entries(board.remap ?? {})) {
      out += `  li t0, ${from}\n  bne a0, t0, ${label}_n${from}\n  li t2, ${to}\n${label}_n${from}:\n`;
    }
    return out;
  };
  // t0 = bank base address, t1 = bit mask
  const bankOf = (label: string): string => `${pinInT2(label)}  li t0, 0x40000000
  srli t3, t2, 5
  beqz t3, ${label}_b
  slli t3, t3, 5
  addi t0, t0, 0x300
  add t0, t0, t3
${label}_b:
  li t1, 1
  sll t1, t1, t2
`;
  return `
_bd_pinMode:
${bankOf('_bd_pm')}  lw t2, 0(t0)
  lw t3, 12(t0)
  not t4, t1
  and t3, t3, t4
  beqz a1, _bd_pm_in
  li t4, 2
  beq a1, t4, _bd_pm_pu
  or t2, t2, t1
  j _bd_pm_done
_bd_pm_in:
  not t4, t1
  and t2, t2, t4
  j _bd_pm_done
_bd_pm_pu:
  not t4, t1
  and t2, t2, t4
  or t3, t3, t1
_bd_pm_done:
  sw t2, 0(t0)
  sw t3, 12(t0)
  ret

_bd_digitalWrite:
${bankOf('_bd_dw')}  not t2, t1
  lw t3, 16(t0)
  and t3, t3, t2
  sw t3, 16(t0)
  lw t3, 4(t0)
  beqz a1, _bd_dw_low
  or t3, t3, t1
  j _bd_dw_save
_bd_dw_low:
  and t3, t3, t2
_bd_dw_save:
  sw t3, 4(t0)
  ret

_bd_digitalRead:
${bankOf('_bd_dr')}  lw t2, 8(t0)
  and t2, t2, t1
  snez a0, t2
  ret

_bd_analogRead:
  li t1, ${board.analogBase}
  blt a0, t1, _bd_ar_ch
  sub a0, a0, t1
_bd_ar_ch:
  andi a0, a0, 15
  slli a0, a0, 2
  li t0, 0x40000280
  add t0, t0, a0
  lw a0, 0(t0)
  ret

_bd_analogWrite:
${bankOf('_bd_aw')}  lw t3, 0(t0)
  or t3, t3, t1
  sw t3, 0(t0)
  lw t3, 16(t0)
  or t3, t3, t1
  sw t3, 16(t0)
  andi t2, t2, 127
  slli t2, t2, 2
  li t0, 0x40000100
  add t0, t0, t2
  sw a1, 0(t0)
  ret
`;
}

export function linkBoardRuntime(assembly: string, board: SketchBoard): string {
  const call = new RegExp(`^(\\s*call\\s+)_rt_(${ROUTINES.join('|')})[ \\t]*$`, 'gm');
  const patched = assembly.replace(call, '$1_bd_$2');
  const data = patched.search(/^\.data\s*$/m);
  const at = data < 0 ? patched.length : data;
  return `${patched.slice(0, at)}${boardRuntime(board)}\n${patched.slice(at)}`;
}

/** Blank editors and the untouched register-level templates run the built-in demo binary */
export function isDemoSource(code: string): boolean {
  const norm = (s: string) => s.replace(/\r\n/g, '\n').trim();
  if (code.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').trim() === '') return true;
  return norm(code) === norm(DEFAULT_AVR_C_CODE) || norm(code) === norm(DEFAULT_RP2040_C_CODE);
}

/** Sketch cores are capped here: delay()/millis() stay exact, and a simulated second stays cheap to run */
const MAX_SKETCH_HZ = 4_000_000;

/** A board that runs uploaded binaries on its native emulator and Arduino sketches on the built-in compiler's core */
export abstract class SketchCapableMcu extends VirtualMCU {
  private sketch: McuInstance | null = null;
  /** True while the built-in demo binary is the loaded native firmware */
  protected demoActive = false;
  /** Serial bytes not yet accepted by an emulated binary's UART */
  protected rxPending: number[] = [];

  protected abstract loadNative(payload: FirmwareBinaryPayload, clockHz: number): FirmwareLoadResult;
  protected abstract loadDemo(clockHz: number): FirmwareLoadResult;
  protected abstract nativeState(): FirmwareLoadResult;
  protected abstract resetNative(): void;
  protected abstract syncNative(comp: PlacedComponent, netlist: CompiledNetlist, v: Float64Array): void;
  protected abstract stepNative(dtSec: number): void;
  protected abstract nativeDrivers(comp: PlacedComponent, netlist: CompiledNetlist): MixedSignalDriver[];
  protected abstract nativeTelemetry(): McuTelemetry;

  private createSketchCore(clockHz: number): McuInstance {
    const arch: McuArchitectureId = this.architecture;
    const board = sketchBoard(arch);
    const [sda, scl] = i2cPins(arch);
    const macros = Object.fromEntries(Object.entries({ ...board.macros, __SDA: sda, __SCL: scl }).map(([k, v]) => [k, String(v)]));
    return new McuInstance(clockHz, {
      architecture: arch,
      displayName: this.displayName,
      defaultVdd: this.defaultVdd,
      pinMappings: board.pins,
      sketch: {
        env: { macros, aliases: {} },
        link: (asm) => linkBoardRuntime(asm, board),
        // ~490 Hz, like analogWrite on the real boards
        pwmDivider: (hz) => Math.max(1, Math.round(hz / (490 * 256))),
      },
    });
  }

  loadSource(code: string, mode: 'c' | 'asm', clockHz: number): FirmwareLoadResult {
    const trimmed = code.trim();
    if (trimmed.startsWith(':')) return this.loadBinary({ format: 'hex', data: trimmed, fileName: 'inline.hex' }, clockHz);
    if (isDemoSource(code)) {
      this.sketch = null;
      return this.demoActive ? this.nativeState() : this.loadDemo(clockHz);
    }
    const hz = Math.min(MAX_SKETCH_HZ, Math.max(100_000, clockHz || MAX_SKETCH_HZ));
    this.sketch ??= this.createSketchCore(hz);
    return this.sketch.loadSource(code, mode, hz);
  }

  loadBinary(payload: FirmwareBinaryPayload, clockHz: number): FirmwareLoadResult {
    this.sketch = null;
    this.demoActive = false;
    this.rxPending = [];
    return this.loadNative(payload, clockHz);
  }

  ledStrips(): Array<{ pinId: string; pixels: number[] }> {
    return this.sketch?.ledStrips() ?? [];
  }

  eraseEeprom(): void {
    this.sketch?.eraseEeprom();
    this.eraseNativeEeprom();
  }

  protected eraseNativeEeprom(): void {}

  serialWrite(text: string): void {
    if (this.sketch) this.sketch.serialWrite(text);
    else this.rxPending.push(...new TextEncoder().encode(text));
  }

  reset(): void {
    this.rxPending = [];
    if (this.sketch) this.sketch.reset();
    else this.resetNative();
  }

  syncInputsFromMna(comp: PlacedComponent, netlist: CompiledNetlist, nodeVoltages: Float64Array): void {
    if (this.sketch) this.sketch.syncInputsFromMna(comp, netlist, nodeVoltages);
    else this.syncNative(comp, netlist, nodeVoltages);
  }

  step(dtSec: number): void {
    if (this.sketch) this.sketch.step(dtSec);
    else this.stepNative(dtSec);
  }

  getMnaDrivers(comp: PlacedComponent, netlist: CompiledNetlist): MixedSignalDriver[] {
    return this.sketch ? this.sketch.getMnaDrivers(comp, netlist) : this.nativeDrivers(comp, netlist);
  }

  getTelemetry(): McuTelemetry {
    if (!this.sketch) return this.nativeTelemetry();
    const tel = this.sketch.getTelemetry();
    return {
      ...tel,
      disassembly: [
        '// Arduino sketch run by the built-in compiler (behavioural, not cycle-accurate). Upload a .hex/.elf for exact emulation.',
        ...tel.disassembly,
      ],
    };
  }
}
