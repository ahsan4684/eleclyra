export interface DecodedFirmwareImage {
  /** Dense memory buffer mapped starting at `baseAddress` */
  bytes: Uint8Array;
  /** Flash/RAM base physical address */
  baseAddress: number;
  /** Optional ELF/HEX start entry address */
  entryPoint?: number;
  /** Non-empty segment list preserving sparse placement in flash/RAM */
  segments: Array<{ addr: number; data: Uint8Array }>;
  format: 'hex' | 'elf' | 'bin';
}

export class FirmwareParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FirmwareParseError';
  }
}

export function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function encodeBytesToBase64(bytes: Uint8Array): string {
  let str = '';
  for (let i = 0; i < bytes.length; i++) {
    str += String.fromCharCode(bytes[i]!);
  }
  return btoa(str);
}

/**
 * Parses standard Intel HEX (.hex) ASCII records including extended segment (02),
 * extended linear address (04), start segment (03), and start linear address (05).
 */
export function parseIntelHex(hexText: string): DecodedFirmwareImage {
  const lines = hexText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    throw new FirmwareParseError('Intel HEX file is empty.');
  }

  const segments: Array<{ addr: number; data: Uint8Array }> = [];
  let upperBase = 0;
  let minAddr = Infinity;
  let maxAddr = 0;
  let entryPoint: number | undefined;
  let sawEof = false;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx]!;
    if (!line.startsWith(':')) {
      throw new FirmwareParseError(`Invalid Intel HEX record on line ${lineIdx + 1}: missing ':'`);
    }
    const hexBody = line.slice(1);
    if (hexBody.length < 10 || hexBody.length % 2 !== 0) {
      throw new FirmwareParseError(`Malformed Intel HEX record length on line ${lineIdx + 1}.`);
    }

    const byteCount = Number.parseInt(hexBody.slice(0, 2), 16);
    const addr16 = Number.parseInt(hexBody.slice(2, 6), 16);
    const recType = Number.parseInt(hexBody.slice(6, 8), 16);
    if (
      !Number.isFinite(byteCount) ||
      !Number.isFinite(addr16) ||
      !Number.isFinite(recType) ||
      hexBody.length !== 10 + byteCount * 2
    ) {
      throw new FirmwareParseError(`Corrupt Intel HEX byte count on line ${lineIdx + 1}.`);
    }

    let sum = 0;
    const recBytes = new Uint8Array(4 + byteCount + 1);
    for (let i = 0; i < recBytes.length; i++) {
      const b = Number.parseInt(hexBody.slice(i * 2, i * 2 + 2), 16);
      if (!Number.isFinite(b)) {
        throw new FirmwareParseError(`Non-hex character on line ${lineIdx + 1}.`);
      }
      recBytes[i] = b;
      sum = (sum + b) & 0xff;
    }
    if (sum !== 0) {
      throw new FirmwareParseError(`Intel HEX checksum mismatch on line ${lineIdx + 1}.`);
    }

    const data = recBytes.slice(4, 4 + byteCount);
    if (recType === 0x00) {
      const absAddr = upperBase + addr16;
      if (data.length > 0) {
        segments.push({ addr: absAddr, data });
        if (absAddr < minAddr) minAddr = absAddr;
        if (absAddr + data.length > maxAddr) maxAddr = absAddr + data.length;
      }
    } else if (recType === 0x01) {
      sawEof = true;
      break;
    } else if (recType === 0x02 && data.length >= 2) {
      upperBase = ((data[0]! << 8) | data[1]!) << 4;
    } else if (recType === 0x04 && data.length >= 2) {
      upperBase = (((data[0]! << 8) | data[1]!) << 16) >>> 0;
    } else if (recType === 0x03 && data.length >= 4) {
      entryPoint = ((data[0]! << 24) | (data[1]! << 16) | (data[2]! << 8) | data[3]!) >>> 0;
    } else if (recType === 0x05 && data.length >= 4) {
      entryPoint = ((data[0]! << 24) | (data[1]! << 16) | (data[2]! << 8) | data[3]!) >>> 0;
    }
  }

  if (!sawEof || segments.length === 0) {
    throw new FirmwareParseError('Intel HEX contains no valid data records or EOF marker.');
  }

  const totalLen = Math.min(2 * 1024 * 1024, Math.max(0, maxAddr - minAddr));
  const dense = new Uint8Array(totalLen);
  for (const seg of segments) {
    const off = seg.addr - minAddr;
    if (off >= 0 && off + seg.data.length <= dense.length) {
      dense.set(seg.data, off);
    }
  }

  return {
    bytes: dense,
    baseAddress: minAddr,
    entryPoint,
    segments,
    format: 'hex',
  };
}

