import { PYTHON_CLASS_DEMO_C, PYTHON_CLASS_DEMO_PY } from '../engine/protocolPresets.ts';
import type { Bench } from './bench.ts';
import { part, type Lesson } from './types.ts';

const supply = () => part('v1', 'dc_source', '5V', 100, 200, { voltage: 5 });
const gnd = () => part('gnd', 'ground', 'GND', 100, 460);
const res = (id: string, x: number, y: number) => part(id, 'resistor', `${id.toUpperCase()} 330`, x, y, { resistance: 330, maxPower: 0.5 });
const led = (id: string, label: string, x: number, y: number, color = 'red') =>
  part(id, 'led', label, x, y, { color, maxCurrentMa: 35 }, 90);

/** How often an LED changes state while the circuit runs */
function* toggles(b: Bench, id: string, seconds: number): Generator<void, number, void> {
  const seen = yield* b.sample(seconds, Math.round(seconds * 40), () => b.lit(id));
  return seen.filter((v, i) => i > 0 && v !== seen[i - 1]).length;
}

const FLOW_CODE = `int count = 0;
int last = 0;
void setup() {
  Serial.begin(9600);
  pinMode(2, INPUT);
  pinMode(13, OUTPUT);
}
void loop() {
  int now = digitalRead(2);
  if (now == 1 && last == 0) {
    count = count + 1;
    if (count % 10 == 0) Serial.println(count);
    if (count >= 30) digitalWrite(13, HIGH);
  }
  last = now;
}
`;

