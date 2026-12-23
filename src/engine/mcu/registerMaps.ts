import type { McuRegisterEntry } from '../types.ts';

/**
 * Side-effect-free register snapshots for every emulated MCU core.
 *
 * - ATmega328P: the complete SFR / extended-I/O space (0x23..0xC6) read straight from `cpu.data`
 *   (no read-hooks are triggered, so reading UDR0/ADC/TCNT never perturbs the simulation).
 * - EleclyraUno RV32 (and every board profile built on it): x0..x31 with ABI names, PC and the MMIO block.
 * - RP2040: Cortex-M0+ core registers plus the peripheral registers that are safe to read.
 */

// ---------------------------------------------------------------------------------------------
// ATmega328P
// ---------------------------------------------------------------------------------------------

type AvrRegSpec = [group: string, name: string, addr: number, bits?: string];

// `bits` = comma separated bit names, bit0 first, '' = reserved
const AVR_REGISTERS: AvrRegSpec[] = [
  ['GPIO Port B', 'PINB', 0x23, 'PINB0,PINB1,PINB2,PINB3,PINB4,PINB5,PINB6,PINB7'],
  ['GPIO Port B', 'DDRB', 0x24, 'DDB0,DDB1,DDB2,DDB3,DDB4,DDB5,DDB6,DDB7'],
  ['GPIO Port B', 'PORTB', 0x25, 'PORTB0,PORTB1,PORTB2,PORTB3,PORTB4,PORTB5,PORTB6,PORTB7'],
  ['GPIO Port C', 'PINC', 0x26, 'PINC0,PINC1,PINC2,PINC3,PINC4,PINC5,PINC6,'],
  ['GPIO Port C', 'DDRC', 0x27, 'DDC0,DDC1,DDC2,DDC3,DDC4,DDC5,DDC6,'],
  ['GPIO Port C', 'PORTC', 0x28, 'PORTC0,PORTC1,PORTC2,PORTC3,PORTC4,PORTC5,PORTC6,'],
  ['GPIO Port D', 'PIND', 0x29, 'PIND0,PIND1,PIND2,PIND3,PIND4,PIND5,PIND6,PIND7'],
  ['GPIO Port D', 'DDRD', 0x2a, 'DDD0,DDD1,DDD2,DDD3,DDD4,DDD5,DDD6,DDD7'],
  ['GPIO Port D', 'PORTD', 0x2b, 'PORTD0,PORTD1,PORTD2,PORTD3,PORTD4,PORTD5,PORTD6,PORTD7'],

  ['Interrupts', 'TIFR0', 0x35, 'TOV0,OCF0A,OCF0B,,,,,'],
  ['Interrupts', 'TIFR1', 0x36, 'TOV1,OCF1A,OCF1B,,,ICF1,,'],
  ['Interrupts', 'TIFR2', 0x37, 'TOV2,OCF2A,OCF2B,,,,,'],
  ['Interrupts', 'PCIFR', 0x3b, 'PCIF0,PCIF1,PCIF2,,,,,'],
  ['Interrupts', 'EIFR', 0x3c, 'INTF0,INTF1,,,,,,'],
  ['Interrupts', 'EIMSK', 0x3d, 'INT0,INT1,,,,,,'],
  ['Interrupts', 'PCICR', 0x68, 'PCIE0,PCIE1,PCIE2,,,,,'],
  ['Interrupts', 'EICRA', 0x69, 'ISC00,ISC01,ISC10,ISC11,,,,'],
  ['Interrupts', 'PCMSK0', 0x6b, 'PCINT0,PCINT1,PCINT2,PCINT3,PCINT4,PCINT5,PCINT6,PCINT7'],
  ['Interrupts', 'PCMSK1', 0x6c, 'PCINT8,PCINT9,PCINT10,PCINT11,PCINT12,PCINT13,PCINT14,'],
  ['Interrupts', 'PCMSK2', 0x6d, 'PCINT16,PCINT17,PCINT18,PCINT19,PCINT20,PCINT21,PCINT22,PCINT23'],

  ['General Purpose I/O', 'GPIOR0', 0x3e],
  ['General Purpose I/O', 'GPIOR1', 0x4a],
  ['General Purpose I/O', 'GPIOR2', 0x4b],

  ['EEPROM', 'EECR', 0x3f, 'EERE,EEPE,EEMPE,EERIE,EEPM0,EEPM1,,'],
  ['EEPROM', 'EEDR', 0x40],
  ['EEPROM', 'EEARL', 0x41],
  ['EEPROM', 'EEARH', 0x42],

  ['Timer/Counter 0', 'TCCR0A', 0x44, 'WGM00,WGM01,,,COM0B0,COM0B1,COM0A0,COM0A1'],
  ['Timer/Counter 0', 'TCCR0B', 0x45, 'CS00,CS01,CS02,WGM02,,,FOC0B,FOC0A'],
  ['Timer/Counter 0', 'TCNT0', 0x46],
  ['Timer/Counter 0', 'OCR0A', 0x47],
  ['Timer/Counter 0', 'OCR0B', 0x48],
  ['Timer/Counter 0', 'TIMSK0', 0x6e, 'TOIE0,OCIE0A,OCIE0B,,,,,'],

  ['Timer/Counter 1', 'TCCR1A', 0x80, 'WGM10,WGM11,,,COM1B0,COM1B1,COM1A0,COM1A1'],
  ['Timer/Counter 1', 'TCCR1B', 0x81, 'CS10,CS11,CS12,WGM12,WGM13,,ICES1,ICNC1'],
  ['Timer/Counter 1', 'TCCR1C', 0x82, ',,,,,,FOC1B,FOC1A'],
  ['Timer/Counter 1', 'TCNT1L', 0x84],
  ['Timer/Counter 1', 'TCNT1H', 0x85],
  ['Timer/Counter 1', 'ICR1L', 0x86],
  ['Timer/Counter 1', 'ICR1H', 0x87],
  ['Timer/Counter 1', 'OCR1AL', 0x88],
  ['Timer/Counter 1', 'OCR1AH', 0x89],
  ['Timer/Counter 1', 'OCR1BL', 0x8a],
  ['Timer/Counter 1', 'OCR1BH', 0x8b],
  ['Timer/Counter 1', 'TIMSK1', 0x6f, 'TOIE1,OCIE1A,OCIE1B,,,ICIE1,,'],

  ['Timer/Counter 2', 'TCCR2A', 0xb0, 'WGM20,WGM21,,,COM2B0,COM2B1,COM2A0,COM2A1'],
  ['Timer/Counter 2', 'TCCR2B', 0xb1, 'CS20,CS21,CS22,WGM22,,,FOC2B,FOC2A'],
  ['Timer/Counter 2', 'TCNT2', 0xb2],
  ['Timer/Counter 2', 'OCR2A', 0xb3],
  ['Timer/Counter 2', 'OCR2B', 0xb4],
  ['Timer/Counter 2', 'ASSR', 0xb6, 'TCR2BUB,TCR2AUB,OCR2BUB,OCR2AUB,TCN2UB,AS2,EXCLK,'],
  ['Timer/Counter 2', 'TIMSK2', 0x70, 'TOIE2,OCIE2A,OCIE2B,,,,,'],
  ['Timer/Counter (shared)', 'GTCCR', 0x43, 'PSRSYNC,PSRASY,,,,,,TSM'],

  ['SPI', 'SPCR', 0x4c, 'SPR0,SPR1,CPHA,CPOL,MSTR,DORD,SPE,SPIE'],
  ['SPI', 'SPSR', 0x4d, 'SPI2X,,,,,,WCOL,SPIF'],
  ['SPI', 'SPDR', 0x4e],

  ['Analog Comparator', 'ACSR', 0x50, 'ACIS0,ACIS1,ACIC,ACIE,ACI,ACO,ACBG,ACD'],
  ['ADC', 'ADCL', 0x78],
  ['ADC', 'ADCH', 0x79],
  ['ADC', 'ADCSRA', 0x7a, 'ADPS0,ADPS1,ADPS2,ADIE,ADIF,ADATE,ADSC,ADEN'],
  ['ADC', 'ADCSRB', 0x7b, 'ADTS0,ADTS1,ADTS2,,,,ACME,'],
  ['ADC', 'ADMUX', 0x7c, 'MUX0,MUX1,MUX2,MUX3,,ADLAR,REFS0,REFS1'],
  ['ADC', 'DIDR0', 0x7e, 'ADC0D,ADC1D,ADC2D,ADC3D,ADC4D,ADC5D,,'],
  ['ADC', 'DIDR1', 0x7f, 'AIN0D,AIN1D,,,,,,'],

  ['TWI (I2C)', 'TWBR', 0xb8],
  ['TWI (I2C)', 'TWSR', 0xb9, 'TWPS0,TWPS1,,TWS3,TWS4,TWS5,TWS6,TWS7'],
  ['TWI (I2C)', 'TWAR', 0xba, 'TWGCE,TWA0,TWA1,TWA2,TWA3,TWA4,TWA5,TWA6'],
  ['TWI (I2C)', 'TWDR', 0xbb],
  ['TWI (I2C)', 'TWCR', 0xbc, 'TWIE,,TWEN,TWWC,TWSTO,TWSTA,TWEA,TWINT'],
  ['TWI (I2C)', 'TWAMR', 0xbd, ',TWAM0,TWAM1,TWAM2,TWAM3,TWAM4,TWAM5,TWAM6'],

  ['USART0', 'UCSR0A', 0xc0, 'MPCM0,U2X0,UPE0,DOR0,FE0,UDRE0,TXC0,RXC0'],
  ['USART0', 'UCSR0B', 0xc1, 'TXB80,RXB80,UCSZ02,TXEN0,RXEN0,UDRIE0,TXCIE0,RXCIE0'],
  ['USART0', 'UCSR0C', 0xc2, 'UCPOL0,UCSZ00,UCSZ01,USBS0,UPM00,UPM01,UMSEL00,UMSEL01'],
  ['USART0', 'UBRR0L', 0xc4],
  ['USART0', 'UBRR0H', 0xc5],
  ['USART0', 'UDR0', 0xc6],

  ['CPU / System', 'SMCR', 0x53, 'SE,SM0,SM1,SM2,,,,'],
  ['CPU / System', 'MCUSR', 0x54, 'PORF,EXTRF,BORF,WDRF,,,,'],
  ['CPU / System', 'MCUCR', 0x55, ',IVSEL,IVCE,,PUD,BODSE,BODS,'],
  ['CPU / System', 'SPMCSR', 0x57, 'SPMEN,PGERS,PGWRT,BLBSET,RWWSRE,SIGRD,RWWSB,SPMIE'],
  ['CPU / System', 'SPL', 0x5d],
  ['CPU / System', 'SPH', 0x5e],
  ['CPU / System', 'SREG', 0x5f, 'C,Z,N,V,S,H,T,I'],
  ['CPU / System', 'WDTCSR', 0x60, 'WDP0,WDP1,WDP2,WDE,WDCE,WDP3,WDIE,WDIF'],
  ['CPU / System', 'CLKPR', 0x61, 'CLKPS0,CLKPS1,CLKPS2,CLKPS3,,,,CLKPCE'],
  ['CPU / System', 'PRR', 0x64, 'PRADC,PRUSART0,PRSPI,PRTIM1,,PRTIM0,PRTIM2,PRTWI'],
  ['CPU / System', 'OSCCAL', 0x66],
];

