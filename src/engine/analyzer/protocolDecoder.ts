import type {
  DecodedProtocolPacket,
  LogicChannelMapping,
  LogicChannelMeta,
  LogicSampleEvent,
} from '../types.ts';

function readBit(bits: number, chIdx: number): 0 | 1 {
  return ((bits >>> chIdx) & 1) as 0 | 1;
}

function formatHex(byte: number): string {
  return `0x${(byte & 0xff).toString(16).toUpperCase().padStart(2, '0')}`;
}

function printableAscii(byte: number): string {
  const b = byte & 0xff;
  if (b === 10) return '\\n';
  if (b === 13) return '\\r';
  if (b >= 32 && b <= 126) return String.fromCharCode(b);
  return '·';
}

/**
 * Samples a single channel's piecewise-constant step waveform at timestamp `t`
 * using binary search over ordered change events.
 */
export function sampleChannelAt(
  samples: LogicSampleEvent[],
  chIdx: number,
  t: number,
  hintStart = 0,
): 0 | 1 {
  if (samples.length === 0 || chIdx < 0) return 0;
  if (t <= samples[0]!.t) return readBit(samples[0]!.bits, chIdx);
  const n = samples.length;
  if (t >= samples[n - 1]!.t) return readBit(samples[n - 1]!.bits, chIdx);

  let lo = Math.max(0, Math.min(n - 1, hintStart));
  let hi = n - 1;
  if (samples[lo]!.t > t) lo = 0;

  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (samples[mid]!.t <= t) lo = mid;
    else hi = mid - 1;
  }
  return readBit(samples[lo]!.bits, chIdx);
}

/**
 * Estimates UART baud rate from shortest non-glitch pulse duration on TX/RX.
 */
export function estimateUartBaud(samples: LogicSampleEvent[], chIdx: number): number {
  if (samples.length < 3 || chIdx < 0) return 9600;
  let prev = readBit(samples[0]!.bits, chIdx);
  let lastEdgeT = samples[0]!.t;
  let minPulse = Infinity;
  let transitions = 0;

  for (let i = 1; i < samples.length; i++) {
    const val = readBit(samples[i]!.bits, chIdx);
    if (val !== prev) {
      if (transitions > 0) {
        const dt = samples[i]!.t - lastEdgeT;
        if (dt >= 5e-6 && dt < minPulse) {
          minPulse = dt;
        }
      }
      lastEdgeT = samples[i]!.t;
      prev = val;
      transitions++;
    }
  }

  if (!Number.isFinite(minPulse) || minPulse <= 0) return 9600;
  const est = 1 / minPulse;
  const standardBauds = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200];
  for (const b of standardBauds) {
    if (Math.abs(est - b) / b < 0.12) return b;
  }
  return Math.round(est);
}

/**
 * Real 8N1 RS-232/TTL UART asynchronous decoder operating directly on digital pin transitions.
 */
export function decodeUart(
  samples: LogicSampleEvent[],
  chIdx: number,
  baudRate: number,
  channelLabel: string,
): DecodedProtocolPacket[] {
  if (samples.length < 2 || chIdx < 0) return [];
  const baud = baudRate > 0 ? baudRate : estimateUart(samples, chIdx);
  const bitT = 1 / baud;
  const packets: DecodedProtocolPacket[] = [];

  let prev = readBit(samples[0]!.bits, chIdx);
  let idx = 1;
  let pktId = 0;
  const maxT = samples[samples.length - 1]!.t;

  while (idx < samples.length) {
    const cur = readBit(samples[idx]!.bits, chIdx);
    const tEdge = samples[idx]!.t;

    // Falling edge 1 -> 0 marks potential UART start bit
    if (prev === 1 && cur === 0) {
      const startMidT = tEdge + bitT * 0.5;
      if (tEdge + bitT * 9.0 > maxT + 1e-9) break;

      const startLevel = sampleChannelAt(samples, chIdx, startMidT, idx);
      if (startLevel === 0) {
        let byteVal = 0;
        for (let b = 0; b < 8; b++) {
          const sampleT = tEdge + bitT * (1.5 + b);
          const bit = sampleChannelAt(samples, chIdx, sampleT, idx);
          byteVal |= bit << b;
        }
        const stopT = tEdge + bitT * 9.5;
        const stopLevel = sampleChannelAt(samples, chIdx, stopT, idx);
        const tEnd = tEdge + bitT * 10;
        const framingOk = stopLevel === 1;

        packets.push({
          id: `uart_${channelLabel}_${pktId++}`,
          protocol: 'UART',
          tStart: tEdge,
          tEnd,
          summary: `${formatHex(byteVal)} '${printableAscii(byteVal)}'${framingOk ? '' : ' [ERR]'}`,
          details: `8N1 @ ${Math.round(baud)} baud · Byte ${formatHex(byteVal)} ('${printableAscii(byteVal)}')${framingOk ? '' : ' · Stop-bit framing error'}`,
          channelLabel,
          severity: framingOk ? 'ok' : 'warn',
          bytes: [byteVal],
        });

        // Skip past stop bit
        while (idx < samples.length && samples[idx]!.t < tEdge + bitT * 9.2) {
          prev = readBit(samples[idx]!.bits, chIdx);
          idx++;
        }
        if (idx < samples.length) {
          prev = readBit(samples[idx - 1]!.bits, chIdx);
        }
        continue;
      }
    }
    prev = cur;
    idx++;
  }

  return packets;
}

