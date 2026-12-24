import { bool, buildDipPackage, PULLUP_PROP, range, select, type PinSpec } from '../dipPackage.ts';
import type { ComponentCategory, ComponentDefinition, ComponentType, PropSchema, PropValue } from '../types.ts';
import { IR_REMOTE_KEYS } from './logic.ts';

/**
 * Extra part definitions. Pin tokens: `id[:LABEL]<kind>`, kind `!` power, `<` digital in, `>` digital out,
 * `=` digital I/O, `$` analog out, `~` passive / not connected. Lists run top to bottom as on the real part.
 */
const KINDS: Record<string, [PinSpec[2], PinSpec[3]]> = {
  '!': ['power', 'in'],
  '<': ['digital', 'in'],
  '>': ['digital', 'out'],
  '=': ['digital', 'bidir'],
  $: ['analog', 'out'],
  '~': ['analog', 'bidir'],
};

function pins(spec: string): PinSpec[] {
  return spec.split(' ').map((tok) => {
    const kind = KINDS[tok.slice(-1)]!;
    const [id, label] = tok.slice(0, -1).split(':') as [string, string?];
    return [id, label ?? id.toUpperCase(), kind[0], id === 'gnd' ? 'bidir' : kind[1]] as PinSpec;
  });
}

export interface ExtraPart {
  def: ComponentDefinition & { deviceId: string };
  /** Orderable name, taxonomy leaf, package and search aliases for the catalog */
  mpn: string;
  leaf: string;
  pkg: string;
  aliases: string[];
}

export const EXTRA_PARTS: ExtraPart[] = [];

function part(
  id: string,
  mpn: string,
  name: string,
  leaf: string,
  pkg: string,
  description: string,
  left: string,
  right: string,
  opts: {
    type?: ComponentType;
    cat?: ComponentCategory;
    props?: Record<string, PropValue>;
    schemas?: PropSchema[];
    aliases?: string[];
  } = {},
): void {
  EXTRA_PARTS.push({
    mpn,
    leaf,
    pkg,
    aliases: opts.aliases ?? [],
    def: buildDipPackage({
      id,
      archetype: opts.type ?? 'comparator',
      name,
      shortName: mpn,
      category: opts.cat ?? 'interface',
      description,
      width: 160, // half-width 80 keeps every pin on the 20 px wiring grid
      leftPins: pins(left),
      rightPins: pins(right),
      defaultProps: opts.props,
      propSchemas: opts.schemas,
    }),
  });
}

