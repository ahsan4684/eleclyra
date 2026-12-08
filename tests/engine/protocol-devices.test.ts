import { describe, expect, it } from 'vitest';
import { BoschEnvDevice, BOSCH_CAL, boschCompensateHumidity, boschCompensatePressure, boschCompensateTemp } from '../../src/engine/protocol/devices/bosch.ts';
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
} from '../../src/engine/protocol/devices/i2cDevices.ts';
import { DhtDevice, Ds18b20Device } from '../../src/engine/protocol/devices/oneWireDevices.ts';
import { Max31855Device, Max6675Device, Mcp3008Device } from '../../src/engine/protocol/devices/spiDevices.ts';
import { crc8Maxim } from '../../src/engine/protocol/types.ts';
import { Bench, I2cMaster, OneWireMaster, SpiMaster, readDht } from '../helpers/busMaster.ts';

const I2C_PINS = { scl: 'scl', sda: 'sda' };

function i2cBench(halfUs = 40) {
  const bench = new Bench(10);
  const m = new I2cMaster(bench, halfUs);
  return { bench, m };
}

// ---------------------------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------------------------
describe('1-Wire CRC-8', () => {
  it('matches the Maxim reference vectors', () => {
    // App note 27: ROM 02 1C B8 01 00 00 00 → CRC A2
    expect(crc8Maxim([0x02, 0x1c, 0xb8, 0x01, 0x00, 0x00, 0x00])).toBe(0xa2);
    // DS18B20 power-on scratchpad 50 05 4B 46 7F FF 0C 10 → CRC 1C
    expect(crc8Maxim([0x50, 0x05, 0x4b, 0x46, 0x7f, 0xff, 0x0c, 0x10])).toBe(0x1c);
    // appending the CRC makes the running CRC zero
    expect(crc8Maxim([0x02, 0x1c, 0xb8, 0x01, 0x00, 0x00, 0x00, 0xa2])).toBe(0);
  });
});

