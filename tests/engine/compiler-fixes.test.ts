import { describe, expect, it } from 'vitest';
import { compileArduinoCToRv32 } from '../../src/engine/mcu/compiler.ts';
import { McuInstance } from '../../src/engine/mcu/mcuInstance.ts';

function run(code: string): string {
  const mcu = new McuInstance(1_000_000);
  expect(mcu.loadSource(code, 'c', 1_000_000).errors).toEqual([]);
  for (let i = 0; i < 5; i++) mcu.step(0.1);
  return mcu.getTelemetry().uartOutput.replace(/\r/g, '');
}
const sketch = (body: string, top = '') => `${top}\nvoid setup() { ${body} }\nvoid loop() {}`;
const error = (code: string) => compileArduinoCToRv32(code).errors[0]?.message;

describe('arrays passed to functions', () => {
  it('reads and writes the caller array', () => {
    const top = `int sum(int a[], int n) { int s = 0; for (int i = 0; i < n; i++) s += a[i]; return s; }
      void fill(int *a) { a[0] = 10; a[2]++; }
      int g[3] = {4, 5, 6};`;
    expect(run(sketch('int a[3] = {1,2,3}; Serial.println(sum(a,3)); fill(a); Serial.print(sum(a,3)); fill(g); Serial.print(sum(g,3));', top))).toBe('6\n1622');
  });
});

describe('Serial printing by type', () => {
  it('prints characters, text and empty lines', () => {
    const top = `const char* pick(int x) { return x ? "yes" : "no"; }
      char gm[] = "Hi"; char gc = 'z'; const char* names[] = {"ab", "cd"};`;
    const body = `char msg[] = "Hello"; char c = 'A'; Serial.print(c); Serial.print('b'); Serial.println();
      Serial.println(msg); Serial.print(msg[0]); msg[0] = 'J'; Serial.println(msg);
      Serial.println(pick(1)); Serial.println(0 ? "a" : "b"); Serial.print(gm); Serial.print(gc);
      Serial.print(gm[1]); Serial.println(names[1]); c++; Serial.print(c); Serial.print(c + 1); Serial.print((int)c);`;
    expect(run(sketch(body, top))).toBe('Ab\nHello\nHJello\nyes\nb\nHizicd\nB6766');
  });
});

describe('storage and integer types', () => {
  it('keeps static locals and zero-fills arrays', () => {
    const top = 'int next() { static int n = 0; n++; return n; }';
    expect(run(sketch('next(); next(); Serial.println(next()); int a[8] = {0}; int b[4] = {7}; Serial.print(a[7] + b[0] + b[3]);', top))).toBe('3\n7');
  });

  it('wraps bytes and treats unsigned values as unsigned', () => {
    const body = `uint8_t a = 250; a += 10; byte b = 255; b++; int8_t s = 127; s++;
      Serial.println(a); Serial.println(b); Serial.println(s);
      unsigned long u = 4000000000UL; Serial.println(u); Serial.println(u >> 4); u >>= 4; Serial.println(u / 2);
      Serial.println(u > 0); int n = -16; Serial.println(n >> 2);`;
    expect(run(sketch(body))).toBe('4\n0\n-128\n4000000000\n250000000\n125000000\n1\n-4');
  });

  it('rejects what it cannot do', () => {
    const f = 'int f(int x) { return x; }\n';
    expect(error(f + sketch('f(1, 2);'))).toMatch(/expects 1/);
    expect(error(sketch('digitalWrite(13);'))).toMatch(/expects 2/);
    expect(error(sketch('float x = 1;'))).toMatch(/not supported/);
    expect(error(sketch('int x = 1.5;'))).toMatch(/not supported/);
    expect(error(sketch('String s;'))).toMatch(/not supported/);
    expect(error(sketch('Serial.print(5, HEX);'))).toMatch(/not supported|Undeclared/);
    expect(error(f + sketch('int a[2]; f(a);'))).toMatch(/mismatch/);
    expect(error(sketch('break;'))).toMatch(/outside/);
  });
});

describe('switch, do-while and constant globals', () => {
  it('runs them', () => {
    const top = `const int N = 2; int a, b; int x = 5*60; char c = 'a'; int arr[N*2] = {1};
      int pick(int v) { switch (v) { case 1: return 10; case 2: case 3: a++; break; default: return -1; } return 20; }`;
    const body = `Serial.println(x); Serial.print(c); Serial.println(pick(1)); Serial.println(pick(2)); Serial.println(pick(3));
      Serial.println(pick(9)); Serial.println(a + b + arr[0] + arr[3]);
      int i = 0; do { i++; if (i == 2) continue; if (i == 4) break; } while (i < 10); Serial.println(i);`;
    expect(run(sketch(body, top))).toBe('300\na10\n20\n20\n-1\n3\n4');
  });
});
