import { describe, expect, it } from 'vitest';
import type { CharLcdDisplay, MatrixDisplay, OledDisplay } from '../../src/engine/protocol/display.ts';
import { BoschEnvDevice } from '../../src/engine/protocol/devices/bosch.ts';
import { Ds3231Device, Lm75Device, Mpu6050Device } from '../../src/engine/protocol/devices/i2cDevices.ts';
import { Ds18b20Device } from '../../src/engine/protocol/devices/oneWireDevices.ts';
import { collectDisplays, createProtocolDevice } from '../../src/engine/protocol/registry.ts';
import { Bench, I2cMaster, OneWireMaster } from '../helpers/busMaster.ts';

const PINS = { scl: 'scl', sda: 'sda' };

function setup(id: string, props: Record<string, number | string> = {}) {
  const bench = new Bench(10);
  const m = new I2cMaster(bench, 40);
  const a = bench.attach(createProtocolDevice(id, 'x')!, { ...PINS }, { props });
  bench.idle(0.01);
  return { bench, m, a };
}

describe('SSD1306', () => {
  const show = (dev: { display?(): unknown }) => dev.display!() as OledDisplay;

  it('lights the pixels written in horizontal addressing mode after the usual init', () => {
    const { m, a } = setup('ssd1306_oled');
    m.write(0x3c, [0x00, 0xae, 0x8d, 0x14, 0x20, 0x00, 0xa1, 0xc8, 0x21, 0, 127, 0x22, 0, 7, 0xaf]);
    m.write(0x3c, [0x40, 0x01, 0x02, 0x80]);
    const d = show(a.dev);
    expect(d.on).toBe(true);
    expect([...d.pixels.slice(0, 4)]).toEqual([0x01, 0x02, 0x80, 0x00]);
    m.write(0x3c, [0x00, 0xa7]); // inverse
    expect(show(a.dev).pixels[3]).toBe(0xff);
  });

  it('page mode addresses a page and column; without the charge pump it stays dark with a hint', () => {
    const { m, a } = setup('ssd1306_oled');
    m.write(0x3c, [0x00, 0xaf, 0xa1, 0xc8, 0xb2, 0x05, 0x11]);
    m.write(0x3c, [0x40, 0xff]);
    expect(show(a.dev).on).toBe(false);
    expect(show(a.dev).hint).toMatch(/Charge pump/);
    m.write(0x3c, [0x00, 0x8d, 0x14]);
    expect(show(a.dev).pixels[2 * 128 + 0x15]).toBe(0xff);
  });
});

describe('I2C 16x2 LCD (PCF8574 + HD44780)', () => {
  /** The write sequence LiquidCrystal_I2C produces */
  function lcd() {
    const s = setup('lcd_16x2_i2c');
    const expander = (v: number) => s.m.write(0x27, [v | 0x08]);
    const nibble = (v: number) => {
      expander(v);
      expander(v | 0x04);
      expander(v & ~0x04);
    };
    const send = (v: number, rs = 0) => {
      nibble((v & 0xf0) | rs);
      nibble(((v << 4) & 0xf0) | rs);
    };
    for (const v of [0x30, 0x30, 0x30, 0x20]) nibble(v);
    for (const c of [0x28, 0x0c, 0x01, 0x06]) send(c);
    const print = (text: string) => [...text].forEach((c) => send(c.charCodeAt(0), 1));
    const view = () => s.a.dev.display!() as CharLcdDisplay;
    return { ...s, send, print, view };
  }

  it('prints on both rows, clears, and keeps custom characters', () => {
    const { send, print, view } = lcd();
    print('Hello');
    send(0xc0);
    print('World 25');
    send(0xdf, 1);
    expect(view().lines).toEqual(['Hello           ', 'World 25°       ']);
    send(0x40);
    for (let i = 0; i < 8; i++) send(0x1f, 1);
    send(0x80);
    send(0x00, 1);
    expect(view().codes[0]).toBe(0);
    expect(view().cgram.slice(0, 8)).toEqual(new Array(8).fill(0x1f));
    send(0x01);
    expect(view().lines[0].trim()).toBe('');
    expect(view().backlight).toBe(true);
  });
});

describe('MAX7219 matrix', () => {
  it('latches rows on the CS rising edge and honours shutdown', () => {
    const bench = new Bench(10);
    const dev = createProtocolDevice('matrix_8x8', 'x')!;
    bench.attach(dev, { din: 'din', cs: 'cs', clk: 'clk' }, { supply: 5 });
    const set = (line: string, high: boolean) => {
      bench.master[line] = high ? 'release' : 'low';
      bench.wait(20);
    };
    const send = (reg: number, value: number) => {
      set('cs', false);
      for (let i = 15; i >= 0; i--) {
        set('clk', false);
        set('din', ((((reg << 8) | value) >> i) & 1) === 1);
        set('clk', true);
      }
      set('cs', true);
    };
    send(0x0b, 7);
    send(0x01, 0xa5);
    expect((dev.display!() as MatrixDisplay).rows[0]).toBe(0);
    send(0x0c, 1);
    expect((dev.display!() as MatrixDisplay).rows[0]).toBe(0xa5);
    expect(Object.keys(collectDisplays([['m1', { dev }]]))).toEqual(['m1']);
  });
});

