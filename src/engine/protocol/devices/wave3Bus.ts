import type { LogicValue } from '../../types.ts';
import { SpiTarget, type SpiHandler } from '../spiTarget.ts';
import { clamp, num, ProtocolDeviceBase, type ProtocolContext, type ProtocolDevice } from '../types.ts';
import { I2cDevice, I2cRegisterDevice } from './i2cBase.ts';

const addrBits = (ctx: ProtocolContext, pins: string[]) => pins.reduce((v, p, i) => v | (ctx.high(p) ? 1 << i : 0), 0);

// ===================================================================================================
// SPI memories: W25Q NOR flash, 25LC EEPROM, 23LC SRAM, FM25 FRAM
// ===================================================================================================
export interface SpiMemorySpec {
  kind: 'flash' | 'eeprom' | 'sram' | 'fram';
  size: number;
  addrBytes: 1 | 2 | 3;
  page: number;
  /** JEDEC capacity code (flash only) */
  capacityId?: number;
}

const SECTOR = 4096;

export class SpiMemoryDevice extends ProtocolDeviceBase implements SpiHandler {
  readonly busPins: readonly string[] = ['so'];
  private readonly target = new SpiTarget(this, 0, 0);
  /** sparse storage: untouched sectors read as erased */
  private sectors = new Map<number, Uint8Array>();
  private wel = false;
  private busyUntil = 0;
  private statusBits = 0;
  private asleep = false;
  // frame state
  private cmd = -1;
  private inByte = 0;
  private inBits = 0;
  private outByte = 0;
  private outBits = 0;
  private nBytes = 0;
  private addr = 0;
  private queue: number[] = [];
  private pending: Array<[number, number]> = [];

  constructor(private readonly spec: SpiMemorySpec) {
    super();
    this.minSupply = 1.65;
  }

  peek(a: number): number {
    return this.sectors.get(Math.floor(a / SECTOR))?.[a % SECTOR] ?? (this.spec.kind === 'sram' ? 0 : 0xff);
  }
  private poke(a: number, v: number): void {
    const key = Math.floor(a / SECTOR);
    let s = this.sectors.get(key);
    if (!s) this.sectors.set(key, (s = new Uint8Array(SECTOR).fill(this.spec.kind === 'sram' ? 0 : 0xff)));
    s[a % SECTOR] = v;
  }

  protected powerOn(ctx: ProtocolContext): void {
    this.target.reset();
    this.wel = false;
    this.busyUntil = 0;
    this.asleep = false;
    this.applyPreload(ctx);
  }

  /** Preload settings the stored contents were built from; a change in the inspector rebuilds the contents */
  private preloadSig: string | null = null;

  private applyPreload(ctx: ProtocolContext): void {
    if (this.spec.kind === 'sram') return;
    const sig = [ctx.props.preloadAddress, ctx.props.preloadHex, ctx.props.preloadText].map((v) => String(v ?? '')).join('\u0000');
    if (sig === this.preloadSig) return;
    // First power-up with nothing to load leaves the (possibly firmware-written) contents alone
    const firstTime = this.preloadSig === null;
    this.preloadSig = sig;
    if (firstTime && sig === ['0', '', ''].join('\u0000')) return;
    if (!firstTime) this.sectors.clear();
    // Hex address (with or without 0x), then raw bytes from `preloadHex` and ASCII text from `preloadText`.
    const rawAddr = String(ctx.props.preloadAddress ?? '0').trim().replace(/^0x/i, '');
    const parsed = /^[0-9a-f]+$/i.test(rawAddr) ? parseInt(rawAddr, 16) : 0;
    let at = Number.isFinite(parsed) ? parsed % this.spec.size : 0;
    const bytes: number[] = [];
    for (const tok of String(ctx.props.preloadHex ?? '').split(/[\s,]+/)) {
      if (/^(0x)?[0-9a-f]{1,2}$/i.test(tok)) bytes.push(parseInt(tok.replace(/^0x/i, ''), 16));
    }
    for (const ch of String(ctx.props.preloadText ?? '')) bytes.push(ch.charCodeAt(0) & 0xff);
    for (const b of bytes) {
      this.poke(at, b);
      at = (at + 1) % this.spec.size;
    }
  }
  protected override powerOff(): void {
    this.target.reset();
    if (this.spec.kind === 'sram') this.sectors.clear();
  }

