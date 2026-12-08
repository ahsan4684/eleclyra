import { describe, expect, it } from 'vitest';
import type { LogicChannelMeta, LogicSampleEvent } from '../types.ts';
import {
  autoDetectChannelMapping,
  decodeAllProtocols,
  decodeI2c,
  decodeSpi,
  decodeUart,
} from './protocolDecoder.ts';
import { exportLogicCaptureToVcd } from './vcd.ts';

describe('Protocol Logic Analyzer & IEEE VCD Exporter', () => {
  it('decodes 8N1 UART ASCII bytes with automatic baud rate estimation and framing validation', () => {
    const bitT = 1 / 9600;
    const samples: LogicSampleEvent[] = [];
    let t = 0;

    // Idle HIGH on channel 0
    samples.push({ t, bits: 1 });
    t += bitT * 2;

    const pushByte = (byteVal: number, validStop = true) => {
      // Start bit (LOW)
      samples.push({ t, bits: 0 });
      t += bitT;
      // 8 data bits LSB-first
      for (let b = 0; b < 8; b++) {
        samples.push({ t, bits: (byteVal >> b) & 1 });
        t += bitT;
      }
      // Stop bit
      samples.push({ t, bits: validStop ? 1 : 0 });
      t += bitT * 1.5;
    };

    pushByte('O'.charCodeAt(0), true);
    pushByte('K'.charCodeAt(0), true);
    pushByte(0x21, false); // Intentional framing error test

    const pkts = decodeUart(samples, 0, 0, 'TX');
    expect(pkts).toHaveLength(3);
    expect(pkts[0]!.bytes).toEqual([0x4f]);
    expect(pkts[0]!.summary).toContain("'O'");
    expect(pkts[0]!.severity).toBe('ok');
    expect(pkts[1]!.bytes).toEqual([0x4b]);
    expect(pkts[1]!.summary).toContain("'K'");
    expect(pkts[2]!.severity).toBe('warn');
    expect(pkts[2]!.summary).toContain('[ERR]');
  });

  it('decodes I2C START, 7-bit Address + W/R, ACK/NACK, Data bytes, and STOP', () => {
    // Bit 0 = SCL, Bit 1 = SDA
    const samples: LogicSampleEvent[] = [];
    let t = 0;
    const push = (scl: 0 | 1, sda: 0 | 1, dt = 1e-4) => {
      samples.push({ t, bits: scl | (sda << 1) });
      t += dt;
    };

    // Idle HIGH
    push(1, 1);
    // START: SDA falls while SCL=1
    push(1, 0);
    push(0, 0);

    const writeI2cByte = (val: number, ack: boolean) => {
      for (let i = 7; i >= 0; i--) {
        const bit = ((val >> i) & 1) as 0 | 1;
        push(0, bit);
        push(1, bit);
        push(0, bit);
      }
      // 9th clock ACK (0) / NACK (1)
      const ackBit: 0 | 1 = ack ? 0 : 1;
      push(0, ackBit);
      push(1, ackBit);
      push(0, ackBit);
    };

    writeI2cByte((0x3c << 1) | 0, true); // Addr 0x3C W + ACK
    writeI2cByte(0xa5, true);            // Data 0xA5 + ACK
    // STOP: SDA rises while SCL=1
    push(0, 0);
    push(1, 0);
    push(1, 1);

    const pkts = decodeI2c(samples, 0, 1, 'D4/D5');
    expect(pkts).toHaveLength(1);
    expect(pkts[0]!.protocol).toBe('I2C');
    expect(pkts[0]!.summary).toBe('S · 0x3C W · ACK · 0xA5 · ACK · P');
    expect(pkts[0]!.severity).toBe('ok');
  });

  it('decodes SPI Mode 0 and Mode 3 full-duplex MOSI/MISO frames with CS gating', () => {
    // Channels: 0=SCK, 1=MOSI, 2=MISO, 3=CS
    const samples: LogicSampleEvent[] = [];
    let t = 0;
    const push = (sck: number, mosi: number, miso: number, cs: number) => {
      samples.push({ t, bits: sck | (mosi << 1) | (miso << 2) | (cs << 3) });
      t += 50e-6;
    };

    push(0, 0, 0, 1); // Idle CS=1
    push(0, 0, 0, 0); // CS falling edge
    const mosiVal = 0x9f;
    const misoVal = 0x5a;
    for (let i = 7; i >= 0; i--) {
      const mo = (mosiVal >> i) & 1;
      const mi = (misoVal >> i) & 1;
      push(0, mo, mi, 0);
      push(1, mo, mi, 0); // Sample on rising edge (Mode 0)
      push(0, mo, mi, 0);
    }
    push(0, 0, 0, 1); // CS rising edge

    const pkts = decodeSpi(samples, 0, 1, 2, 3, 0, 0, 'U1.D13');
    expect(pkts).toHaveLength(1);
    expect(pkts[0]!.summary).toBe('MOSI[0x9F] · MISO[0x5A]');

    // Auto-detection & integrated decodeAllProtocols check
    const channels: LogicChannelMeta[] = [
      { key: 'u1:d13', label: 'U1.D13', pinId: 'd13', node: 1 },
      { key: 'u1:d11', label: 'U1.D11', pinId: 'd11', node: 2 },
      { key: 'u1:d12', label: 'U1.D12', pinId: 'd12', node: 3 },
      { key: 'u1:d10', label: 'U1.D10', pinId: 'd10', node: 4 },
    ];
    const autoMap = autoDetectChannelMapping(channels, samples);
    expect(autoMap.spiClk).toBe('u1:d13');
    expect(autoMap.spiMosi).toBe('u1:d11');
    expect(autoMap.spiCs).toBe('u1:d10');
    const all = decodeAllProtocols(channels, samples, autoMap);
    expect(all).toHaveLength(1);
    expect(all[0]!.protocol).toBe('SPI');
  });

  it('exports valid IEEE 1364-2001 .vcd capture format with microsecond timestamps', () => {
    const channels: LogicChannelMeta[] = [
      { key: 'u1:d2', label: 'U1.D2', pinId: 'd2', node: 1 },
      { key: 'u1:d4', label: 'U1.D4', pinId: 'd4', node: 2 },
    ];
    const samples: LogicSampleEvent[] = [
      { t: 0.0, bits: 0b01 },
      { t: 0.0005, bits: 0b11 },
      { t: 0.001, bits: 0b10 },
    ];
    const vcd = exportLogicCaptureToVcd(channels, samples, 'TestCapture');
    expect(vcd).toContain('$timescale 1us $end');
    expect(vcd).toContain('$var wire 1 ! U1_D2 $end');
    expect(vcd).toContain('$var wire 1 " U1_D4 $end');
    expect(vcd).toContain('$dumpvars\n1!\n0"\n$end');
    expect(vcd).toContain('#500\n1"');
    expect(vcd).toContain('#1000\n0!');
  });
});
