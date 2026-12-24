import type { LogicValue } from '../types.ts';
import type { CharLcdDisplay } from '../protocol/display.ts';
import { SpiTarget, type SpiHandler } from '../protocol/spiTarget.ts';
import { clamp, num, ProtocolDeviceBase, type ProtocolContext } from '../protocol/types.ts';

/** SIM800L, 433 MHz transmitter and receiver, SX1278 LoRa. The far end of every link is virtual. */

type Out = Record<string, LogicValue>;
const bit = (v: unknown): LogicValue => (v ? '1' : '0');
const codes = (text: string): number[] => [...text].map((c) => c.charCodeAt(0) & 0xff);

/** 8N1 serial in and out, derived from absolute time */
class Uart {
  private prev = true;
  private rxStart: number | null = null;
  private rxBit = 0;
  private rxByte = 0;
  private txStart: number | null = null;
  private queue: number[] = [];

  send(text: string): void {
    this.queue.push(...codes(text));
  }

  receive(level: boolean, t: number, T: number, onByte: (b: number) => void): void {
    if (this.rxStart !== null) {
      while (this.rxBit < 8 && t >= this.rxStart + (1.5 + this.rxBit) * T) this.rxByte |= (this.prev ? 1 : 0) << this.rxBit++;
      if (this.rxBit === 8 && t >= this.rxStart + 9.5 * T) {
        this.rxStart = null;
        onByte(this.rxByte);
      }
    }
    if (this.rxStart === null && this.prev && !level) {
      this.rxStart = t;
      this.rxBit = this.rxByte = 0;
    }
    this.prev = level;
  }

  transmit(t: number, T: number): boolean {
    if (this.txStart !== null && t >= this.txStart + 10 * T) {
      this.txStart = null;
      this.queue.shift();
    }
    if (this.txStart === null && this.queue.length) this.txStart = t;
    if (this.txStart === null) return true;
    const n = Math.floor((t - this.txStart) / T);
    return n === 0 ? false : n > 8 ? true : Boolean((this.queue[0]! >> (n - 1)) & 1);
  }
}

const bitTime = (ctx: ProtocolContext): number => 1 / clamp(num(ctx.props.baud, 9600), 300, 115200);

function textScreen(text: string, rev: number, on: boolean): CharLcdDisplay {
  const shown = text.replace(/[\r\n]+/g, ' ').slice(-32).padEnd(32);
  return {
    kind: 'charlcd',
    rev,
    on,
    backlight: true,
    lines: [shown.slice(0, 16), shown.slice(16)],
    codes: [...shown].map((c) => Math.max(32, c.charCodeAt(0))),
    cgram: [],
    cursor: null,
  };
}

/** AT command modem. SMS text typed after AT+CMGS is shown on the far phone; `phoneSends` arrives as an SMS. */
export class Sim800Device extends ProtocolDeviceBase {
  readonly busPins = ['txd', 'ring', 'rst'];
  override readonly intrinsicPullupPins = ['rst'];
  private uart = new Uart();
  private line = '';
  private sms: string | null = null;
  private screen = '';
  private said = '';
  private ringUntil = 0;
  private rev = 0;

  protected powerOn(): void {
    this.uart = new Uart();
    this.line = this.screen = this.said = '';
    this.sms = null;
    this.ringUntil = 0;
    this.rev++;
  }

  protected run(ctx: ProtocolContext): Out {
    if (!ctx.high('rst')) {
      this.powerOn();
      return { txd: '1', ring: '1', rst: 'Z' };
    }
    const T = bitTime(ctx);
    this.uart.receive(ctx.high('rxd'), ctx.t, T, (b) => this.byte(b));
    const say = String(ctx.props.phoneSends ?? '');
    if (say !== this.said) {
      this.said = say;
      if (say) {
        this.uart.send(`\r\n+CMT: "+10000000000"\r\n${say}\r\n`);
        this.ringUntil = ctx.t + 0.12;
      }
    }
    return { txd: bit(this.uart.transmit(ctx.t, T)), ring: bit(ctx.t >= this.ringUntil), rst: 'Z' };
  }

