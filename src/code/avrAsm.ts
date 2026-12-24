/**
 * Small two-pass AVR assembler with per-chip register names, so `.s` / `.asm` files run on the avr8js core without
 * a toolchain. Supports labels, `.equ`, `.def`, `.org` (in words), `.db`, `.dw`, `lo8()` / `hi8()`. Low I/O registers are
 * named by I/O address, extended ones by data address (as in Microchip's include files).
 */
export interface AsmResult {
  ok: boolean;
  /** Flash image starting at address 0 */
  bytes: Uint8Array;
  errors: Array<{ line: number; message: string }>;
}

const names = (list: string): Record<string, number> =>
  Object.fromEntries(list.split(' ').map((p) => [p.split(':')[0]!, Number(p.split(':')[1])]));

const M328 = names(
  'RAMEND:2303 PINB:3 DDRB:4 PORTB:5 PINC:6 DDRC:7 PORTC:8 PIND:9 DDRD:10 PORTD:11 TIFR0:21 TIFR1:22 TIFR2:23 ' +
    'TCCR0A:36 TCCR0B:37 TCNT0:38 OCR0A:39 OCR0B:40 SPCR:44 SPSR:45 SPDR:46 SPL:61 SPH:62 SREG:63 ' +
    'TIMSK0:110 TIMSK1:111 TIMSK2:112 ADCL:120 ADCH:121 ADCSRA:122 ADCSRB:123 ADMUX:124 TCCR1A:128 TCCR1B:129 ' +
    'OCR1AL:136 OCR1AH:137 OCR1BL:138 OCR1BH:139 TCCR2A:176 TCCR2B:177 OCR2A:179 OCR2B:180 ' +
    'UCSR0A:192 UCSR0B:193 UCSR0C:194 UBRR0L:196 UBRR0H:197 UDR0:198 ' +
    'WGM00:0 WGM01:1 WGM10:0 WGM11:1 WGM12:3 WGM13:4 CS00:0 CS01:1 CS02:2 CS10:0 CS11:1 CS12:2 ' +
    'COM0A1:7 COM0B1:5 COM1A1:7 COM1B1:5 COM2A1:7 COM2B1:5 ADEN:7 ADSC:6 REFS0:6 REFS1:7 ADLAR:5 ' +
    'ADPS0:0 ADPS1:1 ADPS2:2 TXEN0:3 RXEN0:4 UDRE0:5 TXC0:6 RXC0:7 UCSZ00:1 UCSZ01:2',
);

const M2560 = {
  ...M328,
  ...names(
    'RAMEND:8703 PINA:0 DDRA:1 PORTA:2 PINE:12 DDRE:13 PORTE:14 PINF:15 DDRF:16 PORTF:17 PING:18 DDRG:19 PORTG:20 ' +
      'PINH:256 DDRH:257 PORTH:258 PINJ:259 DDRJ:260 PORTJ:261 PINK:262 DDRK:263 PORTK:264 PINL:265 DDRL:266 PORTL:267 ' +
      'TIFR3:24 TIFR4:25 TIFR5:26 TIMSK3:113 TIMSK4:114 TIMSK5:115 TCCR3A:144 TCCR3B:145 TCCR4A:160 TCCR4B:161 ' +
      'TCCR5A:288 TCCR5B:289',
  ),
};

/** ATmega8 / 16 / 32: classic register map (the ATmega8 has no PORTA and no Timer0 compare unit) */
const CLASSIC_COMMON =
  'PINB:22 DDRB:23 PORTB:24 PINC:19 DDRC:20 PORTC:21 PIND:16 DDRD:17 PORTD:18 TCCR0:51 TCNT0:50 TCCR1A:47 TCCR1B:46 ' +
  'TCNT1H:45 TCNT1L:44 OCR1AH:43 OCR1AL:42 OCR1BH:41 OCR1BL:40 ICR1H:39 ICR1L:38 TCCR2:37 TCNT2:36 OCR2:35 ' +
  'TIMSK:57 TIFR:56 ADMUX:7 ADCSRA:6 ADCH:5 ADCL:4 UDR:12 UCSRA:11 UCSRB:10 UCSRC:32 UBRRL:9 UBRRH:32 ' +
  'SPCR:13 SPSR:14 SPDR:15 EECR:28 EEDR:29 EEARL:30 EEARH:31 MCUCR:53 GICR:59 GIFR:58 SFIOR:48 SPL:61 SPH:62 SREG:63 ' +
  'CS00:0 CS01:1 CS02:2 CS10:0 CS11:1 CS12:2 CS20:0 CS21:1 CS22:2 WGM10:0 WGM11:1 WGM12:3 WGM13:4 ' +
  'WGM20:6 WGM21:3 COM20:4 COM21:5 COM1A1:7 COM1B1:5 TOIE0:0 TOIE1:2 OCIE1B:3 OCIE1A:4 TOIE2:6 OCIE2:7 ' +
  'ADEN:7 ADSC:6 REFS0:6 REFS1:7 ADLAR:5 ADPS0:0 ADPS1:1 ADPS2:2 ' +
  'URSEL:7 UCSZ0:1 UCSZ1:2 TXEN:3 RXEN:4 UDRE:5 TXC:6 RXC:7';
