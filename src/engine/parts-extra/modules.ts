import type { LogicValue } from '../types.ts';
import type { CharLcdDisplay, SegmentDisplay } from '../protocol/display.ts';
import { SpiTarget, type SpiHandler } from '../protocol/spiTarget.ts';
import { clamp, num, ProtocolDeviceBase, type ProtocolContext } from '../protocol/types.ts';

/** TM1637 display, SPI SD card, HC-05, MFRC522 and nRF24L01+. */

type Out = Record<string, LogicValue>;
const bit = (v: unknown): LogicValue => (v ? '1' : '0');

export class Tm1637Device extends ProtocolDeviceBase {
  readonly busPins = ['dio'];
  override readonly pullupPins = ['dio'];
  private ram = [0, 0, 0, 0];
  private on = false;
  private brightness = 0;
  private rev = 0;
  private prevClk = true;
  private prevDio = true;
  private active = false;
  private first = true;
  private shift = 0;
  private bits = 0;
  private addr = 0;
  private fixed = false;
  private ack = false;

  protected powerOn(): void {
    this.ram = [0, 0, 0, 0];
    this.on = this.active = this.ack = this.fixed = false;
    this.prevClk = this.prevDio = true;
    this.rev++;
  }
  protected override powerOff(): void {
    this.powerOn();
  }

  protected run(ctx: ProtocolContext): Out {
    const clk = ctx.high('clk');
    const dio = ctx.high('dio');
    if (clk && this.prevClk && dio !== this.prevDio && !this.ack) {
      // DIO moving while CLK is high: falling = start, rising = stop
      this.active = !dio;
      this.first = true;
      this.shift = this.bits = 0;
    } else if (this.active && clk && !this.prevClk && this.bits < 8) {
      this.shift |= (dio ? 1 : 0) << this.bits++;
    } else if (this.active && !clk && this.prevClk && this.bits === 8) {
      if (!this.ack) {
        this.ack = true;
        this.byte(this.shift);
      } else {
        this.ack = false;
        this.shift = this.bits = 0;
      }
    }
    this.prevClk = clk;
    this.prevDio = dio;
    return { dio: this.ack ? '0' : 'Z' };
  }

  private byte(b: number): void {
    if (!this.first) {
      if (this.addr < 4) this.ram[this.addr] = b;
      if (!this.fixed) this.addr++;
    } else if ((b & 0xc0) === 0x40) this.fixed = Boolean(b & 4);
    else if ((b & 0xc0) === 0xc0) this.addr = b & 7;
    else if ((b & 0xc0) === 0x80) {
      this.on = Boolean(b & 8);
      this.brightness = b & 7;
    }
    this.first = false;
    this.rev++;
  }

  display(): SegmentDisplay {
    return { kind: 'seg4', rev: this.rev, on: this.powered && this.on, brightness: this.brightness, digits: [...this.ram] };
  }
}

/** Mode-0 SPI target working in whole bytes: `onByte` returns the byte to shift out next. */
abstract class ByteSpiDevice extends ProtocolDeviceBase implements SpiHandler {
  readonly busPins = ['miso'];
  protected readonly csPin: string = 'cs';
  private readonly spi = new SpiTarget(this);
  private rx = 0;
  private rxBits = 0;
  private tx = 0xff;
  private txBit = 0;

  begin(): void {
    this.rx = this.rxBits = this.txBit = 0;
    this.tx = this.select();
  }
  sample(b: number): void {
    this.rx = ((this.rx << 1) | b) & 0xff;
    if (++this.rxBits === 8) {
      this.rxBits = 0;
      this.tx = this.onByte(this.rx);
      this.txBit = 0;
    }
  }
  nextBit(): number {
    return (this.tx >> (7 - (this.txBit++ & 7))) & 1;
  }
  protected abstract select(): number;
  protected abstract onByte(b: number): number;

