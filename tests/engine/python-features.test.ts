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
    expect(err('a = [1]\nb = a[0:1:0]')).toMatch(/^2: A slice step/);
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
    expect(err('class A(B):\n    pass')).toMatch(/^1: Base class 'B'/);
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

describe('lists inside functions and methods', () => {
  it('builds comprehensions, slices and literals in a function, afresh on every call', () => {
    const py = [
      'data = [1, 2, 3, 4, 5]',
      'def f(k):',
      '    a = [x * k for x in data if x > 1]',
      '    b = data[1:4]',
      '    c = a[::-1]',
      '    d = [7, 8]',
      '    d.append(k)',
      '    print(a)',
      '    print(b)',
      '    print(c)',
      '    print(d)',
      '    return sum([x for x in data[:2]]) + len(c)',
      'print(f(2))',
      'print(f(3))',
    ].join('\n');
    expect(run(py)).toEqual(['[4, 6, 8, 10]', '[2, 3, 4]', '[10, 8, 6, 4]', '[7, 8, 2]', '7', '[6, 9, 12, 15]', '[2, 3, 4]', '[15, 12, 9, 6]', '[7, 8, 3]', '7']);
  });

  it('works in methods, loops and on a global list', () => {
    const py = [
      'g = [0]',
      'class C:',
      '    def __init__(self, n):',
      '        self.n = n',
      '    def go(self):',
      '        global g',
      '        sq = [i * i for i in range(self.n)]',
      '        for v in sq[1:]:',
      '            print(v)',
      '        for w in [self.n, 9]:',
      '            print(w)',
      '        g[0] = sq[-1]',
      'C(3).go()',
      'print(g[0])',
    ].join('\n');
    expect(run(py)).toEqual(['1', '4', '3', '9', '4']);
  });

  it('refuses a list in a recursive function', () => {
    expect(err('def f(n):\n    a = [n]\n    if n > 0:\n        f(n - 1)\nf(2)')).toMatch(/^2: Lists cannot be created inside a recursive function/);
  });
});

describe('single inheritance', () => {
  it('inherits, overrides and chains super() on the simulated board', () => {
    const py = `
class Sensor:
    def __init__(self, name, gain=2):
        self.name = name
        self.gain = gain
    def scale(self, v):
        return v * self.gain
    def show(self, v):
        print("v " + self.name, self.scale(v))
    def kind(self):
        print("sensor")

class Offset(Sensor):
    def __init__(self, name, off):
        super().__init__(name, gain=3)
        self.off = off
    def scale(self, v):
        return super().scale(v) + self.off
    def kind(self):
        super().kind()
        print("offset")

class Last(Offset):
    def scale(self, v):
        return super().scale(v) * 10

a = Offset("a", 1)
b = Last("b", 2)
a.show(4)
b.show(4)
b.kind()
`;
    expect(run(py)).toEqual(expect.arrayContaining(['v a 13', 'v b 140', 'sensor', 'offset']));
  });

  it('reports what stays unsupported', () => {
    expect(err('class A:\n    pass\nclass B:\n    pass\nclass C(A, B):\n    pass')).toMatch(/^5: Multiple inheritance/);
    expect(err('class E(Exception):\n    pass')).toMatch(/^1: Custom exception/);
    expect(err('super().go()')).toMatch(/^1: super\(\) only works/);
    expect(err('class A:\n    def go(self):\n        super().go()')).toMatch(/^3: super\(\) needs a base/);
    expect(err('class A:\n    pass\nclass B(A):\n    def go(self):\n        super().go()')).toMatch(/^5: AttributeError/);
    expect(err('class A:\n    pass\nclass B(A):\n    pass\nx = A()\nx = B()')).toMatch(/^6: .*polymorphism/);
  });
});
