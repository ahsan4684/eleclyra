import type { LogicValue } from '../../types.ts';
import { bcd, clamp, num, unbcd, type ProtocolContext } from '../types.ts';
import { I2cDevice, I2cRegisterDevice } from './i2cBase.ts';

const s16 = (v: number): number => {
  const r = Math.round(clamp(v, -32768, 32767));
  return r & 0xffff;
};

// ===================================================================================================
// MPU6050 6-axis IMU
// ===================================================================================================
export class Mpu6050Device extends I2cRegisterDevice {
  private readonly regs = new Uint8Array(128);
  private frozen: Uint8Array = new Uint8Array(14);
  private lastCtx: ProtocolContext | null = null;

  protected address(ctx: ProtocolContext): number {
    return 0x68 | (ctx.high('ad0') ? 1 : 0);
  }

  protected powerOn(): void {
    this.resetRegs();
  }

  private resetRegs(): void {
    this.regs.fill(0);
    this.regs[0x6b] = 0x40; // powers up in SLEEP: data registers read 0 until woken
    this.regs[0x75] = 0x68; // WHO_AM_I
    this.frozen = new Uint8Array(14);
  }

  private nextSample = 0;

  protected override tick(ctx: ProtocolContext): void {
    this.lastCtx = ctx;
    if ((this.regs[0x6b]! & 0x40) !== 0) {
      this.nextSample = 0;
      return;
    }
    // sample rate = gyro output rate (8 kHz with the DLPF off, else 1 kHz) / (1 + SMPLRT_DIV)
    const dlpf = this.regs[0x1a]! & 7;
    const period = (1 + this.regs[0x19]!) / (dlpf === 0 || dlpf === 7 ? 8000 : 1000);
    if (this.nextSample === 0) this.nextSample = ctx.t + period;
    else if (ctx.t >= this.nextSample) {
      this.regs[0x3a] = this.regs[0x3a]! | 0x01; // DATA_RDY_INT
      this.nextSample = ctx.t + period;
    }
  }

  private sensorBlock(ctx: ProtocolContext): Uint8Array {
    const afs = (this.regs[0x1c]! >> 3) & 3;
    const gfs = (this.regs[0x1b]! >> 3) & 3;
    const accelLsb = [16384, 8192, 4096, 2048][afs]!;
    const gyroLsb = [131, 65.5, 32.8, 16.4][gfs]!;
    const ax = s16(num(ctx.props.accelX, 0) * accelLsb);
    const ay = s16(num(ctx.props.accelY, 0) * accelLsb);
    const az = s16(num(ctx.props.accelZ, 1) * accelLsb);
    const temp = s16((num(ctx.props.tempC, 25) - 36.53) * 340);
    const gx = s16(num(ctx.props.gyroX, 0) * gyroLsb);
    const gy = s16(num(ctx.props.gyroY, 0) * gyroLsb);
    const gz = s16(num(ctx.props.gyroZ, 0) * gyroLsb);
    const words = [ax, ay, az, temp, gx, gy, gz];
    const out = new Uint8Array(14);
    words.forEach((w, i) => {
      out[i * 2] = w >> 8;
      out[i * 2 + 1] = w & 0xff;
    });
    return out;
  }

  protected readReg(reg: number): number {
    if (reg >= 0x3b && reg <= 0x48) {
      const asleep = (this.regs[0x6b]! & 0x40) !== 0;
      if (!asleep && this.lastCtx) this.frozen = this.sensorBlock(this.lastCtx);
      return this.frozen[reg - 0x3b]!;
    }
    const v = reg < 128 ? this.regs[reg]! : 0;
    if (reg === 0x3a) this.regs[0x3a] = 0; // INT_STATUS clears on read
    return v;
  }

  protected writeReg(reg: number, value: number): void {
    if (reg > 0x75 || reg === 0x3a || (reg >= 0x3b && reg <= 0x48) || reg === 0x75) return;
    if (reg === 0x6b) {
      if (value & 0x80) {
        this.resetRegs(); // DEVICE_RESET
        return;
      }
    }
    this.regs[reg] = value;
  }
}