  protected powerOn(_ctx: ProtocolContext): void {
    this.spi.reset();
  }
  protected override powerOff(): void {
    this.spi.reset();
  }
  protected run(ctx: ProtocolContext): Out {
    const m = this.spi.step(ctx.high(this.csPin), ctx.high('sck'), ctx.high('mosi'));
    return { miso: m === null ? 'Z' : bit(m) };
  }
}

/** SDHC card in SPI mode: CMD0/8/55/ACMD41/58/16, single block read (17) and write (24). */
export class SdCardDevice extends ByteSpiDevice {
  /** Non-volatile: written blocks survive power cycles */
  private readonly blocks = new Map<number, Uint8Array>();
  private cmd: number[] = [];
  private queue: number[] = [];
  private write: { block: number; data: number[]; started: boolean } | null = null;
  private idle = true;

  protected override powerOn(ctx: ProtocolContext): void {
    super.powerOn(ctx);
    this.idle = true;
    this.write = null;
    this.cmd = [];
    this.queue = [];
  }
  protected select(): number {
    return this.queue.shift() ?? 0xff;
  }
  protected onByte(b: number): number {
    const w = this.write;
    if (w) {
      if (!w.started) w.started = b === 0xfe;
      else if (w.data.push(b) === 514) {
        this.blocks.set(w.block, Uint8Array.from(w.data.slice(0, 512)));
        this.write = null;
        this.queue = [0x05, 0x00]; // data accepted, then one busy byte
      }
    } else if (this.cmd.length || (b & 0xc0) === 0x40) {
      if (this.cmd.push(b) === 6) {
        const [c, a, d, e, f] = this.cmd as [number, number, number, number, number];
        this.cmd = [];
        this.queue = [0xff, ...this.reply(c & 0x3f, ((a << 24) | (d << 16) | (e << 8) | f) >>> 0)];
      }
    }
    return this.queue.shift() ?? 0xff;
  }
  private reply(cmd: number, arg: number): number[] {
    const r1 = this.idle ? 1 : 0;
    if (cmd === 0) {
      this.idle = true;
      return [1];
    }
    if (cmd === 8) return [r1, 0, 0, 1, arg & 0xff];
    if (cmd === 55 || cmd === 16) return [r1];
    if (cmd === 41) {
      this.idle = false;
      return [0];
    }
    if (cmd === 58) return [r1, 0xc0, 0xff, 0x80, 0];
    if (cmd === 17) return [0, 0xff, 0xfe, ...(this.blocks.get(arg) ?? new Uint8Array(512)), 0xff, 0xff];
    if (cmd === 24) {
      this.write = { block: arg, data: [], started: false };
      return [0];
    }
    return [r1 | 4]; // illegal command
  }
}

/** MFRC522: register file, FIFO and the REQA / anticollision exchange with one virtual card. */
export class Rc522Device extends ByteSpiDevice {
  protected override readonly csPin = 'sda';
  private regs = new Uint8Array(64);
  private fifo: number[] = [];
  private addr: number | null = null;
  private card = false;
  private uid = [0xde, 0xad, 0xbe, 0xef];

