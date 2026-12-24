/**
 * avr8js set-ups for the chips that are not an ATmega328P: ATmega8 / 16 / 32 (classic register map) and ATmega2560.
 * Register addresses are data-space addresses, interrupt vectors are flash word addresses (datasheet tables).
 */
import {
  ADCMuxInputType,
  ADCReference,
  AVRADC,
  AVREEPROM,
  AVRIOPort,
  AVRSPI,
  AVRTimer,
  AVRUSART,
  CPU,
  EEPROMMemoryBackend,
  PCINT0,
  PCINT2,
  adcConfig,
  eepromConfig,
  portAConfig,
  portBConfig,
  portCConfig,
  portDConfig,
  portEConfig,
  portFConfig,
  portGConfig,
  portHConfig,
  portJConfig,
  portKConfig,
  portLConfig,
  spiConfig,
  timer0Config,
  timer1Config,
  timer2Config,
  usart0Config,
  type ADCMuxConfiguration,
  type AVRExternalInterrupt,
  type AVRPortConfig,
  type AVRTimerConfig,
} from 'avr8js';

export type AvrChipId = 'atmega328p' | 'atmega32' | 'atmega16' | 'atmega8' | 'atmega2560' | 'attiny85';
export type AvrPortName = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'J' | 'K' | 'L';

export interface AvrRoute {
  pinId: string;
  port: AvrPortName;
  bit: number;
  adcChannel?: number;
}

export interface AvrCore {
  cpu: CPU;
  ports: Partial<Record<AvrPortName, AVRIOPort>>;
  adc: AVRADC;
  usart: AVRUSART;
  timers: AVRTimer[];
}

export interface AvrChip {
  name: string;
  flashWords: number;
  /** Last SRAM address: the stack pointer starts here */
  ramEnd: number;
  routes: AvrRoute[];
  /** Data-space address of DDRx / PORTx / PINx */
  io: Partial<Record<AvrPortName, { PIN: number; DDR: number; PORT: number }>>;
  /** Output compare registers reported as PWM duty */
  ocr: number[];
  registers: Array<[group: string, name: string, addr: number]>;
  /** Blink on the board LED, used while there is no sketch and no upload */
  led: { ddrIo: number; portIo: number; bit: number };
  build(cpu: CPU, freqHz: number, eeprom?: EepromFactory): Omit<AvrCore, 'cpu'>;
}

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i);
const portRoutes = (port: AvrPortName, ids: string[], adcBase?: number): AvrRoute[] =>
  ids.map((pinId, bit) => ({ pinId, port, bit, ...(adcBase !== undefined ? { adcChannel: adcBase + bit } : {}) }));

interface Irq {
  address: number;
  flagRegister: number;
  flagMask: number;
  enableRegister: number;
  enableMask: number;
}

/**
 * avr8js gives each timer its own TIFR/TIMSK write hook. The classic chips share one TIFR and one TIMSK between all
 * timers, so the hooks are replaced by one that knows every timer's flags (write-1-to-clear).
 */
function hookTimerFlags(cpu: CPU, timers: AVRTimer[], configs: AVRTimerConfig[]): void {
  const irqs: Irq[] = [];
  timers.forEach((timer, i) => {
    const t = timer as unknown as Record<'OVF' | 'OCFA' | 'OCFB' | 'OCFC', Irq>;
    irqs.push(t.OVF, t.OCFA, t.OCFB);
    if (configs[i]!.OCRC) irqs.push(t.OCFC);
  });
  const real = irqs.filter((irq) => irq.flagMask !== 0);
  for (const reg of new Set(real.map((irq) => irq.flagRegister))) {
    const own = real.filter((irq) => irq.flagRegister === reg);
    cpu.writeHooks[reg] = (value: number) => {
      for (const irq of own) if (value & irq.flagMask) cpu.clearInterrupt(irq);
      return true;
    };
  }
  for (const reg of new Set(real.map((irq) => irq.enableRegister))) {
    const own = real.filter((irq) => irq.enableRegister === reg);
    cpu.writeHooks[reg] = (value: number) => {
      cpu.data[reg] = value;
      for (const irq of own) cpu.updateInterruptEnable(irq, value);
      return true;
    };
  }
}

