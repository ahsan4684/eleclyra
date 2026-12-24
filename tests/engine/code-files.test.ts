import { describe, expect, it } from 'vitest';
import { assembleAvr } from '../../src/code/avrAsm.ts';
import { AvrMcuInstance } from '../../src/engine/mcu/avrInstance.ts';
import { buildIntelHex } from '../../src/engine/mcu/firmwareParsers.ts';

const PROGRAM = `; blink D13 and print "Hi" on USART0
.equ LED = 5
.def tmp = r16
    sbi DDRB, LED
    ldi tmp, (1 << TXEN0)
    sts UCSR0B, tmp
    ldi tmp, 8
    sts UBRR0L, tmp
    ldi tmp, 'H'
    rcall send
    ldi tmp, 'i'
    rcall send
    ldi tmp, 10
    rcall send
    sbi PORTB, LED
done:
    rjmp done
send:
    lds r17, UCSR0A
    sbrs r17, UDRE0
    rjmp send
    sts UDR0, tmp
    ret
`;

describe('AVR assembly files', () => {
  it('assembles a program that runs on avr8js', () => {
    const res = assembleAvr(PROGRAM);
    expect(res.errors).toEqual([]);
    const mcu = new AvrMcuInstance(16_000_000);
    mcu.loadBinary({ format: 'hex', data: buildIntelHex(res.bytes), fileName: 'main.hex' }, 16_000_000);
    for (let i = 0; i < 20; i++) mcu.step(0.001);
    const tel = mcu.getTelemetry();
    expect(tel.uartOutput).toBe('Hi');
    expect(tel.gpioOut & (1 << 13)).not.toBe(0);
  });

  it('encodes pointer, word and branch forms', () => {
    const res = assembleAvr('adiw r24, 1\nld r16, X+\nstd Y+2, r17\nx: brne x\nmovw r30, r24');
    expect(res.errors).toEqual([]);
    expect([...res.bytes]).toEqual([0x01, 0x96, 0x0d, 0x91, 0x1a, 0x83, 0xf9, 0xf7, 0xfc, 0x01]);
  });

  it('reports the line of a mistake', () => {
    const res = assembleAvr('nop\nfrob r1\nldi r2, 3');
    expect(res.ok).toBe(false);
    expect(res.errors.map((e) => e.line)).toEqual([2, 3]);
  });
});
