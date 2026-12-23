export interface AsmError {
  line: number;
  col: number;
  message: string;
}

export interface AssembledProgram {
  ok: boolean;
  /** Combined 64KB memory image (code at 0x0000, data follows) */
  image: Uint8Array;
  byteLength: number;
  instructionCount: number;
  disassembly: string[];
  errors: AsmError[];
  /** Label addresses and the address of every instruction line (for the debugger) */
  labels?: Map<string, number>;
  codeLines?: Array<{ line: number; addr: number; size: number }>;
}

const ABI_REGS: Record<string, number> = {
  zero: 0, ra: 1, sp: 2, gp: 3, tp: 4,
  t0: 5, t1: 6, t2: 7,
  s0: 8, fp: 8, s1: 9,
  a0: 10, a1: 11, a2: 12, a3: 13, a4: 14, a5: 15, a6: 16, a7: 17,
  s2: 18, s3: 19, s4: 20, s5: 21, s6: 22, s7: 23, s8: 24, s9: 25, s10: 26, s11: 27,
  t3: 28, t4: 29, t5: 30, t6: 31,
};

function parseReg(tok: string): number | null {
  const s = tok.trim().toLowerCase();
  if (s in ABI_REGS) return ABI_REGS[s]!;
  if (s.startsWith('x')) {
    const n = Number.parseInt(s.slice(1), 10);
    if (Number.isInteger(n) && n >= 0 && n <= 31 && `x${n}` === s) return n;
  }
  return null;
}

function parseImm(tok: string, labels: Map<string, number>): number | null {
  const s = tok.trim();
  if (labels.has(s)) return labels.get(s)!;
  if (/^[+-]?0x[0-9a-fA-F]+$/.test(s)) return Number.parseInt(s, 16) | 0;
  if (/^[+-]?0b[01]+$/.test(s)) {
    const neg = s.startsWith('-');
    const digits = s.replace(/^[+-]?0b/, '');
    const v = Number.parseInt(digits, 2);
    return (neg ? -v : v) | 0;
  }
  if (/^[+-]?[0-9]+$/.test(s)) return Number.parseInt(s, 10) | 0;
  return null;
}

function parseMemOperand(op: string, labels: Map<string, number>): { offset: number; reg: number } | null {
  const m = op.trim().match(/^(.+?)\(([^)]+)\)$/);
  if (!m) {
    const reg = parseReg(op);
    if (reg !== null) return { offset: 0, reg };
    return null;
  }
  const offset = parseImm(m[1]!, labels);
  const reg = parseReg(m[2]!);
  if (offset === null || reg === null) return null;
  return { offset, reg };
}

/** Immediates that do not fit are an assembly error: truncating them silently changes what the program does */
function checkRange(value: number, min: number, max: number, what: string): void {
  if (value < min || value > max) throw new Error(`${what} ${value} is out of range (${min}..${max})`);
}

function shiftAmount(value: number): number {
  checkRange(value, 0, 31, 'Shift amount');
  return value;
}

function encR(funct7: number, rs2: number, rs1: number, funct3: number, rd: number, opcode: number): number {
  return (
    ((funct7 & 0x7f) << 25) |
    ((rs2 & 0x1f) << 20) |
    ((rs1 & 0x1f) << 15) |
    ((funct3 & 0x7) << 12) |
    ((rd & 0x1f) << 7) |
    (opcode & 0x7f)
  ) >>> 0;
}

function encI(imm: number, rs1: number, funct3: number, rd: number, opcode: number): number {
  checkRange(imm, -2048, 2047, 'Immediate');
  return (
    ((imm & 0xfff) << 20) |
    ((rs1 & 0x1f) << 15) |
    ((funct3 & 0x7) << 12) |
    ((rd & 0x1f) << 7) |
    (opcode & 0x7f)
  ) >>> 0;
}

function encS(imm: number, rs2: number, rs1: number, funct3: number, opcode: number): number {
  checkRange(imm, -2048, 2047, 'Store offset');
  const i = imm | 0;
  return (
    (((i >> 5) & 0x7f) << 25) |
    ((rs2 & 0x1f) << 20) |
    ((rs1 & 0x1f) << 15) |
    ((funct3 & 0x7) << 12) |
    ((i & 0x1f) << 7) |
    (opcode & 0x7f)
  ) >>> 0;
}