// ---------------------------------------------------------------------------------------------
// ATmega8 / 16 / 32
// ---------------------------------------------------------------------------------------------

interface ClassicVectors {
  int0: number;
  int1: number;
  int2?: number;
  t2comp: number;
  t2ovf: number;
  t1capt: number;
  t1compa: number;
  t1compb: number;
  t1ovf: number;
  t0comp?: number;
  t0ovf: number;
  spi: number;
  rxc: number;
  udre: number;
  txc: number;
  adc: number;
  ee: number;
}

/** Unused data space above SRAM: stands in for registers the classic chips do not have or share */
const V = { TCCR0A: 0x900, TCCR0B: 0x901, OCR0B: 0x902, TCCR2A: 0x903, TCCR2B: 0x904, OCR2B: 0x905, TCCR1C: 0x906, UCSRC: 0x907, UBRRH: 0x908, ISC2: 0x909, ADCSRB: 0x90a, DIDR0: 0x90b, UNUSED: 0x90c };
const CLASSIC_DATA_BYTES = 0xa00;

const CLASSIC_IO = {
  A: { PIN: 0x39, DDR: 0x3a, PORT: 0x3b },
  B: { PIN: 0x36, DDR: 0x37, PORT: 0x38 },
  C: { PIN: 0x33, DDR: 0x34, PORT: 0x35 },
  D: { PIN: 0x30, DDR: 0x31, PORT: 0x32 },
};

function classicRegisters(has: { portA: boolean }): AvrChip['registers'] {
  const out: AvrChip['registers'] = [];
  for (const [port, io] of Object.entries(CLASSIC_IO)) {
    if (port === 'A' && !has.portA) continue;
    out.push([`GPIO Port ${port}`, `PIN${port}`, io.PIN], [`GPIO Port ${port}`, `DDR${port}`, io.DDR], [`GPIO Port ${port}`, `PORT${port}`, io.PORT]);
  }
  const add = (group: string, list: Array<[string, number]>) => list.forEach(([n, a]) => out.push([group, n, a]));
  add('Timer/Counter 0', [['TCCR0', 0x53], ['TCNT0', 0x52], ['OCR0', 0x5c]]);
  add('Timer/Counter 1', [['TCCR1A', 0x4f], ['TCCR1B', 0x4e], ['TCNT1L', 0x4c], ['TCNT1H', 0x4d], ['OCR1AL', 0x4a], ['OCR1AH', 0x4b], ['OCR1BL', 0x48], ['OCR1BH', 0x49], ['ICR1L', 0x46], ['ICR1H', 0x47]]);
  add('Timer/Counter 2', [['TCCR2', 0x45], ['TCNT2', 0x44], ['OCR2', 0x43]]);
  add('Interrupts', [['TIMSK', 0x59], ['TIFR', 0x58], ['GICR', 0x5b], ['GIFR', 0x5a], ['MCUCR', 0x55]]);
  add('USART', [['UDR', 0x2c], ['UCSRA', 0x2b], ['UCSRB', 0x2a], ['UBRRL', 0x29]]);
  add('ADC', [['ADMUX', 0x27], ['ADCSRA', 0x26], ['ADCH', 0x25], ['ADCL', 0x24]]);
  add('CPU / System', [['SPL', 0x5d], ['SPH', 0x5e], ['SREG', 0x5f]]);
  return out;
}

export type EepromFactory = (bytes: number) => EEPROMMemoryBackend;
const newEeprom: EepromFactory = (bytes) => new EEPROMMemoryBackend(bytes);