  /** Clock edges seen by the SPI engine; frozen while /HOLD pauses the device. */
  private effSck = false;
  private resync = false;

  protected run(ctx: ProtocolContext): Record<string, LogicValue> {
    this.applyPreload(ctx);
    this.wpLow = !ctx.high('wp');
    const sck = ctx.high('sck');
    const held = !ctx.high('hold') && !ctx.high('cs');
    if (held) {
      this.resync = true;
    } else if (this.resync) {
      // after /HOLD is released, ignore clock changes made while paused until the line returns to its old level
      if (sck === this.effSck) this.resync = false;
    } else {
      this.effSck = sck;
    }
    const so = this.target.step(ctx.high('cs'), this.effSck, ctx.high('si'));
    return { so: held || so === null ? 'Z' : so ? '1' : '0' };
  }

  /** The /WP pin reads low (unwired reads high through the pull-up) */
  private wpLow = false;

  /** First protected byte range [from, to) from the status register block-protect bits, or null when none. */
  private protectedRange(): [number, number] | null {
    const { kind, size } = this.spec;
    const s = this.statusBits;
    if (kind === 'flash') {
      const bp = (s >> 2) & 7;
      if (bp === 0) return null;
      if (bp === 7) return [0, size];
      const top = (s & 0x20) === 0; // TB = 0 protects the top of the array
      const len = (s & 0x40) !== 0 ? 4096 << (Math.min(bp, 4) - 1) : (size / 64) * 2 ** (bp - 1);
      return top ? [size - len, size] : [0, len];
    }
    const bp = (s >> 2) & 3;
    if (bp === 0) return null;
    if (bp === 3) return [0, size];
    return [size - (bp === 1 ? size / 4 : size / 2), size];
  }
  private isProtected(a: number): boolean {
    const r = this.protectedRange();
    return r !== null && a >= r[0] && a < r[1];
  }

  begin(): void {
    this.cmd = -1;
    this.inByte = this.inBits = this.outBits = this.nBytes = this.addr = 0;
    this.outByte = 0;
    this.queue = [];
    this.pending = [];
  }

  sample(bit: number): void {
    this.inByte = ((this.inByte << 1) | bit) & 0xff;
    if (++this.inBits < 8) return;
    this.inBits = 0;
    this.byte(this.inByte);
  }

  nextBit(): number {
    if (this.outBits === 0) {
      this.outByte = this.reply();
      this.outBits = 8;
    }
    return (this.outByte >> --this.outBits) & 1;
  }

  private busy(): boolean {
    return this.now < this.busyUntil;
  }

  private byte(b: number): void {
    const flash = this.spec.kind === 'flash';
    if (this.cmd < 0) {
      // while writing only RDSR is accepted; in deep power-down only release
      if ((this.busy() && b !== 0x05) || (this.asleep && b !== 0xab)) {
        this.cmd = 0;
        return;
      }
      this.cmd = b;
      if (b === 0x06) this.wel = true;
      else if (b === 0x04) this.wel = false;
      else if (b === 0xb9 && flash) this.asleep = true;
      else if (b === 0xab && flash) this.asleep = false;
      else if (b === 0x9f && flash) this.queue = [0xef, 0x40, this.spec.capacityId!];
      return;
    }
    this.nBytes++;
    const { addrBytes, page, size, kind } = this.spec;
    if (this.cmd === 0x01 && this.nBytes === 1) {
      // hardware write protect: with SRP0 / WPEN set, a low /WP pin locks the status register
      const locked = kind !== 'sram' && this.wpLow && (this.statusBits & 0x80) !== 0;
      if (this.wel && !locked) this.statusBits = b & (flash ? 0xfc : 0x8c);
      return;
    }
    if (![0x02, 0x03, 0x0b, 0x20, 0x52, 0xd8, 0x90].includes(this.cmd)) return;
    if (this.nBytes <= addrBytes) {
      this.addr = this.addr * 256 + b;
      if (this.nBytes === addrBytes) this.addr %= size;
      return;
    }
    if (this.cmd === 0x02) {
      if (kind !== 'sram' && !this.wel) return;
      const offset = this.nBytes - addrBytes - 1;
      // paged parts wrap inside the page; SRAM / FRAM roll over the whole array
      const a = page > 0 ? this.addr - (this.addr % page) + ((this.addr + offset) % page) : (this.addr + offset) % size;
      this.pending.push([a, b]);
    }
  }

