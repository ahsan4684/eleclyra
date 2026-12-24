import { bool, buildDipPackage, num, PULLUP_PROP, range, select, type PinSpec } from './dipPackage.ts';
import type { ComponentCategory, ComponentDefinition, ComponentType, PropSchema, PropValue } from './types.ts';

/**
 * Wave-3 builtin device definitions. Behaviour lives in `models/wave3Digital.ts` (logic / sequential parts),
 * `models/wave3Analog.ts` (switches, drivers, linear parts) and `protocol/devices/wave3Bus.ts` (I2C / SPI /
 * 2-wire targets).
 *
 * Pin mini-language, space separated: `[/]id[:LABEL]<kind>[^]`
 *   kind: `!` power, `<` digital in, `>` digital out, `=` digital I/O, `+` analog in, `$` analog out,
 *         `~` analog bidirectional
 *   `/`  active-low (label gets a trailing slash); `^` weak 1 MΩ pull-up so an unwired control is inactive.
 */
export const WAVE3_PULLUPS: Record<string, string[]> = {};

const KINDS: Record<string, [PinSpec[2], PinSpec[3]]> = {
  '!': ['power', 'in'],
  '<': ['digital', 'in'],
  '>': ['digital', 'out'],
  '=': ['digital', 'bidir'],
  '+': ['analog', 'in'],
  $: ['analog', 'out'],
  '~': ['analog', 'bidir'],
};

function pins(deviceId: string, spec: string): PinSpec[] {
  return spec
    .trim()
    .split(/\s+/)
    .map((tok) => {
      const pull = tok.endsWith('^');
      const body = pull ? tok.slice(0, -1) : tok;
      const kind = KINDS[body.slice(-1)]!;
      const [rawId, label] = body.slice(0, -1).split(':') as [string, string?];
      const low = rawId.startsWith('/');
      const id = low ? rawId.slice(1) : rawId;
      if (pull) (WAVE3_PULLUPS[deviceId] ??= []).push(id);
      const ground = kind[0] === 'power' && /^(gnd|com|vee)$/.test(id);
      return [id, label ?? id.toUpperCase() + (low ? '/' : ''), kind[0], ground ? 'bidir' : kind[1]] as PinSpec;
    });
}

interface Spec {
  type: ComponentType;
  cat: ComponentCategory;
  name: string;
  short: string;
  desc: string;
  l: string;
  r: string;
  props?: Record<string, PropValue>;
  schemas?: PropSchema[];
}

export const WAVE3_DEVICE_DEFS: Array<ComponentDefinition & { deviceId: string }> = [];

function dev(id: string, s: Spec): void {
  WAVE3_DEVICE_DEFS.push(
    buildDipPackage({
      id,
      archetype: s.type,
      name: s.name,
      shortName: s.short,
      category: s.cat,
      description: s.desc,
      leftPins: pins(id, s.l),
      rightPins: pins(id, s.r),
      defaultProps: s.props,
      propSchemas: s.schemas,
    }),
  );
}

const seq = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join(' ');
const PWR = 'vcc! gnd!';