function estimateUart(samples: LogicSampleEvent[], chIdx: number): number {
  return estimateUartBaud(samples, chIdx);
}

/**
 * Real synchronous I2C decoder: detects START (SDA↓ on SCL=1), STOP (SDA↑ on SCL=1),
 * 7-bit Address + R/W on first byte, subsequent Data bytes, and 9th-bit ACK/NACK.
 */
export function decodeI2c(
  samples: LogicSampleEvent[],
  sclIdx: number,
  sdaIdx: number,
  channelLabel: string,
): DecodedProtocolPacket[] {
  if (samples.length < 2 || sclIdx < 0 || sdaIdx < 0) return [];
  const packets: DecodedProtocolPacket[] = [];

  let prevScl = readBit(samples[0]!.bits, sclIdx);
  let prevSda = readBit(samples[0]!.bits, sdaIdx);

  let inTx = false;
  let txStartT = 0;
  let bitCount = 0;
  let shiftByte = 0;
  let txTokens: string[] = [];
  let txBytes: number[] = [];
  let isAddrByte = true;
  let pktId = 0;
  let warn = false;

  const flushTx = (tEnd: number) => {
    if (!inTx) return;
    if (txTokens.length > 0) {
      packets.push({
        id: `i2c_${pktId++}`,
        protocol: 'I2C',
        tStart: txStartT,
        tEnd,
        summary: `${txTokens.join(' · ')} · P`,
        details: `I2C Transaction: ${txTokens.join(' → ')} → STOP`,
        channelLabel,
        severity: warn ? 'warn' : 'ok',
        bytes: [...txBytes],
      });
    }
    inTx = false;
    bitCount = 0;
    shiftByte = 0;
    txTokens = [];
    txBytes = [];
    isAddrByte = true;
    warn = false;
  };

  for (let i = 1; i < samples.length; i++) {
    const s = samples[i]!;
    const scl = readBit(s.bits, sclIdx);
    const sda = readBit(s.bits, sdaIdx);

    // STOP: SDA rising while SCL stayed HIGH
    if (prevScl === 1 && scl === 1 && prevSda === 0 && sda === 1) {
      flushTx(s.t);
      prevScl = scl;
      prevSda = sda;
      continue;
    }

    // START or Repeated START: SDA falling while SCL stayed HIGH
    if (prevScl === 1 && scl === 1 && prevSda === 1 && sda === 0) {
      if (inTx && txTokens.length > 0) {
        txTokens.push('Sr');
      } else {
        txStartT = s.t;
        txTokens = ['S'];
        txBytes = [];
        warn = false;
      }
      inTx = true;
      bitCount = 0;
      shiftByte = 0;
      isAddrByte = true;
      prevScl = scl;
      prevSda = sda;
      continue;
    }

    // Data/ACK bit sampled on SCL rising edge
    if (inTx && prevScl === 0 && scl === 1) {
      if (bitCount < 8) {
        shiftByte = (shiftByte << 1) | sda;
        bitCount++;
      } else {
        const ack = sda === 0;
        if (!ack) warn = true;
        if (isAddrByte) {
          const addr7 = (shiftByte >> 1) & 0x7f;
          const rw = (shiftByte & 1) === 1 ? 'R' : 'W';
          txTokens.push(`0x${addr7.toString(16).toUpperCase().padStart(2, '0')} ${rw}`);
          isAddrByte = false;
        } else {
          txTokens.push(formatHex(shiftByte));
        }
        txBytes.push(shiftByte);
        txTokens.push(ack ? 'ACK' : 'NACK');
        bitCount = 0;
        shiftByte = 0;
      }
    }

    prevScl = scl;
    prevSda = sda;
  }

  return packets;
}