function buildClassic(cpu: CPU, freqHz: number, v: ClassicVectors, opt: { portA: boolean; eeprom: number; large: boolean }, eeprom: EepromFactory = newEeprom): Omit<AvrCore, 'cpu'> {
  const gicrInt = (address: number, index: number, iscOffset: number, EICR: number): AVRExternalInterrupt => ({
    EICR,
    EIMSK: 0x5b,
    EIFR: 0x5a,
    index,
    iscOffset,
    interrupt: address,
  });
  const port = (name: keyof typeof CLASSIC_IO, externalInterrupts: AVRPortConfig['externalInterrupts'] = []) =>
    new AVRIOPort(cpu, { ...CLASSIC_IO[name], externalInterrupts });
  const ports: AvrCore['ports'] = {
    B: port('B', v.int2 !== undefined ? [null, null, gicrInt(v.int2, 5, 0, V.ISC2)] : []),
    C: port('C'),
    D: port('D', [null, null, gicrInt(v.int0, 6, 0, 0x55), gicrInt(v.int1, 7, 2, 0x55)]),
  };
  if (opt.portA) ports.A = port('A');
  // writing PINx does nothing on these chips (the 328P toggles PORTx)
  for (const name of Object.keys(ports) as Array<keyof typeof CLASSIC_IO>) cpu.writeHooks[CLASSIC_IO[name].PIN] = () => true;
  // ISC2: INT2 on falling (0) or rising (1) edge
  cpu.data[V.ISC2] = 2;
  cpu.writeHooks[0x54] = (value: number) => {
    cpu.data[V.ISC2] = value & 0x40 ? 3 : 2;
    return false;
  };

  const none = { OCFC: 0, OCIEC: 0, OCRC: 0, compCInterrupt: 0, compPortC: 0, compPinC: 0 };
  const hasOc0 = v.t0comp !== undefined;
  const t0: AVRTimerConfig = {
    ...timer0Config,
    ...none,
    compAInterrupt: v.t0comp ?? 0,
    compBInterrupt: 0,
    ovfInterrupt: v.t0ovf,
    TIFR: 0x58,
    TIMSK: 0x59,
    TOV: 0x01,
    OCFA: hasOc0 ? 0x02 : 0,
    OCFB: 0,
    TOIE: 0x01,
    OCIEA: hasOc0 ? 0x02 : 0,
    OCIEB: 0,
    TCNT: 0x52,
    OCRA: hasOc0 ? 0x5c : V.UNUSED,
    OCRB: V.OCR0B,
    TCCRA: V.TCCR0A,
    TCCRB: V.TCCR0B,
    compPortA: CLASSIC_IO.B.PORT,
    compPinA: 3,
    compPortB: 0,
    externalClockPort: CLASSIC_IO.B.PORT,
    externalClockPin: 0,
  };
  const t1: AVRTimerConfig = {
    ...timer1Config,
    ...none,
    captureInterrupt: v.t1capt,
    compAInterrupt: v.t1compa,
    compBInterrupt: v.t1compb,
    ovfInterrupt: v.t1ovf,
    TIFR: 0x58,
    TIMSK: 0x59,
    TOV: 0x04,
    OCFA: 0x10,
    OCFB: 0x08,
    TOIE: 0x04,
    OCIEA: 0x10,
    OCIEB: 0x08,
    TCNT: 0x4c,
    OCRA: 0x4a,
    OCRB: 0x48,
    ICR: 0x46,
    TCCRA: 0x4f,
    TCCRB: 0x4e,
    TCCRC: V.TCCR1C,
    // ATmega32/16: OC1A = PD5, OC1B = PD4. ATmega8: OC1A = PB1, OC1B = PB2
    compPortA: opt.large ? CLASSIC_IO.D.PORT : CLASSIC_IO.B.PORT,
    compPinA: opt.large ? 5 : 1,
    compPortB: opt.large ? CLASSIC_IO.D.PORT : CLASSIC_IO.B.PORT,
    compPinB: opt.large ? 4 : 2,
    externalClockPort: CLASSIC_IO.B.PORT,
    externalClockPin: 1,
  };
  const t2: AVRTimerConfig = {
    ...timer2Config,
    ...none,
    compAInterrupt: v.t2comp,
    compBInterrupt: 0,
    ovfInterrupt: v.t2ovf,
    TIFR: 0x58,
    TIMSK: 0x59,
    TOV: 0x40,
    OCFA: 0x80,
    OCFB: 0,
    TOIE: 0x40,
    OCIEA: 0x80,
    OCIEB: 0,
    TCNT: 0x44,
    OCRA: 0x43,
    OCRB: V.OCR2B,
    TCCRA: V.TCCR2A,
    TCCRB: V.TCCR2B,
    // ATmega32/16: OC2 = PD7. ATmega8: OC2 = PB3
    compPortA: opt.large ? CLASSIC_IO.D.PORT : CLASSIC_IO.B.PORT,
    compPinA: opt.large ? 7 : 3,
    compPortB: 0,
  };
  const configs = [t0, t1, t2];
  const timers = configs.map((c) => new AVRTimer(cpu, c));
  hookTimerFlags(cpu, timers, configs);

  // One TCCR register = avr8js TCCRA (COM, WGM1:0) + TCCRB (CS, FOC)
  const combined = (addr: number, a: number, b: number, pwm: boolean) => {
    cpu.writeHooks[addr] = (value: number) => {
      cpu.data[addr] = value & 0x7f;
      const tccra = pwm ? ((value & 0x30) << 2) | ((value >> 6) & 1) | ((value >> 2) & 2) : 0;
      cpu.writeData(a, tccra);
      const force = value & 0x80;
      if (force || (value & 7) !== (cpu.data[b]! & 7)) cpu.writeData(b, (value & 7) | force);
      return true;
    };
  };
  combined(0x53, V.TCCR0A, V.TCCR0B, hasOc0);
  combined(0x45, V.TCCR2A, V.TCCR2B, true);

  const usart = new AVRUSART(
    cpu,
    {
      ...usart0Config,
      rxCompleteInterrupt: v.rxc,
      dataRegisterEmptyInterrupt: v.udre,
      txCompleteInterrupt: v.txc,
      UCSRA: 0x2b,
      UCSRB: 0x2a,
      UCSRC: V.UCSRC,
      UBRRL: 0x29,
      UBRRH: V.UBRRH,
      UDR: 0x2c,
    },
    freqHz,
  );
  // UCSRC and UBRRH share 0x40, bit 7 (URSEL) selects which one is written
  cpu.writeHooks[0x40] = (value: number) => {
    cpu.data[0x40] = value & 0x7f;
    cpu.writeData(value & 0x80 ? V.UCSRC : V.UBRRH, value & 0x7f);
    return true;
  };

  const channels: ADCMuxConfiguration = {
    30: { type: ADCMuxInputType.Constant, voltage: 1.22 },
    31: { type: ADCMuxInputType.Constant, voltage: 0 },
  };
  for (const c of range(8)) channels[c] = { type: ADCMuxInputType.SingleEnded, channel: c };
  const adc = new AVRADC(cpu, {
    ...adcConfig,
    ADMUX: 0x27,
    ADCSRA: 0x26,
    ADCSRB: V.ADCSRB,
    ADCL: 0x24,
    ADCH: 0x25,
    DIDR0: V.DIDR0,
    adcInterrupt: v.adc,
    muxInputMask: 0x1f,
    muxChannels: channels,
    adcReferences: [ADCReference.AREF, ADCReference.AVCC, ADCReference.Reserved, ADCReference.Internal2V56],
  });

  new AVRSPI(cpu, { ...spiConfig, spiInterrupt: v.spi, SPCR: 0x2d, SPSR: 0x2e, SPDR: 0x2f }, freqHz);
  new AVREEPROM(cpu, eeprom(opt.eeprom), {
    ...eepromConfig,
    eepromReadyInterrupt: v.ee,
    EECR: 0x3c,
    EEDR: 0x3d,
    EEARL: 0x3e,
    EEARH: 0x3f,
  });
  return { ports, adc, usart, timers };
}

