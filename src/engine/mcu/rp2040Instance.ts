import { UartLog } from './uartLog.ts';
import { ConsoleLogger, GPIOPinState, LogLevel, RP2040 } from 'rp2040js';
import type { MixedSignalDriver } from '../mna/mnaSolver.ts';
import type { CompiledNetlist, LogicValue, McuTelemetry, PlacedComponent } from '../types.ts';
import {
  decodeBase64ToBytes,
  FirmwareParseError,
  parseElf32,
  parseIntelHex,
} from './firmwareParsers.ts';
import {
  type FirmwareBinaryPayload,
  type FirmwareLoadResult,
  type McuPinMappingEntry,
} from './virtualMcu.ts';
import { buildRp2040Registers } from './registerMaps.ts';
import { SketchCapableMcu } from './sketchMcu.ts';

const FLASH_START_ADDRESS = 0x10000000;
const RAM_START_ADDRESS = 0x20000000;

interface Rp2040PinRoute {
  pinId: string;
  gp: number;
  adcChannel?: number;
}

const RP2040_PIN_ROUTES: Rp2040PinRoute[] = [
  { pinId: 'gp0', gp: 0 },
  { pinId: 'gp1', gp: 1 },
  { pinId: 'gp2', gp: 2 },
  { pinId: 'gp3', gp: 3 },
  { pinId: 'gp4', gp: 4 },
  { pinId: 'gp5', gp: 5 },
  { pinId: 'gp6', gp: 6 },
  { pinId: 'gp7', gp: 7 },
  { pinId: 'gp8', gp: 8 },
  { pinId: 'gp9', gp: 9 },
  { pinId: 'gp10', gp: 10 },
  { pinId: 'gp11', gp: 11 },
  { pinId: 'gp12', gp: 12 },
  { pinId: 'gp13', gp: 13 },
  { pinId: 'gp14', gp: 14 },
  { pinId: 'gp15', gp: 15 },
  { pinId: 'gp16', gp: 16 },
  { pinId: 'gp17', gp: 17 },
  { pinId: 'gp18', gp: 18 },
  { pinId: 'gp19', gp: 19 },
  { pinId: 'gp20', gp: 20 },
  { pinId: 'gp21', gp: 21 },
  { pinId: 'gp22', gp: 22 },
  { pinId: 'gp25', gp: 25 },
  { pinId: 'adc0', gp: 26, adcChannel: 0 },
  { pinId: 'adc1', gp: 27, adcChannel: 1 },
  { pinId: 'adc2', gp: 28, adcChannel: 2 },
];

export const RP2040_PIN_MAPPINGS: McuPinMappingEntry[] = RP2040_PIN_ROUTES.map((r) => ({
  pinId: r.pinId,
  gpioLabel: `GP${r.gp}`,
  portName: 'SIO',
  bitIndex: r.gp,
  adcChannel: r.adcChannel,
  pwmChannel: r.gp % 16,
  roles:
    r.gp === 0
      ? ['gpio', 'uart_tx', 'pwm']
      : r.gp === 1
        ? ['gpio', 'uart_rx', 'pwm']
        : r.gp === 4
          ? ['gpio', 'i2c_sda', 'pwm']
          : r.gp === 5
            ? ['gpio', 'i2c_scl', 'pwm']
            : r.adcChannel !== undefined
              ? ['gpio', 'adc']
              : ['gpio', 'pwm'],
}));

/**
 * Generates an authentic bare-metal ARM Cortex-M0+ Thumb-1 machine code image
 * mapped at `FLASH_START_ADDRESS (0x10000000)` that:
 * 1. Configures IO_BANK0 FUNCSEL=5 (SIO) for GP15 and GP25 (Pico onboard LED)
 * 2. Enables output drivers via SIO_GPIO_OE_SET (0xD0000024)
 * 3. Emits `'RP2040 '` characters to UART0_DR (0x40034000)
 * 4. Toggles GP15 & GP25 via SIO_GPIO_OUT_XOR (0xD000001C) in a delay loop
 */
