import type { LogicValue } from '../../types.ts';
import { OneWireTarget, type OneWireHandler } from '../oneWire.ts';
import { clamp, crc8Maxim, num, ProtocolDeviceBase, type ProtocolContext } from '../types.ts';

const hashString = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
};

// ===================================================================================================
// DS18B20 1-Wire digital thermometer
// ===================================================================================================
type DsMode = 'rom' | 'match' | 'search' | 'func' | 'tx' | 'poll' | 'wsp' | 'idle';

export class Ds18b20Device extends ProtocolDeviceBase implements OneWireHandler {
  readonly busPins: readonly string[] = ['dq'];
  override readonly pullupPins: readonly string[] = ['dq'];
  private readonly target: OneWireTarget;
  private readonly rom = new Uint8Array(8);
  private readonly scratch = new Uint8Array(9);
  private readonly eeprom = new Uint8Array([0x4b, 0x46, 0x7f]);
  private mode: DsMode = 'rom';
  private afterTx: DsMode = 'idle';
  private rxByte = 0;
  private rxBits = 0;
  private txBytes: number[] = [];
  private txBitPos = 0;
  private matchPos = 0;
  private searchIdx = 0;
  private searchStage = 0;
  private wspCount = 0;
  private converting = false;
  private convEnd = 0;
  private lastCtx: ProtocolContext | null = null;

  constructor(seed: string) {
    super();
    this.target = new OneWireTarget(this, 10);
    this.rom[0] = 0x28; // family code
    const h = hashString(seed);
    const h2 = hashString(seed + '#');
    this.rom[1] = h & 0xff;
    this.rom[2] = (h >> 8) & 0xff;
    this.rom[3] = (h >> 16) & 0xff;
    this.rom[4] = (h >>> 24) & 0xff;
    this.rom[5] = h2 & 0xff;
    this.rom[6] = (h2 >> 8) & 0xff;
    this.rom[7] = crc8Maxim(this.rom, 7);
  }

  /** 64-bit ROM code (family, 48-bit serial, CRC) — handy for tests */
  get romBytes(): Uint8Array {
    return this.rom;
  }

  protected powerOn(): void {
    // Power-on scratchpad (datasheet): temp = 85°C (0x0550), TH/TL/config from EEPROM, reserved bytes
    this.scratch[0] = 0x50;
    this.scratch[1] = 0x05;
    this.scratch[2] = this.eeprom[0]!;
    this.scratch[3] = this.eeprom[1]!;
    this.scratch[4] = this.eeprom[2]!;
    this.scratch[5] = 0xff;
    this.scratch[6] = 0x0c;
    this.scratch[7] = 0x10;
    this.updateCrc();
    this.mode = 'rom';
    this.converting = false;
    this.target.reset();
  }

  protected override powerOff(): void {
    this.target.reset();
  }

  private updateCrc(): void {
    this.scratch[8] = crc8Maxim(this.scratch, 8);
  }

  private resolutionBits(): number {
    return 9 + ((this.scratch[4]! >> 5) & 3);
  }

  private conversionTime(): number {
    return [0.09375, 0.1875, 0.375, 0.75][this.resolutionBits() - 9]!;
  }

  private finishConversion(ctx: ProtocolContext): void {
    const t = clamp(num(ctx.props.tempC, 25), -55, 125);
    let raw = Math.round(t * 16);
    const res = this.resolutionBits();
    const mask = res === 9 ? ~7 : res === 10 ? ~3 : res === 11 ? ~1 : ~0;
    raw = raw & mask & 0xffff;
    this.scratch[0] = raw & 0xff;
    this.scratch[1] = (raw >> 8) & 0xff;
    this.updateCrc();
    this.converting = false;
  }

  private alarmActive(): boolean {
    const raw = (this.scratch[1]! << 8) | this.scratch[0]!;
    const signed = raw & 0x8000 ? raw - 0x10000 : raw;
    const t = Math.floor(signed / 16);
    const th = (this.scratch[2]! << 24) >> 24;
    const tl = (this.scratch[3]! << 24) >> 24;
    return t >= th || t <= tl; // datasheet: alarm when T >= TH or T <= TL
  }

  // ---- OneWireHandler -------------------------------------------------------------------------
  onReset(): void {
    this.mode = 'rom';
    this.rxByte = 0;
    this.rxBits = 0;
    this.txBytes = [];
    this.txBitPos = 0;
    this.matchPos = 0;
    this.searchIdx = 0;
    this.searchStage = 0;
    this.wspCount = 0;
  }

