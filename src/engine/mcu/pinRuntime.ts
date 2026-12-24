/**
 * analogRead() and GPIO for the named boards (ESP32, STM32, PIC, MSP430 ...). Their sketches name pins by number, and
 * there are more ADC pins than the eight channel registers, so each ADC pin gets its own word of the wide registers.
 */
import { linkBoardRuntime } from './sketchMcu.ts';

export function linkPinRuntime(assembly: string, adcPins: number[], pins: Array<{ bitIndex: number }>): string {
  let out = assembly.replace(/^(\s*call\s+)_rt_analogRead[ \t]*$/gm, '$1_pin_analogRead');
  // the built-in GPIO routines only reach the first 32 pins
  if (pins.some((p) => p.bitIndex > 31)) out = linkBoardRuntime(out, { pins: [], macros: {}, analogBase: 14 });
  // a number that is no ADC pin keeps the channel numbering of the built-in routine
  const routine = [
    '_pin_analogRead:',
    ...adcPins.flatMap((bit, slot) => [`  li t0, ${bit}`, `  bne a0, t0, _pin_ar${slot}`, `  li t0, ${0x40000280 + slot * 4}`, '  lw a0, 0(t0)', '  ret', `_pin_ar${slot}:`]),
    '  j _rt_analogRead',
    '',
  ].join('\n');
  const data = out.search(/^\.data\s*$/m);
  const at = data < 0 ? out.length : data;
  return `${out.slice(0, at)}${routine}\n${out.slice(at)}`;
}