// ===================================================================================================
// DS3231 real-time clock
// ===================================================================================================
export class Ds3231Device extends I2cRegisterDevice {
  private readonly regs = new Uint8Array(0x13);
  /** The counters as last set; an impossible date (29 Feb before the year is written) is kept as written */
  private clk = { sec: 0, min: 0, hour: 0, date: 1, month: 1, year: 26 };
  /** Free-running 1..7 day counter, independent of the date (Sunday = 1 at power-on) */
  private dow = 1;
  /** Simulation time at which `clk` was exact */
  private anchor = 0;
  private writing = false;
  private hour12 = false;
  private lastCtx: ProtocolContext | null = null;

  protected address(): number {
    return 0x68;
  }

  protected powerOn(ctx: ProtocolContext): void {
    this.regs.fill(0);
    this.regs[0x0e] = 0x1c;
    this.regs[0x0f] = 0x88; // OSF (oscillator stopped) set at power-up, EN32kHz on
    const start = typeof ctx.props.rtcStart === 'string' ? Date.parse(String(ctx.props.rtcStart)) : NaN;
    const d = new Date(Number.isFinite(start) ? start : Date.UTC(2026, 0, 1, 0, 0, 0));
    this.load(d);
    this.dow = d.getUTCDay() + 1;
    this.anchor = ctx.t;
    this.hour12 = false;
    this.writing = false;
  }

  private load(d: Date): void {
    this.clk = {
      sec: d.getUTCSeconds(),
      min: d.getUTCMinutes(),
      hour: d.getUTCHours(),
      date: d.getUTCDate(),
      month: d.getUTCMonth() + 1,
      year: d.getUTCFullYear() - 2000,
    };
  }

  /** Counts the whole seconds elapsed since the anchor, checking the alarms on each one */
  private advance(): void {
    const n = Math.floor(this.now - this.anchor + 1e-9);
    if (n <= 0) return;
    this.anchor += n;
    for (let i = 0; i < n; i++) {
      const c = this.clk;
      const d = new Date(Date.UTC(2000 + c.year, c.month - 1, c.date, c.hour, c.min, c.sec + 1));
      this.load(d);
      if (c.sec === 59 && c.min === 59 && c.hour === 23) this.dow = (this.dow % 7) + 1;
      this.checkAlarms();
    }
  }

  private hourReg(h: number): number {
    if (!this.hour12) return bcd(h);
    return 0x40 | ((h >= 12 ? 1 : 0) << 5) | bcd(h % 12 === 0 ? 12 : h % 12);
  }

  private checkAlarms(): void {
    const c = this.clk;
    const r = this.regs;
    // a set mask bit (bit 7) means "don't care"; DY/DT (bit 6) selects day-of-week or date
    const field = (reg: number, value: number, bits = 0x7f): boolean => (r[reg]! & 0x80) !== 0 || (r[reg]! & bits) === value;
    const day = (reg: number): boolean => (r[reg]! & 0x40 ? field(reg, this.dow, 0x0f) : field(reg, bcd(c.date), 0x3f));
    const min = bcd(c.min);
    const hour = this.hourReg(c.hour);
    if (field(0x07, bcd(c.sec)) && field(0x08, min) && field(0x09, hour) && day(0x0a)) r[0x0f] = r[0x0f]! | 0x01;
    if (c.sec === 0 && field(0x0b, min) && field(0x0c, hour) && day(0x0d)) r[0x0f] = r[0x0f]! | 0x02;
  }

  protected override tick(ctx: ProtocolContext): void {
    this.lastCtx = ctx;
    // counters are not updated in the middle of a write transaction
    if (!this.writing) this.advance();
  }

  protected override i2cStart(): void {
    this.writing = false;
    this.advance();
  }
  protected override i2cAddressed(read: boolean): void {
    this.writing = !read;
  }
  protected override i2cStop(): void {
    this.writing = false;
  }

