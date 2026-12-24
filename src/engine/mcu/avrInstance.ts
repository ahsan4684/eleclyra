import { UartLog } from './uartLog.ts';
import {
  AVREEPROM,
  EEPROMMemoryBackend,
  AVRADC,
  AVRClock,
  AVRIOPort,
  AVRSPI,
  AVRTimer,
  AVRUSART,
  CPU,
  PinState,
  adcConfig,
  avrInstruction,
  clockConfig,
  portBConfig,
  portCConfig,
  portDConfig,
  spiConfig,
  timer0Config,
  timer1Config,
  timer2Config,
  usart0Config,
} from 'avr8js';
import type { MixedSignalDriver } from '../mna/mnaSolver.ts';
import type { CompiledNetlist, LogicValue, McuTelemetry, PlacedComponent } from '../types.ts';
import {
  buildIntelHex,
  decodeBase64ToBytes,
  FirmwareParseError,
  parseElf32,
  parseIntelHex,
} from './firmwareParsers.ts';
import { AVR_CHIPS, CLASSIC_SRAM_BYTES, type AvrChip, type AvrChipId, type AvrPortName } from './avrChips.ts';
import { buildAvrRegisters } from './registerMaps.ts';
import { SketchCapableMcu } from './sketchMcu.ts';
import {
  type FirmwareBinaryPayload,
  type FirmwareLoadResult,
  type McuArchitectureId,
  type McuPinMappingEntry,
} from './virtualMcu.ts';

export interface AvrPinRoute {
  pinId: string;
  port: AvrPortName;
  bit: number;
  adcChannel?: number;
}

export interface AvrBoardVariantMeta {
  architecture?: string;
  displayName?: string;
  /** Silicon to emulate for uploaded binaries (register map, vectors, timers, USART, ADC). Default ATmega328P. */
  chip?: AvrChipId;
  pinRoutes?: AvrPinRoute[];
  pinMappings?: McuPinMappingEntry[];
}

const AVR_PIN_ROUTES: AvrPinRoute[] = [
  { pinId: 'd0', port: 'D', bit: 0 },
  { pinId: 'd1', port: 'D', bit: 1 },
  { pinId: 'd2', port: 'D', bit: 2 },
  { pinId: 'd3', port: 'D', bit: 3 },
  { pinId: 'd4', port: 'D', bit: 4 },
  { pinId: 'd5', port: 'D', bit: 5 },
  { pinId: 'd6', port: 'D', bit: 6 },
  { pinId: 'd7', port: 'D', bit: 7 },
  { pinId: 'd8', port: 'B', bit: 0 },
  { pinId: 'd9', port: 'B', bit: 1 },
  { pinId: 'd10', port: 'B', bit: 2 },
  { pinId: 'd11', port: 'B', bit: 3 },
  { pinId: 'd12', port: 'B', bit: 4 },
  { pinId: 'd13', port: 'B', bit: 5 },
  { pinId: 'a0', port: 'C', bit: 0, adcChannel: 0 },
  { pinId: 'a1', port: 'C', bit: 1, adcChannel: 1 },
  { pinId: 'a2', port: 'C', bit: 2, adcChannel: 2 },
  { pinId: 'a3', port: 'C', bit: 3, adcChannel: 3 },
  { pinId: 'a4', port: 'C', bit: 4, adcChannel: 4 },
  { pinId: 'a5', port: 'C', bit: 5, adcChannel: 5 },
];

export const AVR_PIN_MAPPINGS: McuPinMappingEntry[] = AVR_PIN_ROUTES.map((r, idx) => ({
  pinId: r.pinId,
  gpioLabel: `${r.pinId.toUpperCase()} (P${r.port}${r.bit})`,
  portName: `PORT${r.port}`,
  bitIndex: idx,
  adcChannel: r.adcChannel,
  pwmChannel: ['d3', 'd5', 'd6', 'd9', 'd10', 'd11'].includes(r.pinId) ? r.bit : undefined,
  roles:
    r.pinId === 'd0'
      ? ['gpio', 'uart_rx']
      : r.pinId === 'd1'
        ? ['gpio', 'uart_tx']
        : r.adcChannel !== undefined
          ? ['gpio', 'adc']
          : ['gpio', 'pwm'],
}));