/**
 * Real synchronous SPI decoder supporting Modes 0..3 (CPOL/CPHA), CS gating, and MOSI/MISO capture.
 */
export function decodeSpi(
  samples: LogicSampleEvent[],
  clkIdx: number,
  mosiIdx: number,
  misoIdx: number,
  csIdx: number,
  cpol: 0 | 1,
  cpha: 0 | 1,
  channelLabel: string,
): DecodedProtocolPacket[] {
  if (samples.length < 2 || clkIdx < 0 || (mosiIdx < 0 && misoIdx < 0)) return [];
  const sampleOnRising = cpol === cpha;
  const packets: DecodedProtocolPacket[] = [];

  let prevClk = readBit(samples[0]!.bits, clkIdx);
  let prevCs: 0 | 1 = csIdx >= 0 ? readBit(samples[0]!.bits, csIdx) : 0;

  let active = prevCs === 0;
  let frameStartT = samples[0]!.t;
  let bitCount = 0;
  let mosiReg = 0;
  let misoReg = 0;
  let mosiBytes: number[] = [];
  let misoBytes: number[] = [];
  let pktId = 0;

  const emitFrame = (tEnd: number) => {
    if (mosiBytes.length === 0 && misoBytes.length === 0) return;
    const mosiStr = mosiIdx >= 0 ? `MOSI[${mosiBytes.map(formatHex).join(' ')}]` : '';
    const misoStr = misoIdx >= 0 ? `MISO[${misoBytes.map(formatHex).join(' ')}]` : '';
    const parts = [mosiStr, misoStr].filter(Boolean);
    packets.push({
      id: `spi_${pktId++}`,
      protocol: 'SPI',
      tStart: frameStartT,
      tEnd,
      summary: parts.join(' · '),
      details: `SPI Mode ${cpol * 2 + cpha} · ${parts.join(' | ')} (${mosiBytes.length || misoBytes.length}B)`,
      channelLabel,
      severity: 'ok',
      bytes: mosiBytes.length > 0 ? [...mosiBytes] : [...misoBytes],
    });
    mosiBytes = [];
    misoBytes = [];
  };

  for (let i = 1; i < samples.length; i++) {
    const s = samples[i]!;
    const clk = readBit(s.bits, clkIdx);
    const cs: 0 | 1 = csIdx >= 0 ? readBit(s.bits, csIdx) : 0;

    if (csIdx >= 0 && prevCs === 1 && cs === 0) {
      active = true;
      frameStartT = s.t;
      bitCount = 0;
      mosiReg = 0;
      misoReg = 0;
      mosiBytes = [];
      misoBytes = [];
    } else if (csIdx >= 0 && prevCs === 0 && cs === 1) {
      emitFrame(s.t);
      active = false;
      bitCount = 0;
    }

    const isSampleEdge = sampleOnRising
      ? prevClk === 0 && clk === 1
      : prevClk === 1 && clk === 0;

    if (active && isSampleEdge) {
      if (bitCount === 0 && csIdx < 0 && mosiBytes.length === 0 && misoBytes.length === 0) {
        frameStartT = s.t;
      }
      if (mosiIdx >= 0) mosiReg = (mosiReg << 1) | readBit(s.bits, mosiIdx);
      if (misoIdx >= 0) misoReg = (misoReg << 1) | readBit(s.bits, misoIdx);
      bitCount++;
      if (bitCount === 8) {
        if (mosiIdx >= 0) mosiBytes.push(mosiReg & 0xff);
        if (misoIdx >= 0) misoBytes.push(misoReg & 0xff);
        bitCount = 0;
        mosiReg = 0;
        misoReg = 0;
        // Without CS line, emit per-byte packets immediately
        if (csIdx < 0) {
          emitFrame(s.t);
        }
      }
    }

    prevClk = clk;
    prevCs = cs;
  }

  return packets;
}

/**
 * Automatically maps live digital channels to UART, I2C, and SPI decoders based on pin IDs/labels
 * and observed edge activity.
 */