const MEGA32 = names(
  `${CLASSIC_COMMON} RAMEND:2143 PINA:25 DDRA:26 PORTA:27 OCR0:60 WGM00:6 WGM01:3 COM00:4 COM01:5 OCIE0:1`,
);

const TINY85 = names(
  'RAMEND:607 PINB:22 DDRB:23 PORTB:24 PCMSK:21 ADCSRB:3 ADCL:4 ADCH:5 ADCSRA:6 ADMUX:7 EECR:28 EEDR:29 EEARL:30 ' +
    'EEARH:31 OCR0B:40 OCR0A:41 TCCR0A:42 TCNT1:47 TCCR1:48 TCNT0:50 TCCR0B:51 MCUCR:53 TIFR:56 TIMSK:57 GIFR:58 ' +
    'GIMSK:59 SPL:61 SPH:62 SREG:63 WGM00:0 WGM01:1 CS00:0 CS01:1 CS02:2 COM0A1:7 COM0B1:5 TOIE0:1 OCIE0B:3 OCIE0A:4 ' +
    'ADEN:7 ADSC:6 REFS0:6 REFS1:7 ADLAR:5 ADPS0:0 ADPS1:1 ADPS2:2',
);

export type AsmChip = 'atmega328p' | 'atmega2560' | 'atmega32' | 'atmega16' | 'atmega8' | 'attiny85';

const CHIPS: Record<AsmChip, { symbols: Record<string, number>; flash: number; include: string }> = {
  atmega328p: { symbols: M328, flash: 0x8000, include: 'm328pdef.inc' },
  atmega2560: { symbols: M2560, flash: 0x40000, include: 'm2560def.inc' },
  atmega32: { symbols: MEGA32, flash: 0x8000, include: 'm32def.inc' },
  atmega16: { symbols: { ...MEGA32, RAMEND: 0x45f }, flash: 0x4000, include: 'm16def.inc' },
  atmega8: { symbols: names(`${CLASSIC_COMMON} RAMEND:1119`), flash: 0x2000, include: 'm8def.inc' },
  attiny85: { symbols: TINY85, flash: 0x2000, include: 'tn85def.inc' },
};

const ARCH_CHIPS: Record<string, AsmChip> = {
  avr_atmega328p: 'atmega328p',
  avr_nano: 'atmega328p',
  avr_leonardo: 'atmega328p',
  avr_mega: 'atmega2560',
  avr_atmega2560: 'atmega2560',
  avr_atmega32: 'atmega32',
  avr_atmega16: 'atmega16',
  avr_atmega8: 'atmega8',
  avr_attiny85: 'attiny85',
};

/** The assembler's chip for an MCU architecture id, or undefined when assembly is not available for it */
export const asmChipFor = (arch: string): AsmChip | undefined => ARCH_CHIPS[arch];