/** Bit-name lookup by register name (bit0 first, '' = reserved). Shared by the UI bit decoder. */
export const REGISTER_BIT_NAMES: Record<string, string[]> = (() => {
  const out: Record<string, string[]> = {};
  for (const [, name, , bits] of AVR_REGISTERS) {
    if (bits) out[name] = bits.split(',');
  }
  out['APSR flags'] = ['V', 'C', 'Z', 'N', '', '', '', ''];
  out.PRIMASK = ['PM', '', '', '', '', '', '', ''];
  return out;
})();

/** Total number of ATmega328P SFRs described in the map (used by tests / docs). */
export const AVR_REGISTER_COUNT = AVR_REGISTERS.length;

export function buildAvrRegisters(data: Uint8Array, programCounterBytes: number, cycles: number): McuRegisterEntry[] {
  const out: McuRegisterEntry[] = [];
  out.push({ group: 'Core', name: 'PC', addr: -1, width: 16, value: programCounterBytes & 0xffff });
  out.push({ group: 'Core', name: 'CYCLES', addr: -1, width: 32, value: cycles >>> 0 });
  for (let r = 0; r < 32; r++) {
    out.push({ group: 'Core (R0–R31)', name: `R${r}`, addr: r, width: 8, value: data[r] ?? 0 });
  }
  for (const [group, name, addr] of AVR_REGISTERS) {
    out.push({ group, name, addr, width: 8, value: data[addr] ?? 0 });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// RV32 (EleclyraUno WASM core and all boards that run on it)
// ---------------------------------------------------------------------------------------------

const RV_ABI = [
  'zero', 'ra', 'sp', 'gp', 'tp', 't0', 't1', 't2', 's0/fp', 's1', 'a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7',
  's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11', 't3', 't4', 't5', 't6',
];

export const RV32_ABI_NAMES: readonly string[] = RV_ABI;

export interface Rv32MmioReader {
  readU32(offset: number): number;
}

export function buildRv32Registers(
  regs: ArrayLike<number>,
  pc: number,
  cycles: number,
  halted: number,
  mmio: Rv32MmioReader,
): McuRegisterEntry[] {
  const out: McuRegisterEntry[] = [];
  out.push({ group: 'Core', name: 'PC', addr: -1, width: 32, value: pc >>> 0 });
  out.push({ group: 'Core', name: 'CYCLES', addr: -1, width: 32, value: cycles >>> 0 });
  out.push({ group: 'Core', name: 'HALTED', addr: -1, width: 32, value: halted >>> 0 });
  for (let r = 0; r < 32; r++) {
    out.push({ group: 'Core (x0–x31)', name: `x${r} ${RV_ABI[r]}`, addr: r, width: 32, value: (regs[r] ?? 0) >>> 0 });
  }
  const base = 0x40000000;
  const mm = (name: string, off: number, group = 'MMIO System') =>
    out.push({ group, name, addr: base + off, width: 32, value: mmio.readU32(off) >>> 0 });
  mm('GPIO_DIR', 0x00, 'MMIO GPIO');
  mm('GPIO_OUT', 0x04, 'MMIO GPIO');
  mm('GPIO_IN', 0x08, 'MMIO GPIO');
  mm('GPIO_PULLUP', 0x0c, 'MMIO GPIO');
  mm('PWM_ENABLE', 0x10, 'MMIO PWM');
  mm('GPIO_EFF_OUT', 0x14, 'MMIO GPIO');
  for (let p = 0; p < 32; p++) mm(`PWM_DUTY${p}`, 0x100 + p * 4, 'MMIO PWM');
  for (let c = 0; c < 6; c++) mm(`ADC_CH${c}`, 0x60 + c * 4, 'MMIO ADC');
  mm('SYS_TIMER', 0x80);
  mm('SYS_DELAY', 0x84);
  mm('UART_TX', 0x88, 'MMIO UART');
  return out;
}

// ---------------------------------------------------------------------------------------------
// RP2040
// ---------------------------------------------------------------------------------------------

export interface Rp2040Like {
  core: {
    registers: ArrayLike<number>;
    PC: number;
    SP: number;
    LR: number;
    N: boolean;
    Z: boolean;
    C: boolean;
    V: boolean;
    xPSR: number;
    IPSR: number;
    PM: boolean;
    VTOR: number;
    cycles: number;
    enabledInterrupts: number;
    pendingInterrupts: number;
  };
  readUint32(address: number): number;
}

/** Peripheral registers whose reads are side-effect free in rp2040js. */
const RP2040_SAFE_PERIPHERALS: Array<[group: string, name: string, addr: number]> = [
  ['SIO', 'CPUID', 0xd0000000],
  ['SIO', 'GPIO_IN', 0xd0000004],
  ['SIO', 'GPIO_OUT', 0xd0000010],
  ['SIO', 'GPIO_OE', 0xd0000020],
  ['UART0', 'UARTFR', 0x40034018],
  ['UART0', 'UARTIBRD', 0x40034024],
  ['UART0', 'UARTFBRD', 0x40034028],
  ['UART0', 'UARTLCR_H', 0x4003402c],
  ['UART0', 'UARTCR', 0x40034030],
  ['UART1', 'UARTFR', 0x40038018],
  ['UART1', 'UARTCR', 0x40038030],
  ['ADC', 'ADC_CS', 0x4004c000],
  ['ADC', 'ADC_RESULT', 0x4004c004],
  ['TIMER', 'TIMERAWL', 0x4005402c],
  ['TIMER', 'TIMERAWH', 0x40054028],
  ['RESETS', 'RESET_DONE', 0x4000c008],
];

export function buildRp2040Registers(rp: Rp2040Like): McuRegisterEntry[] {
  const out: McuRegisterEntry[] = [];
  const c = rp.core;
  for (let r = 0; r <= 12; r++) {
    out.push({ group: 'Core (R0–R12)', name: `R${r}`, addr: r, width: 32, value: (c.registers[r] ?? 0) >>> 0 });
  }
  out.push({ group: 'Core', name: 'SP (R13)', addr: 13, width: 32, value: c.SP >>> 0 });
  out.push({ group: 'Core', name: 'LR (R14)', addr: 14, width: 32, value: c.LR >>> 0 });
  out.push({ group: 'Core', name: 'PC (R15)', addr: 15, width: 32, value: c.PC >>> 0 });
  out.push({ group: 'Core', name: 'xPSR', addr: -1, width: 32, value: c.xPSR >>> 0 });
  out.push({
    group: 'Core',
    name: 'APSR flags',
    addr: -1,
    width: 8,
    value: (c.N ? 8 : 0) | (c.Z ? 4 : 0) | (c.C ? 2 : 0) | (c.V ? 1 : 0),
  });
  out.push({ group: 'Core', name: 'IPSR', addr: -1, width: 32, value: c.IPSR >>> 0 });
  out.push({ group: 'Core', name: 'PRIMASK', addr: -1, width: 8, value: c.PM ? 1 : 0 });
  out.push({ group: 'Core', name: 'VTOR', addr: 0xe000ed08, width: 32, value: c.VTOR >>> 0 });
  out.push({ group: 'Core', name: 'NVIC_ISER', addr: 0xe000e100, width: 32, value: c.enabledInterrupts >>> 0 });
  out.push({ group: 'Core', name: 'NVIC_ISPR', addr: 0xe000e200, width: 32, value: c.pendingInterrupts >>> 0 });
  out.push({ group: 'Core', name: 'CYCLES', addr: -1, width: 32, value: c.cycles >>> 0 });
  for (const [group, name, addr] of RP2040_SAFE_PERIPHERALS) {
    let value = 0;
    try {
      value = rp.readUint32(addr) >>> 0;
    } catch {
      value = 0;
    }
    out.push({ group, name, addr, width: 32, value });
  }
  return out;
}