function encB(imm: number, rs2: number, rs1: number, funct3: number, opcode: number): number {
  checkRange(imm, -4096, 4094, 'Branch offset');
  const i = imm | 0;
  return (
    (((i >> 12) & 1) << 31) |
    (((i >> 5) & 0x3f) << 25) |
    ((rs2 & 0x1f) << 20) |
    ((rs1 & 0x1f) << 15) |
    ((funct3 & 0x7) << 12) |
    (((i >> 1) & 0xf) << 8) |
    (((i >> 11) & 1) << 7) |
    (opcode & 0x7f)
  ) >>> 0;
}

function encU(imm20Upper: number, rd: number, opcode: number): number {
  return (((imm20Upper & 0xfffff000) >>> 0) | ((rd & 0x1f) << 7) | (opcode & 0x7f)) >>> 0;
}

function encJ(imm: number, rd: number, opcode: number): number {
  checkRange(imm, -1048576, 1048574, 'Jump offset');
  const i = imm | 0;
  return (
    (((i >> 20) & 1) << 31) |
    (((i >> 1) & 0x3ff) << 21) |
    (((i >> 11) & 1) << 20) |
    (((i >> 12) & 0xff) << 12) |
    ((rd & 0x1f) << 7) |
    (opcode & 0x7f)
  ) >>> 0;
}

function splitOperands(rest: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inStr = false;
  let paren = 0;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i]!;
    if (ch === '"' && rest[i - 1] !== '\\') {
      inStr = !inStr;
      cur += ch;
    } else if (!inStr && ch === '(') {
      paren++;
      cur += ch;
    } else if (!inStr && ch === ')') {
      paren = Math.max(0, paren - 1);
      cur += ch;
    } else if (!inStr && paren === 0 && ch === ',') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function stripComment(line: string): string {
  let inStr = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"' && line[i - 1] !== '\\') inStr = !inStr;
    if (!inStr && (ch === '#' || (ch === '/' && line[i + 1] === '/') || ch === ';')) {
      return line.slice(0, i);
    }
  }
  return line;
}

function decodeStringLiteral(lit: string): number[] {
  const s = lit.trim();
  const inner = s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch === '\\' && i + 1 < inner.length) {
      const n = inner[++i]!;
      if (n === 'n') bytes.push(10);
      else if (n === 'r') bytes.push(13);
      else if (n === 't') bytes.push(9);
      else if (n === '0') bytes.push(0);
      else bytes.push(n.charCodeAt(0) & 0xff);
    } else {
      bytes.push(ch.charCodeAt(0) & 0xff);
    }
  }
  return bytes;
}

interface ParsedLine {
  lineNo: number;
  op: string;
  args: string[];
  raw: string;
  addr: number;
  byteSize: number;
}

function expandInstructionCount(op: string, args: string[], labels?: Map<string, number>): number {
  if (op === 'li') {
    if (!labels || args.length < 2) return 2;
    const imm = parseImm(args[1]!, labels);
    if (imm !== null && imm >= -2048 && imm <= 2047) return 1;
    return 2;
  }
  if (op === 'la' || op === 'call') return 2;
  return 1;
}

