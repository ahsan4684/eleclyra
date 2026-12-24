import { describe, expect, it } from 'vitest';
import type { McuComponentType } from '../../src/engine/mcu/registry.ts';
import { err, run } from './python-run.ts';

const boards: Array<[string, McuComponentType]> = [
  ['rv32im', 'mcu_rv32'],
  ['arm_rp2040', 'mcu_rp2040'],
  ['avr_atmega328p', 'mcu_avr'],
];

describe.each(boards)('MicroPython features on %s', (arch, type) => {
  const go = (py: string, ms = 1000) => run(py, arch, type, ms);

  it('computes and prints floats', () => {
    expect(
      go(`
a = 7.5
b = 2
print(a + b, a - b * 4, a * b, a / b, a // b, a % b, -a, 7 / 2)
print(0.1 + 0.2, 1 / 3, 100 / 1, 0.00001, 12345678.0, 0.0)
print(int(a), int(-2.9), float(3), round(2.5), round(3.5), round(3.14159, 2), abs(-1.5), max(1.0, 2.5))
def volts(raw):
    return raw * 3.3 / 1023
v = volts(1023)
print(v, v > 3.0, f"V={v}")
total = 0.0
for x in [1.5, 2.25]:
    total += x
print(total, 2.0 ** 3, 2.0 ** -1)
`),
    ).toEqual([
      '9.5 -0.5 15.0 3.75 3.0 1.5 -7.5 3.5',
      '0.3 0.3333333 100.0 1e-05 1.234568e+07 0.0',
      '7 -2 3.0 2 4 3.14 1.5 2.5',
      '3.3 True V=3.3',
      '3.75 8.0 0.5',
    ]);
    expect(go('d = 0.0\nprint(1 / d)')).toEqual(['ZeroDivisionError on line 2']);
  });

  it('grows, searches and sorts lists', () => {
    expect(
      go(`
a = []
for i in range(5):
    a.append(i * 3)
print(a, len(a), sum(a), min(a), max(a))
print(a.pop(), a.pop(0), a)
a.insert(1, 100)
a.remove(6)
print(a, a.index(9), a.count(100), 100 in a, 7 not in a)
a.sort()
print(a, a[-1])
a.sort(reverse=True)
a.reverse()
print(a)
a.clear()
if not (3 in a):
    print(a, len(a))
names = ['red', 'green']
names.append('blue')
print(len(names), 'blue' in names, names.index('green'), names[-1])
f = [2.5, 0.5]
f.append(1.0)
f.sort()
print(f, sum(f), max(f))
`),
    ).toEqual(['[0, 3, 6, 9, 12] 5 30 0 12', '12 0 [3, 6, 9]', '[3, 100, 9] 2 1 True True', '[3, 9, 100] 100', '[3, 9, 100]', '[] 0', '3 True 1 blue', '[0.5, 1.0, 2.5] 4.0 2.5']);
    expect(go('a = []\na.pop()')).toEqual(['IndexError: pop from empty list on line 2']);
    expect(go('a = [1]\nprint(a.index(5))')).toEqual(['ValueError: not in list on line 2']);
  });

  it('runs dictionaries', () => {
    expect(
      go(`
d = {"red": 1, "green": 2}
d["blue"] = 3
d["red"] += 10
print(d, len(d), d["green"], "blue" in d, "x" not in d)
print(d.get("red", 0), d.get("nope", -1))
for k in d:
    print(k, d[k], end=";")
print()
total = 0
for v in d.values():
    total += v
print(total, d.pop("green"), d)
counts = {}
for n in [3, 1, 3, 3]:
    counts[n] = counts.get(n, 0) + 1
print(counts)
`),
    ).toEqual(["{'red': 11, 'green': 2, 'blue': 3} 3 2 True True", '11 -1', 'red 11;green 2;blue 3;', "16 2 {'red': 11, 'blue': 3}", '{3: 3, 1: 1}']);
    expect(go('d = {1: 2}\nprint(d[5])')).toEqual(['KeyError on line 2']);
  });

  it('runs classes with methods, attributes and lists of objects', () => {
    expect(
      go(`
from machine import Pin
class Counter:
    """counts"""
    def __init__(self, name, step):
        self.name = name
        self.step = step
        self.total = 0.0
        self.hits = 0
    def add(self):
        self.total += self.step
        self.hits += 1
        return self.hits
    def report(self):
        print(self.name, self.total, self.hits)

class Led:
    def __init__(self, pin):
        self.pin = pin
    def flip(self):
        self.pin.toggle()
        return self.pin.value()

a = Counter("a", 1.5)
b = Counter("b", 2.0)
for i in range(3):
    a.add()
print(b.add(), a.total, b.name)
items = [a, b]
for c in items:
    c.report()
x = a
x.hits = 10
print(a.hits)
led = Led(Pin(13, Pin.OUT))
print(led.flip(), led.flip())
`),
    ).toEqual(['1 4.5 b', 'a 4.5 3', 'b 2.0 1', '10', '1 0']);
  });

  it('runs try, except, else, finally and raise', () => {
    expect(
      go(`
d = {"a": 1}
def div(a, b):
    try:
        return a // b
    except ZeroDivisionError as e:
        print("caught", e)
        return -1
def check(v):
    if v > 2:
        raise ValueError("too big")
    return v
def down(n):
    return down(n + 1)
print(div(7, 2), div(1, 0))
for i in range(5):
    try:
        if i == 1:
            continue
        check(i)
    except ValueError as err:
        print("bad", i, err)
        break
    else:
        print("ok", i)
try:
    print(d["z"])
except (IndexError, KeyError):
    print("missing")
finally:
    print("done")
try:
    try:
        down(0)
    finally:
        print("inner")
except RuntimeError:
    print("too deep")
try:
    try:
        raise OSError("x")
    except ValueError:
        print("no")
except Exception as e:
    print("outer", e)
print(div(9, 3))
check(5)
print("never")
`),
    ).toEqual([
      'caught divide by zero', '3 -1', 'ok 0', 'ok 2', 'bad 3 too big', 'missing', 'done', 'inner', 'too deep', 'outer x', '3',
      'ValueError: too big on line 11',
    ]);
  });
});

