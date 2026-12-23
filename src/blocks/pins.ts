/** Pin choices offered by the editor for a board. */
import { boardGpio } from '../engine/boardPinouts.ts';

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
  if (arch === 'arm_rp2040') return make(numbered(29, 'GP'), named(['A0', 'A1', 'A2']));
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
