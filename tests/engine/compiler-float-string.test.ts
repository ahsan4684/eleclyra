import { describe, expect, it } from 'vitest';
import { compileArduinoCToRv32 } from '../../src/engine/mcu/compiler.ts';
import { McuInstance } from '../../src/engine/mcu/mcuInstance.ts';
import { getMcuDescriptor, getRegisteredMcuArchitectures } from '../../src/engine/mcu/registry.ts';

function run(code: string, seconds = 0.5): string {
  const mcu = new McuInstance(1_000_000);
  expect(mcu.loadSource(code, 'c', 1_000_000).errors).toEqual([]);
  for (let t = 0; t < seconds; t += 0.1) mcu.step(0.1);
  return mcu.getTelemetry().uartOutput.replace(/\r/g, '');
}
const sketch = (body: string, top = '') => `${top}\nvoid setup() { ${body} }\nvoid loop() {}`;
const lines = (body: string, top = '') => run(sketch(body, top), 2).trim().split('\n');
const error = (body: string, top = '') => compileArduinoCToRv32(sketch(body, top)).errors[0]?.message;

describe('float', () => {
  it('does arithmetic, comparisons, conversion and printing', () => {
    const body = `float a = 7.5; float b = 2; int i = a / b; Serial.println(a + b); Serial.println(a - b * 4);
      Serial.println(a * b); Serial.println(a / b); Serial.println(i); Serial.println((int)-2.9); Serial.println(int(a));
      Serial.println(1023 * 5.0 / 1023.0); Serial.println(a > b); Serial.println(a <= b); Serial.println(a == 7.5);
      Serial.println(-a); a += 0.25; a++; Serial.println(a); i += 1.9; Serial.println(i); Serial.println(2.675f);
      Serial.println(-0.001); Serial.println(1.0 / 0.0); Serial.println(1.999); Serial.println(abs(-2.5));
      Serial.println(max(1, 2.5)); if (0.0) Serial.println("bad"); Serial.println(b > 1 ? 1 : 0.5);`;
    expect(lines(body)).toEqual(['9.50', '-0.50', '15.00', '3.75', '3', '-2', '7', '5.00', '1', '0', '1', '-7.50', '8.75', '4', '2.67',
      '-0.00', 'inf', '2.00', '2.50', '2.50', '1.00']);
  });

  it('passes through functions, arrays and globals', () => {
    const top = `const float K = 1.0 / 4; float g = 3; float hist[3] = {1.5, 2, -0.5};
      float scale(float x, int n) { return x * n * K; }
      float total(float *v, int n) { float s = 0; for (int i = 0; i < n; i++) s += v[i]; return s; }
      int half(int x) { return x / 2; }`;
    expect(lines('Serial.println(scale(g, 6)); Serial.println(total(hist, 3)); Serial.println(half(9.9)); hist[1] *= 3; Serial.println(hist[1]);', top))
      .toEqual(['4.50', '3.00', '4', '6.00']);
  });

  it('rounds exactly like IEEE single precision', () => {
    // results are compared inside the sketch against the bit patterns the host computes
    const bits = (v: number) => new Uint32Array(new Float32Array([v]).buffer)[0]!;
    const values = [0, 1, -1, 3, 0.1, -0.7, 1234.5678, 1e-40, 3e38, -2.5e-20, 16777215, 0.333333343];
    const ops = { add: (a: number, b: number) => a + b, sub: (a: number, b: number) => a - b, mul: (a: number, b: number) => a * b, div: (a: number, b: number) => a / b };
    const lit = (v: number) => `${Math.fround(v).toExponential(12)}f`;
    const checks: string[] = [];
    values.forEach((a, i) => {
      for (const b of [values[(i + 1) % values.length]!, values[(i + 5) % values.length]!]) {
        for (const [name, fn] of Object.entries(ops)) {
          const want = Math.fround(fn(Math.fround(a), Math.fround(b)));
          if (Number.isNaN(want)) continue;
          const symbol = { add: '+', sub: '-', mul: '*', div: '/' }[name];
          checks.push(`check(${lit(a)} ${symbol} x(${lit(b)}), ${bits(want)}u, ${checks.length});`);
        }
      }
    });
    const body = checks.map((c) => c.replace(/(\d+)u/, (_, u) => {
      const f = new Float32Array(new Uint32Array([Number(u)]).buffer)[0]!;
      return Number.isFinite(f) ? `${f.toExponential(12)}f` : f > 0 ? '1.0f/0.0f' : '-1.0f/0.0f';
    })).join('\n');
    const prelude = `float x(float v) { return v; }
      void check(float got, float want, int n) { if (got != want) Serial.println(n); }`;
    expect(run(sketch(`${body}\nSerial.println("done");`, prelude), 20).trim()).toBe('done');
  }, 30_000);

  it('stops instead of converting a value that does not fit', () => {
    expect(run(sketch('float big = 1e20; int i = big; Serial.println(i);'))).toContain('does not fit');
  });
});