// ------------------------------------------------ logic chips (real DIP pinouts) -------------------------------
function chip(id: string, mpn: string, fn: string, left: string, right: string, type: ComponentType = 'comparator'): void {
  part(id, mpn, `${mpn} ${fn}`, 'dig_gate_pkg', `DIP-${left.split(' ').length * 2}`, `${fn}, whole chip on its real pins. Wire VCC and GND; tie unused inputs.`, left, right, {
    type,
    cat: 'digital',
    props: { vdd: 5 },
  });
}
const TRIPLE_L = 'a1:1A< b1:1B< a2:2A< b2:2B< c2:2C< y2:2Y> gnd!';
const TRIPLE_R = 'vcc! c1:1C< y1:1Y> c3:3C< b3:3B< a3:3A< y3:3Y>';
chip('ic_74hc10', '74HC10', 'Triple 3-input NAND', TRIPLE_L, TRIPLE_R);
chip('ic_74hc11', '74HC11', 'Triple 3-input AND', TRIPLE_L, TRIPLE_R);
chip('ic_74hc27', '74HC27', 'Triple 3-input NOR', TRIPLE_L, TRIPLE_R);
const DUAL4_L = 'a1:1A< b1:1B< nc1:NC~ c1:1C< d1:1D< y1:1Y> gnd!';
const DUAL4_R = 'vcc! d2:2D< c2:2C< nc2:NC~ b2:2B< a2:2A< y2:2Y>';
chip('ic_74hc20', '74HC20', 'Dual 4-input NAND', DUAL4_L, DUAL4_R);
chip('ic_74hc21', '74HC21', 'Dual 4-input AND', DUAL4_L, DUAL4_R);
const QUAD_L = 'a1:1A< b1:1B< y1:1Y> a2:2A< b2:2B< y2:2Y> gnd!';
const QUAD_R = 'vcc! b4:4B< a4:4A< y4:4Y> b3:3B< a3:3A< y3:3Y>';
chip('ic_74hc132', '74HC132', 'Quad Schmitt-trigger NAND', QUAD_L, QUAD_R);
const CD_L = 'a1:A< b1:B< y1:J> y2:K> a2:C< b2:D< gnd:VSS!';
const CD_R = 'vcc:VDD! b4:H< a4:G< y4:M> y3:L> b3:F< a3:E<';
chip('ic_cd4093', 'CD4093', 'Quad Schmitt-trigger NAND', CD_L, CD_R);
chip('ic_cd4081', 'CD4081', 'Quad 2-input AND', CD_L, CD_R);
chip('ic_cd4071', 'CD4071', 'Quad 2-input OR', CD_L, CD_R);
chip('ic_cd4070', 'CD4070', 'Quad 2-input XOR', CD_L, CD_R);
for (const [id, mpn, fn] of [['ic_cd4049', 'CD4049', 'Hex inverting buffer'], ['ic_cd4050', 'CD4050', 'Hex non-inverting buffer']] as const) {
  chip(id, mpn, fn, 'vcc:VDD! y1:G> a1:A< y2:H> a2:B< y3:I> a3:C< gnd:VSS!', 'nc2:NC~ y6:L> a6:F< nc1:NC~ y5:K> a5:E< y4:J> a4:D<');
}
chip('ic_74hc157', '74HC157', 'Quad 2-to-1 multiplexer', 's< a1:1I0< b1:1I1< y1:1Y> a2:2I0< b2:2I1< y2:2Y> gnd!', 'vcc! e:E/< a4:4I0< b4:4I1< y4:4Y> a3:3I0< b3:3I1< y3:3Y>', 'mux4');
chip('ic_74hc153', '74HC153', 'Dual 4-to-1 multiplexer', 'e1:1E/< s1< a3:1I3< a2:1I2< a1:1I1< a0:1I0< y1:1Y> gnd!', 'vcc! e2:2E/< s0< b3:2I3< b2:2I2< b1:2I1< b0:2I0< y2:2Y>', 'mux4');
chip('ic_74hc139', '74HC139', 'Dual 2-to-4 decoder', 'e1:1E/< a0_1:1A0< a1_1:1A1< ya0:1Y0> ya1:1Y1> ya2:1Y2> ya3:1Y3> gnd!', 'vcc! e2:2E/< a0_2:2A0< a1_2:2A1< yb0:2Y0> yb1:2Y1> yb2:2Y2> yb3:2Y3>', 'mux4');
chip('ic_74hc148', '74HC148', '8-to-3 priority encoder', 'i4< i5< i6< i7< ei< a2> a1> gnd!', 'vcc! eo> gs> i3< i2< i1< i0< a0>', 'mux4');
chip('ic_74hc42', '74HC42', 'BCD to decimal decoder', 'y0> y1> y2> y3> y4> y5> y6> gnd!', 'vcc! a0< a1< a2< a3< y9> y8> y7>', 'mux4');
chip('ic_74hc541', '74HC541', 'Octal tri-state buffer', 'oe1:OE1/< a0< a1< a2< a3< a4< a5< a6< a7< gnd!', 'vcc! oe2:OE2/< y0> y1> y2> y3> y4> y5> y6> y7>', 'buffer_tristate');
chip('ic_74hc240', '74HC240', 'Octal inverting tri-state buffer', 'oe1:1OE/< aa0:1A0< yb3:2Y3> aa1:1A1< yb2:2Y2> aa2:1A2< yb1:2Y1> aa3:1A3< yb0:2Y0> gnd!', 'vcc! oe2:2OE/< ya0:1Y0> ab3:2A3< ya1:1Y1> ab2:2A2< ya2:1Y2> ab1:2A1< ya3:1Y3> ab0:2A0<', 'buffer_tristate');
chip('ic_74hc194', '74HC194', '4-bit bidirectional shift register', 'mr:MR/< dsr< d0< d1< d2< d3< dsl< gnd!', 'vcc! q0> q1> q2> q3> clk:CP< s1< s0<', 'counter4');
chip('ic_cd4020', 'CD4020', '14-stage ripple counter', 'q12> q13> q14> q6> q5> q7> q4> gnd:VSS!', 'vcc:VDD! q11> q10> q8> q9> rst< clk< q1>', 'counter4');
chip('ic_cd4024', 'CD4024', '7-stage ripple counter', 'clk< rst< q7> q6> q5> q4> gnd:VSS!', 'vcc:VDD! nc3:NC~ q1> q2> nc2:NC~ q3> nc1:NC~', 'counter4');
part('ic_cd4060', 'CD4060', 'CD4060 14-stage ripple counter with oscillator', 'dig_gate_pkg', 'DIP-16',
  '14-stage binary counter with on-chip RC oscillator. RC: timing capacitor on CTC, resistor on RTC, series resistor on RS, other ends joined (f = 1/(2.2 RT CT)). A crystal is not solved from the circuit: set its frequency in crystalHz. Or drive RS with a clock.',
  'q12> q13> q14> q6> q5> q7> q4> gnd:VSS!', 'vcc:VDD! q10> q8> q9> rst< rs:RS< rtc:RTC> ctc:CTC>',
  { type: 'counter4', cat: 'digital', props: { vdd: 5, crystalHz: 0 } });