  expectsRead(): boolean {
    if (this.mode === 'tx' || this.mode === 'poll') return true;
    if (this.mode === 'search') return this.searchStage < 2;
    return false;
  }

  private idBit(idx: number): number {
    return (this.rom[idx >> 3]! >> (idx & 7)) & 1;
  }

  txBit(): number {
    switch (this.mode) {
      case 'tx': {
        const byte = this.txBytes[this.txBitPos >> 3];
        const bit = byte === undefined ? 1 : (byte >> (this.txBitPos & 7)) & 1;
        this.txBitPos++;
        if (this.txBitPos >= this.txBytes.length * 8) {
          this.mode = this.afterTx;
        }
        return bit;
      }
      case 'poll':
        return this.converting ? 0 : 1; // 0 while a conversion is in progress
      case 'search': {
        const b = this.idBit(this.searchIdx);
        const out = this.searchStage === 0 ? b : b ^ 1;
        this.searchStage++;
        return out;
      }
      default:
        return 1;
    }
  }

  onBit(bit: number): void {
    if (this.mode === 'search' && this.searchStage === 2) {
      // master selects the branch: stay only if it matches our ID bit
      if (bit !== this.idBit(this.searchIdx)) {
        this.mode = 'idle';
        return;
      }
      this.searchIdx++;
      this.searchStage = 0;
      if (this.searchIdx >= 64) this.mode = 'func';
      return;
    }
    this.rxByte |= (bit & 1) << this.rxBits;
    this.rxBits++;
    if (this.rxBits === 8) {
      const b = this.rxByte;
      this.rxByte = 0;
      this.rxBits = 0;
      this.onByte(b);
    }
  }

  private onByte(b: number): void {
    switch (this.mode) {
      case 'rom':
        this.romCommand(b);
        break;
      case 'match':
        if (b !== this.rom[this.matchPos]) {
          this.mode = 'idle';
        } else if (++this.matchPos >= 8) {
          this.mode = 'func';
        }
        break;
      case 'func':
        this.functionCommand(b);
        break;
      case 'wsp': {
        // WRITE SCRATCHPAD: TH, TL, config
        if (this.wspCount < 3) this.scratch[2 + this.wspCount] = b;
        this.wspCount++;
        if (this.wspCount === 3) {
          this.scratch[4] = (this.scratch[4]! & 0x60) | 0x1f;
          this.updateCrc();
          this.mode = 'idle';
        }
        break;
      }
      default:
        break;
    }
  }

  private romCommand(b: number): void {
    switch (b) {
      case 0x33: // READ ROM
        this.txBytes = Array.from(this.rom);
        this.txBitPos = 0;
        this.afterTx = 'func';
        this.mode = 'tx';
        break;
      case 0xcc: // SKIP ROM
        this.mode = 'func';
        break;
      case 0x55: // MATCH ROM
        this.mode = 'match';
        this.matchPos = 0;
        break;
      case 0xf0: // SEARCH ROM
        this.mode = 'search';
        this.searchIdx = 0;
        this.searchStage = 0;
        break;
      case 0xec: // ALARM SEARCH: only devices with an alarm condition take part
        if (this.alarmActive()) {
          this.mode = 'search';
          this.searchIdx = 0;
          this.searchStage = 0;
        } else {
          this.mode = 'idle';
        }
        break;
      default:
        this.mode = 'idle';
    }
  }

  private functionCommand(b: number): void {
    switch (b) {
      case 0x44: // CONVERT T
        this.converting = true;
        this.convEnd = this.now + this.conversionTime();
        this.mode = 'poll';
        break;
      case 0xbe: // READ SCRATCHPAD
        this.txBytes = Array.from(this.scratch);
        this.txBitPos = 0;
        this.afterTx = 'idle';
        this.mode = 'tx';
        break;
      case 0x4e: // WRITE SCRATCHPAD
        this.wspCount = 0;
        this.mode = 'wsp';
        break;
      case 0x48: // COPY SCRATCHPAD → EEPROM
        this.eeprom[0] = this.scratch[2]!;
        this.eeprom[1] = this.scratch[3]!;
        this.eeprom[2] = this.scratch[4]!;
        this.mode = 'idle';
        break;
      case 0xb8: // RECALL E²
        this.scratch[2] = this.eeprom[0]!;
        this.scratch[3] = this.eeprom[1]!;
        this.scratch[4] = this.eeprom[2]!;
        this.updateCrc();
        this.mode = 'idle';
        break;
      case 0xb4: // READ POWER SUPPLY: externally powered → 1 (an unsent read slot already reads 1)
        this.mode = 'idle';
        break;
      default:
        this.mode = 'idle';
    }
  }