  protected readReg(reg: number): number {
    const c = this.clk;
    switch (reg) {
      case 0x00:
        return bcd(c.sec);
      case 0x01:
        return bcd(c.min);
      case 0x02:
        return this.hourReg(c.hour);
      case 0x03:
        return this.dow;
      case 0x04:
        return bcd(c.date);
      case 0x05:
        return bcd(c.month) | (c.year >= 100 ? 0x80 : 0);
      case 0x06:
        return bcd(c.year % 100);
      case 0x11:
        return Math.floor(clamp(num(this.lastCtx?.props.tempC, 25), -40, 85)) & 0xff;
      case 0x12: {
        const t = clamp(num(this.lastCtx?.props.tempC, 25), -40, 85);
        return (Math.floor((t - Math.floor(t)) * 4) & 3) << 6;
      }
      default:
        return reg < this.regs.length ? this.regs[reg]! : 0;
    }
  }

  protected writeReg(reg: number, value: number): void {
    const c = this.clk;
    switch (reg) {
      case 0x00:
        c.sec = Math.min(59, unbcd(value & 0x7f));
        this.anchor = this.now; // writing seconds resets the countdown chain
        return;
      case 0x01:
        c.min = Math.min(59, unbcd(value & 0x7f));
        return;
      case 0x02:
        this.hour12 = (value & 0x40) !== 0;
        c.hour = this.hour12 ? (unbcd(value & 0x1f) % 12) + (value & 0x20 ? 12 : 0) : Math.min(23, unbcd(value & 0x3f));
        return;
      case 0x03:
        this.dow = Math.max(1, value & 0x07);
        return;
      case 0x04:
        c.date = Math.max(1, Math.min(31, unbcd(value & 0x3f)));
        return;
      case 0x05:
        c.month = Math.max(1, Math.min(12, unbcd(value & 0x1f)));
        return;
      case 0x06:
        c.year = Math.min(99, unbcd(value));
        return;
      // Note: setting the time does NOT clear the oscillator-stop flag (status.OSF); firmware must clear it.
      case 0x0e:
        this.regs[0x0e] = value & ~0x20; // CONV: the temperature conversion completes at once
        return;
      case 0x0f:
        // OSF / A2F / A1F can only be cleared (write 0); EN32kHz is writable; BSY is read-only
        this.regs[0x0f] = (this.regs[0x0f]! & value & 0x83) | (this.regs[0x0f]! & 0x74) | (value & 0x08);
        return;
      default:
        if (reg < this.regs.length && reg !== 0x11 && reg !== 0x12) this.regs[reg] = value;
    }
  }
}

// ===================================================================================================
// AT24Cxx serial EEPROM family
// ===================================================================================================
export interface EepromSpec {
  sizeBytes: number;
  addrBytes: 1 | 2;
  pageSize: number;
  /** internal write time in seconds (default 5 ms; 0 for FRAM) */
  writeSec?: number;
}

export class At24Device extends I2cDevice {
  private readonly mem: Uint8Array;
  private ptr = 0;
  private busyUntil = 0;
  private wrote = false;
  private addrBytesSeen = 0;
  private pageStart = 0;
  private preloaded = false;
  private wpHigh = false;

  constructor(private readonly spec: EepromSpec) {
    super();
    this.mem = new Uint8Array(spec.sizeBytes).fill(0xff);
  }

  protected address(ctx: ProtocolContext): number {
    this.wpHigh = ctx.high('wp');
    return (
      0x50 |
      ((ctx.high('a2') ? 1 : 0) << 2) |
      ((ctx.high('a1') ? 1 : 0) << 1) |
      (ctx.high('a0') ? 1 : 0)
    );
  }

  protected powerOn(ctx: ProtocolContext): void {
    this.busyUntil = 0;
    if (!this.preloaded) {
      this.preloaded = true;
      const text = typeof ctx.props.preloadText === 'string' ? ctx.props.preloadText : '';
      for (let i = 0; i < text.length && i < this.mem.length; i++) this.mem[i] = text.charCodeAt(i) & 0xff;
    }
    // powerOff() keeps `mem`: the EEPROM is non-volatile
  }

  /** During the internal write cycle the part does not ACK its address (ACK polling) */
  protected override matchAddress(a: number): boolean {
    return a === this.curAddr && this.now >= this.busyUntil;
  }

  protected override i2cAddressed(read: boolean): void {
    if (!read) {
      this.addrBytesSeen = 0;
      this.wrote = false;
    }
  }