  private reply(): number {
    if (this.cmd === 0x05) return (this.busy() ? 1 : 0) | (this.wel ? 2 : 0) | this.statusBits;
    if (this.cmd === 0x9f) return this.queue.shift() ?? 0;
    const { addrBytes, size, capacityId } = this.spec;
    if (this.cmd === 0x90 && capacityId && this.nBytes >= 3) return (this.nBytes - 3) % 2 === 0 ? 0xef : capacityId - 1;
    const dummy = this.cmd === 0x0b ? 1 : 0;
    if ((this.cmd === 0x03 || this.cmd === 0x0b) && this.nBytes >= addrBytes + dummy) {
      const v = this.peek(this.addr);
      this.addr = (this.addr + 1) % size;
      return v;
    }
    return 0xff;
  }

  /** Program / erase operations start when CS/ rises */
  end(): void {
    const { kind, addrBytes } = this.spec;
    const flash = kind === 'flash';
    let seconds = 0;
    let wrote = false;
    if (this.cmd === 0x02 && this.pending.length > 0) {
      // NOR flash can only clear bits; EEPROM / FRAM / SRAM overwrite
      // bytes inside the block-protected area are silently not written (the command still "completes")
      for (const [a, v] of this.pending) {
        if (kind !== 'sram' && this.isProtected(a)) continue;
        this.poke(a, flash ? this.peek(a) & v : v);
      }
      seconds = flash ? 0.0007 : kind === 'eeprom' ? 0.005 : 0;
      wrote = true;
    } else if (flash && this.wel && this.nBytes >= addrBytes && [0x20, 0x52, 0xd8].includes(this.cmd)) {
      const span = this.cmd === 0x20 ? 1 : this.cmd === 0x52 ? 8 : 16;
      const first = Math.floor(this.addr / (span * SECTOR)) * span;
      const blocked = this.isProtected(first * SECTOR) || this.isProtected((first + span) * SECTOR - 1);
      if (!blocked) for (let i = 0; i < span; i++) this.sectors.delete(first + i);
      seconds = blocked ? 0 : this.cmd === 0x20 ? 0.045 : this.cmd === 0x52 ? 0.12 : 0.15;
      wrote = true;
    } else if (flash && this.wel && (this.cmd === 0xc7 || this.cmd === 0x60)) {
      // chip erase is refused while any block-protect bit is set
      const blocked = this.protectedRange() !== null;
      if (!blocked) this.sectors.clear();
      seconds = blocked ? 0 : 2;
      wrote = true;
    } else if (this.cmd === 0x01 && this.nBytes > 0 && this.wel) {
      seconds = kind === 'fram' ? 0 : 0.005;
      wrote = true;
    }
    if (wrote) {
      this.busyUntil = this.now + seconds;
      this.wel = false;
    }
  }
}

// ===================================================================================================
// MCP4921 12-bit SPI DAC
// ===================================================================================================
export class Mcp4921Device extends ProtocolDeviceBase {
  readonly busPins: readonly string[] = [];
  private word = 0;
  private bits = 0;
  private ctx: ProtocolContext | null = null;
  private readonly target = new SpiTarget(
    {
      begin: () => {
        this.word = this.bits = 0;
      },
      sample: (b) => {
        this.word = ((this.word << 1) | b) & 0xffff;
        this.bits++;
      },
      nextBit: () => 0,
      end: () => {
        if (this.bits !== 16 || !this.ctx || this.word & 0x8000) return; // channel B does not exist
        this.ctx.props._dacGain = this.word & 0x2000 ? 1 : 2;
        this.ctx.props._dacPd = this.word & 0x1000 ? 0 : 1;
        this.ctx.props._dacCode = this.word & 0x0fff;
      },
    },
    0,
    0,
  );

  protected powerOn(ctx: ProtocolContext): void {
    this.target.reset();
    ctx.props._dacCode = 0;
    ctx.props._dacPd = 1;
    ctx.props._dacGain = 1;
  }
  protected run(ctx: ProtocolContext): Record<string, LogicValue> {
    this.ctx = ctx;
    this.target.step(ctx.high('cs'), ctx.high('sck'), ctx.high('si'));
    return {};
  }
}