  private reset(): void {
    this.regs.fill(0);
    this.regs[0x37] = 0x92; // VersionReg
    this.fifo = [];
  }
  protected override powerOn(ctx: ProtocolContext): void {
    super.powerOn(ctx);
    this.reset();
  }
  protected override run(ctx: ProtocolContext): Out {
    this.card = Boolean(ctx.props.cardPresent);
    const hex = String(ctx.props.cardUid ?? '').replace(/[^0-9a-f]/gi, '');
    if (hex.length >= 8) this.uid = [0, 2, 4, 6].map((i) => parseInt(hex.slice(i, i + 2), 16));
    if (!ctx.high('rst')) {
      this.reset();
      return { miso: 'Z' };
    }
    return super.run(ctx);
  }
  protected select(): number {
    this.addr = null;
    return 0;
  }
  protected onByte(b: number): number {
    if (this.addr === null) {
      this.addr = b;
      return b & 0x80 ? this.read((b >> 1) & 0x3f) : 0;
    }
    if (this.addr & 0x80) return b & 0x80 ? this.read((b >> 1) & 0x3f) : 0;
    this.writeReg((this.addr >> 1) & 0x3f, b);
    return 0;
  }
  private read(reg: number): number {
    if (reg === 0x09) return this.fifo.shift() ?? 0;
    if (reg === 0x0a) return this.fifo.length;
    return this.regs[reg]!;
  }
  private writeReg(reg: number, v: number): void {
    if (reg === 0x09) {
      if (this.fifo.length < 64) this.fifo.push(v);
    } else if (reg === 0x0a) {
      if (v & 0x80) this.fifo = [];
    } else if (reg === 0x04) {
      this.regs[4] = v & 0x80 ? this.regs[4]! | (v & 0x7f) : this.regs[4]! & ~v;
    } else if (reg === 0x01 && (v & 0x0f) === 0x0f) this.reset();
    else {
      this.regs[reg] = v;
      if (reg === 0x0d && v & 0x80 && (this.regs[1]! & 0x0f) === 0x0c) this.transceive();
    }
  }
  private transceive(): void {
    const [c, n] = this.fifo;
    let reply: number[] | null = null;
    if (this.card && (c === 0x26 || c === 0x52)) reply = [0x04, 0x00];
    else if (this.card && c === 0x93 && n === 0x20) reply = [...this.uid, this.uid.reduce((x, y) => x ^ y, 0)];
    this.fifo = reply ?? [];
    this.regs[4]! |= reply ? 0x30 : 0x01; // RxIRq + IdleIRq, or TimerIRq when nothing answers
  }
}

/** nRF24L01+: SPI registers and FIFOs. The air link is virtual: a peer that ACKs, and a text it sends. */
export class Nrf24Device extends ByteSpiDevice {
  protected override readonly csPin = 'csn';
  private regs = new Map<number, number[]>();
  private status = 0;
  private cmd: number | null = null;
  private data: number[] = [];
  private txFifo: number[] | null = null;
  private rxFifo: number[] = [];
  private sentAt: number | null = null;
  private heard = '';

  protected override powerOn(ctx: ProtocolContext): void {
    super.powerOn(ctx);
    this.regs = new Map([[0x00, [0x08]], [0x01, [0x3f]], [0x05, [2]], [0x06, [0x0e]]]);
    this.status = 0;
    this.txFifo = null;
    this.rxFifo = [];
    this.heard = '';
    this.sentAt = null;
  }
  private reg(r: number): number[] {
    if (r === 0x07) return [this.status | (this.rxFifo.length ? 0 : 0x0e)];
    if (r === 0x17) return [(this.rxFifo.length ? 0 : 1) | (this.txFifo ? 0 : 0x10)];
    return this.regs.get(r) ?? [0];
  }
  protected select(): number {
    this.cmd = null;
    this.data = [];
    return this.reg(0x07)[0]!;
  }
  protected onByte(b: number): number {
    if (this.cmd === null) {
      this.cmd = b;
      if (b === 0xe1) this.txFifo = null;
      if (b === 0xe2) this.rxFifo = [];
    } else {
      this.data.push(b);
      if (this.cmd >= 0x20 && this.cmd < 0x40) {
        const r = this.cmd & 0x1f;
        if (r === 0x07) this.status &= ~(b & 0x70);
        else this.regs.set(r, [...this.data]);
      } else if (this.cmd === 0xa0) this.txFifo = [...this.data];
    }
    if (this.cmd! < 0x20) return this.reg(this.cmd!)[this.data.length] ?? 0;
    if (this.cmd === 0x61) return this.rxFifo.shift() ?? 0;
    return 0;
  }
  protected override run(ctx: ProtocolContext): Out {
    const out = super.run(ctx);
    const config = this.reg(0)[0]!;
    const active = ctx.high('ce') && Boolean(config & 2);
    if (active && !(config & 1) && this.txFifo && !(this.status & 0x10)) {
      this.sentAt ??= ctx.t;
      if (ctx.t - this.sentAt >= 300e-6) {
        const ok = ctx.props.peerAcks !== false;
        this.status |= ok ? 0x20 : 0x10; // TX_DS or MAX_RT
        if (ok) this.txFifo = null;
        this.sentAt = null;
      }
    }
    const text = String(ctx.props.rxText ?? '');
    if (active && config & 1 && text !== this.heard) {
      this.heard = text;
      if (text) {
        this.rxFifo = [...text.slice(0, 32)].map((c) => c.charCodeAt(0) & 0xff);
        this.status |= 0x40; // RX_DR
      }
    }
    return { ...out, irq: bit(!(this.status & 0x70 & ~config)) };
  }
}