  private byte(b: number): void {
    if (this.sms !== null) {
      if (b === 0x1a) {
        this.screen = this.sms;
        this.sms = null;
        this.rev++;
        this.uart.send('\r\n+CMGS: 1\r\n\r\nOK\r\n');
      } else if (b === 0x1b) {
        this.sms = null;
        this.uart.send('\r\nOK\r\n');
      } else this.sms += String.fromCharCode(b);
      return;
    }
    if (b !== 13) {
      if (b !== 10) this.line += String.fromCharCode(b);
      return;
    }
    const cmd = this.line.trim().toUpperCase();
    this.line = '';
    if (!cmd) return;
    if (cmd.startsWith('AT+CMGS=')) {
      this.sms = '';
      this.uart.send('\r\n> ');
      return;
    }
    const info =
      cmd === 'AT+CSQ' ? '+CSQ: 20,0' : cmd === 'AT+CREG?' ? '+CREG: 0,1' : cmd === 'AT+CPIN?' ? '+CPIN: READY' : cmd === 'ATI' ? 'SIM800 R14.18' : '';
    const known = info !== '' || /^(AT|ATE[01]|ATH|ATA|ATD[0-9+*#]+;|AT\+CMGF=[01]|AT\+CNMI=.*|AT&W)$/.test(cmd);
    this.uart.send(known ? `\r\n${info ? `${info}\r\n\r\n` : ''}OK\r\n` : '\r\nERROR\r\n');
  }

  display(): CharLcdDisplay {
    return textScreen(this.screen, this.rev, this.powered);
  }
}

/** 433 MHz OOK receiver module: a virtual remote sends the text set here, as serial data on DATA. */
export class Rf433RxDevice extends ProtocolDeviceBase {
  readonly busPins = ['data'];
  private uart = new Uart();
  private said = '';

  protected powerOn(): void {
    this.uart = new Uart();
    this.said = '';
  }

  protected run(ctx: ProtocolContext): Out {
    const say = String(ctx.props.remoteSends ?? '');
    if (say !== this.said) {
      this.said = say;
      this.uart.send(say);
    }
    // idle low, like the data line of a receiver with no carrier; a start bit is therefore a high pulse
    return { data: bit(!this.uart.transmit(ctx.t, bitTime(ctx))) };
  }
}

/** 433 MHz OOK transmitter: what is keyed into DATA (idle low) shows up on a virtual receiver. */
export class Rf433TxDevice extends ProtocolDeviceBase {
  readonly busPins: readonly string[] = [];
  private uart = new Uart();
  private screen = '';
  private rev = 0;

  protected powerOn(): void {
    this.uart = new Uart();
    this.screen = '';
    this.rev++;
  }

  protected run(ctx: ProtocolContext): Out {
    this.uart.receive(!ctx.high('data'), ctx.t, bitTime(ctx), (b) => {
      this.screen = (this.screen + String.fromCharCode(b)).slice(-64);
      this.rev++;
    });
    return {};
  }

  display(): CharLcdDisplay {
    return textScreen(this.screen, this.rev, this.powered);
  }
}

const OP_MODE = 0x01;
const FIFO = 0x00;
const FIFO_PTR = 0x0d;
const TX_BASE = 0x0e;
const RX_BASE = 0x0f;
const RX_CURRENT = 0x10;
const IRQ_MASK = 0x11;
const IRQ_FLAGS = 0x12;
const RX_BYTES = 0x13;
const PAYLOAD_LEN = 0x22;
const DIO_MAPPING = 0x40;
const VERSION = 0x42;

/** SX1278 in LoRa mode: SPI register file, 256 byte FIFO, TX done and RX done on the flags and DIO0. */
export class LoraDevice extends ProtocolDeviceBase implements SpiHandler {
  readonly busPins = ['miso', 'dio0', 'rst'];
  override readonly intrinsicPullupPins = ['rst'];
  private readonly spi = new SpiTarget(this);
  private regs = new Uint8Array(128);
  private fifo = new Uint8Array(256);
  private addr: number | null = null;
  private rx = 0;
  private rxBits = 0;
  private tx = 0;
  private txBit = 0;
  private txDoneAt: number | null = null;
  private heard = '';
  private screen = '';
  private rev = 0;

  private reset(): void {
    this.regs.fill(0);
    this.regs[OP_MODE] = 0x09;
    this.regs[TX_BASE] = 0x80;
    this.regs[PAYLOAD_LEN] = 1;
    this.regs[VERSION] = 0x12;
    this.txDoneAt = null;
    this.heard = '';
  }

  protected powerOn(): void {
    this.spi.reset();
    this.fifo.fill(0);
    this.reset();
    this.screen = '';
    this.rev++;
  }
  protected override powerOff(): void {
    this.spi.reset();
  }

  begin(): void {
    this.addr = null;
    this.rx = this.rxBits = this.txBit = this.tx = 0;
  }
  sample(b: number): void {
    this.rx = ((this.rx << 1) | b) & 0xff;
    if (++this.rxBits === 8) {
      this.rxBits = 0;
      this.txBit = 0;
      this.tx = this.byte(this.rx);
    }
  }
  nextBit(): number {
    return (this.tx >> (7 - (this.txBit++ & 7))) & 1;
  }

  /** Handles one received byte and returns the byte to shift out next */
  private byte(b: number): number {
    if (this.addr === null) {
      this.addr = b;
      return b & 0x80 ? 0 : this.read(b & 0x7f);
    }
    const reg = this.addr & 0x7f;
    const write = Boolean(this.addr & 0x80);
    if (write) this.write(reg, b);
    if (reg !== FIFO) this.addr = (this.addr & 0x80) | ((reg + 1) & 0x7f);
    return write ? 0 : this.read(this.addr & 0x7f);
  }

  private read(reg: number): number {
    if (reg !== FIFO) return this.regs[reg]!;
    const v = this.fifo[this.regs[FIFO_PTR]!]!;
    this.regs[FIFO_PTR] = (this.regs[FIFO_PTR]! + 1) & 0xff;
    return v;
  }

  private write(reg: number, v: number): void {
    if (reg === FIFO) {
      this.fifo[this.regs[FIFO_PTR]!] = v;
      this.regs[FIFO_PTR] = (this.regs[FIFO_PTR]! + 1) & 0xff;
    } else if (reg === IRQ_FLAGS) {
      this.regs[reg]! &= ~v;
    } else if (reg !== VERSION) {
      this.regs[reg] = v;
      if (reg === OP_MODE && (v & 7) === 3) this.txDoneAt = this.now + 2e-3;
    }
  }

  protected run(ctx: ProtocolContext): Out {
    if (!ctx.high('rst')) {
      this.reset();
      return { miso: 'Z', dio0: '0', rst: 'Z' };
    }
    const m = this.spi.step(ctx.high('nss'), ctx.high('sck'), ctx.high('mosi'));
    const mode = this.regs[OP_MODE]! & 7;
    if (this.txDoneAt !== null && ctx.t >= this.txDoneAt) {
      this.txDoneAt = null;
      const base = this.regs[TX_BASE]!;
      this.screen = String.fromCharCode(...this.fifo.slice(base, base + this.regs[PAYLOAD_LEN]!)).slice(-64);
      this.rev++;
      this.regs[IRQ_FLAGS]! |= 0x08;
      this.regs[OP_MODE] = (this.regs[OP_MODE]! & ~7) | 1;
    }
    const text = String(ctx.props.rxText ?? '');
    if ((mode === 5 || mode === 6) && text !== this.heard) {
      this.heard = text;
      if (text) {
        const data = codes(text.slice(0, 128));
        const base = this.regs[RX_BASE]!;
        data.forEach((c, i) => (this.fifo[(base + i) & 0xff] = c));
        this.regs[RX_CURRENT] = base;
        this.regs[RX_BYTES] = data.length;
        this.regs[IRQ_FLAGS]! |= 0x40;
      }
    }
    // DIO0 mapping: 00 = RxDone, 01 = TxDone
    const source = this.regs[DIO_MAPPING]! >> 6 === 1 ? 0x08 : 0x40;
    const dio0 = Boolean(this.regs[IRQ_FLAGS]! & source & ~this.regs[IRQ_MASK]!);
    return { miso: m === null ? 'Z' : bit(m), dio0: bit(dio0), rst: 'Z' };
  }

  display(): CharLcdDisplay {
    return textScreen(this.screen, this.rev, this.powered);
  }
}
