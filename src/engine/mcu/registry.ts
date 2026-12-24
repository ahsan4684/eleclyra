import { avrPinRoutes, boardGpio } from '../boardPinouts.ts';
import type { ComponentType, PropValue } from '../types.ts';
import { AVR_PIN_MAPPINGS, AvrMcuInstance, type AvrBoardVariantMeta } from './avrInstance.ts';
import { McuInstance, RV32_PIN_MAPPINGS } from './mcuInstance.ts';
import { RP2040_PIN_MAPPINGS, Rp2040McuInstance } from './rp2040Instance.ts';
import type { McuArchitectureId, McuPinMappingEntry, VirtualMCU } from './virtualMcu.ts';

export type McuComponentType = 'mcu_rv32' | 'mcu_avr' | 'mcu_rp2040';

export interface McuArchitectureDescriptor {
  id: McuArchitectureId;
  componentType?: McuComponentType;
  name: string;
  vendor: string;
  coreBitWidth: 8 | 16 | 32;
  defaultClockHz: number;
  vdd: number;
  supportedFormats: ReadonlyArray<'c' | 'asm' | 'hex' | 'elf' | 'bin'>;
  pinMappings: ReadonlyArray<McuPinMappingEntry>;
  status: 'active' | 'template';
  notes: string;
  createInstance?: (clockHz: number) => VirtualMCU;
}

const REGISTRY = new Map<McuArchitectureId, McuArchitectureDescriptor>();

/**
 * Registers a pluggable VirtualMCU driver or architecture core into Eleclyra's MCU Registry.
 */
export function registerMcuArchitecture(desc: McuArchitectureDescriptor): void {
  REGISTRY.set(desc.id, desc);
}

function makeProfilePins(specs: Array<[string, string, number, McuPinMappingEntry['roles'], number?]>): McuPinMappingEntry[] {
  return specs.map(([pinId, gpioLabel, bitIndex, roles, adcChannel]) => ({
    pinId,
    gpioLabel,
    bitIndex,
    roles,
    adcChannel,
  }));
}

/** GPIO routing taken from the board's real header pinout */
function boardMappings(arch: string): McuPinMappingEntry[] {
  return makeProfilePins(
    boardGpio(arch).map((p) => [p.pinId, p.label, p.bit, p.adc === undefined ? ['gpio', 'pwm'] : ['gpio', 'adc', 'pwm'], p.adc]),
  );
}

function registerRvBackedMcu(opts: {
  id: McuArchitectureId;
  componentType?: McuComponentType;
  name: string;
  vendor: string;
  coreBitWidth: 8 | 16 | 32;
  defaultClockHz: number;
  vdd: number;
  pinMappings: McuPinMappingEntry[];
  notes: string;
}): void {
  registerMcuArchitecture({
    id: opts.id,
    componentType: opts.componentType ?? 'mcu_rv32',
    name: opts.name,
    vendor: opts.vendor,
    coreBitWidth: opts.coreBitWidth,
    defaultClockHz: opts.defaultClockHz,
    vdd: opts.vdd,
    supportedFormats: ['c', 'asm', 'hex', 'elf', 'bin'],
    pinMappings: opts.pinMappings,
    status: 'active',
    notes: opts.notes,
    createInstance: (hz) =>
      new McuInstance(hz, {
        architecture: opts.id,
        displayName: opts.name,
        defaultVdd: opts.vdd,
        pinMappings: opts.pinMappings,
      }),
  });
}

// 1. Primary Built-In Core Architectures
registerMcuArchitecture({
  id: 'rv32im',
  componentType: 'mcu_rv32',
  name: 'EleclyraUno RV32IM',
  vendor: 'Eleclyra WASM',
  coreBitWidth: 32,
  defaultClockHz: 1_000_000,
  vdd: 5.0,
  supportedFormats: ['c', 'asm', 'hex', 'elf', 'bin'],
  pinMappings: RV32_PIN_MAPPINGS,
  status: 'active',
  notes: 'Native binary WASM RV32IM CPU core with instant C/ASM compiler + raw binary upload.',
  createInstance: (clockHz) => new McuInstance(clockHz),
});

registerMcuArchitecture({
  id: 'avr_atmega328p',
  componentType: 'mcu_avr',
  name: 'ATmega328P (Arduino Uno)',
  vendor: 'Microchip / avr8js',
  coreBitWidth: 8,
  defaultClockHz: 16_000_000,
  vdd: 5.0,
  supportedFormats: ['c', 'hex', 'elf', 'bin'],
  pinMappings: AVR_PIN_MAPPINGS,
  status: 'active',
  notes: 'Instruction-accurate AVR8 CPU with PORTB/C/D GPIO, Timer0/1/2 PWM, 10-bit ADC & USART0.',
  createInstance: (clockHz) => new AvrMcuInstance(clockHz),
});

