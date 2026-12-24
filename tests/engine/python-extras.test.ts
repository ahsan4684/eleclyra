import { describe, expect, it } from 'vitest';
import { run } from './python-run.ts';

describe('common Python features', () => {
  it('has f-string places, default arguments and two-variable loops', () => {
    const py = `def f(a, b=2, c=3):
    return a * 100 + b * 10 + c
t = 23.456
print(f"T={t:.1f}")
print(f(1), f(1, c=9), f(1, 5))
x = [5, 6]
y = [1, 2]
for i, v in enumerate(x, 1):
    print(i, v)
for a, b in zip(x, y):
    print(a + b)
d = {"k": 7}
for k, v in d.items():
    print(k, v)
`;
    expect(run(py).filter(Boolean)).toEqual(['T=23.5', '123 129 153', '1 5', '2 6', '6', '8', 'k 7']);
  });

  it('has the math and random modules', () => {
    const py = `import math
import random
from math import sqrt
random.seed(3)
r = random.randint(1, 6)
x = [4, 4]
print(sqrt(16.0), math.floor(2.5), math.ceil(2.5), math.pi > 3)
print(1 <= r <= 6, random.choice(x), random.randrange(5) < 5)
`;
    expect(run(py).filter(Boolean)).toEqual(['4.0 2 3 True', 'True 4 True']);
  });
});
