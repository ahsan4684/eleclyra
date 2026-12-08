import type { ComponentDefinition, LogicValue, PlacedComponent } from '../types.ts';
import { BoschEnvDevice } from './devices/bosch.ts';
import { I2cDevice } from './devices/i2cBase.ts';
import {
  Ads1115Device,
  At24Device,
  Bh1750Device,
  Ds3231Device,
  Ina219Device,
  Lm75Device,
  Mcp4725Device,
  Mpu6050Device,
  Pcf8574Device,
} from './devices/i2cDevices.ts';
import { Ds18b20Device, DhtDevice } from './devices/oneWireDevices.ts';
import { Max31855Device, Max6675Device, Mcp3008Device } from './devices/spiDevices.ts';
import { WAVE3_BUS_FACTORIES } from './devices/wave3Bus.ts';
import type { ProtocolContext, ProtocolDevice } from './types.ts';

/**
 * Parts that are present on the bus at the right address (ACK / NACK is correct) but whose register file is
 * not modelled: reads return 0 and writes are accepted. Honest placeholders for complex controllers.
 */
class AddressOnlyDevice extends I2cDevice {
  constructor(private readonly addr: number) {
    super();
  }
  protected address(): number {
    return this.addr;
  }
  protected powerOn(): void {}
  protected i2cWrite(): boolean {
    return true;
  }
  protected i2cRead(): number {
    return 0;
  }
}

const FACTORIES: Record<string, (seed: string) => ProtocolDevice> = {
  bmp280: () => new BoschEnvDevice('bmp280'),
  bme280: () => new BoschEnvDevice('bme280'),
  mpu6050: () => new Mpu6050Device(),
  ds3231: () => new Ds3231Device(),
  at24c02: () => new At24Device({ sizeBytes: 256, addrBytes: 1, pageSize: 8 }),
  at24c32: () => new At24Device({ sizeBytes: 4096, addrBytes: 2, pageSize: 32 }),
  at24c256: () => new At24Device({ sizeBytes: 32768, addrBytes: 2, pageSize: 64 }),
  pcf8574: () => new Pcf8574Device(0x20),
  pcf8574a: () => new Pcf8574Device(0x38),
  bh1750: () => new Bh1750Device(),
  lm75: () => new Lm75Device(),
  ads1115: () => new Ads1115Device(),
  ina219: () => new Ina219Device(),
  mcp4725: () => new Mcp4725Device(),
  max6675: () => new Max6675Device(),
  max31855: () => new Max31855Device(),
  mcp3008: () => new Mcp3008Device(),
  ds18b20: (seed) => new Ds18b20Device(seed),
  dht11: () => new DhtDevice(11),
  dht22: () => new DhtDevice(22),
  // address-correct placeholders
  vl53l0x: () => new AddressOnlyDevice(0x29),
  ssd1306_oled: () => new AddressOnlyDevice(0x3c),
  lcd_16x2_i2c: () => new AddressOnlyDevice(0x27),
  // wave 3: more EEPROM / FRAM sizes, SPI memories, DAC, bridge ADC, expanders and sensors
  at24c01: () => new At24Device({ sizeBytes: 128, addrBytes: 1, pageSize: 8 }),
  at24c64: () => new At24Device({ sizeBytes: 8192, addrBytes: 2, pageSize: 32 }),
  at24c128: () => new At24Device({ sizeBytes: 16384, addrBytes: 2, pageSize: 64 }),
  at24c512: () => new At24Device({ sizeBytes: 65536, addrBytes: 2, pageSize: 128 }),
  fm24c64: () => new At24Device({ sizeBytes: 8192, addrBytes: 2, pageSize: 8192, writeSec: 0 }),
  ...WAVE3_BUS_FACTORIES,
};

export const PROTOCOL_DEVICE_IDS: ReadonlySet<string> = new Set(Object.keys(FACTORIES));

/** Devices with a real register-level model (everything except the address-only placeholders) */
export const PROTOCOL_REGISTER_LEVEL_IDS: readonly string[] = Object.keys(FACTORIES).filter(
  (id) => !['vl53l0x', 'ssd1306_oled', 'lcd_16x2_i2c'].includes(id),
);

export function isProtocolDevice(deviceId: string | undefined): boolean {
  return Boolean(deviceId && PROTOCOL_DEVICE_IDS.has(deviceId));
}

export function createProtocolDevice(deviceId: string, seed: string): ProtocolDevice | null {
  const f = FACTORIES[deviceId];
  return f ? f(seed) : null;
}

const SUPPLY_PINS = ['vcc', 'vdd', 'vin', 'vs'] as const;

/** The pin that carries the part's supply, if any */
export function supplyPinOf(def: ComponentDefinition): string | null {
  for (const id of SUPPLY_PINS) if (def.pins.some((p) => p.id === id)) return id;
  return null;
}

/**
 * Builds the evaluation context and runs the device. `readPin` yields a pin's logic value, `volts` its node
 * voltage; unconnected inputs read low and released bus lines read high (pulled up).
 */
export function evaluateProtocolDevice(
  dev: ProtocolDevice,
  comp: PlacedComponent,
  def: ComponentDefinition,
  t: number,
  readPin: (pinId: string) => LogicValue,
  volts: (pinId: string) => number,
): Record<string, LogicValue> {
  const sp = supplyPinOf(def);
  const supply = sp ? volts(sp) - volts('gnd') : 5;
  const ctx: ProtocolContext = {
    t,
    props: comp.props,
    high: (pin) => readPin(pin) !== '0',
    volts,
    supply,
  };
  return dev.evaluate(ctx);
}
