import type { LogicValue } from '../types.ts';
import { I2cDevice, I2cRegisterDevice } from '../protocol/devices/i2cBase.ts';
import { bcd, clamp, num, unbcd, type ProtocolContext } from '../protocol/types.ts';

/** Extra I2C modules: ADXL345, DS1307, AHT20, MLX90614, PCA9685, TCS34725. */

const le16 = (v: number, high: boolean) => ((Math.round(v) & 0xffff) >> (high ? 8 : 0)) & 0xff;

export class Adxl345Device extends I2cRegisterDevice {
  private regs = new Map<number, number>();
  private ctx: ProtocolContext | null = null;
  protected address(ctx: ProtocolContext): number {
    this.ctx = ctx;
    return ctx.props.sdoHigh ? 0x1d : 0x53;
  }
  protected powerOn(): void {
    this.regs = new Map([[0x2c, 0x0a]]);
  }
  protected readReg(reg: number): number {
    if (reg === 0x00) return 0xe5;
    if (reg >= 0x32 && reg <= 0x37) {
      if (!((this.regs.get(0x2d) ?? 0) & 0x08)) return 0; // standby
      const fmt = this.regs.get(0x31) ?? 0;
      const range = fmt & 3;
      const fullRes = Boolean(fmt & 8);
      const lsb = fullRes ? 256 : 256 >> range;
      const max = fullRes ? (512 << range) - 1 : 511;
      const axis = ['accelX', 'accelY', 'accelZ'][(reg - 0x32) >> 1]!;
      const g = num(this.ctx?.props[axis], axis === 'accelZ' ? 1 : 0);
      return le16(clamp(Math.round(g * lsb), -max - 1, max), Boolean((reg - 0x32) & 1));
    }
    if (reg === 0x30) return 0x80; // DATA_READY
    return this.regs.get(reg) ?? 0;
  }
  protected writeReg(reg: number, value: number): void {
    this.regs.set(reg, value);
  }
}

export class Ds1307Device extends I2cRegisterDevice {
  private ram = new Uint8Array(56);
  private control = 0;
  private baseMs: number | null = null;
  private baseT = 0;
  private halted = false;
  private startMs = Date.UTC(2025, 0, 1);
  /** Time registers as written so far in this transfer, so a half-set date does not roll over */
  private written: number[] | null = null;

  protected override ptrMask = 0x3f;

  protected address(ctx: ProtocolContext): number {
    const s = Date.parse(String(ctx.props.rtcStart ?? ''));
    if (Number.isFinite(s)) this.startMs = s;
    return 0x68;
  }
  protected powerOn(): void {}
  protected override i2cAddressed(): void {
    this.written = null;
  }

  private timeMs(): number {
    // the backup cell keeps the clock running through power cycles
    if (this.baseMs === null) return this.startMs + this.now * 1000;
    return this.halted ? this.baseMs : this.baseMs + (this.now - this.baseT) * 1000;
  }
  private fields(): number[] {
    const d = new Date(this.timeMs());
    return [d.getUTCSeconds(), d.getUTCMinutes(), d.getUTCHours(), d.getUTCDay() + 1, d.getUTCDate(), d.getUTCMonth() + 1, d.getUTCFullYear() % 100];
  }
  protected readReg(reg: number): number {
    if (reg < 7) return bcd(this.fields()[reg]!) | (reg === 0 && this.halted ? 0x80 : 0);
    if (reg === 7) return this.control;
    return this.ram[reg - 8] ?? 0;
  }
  protected writeReg(reg: number, value: number): void {
    if (reg === 7) this.control = value & 0x93;
    else if (reg > 7) this.ram[reg - 8] = value;
    else {
      const f = (this.written ??= this.fields()); // read before CH changes, or halting loses the elapsed time
      if (reg === 0) this.halted = Boolean(value & 0x80);
      f[reg] = unbcd(reg === 0 ? value & 0x7f : reg === 2 ? value & 0x3f : value);
      this.baseMs = Date.UTC(2000 + f[6]!, f[5]! - 1, f[4]!, f[2]!, f[1]!, f[0]!);
      this.baseT = this.now;
    }
  }
}