export function autoDetectChannelMapping(
  channels: LogicChannelMeta[],
  samples: LogicSampleEvent[],
): LogicChannelMapping {
  const edgeCounts = new Array<number>(channels.length).fill(0);
  for (let i = 1; i < samples.length; i++) {
    const diff = samples[i]!.bits ^ samples[i - 1]!.bits;
    for (let c = 0; c < channels.length; c++) {
      if ((diff >>> c) & 1) edgeCounts[c]!++;
    }
  }

  const pickByPatterns = (patterns: RegExp[], requireEdgesForFallback = 0): string | null => {
    for (let pIdx = 0; pIdx < patterns.length; pIdx++) {
      const pat = patterns[pIdx]!;
      const minEdges = pIdx === 0 ? 0 : requireEdgesForFallback;
      let best: { key: string; edges: number } | null = null;
      for (let i = 0; i < channels.length; i++) {
        const ch = channels[i]!;
        if (pat.test(ch.label) || pat.test(ch.pinId)) {
          const edges = edgeCounts[i] ?? 0;
          if (edges < minEdges) continue;
          if (!best || edges > best.edges) {
            best = { key: ch.key, edges };
          }
        }
      }
      if (best) return best.key;
    }
    return null;
  };

  const spiMosi = pickByPatterns([/\bmosi\b|\bsdi\b/i, /\bd11\b/i], 2);
  const spiMiso = pickByPatterns([/\bmiso\b|\bsdo\b/i, /\bd12\b/i], 2);
  const hasSpiData = Boolean(spiMosi || spiMiso);
  const i2cSda = pickByPatterns([/\bsda\b/i, /\bd5\b/i], 2);
  const i2cScl = i2cSda ? pickByPatterns([/\bscl\b/i, /\bd4\b/i], 2) : null;

  return {
    uartTx: pickByPatterns([/\buart.?tx\b|\btxd?\b/i, /\bd2\b/i], 4),
    uartRx: pickByPatterns([/\buart.?rx\b|\brxd?\b/i, /\bd3\b/i], 4),
    uartBaud: 0, // Auto-detect baud
    i2cScl,
    i2cSda,
    spiClk: hasSpiData ? pickByPatterns([/\bsck\b|\bsclk\b|\bspi.?clk\b/i, /\bd13\b/i], 2) : null,
    spiMosi,
    spiMiso,
    spiCs: hasSpiData ? pickByPatterns([/\bcs\b|\bss\b|\bnss\b/i, /\bd10\b/i], 1) : null,
    spiCpol: 0,
    spiCpha: 0,
  };
}

/**
 * Runs all configured protocol decoders over the captured logic trace and returns packets sorted by time.
 */
export function decodeAllProtocols(
  channels: LogicChannelMeta[],
  samples: LogicSampleEvent[],
  mapping: LogicChannelMapping,
): DecodedProtocolPacket[] {
  if (channels.length === 0 || samples.length < 2) return [];
  const keyToIdx = new Map<string, number>();
  channels.forEach((c, idx) => keyToIdx.set(c.key, idx));

  const getIdx = (key: string | null): number => (key ? (keyToIdx.get(key) ?? -1) : -1);
  const out: DecodedProtocolPacket[] = [];

  const txIdx = getIdx(mapping.uartTx);
  if (txIdx >= 0) {
    out.push(
      ...decodeUart(
        samples,
        txIdx,
        mapping.uartBaud,
        `TX (${channels[txIdx]!.label})`,
      ),
    );
  }

  const rxIdx = getIdx(mapping.uartRx);
  if (rxIdx >= 0 && rxIdx !== txIdx) {
    out.push(
      ...decodeUart(
        samples,
        rxIdx,
        mapping.uartBaud,
        `RX (${channels[rxIdx]!.label})`,
      ),
    );
  }

  const sclIdx = getIdx(mapping.i2cScl);
  const sdaIdx = getIdx(mapping.i2cSda);
  if (sclIdx >= 0 && sdaIdx >= 0 && sclIdx !== sdaIdx) {
    out.push(
      ...decodeI2c(
        samples,
        sclIdx,
        sdaIdx,
        `${channels[sclIdx]!.label}/${channels[sdaIdx]!.label}`,
      ),
    );
  }

  const clkIdx = getIdx(mapping.spiClk);
  const mosiIdx = getIdx(mapping.spiMosi);
  const misoIdx = getIdx(mapping.spiMiso);
  const csIdx = getIdx(mapping.spiCs);
  if (clkIdx >= 0 && (mosiIdx >= 0 || misoIdx >= 0)) {
    out.push(
      ...decodeSpi(
        samples,
        clkIdx,
        mosiIdx,
        misoIdx,
        csIdx,
        mapping.spiCpol,
        mapping.spiCpha,
        `${channels[clkIdx]!.label}`,
      ),
    );
  }

  out.sort((a, b) => a.tStart - b.tStart);
  return out;
}
