import { describe, expect, it } from 'vitest';
import { assembleAvr } from '../../src/code/avrAsm.ts';
import { McuInstance } from '../../src/engine/mcu/mcuInstance.ts';

function lines(body: string, top = ''): string[] {
  const mcu = new McuInstance(1_000_000);
  const code = `${top}\nvoid setup() { Serial.begin(9600); ${body} }\nvoid loop() {}`;
  expect(mcu.loadSource(code, 'c', 1_000_000).errors).toEqual([]);
  for (let t = 0; t < 10; t++) mcu.step(0.1);
  return mcu.getTelemetry().uartOutput.replace(/\r/g, '').trim().split('\n');
}

describe('common Arduino features', () => {
  it('has function macros, enums and 2D arrays', () => {
    const top = `#define SQUARE(x) ((x)*(x))
      enum State { IDLE, RUN = 5, STOP };
      const int grid[][3] = {{1, 2, 3}, {4, 5}};`;
    const body = `State s = STOP; Serial.println(SQUARE(2 + 1)); Serial.println(s);
      int g[2][2]; g[1][0] = 7; g[1][1] = g[1][0] + 1; Serial.println(g[1][1]);
      Serial.println(grid[1][1] + grid[1][2]);`;
    expect(lines(body, top)).toEqual(['9', '6', '8', '5']);
  });

  it('formats numbers and text', () => {
    const body = `char b[40]; int n = sprintf(b, "v=%d %02d %s %5.2f %X", 3, 7, "ok", 2.5, 255); Serial.println(b);
      Serial.println(255, HEX); Serial.println(5, BIN); Serial.println(3.14159, 3); Serial.print(F("a"));
      Serial.write('b'); Serial.println(); Serial.printf("%c%u\\n", 'z', 12);`;
    expect(lines(body)).toEqual(['v=3 07 ok  2.50 FF', 'FF', '101', '3.142', 'ab', 'z12']);
  });

  it('has String methods and C string helpers', () => {
    const body = `String s = "  Led:42 "; s.trim(); Serial.println(s.substring(s.indexOf(':') + 1).toInt() + 1);
      s.toUpperCase(); Serial.println(s); Serial.println(s.startsWith("LED")); Serial.println(s[0]);
      char c[8]; strcpy(c, "hi"); strcat(c, "!"); Serial.println(strlen(c)); Serial.println(strcmp(c, "hi!"));`;
    expect(lines(body)).toEqual(['43', 'LED:42', '1', 'L', '3', '0']);
  });

  it('has math, random, bit helpers, range-for, sizeof and default arguments', () => {
    const top = `int pins[] = {2, 3, 4}; const int COUNT = sizeof(pins) / sizeof(pins[0]);
      int add(int a, int b = 10) { return a + b; }`;
    const body = `int sum = 0; for (int p : pins) sum += p; Serial.println(sum + COUNT); Serial.println(add(1));
      byte b = 0; bitSet(b, 3); bitWrite(b, 0, 1); Serial.println(b); Serial.println(sqrt(16.0)); Serial.println(pow(2, 5));
      Serial.println(round(2.6)); randomSeed(7); int r = random(3, 6); Serial.println(r >= 3 && r < 6);
      tone(8, 440, 5); delay(10); noTone(8); shiftOut(8, 9, MSBFIRST, 170); Serial.println("end");`;
    expect(lines(body, top)).toEqual(['12', '11', '9', '4.00', '32.00', '3', '1', 'end']);
  });
});

describe('AVR assembler shorthands', () => {
  it('knows ser, sbr, cbr and the pointer halves', () => {
    const short = assembleAvr('ser r16\nsbr r16, 1\ncbr r16, 3\nldi ZL, 2\nldi XH, 1\n');
    expect(short.errors).toEqual([]);
    expect(short).toEqual(assembleAvr('ldi r16, 0xFF\nori r16, 1\nandi r16, 0xFC\nldi r30, 2\nldi r27, 1\n'));
  });
});