export function assembleRv32im(source: string): AssembledProgram {
  const lines = source.split(/\r?\n/);
  const errors: AsmError[] = [];
  const labels = new Map<string, number>();
  const parsed: ParsedLine[] = [];

  // Pass 1: parse labels and compute instruction/data byte addresses
  let addr = 0;
  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    let text = stripComment(lines[idx]!).trim();
    if (!text) continue;

    // Extract one or more labels on the line (e.g. "loop:")
    while (true) {
      const m = text.match(/^([a-zA-Z_.][a-zA-Z0-9_.$]*)\s*:\s*(.*)$/);
      if (!m) break;
      const lbl = m[1]!;
      if (labels.has(lbl)) {
        errors.push({ line: lineNo, col: 1, message: `Duplicate label '${lbl}'` });
      }
      labels.set(lbl, addr);
      text = m[2]!.trim();
      if (!text) break;
    }
    if (!text) continue;

    const firstSpace = text.search(/\s/);
    const op = (firstSpace === -1 ? text : text.slice(0, firstSpace)).toLowerCase();
    const rest = firstSpace === -1 ? '' : text.slice(firstSpace + 1).trim();
    const args = rest ? splitOperands(rest) : [];

    if (op === '.text' || op === '.data' || op === '.rodata' || op === '.globl' || op === '.global') {
      continue;
    }

    if (op === '.align') {
      const pow = Number.parseInt(args[0] ?? '2', 10);
      const align = 1 << Math.max(0, Math.min(8, pow));
      const pad = (align - (addr % align)) % align;
      if (pad > 0) {
        parsed.push({ lineNo, op: '.pad', args: [String(pad)], raw: text, addr, byteSize: pad });
        addr += pad;
      }
      continue;
    }

    if (op === '.word') {
      if (addr % 4 !== 0) {
        const pad = 4 - (addr % 4);
        parsed.push({ lineNo, op: '.pad', args: [String(pad)], raw: '.align 2', addr, byteSize: pad });
        addr += pad;
      }
      const size = Math.max(1, args.length) * 4;
      parsed.push({ lineNo, op, args, raw: text, addr, byteSize: size });
      addr += size;
      continue;
    }

    if (op === '.byte') {
      const size = Math.max(1, args.length);
      parsed.push({ lineNo, op, args, raw: text, addr, byteSize: size });
      addr += size;
      continue;
    }

    if (op === '.asciz' || op === '.string' || op === '.ascii') {
      const bytes = decodeStringLiteral(rest);
      const size = bytes.length + (op === '.ascii' ? 0 : 1);
      parsed.push({ lineNo, op, args: [rest], raw: text, addr, byteSize: size });
      addr += size;
      continue;
    }

    // Instruction must be 4-byte aligned
    if (addr % 4 !== 0) {
      const pad = 4 - (addr % 4);
      parsed.push({ lineNo, op: '.pad', args: [String(pad)], raw: '.align 2', addr, byteSize: pad });
      addr += pad;
    }

    // Conservative sizing for pseudo-ops (always reserve 2 words for `li` when forward-ref, or exact if known)
    const count = expandInstructionCount(op, args, labels);
    const size = count * 4;
    parsed.push({ lineNo, op, args, raw: text, addr, byteSize: size });
    addr += size;
  }

  if (addr > 65536) {
    errors.push({ line: 1, col: 1, message: `Program too large: ${addr} bytes, the MCU has 65536 bytes of memory` });
  }

  if (errors.length > 0) {
    return { ok: false, image: new Uint8Array(65536), byteLength: 0, instructionCount: 0, disassembly: [], errors };
  }

  // Pass 2: encode machine words & bytes
  const image = new Uint8Array(65536);
  const view = new DataView(image.buffer);
  const disassembly: string[] = [];
  let instructionCount = 0;

  const emitWord = (atAddr: number, word: number, disasm?: string) => {
    if (atAddr + 4 > 65536) {
      throw new Error('Program exceeds 64KB MCU RAM');
    }
    view.setUint32(atAddr, word >>> 0, true);
    if (disasm) {
      disassembly.push(`0x${atAddr.toString(16).padStart(4, '0')}: ${word.toString(16).padStart(8, '0')}  ${disasm}`);
      instructionCount++;
    }
  };

  for (const item of parsed) {
    const { lineNo, op, args, addr: curAddr, raw } = item;
    try {
      if (op === '.pad') continue;
      if (op === '.word') {
        for (let k = 0; k < args.length; k++) {
          const val = parseImm(args[k]!, labels);
          if (val === null) throw new Error(`Unknown symbol or immediate '${args[k]}'`);
          view.setInt32(curAddr + k * 4, val, true);
        }
        continue;
      }
      if (op === '.byte') {
        for (let k = 0; k < args.length; k++) {
          const val = parseImm(args[k]!, labels);
          if (val === null) throw new Error(`Invalid byte literal '${args[k]}'`);
          image[curAddr + k] = val & 0xff;
        }
        continue;
      }
      if (op === '.asciz' || op === '.string' || op === '.ascii') {
        const bytes = decodeStringLiteral(args[0] ?? '""');
        for (let k = 0; k < bytes.length; k++) image[curAddr + k] = bytes[k]!;
        if (op !== '.ascii') image[curAddr + bytes.length] = 0;
        continue;
      }

      const needReg = (idx: number): number => {
        if (idx >= args.length) throw new Error(`Missing register operand #${idx + 1}`);
        const r = parseReg(args[idx]!);
        if (r === null) throw new Error(`Invalid register '${args[idx]}'`);
        return r;
      };
      const needImm = (idx: number): number => {
        if (idx >= args.length) throw new Error(`Missing immediate/label operand #${idx + 1}`);
        const v = parseImm(args[idx]!, labels);
        if (v === null) throw new Error(`Invalid immediate or undefined label '${args[idx]}'`);
        return v;
      };

      switch (op) {
        // Pseudo-instructions
        case 'nop':
          emitWord(curAddr, encI(0, 0, 0, 0, 0x13), 'nop');
          break;
        case 'mv':
          emitWord(curAddr, encI(0, needReg(1), 0, needReg(0), 0x13), raw);
          break;
        case 'not':
          emitWord(curAddr, encI(-1, needReg(1), 4, needReg(0), 0x13), raw);
          break;
        case 'neg':
          emitWord(curAddr, encR(0x20, needReg(1), 0, 0, needReg(0), 0x33), raw);
          break;
        case 'seqz':
          emitWord(curAddr, encI(1, needReg(1), 3, needReg(0), 0x13), raw);
          break;
        case 'snez':
          emitWord(curAddr, encR(0, needReg(1), 0, 3, needReg(0), 0x33), raw);
          break;
        case 'ret':
          emitWord(curAddr, encI(0, 1, 0, 0, 0x67), 'ret');
          break;
        case 'jr':
          emitWord(curAddr, encI(0, needReg(0), 0, 0, 0x67), raw);
          break;
        case 'j': {
          const target = needImm(0);
          emitWord(curAddr, encJ(target - curAddr, 0, 0x6f), raw);
          break;
        }
        case 'li': {
          const rd = needReg(0);
          const imm = needImm(1);
          if (item.byteSize === 4 && imm >= -2048 && imm <= 2047) {
            emitWord(curAddr, encI(imm, 0, 0, rd, 0x13), raw);
          } else {
            const lo = (imm << 20) >> 20;
            const hi = (imm - lo) >>> 0;
            emitWord(curAddr, encU(hi, rd, 0x37), `${raw} [lui]`);
            if (item.byteSize >= 8) {
              emitWord(curAddr + 4, encI(lo, rd, 0, rd, 0x13), `${raw} [addi]`);
            }
          }
          break;
        }
        case 'la': {
          const rd = needReg(0);
          const target = needImm(1);
          const lo = (target << 20) >> 20;
          const hi = (target - lo) >>> 0;
          emitWord(curAddr, encU(hi, rd, 0x37), `${raw} [lui]`);
          emitWord(curAddr + 4, encI(lo, rd, 0, rd, 0x13), `${raw} [addi]`);
          break;
        }
        case 'call': {
          const target = needImm(0);
          const off = target - curAddr;
          const lo = (off << 20) >> 20;
          const hi = (off - lo) >>> 0;
          emitWord(curAddr, encU(hi, 1, 0x17), `${raw} [auipc]`);
          emitWord(curAddr + 4, encI(lo, 1, 0, 1, 0x67), `${raw} [jalr]`);
          break;
        }
        case 'beqz':
          emitWord(curAddr, encB(needImm(1) - curAddr, 0, needReg(0), 0, 0x63), raw);
          break;
        case 'bnez':
          emitWord(curAddr, encB(needImm(1) - curAddr, 0, needReg(0), 1, 0x63), raw);
          break;
        case 'blez':
          emitWord(curAddr, encB(needImm(1) - curAddr, needReg(0), 0, 5, 0x63), raw);
          break;
        case 'bgez':
          emitWord(curAddr, encB(needImm(1) - curAddr, 0, needReg(0), 5, 0x63), raw);
          break;
        case 'bltz':
          emitWord(curAddr, encB(needImm(1) - curAddr, 0, needReg(0), 4, 0x63), raw);
          break;
        case 'bgtz':
          emitWord(curAddr, encB(needImm(1) - curAddr, needReg(0), 0, 4, 0x63), raw);
          break;

        // Standard RV32I
        case 'lui':
          emitWord(curAddr, encU(needImm(1) << 12, needReg(0), 0x37), raw);
          break;
        case 'auipc':
          emitWord(curAddr, encU(needImm(1) << 12, needReg(0), 0x17), raw);
          break;
        case 'jal': {
          if (args.length === 1) {
            emitWord(curAddr, encJ(needImm(0) - curAddr, 1, 0x6f), raw);
          } else {
            emitWord(curAddr, encJ(needImm(1) - curAddr, needReg(0), 0x6f), raw);
          }
          break;
        }
        case 'jalr': {
          if (args.length === 1) {
            const mem = parseMemOperand(args[0]!, labels);
            if (!mem) throw new Error(`Invalid jalr operand '${args[0]}'`);
            emitWord(curAddr, encI(mem.offset, mem.reg, 0, 1, 0x67), raw);
          } else if (args.length === 2) {
            const mem = parseMemOperand(args[1]!, labels);
            if (!mem) throw new Error(`Invalid jalr operand '${args[1]}'`);
            emitWord(curAddr, encI(mem.offset, mem.reg, 0, needReg(0), 0x67), raw);
          } else {
            emitWord(curAddr, encI(needImm(2), needReg(1), 0, needReg(0), 0x67), raw);
          }
          break;
        }

        // Branches
        case 'beq':
          emitWord(curAddr, encB(needImm(2) - curAddr, needReg(1), needReg(0), 0, 0x63), raw);
          break;
        case 'bne':
          emitWord(curAddr, encB(needImm(2) - curAddr, needReg(1), needReg(0), 1, 0x63), raw);
          break;
        case 'blt':
          emitWord(curAddr, encB(needImm(2) - curAddr, needReg(1), needReg(0), 4, 0x63), raw);
          break;
        case 'bge':
          emitWord(curAddr, encB(needImm(2) - curAddr, needReg(1), needReg(0), 5, 0x63), raw);
          break;
        case 'bltu':
          emitWord(curAddr, encB(needImm(2) - curAddr, needReg(1), needReg(0), 6, 0x63), raw);
          break;
        case 'bgeu':
          emitWord(curAddr, encB(needImm(2) - curAddr, needReg(1), needReg(0), 7, 0x63), raw);
          break;
        case 'bgt':
          emitWord(curAddr, encB(needImm(2) - curAddr, needReg(0), needReg(1), 4, 0x63), raw);
          break;
        case 'ble':
          emitWord(curAddr, encB(needImm(2) - curAddr, needReg(0), needReg(1), 5, 0x63), raw);
          break;

        // Loads
        case 'lb':
        case 'lh':
        case 'lw':
        case 'lbu':
        case 'lhu': {
          const f3Map: Record<string, number> = { lb: 0, lh: 1, lw: 2, lbu: 4, lhu: 5 };
          const rd = needReg(0);
          const mem = parseMemOperand(args[1] ?? '', labels);
          if (!mem) throw new Error(`Invalid memory operand '${args[1]}'`);
          emitWord(curAddr, encI(mem.offset, mem.reg, f3Map[op]!, rd, 0x03), raw);
          break;
        }

        // Stores
        case 'sb':
        case 'sh':
        case 'sw': {
          const f3Map: Record<string, number> = { sb: 0, sh: 1, sw: 2 };
          const rs2 = needReg(0);
          const mem = parseMemOperand(args[1] ?? '', labels);
          if (!mem) throw new Error(`Invalid memory operand '${args[1]}'`);
          emitWord(curAddr, encS(mem.offset, rs2, mem.reg, f3Map[op]!, 0x23), raw);
          break;
        }

        // OP-IMM
        case 'addi':
          emitWord(curAddr, encI(needImm(2), needReg(1), 0, needReg(0), 0x13), raw);
          break;
        case 'slti':
          emitWord(curAddr, encI(needImm(2), needReg(1), 2, needReg(0), 0x13), raw);
          break;
        case 'sltiu':
          emitWord(curAddr, encI(needImm(2), needReg(1), 3, needReg(0), 0x13), raw);
          break;
        case 'xori':
          emitWord(curAddr, encI(needImm(2), needReg(1), 4, needReg(0), 0x13), raw);
          break;
        case 'ori':
          emitWord(curAddr, encI(needImm(2), needReg(1), 6, needReg(0), 0x13), raw);
          break;
        case 'andi':
          emitWord(curAddr, encI(needImm(2), needReg(1), 7, needReg(0), 0x13), raw);
          break;
        case 'slli':
          emitWord(curAddr, encI(shiftAmount(needImm(2)), needReg(1), 1, needReg(0), 0x13), raw);
          break;
        case 'srli':
          emitWord(curAddr, encI(shiftAmount(needImm(2)), needReg(1), 5, needReg(0), 0x13), raw);
          break;
        case 'srai':
          emitWord(curAddr, encI(0x400 | shiftAmount(needImm(2)), needReg(1), 5, needReg(0), 0x13), raw);
          break;

        // OP (RV32I + RV32M)
        case 'add':
          emitWord(curAddr, encR(0x00, needReg(2), needReg(1), 0, needReg(0), 0x33), raw);
          break;
        case 'sub':
          emitWord(curAddr, encR(0x20, needReg(2), needReg(1), 0, needReg(0), 0x33), raw);
          break;
        case 'sll':
          emitWord(curAddr, encR(0x00, needReg(2), needReg(1), 1, needReg(0), 0x33), raw);
          break;
        case 'slt':
          emitWord(curAddr, encR(0x00, needReg(2), needReg(1), 2, needReg(0), 0x33), raw);
          break;
        case 'sltu':
          emitWord(curAddr, encR(0x00, needReg(2), needReg(1), 3, needReg(0), 0x33), raw);
          break;
        case 'xor':
          emitWord(curAddr, encR(0x00, needReg(2), needReg(1), 4, needReg(0), 0x33), raw);
          break;
        case 'srl':
          emitWord(curAddr, encR(0x00, needReg(2), needReg(1), 5, needReg(0), 0x33), raw);
          break;
        case 'sra':
          emitWord(curAddr, encR(0x20, needReg(2), needReg(1), 5, needReg(0), 0x33), raw);
          break;
        case 'or':
          emitWord(curAddr, encR(0x00, needReg(2), needReg(1), 6, needReg(0), 0x33), raw);
          break;
        case 'and':
          emitWord(curAddr, encR(0x00, needReg(2), needReg(1), 7, needReg(0), 0x33), raw);
          break;
        case 'mul':
          emitWord(curAddr, encR(0x01, needReg(2), needReg(1), 0, needReg(0), 0x33), raw);
          break;
        case 'div':
          emitWord(curAddr, encR(0x01, needReg(2), needReg(1), 4, needReg(0), 0x33), raw);
          break;
        case 'divu':
          emitWord(curAddr, encR(0x01, needReg(2), needReg(1), 5, needReg(0), 0x33), raw);
          break;
        case 'rem':
          emitWord(curAddr, encR(0x01, needReg(2), needReg(1), 6, needReg(0), 0x33), raw);
          break;
        case 'remu':
          emitWord(curAddr, encR(0x01, needReg(2), needReg(1), 7, needReg(0), 0x33), raw);
          break;

        case 'ecall':
          emitWord(curAddr, 0x00000073, 'ecall');
          break;
        case 'ebreak':
          emitWord(curAddr, 0x00100073, 'ebreak');
          break;
        case 'fence':
          emitWord(curAddr, 0x0000000f, 'fence');
          break;

        default:
          throw new Error(`Unknown instruction '${op}'`);
      }
    } catch (err) {
      errors.push({
        line: lineNo,
        col: 1,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    ok: errors.length === 0,
    image,
    byteLength: addr,
    instructionCount,
    disassembly,
    errors,
    labels,
    codeLines: parsed.filter((p) => !p.op.startsWith('.')).map((p) => ({ line: p.lineNo, addr: p.addr, size: p.byteSize })),
  };
}