/** MightyCore standard order: PB, PD, PC, PA */
const MIGHTY_ROUTES: AvrRoute[] = [
  ...portRoutes('B', range(8).map((i) => `pb${i}`)),
  ...portRoutes('D', range(8).map((i) => `pd${i}`)),
  ...portRoutes('C', range(8).map((i) => `pc${i}`)),
  ...portRoutes('A', range(8).map((i) => `pa${i}`), 0),
];

const UNO_ROUTES: AvrRoute[] = [
  ...portRoutes('D', range(8).map((i) => `d${i}`)),
  ...portRoutes('B', range(6).map((i) => `d${8 + i}`)),
  ...portRoutes('C', range(6).map((i) => `a${i}`), 0),
];

function classicChip(name: string, flashWords: number, ramEnd: number, v: ClassicVectors, opt: { portA: boolean; eeprom: number; large: boolean }): AvrChip {
  return {
    name,
    flashWords,
    ramEnd,
    routes: opt.large ? MIGHTY_ROUTES : UNO_ROUTES,
    io: CLASSIC_IO,
    ocr: [0x5c, 0x4a, 0x48, 0x43],
    registers: classicRegisters(opt),
    led: opt.large ? { ddrIo: 0x17, portIo: 0x18, bit: 0 } : { ddrIo: 0x17, portIo: 0x18, bit: 5 },
    build: (cpu, freqHz, eeprom) => buildClassic(cpu, freqHz, v, opt, eeprom),
  };
}

