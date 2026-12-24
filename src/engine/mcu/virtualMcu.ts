import type { MixedSignalDriver } from '../mna/mnaSolver.ts';
import type { CompiledNetlist, McuTelemetry, PlacedComponent } from '../types.ts';

export type McuArchitectureId =
  | 'rv32im'
  | 'avr_atmega328p'
  | 'avr_nano'
  | 'avr_mega'
  | 'avr_leonardo'
  | 'avr_attiny85'
  | 'avr_atmega32'
  | 'avr_atmega16'
  | 'avr_atmega8'
  | 'avr_atmega2560'
  | 'arm_rp2040'
  | 'esp32'
  | 'esp32_s3'
  | 'esp32_c3'
  | 'esp8266'
  | 'stm32f103'
  | 'stm32f401'
  | 'stm32f411'
  | 'pic16f877a'
  | 'intel_8051'
  | 'msp430g2553'
  | 'teensy40';

export type PinProtocolRole =
  | 'gpio'
  | 'adc'
  | 'pwm'
  | 'uart_tx'
  | 'uart_rx'
  | 'i2c_scl'
  | 'i2c_sda'
  | 'spi_clk'
  | 'spi_mosi'
  | 'spi_miso'
  | 'spi_cs';

export interface McuPinMappingEntry {
  pinId: string;
  gpioLabel: string;
  portName?: string;
  bitIndex: number;
  adcChannel?: number;
  pwmChannel?: number;
  roles: PinProtocolRole[];
  /** A second header pin on the same GPIO (e.g. SDA = D2): only used while it is wired */
  alias?: boolean;
}

export interface FirmwareBinaryPayload {
  format: 'hex' | 'elf' | 'bin';
  /** ASCII Intel HEX string or Base64-encoded bytes for ELF / raw BIN */
  data: string;
  fileName?: string;
}

export interface FirmwareLoadResult {
  ok: boolean;
  errors: Array<{ line: number; col: number; message: string }>;
}

/**
 * Unified abstract VirtualMCU contract decoupling real CPU instruction emulators
 * (RV32IM WASM, avr8js ATmega328P, rp2040js ARM Cortex-M0+, future plugins)
 * from MNA mixed-signal netlist solving and UI telemetry.
 */
export abstract class VirtualMCU {
  abstract readonly architecture: McuArchitectureId;
  abstract readonly displayName: string;
  abstract readonly defaultVdd: number;
  abstract readonly pinMappings: ReadonlyArray<McuPinMappingEntry>;

  abstract loadSource(code: string, mode: 'c' | 'asm', clockHz: number): FirmwareLoadResult;
  abstract loadBinary(payload: FirmwareBinaryPayload, clockHz: number): FirmwareLoadResult;
  abstract reset(): void;
  abstract syncInputsFromMna(
    comp: PlacedComponent,
    netlist: CompiledNetlist,
    nodeVoltages: Float64Array,
  ): void;
  abstract step(dtSec: number): void;
  abstract getMnaDrivers(comp: PlacedComponent, netlist: CompiledNetlist): MixedSignalDriver[];
  abstract getTelemetry(): McuTelemetry;

  /** Addressable LED data a sketch has sent out, as 0xRRGGBB per pixel */
  ledStrips(): Array<{ pinId: string; pixels: number[] }> {
    return [];
  }

  /** A different chip: forget what was kept across restarts */
  eraseEeprom(): void {}

  /** Bytes typed into the serial monitor, delivered to the chip's UART RX */
  serialWrite(_text: string): void {}

  /**
   * Shared helper: maps a netlist pin node index to a CMOS high/low Schmitt digital level
   * scaled cleanly to the MCU core's native I/O rail (`defaultVdd`).
   */
  protected sampleDigitalInput(
    comp: PlacedComponent,
    pinId: string,
    netlist: CompiledNetlist,
    nodeVoltages: Float64Array,
  ): boolean {
    const node = netlist.pinToNode[`${comp.id}:${pinId}`] ?? 0;
    const v = nodeVoltages[node] ?? 0;
    return v >= this.defaultVdd * 0.5;
  }
}
