import type { LogicValue, PropValue } from '../../src/engine/types.ts';
import type { ProtocolContext, ProtocolDevice } from '../../src/engine/protocol/types.ts';

/**
 * Test bench for protocol devices: a wired-AND (open-drain) bus plus bit-banging masters that behave the way
 * firmware does. Devices are evaluated once per sub-step against the line levels resolved at the end of the
 * previous sub-step, which models the simulator's one-step sampling lag.
 */
export interface AttachedDevice {
  dev: ProtocolDevice;
  props: Record<string, PropValue>;
  /** map of device pin → bus line name; unmapped pins read as `pinDefaults` */
  pins: Record<string, string>;
  pinDefaults?: Record<string, boolean>;
  supply: number;
  volts?: Record<string, number>;
  /** last drive per bus pin */
  drive: Record<string, LogicValue>;
}

export class Bench {
  t = 0;
  readonly stepSec: number;
  /** Master drive per line: 'low' | 'release' | 'high' (push-pull) */
  readonly master: Record<string, 'low' | 'release' | 'high'> = {};
  readonly devices: AttachedDevice[] = [];
  /** Resolved level per line from the previous step */
  private levels: Record<string, boolean> = {};

  constructor(stepUs = 10) {
    this.stepSec = stepUs * 1e-6;
  }

  attach(
    dev: ProtocolDevice,
    pins: Record<string, string>,
    opts: {
      props?: Record<string, PropValue>;
      supply?: number;
      pinDefaults?: Record<string, boolean>;
      volts?: Record<string, number>;
    } = {},
  ): AttachedDevice {
    const a: AttachedDevice = {
      dev,
      props: opts.props ?? {},
      pins,
      pinDefaults: opts.pinDefaults,
      supply: opts.supply ?? 3.3,
      volts: opts.volts,
      drive: {},
    };
    this.devices.push(a);
    return a;
  }

  level(line: string): boolean {
    return this.levels[line] ?? true;
  }

  /** One simulation sub-step */
  step(): void {
    // 1. evaluate every device against the previous step's line levels
    for (const a of this.devices) {
      const ctx: ProtocolContext = {
        t: this.t,
        props: a.props,
        high: (pin) => {
          const line = a.pins[pin];
          if (line) return this.level(line);
          // /HOLD has a weak pull-up on the real parts, so an unwired one reads high
          return a.pinDefaults?.[pin] ?? pin === 'hold';
        },
        volts: (pin) => a.volts?.[pin] ?? 0,
        supply: a.supply,
      };
      a.drive = a.dev.evaluate(ctx);
    }
    // 2. resolve every line: any low wins; push-pull highs otherwise; pull-up fallback
    const lines = new Set<string>(Object.keys(this.master));
    for (const a of this.devices) for (const l of Object.values(a.pins)) lines.add(l);
    for (const line of lines) {
      // wired-AND: any driver pulling low wins; otherwise the line is high (push-pull '1' or a pull-up)
      let low = this.master[line] === 'low';
      for (const a of this.devices) {
        for (const [pin, l] of Object.entries(a.pins)) {
          if (l === line && a.drive[pin] === '0') low = true;
        }
      }
      this.levels[line] = !low;
    }
    this.t += this.stepSec;
  }

  /** Advance by `us` microseconds of bus time */
  wait(us: number): void {
    const n = Math.max(1, Math.round(us / (this.stepSec * 1e6)));
    for (let i = 0; i < n; i++) this.step();
  }

  /** Advance quickly in coarse steps (for long internal delays such as conversions) */
  idle(seconds: number, coarseUs = 100): void {
    const n = Math.ceil((seconds * 1e6) / coarseUs);
    const saved = this.stepSec;
    (this as { stepSec: number }).stepSec = coarseUs * 1e-6;
    for (let i = 0; i < n; i++) this.step();
    (this as { stepSec: number }).stepSec = saved;
  }
}

// ---------------------------------------------------------------------------------------------------
// I2C master (software bit-bang, open-drain)
// ---------------------------------------------------------------------------------------------------
export class I2cMaster {
  constructor(
    private readonly bus: Bench,
    private readonly halfUs = 40,
    private readonly scl = 'scl',
    private readonly sda = 'sda',
  ) {
    bus.master[scl] = 'release';
    bus.master[sda] = 'release';
  }

