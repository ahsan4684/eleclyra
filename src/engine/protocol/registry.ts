import type { ComponentDefinition, LogicValue, PlacedComponent } from '../types.ts';
import { BoschEnvDevice } from './devices/bosch.ts';
import { LcdBackpackDevice, Max7219Device, Ssd1306Device } from './devices/displays.ts';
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
import { Vl53l0xDevice } from './devices/vl53l0x.ts';
import type { DeviceDisplay } from './display.ts';
import { Ds18b20Device, DhtDevice } from './devices/oneWireDevices.ts';
import { Max31855Device, Max6675Device, Mcp3008Device } from './devices/spiDevices.ts';
import { WAVE3_BUS_FACTORIES } from './devices/wave3Bus.ts';
import type { ProtocolContext, ProtocolDevice } from './types.ts';
import { EXTRA_BUS_FACTORIES } from '../parts-extra/bus.ts';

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
  vl53l0x: () => new Vl53l0xDevice(),
  ssd1306_oled: () => new Ssd1306Device(),
  lcd_16x2_i2c: () => new LcdBackpackDevice(),
  matrix_8x8: () => new Max7219Device(),
  // wave 3: more EEPROM / FRAM sizes, SPI memories, DAC, bridge ADC, expanders and sensors
  at24c01: () => new At24Device({ sizeBytes: 128, addrBytes: 1, pageSize: 8 }),
  at24c64: () => new At24Device({ sizeBytes: 8192, addrBytes: 2, pageSize: 32 }),
  at24c128: () => new At24Device({ sizeBytes: 16384, addrBytes: 2, pageSize: 64 }),
  at24c512: () => new At24Device({ sizeBytes: 65536, addrBytes: 2, pageSize: 128 }),
  fm24c64: () => new At24Device({ sizeBytes: 8192, addrBytes: 2, pageSize: 8192, writeSec: 0 }),
  ...WAVE3_BUS_FACTORIES,
  ...EXTRA_BUS_FACTORIES,
};

export const PROTOCOL_DEVICE_IDS: ReadonlySet<string> = new Set(Object.keys(FACTORIES));

/** Devices with a real register-level model (all of them) */
export const PROTOCOL_REGISTER_LEVEL_IDS: readonly string[] = Object.keys(FACTORIES);

/** What a display part is showing, keyed by component id (parts without a display are omitted) */
export function collectDisplays(devices: Iterable<[string, { dev: ProtocolDevice }]>): Record<string, DeviceDisplay> {
  const out: Record<string, DeviceDisplay> = {};
  for (const [id, { dev }] of devices) {
    const d = dev.display?.();
    if (d) out[id] = d;
  }
  return out;
}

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
