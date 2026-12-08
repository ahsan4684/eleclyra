import type { LogicValue } from '../../types.ts';
import { I2cTarget } from '../i2cTarget.ts';
import { ProtocolDeviceBase, type ProtocolContext } from '../types.ts';

/** Base for every I2C part: owns the target state machine and drives SDA open-drain. */
export abstract class I2cDevice extends ProtocolDeviceBase {
  readonly busPins: readonly string[] = ['sda'];
  override readonly pullupPins: readonly string[] = ['sda'];
  protected readonly target: I2cTarget;
  /** 7-bit address the part currently answers on (recomputed every evaluation from its address pins) */
  protected curAddr = 0;

  constructor() {
    super();
    this.target = new I2cTarget({
      matches: (a) => this.matchAddress(a),
      write: (b, i) => this.i2cWrite(b, i),
      read: () => this.i2cRead(),
      readDone: (ack) => this.i2cReadDone(ack),
      start: (rep) => this.i2cStart(rep),
      addressed: (rd) => this.i2cAddressed(rd),
      stop: () => this.i2cStop(),
    });
  }

  /** Current 7-bit address, from address pins / props */
  protected abstract address(ctx: ProtocolContext): number;
  /** Per-evaluation housekeeping for time-dependent parts (conversions, timers …) */
  protected tick(_ctx: ProtocolContext): void {}

  protected matchAddress(a: number): boolean {
    return a === this.curAddr;
  }
  protected i2cStart(_repeated: boolean): void {}
  protected i2cAddressed(_read: boolean): void {}
  protected i2cStop(): void {}
  protected i2cReadDone(_acked: boolean): void {}
  protected abstract i2cWrite(byte: number, index: number): boolean;
  protected abstract i2cRead(): number;

  protected override powerOff(): void {
    this.target.reset();
  }

  protected run(ctx: ProtocolContext): Record<string, LogicValue> {
    this.curAddr = this.address(ctx);
    this.tick(ctx);
    const low = this.target.step(ctx.high('scl'), ctx.high('sda'));
    return { sda: low ? '0' : 'Z' };
  }
}

/** I2C part with an 8-bit register file and an auto-incrementing register pointer. */
export abstract class I2cRegisterDevice extends I2cDevice {
  protected ptr = 0;

  protected abstract readReg(reg: number): number;
  protected abstract writeReg(reg: number, value: number): void;
  /** Wrap-around mask for the register pointer (0xFF for 8-bit maps) */
  protected ptrMask = 0xff;

  protected i2cWrite(byte: number, index: number): boolean {
    if (index === 0) {
      this.ptr = byte & this.ptrMask;
      return true;
    }
    this.writeReg(this.ptr, byte);
    this.ptr = (this.ptr + 1) & this.ptrMask;
    return true;
  }

  protected i2cRead(): number {
    const v = this.readReg(this.ptr) & 0xff;
    this.ptr = (this.ptr + 1) & this.ptrMask;
    return v;
  }
}