// ===================================================================================================
// HX711 24-bit bridge ADC (DOUT / PD_SCK)
// ===================================================================================================
export class Hx711Device extends ProtocolDeviceBase {
  readonly busPins: readonly string[] = ['dout'];
  private prevSck = false;
  private pulses = 0;
  private data = 0;
  private sample = 0;
  private ready = false;
  private nextReady = 0;
  private highSince = -1;
  private dout: 0 | 1 = 1;
  /** channel / gain of the next conversion */
  private mode: 'a128' | 'b32' | 'a64' = 'a128';

  constructor() {
    super();
    this.minSupply = 2.6;
  }

  protected powerOn(ctx: ProtocolContext): void {
    this.mode = 'a128';
    this.restart(ctx);
  }
  private period(ctx: ProtocolContext): number {
    return 1 / (num(ctx.props.rateHz, 10) >= 80 ? 80 : 10);
  }
  private restart(ctx: ProtocolContext): void {
    this.ready = false;
    this.pulses = 0;
    this.dout = 1;
    this.nextReady = ctx.t + this.period(ctx);
  }

  private convert(ctx: ProtocolContext): number {
    const [p, n, gain] = this.mode === 'b32' ? (['binp', 'binn', 32] as const) : (['inp', 'inn', this.mode === 'a64' ? 64 : 128] as const);
    // full scale is ±0.5 × AVDD / gain, AVDD being the excitation the part supplies on E+
    const fullScale = (0.5 * Math.max(0.1, ctx.supply - 0.1)) / gain;
    return clamp(Math.round(((ctx.volts(p) - ctx.volts(n)) / fullScale) * 0x800000), -0x800000, 0x7fffff) & 0xffffff;
  }

  protected run(ctx: ProtocolContext): Record<string, LogicValue> {
    const sck = ctx.high('sck');
    const rise = sck && !this.prevSck;
    this.prevSck = sck;
    if (sck) {
      if (this.highSince < 0) this.highSince = ctx.t;
      if (ctx.t - this.highSince > 60e-6 * num(ctx.props.timeScale, 10)) {
        // power-down; releasing SCK resets to channel A, gain 128
        this.mode = 'a128';
        this.restart(ctx);
        return { dout: '1' };
      }
    } else {
      this.highSince = -1;
    }
    if (rise && (this.ready || this.pulses > 0)) {
      if (this.pulses === 0) this.data = this.sample;
      this.pulses++;
      if (this.pulses <= 24) {
        this.dout = ((this.data >> (24 - this.pulses)) & 1) as 0 | 1;
      } else {
        this.dout = 1;
        this.mode = this.pulses === 26 ? 'b32' : this.pulses >= 27 ? 'a64' : 'a128';
      }
      this.ready = false;
      this.nextReady = ctx.t + this.period(ctx);
    } else if (ctx.t >= this.nextReady) {
      this.sample = this.convert(ctx);
      this.ready = true;
      this.pulses = 0;
      this.dout = 0;
      this.nextReady = ctx.t + this.period(ctx);
    }
    return { dout: this.dout ? '1' : '0' };
  }
}

// ===================================================================================================
// I2C parts
// ===================================================================================================
const GP = [...Array.from({ length: 8 }, (_, i) => `gpa${i}`), ...Array.from({ length: 8 }, (_, i) => `gpb${i}`)];

/** MCP23017, IOCON.BANK = 0 register layout (A/B interleaved) */
export class Mcp23017Device extends I2cRegisterDevice {
  override readonly busPins: readonly string[] = ['sda', ...GP];
  override readonly intrinsicPullupPins: string[] = [];
  private regs = new Uint8Array(0x16);
  private levels = 0;

  protected address(ctx: ProtocolContext): number {
    return 0x20 | addrBits(ctx, ['a0', 'a1', 'a2']);
  }
  protected powerOn(): void {
    this.regs.fill(0);
    this.regs[0] = this.regs[1] = 0xff;
  }
  protected override tick(ctx: ProtocolContext): void {
    if (!ctx.high('reset')) this.powerOn();
    this.levels = addrBits(ctx, GP);
  }
  protected readReg(reg: number): number {
    const port = reg & 1;
    const base = reg & ~1;
    if (base === 0x12) {
      const dir = this.regs[port]!;
      const pin = (this.levels >> (port * 8)) & 0xff;
      const value = (pin & dir) | (this.regs[0x14 + port]! & ~dir);
      return value ^ (this.regs[0x02 + port]! & dir);
    }
    return this.regs[reg] ?? 0;
  }
  protected writeReg(reg: number, value: number): void {
    // writing GPIO writes the output latch
    const target = (reg & ~1) === 0x12 ? 0x14 + (reg & 1) : reg;
    if (target < this.regs.length) this.regs[target] = value;
  }
  protected override run(ctx: ProtocolContext): Record<string, LogicValue> {
    const out = super.run(ctx);
    this.intrinsicPullupPins.length = 0;
    GP.forEach((pin, i) => {
      const port = i >> 3;
      const mask = 1 << (i & 7);
      const input = (this.regs[port]! & mask) !== 0;
      out[pin] = input ? 'Z' : this.regs[0x14 + port]! & mask ? '1' : '0';
      if (input && this.regs[0x0c + port]! & mask) this.intrinsicPullupPins.push(pin);
    });
    return out;
  }
}