// ============================================ LOGIC ============================================
type LogicRow = [id: string, type: ComponentType, short: string, name: string, desc: string, l: string, r: string];
const LOGIC: LogicRow[] = [
  ['ic_74hc74', 'dff', '74HC74', '74HC74 Dual D Flip-Flop', 'Two rising-edge D flip-flops with asynchronous active-low preset and clear. Both asserted drives Q and Q/ high.', '/pre1:1PRE/<^ d1:1D< clk1:1CLK< /clr1:1CLR/<^ /pre2:2PRE/<^ d2:2D< clk2:2CLK< /clr2:2CLR/<^', 'q1:1Q> qn1:1Q/> q2:2Q> qn2:2Q/>'],
  ['ic_cd4013', 'dff', 'CD4013', 'CD4013 Dual D Flip-Flop', 'Two rising-edge CMOS D flip-flops with asynchronous active-high SET and RESET.', 's1:SET1< d1:D1< clk1:CLK1< r1:RST1< s2:SET2< d2:D2< clk2:CLK2< r2:RST2<', 'q1:Q1> qn1:Q1/> q2:Q2> qn2:Q2/>'],
  ['ic_74hc161', 'counter4', '74HC161', '74HC161 4-Bit Binary Counter (async clear)', 'Presettable synchronous binary counter: synchronous load, asynchronous clear, ENP/ENT enables, ripple carry out.', '/clr<^ clk< d0:A< d1:B< d2:C< d3:D< enp<^ ent<^ /load<^', 'q0:QA> q1:QB> q2:QC> q3:QD> rco>'],
  ['ic_74hc163', 'counter4', '74HC163', '74HC163 4-Bit Binary Counter (sync clear)', 'As the 74HC161 but CLR/ acts on the next rising clock edge.', '/clr<^ clk< d0:A< d1:B< d2:C< d3:D< enp<^ ent<^ /load<^', 'q0:QA> q1:QB> q2:QC> q3:QD> rco>'],
  ['ic_74hc193', 'counter4', '74HC193', '74HC193 4-Bit Up/Down Counter', 'Dual-clock up/down binary counter: count on the rising edge of UP or DOWN (the other held high), async load and clear, carry and borrow pulses.', 'up<^ down<^ clr< /load<^ d0:A< d1:B< d2:C< d3:D<', 'q0:QA> q1:QB> q2:QC> q3:QD> /co> /bo>'],
  ['ic_74hc393', 'counter4', '74HC393', '74HC393 Dual 4-Bit Ripple Counter', 'Two falling-edge binary counters with active-high clear.', 'clk1:1CLK/< clr1:1CLR< clk2:2CLK/< clr2:2CLR<', 'qa1:1QA> qb1:1QB> qc1:1QC> qd1:1QD> qa2:2QA> qb2:2QB> qc2:2QC> qd2:2QD>'],
  ['ic_cd4040', 'counter4', 'CD4040', 'CD4040 12-Stage Ripple Counter', 'Falling-edge 12-bit binary ripple counter / divider with active-high reset.', 'clk:CLK/< rst<', seq(12, (i) => `q${i}:Q${i + 1}>`)],
  ['ic_74hc164', 'counter4', '74HC164', '74HC164 Serial-In Parallel-Out Register', '8-bit shift register, serial data = A AND B, shifts on the rising edge, asynchronous clear.', 'a< b<^ clk< /mr<^', seq(8, (i) => `q${i}>`)],
  ['ic_cd4094', 'counter4', 'CD4094', 'CD4094 8-Stage Shift-and-Store Register', 'Shift on rising clock, transparent storage latch while STROBE is high, tri-state outputs enabled by OE high. QS changes on the rising edge, QS2 on the falling edge for cascading.', 'd:DATA< clk< str:STROBE< oe<^', `${seq(8, (i) => `q${i}:Q${i + 1}>`)} qs:QS> qs2:QS2>`],
  ['ic_74hc573', 'buffer_tristate', '74HC573', '74HC573 / 373 Octal Transparent Latch', 'Outputs follow D while LE is high and hold when LE is low; OE/ high floats the outputs.', `/oe< le< ${seq(8, (i) => `d${i}<`)}`, seq(8, (i) => `q${i}>`)],
  ['ic_74hc574', 'buffer_tristate', '74HC574', '74HC574 / 374 Octal D Register', 'Eight D flip-flops loaded on the rising clock edge; OE/ high floats the outputs.', `/oe< clk< ${seq(8, (i) => `d${i}<`)}`, seq(8, (i) => `q${i}>`)],
  ['ic_74hc151', 'mux4', '74HC151', '74HC151 8-to-1 Data Selector', 'Selects one of eight inputs onto Y (and its complement on W); enable E/ high forces Y low.', `/e< s0< s1< s2< ${seq(8, (i) => `d${i}<`)}`, 'y> yn:W>'],
  ['ic_74hc85', 'mux4', '74HC85', '74HC85 4-Bit Magnitude Comparator', 'Compares two 4-bit words, with cascade inputs (A>B, A<B, A=B) used when they are equal.', 'a0< a1< a2< a3< b0< b1< b2< b3< igt:IA>B< ilt:IA<B< ieq:IA=B<^', 'ogt:A>B> olt:A<B> oeq:A=B>'],
  ['ic_74hc283', 'mux4', '74HC283', '74HC283 4-Bit Binary Full Adder', '4-bit adder with carry in and carry out.', 'a0:A1< a1:A2< a2:A3< a3:A4< b0:B1< b1:B2< b2:B3< b3:B4< cin:C0<', 's0:S1> s1:S2> s2:S3> s3:S4> cout:C4>'],
  ['ic_cd4511', 'mux4', 'CD4511', 'CD4511 BCD to 7-Segment Latch/Driver', 'Common-cathode decoder/driver with latch enable, lamp test and blanking; codes 10-15 blank the digit.', 'd0:A< d1:B< d2:C< d3:D< le< /lt<^ /bi<^', 'a:a> b:b> c:c> d:d> e:e> f:f> g:g>'],
  ['ic_74ls47', 'mux4', '74LS47', '74LS47 BCD to 7-Segment (Common Anode)', 'Open-collector active-low segment outputs with lamp test and ripple blanking.', 'd0:A< d1:B< d2:C< d3:D< /lt<^ /bi<^ /rbi<^', 'a:a= b:b= c:c= d:d= e:e= f:f= g:g='],
  ['ic_74hc125', 'buffer_tristate', '74HC125', '74HC125 Quad Tri-State Buffer', 'Four non-inverting buffers, each enabled by its own OE/ held low.', '/oe1< a1< /oe2< a2< /oe3< a3< /oe4< a4<', 'y1> y2> y3> y4>'],
  ['ic_tpic6b595', 'counter4', 'TPIC6B595', 'TPIC6B595 Power Shift Register', '8-bit shift register with latch driving open-drain DMOS outputs (a stored 1 sinks current). G/ high turns every output off.', 'ser< srck< rck< /srclr<^ /g<', `${seq(8, (i) => `q${i}:DRAIN${i}=`)} serout>`],
  ['ic_cd4538', 'timer_555', 'CD4538', 'CD4538 Dual Precision Monostable', 'Retriggerable one-shots: rising edge on A (B high) or falling edge on B (A low) starts a pulse of t = R x C (set the timing parts in the inspector); CD/ low clears.', 'a1< b1<^ /cd1<^ a2< b2<^ /cd2<^', 'q1> qn1:Q1/> q2> qn2:Q2/>'],
];
for (const [id, type, short, name, desc, l, r] of LOGIC) {
  const mono = id === 'ic_cd4538';
  dev(id, {
    type,
    cat: 'digital',
    short,
    name,
    desc,
    l: `${PWR} ${l}`,
    r,
    props: mono ? { vdd: 5, rExt: 100_000, cExt: 10e-6 } : { vdd: 5 },
    schemas: mono ? [num('rExt', 'Timing Resistor', 'Ω', 1000, 10_000_000, 1000), num('cExt', 'Timing Capacitor', 'F', 1e-10, 1e-3, 1e-9)] : [],
  });
}

// ===================================== SUPERVISORS (digital) =====================================
const SUPERVISOR_SCHEMAS = [num('vth', 'Reset Threshold', 'V', 1, 12, 0.01), num('delayMs', 'Reset Delay', 'ms', 0, 2000, 1)];
dev('ic_supervisor', {
  type: 'comparator',
  cat: 'analog_ic',
  short: 'SUPERV',
  name: 'Voltage Supervisor / Reset IC',
  desc: 'Holds RESET while VCC is below the threshold (or MR/ is low) and for the delay afterwards. Push-pull or open-drain, active low or high.',
  l: `${PWR} /mr<^`,
  r: 'rst:RESET=',
  props: { vdd: 5, vth: 4.63, delayMs: 240, activeHigh: false, openDrain: false },
  schemas: [...SUPERVISOR_SCHEMAS, bool('activeHigh', 'Active-High Output'), bool('openDrain', 'Open-Drain Output')],
});
dev('ic_watchdog', {
  type: 'comparator',
  cat: 'analog_ic',
  short: 'WDOG',
  name: 'Watchdog Supervisor (TPS3823 type)',
  desc: 'Voltage supervisor plus watchdog: if WDI sees no edge within the timeout, RESET/ pulses low.',
  l: `${PWR} /mr<^ wdi<`,
  r: '/rst:RESET/>',
  props: { vdd: 5, vth: 4.55, delayMs: 200, timeoutMs: 1600 },
  schemas: [...SUPERVISOR_SCHEMAS, num('timeoutMs', 'Watchdog Timeout', 'ms', 1, 10_000, 1)],
});

