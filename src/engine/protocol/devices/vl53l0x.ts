import { clamp, num, type ProtocolContext } from '../types.ts';
import { I2cRegisterDevice } from './i2cBase.ts';

/** Ranging time of one measurement with the default timing budget */
const MEASURE_SEC = 0.033;

/**
 * VL53L0X time-of-flight ranger: the register handshake used by the Pololu and ST/Adafruit drivers (model ID,
 * SPAD info strobe, reference calibration, single / continuous ranging, interrupt status, address change).
 * Only register page 0 drives behaviour; other pages (selected through 0xFF) are plain storage.
 */
export class Vl53l0xDevice extends I2cRegisterDevice {
  private readonly regs = new Uint8Array(256);
  private readonly paged = new Map<number, number>();
  private devAddr = 0x29;
  private page = 0;
  private continuous = false;
  private measEnd = -1;
  private startClearAt = -1;
  private distanceMm = 250;

  protected address(): number {
    return this.devAddr;
  }

  protected powerOn(): void {
    this.regs.fill(0);
    this.paged.clear();
    this.devAddr = 0x29;
    this.page = 0;
    this.continuous = false;
    this.measEnd = this.startClearAt = -1;
    this.regs[0x01] = 0xff; // SYSTEM_SEQUENCE_CONFIG
    this.regs[0x50] = 0x06; // pre-range VCSEL period
    this.regs[0x70] = 0x04; // final-range VCSEL period
    this.regs[0x84] = 0x10; // GPIO active high
    this.regs[0x8a] = 0x29;
    this.regs[0xc0] = 0xee; // model ID
    this.regs[0xc1] = 0xaa;
    this.regs[0xc2] = 0x10; // revision
    for (let r = 0xb0; r <= 0xb5; r++) this.regs[r] = 0xff; // reference SPAD map
  }

  protected override tick(ctx: ProtocolContext): void {
    this.distanceMm = num(ctx.props.distanceMm, 250);
    if (this.startClearAt >= 0 && ctx.t >= this.startClearAt) {
      this.regs[0x00] = this.regs[0x00]! & ~0x01;
      this.startClearAt = -1;
    }
    if (this.measEnd >= 0 && ctx.t >= this.measEnd) {
      this.complete();
      this.measEnd = this.continuous ? ctx.t + MEASURE_SEC : -1;
    }
  }

  private word(reg: number, v: number): void {
    this.regs[reg] = (v >> 8) & 0xff;
    this.regs[reg + 1] = v & 0xff;
  }

  private complete(): void {
    const inRange = this.distanceMm <= 2000;
    const mm = inRange ? Math.round(clamp(this.distanceMm, 0, 2000)) : 8190;
    this.regs[0x14] = (inRange ? 11 : 4) << 3; // device range status: 11 = valid, 4 = no target
    this.word(0x16, 32 << 8); // effective SPAD count (8.8)
    this.word(0x1a, inRange ? 5 << 7 : 4); // signal rate MCPS (9.7)
    this.word(0x1c, 26); // ambient rate
    this.word(0x1e, mm);
    this.regs[0x13] = 0x04; // new sample ready
  }

  protected readReg(reg: number): number {
    if (reg === 0xff) return this.page;
    if (this.page !== 0) {
      if (reg === 0x91) return 0x3c; // stop variable
      if (reg === 0x92) return 0x80 | 32; // SPAD info: aperture, 32 SPADs
      const v = this.paged.get((this.page << 8) | reg) ?? 0;
      return reg === 0x83 && v === 0 ? 0x10 : v; // NVM strobe completes at once
    }
    return this.regs[reg]!;
  }

  protected writeReg(reg: number, value: number): void {
    if (reg === 0xff) {
      this.page = value;
      return;
    }
    if (this.page !== 0) {
      this.paged.set((this.page << 8) | reg, value);
      return;
    }
    if (reg >= 0xc0 && reg <= 0xc2) return;
    this.regs[reg] = value;
    if (reg === 0x8a) this.devAddr = value & 0x7f;
    else if (reg === 0x0b && value & 1) this.regs[0x13] = 0; // SYSTEM_INTERRUPT_CLEAR
    else if (reg === 0x00) this.sysrange(value);
  }

  /** SYSRANGE_START: bit0 single shot (also stops continuous), bit1 back-to-back, bit2 timed */
  private sysrange(value: number): void {
    const startStop = (value & 0x01) !== 0;
    const continuous = (value & 0x06) !== 0;
    if (startStop && this.continuous) {
      this.continuous = false;
      this.measEnd = -1;
    } else if (startStop || continuous) {
      this.continuous = continuous;
      this.measEnd = this.now + MEASURE_SEC;
    }
    if (startStop) this.startClearAt = this.now + 0.0002;
  }
}
