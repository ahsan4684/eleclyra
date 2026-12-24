/** Pin choices offered by the editor for a board. */
import { boardGpio } from '../engine/boardPinouts.ts';
import { sketchBoard } from '../engine/mcu/sketchMcu.ts';

export interface PinOption {
  value: string;
  label: string;
}

export interface BoardPins {
  digital: PinOption[];
  analog: PinOption[];
  /** Every pin name that is valid on this board. */
  known: ReadonlySet<string>;
}

const numbered = (count: number, prefix = ''): PinOption[] =>
  Array.from({ length: count }, (_, i) => ({ value: String(i), label: `${prefix}${i}` }));

const named = (names: string[]): PinOption[] => names.map((n) => ({ value: n, label: n }));

const LED: PinOption = { value: 'LED_BUILTIN', label: 'On-board LED' };

function make(digital: PinOption[], analog: PinOption[], extraKnown: string[] = []): BoardPins {
  return {
    digital: [LED, ...digital],
    analog,
    known: new Set([LED.value, ...digital.map((p) => p.value), ...analog.map((p) => p.value), ...extraKnown]),
  };
}

/** `arch` is the MCU architecture id (see engine/mcu/registry); unknown or missing means an Arduino Uno layout. */
export function boardPins(arch?: string): BoardPins {
  if (arch === 'avr_attiny85') return make(numbered(5), named(['A1', 'A2', 'A3']));
  // GP23 and GP24 are not wired to anything on a Pico
  if (arch === 'arm_rp2040') return make(numbered(29, 'GP').filter((p) => p.value !== '23' && p.value !== '24'), named(['A0', 'A1', 'A2']));
  // The bigger AVRs have their own sketch numbering with more than the Uno's pins
  if (arch === 'avr_mega' || arch === 'avr_atmega2560' || arch === 'avr_atmega32' || arch === 'avr_atmega16') {
    const { macros, pins: routes } = sketchBoard(arch);
    const analog = named(Object.keys(macros).filter((k) => /^A\d+$/.test(k)));
    const count = routes.filter((p) => p.pinId !== 'sda' && p.pinId !== 'scl').length;
    return make([...numbered(arch.includes('mega2560') || arch === 'avr_mega' ? 54 : count), ...analog], analog);
  }
  const uno = () => {
    const analog = named(['A0', 'A1', 'A2', 'A3', 'A4', 'A5']);
    return make([...numbered(14), ...analog], analog);
  };
  if (!arch || arch === 'rv32im' || arch.startsWith('avr')) return uno();

  let pins: ReturnType<typeof boardGpio>;
  try {
    pins = boardGpio(arch);
  } catch {
    return uno();
  }
  const digital: PinOption[] = [];
  const analog: PinOption[] = [];
  const seen = new Set<string>();
  for (const p of pins) {
    // The compiler knows board pins by their id in capitals (PA5, IO23, D5) and A0.. by the Arduino names
    const value = p.pinId.toUpperCase();
    if (seen.has(value)) continue;
    seen.add(value);
    const option = { value, label: p.label };
    digital.push(option);
    if (p.adc !== undefined) analog.push(option);
  }
  // Plain GPIO numbers are also accepted by the compiler
  return make(digital, analog, numbered(49).map((p) => p.value));
}
