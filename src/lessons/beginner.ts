import { part, type Lesson, type LessonPart } from './types.ts';

const f = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '?');

const supply = (volts: number): LessonPart => part('v1', 'dc_source', `${volts}V`, 100, 200, { voltage: volts });
const gnd = (x = 100, y = 340) => part('gnd', 'ground', 'GND', x, y);
const res = (id: string, label: string, ohms: number, x: number, y: number, vertical = false) =>
  part(id, 'resistor', label, x, y, { resistance: ohms, maxPower: 0.5 }, vertical ? 90 : 0);
const led = (id: string, label: string, color: string, x: number, y: number, vertical = true) =>
  part(id, 'led', label, x, y, { color, maxCurrentMa: 35 }, vertical ? 90 : 0);

/** Two logic switches, one gate and an LED on the output */
function gateLesson(
  id: string,
  title: string,
  type: 'gate_and' | 'gate_or' | 'gate_xor' | 'gate_nand',
  rule: string,
  table: [boolean, boolean, boolean, boolean],
): Lesson {
  const name = type.slice(5).toUpperCase();
  return {
    id,
    level: 'beginner',
    title,
    topic: 'logic gate',
    goal: `See the truth table of the ${name} gate: ${rule}.`,
    steps: ['Click switch A to toggle it between 0 and 1.', 'Click switch B.', 'Try all four combinations.'],
    observe: [`The LED is on ${rule}.`],
    speed: 1,
    parts: [
      part('a', 'logic_in', 'A', 100, 160, { state: false, vdd: 5 }),
      part('b', 'logic_in', 'B', 100, 280, { state: false, vdd: 5 }),
      part('u1', type, name, 280, 220, { vdd: 5 }),
      res('r1', 'R1', 330, 420, 220),
      led('led', 'Y', 'green', 540, 280),
      gnd(540, 380),
    ],
    nets: [
      ['a.out', 'u1.a'],
      ['b.out', 'u1.b'],
      ['u1.y', 'r1.a'],
      ['r1.b', 'led.a'],
      ['led.k', 'gnd.gnd'],
    ],
    *check(b) {
      const combos: Array<[boolean, boolean]> = [[false, false], [false, true], [true, false], [true, true]];
      for (const [i, [a, c]] of combos.entries()) {
        b.set('a', 'state', a);
        b.set('b', 'state', c);
        yield* b.run(0.005);
        const want = table[i]!;
        b.expect(`A=${Number(a)} B=${Number(c)} gives ${Number(want)}`, b.lit('led') === want, `LED ${b.lit('led') ? 'on' : 'off'}`);
      }
    },
  };
}