export class Pcf8591Device extends I2cDevice {
  private control = 0;
  private channel = 0;
  private last = 0x80;
  private ctx: ProtocolContext | null = null;

  protected address(ctx: ProtocolContext): number {
    this.ctx = ctx;
    return 0x48 | addrBits(ctx, ['a0', 'a1', 'a2']);
  }
  protected powerOn(ctx: ProtocolContext): void {
    this.control = this.channel = 0;
    this.last = 0x80;
    ctx.props._dacCode = 0;
    ctx.props._dacPd = 1;
  }
  protected i2cWrite(byte: number, index: number): boolean {
    if (index === 0) {
      this.control = byte;
      this.channel = byte & 3;
      if (this.ctx) this.ctx.props._dacPd = byte & 0x40 ? 0 : 1;
    } else if (this.ctx) {
      this.ctx.props._dacCode = byte;
    }
    return true;
  }
  /** Each read returns the previous conversion and starts the next one */
  protected i2cRead(): number {
    const out = this.last;
    const ctx = this.ctx!;
    const g = ctx.volts('gnd');
    const vref = ctx.volts('vref') - g > 0.5 ? ctx.volts('vref') - g : ctx.supply;
    this.last = clamp(Math.floor(((ctx.volts(`ain${this.channel}`) - g) / vref) * 256), 0, 255);
    if (this.control & 0x04) this.channel = (this.channel + 1) & 3;
    return out;
  }
}

/** I2C parts with a pointer byte followed by 16-bit big-endian registers */
abstract class Word16Device extends I2cDevice {
  private pointer = 0;
  private half = 0;
  private high = 0;
  protected abstract readWord(reg: number): number;
  protected writeWord(_reg: number, _value: number): void {}

  protected override i2cAddressed(): void {
    this.half = 0;
  }
  protected i2cWrite(byte: number, index: number): boolean {
    if (index === 0) this.pointer = byte & 0x0f;
    else if (index % 2 === 1) this.high = byte;
    else this.writeWord(this.pointer, (this.high << 8) | byte);
    return true;
  }
  protected i2cRead(): number {
    const w = this.readWord(this.pointer);
    return this.half++ % 2 === 0 ? (w >> 8) & 0xff : w & 0xff;
  }
}

export class Tmp102Device extends Word16Device {
  private temp = 25;
  private regs = [0, 0x60a0, 0x4b00, 0x5000];
  protected address(ctx: ProtocolContext): number {
    this.temp = clamp(num(ctx.props.tempC, 25), -55, 128);
    return 0x48 | addrBits(ctx, ['a0']);
  }
  protected powerOn(): void {
    this.regs = [0, 0x60a0, 0x4b00, 0x5000];
  }
  protected readWord(reg: number): number {
    return reg === 0 ? (Math.round(this.temp / 0.0625) << 4) & 0xffff : (this.regs[reg & 3] ?? 0);
  }
  protected override writeWord(reg: number, value: number): void {
    if (reg > 0 && reg < 4) this.regs[reg] = value;
  }
}