// ---------------------------------------------------------------------------------------------
// ATmega2560
// ---------------------------------------------------------------------------------------------

/** Arduino Mega header order: index = Arduino pin number (d0..d53, then a0..a15) */
const MEGA_PORTS: Array<[AvrPortName, number]> = [
  ['E', 0], ['E', 1], ['E', 4], ['E', 5], ['G', 5], ['E', 3], ['H', 3], ['H', 4], ['H', 5], ['H', 6],
  ['B', 4], ['B', 5], ['B', 6], ['B', 7], ['J', 1], ['J', 0], ['H', 1], ['H', 0], ['D', 3], ['D', 2], ['D', 1], ['D', 0],
  ...range(8).map((i): [AvrPortName, number] => ['A', i]),
  ...range(8).map((i): [AvrPortName, number] => ['C', 7 - i]),
  ['D', 7], ['G', 2], ['G', 1], ['G', 0],
  ...range(8).map((i): [AvrPortName, number] => ['L', 7 - i]),
  ['B', 3], ['B', 2], ['B', 1], ['B', 0],
];
const MEGA_ROUTES: AvrRoute[] = [
  ...MEGA_PORTS.map(([port, bit], n) => ({ pinId: n === 20 ? 'sda' : n === 21 ? 'scl' : `d${n}`, port, bit })),
  ...range(16).map((i) => ({ pinId: `a${i}`, port: (i < 8 ? 'F' : 'K') as AvrPortName, bit: i % 8, adcChannel: i })),
];

const MEGA_PORT_CONFIGS: Record<AvrPortName, AVRPortConfig> = {
  A: portAConfig,
  B: portBConfig,
  C: portCConfig,
  D: portDConfig,
  E: portEConfig,
  F: portFConfig,
  G: portGConfig,
  H: portHConfig,
  J: portJConfig,
  K: portKConfig,
  L: portLConfig,
};