const crc8 = (bytes: number[], poly: number, init: number): number =>
  bytes.reduce((crc, b) => {
    let c = crc ^ b;
    for (let i = 0; i < 8; i++) c = (c & 0x80 ? (c << 1) ^ poly : c << 1) & 0xff;
    return c;
  }, init);

export class Aht20Device extends I2cDevice {
  private cmd: number[] = [];
  private frame: number[] = [];
  private idx = 0;
  private busyUntil = 0;
  private humidity = 45;
  private temp = 25;
  private raw = [0, 0, 0, 0, 0];

  protected address(ctx: ProtocolContext): number {
    this.humidity = clamp(num(ctx.props.humidityPct, 45), 0, 100);
    this.temp = clamp(num(ctx.props.tempC, 25), -40, 85);
    return 0x38;
  }
  protected powerOn(): void {
    this.raw = [0, 0, 0, 0, 0];
    this.busyUntil = 0;
  }
  private status(): number {
    return 0x18 | (this.now < this.busyUntil ? 0x80 : 0);
  }
  protected override i2cAddressed(read: boolean): void {
    this.idx = 0;
    this.cmd = [];
    if (read) {
      const body = [this.status(), ...this.raw];
      this.frame = [...body, crc8(body, 0x31, 0xff)];
    }
  }
  protected i2cWrite(byte: number): boolean {
    this.cmd.push(byte);
    if (this.cmd[0] === 0xac && this.cmd.length === 3) {
      this.busyUntil = this.now + 0.08;
      const h = Math.min(0xfffff, Math.round((this.humidity / 100) * 0x100000));
      const t = Math.round(((this.temp + 50) / 200) * 0x100000);
      this.raw = [h >> 12, (h >> 4) & 0xff, ((h & 0xf) << 4) | (t >> 16), (t >> 8) & 0xff, t & 0xff];
    }
    return true;
  }
  protected i2cRead(): number {
    return this.frame[this.idx++] ?? 0xff;
  }
}

export class Mlx90614Device extends I2cDevice {
  private cmd = 0;
  private idx = 0;
  private ambient = 25;
  private object = 36.5;

  protected address(ctx: ProtocolContext): number {
    this.ambient = clamp(num(ctx.props.tempC, 25), -40, 125);
    this.object = clamp(num(ctx.props.objectTempC, 36.5), -70, 380);
    return 0x5a;
  }
  protected powerOn(): void {}
  protected i2cWrite(byte: number, index: number): boolean {
    if (index === 0) this.cmd = byte;
    return true;
  }
  protected override i2cAddressed(): void {
    this.idx = 0;
  }
  protected i2cRead(): number {
    const t = this.cmd === 0x06 ? this.ambient : this.object;
    const raw = Math.round((t + 273.15) * 50);
    const bytes = [raw & 0xff, (raw >> 8) & 0xff];
    const pec = crc8([0xb4, this.cmd, 0xb5, ...bytes], 0x07, 0);
    return [...bytes, pec][this.idx++] ?? 0xff;
  }
}

export class Pca9685Device extends I2cDevice {
  override readonly busPins: readonly string[] = ['sda', ...Array.from({ length: 16 }, (_, i) => `pwm${i}`)];
  private regs = new Uint8Array(256);
  private ptr = 0;