// ================================= ANALOG SWITCHES & MULTIPLEXERS =================================
const RON = num('ron', 'On Resistance', 'Ω', 0.1, 2000, 1);
const sw = (id: string, short: string, name: string, desc: string, l: string, r: string, ron: number, type: ComponentType = 'mux4') =>
  dev(id, { type, cat: 'analog_ic', short, name, desc, l, r, props: { ron }, schemas: [RON] });
sw('ic_cd4066', 'CD4066', 'CD4066 Quad Bilateral Switch', 'Four analog switches; each closes while its control pin is above half supply.', `${PWR} ctl1+ ctl2+ ctl3+ ctl4+`, seq(4, (i) => `x${i + 1}~ y${i + 1}~`), 125);
sw('ic_cd4051', 'CD4051', 'CD4051 8:1 Analog Multiplexer', 'Bidirectional 8-channel analog mux/demux selected by C B A; INH high opens all channels.', `${PWR} vee! a+ b+ c+ inh+`, `com~ ${seq(8, (i) => `y${i}~`)}`, 125);
sw('ic_cd4052', 'CD4052', 'CD4052 Dual 4:1 Analog Multiplexer', 'Differential 4-channel analog mux: B A select X and Y channels together.', `${PWR} vee! a+ b+ inh+`, `xcom~ ${seq(4, (i) => `x${i}~`)} ycom~ ${seq(4, (i) => `y${i}~`)}`, 125);
sw('ic_cd4053', 'CD4053', 'CD4053 Triple 2:1 Analog Multiplexer', 'Three SPDT analog switches with individual selects A, B, C and a common inhibit.', `${PWR} vee! a+ b+ c+ inh+`, 'xc~ x0~ x1~ yc~ y0~ y1~ zc~ z0~ z1~', 125);
sw('ic_74hc4067', 'HC4067', '74HC4067 16:1 Analog Multiplexer', '16-channel analog mux/demux selected by S3..S0, enabled by EN/ low.', `${PWR} /en+ s0+ s1+ s2+ s3+`, `sig~ ${seq(16, (i) => `c${i}~`)}`, 70);

// ===================================== DRIVERS & POWER SWITCHES =====================================
for (const [id, n, short] of [['ic_uln2003', 7, 'ULN2003'], ['ic_uln2803', 8, 'ULN2803']] as const) {
  dev(id, {
    type: 'comparator',
    cat: 'analog_ic',
    short,
    name: `${short} ${n}-Channel Darlington Sink Driver`,
    desc: 'Open-collector Darlington array (about 0.9 V saturation) with clamp diodes to COM for relay and stepper coils.',
    l: `gnd! ${seq(n, (i) => `in${i + 1}+`)}`,
    r: `com:COM+V~ ${seq(n, (i) => `out${i + 1}$`)}`,
  });
}
const UVLO = num('uvlo', 'Under-Voltage Lockout', 'V', 2, 12, 0.1);
dev('ic_ir2104', {
  type: 'comparator',
  cat: 'analog_ic',
  short: 'IR2104',
  name: 'IR2104 Half-Bridge Gate Driver',
  desc: 'IN high drives HO from VB, IN low drives LO from VCC; SD/ low turns both off. Under-voltage lockout. Dead time is not simulated.',
  l: 'vcc! com! in< /sd<^',
  r: 'vb~ ho$ vs~ lo$',
  props: { uvlo: 8 },
  schemas: [UVLO],
});
dev('ic_ir2110', {
  type: 'comparator',
  cat: 'analog_ic',
  short: 'IR2110',
  name: 'IR2110 High/Low-Side Gate Driver',
  desc: 'Independent HIN and LIN channels with floating high side (VB/VS), SD high shuts both off, under-voltage lockout per side.',
  l: 'vcc! com! hin< lin< sd<',
  r: 'vb~ ho$ vs~ lo$',
  props: { uvlo: 8 },
  schemas: [UVLO],
});
dev('ic_tc4427', {
  type: 'comparator',
  cat: 'analog_ic',
  short: 'TC4427',
  name: 'TC4427 / 4426 Dual MOSFET Driver',
  desc: 'Dual low-side gate driver with rail-to-rail 7 Ω outputs and TTL-level inputs (TC4426 is the inverting version).',
  l: 'vcc! gnd! ina< inb<',
  r: 'outa$ outb$',
  props: { inverting: false },
  schemas: [bool('inverting', 'Inverting (TC4426)')],
});
dev('ic_load_switch', {
  type: 'ldo_reg',
  cat: 'analog_ic',
  short: 'LOADSW',
  name: 'High-Side Load Switch',
  desc: 'P-channel load switch: ON above 1 V connects VIN to VOUT through RON; off, VOUT is discharged through 230 Ω.',
  l: 'vin! gnd! on<',
  r: 'vout$',
  props: { ron: 0.052 },
  schemas: [num('ron', 'On Resistance', 'Ω', 0.001, 10, 0.001)],
});