/**
 * HC-05 paired with a virtual phone: what the phone sends appears on TXD, what arrives on RXD is shown on the
 * phone screen. With EN high it is in AT command mode.
 */
export class Hc05Device extends ProtocolDeviceBase {
  readonly busPins = ['txd', 'state'];
  private prevRx = true;
  private rxStart: number | null = null;
  private rxBit = 0;
  private rxByte = 0;
  private line = '';
  private screen = '';
  private txQueue: number[] = [];
  private txStart: number | null = null;
  private said = '';
  private rev = 0;

  protected powerOn(): void {
    this.prevRx = true;
    this.rxStart = this.txStart = null;
    this.line = this.screen = this.said = '';
    this.txQueue = [];
    this.rev++;
  }

  protected run(ctx: ProtocolContext): Out {
    const at = ctx.high('en');
    const baud = clamp(num(ctx.props.baud, 9600), 1200, 115200);
    const T = 1 / baud;
    const paired = ctx.props.paired !== false;

    const rx = ctx.high('rxd');
    if (this.rxStart !== null) {
      // sample each data bit at its middle
      while (this.rxBit < 8 && ctx.t >= this.rxStart + (1.5 + this.rxBit) * T) this.rxByte |= (this.prevRx ? 1 : 0) << this.rxBit++;
      if (this.rxBit === 8 && ctx.t >= this.rxStart + 9.5 * T) {
        this.rxStart = null;
        this.received(this.rxByte, at, paired);
      }
    }
    if (this.rxStart === null && this.prevRx && !rx) {
      this.rxStart = ctx.t;
      this.rxBit = this.rxByte = 0;
    }
    this.prevRx = rx;

    const say = String(ctx.props.phoneSends ?? '');
    if (paired && !at && say !== this.said) {
      this.said = say;
      this.txQueue.push(...[...say].map((c) => c.charCodeAt(0) & 0xff));
    }
    let tx = true;
    if (this.txStart !== null && ctx.t >= this.txStart + 10 * T) {
      this.txStart = null;
      this.txQueue.shift();
    }
    if (this.txStart === null && this.txQueue.length) this.txStart = ctx.t;
    if (this.txStart !== null) {
      const n = Math.floor((ctx.t - this.txStart) / T);
      tx = n === 0 ? false : n > 8 ? true : Boolean((this.txQueue[0]! >> (n - 1)) & 1);
    }
    return { txd: bit(tx), state: bit(paired) };
  }

  private received(byte: number, at: boolean, paired: boolean): void {
    if (at) {
      this.line += String.fromCharCode(byte);
      if (byte === 10) {
        const reply = /^AT(\+\w+.*)?\r?\n$/.test(this.line) ? 'OK\r\n' : 'ERROR:(0)\r\n';
        this.txQueue.push(...[...reply].map((c) => c.charCodeAt(0)));
        this.line = '';
      }
    } else if (paired) {
      this.screen = (this.screen + String.fromCharCode(byte)).slice(-64);
      this.rev++;
    }
  }

  display(): CharLcdDisplay {
    const text = this.screen.replace(/\r/g, '').split('\n').join(' ').slice(-32).padEnd(32);
    return {
      kind: 'charlcd',
      rev: this.rev,
      on: this.powered,
      backlight: true,
      lines: [text.slice(0, 16), text.slice(16)],
      codes: [...text].map((c) => Math.max(32, c.charCodeAt(0))),
      cgram: [],
      cursor: null,
    };
  }
}