/**
 * Generates an authentic ATmega328P machine-code demo program (in Intel HEX) that:
 * 1. Configures PB5 (Arduino D13) as OUTPUT (`SBI DDRB, 5`)
 * 2. Initializes USART0 TX @ 115200 baud and sends `"AVR "` over `UDR0`
 * 3. Toggles PB5 (D13) in a calibrated nested AVR instruction delay loop (`SBI/CBI PORTB, 5`)
 */
export function buildDefaultAvrBlinkHex(): string {
  const words: number[] = [];
  const emit = (w: number) => words.push(w & 0xffff);
  const sbi = (ioAddr: number, bit: number) => emit(0x9a00 | ((ioAddr & 0x1f) << 3) | (bit & 7));
  const cbi = (ioAddr: number, bit: number) => emit(0x9800 | ((ioAddr & 0x1f) << 3) | (bit & 7));
  const ldi = (rd: number, k: number) =>
    emit(0xe000 | ((k & 0xf0) << 4) | (((rd - 16) & 0x0f) << 4) | (k & 0x0f));
  const sts = (addr: number, rr: number) => {
    emit(0x9200 | ((rr & 0x1f) << 4));
    emit(addr & 0xffff);
  };
  const dec = (rd: number) => emit(0x940a | ((rd & 0x1f) << 4));
  const brne = (k: number) => emit(0xf401 | ((k & 0x7f) << 3));
  const rjmp = (k: number) => emit(0xc000 | (k & 0x0fff));

  // DDRB = I/O 0x04, PORTB = I/O 0x05; USART0: UCSR0B=0xC1, UBRR0L=0xC4, UDR0=0xC6
  sbi(0x04, 5); // DDRB bit 5 (D13) output
  ldi(16, 0x08);
  sts(0x00c1, 16); // UCSR0B = TXEN0
  ldi(16, 0x08);
  sts(0x00c4, 16); // UBRR0L = 8 (115200 @ 16MHz)

  // Send boot greeting "ATmega328P\n"
  for (const ch of 'ATmega328P Ready\n') {
    ldi(16, ch.charCodeAt(0));
    sts(0x00c6, 16);
    // Short USART pace delay (~700 cycles)
    ldi(24, 0xe0);
    dec(24);
    brne(-2);
  }

  // Loop head: toggle D13 ON -> nested delay -> OFF -> nested delay -> RJMP loop
  const loopIdx = words.length;
  sbi(0x05, 5); // PORTB5 HIGH
  ldi(25, 0x18);
  const d1 = words.length;
  ldi(24, 0xff);
  dec(24);
  brne(-2);
  dec(25);
  brne(d1 - words.length - 1);

  cbi(0x05, 5); // PORTB5 LOW
  ldi(25, 0x18);
  const d2 = words.length;
  ldi(24, 0xff);
  dec(24);
  brne(-2);
  dec(25);
  brne(d2 - words.length - 1);

  rjmp(loopIdx - words.length - 1);

  const bytes = new Uint8Array(words.length * 2);
  for (let i = 0; i < words.length; i++) {
    bytes[i * 2] = words[i]! & 0xff;
    bytes[i * 2 + 1] = (words[i]! >> 8) & 0xff;
  }
  return buildIntelHex(bytes, 0);
}

/**
 * Generates an ATmega328P machine-code demo binary (Intel HEX) that:
 * 1. Configures PB5 (D13) and PB1 (D9) as OUTPUT
 * 2. Prints `"ATmega328P PWM\n"` over USART0 @ 115200 baud
 * 3. Runs a real triangle breathing PWM generator on PB1 (D9) while toggling PB5 (D13)
 */