describe('String', () => {
  it('builds, compares and prints text', () => {
    const top = `String title = "Temp"; String unit;
      String label(String name, float v) { name += ": "; return name + v; }`;
    const body = `String s = "ab"; String t = s + "c" + 'd' + 12 + -3; Serial.println(t); Serial.println(t.length());
      s += s; s += 1.5; Serial.println(s); Serial.println(s == "abab1.50"); Serial.println(s != t);
      Serial.println(String(42)); Serial.println(String(-7) + String(2.5) + String('x'));
      String a = label(title, 21.456); String b = label("H", 5); Serial.println(a); Serial.println(b); Serial.println(title);
      unit = "C"; Serial.println(unit + unit); Serial.println(label("p", 1) == label("p", 1));
      Serial.println(s.length() > 3 ? s : "short"); String e; Serial.println(e.length()); Serial.println("n=" + String(5));`;
    expect(lines(body, top)).toEqual(['abcd12-3', '8', 'abab1.50', '1', '1', '42', '-72.50x', 'Temp: 21.46', 'H: 5.00', 'Temp',
      'CC', '1', 'abab1.50', '0', 'n=5']);
  });

  it('starts empty on every pass and stops on overflow', () => {
    expect(run(sketch('for (int i = 0; i < 3; i++) { String s; s += i; Serial.print(s); }'))).toBe('012');
    expect(run(sketch('String s; for (int i = 0; i < 200; i++) s += "x"; Serial.println("no");'), 3)).toContain('longer than 127');
  });
});

describe('unsupported float and String code is an error', () => {
  it.each([
    'double d = 1;', 'float f = 1; f %= 2;', 'float f = 1; int i = f & 1;', 'String s; s = 5;', 'String s; if (s) {}',
    'String s; int i = s;', 'String s; s[0][1] = 1;', 'String s; s.replace(1, 2);', 'String s; s < "a";', 'String a[2];',
    'Serial.print(1.5, 3, 1);', 'String(1.5, 3);', 'float f = 1; int a[2]; a[f] = 0;', 'float f; switch (f) {}',
    'String s; delay(s);', 'unsigned float f;', 'float f = cbrt(2.0);',
  ])('%s', (body) => expect(error(body)).toBeTruthy());
});

describe('every board that runs the built-in compiler', () => {
  const boards = getRegisteredMcuArchitectures().filter((a) => a.createInstance);
  it.each(boards.map((a) => a.id))('%s', (id) => {
    const mcu = getMcuDescriptor(id)!.createInstance!(1_000_000);
    if (!(mcu instanceof McuInstance)) return; // boards that only run uploaded firmware
    const code = 'String s; float f = 1.5;\nvoid setup() { Serial.begin(9600); s = "v="; s += f * 2; Serial.println(s); }\nvoid loop() {}';
    expect(mcu.loadSource(code, 'c', 1_000_000).errors).toEqual([]);
    for (let i = 0; i < 5; i++) mcu.step(0.1);
    expect(mcu.getTelemetry().uartOutput).toContain('v=3.00');
  });
});
