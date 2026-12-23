/**
 * Display controllers: SSD1306 OLED (I2C), HD44780 16x2 character LCD behind a PCF8574 backpack (I2C) and
 * MAX7219 8x8 LED matrix (3-wire serial).
 */
import type { LogicValue } from '../../types.ts';
import type { CharLcdDisplay, MatrixDisplay, OledDisplay } from '../display.ts';
import { ProtocolDeviceBase, type ProtocolContext } from '../types.ts';
import { I2cDevice } from './i2cBase.ts';

// ===================================================================================================
// SSD1306 128x64
// ===================================================================================================
const W = 128;
const PAGES = 8;

/** Argument byte count of multi-byte commands */
const SSD_ARGS: Record<number, number> = {
  0x20: 1, 0x21: 2, 0x22: 2, 0x26: 6, 0x27: 6, 0x29: 5, 0x2a: 5, 0x81: 1, 0x8d: 1, 0xa3: 2, 0xa8: 1,
  0xad: 1, 0xd3: 1, 0xd5: 1, 0xd9: 1, 0xda: 1, 0xdb: 1,
};
/** Scroll step interval codes → frames (~100 Hz frame rate) */
const SCROLL_FRAMES = [5, 64, 128, 256, 3, 4, 25, 2];

export class Ssd1306Device extends I2cDevice {
  private readonly ram = new Uint8Array(W * PAGES);
  /** 'control' = next byte is a control byte */
  private expect: 'control' | 'cmd' | 'data' = 'control';
  private single = false;
  private cmd = 0;
  private args: number[] = [];
  private need = 0;
  private addrMode = 2;
  private col = 0;
  private page = 0;
  private colStart = 0;
  private colEnd = W - 1;
  private pageStart = 0;
  private pageEnd = PAGES - 1;
  private pageColStart = 0;
  private displayOn = false;
  private pump = false;
  private inverse = false;
  private allOn = false;
  private segRemap = false;
  private comDown = false;
  private startLine = 0;
  private offset = 0;
  private mux = 64;
  private contrast = 0x7f;
  private scroll: { left: boolean; from: number; to: number; frames: number } | null = null;
  private scrolling = false;
  private nextScroll = 0;
  private rev = 0;
  private cache: OledDisplay | null = null;

  protected address(): number {
    return 0x3c;
  }

  protected powerOn(): void {
    this.ram.fill(0);
    this.expect = 'control';
    this.need = 0;
    this.args = [];
    this.addrMode = 2;
    this.col = this.page = this.colStart = this.pageStart = this.pageColStart = 0;
    this.colEnd = W - 1;
    this.pageEnd = PAGES - 1;
    this.displayOn = this.pump = this.inverse = this.allOn = this.segRemap = this.comDown = false;
    this.startLine = this.offset = 0;
    this.mux = 64;
    this.contrast = 0x7f;
    this.scroll = null;
    this.scrolling = false;
    this.rev++;
  }

  protected override powerOff(): void {
    super.powerOff();
    this.displayOn = false;
    this.rev++;
  }

  protected override i2cAddressed(read: boolean): void {
    if (!read) this.expect = 'control';
  }

  protected i2cWrite(byte: number): boolean {
    if (this.expect === 'control') {
      this.single = (byte & 0x80) !== 0; // Co: one byte follows, then another control byte
      this.expect = byte & 0x40 ? 'data' : 'cmd';
      return true;
    }
    if (this.expect === 'data') this.data(byte);
    else this.command(byte);
    if (this.single) this.expect = 'control';
    return true;
  }

  /** Status byte: D6 = display off */
  protected i2cRead(): number {
    return this.displayOn ? 0x00 : 0x40;
  }