export function buildDefaultAvrBlinkPwmHex(): string {
  const words: number[] = [];
  const emit = (w: number) => words.push(w & 0xffff);
  const sbi = (ioAddr: number, bit: number) => emit(0x9a00 | ((ioAddr & 0x1f) << 3) | (bit & 7));
  const cbi = (ioAddr: number, bit: number) => emit(0x9800 | ((ioAddr & 0x1f) << 3) | (bit & 7));
  const ldi = (rd: number, k: number) =>
    emit(0xe000 | ((k & 0xf0) << 4) | (((rd - 16) & 0x0f) << 4) | (k & 0x0f));
  const cpi = (rd: number, k: number) =>
    emit(0x3000 | ((k & 0xf0) << 4) | (((rd - 16) & 0x0f) << 4) | (k & 0x0f));
  const cp = (rd: number, rr: number) =>
    emit(0x1400 | ((rr & 0x10) << 5) | ((rd & 0x1f) << 4) | (rr & 0x0f));
  const sts = (addr: number, rr: number) => {
    emit(0x9200 | ((rr & 0x1f) << 4));
    emit(addr & 0xffff);
  };
  const inc = (rd: number) => emit(0x9403 | ((rd & 0x1f) << 4));
  const dec = (rd: number) => emit(0x940a | ((rd & 0x1f) << 4));
  const brlo = (k: number) => emit(0xf000 | ((k & 0x7f) << 3));
  const brne = (k: number) => emit(0xf401 | ((k & 0x7f) << 3));
  const rjmp = (k: number) => emit(0xc000 | (k & 0x0fff));

  sbi(0x04, 5); // DDRB bit 5 (D13) output
  sbi(0x04, 1); // DDRB bit 1 (D9 PWM) output
  ldi(16, 0x08);
  sts(0x00c1, 16); // UCSR0B = TXEN0
  ldi(16, 0x08);
  sts(0x00c4, 16); // UBRR0L = 8 (115200 @ 16MHz)

  for (const ch of 'ATmega328P PWM\n') {
    ldi(16, ch.charCodeAt(0));
    sts(0x00c6, 16);
    ldi(24, 0xd0);
    dec(24);
    brne(-2);
  }

  const emitPwmPeriod = () => {
    ldi(17, 0);
    const tickHead = words.length;
    cp(17, 18); // if r17 < r18 => C=1
    brlo(2);
    cbi(0x05, 1); // PB1 LOW
    rjmp(1);
    sbi(0x05, 1); // PB1 HIGH
    ldi(24, 14);
    dec(24);
    brne(-2);
    inc(17);
    cpi(17, 64);
    brlo(tickHead - words.length - 1);
  };

  const loopHead = words.length;
  sbi(0x05, 5); // D13 ON during brighten phase
  ldi(18, 4);
  const upHead = words.length;
  emitPwmPeriod();
  inc(18);
  inc(18);
  inc(18);
  inc(18);
  cpi(18, 60);
  brlo(upHead - words.length - 1);

  cbi(0x05, 5); // D13 OFF during dim phase
  ldi(18, 60);
  const downHead = words.length;
  emitPwmPeriod();
  dec(18);
  dec(18);
  dec(18);
  dec(18);
  cpi(18, 4);
  brne(downHead - words.length - 1);

  rjmp(loopHead - words.length - 1);

  const bytes = new Uint8Array(words.length * 2);
  for (let i = 0; i < words.length; i++) {
    bytes[i * 2] = words[i]! & 0xff;
    bytes[i * 2 + 1] = (words[i]! >> 8) & 0xff;
  }
  return buildIntelHex(bytes, 0);
}

/** Minimal blink for the other chips (SBI/CBI on the board LED), shown while there is no sketch and no upload */
export function buildAvrBlinkHex(ddrIo: number, portIo: number, bit: number): string {
  const bitOp = (op: number, io: number) => op | ((io & 0x1f) << 3) | (bit & 7);
  // ldi r18,d; ldi r24,0xff; ldi r25,0xff; 1: sbiw r24,1; brne 1b; dec r18; brne 1b
  const wait = [0xe220, 0xef8f, 0xef9f, 0x9701, 0xf7f1, 0x952a, 0xf7e1];
  const words = [bitOp(0x9a00, ddrIo), bitOp(0x9a00, portIo), ...wait, bitOp(0x9800, portIo), ...wait];
  words.push(0xc000 | ((-words.length) & 0x0fff)); // rjmp back to the SBI PORT
  return buildIntelHex(new Uint8Array(words.flatMap((w) => [w & 0xff, w >> 8])), 0);
}

/**
 * Genuine ATmega328P (Arduino Uno) emulator powered by `avr8js` executing compiled
 * AVR `.hex`, `.elf`, or `.bin` machine code instruction-by-instruction inside the Web Worker. ATmega8/16/32/2560 use
 * their own register maps (avrChips.ts). Arduino sketches run through the built-in compiler (sketchMcu.ts).
 */
export class AvrMcuInstance extends SketchCapableMcu {
  readonly architecture: McuArchitectureId;
  readonly displayName: string;
  readonly defaultVdd = 5.0;
  readonly pinMappings: McuPinMappingEntry[];
  private readonly pinRoutes: AvrPinRoute[];
  /** Undefined for the ATmega328P family */
  private readonly chip: AvrChip | undefined;