  protected i2cWrite(byte: number, _index: number): boolean {
    if (this.addrBytesSeen < this.spec.addrBytes) {
      if (this.spec.addrBytes === 2) {
        if (this.addrBytesSeen === 0) this.ptr = (this.ptr & 0x00ff) | ((byte & 0xff) << 8);
        else this.ptr = (this.ptr & 0xff00) | (byte & 0xff);
      } else {
        this.ptr = byte & 0xff;
      }
      this.addrBytesSeen++;
      if (this.addrBytesSeen === this.spec.addrBytes) {
        this.ptr %= this.spec.sizeBytes;
        this.pageStart = this.ptr - (this.ptr % this.spec.pageSize);
      }
      return true;
    }
    if (this.wpHigh) return false; // write-protected: data bytes are NACKed
    this.mem[this.ptr] = byte;
    this.wrote = true;
    // page write: the pointer wraps inside the current page
    const next = this.ptr + 1;
    this.ptr = next >= this.pageStart + this.spec.pageSize ? this.pageStart : next;
    return true;
  }

  protected i2cRead(): number {
    const v = this.mem[this.ptr % this.spec.sizeBytes]!;
    this.ptr = (this.ptr + 1) % this.spec.sizeBytes;
    return v;
  }

  protected override i2cStop(): void {
    if (this.wrote) {
      this.busyUntil = this.now + (this.spec.writeSec ?? 0.005); // tWR = 5 ms
      this.wrote = false;
    }
  }

  /** Test/telemetry helper */
  peek(addr: number): number {
    return this.mem[addr % this.mem.length]!;
  }
}

// ===================================================================================================
// PCF8574 / PCF8574A 8-bit quasi-bidirectional I/O expander
// ===================================================================================================
const P_PINS = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'] as const;

export class Pcf8574Device extends I2cDevice {
  override readonly busPins: readonly string[] = ['sda', 'int', ...P_PINS];
  override readonly pullupPins: readonly string[] = ['sda', 'int'];
  override readonly intrinsicPullupPins: readonly string[] = [...P_PINS];
  private latch = 0xff;
  private lastRead = 0xff;
  private intActive = false;
  private lastCtx: ProtocolContext | null = null;

  constructor(private readonly baseAddr: 0x20 | 0x38) {
    super();
  }

  protected address(ctx: ProtocolContext): number {
    return (
      this.baseAddr |
      ((ctx.high('a2') ? 1 : 0) << 2) |
      ((ctx.high('a1') ? 1 : 0) << 1) |
      (ctx.high('a0') ? 1 : 0)
    );
  }

  protected powerOn(): void {
    this.latch = 0xff;
    this.lastRead = 0xff;
    this.intActive = false;
  }

  private pinLevels(ctx: ProtocolContext): number {
    let v = 0;
    for (let i = 0; i < 8; i++) {
      const outLow = ((this.latch >> i) & 1) === 0;
      const level = outLow ? false : ctx.high(P_PINS[i]!);
      if (level) v |= 1 << i;
    }
    return v;
  }

  protected override tick(ctx: ProtocolContext): void {
    this.lastCtx = ctx;
    // INT goes low when an input pin changes from its last-read state
    const inputsNow = this.pinLevels(ctx);
    const inMask = this.latch; // only pins released (1) are inputs
    if (((inputsNow ^ this.lastRead) & inMask) !== 0) this.intActive = true;
  }

  protected i2cWrite(byte: number): boolean {
    this.latch = byte & 0xff;
    this.intActive = false;
    return true;
  }

  protected i2cRead(): number {
    const v = this.lastCtx ? this.pinLevels(this.lastCtx) : this.latch;
    this.lastRead = v;
    this.intActive = false;
    return v;
  }

  protected override run(ctx: ProtocolContext): Record<string, LogicValue> {
    const out = super.run(ctx);
    for (let i = 0; i < 8; i++) {
      out[P_PINS[i]!] = ((this.latch >> i) & 1) === 0 ? '0' : 'Z';
    }
    out.int = this.intActive ? '0' : 'Z';
    return out;
  }
}

