import { part, type Lesson, type LessonPart } from './types.ts';

const f = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '?');

const supply = (volts: number, x = 100, y = 200, id = 'v1'): LessonPart =>
  part(id, 'dc_source', `${volts}V`, x, y, { voltage: volts });
const gnd = (x = 100, y = 340) => part('gnd', 'ground', 'GND', x, y);
const res = (id: string, label: string, ohms: number, x: number, y: number, vertical = false) =>
  part(id, 'resistor', label, x, y, { resistance: ohms, maxPower: 0.5 }, vertical ? 90 : 0);
const led = (id: string, color: string, x: number, y: number) => part(id, 'led', 'LED', x, y, { color, maxCurrentMa: 35 }, 90);
const gen = (amplitude: number, frequency: number) =>
  part('g1', 'func_gen', 'AC', 100, 220, { waveform: 'sine', amplitude, frequency, offset: 0, duty: 0.5 });
const span = (values: number[]) => Math.max(...values) - Math.min(...values);

export const INTERMEDIATE_LESSONS: Lesson[] = [
  {
    id: 'rc-filter',
    level: 'intermediate',
    title: 'RC low-pass filter',
    topic: 'filter AC',
    goal: 'A resistor and capacitor let slow signals through and shrink fast ones.',
    steps: ['Compare scope channels 1 and 2.', 'Change the AC source frequency from 1000 Hz to 20 Hz.'],
    observe: ['At 1000 Hz the output is much smaller than the input.', 'At 20 Hz they are almost equal.'],
    speed: 0.01,
    parts: [gen(5, 1000), res('r1', 'R 1k', 1000, 240, 160), part('c1', 'capacitor', 'C 1uF', 340, 240, { capacitance: 1e-6 }, 90), gnd()],
    nets: [['g1.pos', 'r1.a'], ['r1.b', 'c1.a'], ['c1.b', 'g1.neg', 'gnd.gnd']],
    probes: [['Input', 'g1:pos'], ['Output', 'c1:a']],
    *check(b) {
      b.set('g1', 'frequency', 1000);
      yield* b.run(0.01);
      const fast = span(yield* b.sample(0.004, 40, () => b.v('c1:a')));
      b.set('g1', 'frequency', 20);
      yield* b.run(0.05);
      const slow = span(yield* b.sample(0.05, 50, () => b.v('c1:a')));
      b.expect('Fast signal is cut down', fast < 3, `${f(fast)} V peak to peak at 1 kHz`);
      b.expect('Slow signal passes', slow > 8, `${f(slow)} V peak to peak at 20 Hz`);
    },
  },
  {
    id: 'half-wave',
    level: 'intermediate',
    title: 'Half-wave rectifier',
    topic: 'rectifier AC',
    goal: 'Turn AC into DC with one diode and a smoothing capacitor.',
    steps: ['Look at the input and output on the scope.', 'Change the capacitor to 1 uF and see the ripple grow.', 'Set it back to 100 uF before you press Check.'],
    observe: ['The output stays positive, about one diode drop below the peak.'],
    speed: 0.02,
    parts: [
      gen(6, 100),
      part('d1', 'diode', 'D1', 220, 160, { vf: 0.7 }),
      part('c1', 'capacitor', 'C 100uF', 320, 240, { capacitance: 100e-6 }, 90),
      res('r1', 'Load 1k', 1000, 440, 240, true),
      gnd(),
    ],
    nets: [['g1.pos', 'd1.a'], ['d1.k', 'c1.a', 'r1.a'], ['c1.b', 'r1.b', 'g1.neg', 'gnd.gnd']],
    probes: [['AC in', 'g1:pos'], ['DC out', 'r1:a']],
    *check(b) {
      yield* b.run(0.05);
      const out = yield* b.sample(0.02, 40, () => b.v('r1:a'));
      b.expect('Output is DC between 4 and 6 V', Math.min(...out) > 4 && Math.max(...out) < 6, `${f(Math.min(...out))} to ${f(Math.max(...out))} V`);
      b.expect('Ripple is small', span(out) < 1, `${f(span(out))} V`);
    },
  },
  {
    id: 'zener',
    level: 'intermediate',
    title: 'Zener voltage clamp',
    topic: 'regulator zener',
    goal: 'A zener diode holds a steady voltage when the supply changes.',
    steps: ['Change the supply from 9 V to 12 V.', 'Read the output each time.'],
    observe: ['The output stays near 5.1 V; the resistor takes up the difference.'],
    speed: 1,
    parts: [supply(9), res('r1', 'R 330', 330, 240, 120), part('z1', 'zener', 'Z 5V1', 340, 220, { vz: 5.1 }, 270), gnd()],
    nets: [['v1.pos', 'r1.a'], ['r1.b', 'z1.k'], ['z1.a', 'v1.neg', 'gnd.gnd']],
    probes: [['Out', 'z1:k']],
    *check(b) {
      b.set('v1', 'voltage', 9);
      yield* b.run(0.01);
      const a = b.v('z1:k');
      b.set('v1', 'voltage', 12);
      yield* b.run(0.01);
      const c = b.v('z1:k');
      b.expect('About 5.1 V from 9 V', Math.abs(a - 5.1) < 0.5, `${f(a)} V`);
      b.expect('Barely moves at 12 V', Math.abs(c - a) < 0.4, `${f(c)} V`);
    },
  },
  {
    id: 'npn-switch',
    level: 'intermediate',
    title: 'Transistor switch',
    topic: 'transistor NPN',
    goal: 'A tiny base current switches a larger collector current.',
    steps: ['Hold the button.'],
    observe: ['The LED lights while the button is held.', 'The base current is far smaller than the LED current.'],
    speed: 1,
    parts: [
      supply(5),
      part('btn', 'pushbutton', 'BTN', 220, 240, { pressed: false }),
      res('rb', 'Rb 4k7', 4700, 340, 240),
      part('q1', 'npn_bjt', 'Q1', 460, 240, { beta: 150 }),
      res('rc', 'Rc 330', 330, 480, 60, true),
      led('led', 'red', 480, 140),
      gnd(100, 380),
    ],
    nets: [['v1.pos', 'btn.a', 'rc.a'], ['btn.b', 'rb.a'], ['rb.b', 'q1.b'], ['rc.b', 'led.a'], ['led.k', 'q1.c'], ['q1.e', 'v1.neg', 'gnd.gnd']],
    *check(b) {
      b.set('btn', 'pressed', false);
      yield* b.run(0.01);
      b.expect('Off with no base current', !b.lit('led'));
      b.set('btn', 'pressed', true);
      yield* b.run(0.01);
      b.expect('On when driven', b.lit('led'), `${f(b.mA('led'), 1)} mA`);
      b.expect('Base current is much smaller', b.mA('rb') * 5 < b.mA('led'), `${f(b.mA('rb'))} mA base`);
    },
  },
  {
    id: 'mosfet-motor',
    level: 'intermediate',
    title: 'MOSFET motor switch',
    topic: 'motor MOSFET',
    goal: 'Switch a motor with a MOSFET and protect it with a flyback diode.',
    steps: ['Hold the button to run the motor.'],
    observe: ['The motor spins up while held.', 'The diode gives the motor current a safe path when it switches off.'],
    speed: 1,
    parts: [
      supply(5),
      part('btn', 'pushbutton', 'BTN', 220, 280, { pressed: false }),
      res('rg', 'Rg 10k', 10000, 320, 380, true),
      part('q1', 'nmos', 'Q1', 440, 280, { vth: 1.8, kp: 0.8 }),
      part('m1', 'dc_motor', 'M', 460, 140, {}, 90),
      part('d1', 'diode', 'Flyback', 580, 140, { vf: 0.7 }, 270),
      gnd(100, 480),
    ],
    nets: [['v1.pos', 'btn.a', 'm1.pos', 'd1.k'], ['btn.b', 'q1.g', 'rg.a'], ['q1.d', 'm1.neg', 'd1.a'], ['q1.s', 'rg.b', 'v1.neg', 'gnd.gnd']],
    *check(b) {
      b.set('btn', 'pressed', false);
      yield* b.run(0.02);
      b.expect('Motor off', b.mA('m1') < 5, `${f(b.mA('m1'), 1)} mA`);
      b.set('btn', 'pressed', true);
      yield* b.run(0.2);
      const rpm = Math.abs(b.telemetry('m1')?.motorRpm ?? 0);
      b.expect('Motor spins', rpm > 100, `${f(rpm, 0)} rpm`);
    },
  },
  {
    id: 'relay',
    level: 'intermediate',
    title: 'Relay control',
    topic: 'relay',
    goal: 'A 5 V coil switches a completely separate 9 V lamp circuit.',
    steps: ['Click the switch to energise the coil.'],
    observe: ['The contact closes and the LED lights from the other supply.'],
    speed: 1,
    parts: [
      supply(5),
      part('sw', 'switch_spst', 'SW1', 220, 120, { closed: false }),
      part('k1', 'relay', 'K1', 380, 220, { coilResistance: 120, pickupVoltage: 3 }),
      res('r1', 'R 680', 680, 520, 140),
      led('led', 'yellow', 620, 220),
      supply(9, 720, 220, 'v2'),
      gnd(100, 360),
    ],
    nets: [
      ['v1.pos', 'sw.a'],
      ['sw.b', 'k1.coil_a'],
      ['k1.coil_b', 'v1.neg', 'gnd.gnd'],
      ['v2.pos', 'k1.com'],
      ['k1.no', 'r1.a'],
      ['r1.b', 'led.a'],
      ['led.k', 'v2.neg'],
    ],
    *check(b) {
      b.set('sw', 'closed', false);
      yield* b.run(0.02);
      b.expect('Lamp off', !b.lit('led'));
      b.set('sw', 'closed', true);
      yield* b.run(0.02);
      b.expect('Relay pulls in and lamp lights', b.lit('led'), `${f(b.mA('led'), 1)} mA`);
    },
  },
  {
    id: 'timer-555',
    level: 'intermediate',
    title: '555 blinker',
    topic: '555 timer oscillator',
    goal: 'The 555 timer blinks an LED with no code.',
    steps: ['Watch the LED and the capacitor voltage.', 'Change R2 to change the speed.'],
    observe: ['The capacitor swings between one third and two thirds of 5 V.', 'About 7 blinks per second.'],
    speed: 0.3,
    parts: [
      supply(5),
      res('r1', 'R1 1k', 1000, 260, 100, true),
      res('r2', 'R2 10k', 10000, 260, 220, true),
      part('c1', 'capacitor', 'C 10uF', 260, 340, { capacitance: 10e-6 }, 90),
      part('u1', 'timer_555', '555', 430, 220),
      res('r3', 'R3 330', 330, 580, 260),
      led('led', 'red', 680, 340),
      gnd(100, 440),
    ],
    nets: [
      ['r1.b', 'r2.a', 'u1.disch'],
      ['v1.pos', 'u1.vcc', 'u1.reset', 'r1.a'],
      ['r2.b', 'c1.a', 'u1.thres', 'u1.trig'],
      ['u1.out', 'r3.a'],
      ['r3.b', 'led.a'],
      ['c1.b', 'led.k', 'u1.gnd', 'v1.neg', 'gnd.gnd'],
    ],
    probes: [['Capacitor', 'c1:a'], ['Output', 'u1:out']],
    *check(b) {
      b.set('r2', 'resistance', 10000);
      yield* b.run(0.1);
      const out = yield* b.sample(0.6, 120, () => b.v('u1:out') > 2);
      const flips = out.filter((v, i) => i > 0 && v !== out[i - 1]).length;
      b.expect('Output keeps switching', flips >= 4, `${flips} changes in 0.6 s`);
    },
  },
  {
    id: 'opamp-gain',
    level: 'intermediate',
    title: 'Op-amp amplifier',
    topic: 'op-amp',
    goal: 'Set a voltage gain with two resistors.',
    steps: ['Compare input and output.', 'Change Rf and measure again.', 'Set Rf back to 2000 ohm before you press Check.'],
    observe: ['Gain = 1 + Rf / Rg = 3, so 1 V in gives 3 V out.'],
    speed: 1,
    parts: [
      supply(1, 100, 180),
      part('u1', 'opamp', 'OP', 280, 140, { gain: 100000, railV: 12 }),
      res('rf', 'Rf 2k', 2000, 280, 260),
      res('rg', 'Rg 1k', 1000, 180, 320, true),
      res('rl', 'Load', 10000, 420, 240, true),
      gnd(100, 420),
    ],
    nets: [['v1.pos', 'u1.inp'], ['u1.inn', 'rf.a', 'rg.a'], ['u1.out', 'rf.b', 'rl.a'], ['rg.b', 'rl.b', 'v1.neg', 'gnd.gnd']],
    probes: [['Input', 'u1:inp'], ['Output', 'u1:out']],
    *check(b) {
      yield* b.run(0.01);
      b.expect('Three times the input', Math.abs(b.v('u1:out') - 3) < 0.1, `${f(b.v('u1:out'))} V`);
    },
  },
  {
    id: 'night-light',
    level: 'intermediate',
    title: 'Automatic night light',
    topic: 'comparator sensor',
    goal: 'Use an op-amp as a comparator so an LED comes on in the dark.',
    steps: ['Select the LDR and drag the light level down, then up.'],
    observe: ['The LED turns on when the sensor voltage falls below the 2.5 V reference.'],
    speed: 1,
    parts: [
      supply(5),
      res('ra', '10k', 10000, 240, 100, true),
      res('rb', '10k', 10000, 240, 220, true),
      part('ldr', 'ldr', 'LDR', 340, 240, { lux: 500 }, 90),
      res('r1', '10k', 10000, 340, 360, true),
      part('u1', 'opamp', 'CMP', 480, 200, { gain: 100000, railV: 5 }),
      res('r2', 'R 330', 330, 620, 200),
      led('led', 'white', 720, 280),
      gnd(100, 480),
    ],
    nets: [
      ['v1.pos', 'ra.a', 'ldr.a'],
      ['ra.b', 'rb.a', 'u1.inp'],
      ['ldr.b', 'r1.a', 'u1.inn'],
      ['u1.out', 'r2.a'],
      ['r2.b', 'led.a'],
      ['rb.b', 'r1.b', 'led.k', 'v1.neg', 'gnd.gnd'],
    ],
    *check(b) {
      b.set('ldr', 'lux', 2000);
      yield* b.run(0.01);
      b.expect('Off in bright light', !b.lit('led'));
      b.set('ldr', 'lux', 2);
      yield* b.run(0.01);
      b.expect('On in the dark', b.lit('led'), `${f(b.mA('led'), 1)} mA`);
    },
  },
  {
    id: 'half-adder',
    level: 'intermediate',
    title: 'Half adder',
    topic: 'logic adder',
    goal: 'Add two bits with an XOR gate (sum) and an AND gate (carry).',
    steps: ['Try all four combinations of A and B.'],
    observe: ['1 + 1 gives sum 0 and carry 1: binary 10.'],
    speed: 1,
    parts: [
      part('a', 'logic_in', 'A', 100, 160, { state: false, vdd: 5 }),
      part('b', 'logic_in', 'B', 100, 300, { state: false, vdd: 5 }),
      part('x', 'gate_xor', 'XOR', 300, 160, { vdd: 5 }),
      part('n', 'gate_and', 'AND', 300, 300, { vdd: 5 }),
      part('s', 'logic_probe', 'SUM', 440, 160, { vdd: 5 }),
      part('c', 'logic_probe', 'CARRY', 440, 300, { vdd: 5 }),
    ],
    nets: [['a.out', 'x.a', 'n.a'], ['b.out', 'x.b', 'n.b'], ['x.y', 's.in'], ['n.y', 'c.in']],
    *check(b) {
      for (const [p, q] of [[0, 0], [0, 1], [1, 0], [1, 1]] as const) {
        b.set('a', 'state', p === 1);
        b.set('b', 'state', q === 1);
        yield* b.run(0.005);
        const sum = b.v('x:y') > 2.5 ? 1 : 0;
        const carry = b.v('n:y') > 2.5 ? 1 : 0;
        b.expect(`${p} + ${q}`, sum === (p ^ q) && carry === (p & q), `carry ${carry}, sum ${sum}`);
      }
    },
  },
  {
    id: 'flip-flop',
    level: 'intermediate',
    title: 'Toggle flip-flop',
    topic: 'flip-flop clock',
    goal: 'Feed !Q back into D to divide a clock by two.',
    steps: ['Watch the clock and Q on the scope.'],
    observe: ['Q changes once per clock cycle, so it runs at half the clock speed.'],
    speed: 0.5,
    parts: [
      part('clk', 'clock', 'CLK 4Hz', 100, 240, { frequency: 4, vdd: 5 }),
      part('ff', 'dff', 'DFF', 280, 220, { vdd: 5 }),
      res('r1', 'R 330', 330, 420, 200),
      led('led', 'cyan', 520, 280),
      gnd(520, 380),
    ],
    nets: [['clk.out', 'ff.clk'], ['ff.qn', 'ff.d'], ['ff.q', 'r1.a'], ['r1.b', 'led.a'], ['led.k', 'gnd.gnd']],
    probes: [['Clock', 'clk:out'], ['Q', 'ff:q']],
    *check(b) {
      const s = yield* b.sample(2, 160, () => [b.v('clk:out') > 2.5, b.v('ff:q') > 2.5] as const);
      const flips = (i: 0 | 1) => s.filter((v, k) => k > 0 && v[i] !== s[k - 1]![i]).length;
      b.expect('Q runs at half the clock rate', flips(1) >= 3 && Math.abs(flips(0) - 2 * flips(1)) <= 2, `clock ${flips(0)} changes, Q ${flips(1)}`);
    },
  },
  {
    id: 'seven-seg-counter',
    level: 'intermediate',
    title: 'Counter and 7-segment display',
    topic: 'counter 7-segment',
    goal: 'A CD4026 counts clock pulses and drives a digit directly.',
    steps: ['Watch the digit count from 0 to 9.', 'Change the clock frequency.'],
    observe: ['After 9 it rolls over to 0.'],
    speed: 0.5,
    parts: [
      supply(5, 100, 120),
      part('clk', 'clock', 'CLK 5Hz', 100, 240, { frequency: 5, vdd: 5 }),
      part('u1', 'counter4', 'CD4026', 310, 220, { deviceId: 'ic_cd4026' }),
      part('seg', 'seven_seg', 'DIGIT', 700, 220, { color: 'red' }),
      res('r1', 'R 220', 220, 820, 360, true),
      gnd(100, 440),
    ],
    nets: [
      ['clk.out', 'u1.clk'],
      ['v1.pos', 'u1.dei'],
      ['u1.a', 'seg.a'],
      ['u1.b', 'seg.b'],
      ['u1.c', 'seg.c'],
      ['u1.d', 'seg.d'],
      ['u1.e', 'seg.e'],
      ['u1.f', 'seg.f'],
      ['u1.g', 'seg.g'],
      ['seg.com', 'r1.a'],
      ['r1.b', 'u1.inh', 'u1.rst', 'v1.neg', 'gnd.gnd'],
    ],
    *check(b) {
      b.set('clk', 'frequency', 5);
      const seen = yield* b.sample(2.4, 120, () =>
        ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((_, i) => (b.mA('seg', i) > 0.3 ? '1' : '0')).join(''),
      );
      const digits = new Set(seen);
      b.expect('The display steps through at least 9 digits', digits.size >= 9, `${digits.size} different patterns`);
    },
  },
];