export function buildDefaultRp2040BlinkBin(): Uint8Array {
  const halfWords: number[] = [];
  const u32Pool: Array<{ patchIdx: number; value: number }> = [];

  const emit16 = (hw: number) => halfWords.push(hw & 0xffff);
  // Reserve 4 halfwords (8 bytes) for Cortex-M0+ Vector Table (SP, Reset_Handler)
  emit16(0);
  emit16(0);
  emit16(0);
  emit16(0);

  // Thumb-1 helpers:
  const ldrLit = (rt: number, val: number) => {
    const patchIdx = halfWords.length;
    emit16(0x4800 | ((rt & 7) << 8));
    u32Pool.push({ patchIdx, value: val >>> 0 });
  };
  const movs = (rd: number, imm8: number) => emit16(0x2000 | ((rd & 7) << 8) | (imm8 & 0xff));
  const str = (rt: number, rn: number, immWordOffset = 0) =>
    emit16(0x6000 | ((immWordOffset & 0x1f) << 6) | ((rn & 7) << 3) | (rt & 7));
  const subs = (rd: number, imm8: number) => emit16(0x3800 | ((rd & 7) << 8) | (imm8 & 0xff));
  const bneRel = (deltaHalfwords: number) => emit16(0xd100 | (deltaHalfwords & 0xff));
  const bRel = (deltaHalfwords: number) => emit16(0xe000 | (deltaHalfwords & 0x7ff));

  // Set GPIO15_CTRL (0x4001407C) & GPIO25_CTRL (0x400140CC) = 5 (SIO)
  movs(1, 5);
  ldrLit(0, 0x4001407c);
  str(1, 0, 0);
  ldrLit(0, 0x400140cc);
  str(1, 0, 0);

  // Set GPIO0_CTRL (0x40014004) = 2 (UART0_TX) and write UART0 LCR_H/CR greeting
  movs(1, 2);
  ldrLit(0, 0x40014004);
  str(1, 0, 0);
  // Enable UART0: UARTCR = 0x301 (UARTEN | TXE | RXE) at 0x40034030
  ldrLit(0, 0x40034030);
  ldrLit(1, 0x00000301);
  str(1, 0, 0);
  ldrLit(0, 0x40034000);
  for (const ch of 'RP2040 Cortex-M0+ Online\n') {
    movs(1, ch.charCodeAt(0));
    str(1, 0, 0);
  }

  // Enable SIO output on GP15 and GP25: mask = (1<<15) | (1<<25) = 0x02008000
  ldrLit(2, 0x02008000);
  ldrLit(0, 0xd0000024); // SIO_GPIO_OE_SET
  str(2, 0, 0);

  // Loop: toggle via SIO_GPIO_OUT_XOR (0xD000001C) + delay
  ldrLit(3, 0xd000001c);
  const loopIdx = halfWords.length;
  str(2, 3, 0); // XOR toggle GP15 & GP25
  ldrLit(4, 30_000);
  const delayIdx = halfWords.length;
  subs(4, 1);
  // PC in Thumb is current + 2 halfwords => offset = delayIdx - (current + 2)
  bneRel(delayIdx - (halfWords.length + 2));
  bRel(loopIdx - (halfWords.length + 2));

  // Align literal pool to 4 bytes
  if (halfWords.length % 2 !== 0) {
    emit16(0x46c0); // NOP (mov r8, r8)
  }

  // Emit 32-bit literal pool & patch PC-relative LDR instructions
  for (const entry of u32Pool) {
    const litHalfIdx = halfWords.length;
    const pcAlignedBase = (entry.patchIdx * 2 + 4) & ~3;
    const byteDelta = litHalfIdx * 2 - pcAlignedBase;
    halfWords[entry.patchIdx] = halfWords[entry.patchIdx]! | ((byteDelta >> 2) & 0xff);
    emit16(entry.value & 0xffff);
    emit16((entry.value >>> 16) & 0xffff);
  }

  // Patch Cortex-M0+ Vector Table (SP = 0x20040000, Reset = 0x10000009)
  halfWords[0] = 0x0000;
  halfWords[1] = 0x2004;
  halfWords[2] = 0x0009;
  halfWords[3] = 0x1000;

  const out = new Uint8Array(halfWords.length * 2);
  for (let i = 0; i < halfWords.length; i++) {
    out[i * 2] = halfWords[i]! & 0xff;
    out[i * 2 + 1] = (halfWords[i]! >> 8) & 0xff;
  }
  return out;
}

