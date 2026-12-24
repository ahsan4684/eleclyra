import { boardCompileEnv, boardGpio, firmwareGpio, type BoardCompileEnv } from '../engine/boardPinouts.ts';
import { sketchBoard } from '../engine/mcu/sketchMcu.ts';

/** How MicroPython pin numbers and names map onto the pin numbers of the generated sketch */
export interface PyBoard {
  arch: string;
  numbers: Map<number, number>;
  names: Map<string, number>;
  /** Pin -> argument for analogRead() */
  adc: Map<number, number>;
  /** ADC(n) takes a channel number for these small n */
  adcChannels: Map<number, number>;
  /** Full scale of ADC.read(), or 0 when the port has only read_u16() */
  readMax: number;
  /** PWM.duty(0..1023) exists */
  hasDuty: boolean;
  env: BoardCompileEnv | undefined;
}

export function pyBoard(arch: string): PyBoard {
  const esp = arch.startsWith('esp');
  const b: PyBoard = {
    arch,
    numbers: new Map(),
    names: new Map(),
    adc: new Map(),
    adcChannels: new Map(),
    readMax: arch === 'esp8266' ? 1023 : esp || arch === 'rv32im' ? 4095 : 0,
    hasDuty: esp || arch === 'rv32im',
    env: undefined,
  };

  if (arch === 'arm_rp2040' || arch.startsWith('avr_')) {
    const s = sketchBoard(arch);
    for (const p of s.pins) {
      if (p.alias) continue;
      b.numbers.set(p.bitIndex, p.bitIndex);
      if (p.adcChannel !== undefined) b.adc.set(p.bitIndex, s.analogBase + p.adcChannel);
    }
    for (const [name, n] of Object.entries(s.macros)) b.names.set(name, n);
    if (arch === 'arm_rp2040') for (let c = 0; c < 3; c++) b.adcChannels.set(c, s.analogBase + c);
    b.env = { macros: Object.fromEntries(Object.entries(s.macros).map(([k, v]) => [k, String(v)])), aliases: {} };
  } else if (arch === 'rv32im') {
    for (let n = 0; n < 20; n++) {
      b.numbers.set(n, n);
      b.names.set(n < 14 ? `D${n}` : `A${n - 14}`, n);
      if (n >= 14) b.adc.set(n, n);
    }
    b.names.set('LED_BUILTIN', 13);
  } else {
    b.env = boardCompileEnv(arch);
    const gpio = firmwareGpio(arch);
    for (const p of gpio) {
      b.names.set(p.pinId.toUpperCase(), p.bit);
      // analogRead() of these boards takes the pin's own number
      if (p.adc !== undefined) b.adc.set(p.bit, p.bit);
    }
    for (const [name, v] of Object.entries(b.env?.macros ?? {})) b.names.set(name, Number(v));
    // Only these families number their pins the same way in MicroPython as the simulator does
    if (esp || arch === 'teensy40') {
      const moved = new Set(Object.values(b.env?.aliases ?? {}).map(Number));
      for (const p of gpio) if (!moved.has(p.bit)) b.numbers.set(p.bit, p.bit);
      for (const [n, bit] of Object.entries(b.env?.aliases ?? {})) b.numbers.set(Number(n), Number(bit));
    }
    if (arch === 'esp8266') b.adcChannels.set(0, 14);
  }
  return b;
}

/** Starter script of the Python editor: blinks the on-board LED, or a wired one on boards without it */
export function pythonTemplate(arch: string): string {
  const onBoard = pyBoard(arch).names.has('LED_BUILTIN');
  const gpio = onBoard ? [] : boardGpio(arch);
  const ext = gpio.find((p) => p.bit === 2) ?? gpio[0];
  const led = ext
    ? `# No on-board LED: wire a resistor and LED to ${ext.label.split('/')[0]}\nled = Pin("${ext.label.split('/')[0]}", Pin.OUT)`
    : 'led = Pin("LED", Pin.OUT)';
  return `# MicroPython subset: machine, time, Pin, PWM, ADC, dht, ds18x20, servo, i2c_lcd
from machine import Pin
import time

${led}
while True:
    led.toggle()
    print("led", led.value())
    time.sleep(0.5)
`;
}