describe('I2C target core on a shared bus', () => {
  it('only the addressed part ACKs; unknown addresses NACK; unpowered parts are silent; address pins select addresses', () => {
    const { bench, m } = i2cBench();
    bench.master.vccline = 'high';
    bench.attach(new BoschEnvDevice('bmp280'), { ...I2C_PINS }); // sdo unmapped → low → 0x76
    bench.attach(new Mpu6050Device(), { ...I2C_PINS, ad0: 'vccline' }); // ad0 high → 0x69
    bench.attach(new Ds3231Device(), { ...I2C_PINS }); // 0x68
    bench.attach(new Bh1750Device(), { ...I2C_PINS, addr: 'vccline' }); // addr high → 0x5C
    const dead = bench.attach(new Lm75Device(), { ...I2C_PINS }, { supply: 0 }); // unpowered
    expect(m.scan()).toEqual([0x5c, 0x68, 0x69, 0x76]);
    // power it up: it joins the bus at 0x48
    dead.supply = 3.3;
    expect(m.scan()).toEqual([0x48, 0x5c, 0x68, 0x69, 0x76]);
    // a NACKed address leaves the bus usable
    expect(m.write(0x10, [0x00])).toEqual([false]);
    expect(m.readRegs(0x76, 0xd0, 1)).toEqual([0x58]);
  });

  it('supports repeated START, multi-byte auto-increment reads and master NACK to end a read', () => {
    const { bench, m } = i2cBench();
    bench.attach(new BoschEnvDevice('bmp280'), { ...I2C_PINS });
    const cal = m.readRegs(0x76, 0x88, 24)!;
    expect(cal).toHaveLength(24);
    // little-endian dig_T1 = 27504 (0x6B70), dig_T2 = 26435
    expect(cal[0]! | (cal[1]! << 8)).toBe(BOSCH_CAL.T1);
    expect(cal[2]! | (cal[3]! << 8)).toBe(BOSCH_CAL.T2);
    // and the bus is idle & usable afterwards
    expect(bench.level('sda')).toBe(true);
    expect(bench.level('scl')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// BMP280 / BME280 — validated against independent *integer* implementations of the Bosch datasheet
// ---------------------------------------------------------------------------------------------
/** Datasheet bmp280_compensate_T_int32 → 0.01 °C, plus t_fine */
function intTemp(adcT: number) {
  const c = BOSCH_CAL;
  const var1 = (((adcT >> 3) - (c.T1 << 1)) * c.T2) >> 11;
  const var2 = (((((adcT >> 4) - c.T1) * ((adcT >> 4) - c.T1)) >> 12) * c.T3) >> 14;
  const tFine = var1 + var2;
  return { tFine, cdeg: (tFine * 5 + 128) >> 8 };
}
/** Datasheet bmp280_compensate_P_int64 → Pa (float) */
function intPressure(adcP: number, tFine: number): number {
  const c = BOSCH_CAL;
  let var1 = BigInt(tFine) - 128000n;
  let var2 = var1 * var1 * BigInt(c.P6);
  var2 = var2 + ((var1 * BigInt(c.P5)) << 17n);
  var2 = var2 + (BigInt(c.P4) << 35n);
  var1 = ((var1 * var1 * BigInt(c.P3)) >> 8n) + ((var1 * BigInt(c.P2)) << 12n);
  var1 = (((1n << 47n) + var1) * BigInt(c.P1)) >> 33n;
  if (var1 === 0n) return 0;
  let p = 1048576n - BigInt(adcP);
  p = (((p << 31n) - var2) * 3125n) / var1;
  var1 = (BigInt(c.P9) * (p >> 13n) * (p >> 13n)) >> 25n;
  var2 = (BigInt(c.P8) * p) >> 19n;
  p = ((p + var1 + var2) >> 8n) + (BigInt(c.P7) << 4n);
  return Number(p) / 256;
}
/** Datasheet bme280_compensate_H_int32 → %RH */
function intHumidity(adcH: number, tFine: number): number {
  const c = BOSCH_CAL;
  let v = BigInt(tFine) - 76800n;
  v =
    (((((BigInt(adcH) << 14n) - (BigInt(c.H4) << 20n) - BigInt(c.H5) * v) + 16384n) >> 15n) *
      (((((((v * BigInt(c.H6)) >> 10n) * (((v * BigInt(c.H3)) >> 11n) + 32768n)) >> 10n) + 2097152n) * BigInt(c.H2) + 8192n) >> 14n));
  v = v - (((((v >> 15n) * (v >> 15n)) >> 7n) * BigInt(c.H1)) >> 4n);
  if (v < 0n) v = 0n;
  if (v > 419430400n) v = 419430400n;
  return Number(v >> 12n) / 1024;
}

describe('BMP280 / BME280', () => {
  const measure = (chip: 'bmp280' | 'bme280', props: Record<string, number>, ctrlMeas = 0xb5, ctrlHum = 0x05) => {
    const { bench, m } = i2cBench();
    const dev = bench.attach(new BoschEnvDevice(chip), { ...I2C_PINS }, { props });
    bench.idle(0.01); // let the 2 ms NVM copy finish
    if (chip === 'bme280') m.write(0x76, [0xf2, ctrlHum]);
    m.write(0x76, [0xf4, ctrlMeas]);
    bench.idle(0.12);
    const raw = m.readRegs(0x76, 0xf7, chip === 'bme280' ? 8 : 6)!;
    return { bench, m, dev, raw };
  };

  it('identifies itself: chip IDs, power-on defaults and NVM-copy status', () => {
    const { bench, m } = i2cBench();
    bench.attach(new BoschEnvDevice('bmp280'), { ...I2C_PINS });
    bench.attach(new BoschEnvDevice('bme280'), { ...I2C_PINS, sdo: 'hi' }); // sdo high → 0x77
    bench.master.hi = 'high';
    expect(m.readRegs(0x76, 0xd0, 1)).toEqual([0x58]);
    expect(m.readRegs(0x77, 0xd0, 1)).toEqual([0x60]);
    // before any measurement the data registers read 0x80000 / 0x8000 ("skipped")
    expect(m.readRegs(0x76, 0xf7, 6)).toEqual([0x80, 0x00, 0x00, 0x80, 0x00, 0x00]);
    expect(m.readRegs(0x77, 0xfd, 2)).toEqual([0x80, 0x00]);
    // status.im_update is set for the first ~2 ms after power-up and then clears
    bench.idle(0.01);
    expect(m.readRegs(0x76, 0xf3, 1)![0]! & 1).toBe(0);
  });

  it('forced mode: measuring flag, returns to sleep, and the integer datasheet algorithm recovers T and P', () => {
    const { bench, m, raw } = measure('bmp280', { tempC: 23.37, pressureHPa: 1008.6 });
    const adcP = (raw[0]! << 12) | (raw[1]! << 4) | (raw[2]! >> 4);
    const adcT = (raw[3]! << 12) | (raw[4]! << 4) | (raw[5]! >> 4);
    const t = intTemp(adcT);
    expect(Math.abs(t.cdeg / 100 - 23.37)).toBeLessThan(0.02);
    expect(Math.abs(intPressure(adcP, t.tFine) - 100860)).toBeLessThan(2);
    // the float reference agrees too
    expect(Math.abs(boschCompensateTemp(adcT).tempC - 23.37)).toBeLessThan(0.01);
    expect(Math.abs(boschCompensatePressure(adcP, boschCompensateTemp(adcT).tFine) - 100860)).toBeLessThan(1);
    // forced mode returned to sleep (mode bits = 00) and measuring cleared
    expect(m.readRegs(0x76, 0xf4, 1)![0]! & 3).toBe(0);
    expect(m.readRegs(0x76, 0xf3, 1)![0]! & 8).toBe(0);
    void bench;
  });

  it('tracks the full operating range: -40…85°C and 300…1100 hPa within 0.02°C / 3 Pa', () => {
    for (const [tc, hpa] of [[-35, 305], [-5.5, 760], [0, 900], [37.25, 1013.25], [60, 1060], [84.5, 1095]]) {
      const { raw } = measure('bmp280', { tempC: tc!, pressureHPa: hpa! });
      const adcP = (raw[0]! << 12) | (raw[1]! << 4) | (raw[2]! >> 4);
      const adcT = (raw[3]! << 12) | (raw[4]! << 4) | (raw[5]! >> 4);
      const t = intTemp(adcT);
      expect(Math.abs(t.cdeg / 100 - tc!), `T ${tc}`).toBeLessThan(0.02);
      expect(Math.abs(intPressure(adcP, t.tFine) / 100 - hpa!), `P ${hpa}`).toBeLessThan(0.03);
    }
  });

  it('BME280 humidity through the integer algorithm; ctrl_hum only takes effect after ctrl_meas', () => {
    const { raw, m } = measure('bme280', { tempC: 21.5, pressureHPa: 1000, humidityPct: 41.7 });
    const adcT = (raw[3]! << 12) | (raw[4]! << 4) | (raw[5]! >> 4);
    const adcH = (raw[6]! << 8) | raw[7]!;
    const t = intTemp(adcT);
    expect(Math.abs(intHumidity(adcH, t.tFine) - 41.7)).toBeLessThan(0.6);
    expect(Math.abs(boschCompensateHumidity(adcH, boschCompensateTemp(adcT).tFine) - 41.7)).toBeLessThan(0.1);
    expect(m.readRegs(0x76, 0xf2, 1)).toEqual([0x05]);
    // humidity oversampling disabled → output reads 0x8000 ("skipped")
    const off = measure('bme280', { tempC: 21.5, humidityPct: 41.7 }, 0xb5, 0x00);
    expect([off.raw[6], off.raw[7]]).toEqual([0x80, 0x00]);
  });

  it('oversampling sets the output resolution (x1 → 16-bit: the low nibble bits are zero) and measurement time', () => {
    const lo = measure('bmp280', { tempC: 23.37, pressureHPa: 1008.6 }, (1 << 5) | (1 << 2) | 1);
    const adcT = (lo.raw[3]! << 12) | (lo.raw[4]! << 4) | (lo.raw[5]! >> 4);
    expect(adcT & 0xf).toBe(0); // 16-bit result left-justified in a 20-bit word
    // x16 takes far longer than x1: still "measuring" 5ms after the trigger at x16, finished at x1
    const slow = i2cBench();
    slow.bench.attach(new BoschEnvDevice('bmp280'), { ...I2C_PINS }, { props: { tempC: 20 } });
    slow.bench.idle(0.01);
    slow.m.write(0x76, [0xf4, (5 << 5) | (5 << 2) | 1]);
    expect(slow.m.readRegs(0x76, 0xf3, 1)![0]! & 8).toBe(8);
    const fast = i2cBench();
    fast.bench.attach(new BoschEnvDevice('bmp280'), { ...I2C_PINS }, { props: { tempC: 20 } });
    fast.bench.idle(0.01);
    fast.m.write(0x76, [0xf4, (1 << 5) | (1 << 2) | 1]);
    fast.bench.idle(0.01);
    expect(fast.m.readRegs(0x76, 0xf3, 1)![0]! & 8).toBe(0);
  });

  it('normal mode keeps refreshing and follows the changing environment; soft reset restores defaults', () => {
    const { bench, m } = i2cBench();
    const dev = bench.attach(new BoschEnvDevice('bmp280'), { ...I2C_PINS }, { props: { tempC: 10, pressureHPa: 1000 } });
    bench.idle(0.01);
    m.write(0x76, [0xf5, 0x20]); // t_standby 62.5 ms (config is only writable in sleep)
    m.write(0x76, [0xf4, (5 << 5) | (5 << 2) | 3]); // normal mode
    bench.idle(0.4);
    const read = () => {
      const r = m.readRegs(0x76, 0xfa, 3)!;
      return intTemp((r[0]! << 12) | (r[1]! << 4) | (r[2]! >> 4)).cdeg / 100;
    };
    expect(Math.abs(read() - 10)).toBeLessThan(0.02);
    dev.props.tempC = 30;
    bench.idle(0.4);
    expect(Math.abs(read() - 30)).toBeLessThan(0.02);
    expect(m.readRegs(0x76, 0xf4, 1)![0]! & 3).toBe(3); // still in normal mode
    m.write(0x76, [0xe0, 0xb6]); // soft reset
    expect(m.readRegs(0x76, 0xf4, 1)).toEqual([0x00]);
    expect(m.readRegs(0x76, 0xfa, 3)).toEqual([0x80, 0x00, 0x00]);
  });

  it('loses volatile state on power loss', () => {
    const { bench, m } = i2cBench();
    const dev = bench.attach(new BoschEnvDevice('bmp280'), { ...I2C_PINS }, { props: { tempC: 25 } });
    bench.idle(0.01);
    m.write(0x76, [0xf4, 0xb5]);
    bench.idle(0.1);
    expect(m.readRegs(0x76, 0xfa, 3)![0]).not.toBe(0x80);
    dev.supply = 0;
    bench.idle(0.01);
    expect(m.readRegs(0x76, 0xd0, 1)).toBeNull();
    dev.supply = 3.3;
    bench.idle(0.01);
    expect(m.readRegs(0x76, 0xfa, 3)).toEqual([0x80, 0x00, 0x00]);
  });
});

// ---------------------------------------------------------------------------------------------
describe('MPU6050', () => {
  const setup = (props: Record<string, number> = {}) => {
    const { bench, m } = i2cBench();
    bench.attach(new Mpu6050Device(), { ...I2C_PINS }, { props });
    return { bench, m };
  };
  const word = (b: number[], i: number) => {
    const v = (b[i]! << 8) | b[i + 1]!;
    return v & 0x8000 ? v - 0x10000 : v;
  };

  it('WHO_AM_I, powers up asleep (data reads zero until PWR_MGMT_1 is cleared)', () => {
    const { m } = setup({ accelZ: 1 });
    expect(m.readRegs(0x68, 0x75, 1)).toEqual([0x68]);
    expect(m.readRegs(0x68, 0x6b, 1)).toEqual([0x40]);
    expect(m.readRegs(0x68, 0x3b, 14)!.every((v) => v === 0)).toBe(true);
    m.write(0x68, [0x6b, 0x00]); // wake up
    const d = m.readRegs(0x68, 0x3b, 14)!;
    expect(word(d, 4)).toBe(16384); // 1 g on Z at ±2 g
  });

  it('scales accel / gyro by the configured full-scale range and reports die temperature', () => {
    const { m } = setup({ accelX: 0.5, accelY: -1, accelZ: 1, gyroX: 100, gyroY: -250, gyroZ: 0, tempC: 36.53 });
    m.write(0x68, [0x6b, 0x00]);
    let d = m.readRegs(0x68, 0x3b, 14)!;
    expect(word(d, 0)).toBe(8192);
    expect(word(d, 2)).toBe(-16384);
    expect(word(d, 8)).toBe(13100);
    expect(word(d, 10)).toBe(-32750);
    expect(word(d, 6)).toBe(0); // 36.53°C → raw 0
    m.write(0x68, [0x1c, 0x08, ]); // wrong register on purpose (0x1c = ACCEL_CONFIG) set AFS_SEL=1 (±4 g)
    m.write(0x68, [0x1b, 0x10]); // GYRO_CONFIG FS_SEL=2 (±1000 °/s)
    d = m.readRegs(0x68, 0x3b, 14)!;
    expect(word(d, 0)).toBe(4096);
    expect(word(d, 8)).toBe(3280);
    // read-only registers ignore writes; DEVICE_RESET restores power-on state
    m.write(0x68, [0x75, 0x00]);
    expect(m.readRegs(0x68, 0x75, 1)).toEqual([0x68]);
    m.write(0x68, [0x6b, 0x80]);
    expect(m.readRegs(0x68, 0x6b, 1)).toEqual([0x40]);
  });
});

// ---------------------------------------------------------------------------------------------
describe('DS3231 RTC', () => {
  it('keeps BCD time that ticks with simulation time, can be set, and reports temperature', () => {
    const { bench, m } = i2cBench();
    bench.attach(new Ds3231Device(), { ...I2C_PINS }, { props: { rtcStart: '2026-03-14T15:09:26Z', tempC: 25.25 } });
    expect(m.readRegs(0x68, 0x00, 7)).toEqual([0x26, 0x09, 0x15, 0x07, 0x14, 0x03, 0x26]); // Saturday = 7
    bench.idle(2.0);
    expect(m.readRegs(0x68, 0x00, 1)![0]).toBe(0x28 | 0); // +2 s (plus the I2C transaction time)
    // set to 2027-12-31 23:59:58 via a burst write and watch it roll over
    m.write(0x68, [0x00, 0x58, 0x59, 0x23, 0x06, 0x31, 0x12, 0x27]);
    bench.idle(3.0);
    const t = m.readRegs(0x68, 0x00, 7)!;
    expect(t[6]).toBe(0x28); // year rolled to 2028
    expect(t[5]).toBe(0x01); // January
    expect(t[4]).toBe(0x01);
    // temperature registers: 25.25°C → 0x19, fraction 01 → 0x40
    expect(m.readRegs(0x68, 0x11, 2)).toEqual([0x19, 0x40]);
  });

  it('flags a stopped oscillator until firmware clears OSF; alarm/control registers store data', () => {
    const { bench, m } = i2cBench();
    bench.attach(new Ds3231Device(), { ...I2C_PINS });
    expect(m.readRegs(0x68, 0x0f, 1)![0]! & 0x80).toBe(0x80);
    m.write(0x68, [0x00, 0x00]); // setting the time does not clear OSF
    expect(m.readRegs(0x68, 0x0f, 1)![0]! & 0x80).toBe(0x80);
    m.write(0x68, [0x0f, 0x00]);
    expect(m.readRegs(0x68, 0x0f, 1)![0]! & 0x80).toBe(0);
    m.write(0x68, [0x07, 0x12, 0x34, 0x56]);
    expect(m.readRegs(0x68, 0x07, 3)).toEqual([0x12, 0x34, 0x56]);
  });
});

// ---------------------------------------------------------------------------------------------
describe('AT24C EEPROMs', () => {
  it('byte/page writes, random + sequential reads, page wrap, and ACK-polling during the 5 ms write cycle', () => {
    const { bench, m } = i2cBench();
    bench.attach(new At24Device({ sizeBytes: 256, addrBytes: 1, pageSize: 8 }), { ...I2C_PINS });
    expect(m.write(0x50, [0x10, 0xde, 0xad, 0xbe, 0xef])).toEqual([true, true, true, true, true, true]); // addr + 5
    // device is busy: it must NACK its address (ack polling)
    expect(m.write(0x50, [0x10])).toEqual([false]);
    bench.idle(0.006);
    expect(m.readRegs(0x50, 0x10, 4)).toEqual([0xde, 0xad, 0xbe, 0xef]);
    // erased memory reads 0xFF
    expect(m.readRegs(0x50, 0x80, 2)).toEqual([0xff, 0xff]);
    // page wrap: 10 bytes starting at offset 6 of an 8-byte page wrap to the page start
    m.write(0x50, [0x06, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    bench.idle(0.006);
    const page = m.readRegs(0x50, 0x00, 8)!;
    // 1,2 land on 6,7; the pointer then wraps inside the page so 3…10 overwrite 0…7: the last 8 bytes survive
    expect(page).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('16-bit addressed 24C32 stores across the 4 KB range; write-protect NACKs data; contents survive power loss', () => {
    const { bench, m } = i2cBench();
    bench.master.wp = 'release';
    const dev = bench.attach(new At24Device({ sizeBytes: 4096, addrBytes: 2, pageSize: 32 }), { ...I2C_PINS, wp: 'wp' });
    bench.master.wp = 'low';
    expect(m.write(0x50, [0x0f, 0xf0, 0x42, 0x43])).toEqual([true, true, true, true, true]);
    bench.idle(0.006);
    expect(m.write(0x50, [])).toEqual([true]); // address-only probe
    // random read at 0x0FF0 (two address bytes)
    m.start();
    m.writeByte(0x50 << 1);
    m.writeByte(0x0f);
    m.writeByte(0xf0);
    m.start();
    m.writeByte((0x50 << 1) | 1);
    expect([m.readByte(true), m.readByte(false)]).toEqual([0x42, 0x43]);
    m.stop();
    // WP high → data bytes NACKed and memory unchanged
    bench.master.wp = 'high';
    const acks = m.write(0x50, [0x00, 0x00, 0x77]);
    expect(acks.slice(0, 3)).toEqual([true, true, true]);
    expect(acks[3]).toBe(false);
    bench.master.wp = 'low';
    bench.idle(0.006);
    // the rejected write left the memory untouched (erased = 0xFF)
    m.start();
    m.writeByte(0x50 << 1);
    m.writeByte(0x00);
    m.writeByte(0x00);
    m.start();
    m.writeByte((0x50 << 1) | 1);
    expect(m.readByte(false)).toBe(0xff);
    m.stop();
    // non-volatile across a power cycle
    dev.supply = 0;
    bench.idle(0.01);
    dev.supply = 3.3;
    bench.idle(0.01);
    expect((dev.dev as At24Device).peek(0x0ff0)).toBe(0x42);
  });

  it('power-on text preload and A0-A2 address pins', () => {
    const { bench, m } = i2cBench();
    bench.master.a1 = 'high';
    bench.attach(new At24Device({ sizeBytes: 256, addrBytes: 1, pageSize: 8 }), { ...I2C_PINS, a1: 'a1' }, { props: { preloadText: 'HELLO' } });
    expect(m.write(0x50, [0])).toEqual([false]);
    expect(m.readRegs(0x52, 0x00, 5)).toEqual([...'HELLO'].map((c) => c.charCodeAt(0)));
  });
});

// ---------------------------------------------------------------------------------------------
describe('PCF8574 I/O expander', () => {
  it('quasi-bidirectional pins: outputs pull low, inputs read the external level, INT flags changes', () => {
    const { bench, m } = i2cBench();
    bench.master.ext3 = 'release';
    const pins: Record<string, string> = { ...I2C_PINS, int: 'int' };
    for (let i = 0; i < 8; i++) pins[`p${i}`] = `p${i}`;
    const d = bench.attach(new Pcf8574Device(0x20), pins);
    // power-on: all released (high)
    expect(m.readRegs(0x20, null, 1)).toEqual([0xff]);
    // drive P0 and P1 low
    m.write(0x20, [0xfc]);
    expect(d.drive.p0).toBe('0');
    expect(d.drive.p1).toBe('0');
    expect(d.drive.p2).toBe('Z');
    // an external device pulls P3 low: reading shows it; INT fires on the change and clears on read
    bench.master.p3 = 'low';
    bench.idle(0.001);
    expect(d.drive.int).toBe('0');
    const v = m.readRegs(0x20, null, 1)![0]!;
    expect(v & 0x08).toBe(0); // P3 reads low
    expect(v & 0x01).toBe(0); // P0 is our own low output
    expect(v & 0x04).toBe(0x04);
    bench.idle(0.001);
    expect(d.drive.int).toBe('Z');
    // PCF8574A answers at 0x38
    const b2 = i2cBench();
    b2.bench.attach(new Pcf8574Device(0x38), { ...I2C_PINS });
    expect(b2.m.write(0x38, [0xaa])).toEqual([true, true]);
  });
});

// ---------------------------------------------------------------------------------------------
describe('BH1750 light sensor', () => {
  it('commands, measurement time and lux = counts / 1.2', () => {
    const { bench, m } = i2cBench();
    bench.attach(new Bh1750Device(), { ...I2C_PINS }, { props: { lux: 300 } });
    expect(m.readRegs(0x23, null, 2)).toEqual([0, 0]); // nothing measured yet
    expect(m.write(0x23, [0x01, 0x10])).toEqual([true, true, true]); // power on, continuous H-res
    expect(m.readRegs(0x23, null, 2)).toEqual([0, 0]); // 120–180 ms conversion not finished
    bench.idle(0.25);
    const [hi, lo] = m.readRegs(0x23, null, 2)!;
    expect(((hi! << 8) | lo!) / 1.2).toBeCloseTo(300, 0);
    // H-resolution mode 2 doubles the counts; unknown commands NACK
    m.write(0x23, [0x11]);
    bench.idle(0.25);
    const r2 = m.readRegs(0x23, null, 2)!;
    expect(((r2[0]! << 8) | r2[1]!) / 1.2 / 2).toBeCloseTo(300, 0);
    expect(m.write(0x23, [0xff])[1]).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
describe('LM75A', () => {
  it('11-bit temperature in 0.125°C steps, configurable limits and the O.S. comparator output', () => {
    const { bench, m } = i2cBench();
    const d = bench.attach(new Lm75Device(), { ...I2C_PINS, os: 'os' }, { props: { tempC: 25.125 } });
    bench.idle(0.001);
    expect(m.readRegs(0x48, 0x00, 2)).toEqual([0x19, 0x20]); // 25.125°C
    // defaults: Tos = 80°C, Thyst = 75°C
    expect(m.readRegs(0x48, 0x03, 2)).toEqual([0x50, 0x00]); // 80°C = 160 half-degrees << 7
    expect(d.drive.os).toBe('Z');
    // lower Tos to 30°C (0x1E00), then heat up
    m.write(0x48, [0x03, 0x1e, 0x00]);
    d.props.tempC = 31;
    bench.idle(0.001);
    expect(d.drive.os).toBe('0');
    // comparator mode: stays asserted until the temperature falls below Thyst (set to 28°C)
    m.write(0x48, [0x02, 0x1c, 0x00]);
    d.props.tempC = 29;
    bench.idle(0.001);
    expect(d.drive.os).toBe('0');
    d.props.tempC = 27;
    bench.idle(0.001);
    expect(d.drive.os).toBe('Z');
    // negative temperatures are two's complement
    d.props.tempC = -10.5;
    bench.idle(0.001);
    const [hi, lo] = m.readRegs(0x48, 0x00, 2)!;
    const raw = ((hi! << 8) | lo!) >> 5;
    expect((raw & 0x400 ? raw - 0x800 : raw) * 0.125).toBeCloseTo(-10.5, 3);
  });
});

// ---------------------------------------------------------------------------------------------
describe('ADS1115', () => {
  it('single-shot conversion of live analog inputs: PGA ranges, MUX, OS flag and address pin', () => {
    const { bench, m } = i2cBench();
    const d = bench.attach(new Ads1115Device(), { ...I2C_PINS }, { supply: 3.3, volts: { a0: 1.65, a1: 0.4, a2: 2.5, a3: 1.0, gnd: 0 } });
    // (probe with a write-mode address, as real bus scanners do: a read-mode probe would leave the slave
    // driving its first data bit and wedge the bus until it is clocked out)
    expect(m.write(0x48, [])).toEqual([true]);
    // config: OS=1, MUX=100 (A0-GND), PGA=001 (±4.096V), single-shot, 8 SPS (125 ms) → 0xC303
    m.write(0x48, [0x01, 0xc3, 0x03]);
    let cfg = m.readRegs(0x48, 0x01, 2)!;
    expect(cfg[0]! & 0x80).toBe(0); // OS = 0 while the conversion runs
    bench.idle(0.15);
    cfg = m.readRegs(0x48, 0x01, 2)!;
    expect(cfg[0]! & 0x80).toBe(0x80);
    let v = m.readRegs(0x48, 0x00, 2)!;
    expect(((v[0]! << 8) | v[1]!) - 0).toBeCloseTo((1.65 / 4.096) * 32768, -1);
    // differential A1 - A3 = -0.6V with ±2.048V range (PGA=010, MUX=010 → 0xA583)
    m.write(0x48, [0x01, 0xa5, 0x83]);
    bench.idle(0.012);
    v = m.readRegs(0x48, 0x00, 2)!;
    let raw = (v[0]! << 8) | v[1]!;
    if (raw & 0x8000) raw -= 0x10000;
    expect(raw).toBeCloseTo((-0.6 / 2.048) * 32768, -1);
    d.volts!.addr = 3.3; // ADDR tied to VDD → 0x49
    expect(m.write(0x49, [0x01])).toEqual([true, true]);
    expect(m.write(0x48, [0x01])).toEqual([false]);
  });

  it('continuous mode tracks a changing input', () => {
    const { bench, m } = i2cBench();
    const d = bench.attach(new Ads1115Device(), { ...I2C_PINS }, { volts: { a0: 1.0, gnd: 0 } });
    m.write(0x48, [0x01, 0x42, 0x83]); // MUX=100, PGA=001, continuous
    bench.idle(0.02);
    const read = () => {
      const v = m.readRegs(0x48, 0x00, 2)!;
      return (((v[0]! << 8) | v[1]!) * 4.096) / 32768;
    };
    expect(read()).toBeCloseTo(1.0, 2);
    d.volts!.a0 = 2.2;
    bench.idle(0.02);
    expect(read()).toBeCloseTo(2.2, 2);
  });
});

// ---------------------------------------------------------------------------------------------
describe('INA219', () => {
  it('measures shunt and bus voltage and derives current/power from the calibration register', () => {
    const { bench, m } = i2cBench();
    bench.attach(new Ina219Device(), { ...I2C_PINS }, { volts: { vinp: 5.1, vinn: 5.0, gnd: 0 } });
    const rd16 = (reg: number) => {
      const b = m.readRegs(0x40, reg, 2)!;
      return (b[0]! << 8) | b[1]!;
    };
    expect(rd16(0x00)).toBe(0x399f); // default configuration
    expect(rd16(0x01)).toBe(10000); // 100 mV / 10 µV
    expect(rd16(0x02) >> 3).toBe(1250); // 5.0 V / 4 mV
    expect(rd16(0x04)).toBe(0); // uncalibrated → current register reads 0
    m.write(0x40, [0x05, 0x10, 0x00]); // calibration = 4096
    expect(rd16(0x05)).toBe(0x1000);
    expect(rd16(0x04)).toBe(10000); // current_reg = shunt × cal / 4096
    expect(rd16(0x03)).toBe(Math.trunc((10000 * 1250) / 5000));
    // PGA /1 (±40 mV) saturates at 4000 counts
    m.write(0x40, [0x00, 0x01, 0x9f]);
    expect(rd16(0x01)).toBe(4000);
  });
});

// ---------------------------------------------------------------------------------------------
describe('MCP4725 DAC', () => {
  it('fast-mode and full-write commands set the analog code; EEPROM write persists across power loss; read-back format', () => {
    const { bench, m } = i2cBench();
    const d = bench.attach(new Mcp4725Device(), { ...I2C_PINS });
    bench.idle(0.001);
    expect(d.props._dacCode).toBe(0x800); // factory default: mid-scale
    m.write(0x60, [0x07, 0xff]); // fast mode: PD=00, code 0x7FF
    bench.idle(0.001);
    expect(d.props._dacCode).toBe(0x7ff);
    m.write(0x60, [0x40, 0xab, 0xc0]); // write DAC register: 0xABC
    bench.idle(0.001);
    expect(d.props._dacCode).toBe(0xabc);
    m.write(0x60, [0x60, 0x12, 0x30]); // write DAC + EEPROM: 0x123
    bench.idle(0.1);
    expect(d.props._dacCode).toBe(0x123);
    const r = m.readRegs(0x60, null, 5)!;
    expect(r[0]! & 0x80).toBe(0x80); // RDY (EEPROM write finished)
    expect(((r[1]! << 4) | (r[2]! >> 4))).toBe(0x123);
    expect(((r[3]! & 0x0f) << 8) | r[4]!).toBe(0x123);
    // power-down mode bits
    m.write(0x60, [0x10, 0x00]);
    bench.idle(0.001);
    expect(d.props._dacPd).toBe(1);
    // power cycle → DAC output returns to the EEPROM value
    d.supply = 0;
    bench.idle(0.001);
    d.supply = 3.3;
    bench.idle(0.001);
    expect(d.props._dacCode).toBe(0x123);
  });
});

// ---------------------------------------------------------------------------------------------
// SPI
// ---------------------------------------------------------------------------------------------
function spiBench(dev: Max6675Device | Max31855Device | Mcp3008Device, pins: Record<string, string>, props: Record<string, number | string | boolean> = {}, volts: Record<string, number> = {}, mode: 0 | 3 = 0) {
  const bench = new Bench(10);
  const m = new SpiMaster(bench, 30, { cs: 'cs', sck: 'sck', mosi: 'mosi', miso: 'miso' }, mode === 3 ? 1 : 0);
  const a = bench.attach(dev, pins, { props, volts, supply: 3.3 });
  return { bench, m, a };
}

describe('MAX6675', () => {
  it('returns a 16-bit frame: 12-bit 0.25°C temperature and the open-thermocouple flag', () => {
    const { m, a } = spiBench(new Max6675Device(), { so: 'miso', cs: 'cs', sck: 'sck' }, { tempC: 312.75 });
    const v = m.transfer(0, 16);
    expect(v >> 15).toBe(0);
    expect(((v >> 3) & 0xfff) * 0.25).toBe(312.75);
    expect(v & 4).toBe(0);
    a.props.open = true;
    expect(m.transfer(0, 16) & 4).toBe(4);
    a.props.open = false;
    a.props.tempC = 0.25;
    expect(((m.transfer(0, 16) >> 3) & 0xfff) * 0.25).toBe(0.25);
    // MISO is released when CS is high
    expect(a.drive.so).toBe('Z');
  });
});

describe('MAX31855', () => {
  it('returns a 32-bit frame: signed 14-bit thermocouple, 12-bit cold junction and fault bits', () => {
    const { m, a } = spiBench(new Max31855Device(), { so: 'miso', cs: 'cs', sck: 'sck' }, { tcTempC: 523.5, internalTempC: 27.0625, fault: 'none' });
    let v = m.transfer(0, 32);
    const tc = (v >>> 18) & 0x3fff;
    expect((tc & 0x2000 ? tc - 0x4000 : tc) * 0.25).toBe(523.5);
    const cj = (v >>> 4) & 0xfff;
    expect((cj & 0x800 ? cj - 0x1000 : cj) * 0.0625).toBe(27.0625);
    expect((v >>> 16) & 1).toBe(0);
    // negative thermocouple temperature + open-circuit fault
    a.props.tcTempC = -40.25;
    a.props.fault = 'open';
    v = m.transfer(0, 32);
    const tn = (v >>> 18) & 0x3fff;
    expect((tn & 0x2000 ? tn - 0x4000 : tn) * 0.25).toBe(-40.25);
    expect((v >>> 16) & 1).toBe(1);
    expect(v & 1).toBe(1);
    a.props.fault = 'short_vcc';
    v = m.transfer(0, 32);
    expect(v & 7).toBe(4);
  });
});

describe('MCP3008', () => {
  it('SPI framing: start bit, SGL/DIFF + channel, null bit, then B9…B0 of the live analog input', () => {
    const { m, a } = spiBench(
      new Mcp3008Device(),
      { dout: 'miso', cs: 'cs', clk: 'sck', din: 'mosi' },
      {},
      { vref: 3.3, gnd: 0, ch0: 0.825, ch1: 3.3, ch3: 1.65, ch5: 0.1 },
    );
    const convert = (ch: number, single = true) => {
      const cfg = (single ? 8 : 0) | ch;
      const rx = m.transfer((0x01 << 16) | (cfg << 12), 24);
      return rx & 0x3ff;
    };
    expect(convert(0)).toBe(256); // 0.825/3.3 × 1024
    expect(convert(3)).toBe(512);
    expect(convert(1)).toBe(1023); // clamps at full scale
    expect(convert(5)).toBe(Math.floor((0.1 / 3.3) * 1024));
    // differential CH0+ / CH1-: negative → 0; CH1+ / CH0- positive
    expect(convert(0, false)).toBe(0);
    expect(convert(1, false)).toBe(Math.floor(((3.3 - 0.825) / 3.3) * 1024));
    // an input change is seen on the next conversion
    a.volts!.ch3 = 3.0;
    expect(convert(3)).toBe(Math.floor((3.0 / 3.3) * 1024));
    // leading zero clocks before the start bit are ignored (device waits for the first 1)
    // (a 26-bit frame has two extra leading zero clocks; the result still ends on the last 10 clocks)
    const rx = m.transfer((0x01 << 16) | ((8 | 3) << 12), 26);
    expect(rx & 0x3ff).toBe(Math.floor((3.0 / 3.3) * 1024));
  });
});

// ---------------------------------------------------------------------------------------------
// 1-Wire
// ---------------------------------------------------------------------------------------------
describe('DS18B20', () => {
  const setup = (props: Record<string, number | string> = { tempC: 23.5, timeScale: 10 }) => {
    const bench = new Bench(10);
    const ow = new OneWireMaster(bench, 10);
    const a = bench.attach(new Ds18b20Device('probe-1'), { dq: 'dq' }, { props, supply: 3.3 });
    return { bench, ow, a };
  };

  it('answers a reset with a presence pulse; Read ROM returns family 0x28 + serial + valid CRC', () => {
    const { ow } = setup();
    expect(ow.reset()).toBe(true);
    ow.writeByte(0x33);
    const rom = Array.from({ length: 8 }, () => ow.readByte());
    expect(rom[0]).toBe(0x28);
    expect(crc8Maxim(rom, 7)).toBe(rom[7]);
    expect(crc8Maxim(rom)).toBe(0);
  });

  it('no device → no presence pulse', () => {
    const bench = new Bench(10);
    const ow = new OneWireMaster(bench, 10);
    expect(ow.reset()).toBe(false);
  });

  it('power-on scratchpad reads 85°C (0x0550) until the first conversion', () => {
    const { ow } = setup();
    ow.reset();
    ow.writeByte(0xcc);
    ow.writeByte(0xbe);
    const sp = Array.from({ length: 9 }, () => ow.readByte());
    expect(sp.slice(0, 5)).toEqual([0x50, 0x05, 0x4b, 0x46, 0x7f]);
    expect(sp[8]).toBe(0x1c);
    expect(crc8Maxim(sp)).toBe(0);
  });

  it('Convert T: read slots return 0 while busy then 1; scratchpad holds the temperature with valid CRC', () => {
    const { ow, a } = setup({ tempC: 23.5, timeScale: 10 });
    // configure 9-bit resolution (93.75 ms) so the test stays fast: WRITE SCRATCHPAD TH TL CONFIG
    ow.reset();
    ow.writeByte(0xcc);
    ow.writeByte(0x4e);
    ow.writeByte(0x4b);
    ow.writeByte(0x46);
    ow.writeByte(0x1f); // R1R0 = 00 → 9-bit
    ow.reset();
    ow.writeByte(0xcc);
    ow.writeByte(0x44);
    expect(ow.readBit()).toBe(0); // busy
    let polls = 0;
    while (ow.readBit() === 0 && polls++ < 400);
    expect(polls).toBeGreaterThan(0);
    expect(polls).toBeLessThan(399);
    ow.reset();
    ow.writeByte(0xcc);
    ow.writeByte(0xbe);
    const sp = Array.from({ length: 9 }, () => ow.readByte());
    expect(crc8Maxim(sp)).toBe(0);
    const raw = (sp[1]! << 8) | sp[0]!;
    expect(raw / 16).toBeCloseTo(23.5, 6);
    expect(sp[4]! & 0x60).toBe(0); // 9-bit config
    // a new temperature shows up after the next conversion; 9-bit truncates to 0.5°C steps
    a.props.tempC = -10.3;
    ow.reset();
    ow.writeByte(0xcc);
    ow.writeByte(0x44);
    while (ow.readBit() === 0);
    ow.reset();
    ow.writeByte(0xcc);
    ow.writeByte(0xbe);
    const sp2 = Array.from({ length: 9 }, () => ow.readByte());
    let r2 = (sp2[1]! << 8) | sp2[0]!;
    if (r2 & 0x8000) r2 -= 0x10000;
    expect(Math.abs(r2 / 16 - -10.5)).toBeLessThanOrEqual(0.0625 * 8); // within one 9-bit step
    expect(crc8Maxim(sp2)).toBe(0);
  });

  it('two sensors on one wire: SEARCH ROM discovers both IDs, MATCH ROM addresses one', () => {
    const bench = new Bench(10);
    const ow = new OneWireMaster(bench, 10);
    const d1 = new Ds18b20Device('probe-A');
    const d2 = new Ds18b20Device('probe-B');
    bench.attach(d1, { dq: 'dq' }, { props: { tempC: 20, timeScale: 10 }, supply: 3.3 });
    bench.attach(d2, { dq: 'dq' }, { props: { tempC: 30, timeScale: 10 }, supply: 3.3 });
    const toHex = (b: Uint8Array | number[]) => Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join('');
    const known = new Set([toHex(d1.romBytes), toHex(d2.romBytes)]);
    expect(known.size).toBe(2);

    // Standard 1-Wire search algorithm (App Note 187)
    const found: string[] = [];
    let lastDiscrepancy = -1;
    let lastRom: number[] = new Array<number>(8).fill(0);
    for (let pass = 0; pass < 4; pass++) {
      if (!ow.reset()) break;
      ow.writeByte(0xf0);
      const rom: number[] = new Array<number>(8).fill(0);
      let lastZero = -1;
      for (let id = 0; id < 64; id++) {
        const bit = ow.readBit();
        const comp = ow.readBit();
        let dir: number;
        if (bit && comp) {
          dir = -1;
          break;
        }
        if (bit !== comp) dir = bit;
        else if (id < lastDiscrepancy) dir = (lastRom[id >> 3]! >> (id & 7)) & 1;
        else dir = id === lastDiscrepancy ? 1 : 0;
        if (!bit && !comp && dir === 0) lastZero = id;
        rom[id >> 3]! |= dir << (id & 7);
        ow.writeBit(dir);
      }
      found.push(toHex(rom));
      lastRom = rom;
      lastDiscrepancy = lastZero;
      if (lastZero < 0) break;
    }
    expect(new Set(found)).toEqual(known);
    expect(found).toHaveLength(2);

    // MATCH ROM selects only d2: write TH to it, then confirm d1 was not touched
    ow.reset();
    ow.writeByte(0x55);
    for (const b of d2.romBytes) ow.writeByte(b);
    ow.writeByte(0x4e);
    ow.writeByte(0x11);
    ow.writeByte(0x22);
    ow.writeByte(0x7f);
    expect(d2.lastScratch[2]).toBe(0x11);
    expect(d1.lastScratch[2]).not.toBe(0x11);
  });
});

describe('DHT11 / DHT22', () => {
  it('DHT11 transmits a 40-bit frame with a valid checksum', () => {
    const bench = new Bench(10);
    bench.attach(new DhtDevice(11), { data: 'data' }, { props: { tempC: 27, humidityPct: 63, timeScale: 5 }, supply: 5 });
    const b = readDht(bench, 'data', 20, 5)!;
    expect(b).not.toBeNull();
    expect(b[0]).toBe(63);
    expect(b[2]).toBe(27);
    expect(b[4]).toBe((b[0]! + b[1]! + b[2]! + b[3]!) & 0xff);
  });

  it('DHT22 encodes 0.1 resolution with a sign bit', () => {
    const bench = new Bench(10);
    const a = bench.attach(new DhtDevice(22), { data: 'data' }, { props: { tempC: 22.5, humidityPct: 48.3, timeScale: 5 }, supply: 3.3 });
    let b = readDht(bench, 'data', 2, 5)!;
    expect(((b[0]! << 8) | b[1]!) / 10).toBeCloseTo(48.3, 6);
    expect((((b[2]! & 0x7f) << 8) | b[3]!) / 10).toBeCloseTo(22.5, 6);
    expect(b[4]).toBe((b[0]! + b[1]! + b[2]! + b[3]!) & 0xff);
    bench.idle(0.05);
    a.props.tempC = -12.7;
    b = readDht(bench, 'data', 2, 5)!;
    expect(b[2]! & 0x80).toBe(0x80);
    expect((((b[2]! & 0x7f) << 8) | b[3]!) / 10).toBeCloseTo(12.7, 6);
  });

  it('ignores a start pulse that is too short', () => {
    const bench = new Bench(10);
    bench.attach(new DhtDevice(11), { data: 'data' }, { props: { tempC: 27, humidityPct: 63, timeScale: 5 }, supply: 5 });
    expect(readDht(bench, 'data', 2, 5)).toBeNull(); // DHT11 needs ≥ ~18 ms
  });
});