// ============================================ LINEAR ============================================
dev('ic_tl431', {
  type: 'comparator',
  cat: 'analog_ic',
  short: 'TL431',
  name: 'TL431 Programmable Shunt Regulator',
  desc: 'Sinks cathode current to hold REF at VREF above the anode; program the output with a divider (Vout = VREF x (1 + R1/R2)). Needs an external series resistor.',
  l: 'k:CATHODE~ ref+',
  r: 'a:ANODE~',
  props: { vref: 2.495 },
  schemas: [num('vref', 'Reference Voltage', 'V', 1, 3, 0.001)],
});
dev('ic_csa', {
  type: 'comparator',
  cat: 'analog_ic',
  short: 'CSA',
  name: 'Current-Sense Amplifier (INA180/INA199/MAX4080 type)',
  desc: 'OUT = REF + GAIN x (IN+ - IN-), clipped to the supply rails. Inputs are high impedance and tolerate a common mode above VS.',
  l: 'vs! gnd! inp:IN+~ inn:IN-~',
  r: 'out$ ref+',
  props: { gain: 50 },
  schemas: [num('gain', 'Gain', 'V/V', 1, 500, 1)],
});
for (const [id, short, name] of [['ic_lm3914', 'LM3914', 'LM3914 Dot/Bar LED Display Driver'], ['ic_lm3915', 'LM3915', 'LM3915 Logarithmic (3 dB) Dot/Bar Driver']] as const) {
  dev(id, {
    type: 'comparator',
    cat: 'analog_ic',
    short,
    name,
    desc: 'Ten comparators against a ladder between RLO and RHI, each sinking a constant LED current; REFOUT supplies 1.25 V.',
    l: 'vcc! gnd! sig+ rlo~ rhi~ refout$',
    r: seq(10, (i) => `l${i + 1}:LED${i + 1}$`),
    props: { barMode: true, ledMa: 10 },
    schemas: [bool('barMode', 'Bar Mode (off = Dot)'), num('ledMa', 'LED Current', 'mA', 1, 30, 1)],
  });
}
dev('tp4056', {
  type: 'comparator',
  cat: 'analog_ic',
  short: 'TP4056',
  name: 'TP4056 Li-ion Charger Module',
  desc: 'Linear CC/CV single-cell charger: constant current until 4.2 V, then tapers. CHRG/ sinks while charging, STDBY/ sinks when current falls below a tenth.',
  l: 'vcc:IN+! gnd!',
  r: 'bat:BAT+~ /chrg$ /stdby$',
  props: { chargeA: 1, vFloat: 4.2 },
  schemas: [num('chargeA', 'Charge Current (PROG)', 'A', 0.05, 1, 0.01), num('vFloat', 'Float Voltage', 'V', 3.5, 4.4, 0.01)],
});

// ========================================= MOTOR DRIVERS =========================================
dev('tb6612', {
  type: 'comparator',
  cat: 'motor',
  short: 'TB6612',
  name: 'TB6612FNG Dual DC Motor Driver',
  desc: 'MOSFET dual H-bridge (STBY high to run): IN1/IN2 select forward, reverse, short brake or stop; PWM low brakes.',
  l: 'vm:VM! vcc! gnd! stby< pwma< ain1< ain2< pwmb< bin1< bin2<',
  r: 'ao1$ ao2$ bo1$ bo2$',
});
dev('drv8833', {
  type: 'comparator',
  cat: 'motor',
  short: 'DRV8833',
  name: 'DRV8833 / MX1508 Dual H-Bridge',
  desc: 'Two-input-per-motor H-bridge: 00 coast, 10 forward, 01 reverse, 11 brake. SLP/ low disables.',
  l: 'vm:VM! gnd! /sleep<^ ain1< ain2< bin1< bin2<',
  r: 'ao1$ ao2$ bo1$ bo2$',
});
dev('bts7960', {
  type: 'comparator',
  cat: 'motor',
  short: 'BTS7960',
  name: 'BTS7960 43 A H-Bridge Module',
  desc: 'High-current module: each half-bridge is enabled by R_EN / L_EN and follows RPWM / LPWM.',
  l: 'vcc! gnd! vm:B+! rpwm< lpwm< ren:R_EN< len:L_EN<',
  r: 'mp:M+$ mm:M-$',
});

// ======================================== RELAY MODULES ========================================
dev('relay_mod', {
  type: 'comparator',
  cat: 'interface',
  short: 'RELAY-MOD',
  name: 'Opto-Isolated Relay Module (1 Channel)',
  desc: 'Logic input switches a COM/NO/NC contact. Most modules are active-low (IN pulled to GND closes NO).',
  l: 'vcc! gnd! in<',
  r: 'no~ com~ nc~',
  props: { activeLow: true },
  schemas: [bool('activeLow', 'Active-Low Input')],
});
dev('ssr_module', {
  type: 'comparator',
  cat: 'interface',
  short: 'SSR',
  name: 'Solid-State Relay (DC control, AC load)',
  desc: 'Input above 3 V turns the output on; the zero-cross version waits for the load voltage to pass near zero before closing.',
  l: 'inp:IN+~ inn:IN-~',
  r: 'out1:AC1~ out2:AC2~',
  props: { zeroCross: true },
  schemas: [bool('zeroCross', 'Zero-Cross Turn-On')],
});

// ======================================= SENSORS (analog) =======================================
dev('load_cell', {
  type: 'comparator',
  cat: 'interface',
  short: 'LOADCELL',
  name: 'Strain-Gauge Load Cell (full bridge)',
  desc: '1 kΩ Wheatstone bridge: differential output = excitation x sensitivity x load / capacity. Feed it into an HX711 or instrumentation amplifier.',
  l: 'ep:E+~ en:E-~',
  r: 'ap:A+~ an:A-~',
  props: { loadKg: 1, capacityKg: 5, sensitivity: 2 },
  schemas: [range('loadKg', 'Applied Load', 'kg', 0, 50, 0.1), num('capacityKg', 'Rated Capacity', 'kg', 0.1, 500, 0.1), num('sensitivity', 'Sensitivity', 'mV/V', 0.5, 5, 0.1)],
});
dev('mpx_pressure', {
  type: 'comparator',
  cat: 'interface',
  short: 'MPX',
  name: 'MPX-Series Pressure Sensor',
  desc: 'Ratiometric silicon pressure sensor: Vout = Vs x (k x P + offset), P in kPa.',
  l: 'vs! gnd!',
  r: 'vout$',
  props: { pressureKpa: 50, k: 0.009, offset: -0.095 },
  schemas: [range('pressureKpa', 'Pressure', 'kPa', 0, 700, 1)],
});
dev('ic_ad590', {
  type: 'comparator',
  cat: 'interface',
  short: 'AD590',
  name: 'AD590 Current-Output Temperature Sensor',
  desc: 'Two-terminal current source of 1 µA per kelvin (needs at least about 4 V across it). Read it across a series resistor.',
  l: 'p:V+~',
  r: 'n:V-~',
  props: { temperatureC: 25 },
  schemas: [range('temperatureC', 'Temperature', '°C', -55, 150, 1)],
});
dev('loop_tx', {
  type: 'comparator',
  cat: 'interface',
  short: '4-20mA',
  name: '4-20 mA Loop Transmitter',
  desc: 'Two-wire industrial transmitter: loop current is 4 mA at 0% and 20 mA at 100% of span (needs about 8 V).',
  l: 'p:LOOP+~',
  r: 'n:LOOP-~',
  props: { percent: 50 },
  schemas: [range('percent', 'Process Value', '%', 0, 100, 1)],
});