  private data(byte: number): void {
    this.ram[this.page * W + this.col] = byte;
    this.rev++;
    if (this.addrMode === 1) {
      if (++this.page > this.pageEnd) {
        this.page = this.pageStart;
        if (++this.col > this.colEnd) this.col = this.colStart;
      }
    } else if (this.addrMode === 0) {
      if (++this.col > this.colEnd) {
        this.col = this.colStart;
        if (++this.page > this.pageEnd) this.page = this.pageStart;
      }
    } else if (++this.col >= W) {
      this.col = this.pageColStart;
    }
  }

  private command(byte: number): void {
    if (this.need > 0) {
      this.args.push(byte);
      if (--this.need === 0) this.execute(this.cmd, this.args);
      return;
    }
    this.cmd = byte;
    this.args = [];
    this.need = SSD_ARGS[byte] ?? 0;
    if (this.need === 0) this.execute(byte, this.args);
  }

  private execute(c: number, a: number[]): void {
    const a0 = a[0] ?? 0;
    if (c <= 0x1f) {
      this.pageColStart = c < 0x10 ? (this.pageColStart & 0xf0) | c : (this.pageColStart & 0x0f) | ((c & 0x07) << 4);
      this.col = this.pageColStart;
      return;
    }
    if (c >= 0x40 && c <= 0x7f) this.startLine = c & 0x3f;
    else if (c >= 0xb0 && c <= 0xb7) this.page = c & 7;
    else {
      switch (c) {
        case 0x20:
          if ((a0 & 3) !== 3) this.addrMode = a0 & 3;
          return;
        case 0x21:
          this.colStart = this.col = a0 & 0x7f;
          this.colEnd = (a[1] ?? 127) & 0x7f;
          return;
        case 0x22:
          this.pageStart = this.page = a0 & 7;
          this.pageEnd = (a[1] ?? 7) & 7;
          return;
        case 0x26:
        case 0x27:
        case 0x29:
        case 0x2a:
          // horizontal part of the scroll: [dummy, start page, interval, end page, …]
          this.scroll = {
            left: c === 0x27 || c === 0x2a,
            from: (a[1] ?? 0) & 7,
            to: (a[3] ?? 7) & 7,
            frames: SCROLL_FRAMES[(a[2] ?? 0) & 7]!,
          };
          return;
        case 0x2e:
          this.scrolling = false;
          return;
        case 0x2f:
          this.scrolling = this.scroll !== null;
          this.nextScroll = this.now + (this.scroll?.frames ?? 0) / 100;
          return;
        case 0x81:
          this.contrast = a0;
          break;
        case 0x8d:
          this.pump = (a0 & 0x04) !== 0;
          break;
        case 0xa0:
        case 0xa1:
          this.segRemap = c === 0xa1;
          break;
        case 0xa4:
        case 0xa5:
          this.allOn = c === 0xa5;
          break;
        case 0xa6:
        case 0xa7:
          this.inverse = c === 0xa7;
          break;
        case 0xa8:
          this.mux = Math.max(16, (a0 & 0x3f) + 1);
          break;
        case 0xae:
        case 0xaf:
          this.displayOn = c === 0xaf;
          break;
        case 0xc0:
        case 0xc8:
          this.comDown = c === 0xc8;
          break;
        case 0xd3:
          this.offset = a0 & 0x3f;
          break;
        default:
          return; // timing / hardware configuration commands: no visible effect
      }
    }
    this.rev++;
  }

  protected override tick(ctx: ProtocolContext): void {
    const s = this.scroll;
    if (!this.scrolling || !s || ctx.t < this.nextScroll) return;
    this.nextScroll = ctx.t + s.frames / 100;
    for (let p = s.from; p <= s.to; p++) {
      const row = this.ram.subarray(p * W, (p + 1) * W);
      if (s.left) {
        const first = row[0]!;
        row.copyWithin(0, 1);
        row[W - 1] = first;
      } else {
        const last = row[W - 1]!;
        row.copyWithin(1, 0, W - 1);
        row[0] = last;
      }
    }
    this.rev++;
  }