registerMcuArchitecture({
  id: 'avr_nano',
  componentType: 'mcu_avr',
  name: 'Arduino Nano (ATmega328P)',
  vendor: 'Arduino / avr8js',
  coreBitWidth: 8,
  defaultClockHz: 16_000_000,
  vdd: 5.0,
  supportedFormats: ['c', 'hex', 'elf', 'bin'],
  pinMappings: AVR_PIN_MAPPINGS,
  status: 'active',
  notes: 'Compact Nano form-factor ATmega328P running real avr8js execution.',
  createInstance: (clockHz) => new AvrMcuInstance(clockHz, { architecture: 'avr_nano', displayName: 'Arduino Nano' }),
});

registerMcuArchitecture({
  id: 'avr_mega',
  componentType: 'mcu_avr',
  name: 'Arduino Mega 2560 (ATmega2560)',
  vendor: 'Arduino / avr8js',
  coreBitWidth: 8,
  defaultClockHz: 16_000_000,
  vdd: 5.0,
  supportedFormats: ['c', 'hex', 'elf', 'bin'],
  pinMappings: AVR_PIN_MAPPINGS,
  status: 'active',
  notes: 'ATmega2560 extended header AVR8 execution.',
  createInstance: (clockHz) => new AvrMcuInstance(clockHz, { architecture: 'avr_mega', displayName: 'Arduino Mega 2560', chip: 'atmega2560' }),
});

registerMcuArchitecture({
  id: 'avr_leonardo',
  componentType: 'mcu_avr',
  name: 'Arduino Leonardo (ATmega32U4)',
  vendor: 'Arduino / avr8js',
  coreBitWidth: 8,
  defaultClockHz: 16_000_000,
  vdd: 5.0,
  supportedFormats: ['c', 'hex', 'elf', 'bin'],
  pinMappings: AVR_PIN_MAPPINGS,
  status: 'active',
  notes: 'ATmega32U4 Leonardo native-USB board on avr8js.',
  createInstance: (clockHz) => new AvrMcuInstance(clockHz, { architecture: 'avr_leonardo', displayName: 'Arduino Leonardo' }),
});

registerMcuArchitecture({
  id: 'avr_attiny85',
  componentType: 'mcu_avr',
  name: 'ATtiny85 (8-Pin AVR)',
  vendor: 'Microchip / avr8js',
  coreBitWidth: 8,
  defaultClockHz: 8_000_000,
  vdd: 5.0,
  supportedFormats: ['c', 'hex', 'elf', 'bin'],
  pinMappings: makeProfilePins([
    ['pb0', 'PB0/MOSI', 0, ['gpio', 'pwm', 'i2c_sda']],
    ['pb1', 'PB1/MISO', 1, ['gpio', 'pwm']],
    ['pb2', 'PB2/SCK', 2, ['gpio', 'adc', 'i2c_scl'], 1],
    ['pb3', 'PB3/A3', 3, ['gpio', 'adc'], 3],
    ['pb4', 'PB4/A2', 4, ['gpio', 'adc', 'pwm'], 2],
  ]),
  status: 'active',
  notes: '8-pin ATtiny85 microcontroller powered by avr8js.',
  createInstance: (clockHz) =>
    new AvrMcuInstance(clockHz, {
      architecture: 'avr_attiny85',
      displayName: 'ATtiny85 (avr8js)',
      chip: 'attiny85',
      pinRoutes: [
        { pinId: 'pb0', port: 'B', bit: 0 },
        { pinId: 'pb1', port: 'B', bit: 1 },
        { pinId: 'pb2', port: 'B', bit: 2, adcChannel: 1 },
        { pinId: 'pb3', port: 'B', bit: 3, adcChannel: 3 },
        { pinId: 'pb4', port: 'B', bit: 4, adcChannel: 2 },
      ],
    }),
});

registerMcuArchitecture({
  id: 'arm_rp2040',
  componentType: 'mcu_rp2040',
  name: 'Raspberry Pi Pico (RP2040)',
  vendor: 'Raspberry Pi / rp2040js',
  coreBitWidth: 32,
  defaultClockHz: 12_000_000,
  vdd: 3.3,
  supportedFormats: ['c', 'hex', 'elf', 'bin'],
  pinMappings: RP2040_PIN_MAPPINGS,
  status: 'active',
  notes: 'ARM Cortex-M0+ core with SIO GPIO, 12-bit ADC, Hardware PWM & UART0.',
  createInstance: (clockHz) => new Rp2040McuInstance(clockHz),
});