  protected run(ctx: ProtocolContext): Record<string, LogicValue> {
    this.lastCtx = ctx;
    this.target.setScale(num(ctx.props.timeScale, 10));
    if (this.converting && ctx.t >= this.convEnd) this.finishConversion(ctx);
    const low = this.target.step(ctx.t, ctx.high('dq'));
    return { dq: low ? '0' : 'Z' };
  }

  /** Test helper */
  get lastScratch(): Uint8Array {
    return this.scratch;
  }
  get hasContext(): boolean {
    return this.lastCtx !== null;
  }
}

// ===================================================================================================
// DHT11 / DHT22 single-wire temperature & humidity sensors
// ===================================================================================================
interface Segment {
  low: boolean;
  dur: number;
}

export class DhtDevice extends ProtocolDeviceBase {
  readonly busPins: readonly string[] = ['data'];
  override readonly pullupPins: readonly string[] = ['data'];
  private state: 'idle' | 'responding' = 'idle';
  private lowSince = -1;
  private segs: Segment[] = [];
  private segStart = 0;
  private total = 0;

  constructor(private readonly kind: 11 | 22) {
    super();
  }

  protected powerOn(): void {
    this.state = 'idle';
    this.lowSince = -1;
  }

  private frame(ctx: ProtocolContext): number[] {
    const t = num(ctx.props.tempC, this.kind === 11 ? 25 : 22.5);
    const h = num(ctx.props.humidityPct, this.kind === 11 ? 55 : 48);
    let b: number[];
    if (this.kind === 11) {
      b = [Math.round(clamp(h, 20, 90)), 0, Math.round(clamp(Math.abs(t), 0, 50)), 0];
      if (t < 0) b[3] = 0x80;
    } else {
      const rh = Math.round(clamp(h, 0, 100) * 10);
      const tt = Math.round(clamp(Math.abs(t), 0, 80) * 10) | (t < 0 ? 0x8000 : 0);
      b = [rh >> 8, rh & 0xff, tt >> 8, tt & 0xff];
    }
    b.push((b[0]! + b[1]! + b[2]! + b[3]!) & 0xff);
    return b;
  }

  private buildSegments(bytes: number[], ts: number): Segment[] {
    const u = (us: number) => us * 1e-6 * ts;
    const segs: Segment[] = [
      { low: true, dur: u(80) },
      { low: false, dur: u(80) },
    ];
    for (const byte of bytes) {
      for (let i = 7; i >= 0; i--) {
        segs.push({ low: true, dur: u(50) });
        segs.push({ low: false, dur: u(((byte >> i) & 1) === 1 ? 70 : 26) });
      }
    }
    segs.push({ low: true, dur: u(50) });
    return segs;
  }

  protected run(ctx: ProtocolContext): Record<string, LogicValue> {
    const ts = num(ctx.props.timeScale, 5);
    const high = ctx.high('data');
    if (this.state === 'idle') {
      const minStart = this.kind === 11 ? 0.0085 : 0.0008;
      if (!high) {
        if (this.lowSince < 0) this.lowSince = ctx.t;
      } else if (this.lowSince >= 0) {
        const lowFor = ctx.t - this.lowSince;
        this.lowSince = -1;
        if (lowFor >= minStart) {
          this.segs = this.buildSegments(this.frame(ctx), ts);
          this.total = this.segs.reduce((s, g) => s + g.dur, 0);
          this.segStart = ctx.t + 30e-6 * ts; // sensor answers 20–40µs after the host releases
          this.state = 'responding';
        }
      }
      return { data: 'Z' };
    }
    const el = ctx.t - this.segStart;
    if (el >= this.total) {
      this.state = 'idle';
      this.lowSince = -1;
      return { data: 'Z' };
    }
    if (el < 0) return { data: 'Z' };
    let acc = 0;
    for (const s of this.segs) {
      acc += s.dur;
      if (el < acc) return { data: s.low ? '0' : 'Z' };
    }
    return { data: 'Z' };
  }
}