  /** Raw GDDRAM (tests) */
  get gddram(): Uint8Array {
    return this.ram;
  }

  display(): OledDisplay {
    if (this.cache?.rev === this.rev) return this.cache;
    const on = this.powered && this.displayOn && this.pump;
    const pixels = new Uint8Array(W * PAGES);
    if (on) {
      // The usual module is mounted so that segment remap + COM scan down (A1, C8) reads upright
      for (let y = 0; y < 64; y++) {
        const com = this.comDown ? y : 63 - y;
        if (com >= this.mux) continue;
        const ramRow = (com + this.startLine + this.offset) & 63;
        for (let x = 0; x < W; x++) {
          const col = this.segRemap ? x : W - 1 - x;
          let bit = this.allOn ? 1 : (this.ram[(ramRow >> 3) * W + col]! >> (ramRow & 7)) & 1;
          if (this.inverse) bit ^= 1;
          if (bit) {
            const i = (y >> 3) * W + x;
            pixels[i] = pixels[i]! | (1 << (y & 7));
          }
        }
      }
    }
    const hint = this.powered && this.displayOn && !this.pump ? 'Charge pump is off: send 0x8D 0x14' : undefined;
    this.cache = { kind: 'oled', rev: this.rev, on, contrast: this.contrast, pixels, hint };
    return this.cache;
  }
}

// ===================================================================================================
// HD44780 character LCD controller (A00 character ROM)
// ===================================================================================================
const ROM_SPECIAL: Record<number, string> = {
  0x5c: '¥', 0x7e: '→', 0x7f: '←', 0xa5: '·', 0xdf: '°', 0xe0: 'α', 0xe2: 'β', 0xe4: 'µ', 0xf4: 'Ω', 0xf7: 'π', 0xff: '█',
};

export function lcdChar(code: number): string {
  if (code < 16) return '▒';
  return ROM_SPECIAL[code] ?? (code >= 32 && code <= 0x7d ? String.fromCharCode(code) : ' ');
}

export class Hd44780 {
  readonly ddram = new Uint8Array(128);
  readonly cgram = new Uint8Array(64);
  private ac = 0;
  private cg = false;
  private increment = true;
  private shiftOnWrite = false;
  private on = false;
  private underline = false;
  private blink = false;
  private twoLines = false;
  private eightBit = true;
  private shift = 0;
  /** first nibble of a 4-bit transfer (write) */
  private high: number | null = null;
  private readLow = false;
  private busyUntil = 0;
  rev = 0;

  constructor() {
    this.reset();
  }

  reset(): void {
    this.ddram.fill(32);
    this.cgram.fill(0);
    this.ac = this.shift = this.busyUntil = 0;
    this.cg = this.shiftOnWrite = this.on = this.underline = this.blink = this.twoLines = this.readLow = false;
    this.increment = this.eightBit = true;
    this.high = null;
    this.rev++;
  }

  /** Falling edge of E with RW low: `d` is the level of D7..D0 (D3..D0 unwired on a backpack) */
  write(d: number, rs: boolean, now: number): void {
    let byte = d & 0xff;
    if (!this.eightBit) {
      if (this.high === null) {
        this.high = d & 0xf0;
        return;
      }
      byte = this.high | (d >> 4);
      this.high = null;
    }
    this.busyUntil = now + (!rs && byte < 4 ? 0.00152 : 0.000037);
    if (rs) this.writeData(byte);
    else this.command(byte);
    this.rev++;
  }

  /** Data the controller puts on D7..D0 while E is high in a read */
  peekRead(rs: boolean, now: number): number {
    const v = rs ? (this.cg ? this.cgram[this.ac & 63]! : this.ddram[this.ac]!) : (now < this.busyUntil ? 0x80 : 0) | this.ac;
    if (this.eightBit) return v;
    return this.readLow ? (v << 4) & 0xff : v & 0xf0;
  }