// 2. Named Espressif, STM32, PIC, 8051, MSP430 & Teensy Active Cores
registerRvBackedMcu({
  id: 'esp32',
  name: 'ESP32 DevKit V1',
  vendor: 'Espressif Systems',
  coreBitWidth: 32,
  defaultClockHz: 2_000_000,
  vdd: 3.3,
  pinMappings: boardMappings('esp32'),
  notes: 'Dual-Core 3.3V IoT SoC with Wi-Fi/BLE pinout, I2C (21/22), SPI & PWM.',
});

registerRvBackedMcu({
  id: 'esp32_s3',
  name: 'ESP32-S3 DevKit',
  vendor: 'Espressif Systems',
  coreBitWidth: 32,
  defaultClockHz: 2_000_000,
  vdd: 3.3,
  pinMappings: boardMappings('esp32_s3'),
  notes: 'ESP32-S3 AI/USB-OTG SoC with 3.3V GPIO matrix.',
});

registerRvBackedMcu({
  id: 'esp32_c3',
  name: 'ESP32-C3 SuperMini (RISC-V)',
  vendor: 'Espressif Systems',
  coreBitWidth: 32,
  defaultClockHz: 2_000_000,
  vdd: 3.3,
  pinMappings: boardMappings('esp32_c3'),
  notes: 'Native 32-bit RISC-V ESP32-C3 Wi-Fi/BLE SoC.',
});

registerRvBackedMcu({
  id: 'esp8266',
  name: 'ESP8266 NodeMCU v3',
  vendor: 'Espressif Systems',
  coreBitWidth: 32,
  defaultClockHz: 1_500_000,
  vdd: 3.3,
  pinMappings: boardMappings('esp8266'),
  notes: 'ESP8266 NodeMCU 3.3V Wi-Fi board with D0..D8, A0 ADC & UART.',
});

registerRvBackedMcu({
  id: 'stm32f103',
  name: 'STM32F103C8T6 (Blue Pill)',
  vendor: 'STMicroelectronics',
  coreBitWidth: 32,
  defaultClockHz: 2_000_000,
  vdd: 3.3,
  pinMappings: boardMappings('stm32f103'),
  notes: 'ARM Cortex-M3 72MHz Blue Pill board with PC13 LED, PA0..PA10 & I2C1/SPI1/USART1.',
});

registerRvBackedMcu({
  id: 'stm32f401',
  name: 'STM32F401RE (Nucleo-64)',
  vendor: 'STMicroelectronics',
  coreBitWidth: 32,
  defaultClockHz: 2_000_000,
  vdd: 3.3,
  pinMappings: boardMappings('stm32f401'),
  notes: 'ARM Cortex-M4 Nucleo-64 development board (PA5 LED, 3.3V).',
});

registerRvBackedMcu({
  id: 'stm32f411',
  name: 'STM32F411CEU6 (Black Pill)',
  vendor: 'STMicroelectronics',
  coreBitWidth: 32,
  defaultClockHz: 2_000_000,
  vdd: 3.3,
  pinMappings: boardMappings('stm32f411'),
  notes: 'ARM Cortex-M4F 100MHz Black Pill board.',
});

registerRvBackedMcu({
  id: 'pic16f877a',
  name: 'PIC16F877A (40-Pin DIP)',
  vendor: 'Microchip',
  coreBitWidth: 8,
  defaultClockHz: 1_000_000,
  vdd: 5.0,
  pinMappings: boardMappings('pic16f877a'),
  notes: 'Mid-range 8-bit PIC microcontroller with PORTA/B/C & CCP PWM.',
});

registerRvBackedMcu({
  id: 'intel_8051',
  name: 'AT89C51 (8051 Classic MCU)',
  vendor: 'Intel / Atmel',
  coreBitWidth: 8,
  defaultClockHz: 1_000_000,
  vdd: 5.0,
  pinMappings: boardMappings('intel_8051'),
  notes: 'Classic 8051 (AT89C51/89S52) SFR P1/P2/P3 GPIO & UART controller.',
});

registerRvBackedMcu({
  id: 'msp430g2553',
  name: 'MSP430G2553 (LaunchPad 16-bit)',
  vendor: 'Texas Instruments',
  coreBitWidth: 16,
  defaultClockHz: 1_000_000,
  vdd: 3.3,
  pinMappings: boardMappings('msp430g2553'),
  notes: 'Ultra-low-power 16-bit RISC MSP430 LaunchPad MCU.',
});

