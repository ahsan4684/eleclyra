import type { LogicValue } from '../../types.ts';
import { FrameOutHandler, SpiTarget, type SpiHandler } from '../spiTarget.ts';
import { clamp, num, ProtocolDeviceBase, type ProtocolContext } from '../types.ts';

/** Base for SPI parts: owns the target engine, drives MISO push-pull while CS is active (else Z). */
abstract class SpiDevice extends ProtocolDeviceBase {
  abstract readonly misoPin: string;
  protected abstract readonly target: SpiTarget;
  protected lastCtx: ProtocolContext | null = null;

  get busPins(): readonly string[] {
    return [this.misoPin];
  }

  /** Pin names for the three inputs (parts name them differently) */
  protected csPin = 'cs';
  protected sckPin = 'sck';
  protected mosiPin = 'si';

  protected powerOn(): void {
    this.target.reset();
  }
  protected override powerOff(): void {
    this.target.reset();
  }

  protected run(ctx: ProtocolContext): Record<string, LogicValue> {
    this.lastCtx = ctx;
    const miso = this.target.step(ctx.high(this.csPin), ctx.high(this.sckPin), ctx.high(this.mosiPin));
    return { [this.misoPin]: miso === null ? 'Z' : miso ? '1' : '0' };
  }
}

// ===================================================================================================
// MAX6675 K-type thermocouple-to-digital converter (16-bit frame, 0.25°C)
// ===================================================================================================
export class Max6675Device extends SpiDevice {
  readonly misoPin = 'so';
  protected readonly target: SpiTarget;

  constructor() {
    super();
    this.target = new SpiTarget(
      new FrameOutHandler(() => {
        const props = this.lastCtx?.props ?? {};
        const open = Boolean(props.open);
        const code = Math.round(clamp(num(props.tempC, 25), 0, 1023.75) * 4);
        // D15 = 0, D14..D3 = temperature, D2 = open thermocouple, D1 = device ID (0), D0 = 3-state (0)
        return { value: (code << 3) | (open ? 0x4 : 0), bits: 16 };
      }),
      0,
      0,
    );
  }
}

// ===================================================================================================
// MAX31855 K-type thermocouple converter (32-bit frame, 14-bit TC + 12-bit cold junction + faults)
// ===================================================================================================
export class Max31855Device extends SpiDevice {
  readonly misoPin = 'so';
  protected readonly target: SpiTarget;

  constructor() {
    super();
    this.target = new SpiTarget(
      new FrameOutHandler(() => {
        const props = this.lastCtx?.props ?? {};
        const tc = Math.round(clamp(num(props.tcTempC, 25), -270, 1372) * 4);
        const cj = Math.round(clamp(num(props.internalTempC, 25), -55, 125) * 16);
        const fault = String(props.fault ?? 'none');
        const oc = fault === 'open' ? 1 : 0;
        const scg = fault === 'short_gnd' ? 1 : 0;
        const scv = fault === 'short_vcc' ? 1 : 0;
        const anyFault = oc | scg | scv;
        // [31:18] TC temp (14-bit signed) [17] 0 [16] FAULT [15:4] cold junction (12-bit signed) [3] 0 [2] SCV [1] SCG [0] OC
        const tcBits = (tc & 0x3fff) >>> 0;
        const cjBits = (cj & 0xfff) >>> 0;
        const value = tcBits * 2 ** 18 + (anyFault ? 2 ** 16 : 0) + cjBits * 16 + (scv << 2) + (scg << 1) + oc;
        return { value, bits: 32 };
      }),
      0,
      0,
    );
  }
}

// ===================================================================================================
// MCP3008 10-bit 8-channel SAR ADC (reads real analog nodes)
// ===================================================================================================
class Mcp3008Handler implements SpiHandler {
  private inIdx = 0;
  private outIdx = 0;
  private start = -1;
  private cfg = 0;
  private code = 0;

  constructor(private readonly convert: (cfg: number) => number) {}

  begin(): void {
    this.inIdx = 0;
    this.outIdx = 0;
    this.start = -1;
    this.cfg = 0;
    this.code = 0;
  }

  sample(bit: number): void {
    if (this.start < 0) {
      if (bit) this.start = this.inIdx; // the first logic-high after CS falls is the start bit
    } else {
      const k = this.inIdx - this.start;
      if (k >= 1 && k <= 4) this.cfg = (this.cfg << 1) | bit;
      if (k === 4) this.code = this.convert(this.cfg);
    }
    this.inIdx++;
  }

  nextBit(): number {
    const m = this.outIdx++;
    if (this.start >= 0) {
      const rel = m - this.start;
      // rel 6 is the null bit; B9..B0 follow
      if (rel >= 7 && rel <= 16) return (this.code >> (9 - (rel - 7))) & 1;
    }
    return 0;
  }
}

export class Mcp3008Device extends SpiDevice {
  readonly misoPin = 'dout';
  protected readonly target: SpiTarget;

  constructor() {
    super();
    this.csPin = 'cs';
    this.sckPin = 'clk';
    this.mosiPin = 'din';
    this.target = new SpiTarget(new Mcp3008Handler((cfg) => this.convert(cfg)), 0, 0);
  }

  private convert(cfg: number): number {
    const ctx = this.lastCtx;
    if (!ctx) return 0;
    const single = ((cfg >> 3) & 1) === 1;
    const ch = cfg & 7;
    const g = ctx.volts('gnd');
    const vref = ctx.volts('vref') - g > 0.3 ? ctx.volts('vref') - g : ctx.supply;
    const v = (n: number) => ctx.volts(`ch${n}`) - g;
    let vin: number;
    if (single) vin = v(ch);
    else {
      // differential pairs: (0,1) (1,0) (2,3) (3,2) (4,5) (5,4) (6,7) (7,6)
      const plus = ch;
      const minus = ch ^ 1;
      vin = v(plus) - v(minus);
    }
    return Math.floor(clamp((vin / vref) * 1024, 0, 1023));
  }
}