/** Flash blocks of a .uf2 file, or null when the bytes are a plain image */
function parseUf2(raw: Uint8Array): Array<{ addr: number; data: Uint8Array }> | null {
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (raw.length < 512 || dv.getUint32(0, true) !== 0x0a324655) return null;
  const blocks: Array<{ addr: number; data: Uint8Array }> = [];
  for (let off = 0; off + 512 <= raw.length; off += 512) {
    const size = dv.getUint32(off + 16, true);
    if (dv.getUint32(off, true) !== 0x0a324655 || size > 476) throw new Error('Invalid UF2 block.');
    if (dv.getUint32(off + 8, true) & 1) continue; // not for main flash
    blocks.push({ addr: dv.getUint32(off + 12, true), data: raw.subarray(off + 32, off + 32 + size) });
  }
  return blocks;
}

/**
 * Genuine ARM Cortex-M0+ Raspberry Pi Pico (RP2040) emulator powered by `rp2040js`
 * executing Thumb binaries directly inside the Web Worker and mapped cleanly onto MNA pins.
 */
export class Rp2040McuInstance extends SketchCapableMcu {
  readonly architecture = 'arm_rp2040' as const;
  readonly displayName = 'RP2040 Cortex-M0+ (rp2040js)';
  readonly defaultVdd = 3.3;
  readonly pinMappings = RP2040_PIN_MAPPINGS;

  private rp2040: RP2040;
  private freqHz: number;
  private loadedSegments: Array<{ addr: number; data: Uint8Array }> = [];
  private entryPoint?: number;

  private uart = new UartLog();
  private compiledOk = false;
  private compileErrors: Array<{ line: number; col: number; message: string }> = [];
  private imageByteCount = 0;
  private mode: 'c' | 'asm' | 'hex' | 'elf' | 'bin' = 'bin';
  private firmwareName?: string;

  constructor(freqHz = 12_000_000) {
    super();
    this.freqHz = Math.max(100_000, freqHz);
    this.rp2040 = new RP2040();
    this.rp2040.logger = new ConsoleLogger(LogLevel.Error, false);

    this.rp2040.uart[0]!.onByte = (val: number) => {
      this.uart.put(val & 0xff);
    };

    // Load verified bare-metal Cortex-M0+ blink + UART demo at boot
    this.loadDemo(this.freqHz);
  }

  protected loadDemo(clockHz: number): FirmwareLoadResult {
    this.freqHz = Math.max(100_000, clockHz);
    const demoBin = buildDefaultRp2040BlinkBin();
    this.loadedSegments = [{ addr: FLASH_START_ADDRESS, data: demoBin }];
    this.entryPoint = undefined;
    this.imageByteCount = demoBin.length;
    this.compiledOk = true;
    this.compileErrors = [];
    this.mode = 'bin';
    this.firmwareName = 'pico_m0plus_boot.bin';
    this.demoActive = true;
    this.resetNative();
    return { ok: true, errors: [] };
  }

  protected nativeState(): FirmwareLoadResult {
    return { ok: this.compiledOk, errors: this.compileErrors };
  }

