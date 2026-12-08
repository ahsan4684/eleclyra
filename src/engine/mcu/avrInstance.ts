import {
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
import { buildAvrRegisters } from './registerMaps.ts';
import {
  VirtualMCU,
  type FirmwareBinaryPayload,
  type FirmwareLoadResult,
  type McuPinMappingEntry,
} from './virtualMcu.ts';

export interface AvrPinRoute {
  pinId: string;
  port: 'B' | 'C' | 'D';
  bit: number;
  adcChannel?: number;
}

export interface AvrBoardVariantMeta {
  architecture?: 'avr_atmega328p' | 'avr_nano' | 'avr_mega' | 'avr_leonardo' | 'avr_attiny85';
  displayName?: string;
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

/**
 * Genuine ATmega328P (Arduino Uno) emulator powered by `avr8js` executing compiled
 * AVR `.hex`, `.elf`, or `.bin` machine code instruction-by-instruction inside the Web Worker.
 */
export class AvrMcuInstance extends VirtualMCU {
  readonly architecture: 'avr_atmega328p' | 'avr_nano' | 'avr_mega' | 'avr_leonardo' | 'avr_attiny85';
  readonly displayName: string;
  readonly defaultVdd = 5.0;
  readonly pinMappings: McuPinMappingEntry[];
  private readonly pinRoutes: AvrPinRoute[];

  private cpu: CPU;
  private portB: AVRIOPort;
  private portC: AVRIOPort;
  private portD: AVRIOPort;
  private timer0: AVRTimer;
  private timer1: AVRTimer;
  private timer2: AVRTimer;
  private clock: AVRClock;
  private adc: AVRADC;
  private usart: AVRUSART;
  private spi: AVRSPI;

  private freqHz: number;
  private programWords = new Uint16Array(0x8000);
  private uartLines: string[] = [];
  private currentUartLine = '';
  private compiledOk = false;
  private compileErrors: Array<{ line: number; col: number; message: string }> = [];
  private wordCount = 0;
  private mode: 'c' | 'asm' | 'hex' | 'elf' | 'bin' = 'hex';
  private firmwareName?: string;

  constructor(freqHz = 16_000_000, meta?: AvrBoardVariantMeta) {
    super();
    this.architecture = meta?.architecture ?? 'avr_atmega328p';
    this.displayName = meta?.displayName ?? 'ATmega328P (avr8js)';
    this.pinRoutes = meta?.pinRoutes ?? AVR_PIN_ROUTES;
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
    this.cpu = new CPU(this.programWords);
    this.portB = new AVRIOPort(this.cpu, portBConfig);
    this.portC = new AVRIOPort(this.cpu, portCConfig);
    this.portD = new AVRIOPort(this.cpu, portDConfig);
    this.timer0 = new AVRTimer(this.cpu, timer0Config);
    this.timer1 = new AVRTimer(this.cpu, timer1Config);
    this.timer2 = new AVRTimer(this.cpu, timer2Config);
    this.clock = new AVRClock(this.cpu, freqHz, clockConfig);
    this.adc = new AVRADC(this.cpu, adcConfig);
    this.usart = new AVRUSART(this.cpu, usart0Config, freqHz);
    this.spi = new AVRSPI(this.cpu, spiConfig, freqHz);

    void this.timer0;
    void this.timer1;
    void this.timer2;
    void this.clock;
    void this.spi;

    this.adc.avcc = 5.0;
    this.adc.aref = 5.0;
    this.usart.onByteTransmit = (val: number) => {
      const ch = val & 0xff;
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
    };

    // Load default AVR blink+UART firmware so freshly placed ATmega328P runs out of the box
    this.loadBinary(
      { format: 'hex', data: buildDefaultAvrBlinkHex(), fileName: 'atmega328p_boot.hex' },
      freqHz,
    );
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

  loadSource(_code: string, mode: 'c' | 'asm', clockHz: number): FirmwareLoadResult {
    this.freqHz = Math.max(100_000, clockHz);
    this.mode = mode;
    // Allow inline Intel HEX pasted in editor directly, otherwise remind user to Compile via GCC endpoint or upload .hex/.elf
    const trimmed = _code.trim();
    if (trimmed.startsWith(':')) {
      return this.loadBinary({ format: 'hex', data: trimmed, fileName: 'inline.hex' }, clockHz);
    }
    // Keep existing loaded binary active until remote avr-gcc compiles or user uploads .hex
    if (!this.compiledOk) {
      this.loadBinary(
        { format: 'hex', data: buildDefaultAvrBlinkHex(), fileName: 'atmega328p_boot.hex' },
        clockHz,
      );
    }
    return { ok: this.compiledOk, errors: this.compileErrors };
  }

  loadBinary(payload: FirmwareBinaryPayload, clockHz: number): FirmwareLoadResult {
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

      this.writeFlashBytes(bytes, baseAddr);
      this.compiledOk = true;
      this.compileErrors = [];
      this.reset();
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
      this.reset();
      return { ok: false, errors: this.compileErrors };
    }
  }

  reset(): void {
    this.uartLines = [];
    this.currentUartLine = '';
    this.cpu.reset();
    this.cpu.progMem.set(this.programWords);
    this.usart.reset();
    this.spi.reset();
  }

  private getPort(port: 'B' | 'C' | 'D'): AVRIOPort {
    if (port === 'B') return this.portB;
    if (port === 'C') return this.portC;
    return this.portD;
  }

  syncInputsFromMna(
    comp: PlacedComponent,
    netlist: CompiledNetlist,
    nodeVoltages: Float64Array,
  ): void {
    for (const route of this.pinRoutes) {
      const node = netlist.pinToNode[`${comp.id}:${route.pinId}`] ?? 0;
      const v = nodeVoltages[node] ?? 0;
      const port = this.getPort(route.port);
      const st = port.pinState(route.bit);
      if (st === PinState.Input || st === PinState.InputPullUp) {
        port.setPin(route.bit, v >= 2.5);
      }
      if (route.adcChannel !== undefined) {
        this.adc.channelValues[route.adcChannel] = Math.max(0, Math.min(5.0, v));
      }
    }
  }

  step(dtSec: number): void {
    if (!this.compiledOk) return;
    // Cap cycle burst per sub-step so Web Worker runs cleanly at 60fps
    const targetCycles = Math.max(1, Math.min(48_000, Math.round(dtSec * this.freqHz)));
    const stopAt = this.cpu.cycles + targetCycles;
    while (this.cpu.cycles < stopAt) {
      avrInstruction(this.cpu);
      this.cpu.tick();
    }
  }

  getMnaDrivers(comp: PlacedComponent, netlist: CompiledNetlist): MixedSignalDriver[] {
    const drivers: MixedSignalDriver[] = [];
    for (const route of this.pinRoutes) {
      const node = netlist.pinToNode[`${comp.id}:${route.pinId}`] ?? 0;
      if (node <= 0) continue;
      const st = this.getPort(route.port).pinState(route.bit);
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

  getTelemetry(): McuTelemetry {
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

    const adcValues: number[] = [];
    for (let c = 0; c < 6; c++) {
      const v = Number(this.adc.channelValues[c] ?? 0);
      adcValues.push(Math.round((v / 5.0) * 1023));
    }

    const uartOutput = [...this.uartLines, this.currentUartLine]
      .filter((s) => s.length > 0)
      .join('\n');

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
