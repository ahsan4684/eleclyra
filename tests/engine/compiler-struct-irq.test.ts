import { describe, expect, it } from 'vitest';
import { McuInstance } from '../../src/engine/mcu/mcuInstance.ts';
import type { CompiledNetlist, PlacedComponent } from '../../src/engine/types.ts';
import { run } from './python-run.ts';

function lines(code: string, levels: number[] = []): string[] {
  const mcu = new McuInstance(2_000_000);
  expect(mcu.loadSource(code, 'c', 2_000_000).errors).toEqual([]);
  const comp: PlacedComponent = { id: 'm', type: 'mcu_rv32', label: 'U1', x: 0, y: 0, rotation: 0, props: {} };
  const netlist = { nodeCount: 2, pinToNode: { 'm:d2': 1 }, nodePins: { 1: ['m:d2', 'x'] } } as unknown as CompiledNetlist;
  for (let i = 0; i < 400; i++) {
    mcu.syncInputsFromMna(comp, netlist, new Float64Array([0, (levels[Math.floor(i / 20)] ?? 0) * 3.3]));
    mcu.step(0.0005);
  }
  return mcu.getTelemetry().uartOutput.replace(/\r/g, '').trim().split('\n');
}

describe('struct and class', () => {
  it('has fields, arrays, references, copies and methods', () => {
    const code = `struct Note { int freq; float len; const char* name; };
      typedef struct { int x; int y; } Point;
      Note song[] = {{440, 0.5, "A"}, {880, 1.5, "B"}};
      class Counter {
        int n; int step = 1;
      public:
        Counter(int start) : n(start) {}
        void add() { n += step; }
        void twice() { add(); this->add(); }
        int get() const { return n; }
      };
      Counter c(5);
      void move(Point &p) { p.x += 10; }
      int sum(Point p) { p.x += 100; return p.x + p.y; }
      void setup() {
        Serial.begin(9600);
        for (int i = 0; i < 2; i++) { Serial.print(song[i].name); Serial.println(song[i].freq); }
        for (Note n : song) Serial.println(n.len);
        Point a = {1, 2}; Point b = a; move(a); Serial.println(a.x); Serial.println(b.x);
        Serial.println(sum(a)); Serial.println(a.x);
        b = a; Serial.println(b.x);
        c.twice(); Serial.println(c.get());
      }
      void loop() {}`;
    expect(lines(code)).toEqual(['A440', 'B880', '0.50', '1.50', '11', '1', '113', '11', '11', '7']);
  });
});

describe('attachInterrupt', () => {
  it('calls the handler on the edge, also during delay, until detached', () => {
    const code = `volatile int hits = 0;
      void onPress() { hits++; }
      void setup() {
        Serial.begin(9600);
        pinMode(2, INPUT);
        attachInterrupt(digitalPinToInterrupt(2), onPress, RISING);
        delay(65);
        Serial.println(hits);
        detachInterrupt(digitalPinToInterrupt(2));
        delay(60);
        Serial.println(hits);
      }
      void loop() {}`;
    expect(lines(code, [0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1])).toEqual(['3', '3']);
  });
});

describe('Python slicing and comprehensions', () => {
  it('builds new lists', () => {
    const py = `a = [1, 2, 3, 4, 5]
i = 9
print([x * x for x in range(4)])
print([x for x in a if x % 2 == 1])
print(a[1:3], a[:2], a[-2:], a[::-1], a[::2], a[2:i])
x = 7
b = [x for x in a]
print(x, len(b))
`;
    expect(run(py).filter(Boolean)).toEqual(['[0, 1, 4, 9]', '[1, 3, 5]', '[2, 3] [1, 2] [4, 5] [5, 4, 3, 2, 1] [1, 3, 5] [3, 4, 5]', '7 5']);
  });
});