  protected loadNative(payload: FirmwareBinaryPayload, clockHz: number): FirmwareLoadResult {
    this.freqHz = Math.max(100_000, clockHz);
    this.mode = payload.format;
    this.firmwareName = payload.fileName;

    try {
      let segments: Array<{ addr: number; data: Uint8Array }>;
      let entryPoint: number | undefined;
      if (payload.format === 'hex') {
        const parsed = parseIntelHex(payload.data);
        segments = parsed.segments.map((s) => ({
          addr: s.addr < 0x10000000 ? FLASH_START_ADDRESS + s.addr : s.addr,
          data: s.data,
        }));
        entryPoint = parsed.entryPoint;
      } else if (payload.format === 'elf') {
        const parsed = parseElf32(decodeBase64ToBytes(payload.data));
        segments = parsed.segments;
        entryPoint = parsed.entryPoint;
      } else {
        const raw = decodeBase64ToBytes(payload.data);
        segments = parseUf2(raw) ?? [{ addr: FLASH_START_ADDRESS, data: raw }];
      }

      this.loadedSegments = segments;
      this.entryPoint = entryPoint;
      this.imageByteCount = segments.reduce((sum, s) => sum + s.data.length, 0);
      this.compiledOk = true;
      this.compileErrors = [];
      this.resetNative();
      return { ok: true, errors: [] };
    } catch (err) {
      const msg =
        err instanceof FirmwareParseError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Invalid RP2040 firmware binary.';
      this.compiledOk = false;
      this.compileErrors = [{ line: 1, col: 1, message: msg }];
      this.resetNative();
      return { ok: false, errors: this.compileErrors };
    }
  }

  protected resetNative(): void {
    this.uart.clear();
    this.rp2040.reset();
    for (const seg of this.loadedSegments) {
      if (seg.addr >= FLASH_START_ADDRESS && seg.addr < FLASH_START_ADDRESS + this.rp2040.flash.length) {
        const off = seg.addr - FLASH_START_ADDRESS;
        const copyLen = Math.min(seg.data.length, this.rp2040.flash.length - off);
        if (copyLen > 0) this.rp2040.flash.set(seg.data.subarray(0, copyLen), off);
      } else if (seg.addr >= RAM_START_ADDRESS && seg.addr < RAM_START_ADDRESS + this.rp2040.sram.length) {
        const off = seg.addr - RAM_START_ADDRESS;
        const copyLen = Math.min(seg.data.length, this.rp2040.sram.length - off);
        if (copyLen > 0) this.rp2040.sram.set(seg.data.subarray(0, copyLen), off);
      }
    }
    this.rp2040.core.VTOR = FLASH_START_ADDRESS;
    this.rp2040.core.reset();
    if (this.entryPoint && (this.rp2040.core.PC === 0 || this.rp2040.core.PC === 0xfffffffe)) {
      this.rp2040.core.SP = RAM_START_ADDRESS + 0x40000;
      this.rp2040.core.PC = this.entryPoint & ~1;
    }
  }

  protected syncNative(
    comp: PlacedComponent,
    netlist: CompiledNetlist,
    nodeVoltages: Float64Array,
  ): void {
    for (const route of RP2040_PIN_ROUTES) {
      const node = netlist.pinToNode[`${comp.id}:${route.pinId}`] ?? 0;
      const v = nodeVoltages[node] ?? 0;
      const pin = this.rp2040.gpio[route.gp];
      if (pin && !pin.outputEnable) {
        pin.setInputValue(v >= 1.65);
      }
      if (route.adcChannel !== undefined) {
        this.rp2040.adc.channelValues[route.adcChannel] = Math.max(0, Math.min(3.3, v));
      }
    }
  }