// ===================================================================================================
// BH1750 ambient light sensor
// ===================================================================================================
export class Bh1750Device extends I2cDevice {
  private on = false;
  private mode = 0x10;
  private continuous = false;
  private mt = 69;
  private measEnd = -1;
  private result = 0;
  private pendingResult = 0;
  private hiByte = true;
  private lastCtx: ProtocolContext | null = null;

  protected address(ctx: ProtocolContext): number {
    return ctx.high('addr') ? 0x5c : 0x23;
  }

  protected powerOn(): void {
    this.on = false;
    this.mt = 69;
    this.result = 0;
    this.measEnd = -1;
  }

  private startMeasure(ctx: ProtocolContext): void {
    const h2 = this.mode === 0x11 || this.mode === 0x21;
    const lowRes = this.mode === 0x13 || this.mode === 0x23;
    const lux = Math.max(0, num(ctx.props.lux, 120));
    // raw counts = lux × 1.2 × (MT/69); H-res2 doubles the resolution
    const counts = lux * 1.2 * (this.mt / 69) * (h2 ? 2 : 1);
    this.pendingResult = Math.round(clamp(counts, 0, 65535));
    const base = lowRes ? 0.024 : 0.18;
    this.measEnd = ctx.t + base * (this.mt / 69);
  }

  protected override tick(ctx: ProtocolContext): void {
    this.lastCtx = ctx;
    if (this.measEnd >= 0 && ctx.t >= this.measEnd) {
      this.result = this.pendingResult;
      if (this.continuous && this.on) this.startMeasure(ctx);
      else {
        this.measEnd = -1;
        this.on = false; // one-time modes power down afterwards
      }
    }
  }

  protected i2cWrite(byte: number): boolean {
    const ctx = this.lastCtx;
    if (byte === 0x00) {
      this.on = false;
      this.measEnd = -1;
    } else if (byte === 0x01) {
      this.on = true;
    } else if (byte === 0x07) {
      this.result = 0; // reset data register (only valid while powered)
    } else if ((byte & 0xe0) === 0x40) {
      this.mt = (this.mt & 0x1f) | ((byte & 0x07) << 5);
    } else if ((byte & 0xe0) === 0x60) {
      this.mt = (this.mt & 0xe0) | (byte & 0x1f);
      this.mt = Math.max(31, Math.min(254, this.mt));
    } else if ([0x10, 0x11, 0x13, 0x20, 0x21, 0x23].includes(byte)) {
      this.mode = byte;
      this.continuous = byte < 0x20;
      this.on = true;
      if (ctx) this.startMeasure(ctx);
    } else {
      return false;
    }
    return true;
  }

  protected override i2cStart(): void {
    this.hiByte = true;
  }

  protected i2cRead(): number {
    const v = this.hiByte ? this.result >> 8 : this.result & 0xff;
    this.hiByte = !this.hiByte;
    return v;
  }
}

// ===================================================================================================
// LM75A digital temperature sensor with O.S. comparator output
// ===================================================================================================
export class Lm75Device extends I2cDevice {
  override readonly busPins: readonly string[] = ['sda', 'os'];
  override readonly pullupPins: readonly string[] = ['sda', 'os'];
  private ptr = 0;
  private config = 0;
  private thyst = 75;
  private tos = 80;
  private osLatched = false;
  /** interrupt mode: after an over-temperature event the next one is the fall below THYST, and vice versa */
  private waitLow = false;
  private tempC = 25;
  private rdIdx = 0;
  private wrBuf: number[] = [];

  protected address(ctx: ProtocolContext): number {
    return (
      0x48 |
      ((ctx.high('a2') ? 1 : 0) << 2) |
      ((ctx.high('a1') ? 1 : 0) << 1) |
      (ctx.high('a0') ? 1 : 0)
    );
  }

  protected powerOn(): void {
    this.ptr = 0;
    this.config = 0;
    this.thyst = 75;
    this.tos = 80;
    this.osLatched = false;
    this.waitLow = false;
  }

  private shutdown(): boolean {
    return (this.config & 1) === 1;
  }

