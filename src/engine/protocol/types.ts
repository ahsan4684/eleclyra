import type { LogicValue, PropValue } from '../types.ts';
import type { DeviceDisplay } from './display.ts';

/**
 * Everything a protocol-level device sees when it is evaluated. The digital engine evaluates every builtin
 * device once per simulation sub-step (and again on net events), so devices are written as *idempotent
 * edge/timer state machines*: they derive edges from the sampled pin levels and use the absolute simulation
 * time `t` for every timeout — never an accumulated `dt` (which would over-count on re-evaluation).
 */
export interface ProtocolContext {
  /** Absolute simulation time in seconds */
  t: number;
  props: Record<string, PropValue>;
  /** Logic level of a digital pin. Floating/undriven ('Z'/'X') bus lines read as high (pulled up). */
  high(pin: string): boolean;
  /** Absolute node voltage at a pin, for devices with analog inputs (ADC, power monitor …) */
  volts(pin: string): number;
  /** Supply voltage across the device (VCC − GND) */
  supply: number;
}

export interface ProtocolDevice {
  /** Pins the device may drive (open-drain / push-pull). Everything else is input-only. */
  readonly busPins: readonly string[];
  /** Pins that get a weak on-board pull-up when released (when the `onboardPullup` prop is on) */
  readonly pullupPins: readonly string[];
  /** Pins with an intrinsic weak pull-up whenever released (e.g. PCF8574 quasi-bidirectional I/O) */
  readonly intrinsicPullupPins: readonly string[];
  /** Evaluate at `ctx.t` and return the level driven on each bus pin: '0', '1' or 'Z' (released) */
  evaluate(ctx: ProtocolContext): Record<string, LogicValue>;
  /** Display parts only: the picture currently shown */
  display?(): DeviceDisplay;
}

/** Minimum supply for a part to run (POR threshold); below this it forgets volatile state and is silent. */
export const DEFAULT_MIN_SUPPLY = 1.7;

/** Abstract base: handles power gating (POR) and exposes `now` to subclasses. */
export abstract class ProtocolDeviceBase implements ProtocolDevice {
  abstract readonly busPins: readonly string[];
  readonly pullupPins: readonly string[] = [];
  readonly intrinsicPullupPins: readonly string[] = [];
  protected powered = false;
  protected now = 0;
  protected minSupply = DEFAULT_MIN_SUPPLY;

  /** Called on every power-up (and on first evaluation) */
  protected abstract powerOn(ctx: ProtocolContext): void;
  /** Called when supply collapses: drop volatile state (non-volatile memories keep theirs) */
  protected powerOff(): void {}
  /** Normal evaluation while powered */
  protected abstract run(ctx: ProtocolContext): Record<string, LogicValue>;

  evaluate(ctx: ProtocolContext): Record<string, LogicValue> {
    this.now = ctx.t;
    if (ctx.supply < this.minSupply) {
      if (this.powered) {
        this.powered = false;
        this.powerOff();
      }
      const off: Record<string, LogicValue> = {};
      for (const p of this.busPins) off[p] = 'Z';
      return off;
    }
    if (!this.powered) {
      this.powered = true;
      this.powerOn(ctx);
    }
    return this.run(ctx);
  }
}

export const num = (v: PropValue | undefined, fallback: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export const toI16 = (v: number): number => {
  const r = Math.round(v) & 0xffff;
  return r;
};

export const bcd = (v: number): number => ((Math.floor(v / 10) % 10) << 4) | (v % 10);
export const unbcd = (b: number): number => ((b >> 4) & 0xf) * 10 + (b & 0xf);

/** Dallas/Maxim 1-Wire CRC-8 (x^8 + x^5 + x^4 + 1) */
export function crc8Maxim(bytes: ArrayLike<number>, len = bytes.length): number {
  let crc = 0;
  for (let i = 0; i < len; i++) {
    let b = bytes[i]! & 0xff;
    for (let k = 0; k < 8; k++) {
      const mix = (crc ^ b) & 1;
      crc >>= 1;
      if (mix) crc ^= 0x8c;
      b >>= 1;
    }
  }
  return crc & 0xff;
}