function buildMega(cpu: CPU, freqHz: number, eeprom: EepromFactory = newEeprom): Omit<AvrCore, 'cpu'> {
  const extInt = (n: number): AVRExternalInterrupt => ({
    EICR: n < 4 ? 0x69 : 0x6a,
    EIMSK: 0x3d,
    EIFR: 0x3c,
    index: n,
    iscOffset: (n % 4) * 2,
    interrupt: 2 + n * 2,
  });
  const ports: AvrCore['ports'] = {};
  for (const [name, base] of Object.entries(MEGA_PORT_CONFIGS) as Array<[AvrPortName, AVRPortConfig]>) {
    ports[name] = new AVRIOPort(cpu, {
      PIN: base.PIN,
      DDR: base.DDR,
      PORT: base.PORT,
      pinChange:
        name === 'B' ? { ...PCINT0, pinChangeInterrupt: 0x12 } : name === 'K' ? { ...PCINT2, pinChangeInterrupt: 0x16 } : undefined,
      externalInterrupts:
        name === 'D' ? [0, 1, 2, 3].map(extInt) : name === 'E' ? [null, null, null, null, ...[4, 5, 6, 7].map(extInt)] : [],
    });
  }

  const flags = { TOV: 1, OCFA: 2, OCFB: 4, TOIE: 1, OCIEA: 2, OCIEB: 4 };
  const wide = (
    base: AVRTimerConfig,
    ovf: number,
    n: number,
    ocAddr: number,
    port: AvrPortName,
    pins: [number, number, number],
  ): AVRTimerConfig => {
    const at = (offset: number) => ocAddr + offset;
    const compPort = MEGA_PORT_CONFIGS[port].PORT;
    return {
      ...base,
      ...flags,
      OCFC: 8,
      OCIEC: 8,
      captureInterrupt: ovf - 8,
      compAInterrupt: ovf - 6,
      compBInterrupt: ovf - 4,
      compCInterrupt: ovf - 2,
      ovfInterrupt: ovf,
      TIFR: 0x35 + n,
      TIMSK: 0x6e + n,
      TCCRA: at(0),
      TCCRB: at(1),
      TCCRC: at(2),
      TCNT: at(4),
      ICR: at(6),
      OCRA: at(8),
      OCRB: at(10),
      OCRC: at(12),
      compPortA: compPort,
      compPinA: pins[0],
      compPortB: compPort,
      compPinB: pins[1],
      compPortC: compPort,
      compPinC: pins[2],
    };
  };
  const configs: AVRTimerConfig[] = [
    { ...timer0Config, compAInterrupt: 0x2a, compBInterrupt: 0x2c, ovfInterrupt: 0x2e, compPortA: portBConfig.PORT, compPinA: 7, compPortB: portGConfig.PORT, compPinB: 5 },
    wide(timer1Config, 0x28, 1, 0x80, 'B', [5, 6, 7]),
    { ...timer2Config, compAInterrupt: 0x1a, compBInterrupt: 0x1c, ovfInterrupt: 0x1e, compPortA: portBConfig.PORT, compPinA: 4, compPortB: portHConfig.PORT, compPinB: 6 },
    wide(timer1Config, 0x46, 3, 0x90, 'E', [3, 4, 5]),
    wide(timer1Config, 0x5a, 4, 0xa0, 'H', [3, 4, 5]),
    wide(timer1Config, 0x64, 5, 0x120, 'L', [3, 4, 5]),
  ];
  const timers = configs.map((c) => new AVRTimer(cpu, c));
  hookTimerFlags(cpu, timers, configs);

  const usart = new AVRUSART(
    cpu,
    { ...usart0Config, rxCompleteInterrupt: 0x32, dataRegisterEmptyInterrupt: 0x34, txCompleteInterrupt: 0x36 },
    freqHz,
  );
  const channels: ADCMuxConfiguration = {
    30: { type: ADCMuxInputType.Constant, voltage: 1.1 },
    31: { type: ADCMuxInputType.Constant, voltage: 0 },
  };
  for (const c of range(8)) {
    channels[c] = { type: ADCMuxInputType.SingleEnded, channel: c };
    channels[32 + c] = { type: ADCMuxInputType.SingleEnded, channel: 8 + c };
  }
  const adc = new AVRADC(cpu, {
    ...adcConfig,
    adcInterrupt: 0x3a,
    numChannels: 16,
    muxInputMask: 0x3f,
    muxChannels: channels,
    adcReferences: [ADCReference.AREF, ADCReference.AVCC, ADCReference.Internal1V1, ADCReference.Internal2V56],
  });
  new AVRSPI(cpu, { ...spiConfig, spiInterrupt: 0x30 }, freqHz);
  new AVREEPROM(cpu, eeprom(4096), { ...eepromConfig, eepromReadyInterrupt: 0x3c });
  return { ports, adc, usart, timers };
}