  protected override tick(ctx: ProtocolContext): void {
    if (this.shutdown()) return;
    this.tempC = clamp(num(ctx.props.tempC, 25), -55, 125);
    const interrupt = (this.config & 2) !== 0;
    if (!interrupt) {
      if (this.tempC > this.tos) this.osLatched = true;
      else if (this.tempC < this.thyst) this.osLatched = false;
    } else if (this.waitLow ? this.tempC < this.thyst : this.tempC > this.tos) {
      this.osLatched = true;
      this.waitLow = !this.waitLow;
    }
  }

  private reg16(reg: number): number {
    switch (reg) {
      case 0:
        return (Math.round(this.tempC / 0.125) << 5) & 0xffff;
      case 2:
        return (Math.round(this.thyst * 2) << 7) & 0xffff;
      case 3:
        return (Math.round(this.tos * 2) << 7) & 0xffff;
      default:
        return 0;
    }
  }

  protected override i2cStart(): void {
    this.rdIdx = 0;
    this.wrBuf = [];
  }

  protected i2cWrite(byte: number, index: number): boolean {
    if (index === 0) {
      this.ptr = byte & 3;
      this.wrBuf = [];
      return true;
    }
    this.wrBuf.push(byte);
    if (this.ptr === 1) {
      this.config = byte & 0x1f;
    } else if ((this.ptr === 2 || this.ptr === 3) && this.wrBuf.length === 2) {
      const raw = (((this.wrBuf[0]! << 8) | this.wrBuf[1]!) >> 7) & 0x1ff;
      const signed = raw & 0x100 ? raw - 0x200 : raw;
      if (this.ptr === 2) this.thyst = signed / 2;
      else this.tos = signed / 2;
      this.wrBuf = [];
    }
    return true;
  }

  protected i2cRead(): number {
    if ((this.config & 2) !== 0) this.osLatched = false; // interrupt mode: any register read releases O.S.
    if (this.ptr === 1) return this.config;
    const v = this.reg16(this.ptr);
    const b = this.rdIdx++ % 2 === 0 ? v >> 8 : v & 0xff;
    return b & 0xff;
  }

  protected override run(ctx: ProtocolContext): Record<string, LogicValue> {
    const out = super.run(ctx);
    const activeHigh = (this.config & 4) !== 0;
    // O.S. is open-drain: active-low drives 0 when asserted; active-high releases when asserted
    out.os = this.osLatched ? (activeHigh ? 'Z' : '0') : activeHigh ? '0' : 'Z';
    return out;
  }
}

// ===================================================================================================
// ADS1115 16-bit ADC (reads real analog nodes)
// ===================================================================================================
const ADS_FSR = [6.144, 4.096, 2.048, 1.024, 0.512, 0.256, 0.256, 0.256];
const ADS_DR = [8, 16, 32, 64, 128, 250, 475, 860];

export class Ads1115Device extends I2cDevice {
  private ptr = 0;
  private config = 0x8583;
  private conv = 0;
  private lo = 0x8000;
  private hi = 0x7fff;
  private converting = false;
  private convEnd = 0;
  private lastCtx: ProtocolContext | null = null;
  private rd = 0;
  private wr: number[] = [];

  protected address(ctx: ProtocolContext): number {
    const vdd = Math.max(0.5, ctx.supply);
    const vAddr = ctx.volts('addr') - ctx.volts('gnd');
    return vAddr > 0.7 * vdd ? 0x49 : 0x48;
  }

  protected powerOn(): void {
    this.ptr = 0;
    this.config = 0x8583;
    this.conv = 0;
    this.lo = 0x8000;
    this.hi = 0x7fff;
    this.converting = false;
  }

  private sample(ctx: ProtocolContext): number {
    const mux = (this.config >> 12) & 7;
    const g = ctx.volts('gnd');
    const a = (n: number) => ctx.volts(`a${n}`);
    let v: number;
    switch (mux) {
      case 0: v = a(0) - a(1); break;
      case 1: v = a(0) - a(3); break;
      case 2: v = a(1) - a(3); break;
      case 3: v = a(2) - a(3); break;
      default: v = a(mux - 4) - g; break;
    }
    const fsr = ADS_FSR[(this.config >> 9) & 7]!;
    const lsb = fsr / 32768;
    return Math.round(clamp(v / lsb, -32768, 32767));
  }