describe('VL53L0X', () => {
  it('reports the configured distance through the single-shot handshake', () => {
    const { bench, m, a } = setup('vl53l0x', { distanceMm: 437 });
    expect(m.readRegs(0x29, 0xc0, 1)).toEqual([0xee]);
    m.write(0x29, [0x00, 0x01]);
    bench.idle(0.05);
    expect(m.readRegs(0x29, 0x00, 1)![0]! & 1).toBe(0);
    expect(m.readRegs(0x29, 0x13, 1)![0]! & 7).not.toBe(0);
    expect(m.readRegs(0x29, 0x1e, 2)).toEqual([1, 437 - 256]);
    m.write(0x29, [0x0b, 0x01]);
    expect(m.readRegs(0x29, 0x13, 1)).toEqual([0]);
    a.props.distanceMm = 120;
    m.write(0x29, [0x00, 0x02]); // continuous
    bench.idle(0.08);
    expect(m.readRegs(0x29, 0x1e, 2)).toEqual([0, 120]);
  });
});

describe('DS3231 fixes', () => {
  const make = () => {
    const bench = new Bench(10);
    const m = new I2cMaster(bench, 40);
    bench.attach(new Ds3231Device(), { ...PINS });
    bench.idle(0.01);
    return { bench, m };
  };

  it('keeps 29 Feb 2028 written register by register, and the written day of week', () => {
    const { bench, m } = make();
    for (const [reg, v] of [[0, 0], [1, 0], [2, 0x12], [3, 3], [4, 0x29], [5, 0x02], [6, 0x28]]) m.write(0x68, [reg!, v!]);
    bench.idle(1.2);
    expect(m.readRegs(0x68, 0x03, 4)).toEqual([0x03, 0x29, 0x02, 0x28]);
  });

  it('sets A1F and A2F when the alarm time is reached', () => {
    const { bench, m } = make();
    m.write(0x68, [0x00, 0x58, 0x59, 0x23]);
    m.write(0x68, [0x07, 0x59, 0x80, 0x80, 0x80]); // alarm 1: seconds = 59
    m.write(0x68, [0x0b, 0x80, 0x80, 0x80]); // alarm 2: every minute
    m.write(0x68, [0x0f, 0x00]);
    bench.idle(1.1);
    expect(m.readRegs(0x68, 0x0f, 1)![0]! & 3).toBe(1);
    bench.idle(1);
    expect(m.readRegs(0x68, 0x0f, 1)![0]! & 3).toBe(3);
  });
});

describe('other sensor fixes', () => {
  it('DS18B20 alarms when T equals TH', () => {
    const bench = new Bench(10);
    const ow = new OneWireMaster(bench, 10);
    bench.attach(new Ds18b20Device('a'), { dq: 'dq' }, { props: { tempC: 30 } });
    bench.idle(0.01);
    ow.reset();
    [0xcc, 0x4e, 30, 10, 0x1f].forEach((b) => ow.writeByte(b)); // TH = 30
    ow.reset();
    [0xcc, 0x44].forEach((b) => ow.writeByte(b));
    bench.idle(1);
    ow.reset();
    ow.writeByte(0xec);
    // an alarming device answers the search: the two complement bits differ
    expect(ow.readBit()).not.toBe(ow.readBit());
  });

  it('LM75 interrupt mode fires once per crossing', () => {
    const bench = new Bench(10);
    const m = new I2cMaster(bench, 40);
    const a = bench.attach(new Lm75Device(), { ...PINS }, { props: { tempC: 25 } });
    m.write(0x48, [0x01, 0x02]);
    const at = (t: number) => {
      a.props.tempC = t;
      bench.idle(0.01);
      return a.drive.os;
    };
    expect(at(90)).toBe('0');
    m.readRegs(0x48, 0x00, 2);
    expect(at(90)).toBe('Z');
    expect(at(60)).toBe('0');
    m.readRegs(0x48, 0x01, 1);
    expect(at(60)).toBe('Z');
  });

  it('MPU6050 raises DATA_RDY once awake and clears it on read', () => {
    const bench = new Bench(10);
    const m = new I2cMaster(bench, 40);
    bench.attach(new Mpu6050Device(), { ...PINS });
    expect(m.readRegs(0x68, 0x3a, 1)).toEqual([0]);
    m.write(0x68, [0x6b, 0x00]);
    m.write(0x68, [0x19, 0xff]); // slow sample rate
    bench.idle(0.3);
    expect(m.readRegs(0x68, 0x3a, 1)).toEqual([1]);
    expect(m.readRegs(0x68, 0x3a, 1)).toEqual([0]);
  });

  it('BMP280 burst writes are register / value pairs', () => {
    const bench = new Bench(10);
    const m = new I2cMaster(bench, 40);
    bench.attach(new BoschEnvDevice('bmp280'), { ...PINS });
    bench.idle(0.01);
    m.write(0x76, [0xf5, 0xa0, 0xf4, 0x27]);
    expect(m.readRegs(0x76, 0xf4, 2)).toEqual([0x27, 0xa0]);
  });
});