export const NEW_PART_LESSONS: Lesson[] = [
  {
    id: 'gas-alarm',
    level: 'beginner',
    title: 'Gas sensor alarm',
    topic: 'sensor gas smoke MQ-2 alarm',
    goal: 'Light a warning LED when an MQ-2 sensor finds a lot of gas.',
    steps: ['Select the MQ-2 and drag the gas concentration up and down.'],
    observe: ['The digital output DO switches the LED on from about 1000 ppm.'],
    speed: 1,
    parts: [
      supply(),
      part('mq', 'comparator', 'MQ-2', 310, 200, { deviceId: 'mq2_gas', gasPpm: 200 }),
      res('r1', 460, 200),
      led('led', 'ALARM', 580, 300),
      gnd(),
    ],
    nets: [['v1.pos', 'mq.vcc'], ['mq.do', 'r1.a'], ['r1.b', 'led.a'], ['led.k', 'mq.gnd', 'v1.neg', 'gnd.gnd']],
    *check(b) {
      b.set('mq', 'gasPpm', 200);
      yield* b.run(0.01);
      b.expect('Quiet in clean air', !b.lit('led'));
      b.set('mq', 'gasPpm', 1500);
      yield* b.run(0.01);
      b.expect('Alarm when there is gas', b.lit('led'));
    },
  },
  {
    id: 'tilt-switch',
    level: 'beginner',
    title: 'Tilt switch warning light',
    topic: 'sensor tilt switch SW-520D',
    goal: 'Light an LED when a tilt switch module is tipped over.',
    steps: ['Select the tilt module and tick Tilted, then untick it.'],
    observe: ['The LED is off while upright and on while tilted.'],
    speed: 1,
    parts: [
      supply(),
      part('tilt', 'comparator', 'SW-520D', 300, 200, { deviceId: 'vibration_sw520', tilted: false }),
      res('r1', 460, 200),
      led('led', 'LED', 580, 300),
      gnd(),
    ],
    nets: [['v1.pos', 'tilt.vcc'], ['tilt.out', 'r1.a'], ['r1.b', 'led.a'], ['led.k', 'tilt.gnd', 'v1.neg', 'gnd.gnd']],
    *check(b) {
      b.set('tilt', 'tilted', false);
      yield* b.run(0.01);
      b.expect('Off while upright', !b.lit('led'));
      b.set('tilt', 'tilted', true);
      yield* b.run(0.01);
      b.expect('On when tilted', b.lit('led'));
    },
  },
  {
    id: 'flow-counter',
    level: 'beginner',
    title: 'Count water flow pulses',
    topic: 'sensor water flow meter YF-S201 counting microcontroller',
    goal: 'Count the pulses of a flow sensor and light an LED after 30 of them.',
    steps: ['Select the flow sensor and set the flow to 10 L/min.', 'Watch the serial monitor count.'],
    observe: ['The sensor gives 7.5 pulses per second for each litre per minute. The LED lights at 30 pulses.'],
    speed: 1,
    parts: [
      supply(),
      part('flow', 'comparator', 'YF-S201', 300, 200, { deviceId: 'water_flow', vdd: 5, flowLpm: 0, simStepUs: 500 }),
      part('mcu', 'mcu_rv32', 'U1', 560, 240, { clockHz: 1_000_000, mode: 'c', code: FLOW_CODE }),
      res('r1', 740, 140),
      led('led', 'LED', 860, 260),
      gnd(),
    ],
    nets: [
      ['v1.pos', 'flow.vcc'],
      ['flow.out', 'mcu.d2'],
      ['mcu.d13', 'r1.a'],
      ['r1.b', 'led.a'],
      ['led.k', 'mcu.gnd', 'flow.gnd', 'v1.neg', 'gnd.gnd'],
    ],
    *check(b) {
      b.set('flow', 'flowLpm', 0);
      yield* b.run(0.3);
      b.expect('No pulses without flow', !b.lit('led') && !b.uart('mcu').includes('10'));
      b.set('flow', 'flowLpm', 10);
      yield* b.run(0.8);
      b.expect('Counts 30 pulses and lights the LED', b.lit('led') && b.uart('mcu').includes('30'));
    },
  },
  {
    id: 'cd4060-timer',
    level: 'beginner',
    title: 'CD4060 timer',
    topic: 'timer counter divider oscillator CD4060',
    goal: 'Divide a fast oscillator down to slow blinks with one chip.',
    steps: ['Watch the two LEDs.', 'Compare how fast they blink.'],
    observe: ['Q14 blinks twice a second and Q13 twice as fast: each stage halves the frequency.'],
    speed: 1,
    parts: [
      supply(),
      part('u1', 'comparator', 'CD4060', 320, 240, { deviceId: 'ic_cd4060', vdd: 5, crystalHz: 32768 }),
      res('r1', 500, 120),
      led('slow', 'Q14', 620, 200),
      res('r2', 500, 360),
      led('fast', 'Q13', 740, 340, 'green'),
      gnd(),
    ],
    nets: [
      ['v1.pos', 'u1.vcc'],
      ['u1.q14', 'r1.a'],
      ['r1.b', 'slow.a'],
      ['u1.q13', 'r2.a'],
      ['r2.b', 'fast.a'],
      ['v1.neg', 'u1.gnd', 'u1.rst', 'slow.k', 'fast.k', 'gnd.gnd'],
    ],
    *check(b) {
      const slow = yield* toggles(b, 'slow', 2);
      const fast = yield* toggles(b, 'fast', 2);
      b.expect('Q14 blinks', slow >= 6 && slow <= 10, `${slow} changes in 2 s`);
      b.expect('Q13 blinks twice as fast', fast >= 14 && fast <= 18, `${fast} changes in 2 s`);
    },
  },
  {
    id: 'python-class',
    level: 'beginner',
    title: 'Blink with a Python class',
    topic: 'Python class object microcontroller',
    goal: 'Use one Python class to make two objects that blink at different rates.',
    steps: ['Open the code of U1 and read the class.', 'Watch both LEDs and the serial monitor.'],
    observe: ['Each object keeps its own pin, timing and count.'],
    speed: 1,
    parts: [
      part('mcu', 'mcu_rv32', 'U1', 240, 220, { clockHz: 1_000_000, mode: 'c', python: PYTHON_CLASS_DEMO_PY, code: PYTHON_CLASS_DEMO_C }),
      res('r1', 440, 120),
      led('led1', 'D13', 560, 220, 'green'),
      res('r2', 440, 340),
      led('led2', 'D12', 680, 340),
      gnd(),
    ],
    nets: [
      ['mcu.d13', 'r1.a'],
      ['r1.b', 'led1.a'],
      ['mcu.d12', 'r2.a'],
      ['r2.b', 'led2.a'],
      ['mcu.gnd', 'led1.k', 'led2.k', 'gnd.gnd'],
    ],
    *check(b) {
      const a = yield* toggles(b, 'led1', 3);
      const c = yield* toggles(b, 'led2', 3);
      b.expect('First object blinks its LED', a >= 2, `${a} changes`);
      b.expect('Second object blinks its LED', c >= 2, `${c} changes`);
      b.expect('They blink at different rates', a !== c);
    },
  },
];