  protected override tick(ctx: ProtocolContext): void {
    this.lastCtx = ctx;
    const continuous = (this.config & 0x0100) === 0;
    const period = 1 / ADS_DR[(this.config >> 5) & 7]!;
    if (this.converting && ctx.t >= this.convEnd) {
      this.conv = this.sample(ctx) & 0xffff;
      if (continuous) {
        this.convEnd = ctx.t + period;
      } else {
        this.converting = false;
        this.config |= 0x8000; // OS = 1: conversion complete
      }
    }
    if (continuous && !this.converting) {
      this.converting = true;
      this.convEnd = ctx.t + period;
    }
  }

  protected override i2cStart(): void {
    this.rd = 0;
    this.wr = [];
  }

  protected i2cWrite(byte: number, index: number): boolean {
    if (index === 0) {
      this.ptr = byte & 3;
      this.wr = [];
      return true;
    }
    this.wr.push(byte);
    if (this.wr.length === 2) {
      const v = (this.wr[0]! << 8) | this.wr[1]!;
      this.wr = [];
      if (this.ptr === 1) {
        const startSingle = (v & 0x8000) !== 0 && (v & 0x0100) !== 0;
        this.config = v & 0x7fff;
        if (this.config & 0x0100) {
          // single-shot mode
          if (startSingle && this.lastCtx) {
            this.converting = true;
            this.convEnd = this.lastCtx.t + 1 / ADS_DR[(this.config >> 5) & 7]!;
            this.config &= ~0x8000; // OS reads 0 while converting
          } else {
            this.config |= 0x8000;
          }
        } else {
          this.converting = false;
        }
      } else if (this.ptr === 2) this.lo = v;
      else if (this.ptr === 3) this.hi = v;
    }
    return true;
  }

  protected i2cRead(): number {
    const v = this.ptr === 0 ? this.conv : this.ptr === 1 ? this.config : this.ptr === 2 ? this.lo : this.hi;
    const b = this.rd++ % 2 === 0 ? v >> 8 : v & 0xff;
    return b & 0xff;
  }
}

// ===================================================================================================
// INA219 high-side power monitor (reads real analog nodes)
// ===================================================================================================
export class Ina219Device extends I2cDevice {
  private config = 0x399f;
  private cal = 0;
  private lastCtx: ProtocolContext | null = null;
  private rdHi = true;
  private regPtr = 0;
  private wrHi = -1;

  protected address(ctx: ProtocolContext): number {
    return 0x40 | ((ctx.high('a1') ? 1 : 0) << 2) | (ctx.high('a0') ? 1 : 0);
  }

  protected powerOn(): void {
    this.config = 0x399f;
    this.cal = 0;
  }

  protected override tick(ctx: ProtocolContext): void {
    this.lastCtx = ctx;
  }

  private shuntReg(): number {
    const ctx = this.lastCtx;
    if (!ctx) return 0;
    const pg = (this.config >> 11) & 3;
    const rangeMv = [40, 80, 160, 320][pg]!;
    const vShunt = ctx.volts('vinp') - ctx.volts('vinn');
    const lim = (rangeMv / 1000) / 10e-6;
    return Math.round(clamp(vShunt / 10e-6, -lim, lim));
  }

  private busRaw(): number {
    const ctx = this.lastCtx;
    if (!ctx) return 0;
    const fsr = (this.config & 0x2000) !== 0 ? 32 : 16;
    const vBus = clamp(ctx.volts('vinn') - ctx.volts('gnd'), 0, fsr);
    return Math.round(vBus / 0.004);
  }

  private currentReg(): number {
    return this.cal === 0 ? 0 : Math.trunc((this.shuntReg() * this.cal) / 4096);
  }

  private reg(reg: number): number {
    switch (reg) {
      case 0:
        return this.config;
      case 1:
        return this.shuntReg() & 0xffff;
      case 2:
        return ((this.busRaw() << 3) | 0x2) & 0xffff; // CNVR set (conversion ready), OVF 0
      case 3:
        return this.cal === 0 ? 0 : Math.trunc((this.currentReg() * this.busRaw()) / 5000) & 0xffff;
      case 4:
        return this.currentReg() & 0xffff;
      case 5:
        return this.cal;
      default:
        return 0;
    }
  }

