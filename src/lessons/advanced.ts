import { componentTypeToArchId } from '../engine/mcu/registry.ts';
import { compilePython } from '../python/compile.ts';
import { part, type Lesson, type LessonPart } from './types.ts';

const f = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '?');

const mcu = (code: string) => part('mcu', 'mcu_rv32', 'U1', 160, 260, { code, mode: 'c', clockHz: 1_000_000 });
const gnd = (x: number, y: number) => part('gnd', 'ground', 'GND', x, y);
const res = (id: string, label: string, ohms: number, x: number, y: number) =>
  part(id, 'resistor', label, x, y, { resistance: ohms, maxPower: 0.5 });
const led = (x: number, y: number): LessonPart => part('led', 'led', 'LED', x, y, { color: 'red', maxCurrentMa: 35 }, 90);

const BLINK = `void setup() {
  pinMode(13, OUTPUT);
}

void loop() {
  digitalWrite(13, HIGH);
  delay(100);
  digitalWrite(13, LOW);
  delay(100);
}
`;

const BUTTON = `void setup() {
  pinMode(2, INPUT_PULLUP);
  pinMode(13, OUTPUT);
}

void loop() {
  if (digitalRead(2) == LOW) digitalWrite(13, HIGH);
  else digitalWrite(13, LOW);
}
`;

const ANALOG = `void setup() {
  Serial.begin(115200);
  pinMode(13, OUTPUT);
}

void loop() {
  int raw = analogRead(A0);
  Serial.print("A0=");
  Serial.println(raw);
  if (raw > 512) digitalWrite(13, HIGH);
  else digitalWrite(13, LOW);
  delay(50);
}
`;

const PWM = `void setup() {
  pinMode(9, OUTPUT);
}

void loop() {
  analogWrite(9, analogRead(A0) / 4);
  delay(10);
}
`;

const SERIAL = `void setup() {
  Serial.begin(115200);
  pinMode(13, OUTPUT);
}

void loop() {
  if (Serial.available() > 0) {
    char c = Serial.read();
    if (c == '1') digitalWrite(13, HIGH);
    if (c == '0') digitalWrite(13, LOW);
    Serial.print("got ");
    Serial.println(c);
  }
}
`;

const PYTHON = `from machine import Pin
import time

led = Pin("D13", Pin.OUT)
while True:
    led.toggle()
    time.sleep(0.2)
`;

/** A board running the Python script: the C translation plus the source, so the editor opens in Python mode. */
const pythonParts = () => {
  const [board, ...rest] = blinkParts(compilePython(PYTHON, componentTypeToArchId('mcu_rv32', {})).code);
  return [{ ...board!, props: { ...board!.props, python: PYTHON } }, ...rest];
};

const blinkParts = (code: string) => [mcu(code), res('r1', 'R 330', 330, 360, 340), led(460, 400), gnd(460, 500)];
const blinkNets = [['mcu.d13', 'r1.a'], ['r1.b', 'led.a'], ['led.k', 'gnd.gnd', 'mcu.gnd']];
const potPart = () => part('pot', 'potentiometer', 'POT', 0, 520, { resistance: 10000, wiper: 0.5 });