// ========================================== CONNECTORS ==========================================
for (const [id, n, short, name] of [
  ['conn_term2', 2, 'TB-2', 'Screw Terminal Block, 2 Position'],
  ['conn_term3', 3, 'TB-3', 'Screw Terminal Block, 3 Position'],
  ['conn_term4', 4, 'TB-4', 'Screw Terminal Block, 4 Position'],
  ['conn_hdr4', 4, 'HDR-4', 'Pin Header + Socket, 1x4'],
  ['conn_hdr6', 6, 'HDR-6', 'Pin Header + Socket, 1x6'],
  ['conn_hdr8', 8, 'HDR-8', 'Pin Header + Socket, 1x8'],
] as const) {
  dev(id, {
    type: 'comparator',
    cat: 'interface',
    short,
    name,
    desc: 'Pass-through connector: each position joins its two sides through 5 mΩ of contact resistance.',
    l: seq(n, (i) => `a${i + 1}:${i + 1}~`),
    r: seq(n, (i) => `b${i + 1}:${i + 1}'~`),
  });
}

// ===================================== BUS DEVICES (SPI / I2C) =====================================
const preloadAddress: PropSchema = { key: 'preloadAddress', label: 'Preload start address (hex, e.g. 7F0000)', kind: 'code' };
const preloadHex: PropSchema = { key: 'preloadHex', label: 'Preloaded bytes (hex, e.g. DE AD BE EF)', kind: 'code' };
const preload: PropSchema = { key: 'preloadText', label: 'Preloaded text (ASCII, after the bytes)', kind: 'code' };
for (const [id, short, name, desc] of [
  ['w25q16', 'W25Q16', 'W25Q16 16 Mbit SPI NOR Flash', '2 MiB'],
  ['w25q32', 'W25Q32', 'W25Q32 32 Mbit SPI NOR Flash', '4 MiB'],
  ['w25q64', 'W25Q64', 'W25Q64 64 Mbit SPI NOR Flash', '8 MiB'],
  ['w25q128', 'W25Q128', 'W25Q128 128 Mbit SPI NOR Flash', '16 MiB'],
  ['eep25lc010', '25LC010', '25LC010 1 Kbit SPI EEPROM', '128 B'],
  ['eep25lc640', '25LC640', '25LC640 64 Kbit SPI EEPROM', '8 KiB'],
  ['eep25lc256', '25LC256', '25LC256 256 Kbit SPI EEPROM', '32 KiB'],
  ['sram23lc1024', '23LC1024', '23LC1024 1 Mbit SPI SRAM', '128 KiB volatile'],
  ['fram25cl64', 'FM25CL64', 'FM25CL64 64 Kbit SPI FRAM', '8 KiB, no write delay'],
] as const) {
  dev(id, {
    type: 'comparator',
    cat: 'interface',
    short,
    name,
    desc: `SPI memory (${desc}), mode 0/3: real command set with write-enable latch, status register and busy times.`,
    // /WP and /HOLD have weak pull-ups, so an unwired part behaves as before. The 23LC SRAM has /HOLD only.
    l: id.startsWith('sram') ? `${PWR} /hold<^` : `${PWR} /wp<^ /hold<^`,
    r: '/cs< sck< si< so=',
    props: { vdd: 3.3, preloadAddress: '0', preloadHex: '', preloadText: '' },
    schemas: [preloadAddress, preloadHex, preload],
  });
}
dev('mcp4921', {
  type: 'dac_ic',
  cat: 'analog_ic',
  short: 'MCP4921',
  name: 'MCP4921 12-Bit SPI DAC',
  desc: '16-bit write frame (gain, shutdown, 12-bit code) latched on CS/ rising: VOUT = VREF x code / 4096 x gain.',
  l: `vdd! gnd! vref+`,
  r: '/cs< sck< si< vout$',
  props: { vdd: 3.3 },
});
dev('hx711', {
  type: 'adc_ic',
  cat: 'interface',
  short: 'HX711',
  name: 'HX711 24-Bit Load-Cell ADC',
  desc: 'Bridge ADC with the 2-wire interface: DOUT falls when data is ready, 24 clocks shift out two’s complement, 25/26/27 clocks select A x128, B x32, A x64; holding SCK high powers down. E+ supplies the bridge.',
  l: 'vcc! gnd! ep:E+$ inp:A+~ inn:A-~ binp:B+~ binn:B-~',
  r: 'sck< dout=',
  props: { vdd: 3.3, rateHz: 10, timeScale: 10 },
  schemas: [select('rateHz', 'Output Rate', [['10', '10 SPS'], ['80', '80 SPS']]), num('timeScale', 'Power-down Time Stretch', '×', 1, 100, 1)],
});
const I2C = 'scl< sda=';
dev('mcp23017', {
  type: 'comparator',
  cat: 'interface',
  short: 'MCP23017',
  name: 'MCP23017 16-Bit I2C I/O Expander',
  desc: 'I2C 0x20 + A2..A0: IODIR, IPOL, GPPU, GPIO and OLAT registers (BANK=0), sequential addressing. Interrupt outputs are not modelled.',
  l: `vcc:VDD! gnd:VSS! a0< a1< a2< /reset<^ ${I2C}`,
  r: `${seq(8, (i) => `gpa${i}=`)} ${seq(8, (i) => `gpb${i}=`)}`,
  props: { vdd: 3.3, onboardPullup: true },
  schemas: [PULLUP_PROP],
});
dev('pcf8591', {
  type: 'adc_ic',
  cat: 'analog_ic',
  short: 'PCF8591',
  name: 'PCF8591 8-Bit ADC/DAC (I2C)',
  desc: 'I2C 0x48 + A2..A0: four 8-bit single-ended inputs with auto-increment and one 8-bit DAC output.',
  l: `vcc:VDD! gnd:VSS! ain0+ ain1+ ain2+ ain3+ vref+`,
  r: `a0< a1< a2< ${I2C} aout$`,
  props: { vdd: 3.3, onboardPullup: true },
  schemas: [PULLUP_PROP],
});
for (const [id, short, name, desc, addrPins, lo, hi] of [
  ['tmp102', 'TMP102', 'TMP102 I2C Temperature Sensor', 'I2C 0x48 (ADD0 high 0x49): 12-bit, 0.0625 °C temperature and configuration registers.', 'a0:ADD0<', -40, 125],
  ['mcp9808', 'MCP9808', 'MCP9808 Precision I2C Temperature Sensor', 'I2C 0x18 + A2..A0: 0.0625 °C ambient register, manufacturer and device ID registers.', 'a0< a1< a2<', -40, 125],
  ['sht31', 'SHT31', 'SHT31 I2C Humidity & Temperature', 'I2C 0x44 (ADDR high 0x45): single-shot commands, measurement time, 16-bit results with CRC-8.', 'a0:ADDR<', -40, 125],
] as const) {
  dev(id, {
    type: 'comparator',
    cat: 'interface',
    short,
    name,
    desc,
    l: `${PWR} ${addrPins}`,
    r: I2C,
    props: { vdd: 3.3, onboardPullup: true, tempC: 25, ...(id === 'sht31' ? { humidityPct: 45 } : {}) },
    schemas: [range('tempC', 'Temperature', '°C', lo, hi, 0.25), ...(id === 'sht31' ? [range('humidityPct', 'Humidity', '%', 0, 100, 1)] : []), PULLUP_PROP],
  });
}
for (const [id, short, name, desc] of [
  ['at24c01', 'AT24C01', 'AT24C01 1 Kbit I2C EEPROM', '128 B, 8-byte pages'],
  ['at24c64', 'AT24C64', 'AT24C64 64 Kbit I2C EEPROM', '8 KiB, 32-byte pages'],
  ['at24c128', 'AT24C128', 'AT24C128 128 Kbit I2C EEPROM', '16 KiB, 64-byte pages'],
  ['at24c512', 'AT24C512', 'AT24C512 512 Kbit I2C EEPROM', '64 KiB, 128-byte pages'],
  ['fm24c64', 'FM24C64', 'FM24C64 64 Kbit I2C FRAM', '8 KiB ferroelectric RAM, no write delay'],
] as const) {
  dev(id, {
    type: 'comparator',
    cat: 'interface',
    short,
    name,
    desc: `Serial memory on I2C (0x50 + A2..A0): ${desc}, byte/page write, random and sequential read, WP pin.`,
    l: `${PWR} a0< a1< a2< wp<`,
    r: I2C,
    props: { vdd: 3.3, onboardPullup: true, preloadText: '' },
    schemas: [preload, PULLUP_PROP],
  });
}