export class Mcp9808Device extends Word16Device {
  private temp = 25;
  private regs = new Map<number, number>();
  protected address(ctx: ProtocolContext): number {
    this.temp = clamp(num(ctx.props.tempC, 25), -40, 125);
    return 0x18 | addrBits(ctx, ['a0', 'a1', 'a2']);
  }
  protected powerOn(): void {
    this.regs.clear();
  }
  protected readWord(reg: number): number {
    if (reg === 5) {
      const limit = (r: number) => {
        const raw = (this.regs.get(r) ?? 0) & 0x1ffc;
        return (raw & 0x1000 ? raw - 0x2000 : raw) / 16;
      };
      const flags = (this.temp >= limit(4) ? 0x8000 : 0) | (this.temp > limit(2) ? 0x4000 : 0) | (this.temp < limit(3) ? 0x2000 : 0);
      return flags | (Math.round(this.temp * 16) & 0x1fff);
    }
    if (reg === 6) return 0x0054;
    if (reg === 7) return 0x0400;
    return this.regs.get(reg) ?? 0;
  }
  protected override writeWord(reg: number, value: number): void {
    if (reg >= 1 && reg <= 4) this.regs.set(reg, value);
  }
}

/** Sensirion CRC-8: polynomial 0x31, init 0xFF */
export function crc8Sensirion(bytes: number[]): number {
  let crc = 0xff;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = (crc & 0x80 ? (crc << 1) ^ 0x31 : crc << 1) & 0xff;
  }
  return crc;
}

export class Sht31Device extends I2cDevice {
  private cmdHigh = 0;
  private data: number[] = [];
  private idx = 0;
  private readyAt = 0;
  private props: ProtocolContext['props'] = {};

  protected address(ctx: ProtocolContext): number {
    this.props = ctx.props;
    return 0x44 | addrBits(ctx, ['a0']);
  }
  protected powerOn(): void {
    this.data = [];
    this.readyAt = 0;
  }
  /** a read while the measurement runs is NACKed (no clock stretching) */
  protected override matchAddress(a: number): boolean {
    return a === this.curAddr && this.now >= this.readyAt;
  }
  protected override i2cAddressed(read: boolean): void {
    if (read) this.idx = 0;
  }
  private frame(...words: number[]): void {
    this.data = words.flatMap((w) => {
      const bytes = [(w >> 8) & 0xff, w & 0xff];
      return [...bytes, crc8Sensirion(bytes)];
    });
  }
  protected i2cWrite(byte: number, index: number): boolean {
    if (index === 0) {
      this.cmdHigh = byte;
      return true;
    }
    const cmd = (this.cmdHigh << 8) | byte;
    if (this.cmdHigh === 0x24 || this.cmdHigh === 0x2c) {
      const t = clamp(num(this.props.tempC, 25), -45, 130);
      const rh = clamp(num(this.props.humidityPct, 45), 0, 100);
      this.frame(Math.round(((t + 45) / 175) * 65535), Math.round((rh / 100) * 65535));
      this.readyAt = this.now + 0.015;
    } else if (cmd === 0xf32d) {
      this.frame(0x0000);
    } else if (cmd === 0x30a2) {
      this.powerOn();
    }
    return true;
  }
  protected i2cRead(): number {
    return this.data[this.idx++] ?? 0xff;
  }
}

const FLASH = (megabytes: number, capacityId: number): SpiMemorySpec => ({ kind: 'flash', size: megabytes * 1024 * 1024, addrBytes: 3, page: 256, capacityId });

export const WAVE3_BUS_FACTORIES: Record<string, () => ProtocolDevice> = {
  w25q16: () => new SpiMemoryDevice(FLASH(2, 0x15)),
  w25q32: () => new SpiMemoryDevice(FLASH(4, 0x16)),
  w25q64: () => new SpiMemoryDevice(FLASH(8, 0x17)),
  w25q128: () => new SpiMemoryDevice(FLASH(16, 0x18)),
  eep25lc010: () => new SpiMemoryDevice({ kind: 'eeprom', size: 128, addrBytes: 1, page: 16 }),
  eep25lc640: () => new SpiMemoryDevice({ kind: 'eeprom', size: 8192, addrBytes: 2, page: 32 }),
  eep25lc256: () => new SpiMemoryDevice({ kind: 'eeprom', size: 32768, addrBytes: 2, page: 64 }),
  sram23lc1024: () => new SpiMemoryDevice({ kind: 'sram', size: 131072, addrBytes: 3, page: 0 }),
  fram25cl64: () => new SpiMemoryDevice({ kind: 'fram', size: 8192, addrBytes: 2, page: 0 }),
  mcp4921: () => new Mcp4921Device(),
  hx711: () => new Hx711Device(),
  mcp23017: () => new Mcp23017Device(),
  pcf8591: () => new Pcf8591Device(),
  tmp102: () => new Tmp102Device(),
  mcp9808: () => new Mcp9808Device(),
  sht31: () => new Sht31Device(),
};