function megaRegisters(): AvrChip['registers'] {
  const out: AvrChip['registers'] = [];
  for (const [port, io] of Object.entries(MEGA_PORT_CONFIGS)) {
    out.push([`GPIO Port ${port}`, `PIN${port}`, io.PIN], [`GPIO Port ${port}`, `DDR${port}`, io.DDR], [`GPIO Port ${port}`, `PORT${port}`, io.PORT]);
  }
  const add = (group: string, list: Array<[string, number]>) => list.forEach(([n, a]) => out.push([group, n, a]));
  add('Timer/Counter 0', [['TCCR0A', 0x44], ['TCCR0B', 0x45], ['TCNT0', 0x46], ['OCR0A', 0x47], ['OCR0B', 0x48], ['TIMSK0', 0x6e]]);
  add('Timer/Counter 1', [['TCCR1A', 0x80], ['TCCR1B', 0x81], ['TCNT1L', 0x84], ['OCR1AL', 0x88], ['OCR1BL', 0x8a], ['TIMSK1', 0x6f]]);
  add('Timer/Counter 2', [['TCCR2A', 0xb0], ['TCCR2B', 0xb1], ['TCNT2', 0xb2], ['OCR2A', 0xb3], ['OCR2B', 0xb4], ['TIMSK2', 0x70]]);
  add('USART0', [['UCSR0A', 0xc0], ['UCSR0B', 0xc1], ['UCSR0C', 0xc2], ['UBRR0L', 0xc4], ['UDR0', 0xc6]]);
  add('ADC', [['ADMUX', 0x7c], ['ADCSRA', 0x7a], ['ADCSRB', 0x7b], ['ADCH', 0x79], ['ADCL', 0x78]]);
  add('CPU / System', [['SPL', 0x5d], ['SPH', 0x5e], ['SREG', 0x5f]]);
  return out;
}

// ---------------------------------------------------------------------------------------------
// ATtiny85: PORTB, Timer0, ADC, INT0 and EEPROM (Timer1 and USI are not modelled)

function buildTiny85(cpu: CPU, freqHz: number, eeprom: EepromFactory = newEeprom): Omit<AvrCore, 'cpu'> {
  const portB = new AVRIOPort(cpu, {
    PIN: 0x36,
    DDR: 0x37,
    PORT: 0x38,
    externalInterrupts: [null, null, { EICR: 0x55, EIMSK: 0x5b, EIFR: 0x5a, index: 6, iscOffset: 0, interrupt: 0x01 }],
  });
  const config: AVRTimerConfig = {
    ...timer0Config,
    captureInterrupt: 0,
    compAInterrupt: 0x0a,
    compBInterrupt: 0x0b,
    ovfInterrupt: 0x05,
    TIFR: 0x58,
    TIMSK: 0x59,
    TOV: 0x02,
    OCFA: 0x10,
    OCFB: 0x08,
    TOIE: 0x02,
    OCIEA: 0x10,
    OCIEB: 0x08,
    TCCRA: 0x4a,
    TCCRB: 0x53,
    TCNT: 0x52,
    OCRA: 0x49,
    OCRB: 0x48,
    compPortA: 0x38,
    compPinA: 0,
    compPortB: 0x38,
    compPinB: 1,
  };
  const timers = [new AVRTimer(cpu, config)];
  hookTimerFlags(cpu, timers, [config]);
  // The chip has no USART: its registers are parked above RAMEND where no program reaches them
  const usart = new AVRUSART(cpu, { ...usart0Config, UCSRA: 0x300, UCSRB: 0x301, UCSRC: 0x302, UBRRL: 0x304, UBRRH: 0x305, UDR: 0x306 }, freqHz);
  const channels: ADCMuxConfiguration = {
    12: { type: ADCMuxInputType.Constant, voltage: 1.1 },
    13: { type: ADCMuxInputType.Constant, voltage: 0 },
  };
  for (const c of range(4)) channels[c] = { type: ADCMuxInputType.SingleEnded, channel: c };
  const adc = new AVRADC(cpu, {
    ...adcConfig,
    ADMUX: 0x27,
    ADCSRA: 0x26,
    ADCSRB: 0x23,
    ADCL: 0x24,
    ADCH: 0x25,
    DIDR0: 0x34,
    adcInterrupt: 0x08,
    numChannels: 4,
    muxInputMask: 0x0f,
    muxChannels: channels,
    adcReferences: [ADCReference.AVCC, ADCReference.AREF, ADCReference.Internal1V1, ADCReference.Internal1V1],
  });
  new AVREEPROM(cpu, eeprom(512), { ...eepromConfig, EECR: 0x3c, EEDR: 0x3d, EEARL: 0x3e, EEARH: 0x3f, eepromReadyInterrupt: 0x06 });
  return { ports: { B: portB }, adc, usart, timers };
}

