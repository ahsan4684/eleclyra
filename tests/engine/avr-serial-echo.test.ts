import { describe, expect, it } from 'vitest';
import { asmChipFor, assembleAvr } from '../../src/code/avrAsm.ts';
import { buildIntelHex } from '../../src/engine/mcu/firmwareParsers.ts';
import { createVirtualMcu } from '../../src/engine/mcu/registry.ts';

// Polls USART0 for a received byte and writes it straight back.
const ECHO_ASM = `
.include "m328pdef.inc"
ldi r16, 0x18
sts UCSR0B, r16
loop:
lds r17, UCSR0A
sbrs r17, RXC0
rjmp loop
lds r18, UDR0
wait:
lds r17, UCSR0A
sbrs r17, UDRE0
rjmp wait
sts UDR0, r18
rjmp loop
`;

describe('AVR assembly serial echo', () => {
  it('echoes bytes received on USART0 back out', () => {
    const asm = assembleAvr(ECHO_ASM, asmChipFor('avr_atmega328p'));
    expect(asm.errors).toEqual([]);
    const mcu = createVirtualMcu('mcu_avr', 16_000_000, { mcuArch: 'avr_atmega328p' });
    expect(mcu.loadBinary({ format: 'hex', data: buildIntelHex(asm.bytes), fileName: 'echo.hex' }, 16_000_000).ok).toBe(true);
    mcu.reset();
    mcu.serialWrite('Hi!');
    for (let i = 0; i < 100; i++) mcu.step(1e-3);
    expect(mcu.getTelemetry().uartOutput).toBe('Hi!');
  });
});
