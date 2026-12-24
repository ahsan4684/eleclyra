import { describe, expect, it } from 'vitest';
import type { McuComponentType } from '../../src/engine/mcu/registry.ts';
import { err, run } from './python-run.ts';

describe('MicroPython subset', () => {
  it('computes like Python: floor division, modulo, power, strings, bools, f-strings', () => {
    expect(
      run(`
a = -7
b = 2
print(a // b, a % b, 2 ** 10, -a)
print(a > b, not a > b, True)
name = "pico"
print(f"hi {name} {a + b}", "x=" + str(b))
print(1, 2, 3, sep="-", end=";")
print("(done)")
`),
    ).toEqual(['-4 1 1024 7', 'False True True', 'hi pico -5 x=2', '1-2-3;(done)']);
  });

  it('runs control flow, functions, globals, recursion and lists', () => {
    expect(
      run(`
from micropython import const
N = const(5)
total = 0
def add(x):
    global total
    total += x
def fact(n):
    if n <= 1:
        return 1
    return n * fact(n - 1)
def label(v):
    if v > 2:
        return "big"
    elif v > 0:
        return "small"
    else:
        return "zero"
for i in range(N):
    add(i)
print(total, i, fact(6))
for k in range(10, 0, -3):
    print(k, end=" ")
print()
vals = [3, 1, 0]
vals[1] += 10
vals[-1] = fact(3)
print(vals, len(vals))
for v in vals:
    print(label(v))
n = 0
while True:
    n += 1
    if n == 2:
        continue
    if n > 4:
        break
print(n, max(1, n, 3), min(4, n), abs(-n), 0 < n < 9)
`),
    ).toEqual(['10 4 720', '10 7 4 1 ', '[3, 11, 6] 3', 'big', 'big', 'big', '5 5 4 5 True']);
  });

  it('stops with a Python-style error instead of giving a wrong number', () => {
    expect(run('x = 100000\nprint("a")\nprint(x * x)')).toEqual(['a', 'OverflowError on line 3']);
    expect(run('d = 0\nprint(5 // d)')).toEqual(['ZeroDivisionError on line 2']);
    expect(run('a = [1, 2]\ni = 2\nprint(a[i])')).toEqual(['IndexError on line 3']);
  });

  const blink = `
from machine import Pin, PWM, ADC
import time
led = Pin(PIN, Pin.OUT)
led.on()
print(led.value())
led.toggle()
print(led.value())
pwm = PWM(Pin(PIN))
pwm.freq(1000)
pwm.duty_u16(32768)
pot = ADC(Pin(POT))
print(pot.read_u16())
start = time.ticks_ms()
time.sleep_ms(5)
time.sleep(0.003)
print(time.ticks_diff(time.ticks_ms(), start) >= 8)
`;

  const boards: Array<[string, McuComponentType, number, number]> = [
    ['rv32im', 'mcu_rv32', 13, 14],
    ['esp32', 'mcu_rv32', 2, 34],
    ['esp32_s3', 'mcu_rv32', 38, 4],
    ['arm_rp2040', 'mcu_rp2040', 25, 26],
    ['avr_atmega328p', 'mcu_avr', 13, 14],
    ['avr_mega', 'mcu_avr', 13, 54],
  ];
  it.each(boards)('drives pins, PWM, ADC and time on %s', (arch, type, pin, pot) => {
    const out = run(blink.replaceAll('PIN', String(pin)).replace('POT', String(pot)), arch, type);
    expect(out.slice(0, 2)).toEqual(['1', '0']);
    expect(out.slice(-2)).toEqual(['0', 'True']);
  });

  it('accepts board pin names and pin lists', () => {
    expect(run('from machine import Pin\nleds = [Pin("PA5", Pin.OUT), Pin("PC13", Pin.OUT)]\nfor p in leds:\n    p.value(1)\n    print(p.value())', 'stm32f401')).toEqual(['1', '1']);
    expect(run('from machine import Pin\nb = Pin(4, Pin.IN, Pin.PULL_UP)\nprint("ok")', 'esp32')).toEqual(['ok']);
  });

  it('rejects everything outside the subset with a line number', () => {
    expect(err('import os')).toMatch(/^1: Module 'os'/);
    expect(err('x = 1\nx = "a"')).toMatch(/^2: 'x' changes type/);
    expect(err('print(y)\ny = 1')).toMatch(/^1: 'y' may be used before/);
    expect(err('def f():\n    n += 1\nn = 0\nf()')).toMatch(/^2: /);
    expect(err('from machine import Pin\np = Pin(99, Pin.OUT)')).toMatch(/^2: .*GPIO 99/);
    expect(err('from machine import Pin, PWM\np = PWM(Pin(2))\np.freq(50)', 'esp32')).toMatch(/^3: .*frequency/);
    expect(err('a = [x for x in range(3) for y in range(2)]')).toMatch(/^1: Only one for/);
    expect(err('sleep(1)')).toMatch(/^1: NameError/);
    expect(err('x = 3000000000')).toMatch(/^1: .*32 bits/);
    expect(err('if True:\n  a = 1\n    b = 2')).toMatch(/^3: /);
  });
});