  /** Falling edge of E with RW high */
  endRead(rs: boolean): void {
    if (!this.eightBit) {
      this.readLow = !this.readLow;
      if (this.readLow) return;
    }
    if (rs) this.advance();
  }

  private command(c: number): void {
    if (c & 0x80) {
      this.ac = c & 0x7f;
      this.cg = false;
    } else if (c & 0x40) {
      this.ac = c & 0x3f;
      this.cg = true;
    } else if (c & 0x20) {
      this.eightBit = (c & 0x10) !== 0;
      this.twoLines = (c & 0x08) !== 0;
      this.high = null;
      this.readLow = false;
    } else if (c & 0x10) {
      const right = (c & 0x04) !== 0;
      if (c & 0x08) this.shift += right ? -1 : 1;
      else {
        this.cg = false;
        this.ac = this.step(this.ac, right ? 1 : -1);
      }
    } else if (c & 0x08) {
      this.on = (c & 0x04) !== 0;
      this.underline = (c & 0x02) !== 0;
      this.blink = (c & 0x01) !== 0;
    } else if (c & 0x04) {
      this.increment = (c & 0x02) !== 0;
      this.shiftOnWrite = (c & 0x01) !== 0;
    } else if (c & 0x02) {
      this.ac = this.shift = 0;
      this.cg = false;
    } else if (c & 0x01) {
      this.ddram.fill(32);
      this.ac = this.shift = 0;
      this.cg = false;
      this.increment = true;
    }
  }

  /** Next DDRAM address: two 40-byte lines at 0x00 and 0x40, or one 80-byte line */
  private step(a: number, dir: number): number {
    if (!this.twoLines) return (a + dir + 80) % 80;
    const linear = (a >= 0x40 ? 40 + (a - 0x40) : a) + dir;
    const n = (linear + 80) % 80;
    return n >= 40 ? 0x40 + n - 40 : n;
  }

  private advance(): void {
    const dir = this.increment ? 1 : -1;
    this.ac = this.cg ? (this.ac + dir + 64) % 64 : this.step(this.ac, dir);
  }

  private writeData(v: number): void {
    if (this.cg) this.cgram[this.ac & 63] = v & 0x1f;
    else {
      this.ddram[this.ac & 127] = v;
      if (this.shiftOnWrite) this.shift += this.increment ? 1 : -1;
    }
    this.advance();
  }

  private cellAddr(row: number, col: number): number {
    const len = this.twoLines ? 40 : 80;
    return row * 0x40 + ((((col + this.shift) % len) + len) % len);
  }

  snapshot(powered: boolean, backlight: boolean): CharLcdDisplay {
    const on = powered && this.on;
    const codes: number[] = [];
    let cursor: CharLcdDisplay['cursor'] = null;
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < 16; col++) {
        const lit = on && (row === 0 || this.twoLines);
        const addr = this.cellAddr(row, col);
        codes.push(lit ? this.ddram[addr]! : 32);
        if (lit && !this.cg && addr === this.ac && (this.underline || this.blink)) {
          cursor = { col, row, underline: this.underline, blink: this.blink };
        }
      }
    }
    const line = (r: number) => codes.slice(r * 16, r * 16 + 16).map(lcdChar).join('');
    return {
      kind: 'charlcd',
      rev: 0,
      on,
      backlight: powered && backlight,
      lines: [line(0), line(1)],
      codes,
      cgram: Array.from(this.cgram),
      cursor,
    };
  }
}

/**
 * PCF8574 backpack as wired on the common modules (and assumed by LiquidCrystal_I2C):
 * P0 = RS, P1 = RW, P2 = E, P3 = backlight, P4..P7 = D4..D7.
 */
export class LcdBackpackDevice extends I2cDevice {
  private readonly lcd = new Hd44780();
  private latch = 0xff;
  private rev = 0;
  private cache: CharLcdDisplay | null = null;

  protected address(): number {
    return 0x27;
  }