/**
 * Parses 32-bit little-endian ELF binaries (AVR e_machine=0x53, ARM=0x28, RISC-V=0xF3).
 */
export function parseElf32(bytes: Uint8Array): DecodedFirmwareImage {
  if (bytes.length < 52) {
    throw new FirmwareParseError('ELF binary is too small.');
  }
  if (bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) {
    throw new FirmwareParseError('Invalid ELF magic header.');
  }
  if (bytes[4] !== 1) {
    throw new FirmwareParseError('Only 32-bit ELF (ELF32) images are supported.');
  }
  if (bytes[5] !== 1) {
    throw new FirmwareParseError('Only little-endian ELF32 binaries are supported.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entryPoint = view.getUint32(24, true);
  const phOff = view.getUint32(28, true);
  const phEntSize = view.getUint16(42, true);
  const phNum = view.getUint16(44, true);

  if (phOff === 0 || phNum === 0 || phOff + phEntSize * phNum > bytes.length) {
    throw new FirmwareParseError('ELF32 program header table is missing or out of bounds.');
  }

  const segments: Array<{ addr: number; data: Uint8Array }> = [];
  let minAddr = Infinity;
  let maxAddr = 0;

  for (let i = 0; i < phNum; i++) {
    const off = phOff + i * phEntSize;
    const pType = view.getUint32(off, true);
    if (pType !== 1) continue; // PT_LOAD only

    const pOffset = view.getUint32(off + 4, true);
    const pVaddr = view.getUint32(off + 8, true);
    const pPaddr = view.getUint32(off + 12, true);
    const pFilesz = view.getUint32(off + 16, true);
    const loadAddr = pPaddr !== 0 ? pPaddr : pVaddr;

    if (pFilesz === 0) continue;
    if (pOffset + pFilesz > bytes.length) {
      throw new FirmwareParseError(`ELF segment ${i} exceeds file length.`);
    }

    const slice = bytes.slice(pOffset, pOffset + pFilesz);
    segments.push({ addr: loadAddr, data: slice });
    if (loadAddr < minAddr) minAddr = loadAddr;
    if (loadAddr + pFilesz > maxAddr) maxAddr = loadAddr + pFilesz;
  }

  if (segments.length === 0) {
    throw new FirmwareParseError('ELF32 file contains no loadable PT_LOAD segments.');
  }

  const totalLen = Math.min(4 * 1024 * 1024, Math.max(0, maxAddr - minAddr));
  const dense = new Uint8Array(totalLen);
  for (const seg of segments) {
    const rel = seg.addr - minAddr;
    if (rel >= 0 && rel + seg.data.length <= dense.length) {
      dense.set(seg.data, rel);
    }
  }

  return {
    bytes: dense,
    baseAddress: minAddr,
    entryPoint,
    segments,
    format: 'elf',
  };
}

/**
 * Generates an Intel HEX string from a flat byte array (used for built-in firmware & tests).
 */
export function buildIntelHex(bytes: Uint8Array, baseAddress = 0): string {
  const lines: string[] = [];
  let currentUpper = -1;

  for (let offset = 0; offset < bytes.length; offset += 16) {
    const addr = baseAddress + offset;
    const upper = (addr >>> 16) & 0xffff;
    if (upper !== currentUpper && baseAddress >= 0x10000) {
      currentUpper = upper;
      const hi = (upper >> 8) & 0xff;
      const lo = upper & 0xff;
      const sum = (-(2 + 0 + 0 + 4 + hi + lo)) & 0xff;
      lines.push(
        `:02000004${hi.toString(16).toUpperCase().padStart(2, '0')}${lo
          .toString(16)
          .toUpperCase()
          .padStart(2, '0')}${sum.toString(16).toUpperCase().padStart(2, '0')}`,
      );
    }

    const len = Math.min(16, bytes.length - offset);
    const addr16 = addr & 0xffff;
    const aHi = (addr16 >> 8) & 0xff;
    const aLo = addr16 & 0xff;
    let sum = len + aHi + aLo + 0x00;
    let hexData = '';
    for (let i = 0; i < len; i++) {
      const b = bytes[offset + i]!;
      sum += b;
      hexData += b.toString(16).toUpperCase().padStart(2, '0');
    }
    const csum = (-sum) & 0xff;
    lines.push(
      `:${len.toString(16).toUpperCase().padStart(2, '0')}${addr16
        .toString(16)
        .toUpperCase()
        .padStart(4, '0')}00${hexData}${csum.toString(16).toUpperCase().padStart(2, '0')}`,
    );
  }
  lines.push(':00000001FF');
  return lines.join('\n');
}
