import { describe, expect, it } from 'vitest';
import { asmChipFor, assembleAvr } from '../../src/code/avrAsm.ts';
import { buildIntelHex } from '../../src/engine/mcu/firmwareParsers.ts';
import { createVirtualMcu } from '../../src/engine/mcu/registry.ts';

const CASES = [
  ['avr_atmega328p', 'm328pdef.inc', 'B', 5],
  ['avr_mega', 'm2560def.inc', 'B', 7],
  ['avr_atmega2560', 'm2560def.inc', 'L', 0],
  ['avr_atmega32', 'm32def.inc', 'A', 2],
  ['avr_atmega16', 'm16def.inc', 'D', 3],
  ['avr_atmega8', 'm8def.inc', 'B', 1],
  ['avr_attiny85', 'tn85def.inc', 'B', 4],
] as const;

describe('AVR assembly on each chip', () => {
  it.each(CASES)('%s drives its own port registers', (arch, inc, port, bit) => {
    // PORTL is in extended I/O, reachable only with sts
    const write = (reg: string) => (port === 'L' ? `sts ${reg}, r16` : `out ${reg}, r16`);
    const asm = assembleAvr(
      `.include "${inc}"\nldi r16, 1<<${bit}\n${write(`DDR${port}`)}\n${write(`PORT${port}`)}\nend: rjmp end`,
      asmChipFor(arch),
    );
    expect(asm.errors).toEqual([]);
    const ddr = `DDR${port}`;
    const mcu = createVirtualMcu('mcu_avr', 16_000_000, { mcuArch: arch });
    expect(mcu.loadBinary({ format: 'hex', data: buildIntelHex(asm.bytes), fileName: 'a.hex' }, 16_000_000).ok).toBe(true);
    mcu.step(0.001);
    const reg = (name: string) => mcu.getTelemetry().regMap!.find((r) => r.name === name)!.value;
    expect([reg(ddr), reg(`PORT${port}`)]).toEqual([1 << bit, 1 << bit]);
  });

  it('rejects another chip\'s include and unknown registers', () => {
    expect(assembleAvr('.include "m32def.inc"', 'attiny85').ok).toBe(false);
    expect(assembleAvr('out PORTA, r16', 'atmega8').ok).toBe(false);
  });
});