// ------------------------------------------------ I2C modules --------------------------------------------------
const I2C = 'scl< sda=';
const PWR = 'vcc! gnd!';
const i2cProps = (p: Record<string, PropValue>) => ({ vdd: 3.3, onboardPullup: true, ...p });
part('adxl345', 'ADXL345', 'ADXL345 3-Axis Accelerometer (I2C)', 'if_i2c_sensor', 'Module', 'I2C 0x53 (SDO high 0x1D): DEVID, POWER_CTL, DATA_FORMAT and data registers. Set the MEASURE bit first. SPI and tap interrupts are not modelled.', PWR, I2C, {
  props: i2cProps({ accelX: 0, accelY: 0, accelZ: 1, sdoHigh: false }),
  schemas: [range('accelX', 'Accel X (g)', 'g', -16, 16, 0.05), range('accelY', 'Accel Y (g)', 'g', -16, 16, 0.05), range('accelZ', 'Accel Z (g)', 'g', -16, 16, 0.05), bool('sdoHigh', 'SDO High'), PULLUP_PROP],
  aliases: ['gy-291', 'accelerometer'],
});
part('ds1307', 'DS1307', 'DS1307 Real-Time Clock Module (I2C)', 'if_i2c_system', 'Module', 'I2C 0x68: BCD time and date registers that count in simulated time, CH bit, control register and 56 bytes of RAM. The square-wave pin is not modelled.', PWR, I2C, {
  props: i2cProps({ vdd: 5, rtcStart: '2025-01-01T00:00:00Z' }),
  schemas: [PULLUP_PROP],
  aliases: ['tiny rtc', 'rtc'],
});
part('aht20', 'AHT20', 'AHT20 Humidity & Temperature (I2C)', 'if_sensor_env', 'Module', 'I2C 0x38: trigger command 0xAC, 80 ms busy time, 20-bit humidity and temperature with CRC-8.', PWR, I2C, {
  props: i2cProps({ tempC: 25, humidityPct: 45 }),
  schemas: [range('tempC', 'Temperature', '°C', -40, 85, 0.5), range('humidityPct', 'Humidity', '%', 0, 100, 1), PULLUP_PROP],
  aliases: ['aht10'],
});
part('mlx90614', 'MLX90614', 'MLX90614 Infrared Thermometer (SMBus)', 'if_i2c_sensor', 'TO-39', 'SMBus 0x5A: ambient (0x06) and object (0x07) temperature words with PEC.', PWR, I2C, {
  props: i2cProps({ tempC: 25, objectTempC: 36.5 }),
  schemas: [range('objectTempC', 'Object Temperature', '°C', -70, 380, 0.5), range('tempC', 'Ambient', '°C', -40, 125, 0.5), PULLUP_PROP],
  aliases: ['gy-906', 'ir thermometer'],
});
part('pca9685', 'PCA9685', 'PCA9685 16-Channel PWM / Servo Driver (I2C)', 'if_i2c_system', 'Module', 'I2C 0x40: MODE1, PRE_SCALE and LEDn ON/OFF registers drive 16 real PWM outputs. The external clock and OE pin are not modelled.', `${PWR} ${I2C}`, Array.from({ length: 16 }, (_, i) => `pwm${i}>`).join(' '), {
  cat: 'motor',
  props: i2cProps({ vdd: 5, simStepUs: 50 }),
  schemas: [PULLUP_PROP],
  aliases: ['servo driver', '16 channel servo'],
});
part('tcs34725', 'TCS34725', 'TCS34725 RGB Color Sensor (I2C)', 'if_sensor_env', 'Module', 'I2C 0x29: ID 0x44, ENABLE, ATIME, gain and clear/red/green/blue data. Set the colour of the light below.', PWR, I2C, {
  props: i2cProps({ red: 128, green: 128, blue: 128 }),
  schemas: [range('red', 'Red', '', 0, 255, 1), range('green', 'Green', '', 0, 255, 1), range('blue', 'Blue', '', 0, 255, 1), PULLUP_PROP],
  aliases: ['color sensor', 'colour sensor'],
});