  private w(): void {
    this.bus.wait(this.halfUs);
  }
  private sclHigh(): void {
    this.bus.master[this.scl] = 'release';
  }
  private sclLow(): void {
    this.bus.master[this.scl] = 'low';
  }
  private sdaSet(bit: number): void {
    this.bus.master[this.sda] = bit ? 'release' : 'low';
  }

  start(): void {
    this.sdaSet(1);
    this.w();
    this.sclHigh();
    this.w();
    this.sdaSet(0);
    this.w();
    this.sclLow();
    this.w();
  }

  stop(): void {
    this.sdaSet(0);
    this.w();
    this.sclHigh();
    this.w();
    this.sdaSet(1);
    this.w();
  }

  /** Returns true when the target ACKed */
  writeByte(b: number): boolean {
    for (let i = 7; i >= 0; i--) {
      this.sdaSet((b >> i) & 1);
      this.w();
      this.sclHigh();
      this.w();
      this.sclLow();
      this.w();
    }
    this.sdaSet(1);
    this.w();
    this.sclHigh();
    this.w();
    const ack = !this.bus.level(this.sda);
    this.sclLow();
    this.w();
    return ack;
  }

  readByte(ack: boolean): number {
    this.sdaSet(1);
    let v = 0;
    for (let i = 0; i < 8; i++) {
      this.w();
      this.sclHigh();
      this.w();
      v = (v << 1) | (this.bus.level(this.sda) ? 1 : 0);
      this.sclLow();
      this.w();
    }
    this.sdaSet(ack ? 0 : 1);
    this.w();
    this.sclHigh();
    this.w();
    this.sclLow();
    this.w();
    this.sdaSet(1);
    return v;
  }

  /** START, address+W, then bytes; returns array of ACK flags (address first). Leaves the bus *without* STOP. */
  writeBytesNoStop(addr7: number, bytes: number[]): boolean[] {
    this.start();
    const acks = [this.writeByte(addr7 << 1)];
    if (!acks[0]) return acks;
    for (const b of bytes) acks.push(this.writeByte(b));
    return acks;
  }

  write(addr7: number, bytes: number[]): boolean[] {
    const acks = this.writeBytesNoStop(addr7, bytes);
    this.stop();
    return acks;
  }

  /** Register read: START addr+W reg, repeated START addr+R, n bytes (last NACKed), STOP. Returns null on NACK. */
  readRegs(addr7: number, reg: number | null, n: number): number[] | null {
    this.start();
    if (reg !== null) {
      if (!this.writeByte(addr7 << 1)) {
        this.stop();
        return null;
      }
      if (!this.writeByte(reg)) {
        this.stop();
        return null;
      }
      this.start();
    }
    if (!this.writeByte((addr7 << 1) | 1)) {
      this.stop();
      return null;
    }
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(this.readByte(i < n - 1));
    this.stop();
    return out;
  }

  /** Scan the 7-bit address space; returns responding addresses */
  scan(): number[] {
    const found: number[] = [];
    for (let a = 0x08; a < 0x78; a++) {
      this.start();
      if (this.writeByte(a << 1)) found.push(a);
      this.stop();
    }
    return found;
  }
}

// ---------------------------------------------------------------------------------------------------
// SPI master (mode 0 by default)
// ---------------------------------------------------------------------------------------------------
export class SpiMaster {
  constructor(
    private readonly bus: Bench,
    private readonly halfUs = 30,
    private readonly lines = { cs: 'cs', sck: 'sck', mosi: 'mosi', miso: 'miso' },
    private readonly cpol: 0 | 1 = 0,
  ) {
    bus.master[lines.cs] = 'high';
    bus.master[lines.sck] = cpol ? 'high' : 'low';
    bus.master[lines.mosi] = 'low';
  }