const tiny85Registers: AvrChip['registers'] = (
  [
    ['GPIO Port B', 'PINB', 0x36], ['GPIO Port B', 'DDRB', 0x37], ['GPIO Port B', 'PORTB', 0x38],
    ['Timer/Counter 0', 'TCCR0A', 0x4a], ['Timer/Counter 0', 'TCCR0B', 0x53], ['Timer/Counter 0', 'TCNT0', 0x52],
    ['Timer/Counter 0', 'OCR0A', 0x49], ['Timer/Counter 0', 'OCR0B', 0x48], ['Timer/Counter 0', 'TIMSK', 0x59],
    ['ADC', 'ADMUX', 0x27], ['ADC', 'ADCSRA', 0x26], ['ADC', 'ADCH', 0x25], ['ADC', 'ADCL', 0x24],
    ['CPU / System', 'SPL', 0x5d], ['CPU / System', 'SPH', 0x5e], ['CPU / System', 'SREG', 0x5f],
  ]
);

export const AVR_CHIPS: Record<Exclude<AvrChipId, 'atmega328p'>, AvrChip> = {
  atmega32: classicChip(
    'ATmega32',
    0x4000,
    0x85f,
    { int0: 0x02, int1: 0x04, int2: 0x06, t2comp: 0x08, t2ovf: 0x0a, t1capt: 0x0c, t1compa: 0x0e, t1compb: 0x10, t1ovf: 0x12, t0comp: 0x14, t0ovf: 0x16, spi: 0x18, rxc: 0x1a, udre: 0x1c, txc: 0x1e, adc: 0x20, ee: 0x22 },
    { portA: true, eeprom: 1024, large: true },
  ),
  atmega16: classicChip(
    'ATmega16',
    0x2000,
    0x45f,
    { int0: 0x02, int1: 0x04, int2: 0x24, t2comp: 0x06, t2ovf: 0x08, t1capt: 0x0a, t1compa: 0x0c, t1compb: 0x0e, t1ovf: 0x10, t0comp: 0x26, t0ovf: 0x12, spi: 0x14, rxc: 0x16, udre: 0x18, txc: 0x1a, adc: 0x1c, ee: 0x1e },
    { portA: true, eeprom: 512, large: true },
  ),
  atmega8: classicChip(
    'ATmega8',
    0x1000,
    0x45f,
    // one-word (rjmp) vectors
    { int0: 0x01, int1: 0x02, t2comp: 0x03, t2ovf: 0x04, t1capt: 0x05, t1compa: 0x06, t1compb: 0x07, t1ovf: 0x08, t0ovf: 0x09, spi: 0x0a, rxc: 0x0b, udre: 0x0c, txc: 0x0d, adc: 0x0e, ee: 0x0f },
    { portA: false, eeprom: 512, large: false },
  ),
  attiny85: {
    name: 'ATtiny85',
    flashWords: 0x1000,
    ramEnd: 0x25f,
    routes: [0, 1, 2, 3, 4].map((bit) => ({ pinId: `pb${bit}`, port: 'B', bit, adcChannel: [undefined, undefined, 1, 3, 2][bit] })),
    io: { B: { PIN: 0x36, DDR: 0x37, PORT: 0x38 } },
    ocr: [0x49, 0x48],
    registers: tiny85Registers,
    led: { ddrIo: 0x17, portIo: 0x18, bit: 0 },
    build: buildTiny85,
  },
  atmega2560: {
    name: 'ATmega2560',
    flashWords: 0x20000,
    ramEnd: 0x21ff,
    routes: MEGA_ROUTES,
    io: MEGA_PORT_CONFIGS,
    ocr: [0x47, 0x48, 0x88, 0x8a, 0xb3, 0xb4],
    registers: megaRegisters(),
    led: { ddrIo: 0x04, portIo: 0x05, bit: 7 },
    build: buildMega,
  },
};

export const CLASSIC_SRAM_BYTES = CLASSIC_DATA_BYTES - 0x100;