  protected address(ctx: ProtocolContext): number {
    let a = 0x40;
    for (let i = 0; i < 6; i++) if (ctx.props[`a${i}`] === true) a |= 1 << i;
    return a;
  }
  protected powerOn(): void {
    this.regs = new Uint8Array(256);
    this.regs[0x00] = 0x11; // SLEEP, ALLCALL
    this.regs[0x01] = 0x04;
    this.regs[0xfe] = 0x1e; // 200 Hz
    for (let i = 0; i < 16; i++) this.regs[0x09 + i * 4] = 0x10; // full off
  }
  private advance(): void {
    if (this.regs[0x00]! & 0x20) this.ptr = (this.ptr + 1) & 0xff;
  }
  protected i2cWrite(byte: number, index: number): boolean {
    if (index === 0) {
      this.ptr = byte;
      return true;
    }
    if (this.ptr === 0xfe) {
      if (this.regs[0x00]! & 0x10) this.regs[0xfe] = Math.max(3, byte);
    } else if (this.ptr >= 0xfa && this.ptr <= 0xfd) {
      for (let i = 0; i < 16; i++) this.regs[0x06 + i * 4 + (this.ptr - 0xfa)] = byte;
    } else this.regs[this.ptr] = byte;
    this.advance();
    return true;
  }
  protected i2cRead(): number {
    const v = this.regs[this.ptr]!;
    this.advance();
    return v;
  }
  protected override run(ctx: ProtocolContext): Record<string, LogicValue> {
    const out = super.run(ctx);
    const asleep = Boolean(this.regs[0x00]! & 0x10);
    const period = (4096 * (this.regs[0xfe]! + 1)) / 25e6;
    const phase = Math.floor(((ctx.t / period) % 1) * 4096);
    for (let i = 0; i < 16; i++) {
      const base = 0x06 + i * 4;
      const onH = this.regs[base + 1]!;
      const offH = this.regs[base + 3]!;
      const on = this.regs[base]! | ((onH & 0x0f) << 8);
      const off = this.regs[base + 2]! | ((offH & 0x0f) << 8);
      let level = on <= off ? phase >= on && phase < off : phase >= on || phase < off;
      if (onH & 0x10) level = true;
      if (offH & 0x10) level = false;
      out[`pwm${i}`] = level && !asleep ? '1' : '0';
    }
    return out;
  }
}

export class Tcs34725Device extends I2cDevice {
  private regs = new Uint8Array(32);
  private ptr = 0;
  private autoInc = false;
  private light = { r: 128, g: 128, b: 128 };

  protected address(ctx: ProtocolContext): number {
    this.light = {
      r: clamp(num(ctx.props.red, 128), 0, 255),
      g: clamp(num(ctx.props.green, 128), 0, 255),
      b: clamp(num(ctx.props.blue, 128), 0, 255),
    };
    return 0x29;
  }
  protected powerOn(): void {
    this.regs = new Uint8Array(32);
    this.regs[0x01] = 0xff;
  }
  private read(reg: number): number {
    if (reg === 0x12) return 0x44;
    const enabled = (this.regs[0x00]! & 3) === 3;
    if (reg === 0x13) return enabled ? 0x01 : 0;
    if (reg >= 0x14 && reg <= 0x1b) {
      if (!enabled) return 0;
      const cycles = 256 - this.regs[0x01]!;
      const gain = [1, 4, 16, 60][this.regs[0x0f]! & 3]!;
      const max = Math.min(65535, cycles * 1024);
      const scale = (cycles * gain) / 4;
      const { r, g, b } = this.light;
      const ch = [r + g + b, r, g, b][(reg - 0x14) >> 1]!;
      return le16(Math.min(max, ch * scale), Boolean((reg - 0x14) & 1));
    }
    return this.regs[reg] ?? 0;
  }
  protected i2cWrite(byte: number, index: number): boolean {
    if (index === 0 && byte & 0x80) {
      this.ptr = byte & 0x1f;
      this.autoInc = (byte & 0x60) === 0x20;
      return true;
    }
    this.regs[this.ptr] = byte;
    if (this.autoInc) this.ptr = (this.ptr + 1) & 0x1f;
    return true;
  }
  protected i2cRead(): number {
    const v = this.read(this.ptr);
    if (this.autoInc) this.ptr = (this.ptr + 1) & 0x1f;
    return v;
  }
}