  /** Full-duplex transfer of `bits` bits (MSB first) in mode 0/3. Returns the received value. */
  transfer(tx: number, bits: number, keepCs = false): number {
    const b = this.bus;
    const L = this.lines;
    b.master[L.cs] = 'low';
    b.wait(this.halfUs);
    let rx = 0;
    for (let i = bits - 1; i >= 0; i--) {
      b.master[L.mosi] = (Math.floor(tx / 2 ** i) & 1) === 1 ? 'high' : 'low';
      b.wait(this.halfUs);
      b.master[L.sck] = this.cpol ? 'low' : 'high';
      b.wait(this.halfUs);
      rx = rx * 2 + (b.level(L.miso) ? 1 : 0);
      b.master[L.sck] = this.cpol ? 'high' : 'low';
      b.wait(this.halfUs);
    }
    if (!keepCs) {
      b.master[L.cs] = 'high';
      b.wait(this.halfUs);
    }
    return rx;
  }

  releaseCs(): void {
    this.bus.master[this.lines.cs] = 'high';
    this.bus.wait(this.halfUs);
  }
}

// ---------------------------------------------------------------------------------------------------
// 1-Wire master (Maxim timings × scale)
// ---------------------------------------------------------------------------------------------------
export class OneWireMaster {
  constructor(
    private readonly bus: Bench,
    private readonly scale = 10,
    private readonly line = 'dq',
  ) {
    bus.master[line] = 'release';
  }
  private low(): void {
    this.bus.master[this.line] = 'low';
  }
  private rel(): void {
    this.bus.master[this.line] = 'release';
  }

  /** Reset pulse; returns true if a presence pulse was seen */
  reset(): boolean {
    const s = this.scale;
    this.low();
    this.bus.wait(480 * s);
    this.rel();
    this.bus.wait(70 * s);
    const presence = !this.bus.level(this.line);
    this.bus.wait(410 * s);
    return presence;
  }

  writeBit(b: number): void {
    const s = this.scale;
    this.low();
    if (b) {
      this.bus.wait(6 * s);
      this.rel();
      this.bus.wait(64 * s);
    } else {
      this.bus.wait(60 * s);
      this.rel();
      this.bus.wait(10 * s);
    }
  }

  readBit(): number {
    const s = this.scale;
    this.low();
    this.bus.wait(6 * s);
    this.rel();
    this.bus.wait(9 * s);
    const v = this.bus.level(this.line) ? 1 : 0;
    this.bus.wait(55 * s);
    return v;
  }

  writeByte(b: number): void {
    for (let i = 0; i < 8; i++) this.writeBit((b >> i) & 1);
  }

  readByte(): number {
    let v = 0;
    for (let i = 0; i < 8; i++) v |= this.readBit() << i;
    return v;
  }
}

/** DHT11/DHT22 host: start pulse, then measure the sensor's pulse widths with the same granularity as firmware. */
export function readDht(bench: Bench, line: string, startMs: number, scale: number): number[] | null {
  bench.master[line] = 'low';
  bench.wait(startMs * 1000);
  bench.master[line] = 'release';
  // resolve the released line first so the reader doesn't see its own stale "low" as the sensor's response
  bench.step();
  const stepUs = bench.stepSec * 1e6;
  const timeoutUs = 400 * scale;
  const waitFor = (level: boolean): number => {
    let us = 0;
    while (bench.level(line) !== level) {
      bench.step();
      us += stepUs;
      if (us > timeoutUs) return -1;
    }
    let dur = 0;
    while (bench.level(line) === level) {
      bench.step();
      dur += stepUs;
      if (dur > timeoutUs) return -1;
    }
    return dur;
  };
  // response: low ~80, high ~80
  if (waitFor(false) < 0) return null;
  if (waitFor(true) < 0) return null;
  const bytes: number[] = [0, 0, 0, 0, 0];
  for (let i = 0; i < 40; i++) {
    if (waitFor(false) < 0) return null; // 50µs low preamble of the bit
    const high = waitFor(true); // its high time encodes the bit (26µs → 0, 70µs → 1)
    if (high < 0) return null;
    bytes[i >> 3] = ((bytes[i >> 3]! << 1) | (high > 48 * scale ? 1 : 0)) & 0xff;
  }
  return bytes;
}