export const ADVANCED_LESSONS: Lesson[] = [
  {
    id: 'mcu-blink',
    level: 'advanced',
    title: 'Blink with code',
    topic: 'microcontroller Arduino',
    goal: 'Write a program that blinks an LED on pin D13.',
    steps: ['Press "Show code".', 'Change the two delay values (up to 900 ms) and press Compile & Run.'],
    observe: ['The LED turns on and off at the speed set in the code.'],
    speed: 1,
    parts: blinkParts(BLINK),
    nets: blinkNets,
    probes: [['D13', 'mcu:d13']],
    *check(b) {
      const s = yield* b.sample(3, 300, () => b.lit('led'));
      const flips = s.filter((v, i) => i > 0 && v !== s[i - 1]).length;
      b.expect('The LED keeps blinking', flips >= 3, `${flips} changes in 3 s`);
    },
  },
  {
    id: 'mcu-button',
    level: 'advanced',
    title: 'Read a button in code',
    topic: 'microcontroller digital input',
    goal: 'Use digitalRead with the internal pull-up resistor.',
    steps: ['Hold the button on the canvas.', 'Press "Show code" to see how it is read.'],
    observe: ['The pin reads LOW when pressed, and the LED lights.'],
    speed: 1,
    parts: [...blinkParts(BUTTON), part('btn', 'pushbutton', 'BTN', 360, 120, { pressed: false })],
    nets: [['mcu.d13', 'r1.a'], ['r1.b', 'led.a'], ['mcu.d2', 'btn.a'], ['led.k', 'btn.b', 'gnd.gnd', 'mcu.gnd']],
    *check(b) {
      b.set('btn', 'pressed', false);
      yield* b.run(0.05);
      b.expect('Off when released', !b.lit('led'));
      b.set('btn', 'pressed', true);
      yield* b.run(0.05);
      b.expect('On when pressed', b.lit('led'));
    },
  },
  {
    id: 'mcu-analog',
    level: 'advanced',
    title: 'Read a sensor value',
    topic: 'microcontroller analog serial',
    goal: 'Read a voltage with analogRead and print it to the serial monitor.',
    steps: ['Select the potentiometer and move its wiper.', 'Press "Show code" and watch the serial monitor.'],
    observe: ['The number goes from 0 to 1023.', 'Above 512 the LED turns on.'],
    speed: 1,
    parts: [...blinkParts(ANALOG), potPart()],
    nets: [['mcu.d13', 'r1.a'], ['r1.b', 'led.a'], ['mcu.a0', 'pot.w'], ['mcu.5v', 'pot.b'], ['led.k', 'pot.a', 'gnd.gnd', 'mcu.gnd']],
    probes: [['A0', 'mcu:a0']],
    *check(b) {
      b.set('pot', 'wiper', 0.1);
      yield* b.run(0.15);
      const low = b.lit('led');
      b.set('pot', 'wiper', 0.9);
      yield* b.run(0.15);
      b.expect('LED follows the knob', !low && b.lit('led'));
      b.expect('Readings are printed', /A0=\d+/.test(b.uart('mcu')));
    },
  },
  {
    id: 'mcu-pwm',
    level: 'advanced',
    title: 'PWM dimming',
    topic: 'microcontroller PWM',
    goal: 'Set LED brightness with analogWrite.',
    steps: ['Move the potentiometer wiper.', 'Look at D9 on the scope.'],
    observe: ['D9 switches quickly; a wider pulse gives a brighter LED.'],
    speed: 0.05,
    parts: [mcu(PWM), res('r1', 'R 330', 330, 360, 260), led(460, 320), potPart(), gnd(460, 500)],
    nets: [['mcu.d9', 'r1.a'], ['r1.b', 'led.a'], ['mcu.a0', 'pot.w'], ['mcu.5v', 'pot.b'], ['led.k', 'pot.a', 'gnd.gnd', 'mcu.gnd']],
    probes: [['D9 PWM', 'mcu:d9']],
    *check(b) {
      b.set('pot', 'wiper', 0.2);
      yield* b.run(0.05);
      const low = b.mcu('mcu')?.pwmDuty[9] ?? NaN;
      b.set('pot', 'wiper', 0.8);
      yield* b.run(0.05);
      const high = b.mcu('mcu')?.pwmDuty[9] ?? NaN;
      b.expect('Duty follows the knob', high > low + 80, `duty ${f(low, 0)} then ${f(high, 0)}`);
    },
  },
  {
    id: 'mcu-serial',
    level: 'advanced',
    title: 'Control a pin from the serial monitor',
    topic: 'microcontroller serial input',
    goal: 'Send characters to a program and let it switch an LED.',
    steps: ['Press "Show code".', 'Type 1 in the box under the serial monitor and press Send.', 'Send 0.'],
    observe: ['1 turns the LED on, 0 turns it off.', 'The program answers with the character it got.'],
    speed: 1,
    parts: blinkParts(SERIAL),
    nets: blinkNets,
    probes: [['D13', 'mcu:d13']],
    *check(b) {
      yield* b.run(0.05);
      b.send('mcu', '1\n');
      yield* b.run(0.1);
      b.expect('Sending 1 lights the LED', b.lit('led'));
      b.send('mcu', '0\n');
      yield* b.run(0.1);
      b.expect('Sending 0 turns it off', !b.lit('led'));
      b.expect('The program answers', b.uart('mcu').includes('got 1'));
    },
  },
  {
    id: 'mcu-python',
    level: 'advanced',
    title: 'Blink with Python',
    topic: 'microcontroller MicroPython',
    goal: 'Write the blink program in MicroPython instead of C.',
    steps: ['Press "Show code". The Python button is already on.', 'Change the sleep time (up to 0.9) and press Compile & Run.'],
    observe: ['The LED toggles each time the sleep ends.'],
    speed: 1,
    parts: pythonParts(),
    nets: blinkNets,
    probes: [['D13', 'mcu:d13']],
    *check(b) {
      const s = yield* b.sample(3, 300, () => b.lit('led'));
      const flips = s.filter((v, i) => i > 0 && v !== s[i - 1]).length;
      b.expect('The LED keeps blinking', flips >= 3, `${flips} changes in 3 s`);
    },
  },
];