  private cpu!: CPU;
  private ports: Partial<Record<AvrPortName, AVRIOPort>> = {};
  private adc!: AVRADC;
  private usart!: AVRUSART;
  /** Kept when the core is rebuilt: EEPROM survives a restart */
  private eeprom: EEPROMMemoryBackend | undefined;

  private freqHz: number;
  private programWords: Uint16Array;
  private uart = new UartLog();
  private compiledOk = false;
  private compileErrors: Array<{ line: number; col: number; message: string }> = [];
  private wordCount = 0;
  private mode: 'c' | 'asm' | 'hex' | 'elf' | 'bin' = 'hex';
  private firmwareName?: string;

  constructor(freqHz = 16_000_000, meta?: AvrBoardVariantMeta) {
    super();
    this.architecture = (meta?.architecture ?? 'avr_atmega328p') as McuArchitectureId;
    this.chip = meta?.chip && meta.chip !== 'atmega328p' ? AVR_CHIPS[meta.chip] : undefined;
    this.displayName = meta?.displayName ?? `${this.chip?.name ?? 'ATmega328P'} (avr8js)`;
    this.pinRoutes = meta?.pinRoutes ?? this.chip?.routes ?? AVR_PIN_ROUTES;
    this.pinMappings =
      meta?.pinMappings ??
      this.pinRoutes.map((r, idx) => ({
        pinId: r.pinId,
        gpioLabel: `${r.pinId.toUpperCase()} (P${r.port}${r.bit})`,
        portName: `PORT${r.port}`,
        bitIndex: idx,
        adcChannel: r.adcChannel,
        roles: r.adcChannel !== undefined ? ['gpio', 'adc'] : ['gpio', 'pwm'],
      }));
    this.freqHz = freqHz;
    this.programWords = new Uint16Array(this.chip?.flashWords ?? 0x8000).fill(0xffff);
    this.buildCore();

    // Load default blink firmware so a freshly placed chip runs out of the box
    this.loadDemo(freqHz);
  }

  /** Power-on state: CPU, ports and peripherals */
  private buildCore(): void {
    if (this.chip) {
      this.cpu = new CPU(this.programWords, this.chip.ramEnd < 0x900 ? CLASSIC_SRAM_BYTES : this.chip.ramEnd + 1 - 0x100);
      const core = this.chip.build(this.cpu, this.freqHz, (bytes) => (this.eeprom ??= new EEPROMMemoryBackend(bytes)));
      this.ports = core.ports;
      this.adc = core.adc;
      this.usart = core.usart;
    } else {
      this.cpu = new CPU(this.programWords);
      this.ports = {
        B: new AVRIOPort(this.cpu, portBConfig),
        C: new AVRIOPort(this.cpu, portCConfig),
        D: new AVRIOPort(this.cpu, portDConfig),
      };
      new AVRTimer(this.cpu, timer0Config);
      new AVRTimer(this.cpu, timer1Config);
      new AVRTimer(this.cpu, timer2Config);
      new AVRClock(this.cpu, this.freqHz, clockConfig);
      this.adc = new AVRADC(this.cpu, adcConfig);
      this.usart = new AVRUSART(this.cpu, usart0Config, this.freqHz);
      new AVRSPI(this.cpu, spiConfig, this.freqHz);
      new AVREEPROM(this.cpu, (this.eeprom ??= new EEPROMMemoryBackend(1024)));
    }
    this.adc.avcc = 5.0;
    this.adc.aref = 5.0;
    this.usart.onByteTransmit = (val: number) => {
      this.uart.put(val & 0xff);
    };
  }

  protected eraseNativeEeprom(): void {
    this.eeprom?.memory.fill(0xff);
  }

  protected loadDemo(clockHz: number): FirmwareLoadResult {
    const led = this.chip?.led;
    const res = this.loadBinary(
      led
        ? { format: 'hex', data: buildAvrBlinkHex(led.ddrIo, led.portIo, led.bit), fileName: 'blink_boot.hex' }
        : { format: 'hex', data: buildDefaultAvrBlinkHex(), fileName: 'atmega328p_boot.hex' },
      clockHz,
    );
    this.demoActive = true;
    return res;
  }

  protected nativeState(): FirmwareLoadResult {
    return { ok: this.compiledOk, errors: this.compileErrors };
  }