  protected stepNative(dtSec: number): void {
    if (!this.compiledOk) return;
    this.uart.now += dtSec;
    // One byte per step, only once the program has enabled the receiver (UARTCR.UARTEN | RXE)
    const rxUart = this.rp2040.uart[0]!;
    if (this.rxPending.length > 0 && (rxUart.readUint32(0x30) & 0x201) === 0x201) rxUart.feedByte(this.rxPending.shift()!);
    const cycleNanos = 1e9 / this.freqHz;
    const targetCycles = Math.max(1, Math.min(36_000, Math.round(dtSec * this.freqHz)));
    const stopAt = this.rp2040.core.cycles + targetCycles;
    let safety = 0;

    const simClock = this.rp2040.clock as unknown as {
      nanosToNextAlarm: number;
      tick: (deltaNanos: number) => void;
    };
    while (this.rp2040.core.cycles < stopAt && safety++ < targetCycles) {
      if (this.rp2040.core.waiting) {
        const stepNanos = Math.min(
          simClock.nanosToNextAlarm || cycleNanos * 16,
          (stopAt - this.rp2040.core.cycles) * cycleNanos,
        );
        simClock.tick(Math.max(cycleNanos, stepNanos));
        this.rp2040.core.cycles += Math.max(1, Math.round(stepNanos / cycleNanos));
      } else {
        const cyc = this.rp2040.core.executeInstruction();
        simClock.tick(cyc * cycleNanos);
      }
    }
  }

  protected nativeDrivers(comp: PlacedComponent, netlist: CompiledNetlist): MixedSignalDriver[] {
    const drivers: MixedSignalDriver[] = [];
    for (const route of RP2040_PIN_ROUTES) {
      const node = netlist.pinToNode[`${comp.id}:${route.pinId}`] ?? 0;
      if (node <= 0) continue;
      const pin = this.rp2040.gpio[route.gp];
      if (!pin) continue;

      const st = pin.value;
      let state: LogicValue = 'Z';
      let pullup = false;
      if (st === GPIOPinState.High) state = '1';
      else if (st === GPIOPinState.Low) state = '0';
      else if (st === GPIOPinState.InputPullUp) pullup = true;

      drivers.push({
        compId: comp.id,
        pinId: route.pinId,
        node,
        state,
        vdd: 3.3,
        rOut: state === 'Z' ? 1e7 : 25,
        pullup,
      });
    }
    return drivers;
  }

  protected nativeTelemetry(): McuTelemetry {
    const registers = Array.from(this.rp2040.core.registers);
    const adcValues: number[] = [];
    for (let c = 0; c < 4; c++) {
      const v = Number(this.rp2040.adc.channelValues[c] ?? 0);
      adcValues.push(Math.round((v / 3.3) * 4095));
    }

    const uartOutput = this.uart.text();

    return {
      pc: this.rp2040.core.PC >>> 0,
      cycles: this.rp2040.core.cycles,
      registers,
      regMap: buildRp2040Registers(this.rp2040),
      gpioDir: this.rp2040.sio.gpioOutputEnable >>> 0,
      gpioOut: this.rp2040.sio.gpioValue >>> 0,
      gpioIn: this.rp2040.gpioValues >>> 0,
      pwmDuty: this.rp2040.pwm.channels.slice(0, 8).map((ch) => ch.cc),
      adcValues,
      uartOutput,
      uartLog: this.uart.entries(),
      compiled: this.compiledOk,
      compileErrors: this.compileErrors,
      instructionCount: Math.floor(this.imageByteCount / 2),
      disassembly: [
        `// ARM Cortex-M0+ Thumb Flash: ${this.imageByteCount} bytes`,
        `// PC=0x${(this.rp2040.core.PC >>> 0).toString(16).padStart(8, '0')}  SP=0x${(this.rp2040.core.SP >>> 0).toString(16).padStart(8, '0')}  SIO_OUT=0x${(this.rp2040.sio.gpioValue >>> 0).toString(16)}`,
      ],
      mode: this.mode,
      arch: this.architecture,
      firmwareName: this.firmwareName,
    };
  }
}