  // INA219 registers are 16-bit big-endian: the pointer selects a register, reads stream MSB then LSB
  protected i2cWrite(byte: number, index: number): boolean {
    if (index === 0) {
      this.regPtr = byte & 0x7;
      this.wrHi = -1;
      return true;
    }
    if (this.wrHi < 0) {
      this.wrHi = byte;
    } else {
      const v = (this.wrHi << 8) | byte;
      this.wrHi = -1;
      if (this.regPtr === 0) {
        if (v & 0x8000) {
          this.config = 0x399f;
          this.cal = 0;
        } else this.config = v & 0x7fff;
      } else if (this.regPtr === 5) this.cal = v & 0xfffe;
    }
    return true;
  }

  protected override i2cStart(): void {
    this.rdHi = true;
    this.wrHi = -1;
  }

  protected i2cRead(): number {
    const v = this.reg(this.regPtr);
    const b = this.rdHi ? v >> 8 : v & 0xff;
    this.rdHi = !this.rdHi;
    return b & 0xff;
  }
}

// ===================================================================================================
// MCP4725 12-bit DAC with EEPROM (drives a real analog output via the analog stamp)
// ===================================================================================================
export class Mcp4725Device extends I2cDevice {
  private dac = 0x800;
  private pd = 0;
  private eeprom = 0x800;
  private eePd = 0;
  private eeBusyUntil = 0;
  private buf: number[] = [];
  private cmd = -1;
  private rdIdx = 0;
  /** The internal EEPROM defaults to mid-scale and survives power cycles */
  private porSeen = false;

  protected address(ctx: ProtocolContext): number {
    return 0x60 | (ctx.high('a0') ? 1 : 0);
  }

  protected powerOn(): void {
    this.dac = this.eeprom;
    this.pd = this.eePd;
    this.porSeen = true;
  }

  protected override tick(ctx: ProtocolContext): void {
    // publish the DAC state for the analog output stage (read by the MCP4725 analog stamp)
    ctx.props._dacCode = this.dac;
    ctx.props._dacPd = this.pd;
  }

  protected override i2cStart(): void {
    this.buf = [];
    this.cmd = -1;
    this.rdIdx = 0;
  }

  protected i2cWrite(byte: number): boolean {
    this.buf.push(byte);
    if (this.cmd < 0) {
      const c = byte >> 5;
      this.cmd = c === 2 || c === 3 ? c : 0;
    }
    if (this.cmd === 0) {
      if (this.buf.length === 2) {
        // fast mode: [0 0 PD1 PD0 D11..D8][D7..D0]
        this.pd = (this.buf[0]! >> 4) & 3;
        this.dac = ((this.buf[0]! & 0x0f) << 8) | this.buf[1]!;
        this.buf = [];
        this.cmd = -1;
      }
    } else if (this.buf.length === 3) {
      // [C2 C1 C0 x x PD1 PD0 x][D11..D4][D3..D0 x x x x]
      this.pd = (this.buf[0]! >> 1) & 3;
      this.dac = (this.buf[1]! << 4) | (this.buf[2]! >> 4);
      if (this.cmd === 3) {
        this.eeprom = this.dac;
        this.eePd = this.pd;
        this.eeBusyUntil = this.now + 0.025; // EEPROM write ≈ 25–50 ms
      }
      this.buf = [];
      this.cmd = -1;
    }
    return true;
  }

  protected i2cRead(): number {
    const ready = this.now >= this.eeBusyUntil ? 0x80 : 0;
    const status = ready | (this.porSeen ? 0x40 : 0) | (this.pd << 1);
    const seq = [
      status,
      (this.dac >> 4) & 0xff,
      (this.dac & 0x0f) << 4,
      (this.eePd << 5) | ((this.eeprom >> 8) & 0x0f),
      this.eeprom & 0xff,
    ];
    return seq[this.rdIdx++ % 5]!;
  }
}