/** Evaluates `+ - * / << >> & | ^ ~ ()`, numbers, characters, symbols and lo8() / hi8() */
function evaluate(expr: string, symbols: Map<string, number>, builtin: Record<string, number>): number {
  const tokens = expr.match(/0x[0-9a-fA-F]+|0b[01]+|\d+|'(?:\\.|[^'])'|[A-Za-z_.][\w.]*|<<|>>|\S/g) ?? [];
  let pos = 0;
  const levels = [['|'], ['^'], ['&'], ['<<', '>>'], ['+', '-'], ['*', '/']];
  const unary = (): number => {
    const t = tokens[pos++];
    if (t === undefined) throw new Error(`Missing value in '${expr}'`);
    if (t === '-') return -unary();
    if (t === '~') return ~unary();
    if (t === '(') {
      const v = binary(0);
      if (tokens[pos++] !== ')') throw new Error(`Missing ')' in '${expr}'`);
      return v;
    }
    if (/^\d/.test(t)) return Number(t);
    if (t.startsWith("'")) return t[1] === '\\' ? ({ n: 10, r: 13, t: 9, '0': 0 }[t[2]!] ?? t.charCodeAt(2)) : t.charCodeAt(1);
    if (tokens[pos] === '(') {
      const v = unary();
      const fn = t.toLowerCase();
      if (fn === 'lo8' || fn === 'low') return v & 0xff;
      if (fn === 'hi8' || fn === 'high') return (v >> 8) & 0xff;
      throw new Error(`Unknown function '${t}'`);
    }
    const v = symbols.get(t) ?? (Object.prototype.hasOwnProperty.call(builtin, t) ? builtin[t] : undefined);
    if (v === undefined) throw new Error(`Unknown symbol '${t}'`);
    return v;
  };
  const binary = (level: number): number => {
    if (level >= levels.length) return unary();
    let v = binary(level + 1);
    while (levels[level]!.includes(tokens[pos] ?? '')) {
      const op = tokens[pos++]!;
      const r = binary(level + 1);
      v = op === '|' ? v | r : op === '^' ? v ^ r : op === '&' ? v & r : op === '<<' ? v << r : op === '>>' ? v >> r
        : op === '+' ? v + r : op === '-' ? v - r : op === '*' ? v * r : Math.trunc(v / r);
    }
    return v;
  };
  const value = binary(0);
  if (pos !== tokens.length) throw new Error(`Bad expression '${expr}'`);
  return value;
}

const TWO_REG = names('add:3072 adc:7168 sub:6144 sbc:2048 and:8192 or:10240 eor:9216 mov:11264 cp:5120 cpc:1024 cpse:4096 mul:39936');
const IMMEDIATE = names('ldi:57344 cpi:12288 subi:20480 sbci:16384 andi:28672 ori:24576');
const ONE_REG = names('com:37888 neg:37889 swap:37890 inc:37891 asr:37893 lsr:37894 ror:37895 dec:37898 push:37391 pop:36879');
const FIXED = names('nop:0 ret:38152 reti:38168 sleep:38280 break:38296 wdr:38312 ijmp:37897 sec:37896 set:37992 sei:38008 clc:38024 clt:38120 cli:38136');
/** flag bit, plus 8 when the branch is taken on a clear flag */
const BRANCH = names('brcs:0 brlo:0 brcc:8 brsh:8 breq:1 brne:9 brmi:2 brpl:10 brvs:3 brvc:11 brlt:4 brge:12 brts:6 brtc:14');
const IO_BIT = names('cbi:38912 sbic:39168 sbi:39424 sbis:39680');
const REG_BIT = names('bld:63488 bst:64000 sbrc:64512 sbrs:65024');
const POINTER: Record<string, number> = { X: 0xc, 'X+': 0xd, '-X': 0xe, 'Y+': 0x9, '-Y': 0xa, 'Z+': 0x1, '-Z': 0x2 };

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

const stripComment = (line: string): string =>
  (/^((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])'|[^"';/]|\/(?!\/))*)/.exec(line)?.[1] ?? '').trim();

const splitArgs = (rest: string): string[] =>
  (rest.match(/(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])'|[^,"'])+/g) ?? []).map((s) => s.trim()).filter(Boolean);

const stringBytes = (lit: string): number[] => {
  const inner = /^"(.*)"$/.exec(lit)?.[1];
  if (inner === undefined) throw new Error('Expected a "string"');
  const text = inner.replace(/\\(.)/g, (_, c: string) => ({ n: '\n', r: '\r', t: '\t', '0': '\0' })[c] ?? c);
  return [...text].map((c) => c.charCodeAt(0) & 0xff);
};