// ============================== FULL 14-PIN LOGIC PACKAGES (real DIP pinouts) ==============================
const GATE_PACKAGES: Array<[string, string, string, string, string]> = [
  // id, short name, function, left header (pins 1..7), right header (pins 14..8)
  ['ic_74hc00', '74HC00', 'Quad 2-input NAND', 'a1:1A< b1:1B< y1:1Y> a2:2A< b2:2B< y2:2Y> gnd!', 'vcc! b4:4B< a4:4A< y4:4Y> b3:3B< a3:3A< y3:3Y>'],
  ['ic_74hc08', '74HC08', 'Quad 2-input AND', 'a1:1A< b1:1B< y1:1Y> a2:2A< b2:2B< y2:2Y> gnd!', 'vcc! b4:4B< a4:4A< y4:4Y> b3:3B< a3:3A< y3:3Y>'],
  ['ic_74hc32', '74HC32', 'Quad 2-input OR', 'a1:1A< b1:1B< y1:1Y> a2:2A< b2:2B< y2:2Y> gnd!', 'vcc! b4:4B< a4:4A< y4:4Y> b3:3B< a3:3A< y3:3Y>'],
  ['ic_74hc86', '74HC86', 'Quad 2-input XOR', 'a1:1A< b1:1B< y1:1Y> a2:2A< b2:2B< y2:2Y> gnd!', 'vcc! b4:4B< a4:4A< y4:4Y> b3:3B< a3:3A< y3:3Y>'],
  ['ic_74hc02', '74HC02', 'Quad 2-input NOR', 'y1:1Y> a1:1A< b1:1B< y2:2Y> a2:2A< b2:2B< gnd!', 'vcc! y4:4Y> b4:4B< a4:4A< y3:3Y> b3:3B< a3:3A<'],
  ['ic_74hc04', '74HC04', 'Hex inverter', 'a1:1A< y1:1Y> a2:2A< y2:2Y> a3:3A< y3:3Y> gnd!', 'vcc! a6:6A< y6:6Y> a5:5A< y5:5Y> a4:4A< y4:4Y>'],
  ['ic_74hc14', '74HC14', 'Hex Schmitt-trigger inverter', 'a1:1A< y1:1Y> a2:2A< y2:2Y> a3:3A< y3:3Y> gnd!', 'vcc! a6:6A< y6:6Y> a5:5A< y5:5Y> a4:4A< y4:4Y>'],
  ['ic_cd4011', 'CD4011', 'Quad 2-input NAND (4000 series)', 'a1:A< b1:B< y1:J> y2:K> a2:C< b2:D< gnd:VSS!', 'vcc:VDD! b4:H< a4:G< y4:M> y3:L> b3:F< a3:E<'],
  ['ic_cd4001', 'CD4001', 'Quad 2-input NOR (4000 series)', 'a1:A< b1:B< y1:J> y2:K> a2:C< b2:D< gnd:VSS!', 'vcc:VDD! b4:H< a4:G< y4:M> y3:L> b3:F< a3:E<'],
  ['ic_cd4069', 'CD4069', 'Hex inverter (4000 series)', 'a1:1A< y1:1Y> a2:2A< y2:2Y> a3:3A< y3:3Y> gnd:VSS!', 'vcc:VDD! a6:6A< y6:6Y> a5:5A< y5:5Y> a4:4A< y4:4Y>'],
];
for (const [id, short, fn, l, r] of GATE_PACKAGES) {
  dev(id, {
    type: 'comparator',
    cat: 'digital',
    short,
    name: `${short} ${fn} (DIP-14)`,
    desc: `${fn}: the whole 14-pin chip with every gate on its real pin. Wire VCC and GND or it stays off.`,
    l,
    r,
  });
}