describe('unsupported float uses', () => {
  it('reports a line number', () => {
    expect(err('x = 1\nx += 0.5')).toMatch(/^2: .*decimal/);
    expect(err('x = 1\nx = 2.5')).toMatch(/^2: 'x' changes type/);
    expect(err('print(1.5 & 1)')).toMatch(/^1: /);
  });
});

describe('unsupported list uses', () => {
  it('reports a line number', () => {
    expect(err('a = [1]\nb = a[0:1]')).toMatch(/^2: Slicing/);
    expect(err('a = [1]\na.extend([2])')).toMatch(/^2: .*extend/);
    expect(err('a = []\na.append(1)\na.append("x")')).toMatch(/^3: .*changes type/);
  });
});

describe('unsupported dictionary uses', () => {
  it('reports a line number', () => {
    expect(err('a = {1, 2}')).toMatch(/^1: Sets/);
    expect(err('d = {}\nd[1] = 2\nd["a"] = 3')).toMatch(/^3: /);
    expect(err('d = {1: 2}\ne = d')).toMatch(/^2: .*copied/);
  });
});

describe('unsupported class uses', () => {
  it('reports a line number', () => {
    expect(err('class A(B):\n    pass')).toMatch(/^1: Inheritance/);
    expect(err('class A:\n    x = 1')).toMatch(/^2: A class can only contain methods/);
    expect(err('class A:\n    pass\na = A()\nprint(a.x)')).toMatch(/^4: AttributeError/);
    expect(err('class A:\n    pass\na = A()\na.go()')).toMatch(/^4: AttributeError/);
  });
});

describe('unsupported exception uses', () => {
  it('reports a line number', () => {
    expect(err('try:\n    pass\nexcept Nope:\n    pass')).toMatch(/^3: Unknown exception/);
    expect(err('raise')).toMatch(/^1: A bare/);
    expect(err('try:\n    pass')).toMatch(/^1: 'try' needs/);
    expect(err('while True:\n    try:\n        break\n    finally:\n        pass')).toMatch(/^3: .*finally/);
    expect(err('with x:\n    pass')).toMatch(/^1: 'with'/);
  });
});