export function assembleAvr(source: string, chip: AsmChip = 'atmega328p'): AsmResult {
  const { symbols: builtin, flash, include } = CHIPS[chip];
  const errors: AsmResult['errors'] = [];
  const symbols = new Map<string, number>();
  const aliases = new Map<string, string>([['xl', 'r26'], ['xh', 'r27'], ['yl', 'r28'], ['yh', 'r29'], ['zl', 'r30'], ['zh', 'r31']]);
  const items: Array<{ line: number; op: string; args: string[]; addr: number }> = [];
  const fail = (line: number, err: unknown) => {
    if (errors.length < 20) errors.push({ line, message: err instanceof Error ? err.message : String(err) });
  };

  // Pass 1: labels and sizes (addresses in bytes)
  let addr = 0;
  source.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    try {
      let text = stripComment(raw);
      if (text.startsWith('#')) return;
      for (let m = /^([A-Za-z_.][\w.]*):\s*(.*)$/.exec(text); m; m = /^([A-Za-z_.][\w.]*):\s*(.*)$/.exec(text)) {
        if (symbols.has(m[1]!)) throw new Error(`Duplicate label '${m[1]}'`);
        symbols.set(m[1]!, addr >> 1);
        text = m[2]!;
      }
      if (!text) return;
      const [, word = '', rest = ''] = /^(\S+)\s*(.*)$/.exec(text) ?? [];
      let op = word.toLowerCase();
      const args = splitArgs(rest);
      // shorthands for an immediate instruction
      if (op === 'ser' && args.length === 1) [op] = ['ldi', args.push('0xFF')];
      else if (op === 'sbr' && args.length === 2) op = 'ori';
      else if (op === 'cbr' && args.length === 2) [op, args[1]] = ['andi', `0xFF & ~(${args[1]})`];
      if (op === '.equ') {
        const m = /^([A-Za-z_]\w*)\s*[=,]\s*(.+)$/.exec(rest);
        if (!m) throw new Error('Use .equ NAME = value');
        symbols.set(m[1]!, evaluate(m[2]!, symbols, builtin));
      } else if (op === '.def') {
        const m = /^(\w+)\s*=\s*(\w+)$/.exec(rest);
        if (!m) throw new Error('Use .def name = r16');
        aliases.set(m[1]!.toLowerCase(), m[2]!);
      } else if (op === '.org') {
        const target = evaluate(rest, symbols, builtin) * 2;
        if (!(target >= addr && target < flash)) throw new Error('.org must move forward inside flash');
        addr = target;
      } else if (op === '.include') {
        const file = rest.replace(/["<>]/g, '').toLowerCase();
        if (file !== include) throw new Error(`This chip uses .include "${include}", not '${file}'`);
      } else if (!['.text', '.cseg', '.global', '.globl', '.section', '.device'].includes(op)) {
        let size = 2;
        if (op === '.db' || op === '.byte') size = args.reduce((n, a) => n + (a.startsWith('"') ? stringBytes(a).length : 1), 0);
        else if (op === '.dw' || op === '.word') size = args.length * 2;
        else if (op === 'lds' || op === 'sts' || op === 'jmp' || op === 'call') size = 4;
        items.push({ line, op, args, addr });
        // data is padded so the next instruction stays word aligned
        addr += size + (size & 1);
        if (addr > flash) throw new Error(`Program is larger than the ${flash / 1024} KB flash`);
      }
    } catch (err) {
      fail(line, err);
    }
  });
  if (errors.length) return { ok: false, bytes: new Uint8Array(0), errors };

  const bytes = new Uint8Array(addr);
  const put16 = (at: number, value: number) => {
    bytes[at] = value & 0xff;
    bytes[at + 1] = (value >> 8) & 0xff;
  };

  // Pass 2: encode
  for (const { op, args, line, addr: at } of items) {
    try {
      const arg = (i: number): string => {
        const a = args[i];
        if (a === undefined) throw new Error(`'${op}' needs more operands`);
        return aliases.get(a.toLowerCase()) ?? a;
      };
      const reg = (i: number, min = 0, max = 31): number => {
        const m = /^r(\d+)$/i.exec(arg(i));
        const n = m ? Number(m[1]) : -1;
        if (n < min || n > max) throw new Error(`'${op}' needs a register r${min}..r${max}, got '${arg(i)}'`);
        return n;
      };
      const value = (i: number, min: number, max: number): number => {
        const v = evaluate(arg(i), symbols, builtin);
        if (!(v >= min && v <= max)) throw new Error(`Value ${v} is outside ${min}..${max} for '${op}'`);
        return v;
      };
      const relative = (i: number, range: number): number => {
        const offset = evaluate(arg(i), symbols, builtin) - (at >> 1) - 1;
        if (!(offset >= -range && offset < range)) throw new Error(`Jump target is out of range for '${op}'`);
        return offset & (range * 2 - 1);
      };
      const rr = (d: number, r: number) => ((r & 0x10) << 5) | (d << 4) | (r & 0x0f);
      const word = (v: number) => put16(at, v);

      if ((chip === 'attiny85' && /^(jmp|call|mul)$/.test(op)) || (chip === 'atmega8' && /^(jmp|call)$/.test(op))) {
        throw new Error(`This chip has no '${op}' instruction`);
      }
      if (op === '.db' || op === '.byte') {
        let k = at;
        for (const a of args) {
          if (a.startsWith('"')) for (const b of stringBytes(a)) bytes[k++] = b;
          else bytes[k++] = evaluate(a, symbols, builtin) & 0xff;
        }
      } else if (op === '.dw' || op === '.word') {
        args.forEach((a, i) => put16(at + i * 2, evaluate(a, symbols, builtin) & 0xffff));
      } else if (has(FIXED, op)) word(FIXED[op]!);
      else if (has(TWO_REG, op)) word(TWO_REG[op]! | rr(reg(0), reg(1)));
      else if (op === 'lsl' || op === 'clr' || op === 'rol' || op === 'tst') {
        const d = reg(0);
        word({ lsl: 0x0c00, rol: 0x1c00, clr: 0x2400, tst: 0x2000 }[op] | rr(d, d));
      } else if (has(IMMEDIATE, op)) {
        const d = reg(0, 16) - 16;
        const k = value(1, -128, 255) & 0xff;
        word(IMMEDIATE[op]! | ((k & 0xf0) << 4) | (d << 4) | (k & 0x0f));
      } else if (has(ONE_REG, op)) word(ONE_REG[op]! | (reg(0) << 4));
      else if (op === 'rjmp') word(0xc000 | relative(0, 2048));
      else if (op === 'rcall') word(0xd000 | relative(0, 2048));
      else if (op === 'jmp' || op === 'call') {
        const k = value(0, 0, flash / 2 - 1);
        word((op === 'jmp' ? 0x940c : 0x940e) | ((k >> 17) << 4) | ((k >> 16) & 1));
        put16(at + 2, k & 0xffff);
      } else if (has(BRANCH, op)) {
        const code = BRANCH[op]!;
        word((code & 8 ? 0xf400 : 0xf000) | (relative(0, 64) << 3) | (code & 7));
      } else if (has(IO_BIT, op)) word(IO_BIT[op]! | (value(0, 0, 31) << 3) | value(1, 0, 7));
      else if (has(REG_BIT, op)) word(REG_BIT[op]! | (reg(0) << 4) | value(1, 0, 7));
      else if (op === 'in') {
        const a = value(1, 0, 63);
        word(0xb000 | ((a & 0x30) << 5) | (reg(0) << 4) | (a & 0x0f));
      } else if (op === 'out') {
        const a = value(0, 0, 63);
        word(0xb800 | ((a & 0x30) << 5) | (reg(1) << 4) | (a & 0x0f));
      } else if (op === 'lds') {
        word(0x9000 | (reg(0) << 4));
        put16(at + 2, value(1, 0, 0xffff));
      } else if (op === 'sts') {
        word(0x9200 | (reg(1) << 4));
        put16(at + 2, value(0, 0, 0xffff));
      } else if (op === 'ld' || op === 'st' || op === 'ldd' || op === 'std') {
        const load = op.startsWith('l');
        const d = reg(load ? 0 : 1);
        const ptr = arg(load ? 1 : 0).replace(/\s+/g, '').toUpperCase();
        const disp = /^([YZ])(?:\+(.+))?$/.exec(ptr);
        if (has(POINTER, ptr)) word((load ? 0x9000 : 0x9200) | (d << 4) | POINTER[ptr]!);
        else if (disp) {
          const q = disp[2] ? Number(disp[2]) : 0;
          if (!(q >= 0 && q <= 63)) throw new Error('Displacement must be 0..63');
          word((load ? 0x8000 : 0x8200) | (d << 4) | (disp[1] === 'Y' ? 8 : 0) | ((q & 0x20) << 8) | ((q & 0x18) << 7) | (q & 7));
        } else throw new Error(`Bad pointer operand '${arg(load ? 1 : 0)}'`);
      } else if (op === 'lpm') {
        if (args.length === 0) word(0x95c8);
        else word(0x9004 | (reg(0) << 4) | (arg(1).replace(/\s+/g, '').toUpperCase() === 'Z+' ? 1 : 0));
      } else if (op === 'movw') {
        const d = reg(0);
        const r = reg(1);
        if (d & 1 || r & 1) throw new Error('movw needs even registers');
        word(0x0100 | ((d >> 1) << 4) | (r >> 1));
      } else if (op === 'adiw' || op === 'sbiw') {
        const d = reg(0, 24, 30);
        if (d & 1) throw new Error(`'${op}' needs r24, r26, r28 or r30`);
        const k = value(1, 0, 63);
        word((op === 'adiw' ? 0x9600 : 0x9700) | ((k & 0x30) << 2) | (((d - 24) >> 1) << 4) | (k & 0x0f));
      } else throw new Error(`Unknown instruction '${op}'`);
    } catch (err) {
      fail(line, err);
    }
  }
  return { ok: errors.length === 0, bytes, errors };
}