// ------------------------------------------------ sensor and driver modules ------------------------------------
part('ir_remote_rx', 'VS1838B', 'VS1838B IR Receiver + Remote', 'if_sensor_dist', 'TO-92 / Module', 'Infrared receiver with a 21-key NEC remote: pick a key and press it; OUT emits the real NEC frame (idle high, active low).', PWR, 'out>', {
  props: { vdd: 5, button: '1', pressed: false, simStepUs: 50 },
  schemas: [select('button', 'Remote Key', IR_REMOTE_KEYS.map(([k]) => [k, k])), bool('pressed', 'Press Key')],
  aliases: ['ir remote', 'ky-022', 'hx1838'],
});
const level = (key: string, label: string) => range(key, label, '%', 0, 100, 1);
const THRESHOLD = level('threshold', 'Trimmer Threshold');
const AODO = 'ao$ do>';
part('sound_sensor', 'KY-038', 'Sound Sensor Module (Microphone)', 'if_sensor_env', 'Module', 'AO follows the sound level; DO goes high above the trimmer threshold.', PWR, AODO, {
  props: { levelPct: 20, threshold: 50 },
  schemas: [level('levelPct', 'Sound Level'), THRESHOLD],
  aliases: ['microphone module', 'ky-037'],
});
part('flame_sensor', 'KY-026', 'Flame Sensor Module (IR)', 'if_sensor_env', 'Module', 'AO falls as the flame gets stronger; DO goes low when a flame passes the threshold.', PWR, AODO, {
  props: { levelPct: 0, threshold: 40 },
  schemas: [level('levelPct', 'Flame Intensity'), THRESHOLD],
  aliases: ['flame detector', 'fire sensor'],
});
part('rain_sensor', 'YL-83', 'Rain / Raindrop Sensor Module', 'if_sensor_env', 'Module', 'AO is high when dry and falls when wet; DO goes low above the threshold.', PWR, AODO, {
  props: { levelPct: 0, threshold: 40 },
  schemas: [level('levelPct', 'Wetness'), THRESHOLD],
  aliases: ['rain sensor', 'fc-37'],
});
part('water_level', 'WATER-LEVEL', 'Water Level Sensor', 'if_sensor_env', 'Module', 'Exposed-trace probe: S rises with the water depth.', PWR, 's$', {
  props: { levelPct: 0 },
  schemas: [level('levelPct', 'Water Depth')],
  aliases: ['water sensor'],
});
part('obstacle_ir', 'FC-51', 'IR Obstacle Avoidance Sensor', 'if_sensor_dist', 'Module', 'OUT goes low when an object is closer than the trimmer range.', PWR, 'out>', {
  props: { distanceCm: 30, rangeCm: 10 },
  schemas: [range('distanceCm', 'Object Distance', 'cm', 1, 50, 1), range('rangeCm', 'Trimmer Range', 'cm', 2, 30, 1)],
  aliases: ['obstacle sensor', 'proximity'],
});
part('touch_ttp223', 'TTP223', 'TTP223 Capacitive Touch Button', 'if_keypad', 'Module', 'Momentary touch key: I/O goes high while touched.', PWR, 'out:I/O>', {
  props: { touched: false },
  schemas: [bool('touched', 'Touched')],
  aliases: ['touch sensor'],
});
part('vibration_sw420', 'SW-420', 'SW-420 Vibration Sensor Module', 'if_i2c_sensor', 'Module', 'DO goes high while the module is shaken.', PWR, 'out:DO>', {
  props: { vibration: false },
  schemas: [bool('vibration', 'Vibrating')],
  aliases: ['vibration sensor', 'tilt switch'],
});
part('reed_module', 'KY-025', 'Reed Switch Module (Magnet Sensor)', 'if_sensor_elec', 'Module', 'DO goes low while a magnet is near.', PWR, 'out:DO>', {
  props: { magnet: false },
  schemas: [bool('magnet', 'Magnet Near')],
  aliases: ['reed switch', 'door sensor'],
});
part('l9110s', 'L9110S', 'L9110S Dual Motor Driver Module', 'mot_hbridge', 'Module', 'Two H-bridges: IA high and IB low drives one way, the reverse drives the other; equal inputs stop the motor.', 'vcc! gnd! aia:A-IA< aib:A-IB< bia:B-IA< bib:B-IB<', 'oa1:MA1$ oa2:MA2$ ob1:MB1$ ob2:MB2$', {
  cat: 'motor',
  aliases: ['hg7881'],
});