  private writeFlashBytes(bytes: Uint8Array, baseAddress = 0): void {
    this.programWords.fill(0xffff);
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const wordAddr = (baseAddress + i) >> 1;
      if (wordAddr >= 0 && wordAddr < this.programWords.length) {
        this.programWords[wordAddr] = bytes[i]! | (bytes[i + 1]! << 8);
      }
    }
    this.wordCount = Math.ceil(bytes.length / 2);
  }

  protected loadNative(payload: FirmwareBinaryPayload, clockHz: number): FirmwareLoadResult {
    this.freqHz = Math.max(100_000, clockHz);
    this.mode = payload.format;
    this.firmwareName = payload.fileName;

    try {
      let bytes: Uint8Array;
      let baseAddr = 0;
      if (payload.format === 'hex') {
        const parsed = parseIntelHex(payload.data);
        bytes = parsed.bytes;
        baseAddr = parsed.baseAddress;
      } else if (payload.format === 'elf') {
        const parsed = parseElf32(decodeBase64ToBytes(payload.data));
        bytes = parsed.bytes;
        baseAddr = parsed.baseAddress;
      } else {
        bytes = decodeBase64ToBytes(payload.data);
      }

      if (baseAddr + bytes.length > this.programWords.length * 2) {
        throw new Error(`Program does not fit the ${this.programWords.length / 512} KB flash of this chip.`);
      }
      this.writeFlashBytes(bytes, baseAddr);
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
            : 'Invalid AVR firmware binary.';
      this.compiledOk = false;
      this.compileErrors = [{ line: 1, col: 1, message: msg }];
      this.resetNative();
      return { ok: false, errors: this.compileErrors };
    }
  }

  protected resetNative(): void {
    this.uart.clear();
    this.buildCore();
    if (this.chip) this.cpu.SP = this.chip.ramEnd;
  }

  protected syncNative(
    comp: PlacedComponent,
    netlist: CompiledNetlist,
    nodeVoltages: Float64Array,
  ): void {
    for (const route of this.pinRoutes) {
      const node = netlist.pinToNode[`${comp.id}:${route.pinId}`] ?? 0;
      const v = nodeVoltages[node] ?? 0;
      const port = this.ports[route.port];
      if (!port) continue;
      const st = port.pinState(route.bit);
      if (st === PinState.Input || st === PinState.InputPullUp) {
        port.setPin(route.bit, v >= 2.5);
      }
      if (route.adcChannel !== undefined) {
        this.adc.channelValues[route.adcChannel] = Math.max(0, Math.min(5.0, v));
      }
    }
  }

  protected stepNative(dtSec: number): void {
    if (!this.compiledOk) return;
    this.uart.now += dtSec;
    // writeByte refuses while the receiver is off or still shifting the previous byte
    if (this.rxPending.length > 0 && this.usart.writeByte(this.rxPending[0]!) !== false) this.rxPending.shift();
    // Cap cycle burst per sub-step so Web Worker runs cleanly at 60fps
    const targetCycles = Math.max(1, Math.min(48_000, Math.round(dtSec * this.freqHz)));
    const stopAt = this.cpu.cycles + targetCycles;
    while (this.cpu.cycles < stopAt) {
      avrInstruction(this.cpu);
      this.cpu.tick();
    }
  }

  protected nativeDrivers(comp: PlacedComponent, netlist: CompiledNetlist): MixedSignalDriver[] {
    const drivers: MixedSignalDriver[] = [];
    for (const route of this.pinRoutes) {
      const node = netlist.pinToNode[`${comp.id}:${route.pinId}`] ?? 0;
      if (node <= 0) continue;
      const port = this.ports[route.port];
      if (!port) continue;
      const st = port.pinState(route.bit);
      let state: LogicValue = 'Z';
      let pullup = false;
      if (st === PinState.High) state = '1';
      else if (st === PinState.Low) state = '0';
      else if (st === PinState.InputPullUp) pullup = true;

      drivers.push({
        compId: comp.id,
        pinId: route.pinId,
        node,
        state,
        vdd: 5.0,
        rOut: state === 'Z' ? 1e7 : 25,
        pullup,
      });
    }
    return drivers;
  }

  private adcReadings(): number[] {
    return Array.from({ length: this.adc.channelValues.length }, (_, c) =>
      Math.round((Number(this.adc.channelValues[c] ?? 0) / 5.0) * 1023),
    );
  }

  /** Telemetry of the non-328P chips: GPIO bit n is route n (the Arduino pin number) */
  private chipTelemetry(chip: AvrChip): McuTelemetry {
    const data = this.cpu.data;
    let gpioDir = 0;
    let gpioOut = 0;
    let gpioIn = 0;
    this.pinRoutes.slice(0, 32).forEach((r, n) => {
      const io = chip.io[r.port];
      if (!io) return;
      gpioDir |= ((data[io.DDR]! >> r.bit) & 1) << n;
      gpioOut |= ((data[io.PORT]! >> r.bit) & 1) << n;
      gpioIn |= ((data[io.PIN]! >> r.bit) & 1) << n;
    });
    const pc = this.cpu.pc * 2;
    const entry = (group: string, name: string, addr: number, width: 8 | 16 | 32, value: number) => ({ group, name, addr, width, value });
    return {
      pc,
      cycles: this.cpu.cycles,
      registers: Array.from(data.subarray(0, 32)),
      regMap: [
        entry('Core', 'PC', -1, 32, pc),
        entry('Core', 'CYCLES', -1, 32, this.cpu.cycles >>> 0),
        ...Array.from({ length: 32 }, (_, r) => entry('Core (R0–R31)', `R${r}`, r, 8, data[r] ?? 0)),
        ...chip.registers.map(([group, name, addr]) => entry(group, name, addr, 8, data[addr] ?? 0)),
      ],
      gpioDir: gpioDir >>> 0,
      gpioOut: gpioOut >>> 0,
      gpioIn: gpioIn >>> 0,
      pwmDuty: chip.ocr.map((a) => data[a] ?? 0),
      adcValues: this.adcReadings(),
      uartOutput: this.uart.text(),
      uartLog: this.uart.entries(),
      compiled: this.compiledOk,
      compileErrors: this.compileErrors,
      instructionCount: this.wordCount,
      disassembly: [`// ${chip.name} Flash: ${this.wordCount} AVR words (PC = 0x${pc.toString(16)})`],
      mode: this.mode,
      arch: this.architecture,
      firmwareName: this.firmwareName,
    };
  }

  protected nativeTelemetry(): McuTelemetry {
    if (this.chip) return this.chipTelemetry(this.chip);
    const registers = Array.from(this.cpu.data.subarray(0, 32));
    const portBOut = this.cpu.data[portBConfig.PORT] ?? 0;
    const portDOut = this.cpu.data[portDConfig.PORT] ?? 0;
    const portBDir = this.cpu.data[portBConfig.DDR] ?? 0;
    const portDDir = this.cpu.data[portDConfig.DDR] ?? 0;

    // Pack standard Uno digital pins 0..13 cleanly into bitmask for visual LED/D13 telemetry
    const gpioOut = ((portBOut & 0x3f) << 8) | (portDOut & 0xff);
    const gpioDir = ((portBDir & 0x3f) << 8) | (portDDir & 0xff);
    const gpioIn =
      (((this.cpu.data[portBConfig.PIN] ?? 0) & 0x3f) << 8) |
      ((this.cpu.data[portDConfig.PIN] ?? 0) & 0xff);

    const adcValues = this.adcReadings().slice(0, 6);

    const uartOutput = this.uart.text();

    return {
      pc: this.cpu.pc * 2,
      cycles: this.cpu.cycles,
      registers,
      regMap: buildAvrRegisters(this.cpu.data, this.cpu.pc * 2, this.cpu.cycles),
      gpioDir,
      gpioOut,
      gpioIn,
      pwmDuty: [
        this.cpu.data[timer0Config.OCRA] ?? 0,
        this.cpu.data[timer0Config.OCRB] ?? 0,
        this.cpu.data[timer1Config.OCRA] ?? 0,
        this.cpu.data[timer1Config.OCRB] ?? 0,
        this.cpu.data[timer2Config.OCRA] ?? 0,
        this.cpu.data[timer2Config.OCRB] ?? 0,
      ],
      adcValues,
      uartOutput,
      uartLog: this.uart.entries(),
      compiled: this.compiledOk,
      compileErrors: this.compileErrors,
      instructionCount: this.wordCount,
      disassembly: [
        `// ATmega328P Flash: ${this.wordCount} AVR words (PC = 0x${(this.cpu.pc * 2).toString(16)})`,
        `// DDRB=0x${portBDir.toString(16)} PORTB=0x${portBOut.toString(16)} DDRD=0x${portDDir.toString(16)} PORTD=0x${portDOut.toString(16)}`,
      ],
      mode: this.mode,
      arch: this.architecture,
      firmwareName: this.firmwareName,
    };
  }
}