export const BEGINNER_LESSONS: Lesson[] = [
  {
    id: 'first-led',
    level: 'beginner',
    title: 'Light your first LED',
    topic: 'LED',
    goal: 'Power an LED safely with a resistor in series.',
    steps: [
      'Follow the loop: battery +, resistor, LED, ground, battery -.',
      'Click the resistor and change its value from 330 to 1000 ohm.',
    ],
    observe: ['The LED glows and current flows round the loop.', 'A bigger resistor means less current and a dimmer LED.'],
    speed: 1,
    parts: [supply(5), res('r1', 'R1', 330, 240, 120), led('led', 'LED', 'red', 340, 200), gnd()],
    nets: [['v1.pos', 'r1.a'], ['r1.b', 'led.a'], ['led.k', 'v1.neg', 'gnd.gnd']],
    probes: [['LED voltage', 'led:a']],
    *check(b) {
      yield* b.run(0.01);
      b.expect('LED is lit', b.lit('led'), `${f(b.mA('led'), 1)} mA`);
      b.expect('Current is safe (under 30 mA)', b.mA('led') < 30 && b.healthy('led'), `${f(b.mA('led'), 1)} mA`);
    },
  },
  {
    id: 'switch-led',
    level: 'beginner',
    title: 'Switch a light on and off',
    topic: 'switch',
    goal: 'A switch opens or closes the loop.',
    steps: ['Click the switch on the canvas.', 'Click it again.'],
    observe: ['Closed switch: the LED is on.', 'Open switch: no current anywhere in the loop.'],
    speed: 1,
    parts: [
      supply(5),
      part('sw', 'switch_spst', 'SW1', 200, 120, { closed: false }),
      res('r1', 'R1', 330, 340, 120),
      led('led', 'LED', 'green', 440, 200),
      gnd(),
    ],
    nets: [['v1.pos', 'sw.a'], ['sw.b', 'r1.a'], ['r1.b', 'led.a'], ['led.k', 'v1.neg', 'gnd.gnd']],
    *check(b) {
      b.set('sw', 'closed', false);
      yield* b.run(0.01);
      b.expect('Off when the switch is open', !b.lit('led'));
      b.set('sw', 'closed', true);
      yield* b.run(0.01);
      b.expect('On when the switch is closed', b.lit('led'), `${f(b.mA('led'), 1)} mA`);
    },
  },
  {
    id: 'button-led',
    level: 'beginner',
    title: 'Push button',
    topic: 'button input',
    goal: 'A push button conducts only while you hold it.',
    steps: ['Press and hold the button on the canvas.', 'Let go.'],
    observe: ['The LED follows your finger.'],
    speed: 1,
    parts: [
      supply(5),
      part('btn', 'pushbutton', 'BTN', 200, 120, { pressed: false }),
      res('r1', 'R1', 330, 340, 120),
      led('led', 'LED', 'amber', 440, 200),
      gnd(),
    ],
    nets: [['v1.pos', 'btn.a'], ['btn.b', 'r1.a'], ['r1.b', 'led.a'], ['led.k', 'v1.neg', 'gnd.gnd']],
    *check(b) {
      b.set('btn', 'pressed', false);
      yield* b.run(0.01);
      b.expect('Off when released', !b.lit('led'));
      b.set('btn', 'pressed', true);
      yield* b.run(0.01);
      b.expect('On while pressed', b.lit('led'));
    },
  },
  {
    id: 'voltage-divider',
    level: 'beginner',
    title: 'Voltage divider',
    topic: 'resistors',
    goal: 'Two resistors split 9 V in proportion to their values.',
    steps: ['Read the voltage between R1 and R2 (scope channel 1).', 'Change R2 and read it again.'],
    observe: ['With R1 = 2k and R2 = 1k the middle sits at 3 V: Vout = 9 x R2 / (R1 + R2).'],
    speed: 1,
    parts: [supply(9), res('r1', 'R1', 2000, 260, 160, true), res('r2', 'R2', 1000, 260, 280, true), gnd(100, 380)],
    nets: [['v1.pos', 'r1.a'], ['r1.b', 'r2.a'], ['r2.b', 'v1.neg', 'gnd.gnd']],
    probes: [['Vout', 'r2:a']],
    *check(b) {
      yield* b.run(0.01);
      const v = b.v('r2:a');
      b.expect('Middle point is 3 V (one third of 9 V)', Math.abs(v - 3) < 0.15, `${f(v)} V`);
    },
  },
  {
    id: 'series-leds',
    level: 'beginner',
    title: 'LEDs in series',
    topic: 'LED',
    goal: 'Parts in series share the same current.',
    steps: ['Look at the current through each LED.', 'Change the resistor and watch both change together.'],
    observe: ['Both LEDs are equally bright.', 'Their forward voltages add up, so less is left for the resistor.'],
    speed: 1,
    parts: [
      supply(9),
      res('r1', 'R1', 470, 220, 120),
      led('d1', 'LED1', 'red', 360, 120, false),
      led('d2', 'LED2', 'green', 480, 120, false),
      gnd(),
    ],
    nets: [['v1.pos', 'r1.a'], ['r1.b', 'd1.a'], ['d1.k', 'd2.a'], ['d2.k', 'v1.neg', 'gnd.gnd']],
    *check(b) {
      yield* b.run(0.01);
      b.expect('Both LEDs are lit', b.lit('d1') && b.lit('d2'));
      b.expect('Same current in both', Math.abs(b.mA('d1') - b.mA('d2')) < 0.3, `${f(b.mA('d1'))} / ${f(b.mA('d2'))} mA`);
    },
  },
  {
    id: 'parallel-leds',
    level: 'beginner',
    title: 'LEDs in parallel',
    topic: 'LED',
    goal: 'Parallel branches each take their own current; the supply gives the sum.',
    steps: ['Delete one branch and see that the other is unchanged.', 'Press Undo.'],
    observe: ['Each branch needs its own resistor.'],
    speed: 1,
    parts: [
      supply(5),
      res('r1', 'R1', 330, 260, 160, true),
      led('d1', 'LED1', 'red', 260, 280),
      res('r2', 'R2', 680, 380, 160, true),
      led('d2', 'LED2', 'yellow', 380, 280),
      gnd(100, 380),
    ],
    nets: [['v1.pos', 'r1.a', 'r2.a'], ['r1.b', 'd1.a'], ['r2.b', 'd2.a'], ['d1.k', 'd2.k', 'v1.neg', 'gnd.gnd']],
    *check(b) {
      yield* b.run(0.01);
      b.expect('Both LEDs are lit', b.lit('d1') && b.lit('d2'));
      b.expect('The 330 ohm branch takes more current', b.mA('d1') > b.mA('d2') * 1.4, `${f(b.mA('d1'))} / ${f(b.mA('d2'))} mA`);
    },
  },
  {
    id: 'pot-dimmer',
    level: 'beginner',
    title: 'Dimmer knob',
    topic: 'potentiometer',
    goal: 'A potentiometer is a variable resistor that can set brightness.',
    steps: ['Select the potentiometer.', 'Move the Wiper Position slider from one end to the other.'],
    observe: ['More resistance between terminal 1 and the wiper makes the LED dimmer.'],
    speed: 1,
    parts: [
      supply(5),
      part('pot', 'potentiometer', 'POT', 220, 120, { resistance: 5000, wiper: 0.3 }),
      res('r1', 'R1', 220, 360, 160),
      led('led', 'LED', 'cyan', 460, 220),
      gnd(),
    ],
    nets: [['v1.pos', 'pot.a'], ['pot.w', 'r1.a'], ['r1.b', 'led.a'], ['led.k', 'v1.neg', 'gnd.gnd']],
    *check(b) {
      b.set('pot', 'wiper', 0.05);
      yield* b.run(0.01);
      const bright = b.mA('led');
      b.set('pot', 'wiper', 0.9);
      yield* b.run(0.01);
      const dim = b.mA('led');
      b.expect('Turning the knob changes the brightness', bright > dim * 3, `${f(bright, 1)} mA down to ${f(dim, 1)} mA`);
      b.expect('Never overloads the LED', b.healthy('led'));
    },
  },
  {
    id: 'diode-one-way',
    level: 'beginner',
    title: 'Diodes are one-way',
    topic: 'diode',
    goal: 'Current passes a diode in one direction only.',
    steps: ['Compare the two branches: one diode points down, the other points up.', 'Rotate the blocking diode with R (twice).'],
    observe: ['Only the LED behind the forward diode lights.'],
    speed: 1,
    parts: [
      supply(9),
      part('d1', 'diode', 'D1 forward', 260, 160, { vf: 0.7 }, 90),
      res('r1', 'R1', 470, 260, 260, true),
      led('l1', 'LED1', 'green', 260, 360),
      part('d2', 'diode', 'D2 reversed', 400, 160, { vf: 0.7 }, 270),
      res('r2', 'R2', 470, 400, 260, true),
      led('l2', 'LED2', 'red', 400, 360),
      gnd(100, 460),
    ],
    nets: [
      ['v1.pos', 'd1.a', 'd2.k'],
      ['d1.k', 'r1.a'],
      ['r1.b', 'l1.a'],
      ['d2.a', 'r2.a'],
      ['r2.b', 'l2.a'],
      ['l1.k', 'l2.k', 'v1.neg', 'gnd.gnd'],
    ],
    *check(b) {
      yield* b.run(0.01);
      b.expect('Forward branch lights', b.lit('l1'), `${f(b.mA('l1'), 1)} mA`);
      b.expect('Reversed diode blocks', !b.lit('l2') && b.mA('l2') < 0.1, `${f(b.mA('l2'), 3)} mA`);
    },
  },
  {
    id: 'capacitor-charge',
    level: 'beginner',
    title: 'Charge a capacitor',
    topic: 'RC time constant',
    goal: 'A capacitor charges gradually through a resistor.',
    steps: ['Press Reset, then click the switch to close it.', 'Watch scope channel 1.'],
    observe: ['The voltage rises fast at first, then levels off.', 'After R x C = 0.1 s it has reached about 63% of 5 V.'],
    speed: 0.1,
    parts: [
      supply(5),
      part('sw', 'switch_spst', 'SW1', 200, 120, { closed: false }),
      res('r1', 'R 1k', 1000, 340, 120),
      part('c1', 'capacitor', 'C 100uF', 440, 200, { capacitance: 100e-6 }, 90),
      gnd(),
    ],
    nets: [['v1.pos', 'sw.a'], ['sw.b', 'r1.a'], ['r1.b', 'c1.a'], ['c1.b', 'v1.neg', 'gnd.gnd']],
    probes: [['Capacitor', 'c1:a']],
    *check(b) {
      b.set('sw', 'closed', true);
      yield* b.run(0.1);
      const v1 = b.v('c1:a');
      b.expect('About 63% after one time constant', v1 > 2.7 && v1 < 3.6, `${f(v1)} V`);
      yield* b.run(0.4);
      const v5 = b.v('c1:a');
      b.expect('Nearly full after five', v5 > 4.8, `${f(v5)} V`);
    },
  },
  {
    id: 'multimeter',
    level: 'beginner',
    title: 'Measure with a multimeter',
    topic: 'multimeter',
    goal: 'Measure the voltage across a resistor without disturbing the circuit.',
    steps: ['The meter is in DC volts: red lead on top of R2, black lead on ground.', 'Change R1 and read the display.'],
    observe: ['The meter reads half of 9 V, because R1 equals R2.'],
    speed: 1,
    parts: [
      supply(9),
      res('r1', 'R1', 1000, 240, 160, true),
      res('r2', 'R2', 1000, 240, 280, true),
      part('dmm', 'dmm', 'DMM', 420, 200, { mode: 'dcv', range: 'auto' }),
      gnd(100, 380),
    ],
    nets: [['v1.pos', 'r1.a'], ['r1.b', 'r2.a', 'dmm.vp'], ['r2.b', 'v1.neg', 'gnd.gnd', 'dmm.com']],
    *check(b) {
      yield* b.run(0.5);
      const d = b.telemetry('dmm')?.dmm;
      b.expect('Meter reads about 4.5 V', d !== undefined && Math.abs(d.value - 4.5) < 0.1, d ? `${d.text} ${d.unit}` : 'no reading');
    },
  },
  {
    id: 'light-sensor',
    level: 'beginner',
    title: 'Light sensor',
    topic: 'sensor LDR',
    goal: 'Turn light into a voltage with an LDR divider.',
    steps: ['Select the LDR.', 'Drag the Illuminance slider from dark to bright.'],
    observe: ['More light lowers the LDR resistance, so the middle voltage goes up.'],
    speed: 1,
    parts: [
      supply(5),
      part('ldr', 'ldr', 'LDR', 260, 160, { lux: 250 }, 90),
      res('r1', 'R 10k', 10000, 260, 280, true),
      gnd(100, 380),
    ],
    nets: [['v1.pos', 'ldr.a'], ['ldr.b', 'r1.a'], ['r1.b', 'v1.neg', 'gnd.gnd']],
    probes: [['Sensor out', 'r1:a']],
    *check(b) {
      b.set('ldr', 'lux', 10);
      yield* b.run(0.01);
      const dark = b.v('r1:a');
      b.set('ldr', 'lux', 2000);
      yield* b.run(0.01);
      const bright = b.v('r1:a');
      b.expect('Voltage rises with light', bright - dark > 1.5, `dark ${f(dark)} V, bright ${f(bright)} V`);
    },
  },
  {
    id: 'temp-divider',
    level: 'beginner',
    title: 'Temperature sensor',
    topic: 'sensor thermistor',
    goal: 'Read temperature with an NTC thermistor.',
    steps: ['Select the thermistor.', 'Change the Ambient Temp slider.'],
    observe: ['At 25 C both halves are 10k, so the output is 2.5 V.', 'Hotter means lower resistance and a higher output.'],
    speed: 1,
    parts: [
      supply(5),
      part('th', 'thermistor', 'NTC', 260, 160, { temperatureC: 25, r25: 10000, beta: 3950, thermType: 'ntc' }, 90),
      res('r1', 'R 10k', 10000, 260, 280, true),
      gnd(100, 380),
    ],
    nets: [['v1.pos', 'th.a'], ['th.b', 'r1.a'], ['r1.b', 'v1.neg', 'gnd.gnd']],
    probes: [['Sensor out', 'r1:a']],
    *check(b) {
      b.set('th', 'temperatureC', 25);
      yield* b.run(0.01);
      const room = b.v('r1:a');
      b.expect('About 2.5 V at 25 C', Math.abs(room - 2.5) < 0.2, `${f(room)} V`);
      b.set('th', 'temperatureC', 80);
      yield* b.run(0.01);
      b.expect('Output rises when hot', b.v('r1:a') > room + 1, `${f(b.v('r1:a'))} V`);
    },
  },
  {
    id: 'not-gate',
    level: 'beginner',
    title: 'NOT gate (inverter)',
    topic: 'logic gate',
    goal: 'The output is the opposite of the input.',
    steps: ['Click the input switch.'],
    observe: ['Input 0 gives LED on; input 1 gives LED off.'],
    speed: 1,
    parts: [
      part('a', 'logic_in', 'A', 100, 220, { state: false, vdd: 5 }),
      part('u1', 'gate_not', 'NOT', 240, 220, { vdd: 5 }),
      res('r1', 'R1', 330, 380, 220),
      led('led', 'Y', 'green', 500, 280),
      gnd(500, 380),
    ],
    nets: [['a.out', 'u1.a'], ['u1.y', 'r1.a'], ['r1.b', 'led.a'], ['led.k', 'gnd.gnd']],
    *check(b) {
      b.set('a', 'state', false);
      yield* b.run(0.005);
      b.expect('0 gives 1', b.lit('led'));
      b.set('a', 'state', true);
      yield* b.run(0.005);
      b.expect('1 gives 0', !b.lit('led'));
    },
  },
  gateLesson('and-gate', 'AND gate', 'gate_and', 'only when A and B are both 1', [false, false, false, true]),
  gateLesson('or-gate', 'OR gate', 'gate_or', 'when A or B (or both) is 1', [false, true, true, true]),
  gateLesson('xor-gate', 'XOR gate', 'gate_xor', 'when exactly one of A and B is 1', [false, true, true, false]),
  gateLesson('nand-gate', 'NAND gate', 'gate_nand', 'except when A and B are both 1', [true, true, true, false]),
];