// ============================================ CONNECTORS ============================================
const numbered = (from: number, to: number) => seq(to - from + 1, (i) => `p${from + i}:${from + i}~`);
const CONNECTORS: Array<[string, string, string, string, string]> = [
  ['conn_pin2', '1x2', 'Pin Header 1x2', numbered(1, 1), numbered(2, 2)],
  ['conn_pin3', '1x3', 'Pin Header 1x3', numbered(1, 2), numbered(3, 3)],
  ['conn_pin5', '1x5', 'Pin Header 1x5', numbered(1, 3), numbered(4, 5)],
  ['conn_pin10', '1x10', 'Pin Header 1x10', numbered(1, 5), numbered(6, 10)],
  ['conn_pin20', '1x20', 'Pin Header 1x20', numbered(1, 10), numbered(11, 20)],
  ['conn_pin40', '1x40', 'Pin Header 1x40', numbered(1, 20), numbered(21, 40)],
  ['conn_idc10', 'IDC-10', 'IDC Box Header 2x5', 'p1:1~ p3:3~ p5:5~ p7:7~ p9:9~', 'p2:2~ p4:4~ p6:6~ p8:8~ p10:10~'],
  ['conn_jst2', 'JST-2', 'JST-XH Connector 2-pin', numbered(1, 1), numbered(2, 2)],
  ['conn_jst4', 'JST-4', 'JST-XH Connector 4-pin', numbered(1, 2), numbered(3, 4)],
  ['conn_db9', 'DB9', 'D-Sub DE-9 Serial Connector', numbered(1, 5), numbered(6, 9)],
  ['conn_rj45', 'RJ45', 'RJ45 8P8C Ethernet Jack', numbered(1, 4), numbered(5, 8)],
  ['conn_usbc', 'USB-C', 'USB Type-C Receptacle Breakout', 'vbus:VBUS~ cc1:CC1~ dp:D+~', 'dm:D-~ cc2:CC2~ gnd:GND~'],
  ['conn_microusb', 'uUSB', 'Micro-USB B Receptacle Breakout', 'vbus:VBUS~ dm:D-~ dp:D+~', 'id:ID~ gnd:GND~'],
  ['conn_audio', '3.5mm', '3.5 mm Stereo Audio Jack', 'tip:TIP~ ring:RING~', 'sleeve:SLEEVE~'],
  ['conn_sma', 'SMA', 'SMA Coaxial RF Connector', 'center:RF~', 'shield:SHIELD~'],
];
for (const [id, short, name, l, r] of CONNECTORS) {
  dev(id, {
    type: 'comparator',
    cat: 'interface',
    short,
    name,
    desc: 'Wiring terminal with its real positions. Every contact is separate: wire whatever plugs into it.',
    l,
    r,
  });
}

// ===================================== PLUG-IN POWER AND REGULATORS =====================================
dev('psu_usb', {
  type: 'comparator',
  cat: 'power',
  short: 'USB 5V',
  name: 'USB Charger (5 V)',
  desc: '5 V wall charger / USB port output with 0.2 ohm output resistance.',
  l: 'gnd!',
  r: 'out:+5V$',
});
dev('psu_adapter', {
  type: 'comparator',
  cat: 'power',
  short: 'ADAPTER',
  name: 'DC Wall Adapter (barrel plug)',
  desc: 'Mains adapter with selectable DC output voltage on a barrel plug.',
  l: 'gnd:SLEEVE!',
  r: 'out:TIP$',
  props: { volts: 12 },
  schemas: [range('volts', 'Output', 'V', 3, 24, 0.5)],
});
for (const [id, short, volts] of [['reg_7905', '7905', 5], ['reg_7912', '7912', 12], ['reg_7915', '7915', 15]] as const) {
  dev(id, {
    type: 'comparator',
    cat: 'analog_ic',
    short,
    name: `${short} Negative Regulator (-${volts} V)`,
    desc: `Fixed -${volts} V linear regulator: needs about 2 V of headroom below the output. Pin order GND, IN, OUT.`,
    l: 'gnd! in:IN+',
    r: 'out:OUT$',
  });
}
dev('reg_lm337', {
  type: 'comparator',
  cat: 'analog_ic',
  short: 'LM337',
  name: 'LM337 Adjustable Negative Regulator',
  desc: 'Holds OUT 1.25 V below ADJ (set the voltage with two resistors), with about 2 V dropout.',
  l: 'adj:ADJ+ in:IN+',
  r: 'out:OUT$',
});

// ============================================ 3-PHASE MOTOR ============================================
dev('motor_bldc', {
  type: 'comparator',
  cat: 'motor',
  short: 'BLDC',
  name: '3-Phase Brushless Motor (windings)',
  desc: 'Star-connected stator windings: resistance between any two phases. Rotor motion is not simulated.',
  l: 'u:U~ v:V~',
  r: 'w:W~',
  props: { phaseOhms: 2 },
  schemas: [range('phaseOhms', 'Phase to phase', 'ohm', 0.2, 50, 0.1)],
});
dev('drv8313', {
  type: 'comparator',
  cat: 'motor',
  short: 'DRV8313',
  name: 'DRV8313 Triple Half-Bridge (BLDC driver)',
  desc: 'Three half-bridges: each OUT follows its IN between VM and GND while its EN is high, else floats.',
  l: 'vm! in1:IN1+ in2:IN2+ in3:IN3+ gnd!',
  r: 'en1:EN1+ en2:EN2+ en3:EN3+ out1:OUT1$ out2:OUT2$ out3:OUT3$',
});