part('laser_ky008', 'KY-008', 'KY-008 Laser Diode Module (650nm)', 'semi_led_hp', 'Module', 'Laser diode with a driver resistor: the S pin high switches the beam on (about 25 mA at 5 V). A current-limited red dot, not a pointer for safety use.', PWR, 's<', {
  cat: 'digital',
  props: { vdd: 5 },
  aliases: ['laser module', 'laser diode', 'laser pointer', 'ky-008'],
});
part('vibration_motor', 'VIB-COIN', 'Vibration Motor Module (Coin Motor)', 'mot_actuator', 'Module', 'Coin vibration motor with a transistor driver: IN high spins the motor (about 70 mA at 3.3 V to 5 V). Works as a haptic buzz for alerts.', PWR, 'in<', {
  cat: 'motor',
  props: { vdd: 5 },
  aliases: ['vibration motor', 'haptic motor', 'coin motor', 'buzz motor'],
});
part('mq135_gas', 'MQ-135', 'MQ-135 Air Quality Gas Sensor Module', 'if_sensor_env', 'Module', 'Air quality (NH3, NOx, alcohol, CO2 and smoke): AO rises with the gas level; DO goes low above the trimmer threshold. Warm-up time is not modelled.', PWR, AODO, {
  props: { levelPct: 5, threshold: 40 },
  schemas: [level('levelPct', 'Gas Level'), THRESHOLD],
  aliases: ['air quality sensor', 'co2 sensor', 'ammonia sensor', 'gas detector'],
});
part('mq7_co', 'MQ-7', 'MQ-7 Carbon Monoxide Gas Sensor Module', 'if_sensor_env', 'Module', 'Carbon monoxide sensor: AO rises with the CO level; DO goes low above the trimmer threshold. The heater cycle is not modelled.', PWR, AODO, {
  props: { levelPct: 2, threshold: 35 },
  schemas: [level('levelPct', 'CO Level'), THRESHOLD],
  aliases: ['co sensor', 'carbon monoxide sensor', 'co detector'],
});