  protected powerOn(): void {
    this.latch = 0xff;
    this.lcd.reset();
    this.rev++;
  }

  protected override powerOff(): void {
    super.powerOff();
    this.rev++;
  }

  protected i2cWrite(byte: number): boolean {
    const prev = this.latch;
    this.latch = byte;
    // HD44780 latches on the falling edge of E, with the levels present while E was high
    if (prev & 0x04 && !(byte & 0x04)) {
      const rs = (prev & 0x01) !== 0;
      if (prev & 0x02) this.lcd.endRead(rs);
      else this.lcd.write(prev & 0xf0, rs, this.now);
      this.rev++;
    }
    if ((prev ^ byte) & 0x08) this.rev++;
    return true;
  }

  protected i2cRead(): number {
    // during a read with E high the LCD drives D4..D7; lines the expander holds low stay low
    if ((this.latch & 0x06) !== 0x06) return this.latch;
    return this.latch & (this.lcd.peekRead((this.latch & 0x01) !== 0, this.now) | 0x0f);
  }

  display(): CharLcdDisplay {
    const rev = this.rev;
    if (this.cache?.rev === rev) return this.cache;
    this.cache = { ...this.lcd.snapshot(this.powered, (this.latch & 0x08) !== 0), rev };
    return this.cache;
  }
}

// ===================================================================================================
// MAX7219 8x8 LED matrix
// ===================================================================================================
export class Max7219Device extends ProtocolDeviceBase {
  readonly busPins: readonly string[] = [];
  private readonly regs = new Uint8Array(16);
  private shift = 0;
  private prevClk = true;
  private prevCs = true;
  private rev = 0;
  private cache: MatrixDisplay | null = null;

  constructor() {
    super();
    this.minSupply = 3;
  }

  protected powerOn(): void {
    this.regs.fill(0); // shutdown mode, scan limit 0, no decode
    this.shift = 0;
    this.prevClk = this.prevCs = true;
    this.rev++;
  }

  protected override powerOff(): void {
    this.regs.fill(0);
    this.rev++;
  }

  protected run(ctx: ProtocolContext): Record<string, LogicValue> {
    const clk = ctx.high('clk');
    const cs = ctx.high('cs');
    if (clk && !this.prevClk) this.shift = ((this.shift << 1) | (ctx.high('din') ? 1 : 0)) & 0xffff;
    // LOAD/CS rising edge latches the last 16 bits
    if (cs && !this.prevCs) {
      const reg = (this.shift >> 8) & 0x0f;
      const value = this.shift & 0xff;
      if (reg !== 0 && this.regs[reg] !== value) {
        this.regs[reg] = value;
        this.rev++;
      }
    }
    this.prevClk = clk;
    this.prevCs = cs;
    return {};
  }

  /** Register file: 1..8 digits, 9 decode, 10 intensity, 11 scan limit, 12 shutdown, 15 test */
  private row(digit: number): number {
    if (this.regs[15]! & 1) return 0xff;
    if (!(this.regs[12]! & 1) || digit > (this.regs[11]! & 7)) return 0;
    const v = this.regs[digit + 1]!;
    if (!((this.regs[9]! >> digit) & 1)) return v;
    // Code B font (segments DP A B C D E F G)
    const font = [0x7e, 0x30, 0x6d, 0x79, 0x33, 0x5b, 0x5f, 0x70, 0x7f, 0x7b, 0x01, 0x4f, 0x37, 0x0e, 0x67, 0x00];
    return font[v & 0x0f]! | (v & 0x80);
  }

  display(): MatrixDisplay {
    if (this.cache?.rev === this.rev) return this.cache;
    const rows = Array.from({ length: 8 }, (_, i) => (this.powered ? this.row(i) : 0));
    this.cache = { kind: 'matrix', rev: this.rev, rows, intensity: this.regs[10]! & 0x0f };
    return this.cache;
  }
}
