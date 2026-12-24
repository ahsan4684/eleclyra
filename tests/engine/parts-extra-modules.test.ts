import { describe, expect, it } from 'vitest';
import { Hc05Device, Nrf24Device, Rc522Device, SdCardDevice, Tm1637Device } from '../../src/engine/parts-extra/modules.ts';
import { isProtocolDevice } from '../../src/engine/protocol/registry.ts';
import type { ProtocolDevice } from '../../src/engine/protocol/types.ts';
import type { PropValue } from '../../src/engine/types.ts';
import { Bench, SpiMaster } from '../helpers/busMaster.ts';

function spi(dev: ProtocolDevice, cs: string, props: Record<string, PropValue> = {}, pinDefaults: Record<string, boolean> = {}) {
  const bus = new Bench();
  const lines = { [cs]: 'cs', sck: 'sck', mosi: 'mosi', miso: 'miso' };
  bus.attach(dev, lines, { props, pinDefaults });
  const m = new SpiMaster(bus, 10);
  bus.idle(1e-4);
  /** One CS frame; returns the received bytes */
  const xfer = (...bytes: number[]) => {
    const rx = bytes.map((b) => m.transfer(b, 8, true));
    m.releaseCs();
    return rx;
  };
  return { bus, xfer };
}

describe('module behaviour', () => {
  it('are registered as protocol devices', () => {
    for (const id of ['tm1637', 'sdcard_spi', 'rf_hc05', 'rf_rc522', 'rf_nrf24']) expect(isProtocolDevice(id), id).toBe(true);
  });

  it('TM1637 takes digits over CLK/DIO and ACKs', () => {
    const dev = new Tm1637Device();
    let t = 0;
    let dio = 1;
    let clk = 1;
    const set = (c: number, d: number) => {
      clk = c;
      dio = d;
      t += 5e-6;
      return dev.evaluate({ t, props: {}, supply: 5, volts: () => 0, high: (p) => Boolean(p === 'clk' ? clk : dio) });
    };
    const frame = (...bytes: number[]) => {
      set(1, 1);
      set(1, 0);
      for (const b of bytes) {
        for (let i = 0; i < 8; i++) {
          set(0, dio);
          set(0, (b >> i) & 1);
          set(1, dio);
        }
        expect(set(0, dio).dio).toBe('0');
        set(1, 0);
        expect(set(0, 0).dio).toBe('Z');
      }
      set(0, 0);
      set(1, 0);
      set(1, 1);
    };
    set(1, 1);
    frame(0x40);
    frame(0xc0, 0x3f, 0x06, 0x5b, 0x4f);
    frame(0x8f);
    expect(dev.display()).toMatchObject({ on: true, brightness: 7, digits: [0x3f, 0x06, 0x5b, 0x4f] });
  });

  it('SD card initialises, writes a block and reads it back', () => {
    const { xfer } = spi(new SdCardDevice(), 'cs');
    const command = (c: number, arg: number, n = 8) => xfer(0x40 | c, 0, 0, (arg >> 8) & 0xff, arg & 0xff, 0x95, ...Array(n).fill(0xff)).slice(6);
    expect(command(0, 0)).toContain(1);
    command(55, 0);
    expect(command(41, 0)).toContain(0);
    const data = Array.from({ length: 512 }, (_, i) => i & 0xff);
    xfer(0x58, 0, 0, 0, 3, 0xff, 0xff, 0xff, 0xfe, ...data, 0, 0, 0xff, 0xff);
    const rx = command(17, 3, 520);
    const start = rx.indexOf(0xfe) + 1;
    expect(rx.slice(start, start + 512)).toEqual(data);
  });

  it('RC522 reports its version and the card UID', () => {
    const { xfer } = spi(new Rc522Device(), 'sda', { cardPresent: true, cardUid: '01020304' }, { rst: true });
    const write = (r: number, ...v: number[]) => xfer(r << 1, ...v);
    const read = (r: number) => xfer(0x80 | (r << 1), 0)[1];
    expect(read(0x37)).toBe(0x92);
    write(0x09, 0x93, 0x20);
    write(0x01, 0x0c);
    write(0x0d, 0x80);
    expect(read(0x0a)).toBe(5);
    expect([0, 1, 2, 3, 4].map(() => read(0x09))).toEqual([1, 2, 3, 4, 4]);
  });

  it('nRF24 sends a payload (TX_DS) and receives text', () => {
    const props: Record<string, PropValue> = { rxText: '' };
    const { bus, xfer } = spi(new Nrf24Device(), 'csn', props, { ce: true });
    xfer(0x20, 0x0a);
    xfer(0xa0, 1, 2, 3);
    bus.idle(1e-3);
    expect(xfer(0xff)[0]! & 0x20).toBe(0x20);
    xfer(0x27, 0x70);
    xfer(0x20, 0x0b);
    props.rxText = 'Hi';
    bus.idle(1e-3);
    expect(xfer(0xff)[0]! & 0x40).toBe(0x40);
    expect(xfer(0x61, 0, 0).slice(1)).toEqual([72, 105]);
  });

  it('HC-05 shows received serial text and sends the phone text', () => {
    const dev = new Hc05Device();
    const T = 1 / 9600;
    let t = 0;
    let rx = true;
    const props: Record<string, PropValue> = {};
    const bits: boolean[] = [];
    const run = (seconds: number) => {
      let out = '1';
      for (const end = t + seconds; t < end; t += 1e-5) {
        out = dev.evaluate({ t, props, supply: 3.3, volts: () => 0, high: (p) => p === 'rxd' && rx }).txd!;
        bits.push(out === '1');
      }
    };
    run(1e-3);
    const byte = 'A'.charCodeAt(0);
    for (const level of [0, ...Array.from({ length: 8 }, (_, i) => (byte >> i) & 1), 1]) {
      rx = Boolean(level);
      run(T);
    }
    run(1e-3);
    expect(dev.display().lines[0].trim()).toBe('A');
    bits.length = 0;
    props.phoneSends = 'Z';
    run(12 * T);
    const at = (n: number) => bits[Math.round(((n + 0.5) * T) / 1e-5)]!;
    expect(at(0)).toBe(false);
    expect(Array.from({ length: 8 }, (_, i) => Number(at(i + 1)) << i).reduce((a, b) => a + b)).toBe('Z'.charCodeAt(0));
  });
});