for (const [id, mpn, gas, aliases] of [
  ['mq3_alcohol', 'MQ-3', 'Alcohol', ['alcohol sensor', 'breathalyzer']],
  ['mq4_methane', 'MQ-4', 'Methane (CNG)', ['methane sensor', 'natural gas sensor']],
  ['mq5_lpg', 'MQ-5', 'LPG / Natural Gas', ['lpg sensor', 'town gas sensor']],
  ['mq8_h2', 'MQ-8', 'Hydrogen', ['hydrogen sensor', 'h2 sensor']],
  ['mq9_co_gas', 'MQ-9', 'CO / Combustible Gas', ['combustible gas sensor']],
] as const) {
  part(id, mpn, `${mpn} ${gas} Gas Sensor Module`, 'if_sensor_env', 'Module', `${gas} sensor: AO rises with the gas level; DO goes low above the trimmer threshold. Heater warm-up is not modelled.`, PWR, AODO, {
    props: { levelPct: 3, threshold: 40 },
    schemas: [level('levelPct', 'Gas Level'), THRESHOLD],
    aliases: [...aliases],
  });
}
part('water_tds', 'SEN0244', 'Gravity TDS Water Quality Sensor', 'if_sensor_env', 'Module', 'Analog TDS meter: AO is 0 to 2.3 V for 0 to 1000 ppm at 25 C (the board\'s cubic calibration curve).', PWR, 'ao:A$', {
  props: { ppm: 150 },
  schemas: [range('ppm', 'Dissolved Solids', 'ppm', 0, 1000, 10)],
  aliases: ['tds sensor', 'tds meter', 'water quality'],
});
part('water_turbidity', 'SEN0189', 'Turbidity Sensor Module', 'if_sensor_env', 'Module', 'Analog output about 4.1 V (on 5 V) in clear water, falling as the water gets cloudier (NTU).', PWR, 'ao:A$', {
  props: { ntu: 0 },
  schemas: [range('ntu', 'Turbidity', 'NTU', 0, 3000, 50)],
  aliases: ['turbidity sensor', 'ts-300b'],
});
part('water_flow', 'YF-S201', 'YF-S201 Water Flow Sensor (Hall)', 'if_sensor_env', 'G1/2 inline', 'Hall turbine flow meter: OUT is a square wave of 7.5 Hz per litre per minute.', PWR, 'out:SIG>', {
  props: { vdd: 5, flowLpm: 0, simStepUs: 500 },
  schemas: [range('flowLpm', 'Flow', 'L/min', 0, 30, 0.5)],
  aliases: ['flow sensor', 'flow meter', 'water meter'],
});
part('temt_guva_uv', 'GUVA-S12SD', 'GUVA-S12SD UV Sensor Module', 'if_sensor_env', 'Module', 'Analog ultraviolet sensor: OUT is about 0.1 V per UV index step.', PWR, 'out:OUT$', {
  props: { uvIndex: 1 },
  schemas: [range('uvIndex', 'UV Index', '', 0, 11, 0.5)],
  aliases: ['uv sensor', 'ultraviolet sensor'],
});
part('vibration_sw520', 'SW-520D', 'SW-520D Tilt Switch Module', 'if_sensor_elec', 'Module', 'Ball tilt switch with comparator: DO is low while upright and goes high when tilted.', PWR, 'out:DO>', {
  props: { tilted: false },
  schemas: [bool('tilted', 'Tilted')],
  aliases: ['tilt sensor', 'ball switch'],
});

export const EXTRA_DEVICE_IDS: ReadonlySet<string> = new Set(EXTRA_PARTS.map((p) => p.def.deviceId));

// ------------------------------------------------ display and storage modules ----------------------------------
part('tm1637', 'TM1637', 'TM1637 4-Digit 7-Segment Display', 'dig_7seg', 'Module', 'Two-wire CLK/DIO: data, address and display-control commands with ACK. Key scan is not modelled.', PWR, 'clk< dio=', {
  cat: 'digital',
  props: { vdd: 5, simStepUs: 20 },
  aliases: ['4 digit display', 'seven segment'],
});
part('sdcard_spi', 'SD-SPI', 'SD Card Module (SPI)', 'if_i2c_system', 'Module', 'SDHC card in SPI mode: CMD0, CMD8, ACMD41, CMD58 and 512-byte block read and write. No filesystem is preloaded.', PWR, 'cs< sck< mosi< miso>', {
  props: { vdd: 3.3 },
  aliases: ['micro sd', 'sd card'],
});