// ======================================= GPS AND RADIO MODULES =======================================
dev('gps_neo6m', {
  type: 'comparator',
  cat: 'interface',
  short: 'NEO-6M',
  name: 'u-blox NEO-6M GPS Module',
  desc: 'Sends a real NMEA $GPGGA sentence on TX at 9600 baud once a second, with the position set here.',
  l: 'vcc! gnd!',
  r: 'tx:TXD> rx:RXD<',
  props: { latitude: 31.5204, longitude: 74.3587, simStepUs: 20 },
  schemas: [range('latitude', 'Latitude', 'deg', -90, 90, 0.0001), range('longitude', 'Longitude', 'deg', -180, 180, 0.0001)],
});
const RADIOS: Array<[string, string, string, string, string]> = [
  ['rf_hc05', 'HC-05', 'HC-05 Bluetooth Serial Module', 'state:STATE> rxd:RXD< txd:TXD>', 'gnd! vcc! en:EN<'],
  ['rf_nrf24', 'nRF24', 'nRF24L01+ 2.4 GHz Transceiver', 'gnd! vcc! ce:CE< csn:CSN<', 'sck:SCK< mosi:MOSI< miso:MISO> irq:IRQ>'],
  ['rf_lora', 'LoRa', 'SX1278 LoRa Radio (Ra-02)', 'gnd! vcc! rst:RST= dio0:DIO0>', 'nss:NSS< mosi:MOSI< miso:MISO> sck:SCK<'],
  ['rf_rc522', 'RC522', 'MFRC522 RFID Reader', 'vcc:3V3! rst:RST< gnd! irq:IRQ~', 'miso:MISO> mosi:MOSI< sck:SCK< sda:SDA/SS<'],
  ['rf_sim800', 'SIM800L', 'SIM800L GSM/GPRS Module', 'vcc! rst:RST= rxd:RXD< txd:TXD>', 'gnd! mic:MIC~ spk:SPK~ ring:RING>'],
  ['rf_433tx', '433TX', '433 MHz RF Transmitter', 'data:DATA<', 'vcc! gnd!'],
  ['rf_433rx', '433RX', '433 MHz RF Receiver', 'data:DATA>', 'vcc! gnd!'],
];
/** Radios with a behaviour model (`parts-extra/modules.ts`) */
const MODELLED: Record<string, Pick<Spec, 'desc' | 'props' | 'schemas'>> = {
  rf_hc05: {
    desc: 'Paired with a virtual phone at 9600 baud: it sends the text set here on TXD and shows what arrives on RXD. EN high answers AT commands. No radio or pairing is simulated.',
    props: { paired: true, phoneSends: '', baud: 9600, vdd: 3.3, simStepUs: 20 },
    schemas: [bool('paired', 'Phone Connected'), { key: 'phoneSends', label: 'Phone Sends', kind: 'code' }],
  },
  rf_nrf24: {
    desc: 'SPI registers, FIFOs, CE and IRQ with a virtual peer that ACKs what you send and transmits the text set here. RF behaviour is not simulated.',
    props: { peerAcks: true, rxText: '', vdd: 3.3, simStepUs: 20 },
    schemas: [bool('peerAcks', 'Peer ACKs'), { key: 'rxText', label: 'Peer Sends', kind: 'code' }],
  },
  rf_rc522: {
    desc: 'SPI registers and FIFO with a virtual card: REQA and anticollision return its UID. Authentication and block access are not modelled.',
    props: { cardPresent: false, cardUid: 'DEADBEEF', vdd: 3.3 },
    schemas: [bool('cardPresent', 'Card On Reader'), { key: 'cardUid', label: 'Card UID (hex)', kind: 'code' }],
  },
  rf_lora: {
    desc: 'SX1278 SPI registers and FIFO in LoRa mode: TX done, RX done and DIO0 work, a virtual peer sends the text set here. RF behaviour is not simulated.',
    props: { rxText: '', vdd: 3.3, simStepUs: 20 },
    schemas: [{ key: 'rxText', label: 'Peer Sends', kind: 'code' }],
  },
  rf_sim800: {
    desc: 'AT commands on RXD/TXD at 9600 baud: status queries, calls and text-mode SMS with a virtual phone. No mobile network is simulated.',
    props: { phoneSends: '', baud: 9600, simStepUs: 20 },
    schemas: [{ key: 'phoneSends', label: 'Phone Sends SMS', kind: 'code' }],
  },
  rf_433tx: {
    desc: 'On-off keyed transmitter: serial data keyed into DATA (idle low) appears on a virtual receiver. The radio wave is not simulated.',
    props: { baud: 2400, simStepUs: 20 },
    schemas: [range('baud', 'Data rate', 'baud', 300, 9600, 100)],
  },
  rf_433rx: {
    desc: 'On-off keyed receiver: a virtual remote sends the text set here as serial data on DATA (idle low). The radio wave is not simulated.',
    props: { remoteSends: '', baud: 2400, simStepUs: 20 },
    schemas: [{ key: 'remoteSends', label: 'Remote Sends', kind: 'code' }, range('baud', 'Data rate', 'baud', 300, 9600, 100)],
  },
};
for (const [id, short, name, l, r] of RADIOS) {
  dev(id, {
    type: 'comparator',
    cat: 'interface',
    short,
    name,
    desc: 'Real module pinout and supply current for wiring practice. The radio link and its protocol are NOT simulated.',
    l,
    r,
    ...MODELLED[id],
  });
}

export const WAVE3_DEVICE_IDS: ReadonlySet<string> = new Set(WAVE3_DEVICE_DEFS.map((d) => d.deviceId));