registerRvBackedMcu({
  id: 'teensy40',
  name: 'Teensy 4.0 (Cortex-M7)',
  vendor: 'PJRC / NXP',
  coreBitWidth: 32,
  defaultClockHz: 2_000_000,
  vdd: 3.3,
  pinMappings: boardMappings('teensy40'),
  notes: 'High-speed ARM Cortex-M7 Teensy 4.0 3.3V microcontroller.',
});

// 3. Bare AVR chips with their own register maps (pin routing comes from the symbol's port names)
function registerAvrChip(opts: {
  id: string;
  chip: 'atmega32' | 'atmega16' | 'atmega8' | 'atmega2560';
  name: string;
  clockHz: number;
  notes: string;
}): void {
  const architecture = opts.id as McuArchitectureId;
  const routes = avrPinRoutes(opts.id);
  const pinMappings: McuPinMappingEntry[] = routes.map((r, idx) => ({
    pinId: r.pinId,
    gpioLabel: `P${r.port}${r.bit} (${r.arduino})`,
    portName: `PORT${r.port}`,
    bitIndex: idx,
    adcChannel: r.adcChannel,
    roles: r.adcChannel === undefined ? ['gpio'] : ['gpio', 'adc'],
  }));
  registerMcuArchitecture({
    id: architecture,
    componentType: 'mcu_avr',
    name: opts.name,
    vendor: 'Microchip / avr8js',
    coreBitWidth: 8,
    defaultClockHz: opts.clockHz,
    vdd: 5.0,
    supportedFormats: ['c', 'hex', 'elf', 'bin'],
    pinMappings,
    status: 'active',
    notes: opts.notes,
    createInstance: (clockHz) =>
      new AvrMcuInstance(clockHz, {
        architecture,
        displayName: opts.name,
        chip: opts.chip,
        pinRoutes: routes,
        pinMappings,
      } as unknown as AvrBoardVariantMeta),
  });
}

registerAvrChip({ id: 'avr_atmega32', chip: 'atmega32', name: 'ATmega32A (40-pin DIP)', clockHz: 16_000_000, notes: 'ATmega32A with PORTA-PD, 8-channel ADC and USART.' });
registerAvrChip({ id: 'avr_atmega16', chip: 'atmega16', name: 'ATmega16A (40-pin DIP)', clockHz: 16_000_000, notes: 'ATmega16A, pin and register compatible with the ATmega32A.' });
registerAvrChip({ id: 'avr_atmega8', chip: 'atmega8', name: 'ATmega8A (28-pin DIP)', clockHz: 8_000_000, notes: 'ATmega8A with PORTB/C/D, ADC and USART.' });
registerAvrChip({ id: 'avr_atmega2560', chip: 'atmega2560', name: 'ATmega2560 (TQFP-100)', clockHz: 16_000_000, notes: 'ATmega2560 with PORTA-PL, 16-channel ADC and USART0.' });

export function isMcuComponentType(type: ComponentType): type is McuComponentType {
  return type === 'mcu_rv32' || type === 'mcu_avr' || type === 'mcu_rp2040';
}

export function componentTypeToArchId(
  type: McuComponentType,
  props?: Record<string, PropValue>,
): McuArchitectureId {
  const explicit = typeof props?.mcuArch === 'string' ? (props.mcuArch as McuArchitectureId) : null;
  if (explicit && REGISTRY.has(explicit)) return explicit;
  if (type === 'mcu_avr') return 'avr_atmega328p';
  if (type === 'mcu_rp2040') return 'arm_rp2040';
  return 'rv32im';
}

export function getRegisteredMcuArchitectures(): McuArchitectureDescriptor[] {
  return Array.from(REGISTRY.values());
}

export function getMcuDescriptor(
  archOrComp: McuArchitectureId | McuComponentType,
  props?: Record<string, PropValue>,
): McuArchitectureDescriptor | undefined {
  if (archOrComp === 'mcu_rv32' || archOrComp === 'mcu_avr' || archOrComp === 'mcu_rp2040') {
    return REGISTRY.get(componentTypeToArchId(archOrComp, props));
  }
  return REGISTRY.get(archOrComp);
}

export function createVirtualMcu(
  type: McuComponentType,
  clockHz?: number,
  props?: Record<string, PropValue>,
): VirtualMCU {
  const desc = getMcuDescriptor(type, props);
  if (!desc || !desc.createInstance) {
    throw new Error(`MCU driver '${type}' is not active in MCU Registry.`);
  }
  return desc.createInstance(clockHz ?? desc.defaultClockHz);
}
