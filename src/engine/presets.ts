import { DEFAULT_FPGA_VERILOG, DEFAULT_MCU_C_CODE } from './catalog.ts';
import { FPGA_SPI_SLAVE_VERILOG } from './fpga/verilog.ts';
import { buildDefaultAvrBlinkPwmHex } from './mcu/avrInstance.ts';
import { LANGUAGE_DEMO_PRESETS, PROTOCOL_SENSOR_PRESETS } from './protocolPresets.ts';
import type { CircuitDocument, ProbeChannel } from './types.ts';

export const DEFAULT_PROBE_COLORS = ['#00f0ff', '#f43f5e', '#10b981', '#f59e0b'] as const;

export function createEmptyProbes(): ProbeChannel[] {
  return [
    { id: 'ch1', label: 'CH1', color: DEFAULT_PROBE_COLORS[0], targetKey: null, enabled: true, vDiv: 2, offset: 0 },
    { id: 'ch2', label: 'CH2', color: DEFAULT_PROBE_COLORS[1], targetKey: null, enabled: true, vDiv: 2, offset: 0 },
    { id: 'ch3', label: 'CH3', color: DEFAULT_PROBE_COLORS[2], targetKey: null, enabled: false, vDiv: 2, offset: 0 },
    { id: 'ch4', label: 'CH4', color: DEFAULT_PROBE_COLORS[3], targetKey: null, enabled: false, vDiv: 2, offset: 0 },
  ];
}

export interface PresetDefinition {
  id: string;
  name: string;
  badge: string;
  description: string;
  recommendedSpeed: number;
  preferredInstrumentTab?: 'oscilloscope' | 'analyzer' | 'split';
  document: CircuitDocument;
}

const ADC_PWM_C_CODE = `// Closed-Loop Analog-to-PWM MOSFET Controller
// Drag the Potentiometer on the canvas to modulate LED power!
#define POT_PIN A0
#define GATE_PIN 9

int lastRaw = -1;

void setup() {
  pinMode(GATE_PIN, OUTPUT);
  Serial.begin(115200);
  Serial.println("ADC -> PWM MOSFET Driver Ready");
}

void loop() {
  int raw = analogRead(POT_PIN);
  int duty = raw / 4; // 10-bit (0..1023) -> 8-bit PWM (0..255)
  analogWrite(GATE_PIN, duty);

  if (abs(raw - lastRaw) > 12) {
    lastRaw = raw;
    Serial.print("ADC=");
    Serial.print(raw);
    Serial.print(" PWM=");
    Serial.println(duty);
  }
  delay(2);
}
`;

const PROTOCOL_LAB_C_CODE = `// Multi-Protocol Hardware Bus Generator (UART + Open-Drain I2C + SPI)
// Switch the bottom dock to Logic Analyzer to inspect & export .vcd traces!
#define PIN_UART_TX 2
#define PIN_I2C_SCL 4
#define PIN_I2C_SDA 5
#define PIN_SPI_CS  10
#define PIN_SPI_MOSI 11
#define PIN_SPI_MISO 12
#define PIN_SPI_SCK 13

int seq = 0;

void uartSendByte(int b) {
  int t = micros() + 416;
  digitalWrite(PIN_UART_TX, LOW);
  while (micros() < t) {}
  int i = 0;
  while (i < 8) {
    t += 416;
    digitalWrite(PIN_UART_TX, (b >> i) & 1);
    while (micros() < t) {}
    i += 1;
  }
  t += 416;
  digitalWrite(PIN_UART_TX, HIGH);
  while (micros() < t) {}
}

void i2cSda(int high) {
  if (high) {
    pinMode(PIN_I2C_SDA, INPUT); // Release to 4.7k pull-up
  } else {
    pinMode(PIN_I2C_SDA, OUTPUT);
    digitalWrite(PIN_I2C_SDA, LOW);
  }
}

void i2cScl(int high) {
  if (high) {
    pinMode(PIN_I2C_SCL, INPUT);
  } else {
    pinMode(PIN_I2C_SCL, OUTPUT);
    digitalWrite(PIN_I2C_SCL, LOW);
  }
}

void i2cWriteByte(int val) {
  int i = 7;
  while (i >= 0) {
    i2cSda((val >> i) & 1);
    delayMicroseconds(150);
    i2cScl(1);
    delayMicroseconds(180);
    i2cScl(0);
    delayMicroseconds(120);
    i -= 1;
  }
  // 9th clock ACK bit (pulled low)
  i2cSda(0);
  delayMicroseconds(150);
  i2cScl(1);
  delayMicroseconds(180);
  i2cScl(0);
  delayMicroseconds(120);
}

void spiTransfer(int mosi, int miso) {
  int i = 7;
  while (i >= 0) {
    digitalWrite(PIN_SPI_MOSI, (mosi >> i) & 1);
    digitalWrite(PIN_SPI_MISO, (miso >> i) & 1);
    delayMicroseconds(120);
    digitalWrite(PIN_SPI_SCK, HIGH);
    delayMicroseconds(150);
    digitalWrite(PIN_SPI_SCK, LOW);
    delayMicroseconds(120);
    i -= 1;
  }
}

void setup() {
  digitalWrite(PIN_UART_TX, HIGH);
  pinMode(PIN_UART_TX, OUTPUT);
  i2cScl(1);
  i2cSda(1);
  digitalWrite(PIN_SPI_CS, HIGH);
  pinMode(PIN_SPI_CS, OUTPUT);
  pinMode(PIN_SPI_MOSI, OUTPUT);
  pinMode(PIN_SPI_MISO, OUTPUT);
  digitalWrite(PIN_SPI_SCK, LOW);
  pinMode(PIN_SPI_SCK, OUTPUT);
  Serial.begin(115200);
  Serial.println("UART + I2C + SPI Bus Active");
}

void loop() {
  // 1. UART TX: "OK"
  uartSendByte(79);
  uartSendByte(75);

  // 2. Open-Drain I2C: START -> 0x3C W -> ACK -> (0xA0 + seq) -> ACK -> STOP
  i2cSda(0);
  delayMicroseconds(160);
  i2cScl(0);
  delayMicroseconds(160);
  i2cWriteByte(120); // 0x3C << 1 | W(0) = 0x78 (120)
  i2cWriteByte(160 + (seq & 15));
  i2cSda(0);
  delayMicroseconds(150);
  i2cScl(1);
  delayMicroseconds(160);
  i2cSda(1); // STOP (SDA rises while SCL=1)
  delayMicroseconds(200);

  // 3. SPI Mode 0 burst: CS low -> 0x9F / 0x42 -> CS high
  digitalWrite(PIN_SPI_CS, LOW);
  delayMicroseconds(150);
  spiTransfer(159, 85); // MOSI 0x9F, MISO 0x55
  spiTransfer(66 + (seq & 7), 170);
  digitalWrite(PIN_SPI_CS, HIGH);

  seq += 1;
  Serial.print("Burst #");
  Serial.println(seq);
  delay(4);
}
`;

export const PRESET_CIRCUITS: PresetDefinition[] = [
  {
    id: 'mcu-pwm-blink',
    name: 'MCU Blink & Hardware PWM',
    badge: 'WASM RV32',
    description:
      'EleclyraUno RISC-V CPU compiled from C driving D13 blink + D9 976Hz hardware PWM through an RC low-pass filter and Shockley LEDs.',
    recommendedSpeed: 0.05,
    document: {
      version: 1,
      name: 'MCU Blink & Hardware PWM',
      components: [
        {
          id: 'mcu1',
          type: 'mcu_rv32',
          label: 'U1',
          x: 160,
          y: 220,
          rotation: 0,
          props: { code: DEFAULT_MCU_C_CODE, mode: 'c', clockHz: 1_000_000 },
        },
        {
          id: 'r_pwm',
          type: 'resistor',
          label: 'R1',
          x: 360,
          y: 220,
          rotation: 0,
          props: { resistance: 220, maxPower: 0.5 },
        },
        {
          id: 'led_pwm',
          type: 'led',
          label: 'D1 (PWM)',
          x: 460,
          y: 260,
          rotation: 90,
          props: { color: 'cyan', maxCurrentMa: 35 },
        },
        {
          id: 'r_filt',
          type: 'resistor',
          label: 'R2',
          x: 360,
          y: 140,
          rotation: 0,
          props: { resistance: 1000, maxPower: 0.5 },
        },
        {
          id: 'c_filt',
          type: 'capacitor',
          label: 'C1',
          x: 560,
          y: 180,
          rotation: 90,
          props: { capacitance: 10e-6 },
        },
        {
          id: 'r_blink',
          type: 'resistor',
          label: 'R3',
          x: 360,
          y: 320,
          rotation: 0,
          props: { resistance: 220, maxPower: 0.5 },
        },
        {
          id: 'led_blink',
          type: 'led',
          label: 'D2 (D13)',
          x: 460,
          y: 360,
          rotation: 90,
          props: { color: 'red', maxCurrentMa: 35 },
        },
        {
          id: 'gnd1',
          type: 'ground',
          label: 'GND',
          x: 460,
          y: 420,
          rotation: 0,
          props: {},
        },
      ],
      wires: [
        // mcu1.d9=(240,220), r_pwm: a=(320,220), b=(400,220)
        { id: 'w1', points: [{ x: 240, y: 220 }, { x: 320, y: 220 }] },
        // r_pwm.b=(400,220) -> led_pwm.a=(460,220)
        { id: 'w2', points: [{ x: 400, y: 220 }, { x: 460, y: 220 }] },
        // T-junction from (280,220) up to RC filter r_filt.a=(320,140)
        { id: 'w3', points: [{ x: 280, y: 220 }, { x: 280, y: 140 }, { x: 320, y: 140 }] },
        // r_filt.b=(400,140) -> c_filt.a=(560,140)
        { id: 'w4', points: [{ x: 400, y: 140 }, { x: 560, y: 140 }] },
        // c_filt.b=(560,220) -> (560,400) -> gnd1.gnd=(460,400)
        { id: 'w5', points: [{ x: 560, y: 220 }, { x: 560, y: 400 }, { x: 460, y: 400 }] },
        // led_pwm.k=(460,300) -> (520,300) -> (520,400) -> gnd1.gnd=(460,400)
        { id: 'w5b', points: [{ x: 460, y: 300 }, { x: 520, y: 300 }, { x: 520, y: 400 }, { x: 460, y: 400 }] },
        // mcu1.d13=(240,300) -> (280,300) -> (280,320) -> r_blink.a=(320,320)
        { id: 'w6', points: [{ x: 240, y: 300 }, { x: 280, y: 300 }, { x: 280, y: 320 }, { x: 320, y: 320 }] },
        { id: 'w7', points: [{ x: 400, y: 320 }, { x: 460, y: 320 }] },
        // led_blink.k=(460,400) -> gnd1.gnd=(460,400) (direct contact)
      ],
      probes: [
        { id: 'ch1', label: 'D9 PWM', color: DEFAULT_PROBE_COLORS[0], targetKey: 'mcu1:d9', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch2', label: 'RC Filtered', color: DEFAULT_PROBE_COLORS[1], targetKey: 'c_filt:a', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch3', label: 'D13 Blink', color: DEFAULT_PROBE_COLORS[2], targetKey: 'mcu1:d13', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch4', label: 'CH4', color: DEFAULT_PROBE_COLORS[3], targetKey: null, enabled: false, vDiv: 2, offset: 0 },
      ],
    },
  },

  {
    id: 'fpga-verilog-counter',
    name: 'Verilog FPGA 7-Seg Counter',
    badge: 'FPGA RTL',
    description:
      'Behavioral Verilog module synthesized into LUTs and DFFs driving a real common-cathode 7-Segment LED display through limiting resistors.',
    recommendedSpeed: 1.0,
    document: {
      version: 1,
      name: 'Verilog FPGA 7-Seg Counter',
      components: [
        {
          id: 'clk1',
          type: 'clock',
          label: 'CLK 2Hz',
          x: 80,
          y: 140,
          rotation: 0,
          props: { frequency: 2, vdd: 3.3 },
        },
        {
          id: 'sw_rst',
          type: 'logic_in',
          label: 'RST',
          x: 80,
          y: 180,
          rotation: 0,
          props: { state: false, vdd: 3.3 },
        },
        {
          id: 'sw_dir',
          type: 'logic_in',
          label: 'REV',
          x: 80,
          y: 220,
          rotation: 0,
          props: { state: false, vdd: 3.3 },
        },
        {
          id: 'fpga1',
          type: 'fpga',
          label: 'ICE-64',
          x: 260,
          y: 220,
          rotation: 0,
          props: { verilog: DEFAULT_FPGA_VERILOG, vdd: 3.3 },
        },
        { id: 'ra', type: 'resistor', label: 'Ra', x: 440, y: 220, rotation: 0, props: { resistance: 150 } },
        { id: 'rb', type: 'resistor', label: 'Rb', x: 440, y: 240, rotation: 0, props: { resistance: 150 } },
        { id: 'rc', type: 'resistor', label: 'Rc', x: 440, y: 260, rotation: 0, props: { resistance: 150 } },
        { id: 'rd', type: 'resistor', label: 'Rd', x: 440, y: 280, rotation: 0, props: { resistance: 150 } },
        { id: 're', type: 'resistor', label: 'Re', x: 440, y: 300, rotation: 0, props: { resistance: 150 } },
        { id: 'rf', type: 'resistor', label: 'Rf', x: 440, y: 320, rotation: 0, props: { resistance: 150 } },
        { id: 'rg', type: 'resistor', label: 'Rg', x: 440, y: 340, rotation: 0, props: { resistance: 150 } },
        {
          id: 'seg1',
          type: 'seven_seg',
          label: 'HEX0',
          x: 580,
          y: 280,
          rotation: 0,
          props: { color: 'cyan' },
        },
        {
          id: 'gnd1',
          type: 'ground',
          label: 'GND',
          x: 580,
          y: 400,
          rotation: 0,
          props: {},
        },
        {
          id: 'r_blink',
          type: 'resistor',
          label: 'R_BL',
          x: 100,
          y: 280,
          rotation: 0,
          props: { resistance: 150 },
        },
        {
          id: 'led_b',
          type: 'led',
          label: 'BLINK',
          x: 20,
          y: 320,
          rotation: 90,
          props: { color: 'amber', maxCurrentMa: 35 },
        },
        {
          id: 'gnd2',
          type: 'ground',
          label: 'GND',
          x: 20,
          y: 400,
          rotation: 0,
          props: {},
        },
      ],
      wires: [
        // clk1.out=(120,140) -> fpga1.clk=(180,140)
        { id: 'w_clk', points: [{ x: 120, y: 140 }, { x: 180, y: 140 }] },
        // sw_rst.out=(120,180) -> fpga1.rst=(180,160)
        { id: 'w_rst', points: [{ x: 120, y: 180 }, { x: 140, y: 180 }, { x: 140, y: 160 }, { x: 180, y: 160 }] },
        // sw_dir.out=(120,220) -> fpga1.sw1=(180,220)
        { id: 'w_dir', points: [{ x: 120, y: 220 }, { x: 180, y: 220 }] },
        // fpga1.blink=(180,280) -> r_blink.b=(140,280), r_blink.a=(60,280) -> led_b.a=(20,280)
        { id: 'w_bl1', points: [{ x: 180, y: 280 }, { x: 140, y: 280 }] },
        { id: 'w_bl2', points: [{ x: 60, y: 280 }, { x: 20, y: 280 }] },
        // led_b.k=(20,360) -> gnd2.gnd=(20,380)
        { id: 'w_blg', points: [{ x: 20, y: 360 }, { x: 20, y: 380 }] },
        // fpga1 seg0..seg4=(340, 220..300) -> ra..re=(400, 220..300) -> seg1 a..e=(520, 220..300)
        { id: 'ws0a', points: [{ x: 340, y: 220 }, { x: 400, y: 220 }] },
        { id: 'ws0b', points: [{ x: 480, y: 220 }, { x: 520, y: 220 }] },
        { id: 'ws1a', points: [{ x: 340, y: 240 }, { x: 400, y: 240 }] },
        { id: 'ws1b', points: [{ x: 480, y: 240 }, { x: 520, y: 240 }] },
        { id: 'ws2a', points: [{ x: 340, y: 260 }, { x: 400, y: 260 }] },
        { id: 'ws2b', points: [{ x: 480, y: 260 }, { x: 520, y: 260 }] },
        { id: 'ws3a', points: [{ x: 340, y: 280 }, { x: 400, y: 280 }] },
        { id: 'ws3b', points: [{ x: 480, y: 280 }, { x: 520, y: 280 }] },
        { id: 'ws4a', points: [{ x: 340, y: 300 }, { x: 400, y: 300 }] },
        { id: 'ws4b', points: [{ x: 480, y: 300 }, { x: 520, y: 300 }] },
        // fpga1 seg5=(260,320) -> rf.a=(400,320); fpga1 seg6=(300,320) -> (300,340) -> rg.a=(400,340)
        { id: 'ws5a', points: [{ x: 260, y: 320 }, { x: 400, y: 320 }] },
        { id: 'ws5b', points: [{ x: 480, y: 320 }, { x: 520, y: 320 }] },
        { id: 'ws6a', points: [{ x: 300, y: 320 }, { x: 300, y: 340 }, { x: 400, y: 340 }] },
        { id: 'ws6b', points: [{ x: 480, y: 340 }, { x: 520, y: 340 }] },
        // seg1.com=(580,360) -> gnd1.gnd=(580,380)
        { id: 'w_seg_gnd', points: [{ x: 580, y: 360 }, { x: 580, y: 380 }] },
      ],
      probes: [
        { id: 'ch1', label: 'CLK', color: DEFAULT_PROBE_COLORS[0], targetKey: 'clk1:out', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch2', label: 'Q0', color: DEFAULT_PROBE_COLORS[1], targetKey: 'fpga1:count0', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch3', label: 'Q1', color: DEFAULT_PROBE_COLORS[2], targetKey: 'fpga1:count1', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch4', label: 'BLINK', color: DEFAULT_PROBE_COLORS[3], targetKey: 'fpga1:blink', enabled: true, vDiv: 2, offset: 0 },
      ],
    },
  },

  {
    id: 'mixed-signal-adc-mosfet',
    name: 'Mixed-Signal ADC → PWM → MOSFET',
    badge: 'MIXED-SIGNAL',
    description:
      'Potentiometer feeds MCU 10-bit ADC (A0); WASM firmware drives hardware PWM on D9 into an N-Channel MOSFET switching an Amber LED load.',
    recommendedSpeed: 0.05,
    document: {
      version: 1,
      name: 'Mixed-Signal ADC -> PWM -> MOSFET',
      components: [
        {
          id: 'mcu1',
          type: 'mcu_rv32',
          label: 'U1',
          x: 240,
          y: 240,
          rotation: 0,
          props: { code: ADC_PWM_C_CODE, mode: 'c', clockHz: 1_000_000 },
        },
        {
          id: 'pot1',
          type: 'potentiometer',
          label: 'POT1',
          x: 80,
          y: 200,
          rotation: 0,
          props: { resistance: 10000, wiper: 0.65 },
        },
        {
          id: 'vcc_pot',
          type: 'dc_source',
          label: '5V',
          x: 0,
          y: 120,
          rotation: 0,
          props: { voltage: 5.0 },
        },
        {
          id: 'gnd_l',
          type: 'ground',
          label: 'GND',
          x: 0,
          y: 260,
          rotation: 0,
          props: {},
        },
        {
          id: 'mos1',
          type: 'nmos',
          label: 'Q1 (2N7000)',
          x: 420,
          y: 240,
          rotation: 0,
          props: { vth: 1.8, kp: 0.35 },
        },
        {
          id: 'r_load',
          type: 'resistor',
          label: 'R_LOAD',
          x: 440,
          y: 80,
          rotation: 90,
          props: { resistance: 120, maxPower: 0.5 },
        },
        {
          id: 'led_load',
          type: 'led',
          label: 'D_POWER',
          x: 440,
          y: 160,
          rotation: 90,
          props: { color: 'amber', maxCurrentMa: 45 },
        },
        {
          id: 'vdd_load',
          type: 'dc_source',
          label: '5V_LOAD',
          x: 540,
          y: 140,
          rotation: 0,
          props: { voltage: 5.0 },
        },
        {
          id: 'gnd_r',
          type: 'ground',
          label: 'GND',
          x: 440,
          y: 340,
          rotation: 0,
          props: {},
        },
      ],
      wires: [
        // vcc_pot.pos=(0,80) -> (120,80) -> pot1.b=(120,200); vcc_pot.neg=(0,160) -> (0,240) gnd_l.gnd
        { id: 'wp1', points: [{ x: 0, y: 80 }, { x: 120, y: 80 }, { x: 120, y: 200 }] },
        { id: 'wp2', points: [{ x: 0, y: 160 }, { x: 0, y: 240 }] },
        // pot1.a=(40,200) -> (40,240) -> (0,240) gnd_l.gnd so wiper 0..1 sweeps 0V..5V
        { id: 'wp3', points: [{ x: 40, y: 200 }, { x: 40, y: 240 }, { x: 0, y: 240 }] },
        // pot1.w=(80,240) -> (140,240) -> (140,200) -> mcu1.a0=(160,200)
        { id: 'wp4', points: [{ x: 80, y: 240 }, { x: 140, y: 240 }, { x: 140, y: 200 }, { x: 160, y: 200 }] },
        // mcu1.d9=(320,240) -> mos1.g=(380,240)
        { id: 'wm1', points: [{ x: 320, y: 240 }, { x: 380, y: 240 }] },
        // vdd_load.pos=(540,100) -> (540,40) -> (440,40) r_load.a
        { id: 'wl1', points: [{ x: 540, y: 100 }, { x: 540, y: 40 }, { x: 440, y: 40 }] },
        // r_load.b=(440,120) -> led_load.a=(440,120) (exact match!)
        // led_load.k=(440,200) -> mos1.d=(440,200) (exact match!)
        // mos1.s=(440,280) -> gnd_r.gnd=(440,320); vdd_load.neg=(540,180) -> (540,320) -> (440,320)
        { id: 'wl2', points: [{ x: 440, y: 280 }, { x: 440, y: 320 }] },
        { id: 'wl3', points: [{ x: 540, y: 180 }, { x: 540, y: 320 }, { x: 440, y: 320 }] },
      ],
      probes: [
        { id: 'ch1', label: 'A0 (Pot)', color: DEFAULT_PROBE_COLORS[0], targetKey: 'mcu1:a0', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch2', label: 'D9 Gate PWM', color: DEFAULT_PROBE_COLORS[1], targetKey: 'mcu1:d9', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch3', label: 'Drain Vds', color: DEFAULT_PROBE_COLORS[2], targetKey: 'mos1:d', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch4', label: 'CH4', color: DEFAULT_PROBE_COLORS[3], targetKey: null, enabled: false, vDiv: 2, offset: 0 },
      ],
    },
  },

  {
    id: 'ac-rectifier-filter',
    name: 'AC Rectifier & RC Smoothing Filter',
    badge: 'ANALOG MNA',
    description:
      '120Hz Sine generator feeding a Shockley 1N4148 half-wave rectifier, toggleable smoothing capacitor, and resistive load.',
    recommendedSpeed: 0.02,
    document: {
      version: 1,
      name: 'AC Rectifier & RC Filter',
      components: [
        {
          id: 'gen1',
          type: 'func_gen',
          label: 'AC 120Hz',
          x: 100,
          y: 200,
          rotation: 0,
          props: { waveform: 'sine', amplitude: 6.0, frequency: 120, offset: 0, duty: 0.5 },
        },
        {
          id: 'd1',
          type: 'diode',
          label: '1N4148',
          x: 220,
          y: 160,
          rotation: 0,
          props: { vf: 0.7 },
        },
        {
          id: 'sw1',
          type: 'switch_spst',
          label: 'CAP SW',
          x: 340,
          y: 160,
          rotation: 0,
          props: { closed: true },
        },
        {
          id: 'c1',
          type: 'capacitor',
          label: 'C_SMOOTH',
          x: 380,
          y: 220,
          rotation: 90,
          props: { capacitance: 47e-6 },
        },
        {
          id: 'r_load',
          type: 'resistor',
          label: 'R_LOAD',
          x: 480,
          y: 220,
          rotation: 90,
          props: { resistance: 470, maxPower: 0.5 },
        },
        {
          id: 'gnd1',
          type: 'ground',
          label: 'GND',
          x: 100,
          y: 300,
          rotation: 0,
          props: {},
        },
      ],
      wires: [
        { id: 'wa1', points: [{ x: 100, y: 160 }, { x: 180, y: 160 }] },
        { id: 'wa2', points: [{ x: 260, y: 160 }, { x: 300, y: 160 }] },
        { id: 'wa3', points: [{ x: 280, y: 160 }, { x: 280, y: 120 }, { x: 480, y: 120 }, { x: 480, y: 180 }] },
        { id: 'wa4', points: [{ x: 380, y: 160 }, { x: 380, y: 180 }] },
        { id: 'wa5', points: [{ x: 100, y: 240 }, { x: 100, y: 280 }] },
        { id: 'wa6', points: [{ x: 380, y: 260 }, { x: 380, y: 280 }, { x: 100, y: 280 }] },
        { id: 'wa7', points: [{ x: 480, y: 260 }, { x: 480, y: 280 }, { x: 380, y: 280 }] },
      ],
      probes: [
        { id: 'ch1', label: 'AC Input', color: DEFAULT_PROBE_COLORS[0], targetKey: 'gen1:pos', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch2', label: 'DC Output', color: DEFAULT_PROBE_COLORS[1], targetKey: 'd1:k', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch3', label: 'CH3', color: DEFAULT_PROBE_COLORS[2], targetKey: null, enabled: false, vDiv: 2, offset: 0 },
        { id: 'ch4', label: 'CH4', color: DEFAULT_PROBE_COLORS[3], targetKey: null, enabled: false, vDiv: 2, offset: 0 },
      ],
    },
  },

  {
    id: 'bjt-astable-multivibrator',
    name: 'BJT Astable Flip-Flop Oscillator',
    badge: 'NONLINEAR MNA',
    description:
      'Self-starting 2-transistor NPN relaxation oscillator flashing Cyan and Red LEDs strictly from nonlinear Ebers-Moll & RC transient physics.',
    recommendedSpeed: 1.0,
    document: {
      version: 1,
      name: 'BJT Astable Multivibrator',
      components: [
        { id: 'vcc', type: 'dc_source', label: '5V', x: 60, y: 220, rotation: 0, props: { voltage: 5.0 } },
        { id: 'gnd', type: 'ground', label: 'GND', x: 60, y: 360, rotation: 0, props: {} },
        // Left & right LED + collector resistors
        { id: 'rc1', type: 'resistor', label: 'Rc1', x: 200, y: 80, rotation: 90, props: { resistance: 220 } },
        { id: 'led1', type: 'led', label: 'LED1', x: 200, y: 160, rotation: 90, props: { color: 'cyan', maxCurrentMa: 35 } },
        { id: 'rb1', type: 'resistor', label: 'Rb1', x: 280, y: 100, rotation: 90, props: { resistance: 22000 } },
        { id: 'rb2', type: 'resistor', label: 'Rb2', x: 360, y: 100, rotation: 90, props: { resistance: 24000 } },
        { id: 'rc2', type: 'resistor', label: 'Rc2', x: 440, y: 80, rotation: 90, props: { resistance: 220 } },
        { id: 'led2', type: 'led', label: 'LED2', x: 440, y: 160, rotation: 90, props: { color: 'red', maxCurrentMa: 35 } },
        // Cross-coupled capacitors
        { id: 'c1', type: 'capacitor', label: 'C1', x: 240, y: 200, rotation: 0, props: { capacitance: 10e-6 } },
        { id: 'c2', type: 'capacitor', label: 'C2', x: 400, y: 240, rotation: 0, props: { capacitance: 10e-6 } },
        // Q1 facing right (c=(200,260), b=(140,300), e=(200,340)) -> wait: rot=0: b=(-40,0), c=(20,-40), e=(20,40)
        // Put Q1 at (180,300) -> b=(140,300), c=(200,260), e=(200,340)
        { id: 'q1', type: 'npn_bjt', label: 'Q1', x: 180, y: 300, rotation: 0, props: { beta: 150 } },
        // Put Q2 at (460,300) rot=180? No! rot=0: b=(420,300), c=(480,260), e=(480,340)
        { id: 'q2', type: 'npn_bjt', label: 'Q2', x: 460, y: 300, rotation: 0, props: { beta: 150 } },
      ],
      wires: [
        // Top 5V rail at y=20: vcc.pos=(60,180) -> (60,20) -> (440,20) -> (440,40) rc2.a
        { id: 'wv1', points: [{ x: 60, y: 180 }, { x: 60, y: 20 }, { x: 440, y: 20 }, { x: 440, y: 40 }] },
        { id: 'wv2', points: [{ x: 200, y: 20 }, { x: 200, y: 40 }] },
        { id: 'wv3', points: [{ x: 280, y: 20 }, { x: 280, y: 60 }] },
        { id: 'wv4', points: [{ x: 360, y: 20 }, { x: 360, y: 60 }] },
        // Bottom GND rail at y=340: vcc.neg=(60,260) -> (60,340) gnd.gnd -> (480,340)
        { id: 'wg1', points: [{ x: 60, y: 260 }, { x: 60, y: 340 }, { x: 480, y: 340 }] },
        // LED1.k=(200,200) -> q1.c=(200,260)
        { id: 'wc1', points: [{ x: 200, y: 200 }, { x: 200, y: 260 }] },
        // LED2.k=(440,200) -> (480,200) -> q2.c=(480,260)
        { id: 'wc2', points: [{ x: 440, y: 200 }, { x: 480, y: 200 }, { x: 480, y: 260 }] },
        // Cross coupling:
        // Q1 collector (200,260) -> (200,200) = c1.a! (c1 at 240,200: a=(200,200), b=(280,200))
        // c1.b=(280,200) -> rb2.b=(360,140)? Wait: rb1.b=(280,140) -> (280,200) -> c1.b=(280,200) -> (280,220) -> (420,220) -> q2.b=(420,300)!
        { id: 'wx1', points: [{ x: 280, y: 140 }, { x: 280, y: 200 }] },
        { id: 'wx2', points: [{ x: 280, y: 200 }, { x: 320, y: 200 }, { x: 320, y: 220 }, { x: 420, y: 220 }, { x: 420, y: 300 }] },
        // Q2 collector (480,260) -> (440,240) = c2.b! (c2 at 400,240: a=(360,240), b=(440,240))
        { id: 'wx3', points: [{ x: 480, y: 260 }, { x: 480, y: 240 }, { x: 440, y: 240 }] },
        // c2.a=(360,240) -> rb2.b=(360,140) AND -> (140,240) -> q1.b=(140,300)
        { id: 'wx4', points: [{ x: 360, y: 140 }, { x: 360, y: 240 }] },
        { id: 'wx5', points: [{ x: 360, y: 240 }, { x: 140, y: 240 }, { x: 140, y: 300 }] },
      ],
      probes: [
        { id: 'ch1', label: 'Q1 Collector', color: DEFAULT_PROBE_COLORS[0], targetKey: 'q1:c', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch2', label: 'Q2 Collector', color: DEFAULT_PROBE_COLORS[1], targetKey: 'q2:c', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch3', label: 'Q1 Base', color: DEFAULT_PROBE_COLORS[2], targetKey: 'q1:b', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch4', label: 'CH4', color: DEFAULT_PROBE_COLORS[3], targetKey: null, enabled: false, vDiv: 2, offset: 0 },
      ],
    },
  },

  {
    id: 'protocol-bus-lab',
    name: 'UART + I2C + SPI Bus Lab',
    badge: 'LOGIC ANALYZER',
    description:
      'RV32 WASM firmware bit-bangs real TTL UART, open-drain 4.7kΩ I2C, and Mode 0 SPI across MNA nets for live protocol decoding and VCD export.',
    recommendedSpeed: 0.05,
    document: {
      version: 1,
      name: 'UART + I2C + SPI Protocol Lab',
      components: [
        {
          id: 'mcu1',
          type: 'mcu_rv32',
          label: 'U1',
          x: 180,
          y: 220,
          rotation: 0,
          props: { code: PROTOCOL_LAB_C_CODE, mode: 'c', clockHz: 1_000_000, simStepUs: 50 },
        },
        { id: 'vcc_bus', type: 'dc_source', label: '5V', x: 40, y: 60, rotation: 0, props: { voltage: 5.0 } },
        { id: 'gnd_l', type: 'ground', label: 'GND', x: 40, y: 120, rotation: 0, props: {} },
        // Open-drain I2C 4.7k pull-ups on SCL (d4) and SDA (d5)
        { id: 'r_scl', type: 'resistor', label: 'R_SCL', x: 320, y: 60, rotation: 90, props: { resistance: 4700 } },
        { id: 'r_sda', type: 'resistor', label: 'R_SDA', x: 360, y: 60, rotation: 90, props: { resistance: 4700 } },
        // UART TX LED indicator on D2
        { id: 'r_tx', type: 'resistor', label: 'R_TX', x: 340, y: 120, rotation: 0, props: { resistance: 220 } },
        { id: 'led_tx', type: 'led', label: 'UART_TX', x: 440, y: 160, rotation: 90, props: { color: 'cyan', maxCurrentMa: 35 } },
        // Logic probes on SPI CS, MOSI, MISO & SCK LED
        { id: 'prb_cs', type: 'logic_probe', label: 'SPI_CS', x: 420, y: 240, rotation: 0, props: { vdd: 5.0 } },
        { id: 'prb_mosi', type: 'logic_probe', label: 'SPI_MOSI', x: 420, y: 260, rotation: 0, props: { vdd: 5.0 } },
        { id: 'prb_miso', type: 'logic_probe', label: 'SPI_MISO', x: 420, y: 280, rotation: 0, props: { vdd: 5.0 } },
        { id: 'r_sck', type: 'resistor', label: 'R_SCK', x: 340, y: 300, rotation: 0, props: { resistance: 220 } },
        { id: 'led_sck', type: 'led', label: 'SPI_SCK', x: 440, y: 340, rotation: 90, props: { color: 'amber', maxCurrentMa: 35 } },
        { id: 'gnd_r', type: 'ground', label: 'GND', x: 440, y: 400, rotation: 0, props: {} },
      ],
      wires: [
        // 5V top pull-up rail: vcc_bus.pos=(40,20) -> r_scl.a=(320,20) -> r_sda.a=(360,20)
        { id: 'w_vdd', points: [{ x: 40, y: 20 }, { x: 360, y: 20 }] },
        // Open-drain SCL: mcu1.d4=(260,160) -> (320,160) -> r_scl.b=(320,100)
        { id: 'w_scl', points: [{ x: 260, y: 160 }, { x: 320, y: 160 }, { x: 320, y: 100 }] },
        // Open-drain SDA: mcu1.d5=(260,180) -> (360,180) -> r_sda.b=(360,100)
        { id: 'w_sda', points: [{ x: 260, y: 180 }, { x: 360, y: 180 }, { x: 360, y: 100 }] },
        // UART TX: mcu1.d2=(260,120) -> r_tx.a=(300,120), r_tx.b=(380,120) -> led_tx.a=(440,120)
        { id: 'w_tx1', points: [{ x: 260, y: 120 }, { x: 300, y: 120 }] },
        { id: 'w_tx2', points: [{ x: 380, y: 120 }, { x: 440, y: 120 }] },
        // SPI CS/MOSI/MISO: d10=(260,240), d11=(260,260), d12=(260,280) -> probes at x=380
        { id: 'w_cs', points: [{ x: 260, y: 240 }, { x: 380, y: 240 }] },
        { id: 'w_mosi', points: [{ x: 260, y: 260 }, { x: 380, y: 260 }] },
        { id: 'w_miso', points: [{ x: 260, y: 280 }, { x: 380, y: 280 }] },
        // SPI SCK: mcu1.d13=(260,300) -> r_sck.a=(300,300), r_sck.b=(380,300) -> led_sck.a=(440,300)
        { id: 'w_sck1', points: [{ x: 260, y: 300 }, { x: 300, y: 300 }] },
        { id: 'w_sck2', points: [{ x: 380, y: 300 }, { x: 440, y: 300 }] },
        // Right GND return
        { id: 'w_gnd_tx', points: [{ x: 440, y: 200 }, { x: 500, y: 200 }, { x: 500, y: 380 }, { x: 440, y: 380 }] },
      ],
      probes: [
        { id: 'ch1', label: 'UART TX (D2)', color: DEFAULT_PROBE_COLORS[0], targetKey: 'mcu1:d2', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch2', label: 'I2C SCL (D4)', color: DEFAULT_PROBE_COLORS[1], targetKey: 'mcu1:d4', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch3', label: 'I2C SDA (D5)', color: DEFAULT_PROBE_COLORS[2], targetKey: 'mcu1:d5', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch4', label: 'SPI SCK (D13)', color: DEFAULT_PROBE_COLORS[3], targetKey: 'mcu1:d13', enabled: true, vDiv: 2, offset: 0 },
      ],
    },
  },

  {
    id: 'avr-led-pwm-demo',
    name: 'AVR Blink & PWM Motor',
    badge: 'ATmega328P',
    description:
      'ATmega328P (.hex via avr8js) blinking D13 LED and sweeping hardware PWM on D9~ to drive an inductive NMOS motor coil & RC envelope filter.',
    recommendedSpeed: 0.015,
    preferredInstrumentTab: 'oscilloscope',
    document: {
      version: 1,
      name: 'ATmega328P Blink & PWM Motor Driver',
      components: [
        {
          id: 'mcu1',
          type: 'mcu_avr',
          label: 'UNO1',
          x: 180,
          y: 240,
          rotation: 0,
          props: {
            code: `// ATmega328P (Arduino Uno) — Compiled AVR Machine Code (.hex via avr8js)\n// PB5 (D13): Status Blink | PB1 (D9~): Triangle Breathing PWM\n#include <avr/io.h>\n#include <util/delay.h>\n\nint main(void) {\n  DDRB |= (1 << PB5) | (1 << PB1);\n  // Precompiled HEX firmware sweeps D9 duty 6%..94% & toggles D13\n  while (1) {\n    PORTB ^= (1 << PB5);\n    for (uint8_t duty = 4; duty < 60; duty += 4) {\n      for (uint8_t t = 0; t < 64; t++) {\n        if (t < duty) PORTB |= (1 << PB1); else PORTB &= ~(1 << PB1);\n      }\n    }\n  }\n}\n`,
            mode: 'hex',
            firmwareFormat: 'hex',
            firmwareName: 'atmega328p_pwm_motor.hex',
            firmwareData: buildDefaultAvrBlinkPwmHex(),
            clockHz: 16_000_000,
            simStepUs: 15,
          },
        },
        { id: 'gnd_l', type: 'ground', label: 'GND', x: 60, y: 160, rotation: 0, props: {} },
        { id: 'r_led', type: 'resistor', label: 'R_LED', x: 340, y: 360, rotation: 0, props: { resistance: 220, maxPower: 0.5 } },
        { id: 'led_blink', type: 'led', label: 'D13 LED', x: 420, y: 400, rotation: 90, props: { color: 'red', maxCurrentMa: 35 } },
        { id: 'gnd_led', type: 'ground', label: 'GND', x: 420, y: 460, rotation: 0, props: {} },
        { id: 'r_rc', type: 'resistor', label: 'R_ENV', x: 340, y: 120, rotation: 0, props: { resistance: 1000, maxPower: 0.5 } },
        { id: 'c_rc', type: 'capacitor', label: 'C_ENV', x: 420, y: 160, rotation: 90, props: { capacitance: 2.2e-6 } },
        { id: 'gnd_rc', type: 'ground', label: 'GND', x: 420, y: 220, rotation: 0, props: {} },
        { id: 'r_gate', type: 'resistor', label: 'R_G', x: 340, y: 280, rotation: 0, props: { resistance: 100, maxPower: 0.5 } },
        { id: 'm_drv', type: 'nmos', label: 'Q_MTR', x: 500, y: 280, rotation: 0, props: { vth: 1.8, kp: 0.8 } },
        { id: 'gnd_m', type: 'ground', label: 'GND', x: 520, y: 340, rotation: 0, props: {} },
        { id: 'r_coil', type: 'resistor', label: 'R_COIL', x: 520, y: 180, rotation: 90, props: { resistance: 15, maxPower: 2.0 } },
        { id: 'l_motor', type: 'inductor', label: 'MOTOR', x: 520, y: 80, rotation: 90, props: { inductance: 10e-3 } },
        { id: 'd_fly', type: 'diode', label: 'D_FLY', x: 580, y: 140, rotation: 270, props: { vf: 0.7 } },
        { id: 'v_motor', type: 'dc_source', label: 'VMOT 5V', x: 660, y: 120, rotation: 0, props: { voltage: 5.0 } },
        { id: 'gnd_vm', type: 'ground', label: 'GND', x: 660, y: 180, rotation: 0, props: {} },
      ],
      wires: [
        { id: 'w_gnd_l', points: [{ x: 100, y: 140 }, { x: 60, y: 140 }] },
        { id: 'w_d13_1', points: [{ x: 260, y: 360 }, { x: 300, y: 360 }] },
        { id: 'w_d13_2', points: [{ x: 380, y: 360 }, { x: 420, y: 360 }] },
        { id: 'w_pwm_rc', points: [{ x: 280, y: 280 }, { x: 280, y: 120 }, { x: 300, y: 120 }] },
        { id: 'w_rc_cap', points: [{ x: 380, y: 120 }, { x: 420, y: 120 }] },
        { id: 'w_pwm_gate', points: [{ x: 260, y: 280 }, { x: 300, y: 280 }] },
        { id: 'w_gate_m', points: [{ x: 380, y: 280 }, { x: 460, y: 280 }] },
        { id: 'w_coil_m', points: [{ x: 520, y: 220 }, { x: 520, y: 240 }] },
        { id: 'w_l_coil', points: [{ x: 520, y: 120 }, { x: 520, y: 140 }] },
        { id: 'w_vm_top', points: [{ x: 660, y: 80 }, { x: 660, y: 40 }, { x: 520, y: 40 }] },
        { id: 'w_fly_k', points: [{ x: 580, y: 100 }, { x: 580, y: 40 }] },
        { id: 'w_fly_a', points: [{ x: 580, y: 180 }, { x: 580, y: 240 }, { x: 520, y: 240 }] },
      ],
      probes: [
        { id: 'ch1', label: 'D13 Blink', color: DEFAULT_PROBE_COLORS[0], targetKey: 'mcu1:d13', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch2', label: 'D9 PWM', color: DEFAULT_PROBE_COLORS[1], targetKey: 'mcu1:d9', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch3', label: 'PWM Envelope', color: DEFAULT_PROBE_COLORS[2], targetKey: 'c_rc:a', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch4', label: 'Motor Drain', color: DEFAULT_PROBE_COLORS[3], targetKey: 'm_drv:d', enabled: true, vDiv: 2, offset: 0 },
      ],
    },
  },

  {
    id: 'mcu-fpga-spi-demo',
    name: 'MCU-to-FPGA SPI & Analyzer',
    badge: 'SPI INTEROP',
    description:
      'RV32 WASM SPI Master streaming full-duplex Mode-0 packets (0x37 / 0xA5) into a Verilog FPGA SPI Slave decoded live by the Logic Analyzer & 7-Seg display.',
    recommendedSpeed: 0.01,
    preferredInstrumentTab: 'analyzer',
    document: {
      version: 1,
      name: 'MCU-to-FPGA SPI & Protocol Logic Analyzer',
      components: [
        {
          id: 'mcu1',
          type: 'mcu_rv32',
          label: 'MCU_SPI',
          x: 100,
          y: 200,
          rotation: 0,
          props: {
            code: `// RV32 WASM SPI Mode-0 Master communicating with Verilog FPGA Slave\n// Open Logic Analyzer to watch decoded MOSI (0x37+) & MISO (0xA5) frames!\n#define PIN_CS   10\n#define PIN_MOSI 11\n#define PIN_MISO 12\n#define PIN_SCK  13\n\nint seq = 0;\n\nvoid spiPause() {\n  delayMicroseconds(30);\n}\n\nvoid setup() {\n  pinMode(PIN_CS, OUTPUT);\n  pinMode(PIN_MOSI, OUTPUT);\n  pinMode(PIN_SCK, OUTPUT);\n  pinMode(PIN_MISO, INPUT);\n  Serial.begin(115200);\n  digitalWrite(PIN_SCK, LOW);\n  digitalWrite(PIN_CS, HIGH);\n  Serial.println("MCU-FPGA SPI Master Ready");\n}\n\nvoid loop() {\n  digitalWrite(PIN_CS, LOW);\n  spiPause();\n\n  int tx = 55 + (seq & 7); // 0x37..0x3E\n  int rx = 0;\n  for (int b = 7; b >= 0; b--) {\n    int bit = (tx >> b) & 1;\n    digitalWrite(PIN_MOSI, bit);\n    spiPause();\n    digitalWrite(PIN_SCK, HIGH);\n    spiPause();\n    rx = (rx << 1) | (digitalRead(PIN_MISO) & 1);\n    digitalWrite(PIN_SCK, LOW);\n    spiPause();\n  }\n\n  digitalWrite(PIN_CS, HIGH);\n  spiPause();\n\n  Serial.print("SPI TX="); Serial.print(tx);\n  Serial.print(" RX="); Serial.println(rx);\n  seq = seq + 1;\n  delay(2);\n}\n`,
            mode: 'c',
            clockHz: 1_000_000,
            simStepUs: 10,
          },
        },
        {
          id: 'gnd_l',
          type: 'ground',
          label: 'GND',
          x: 20,
          y: 140,
          rotation: 0,
          props: {},
        },
        {
          id: 'fpga1',
          type: 'fpga',
          label: 'ICE-SPI',
          x: 400,
          y: 200,
          rotation: 0,
          props: {
            verilog: FPGA_SPI_SLAVE_VERILOG,
            boardProfile: 'ice40_hx8k',
            bankAVccio: 3.3,
            bankBVccio: 3.3,
            vdd: 3.3,
            swMask: 0,
            portMapJson: JSON.stringify({
              clk: 'sck',
              rst: 'cs_n',
              sw0: 'mosi',
              blink: 'miso',
            }),
          },
        },
        { id: 'prb_cs', type: 'logic_probe', label: 'SPI_CS', x: 280, y: 100, rotation: 0, props: { vdd: 5.0 } },
        { id: 'prb_sck', type: 'logic_probe', label: 'SPI_SCK', x: 240, y: 380, rotation: 0, props: { vdd: 5.0 } },
        { id: 'prb_mosi', type: 'logic_probe', label: 'SPI_MOSI', x: 260, y: 40, rotation: 0, props: { vdd: 5.0 } },
        { id: 'prb_miso', type: 'logic_probe', label: 'SPI_MISO', x: 340, y: 360, rotation: 0, props: { vdd: 5.0 } },
        { id: 'ra', type: 'resistor', label: 'Ra', x: 540, y: 200, rotation: 0, props: { resistance: 150 } },
        { id: 'rb', type: 'resistor', label: 'Rb', x: 540, y: 220, rotation: 0, props: { resistance: 150 } },
        { id: 'rc', type: 'resistor', label: 'Rc', x: 540, y: 240, rotation: 0, props: { resistance: 150 } },
        { id: 'rd', type: 'resistor', label: 'Rd', x: 540, y: 260, rotation: 0, props: { resistance: 150 } },
        { id: 're', type: 'resistor', label: 'Re', x: 540, y: 280, rotation: 0, props: { resistance: 150 } },
        { id: 'rg', type: 'resistor', label: 'Rg', x: 540, y: 320, rotation: 0, props: { resistance: 150 } },
        { id: 'rf', type: 'resistor', label: 'Rf', x: 540, y: 340, rotation: 0, props: { resistance: 150 } },
        { id: 'seg1', type: 'seven_seg', label: 'SPI HEX', x: 680, y: 260, rotation: 0, props: { color: 'emerald' } },
        { id: 'gnd_seg', type: 'ground', label: 'GND', x: 680, y: 360, rotation: 0, props: {} },
      ],
      wires: [
        { id: 'w_sck', points: [{ x: 180, y: 280 }, { x: 260, y: 280 }, { x: 260, y: 120 }, { x: 320, y: 120 }] },
        { id: 'w_cs', points: [{ x: 180, y: 220 }, { x: 240, y: 220 }, { x: 240, y: 140 }, { x: 320, y: 140 }] },
        { id: 'w_mosi', points: [{ x: 180, y: 240 }, { x: 220, y: 240 }, { x: 220, y: 180 }, { x: 320, y: 180 }] },
        { id: 'w_miso', points: [{ x: 320, y: 260 }, { x: 180, y: 260 }] },
        { id: 'wt_cs', points: [{ x: 240, y: 140 }, { x: 240, y: 100 }] },
        { id: 'wt_sck', points: [{ x: 200, y: 280 }, { x: 200, y: 380 }] },
        { id: 'wt_mosi', points: [{ x: 220, y: 180 }, { x: 220, y: 40 }] },
        { id: 'wt_miso', points: [{ x: 300, y: 260 }, { x: 300, y: 360 }] },
        { id: 'ws0a', points: [{ x: 480, y: 200 }, { x: 500, y: 200 }] },
        { id: 'ws0b', points: [{ x: 580, y: 200 }, { x: 620, y: 200 }] },
        { id: 'ws1a', points: [{ x: 480, y: 220 }, { x: 500, y: 220 }] },
        { id: 'ws1b', points: [{ x: 580, y: 220 }, { x: 620, y: 220 }] },
        { id: 'ws2a', points: [{ x: 480, y: 240 }, { x: 500, y: 240 }] },
        { id: 'ws2b', points: [{ x: 580, y: 240 }, { x: 620, y: 240 }] },
        { id: 'ws3a', points: [{ x: 480, y: 260 }, { x: 500, y: 260 }] },
        { id: 'ws3b', points: [{ x: 580, y: 260 }, { x: 620, y: 260 }] },
        { id: 'ws4a', points: [{ x: 480, y: 280 }, { x: 500, y: 280 }] },
        { id: 'ws4b', points: [{ x: 580, y: 280 }, { x: 620, y: 280 }] },
        { id: 'ws6a', points: [{ x: 440, y: 300 }, { x: 440, y: 320 }, { x: 500, y: 320 }] },
        { id: 'ws6b', points: [{ x: 580, y: 320 }, { x: 620, y: 320 }] },
        { id: 'ws5a', points: [{ x: 400, y: 300 }, { x: 400, y: 340 }, { x: 500, y: 340 }] },
        { id: 'ws5b', points: [{ x: 580, y: 340 }, { x: 600, y: 340 }, { x: 600, y: 300 }, { x: 620, y: 300 }] },
      ],
      probes: [
        { id: 'ch1', label: 'SPI CS', color: DEFAULT_PROBE_COLORS[0], targetKey: 'mcu1:d10', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch2', label: 'SPI SCK', color: DEFAULT_PROBE_COLORS[1], targetKey: 'mcu1:d13', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch3', label: 'SPI MOSI', color: DEFAULT_PROBE_COLORS[2], targetKey: 'mcu1:d11', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch4', label: 'SPI MISO', color: DEFAULT_PROBE_COLORS[3], targetKey: 'mcu1:d12', enabled: true, vDiv: 2, offset: 0 },
      ],
    },
  },

  {
    id: 'opamp-oscillator-demo',
    name: 'Analog RC & Op-Amp Sine Amp',
    badge: 'MNA ANALOG',
    description:
      '60Hz AC Sine generator driving a 2-stage RC phase-shift conditioning network and 5.7x non-inverting Op-Amp amplifier solved in live MNA.',
    recommendedSpeed: 1.0,
    preferredInstrumentTab: 'oscilloscope',
    document: {
      version: 1,
      name: 'Analog RC Phase-Shift & Op-Amp Amplifier',
      components: [
        {
          id: 'gen1',
          type: 'func_gen',
          label: 'V_SINE',
          x: 40,
          y: 140,
          rotation: 0,
          props: { waveform: 'sine', amplitude: 2.0, frequency: 60, offset: 0.0, duty: 0.5 },
        },
        { id: 'gnd_gen', type: 'ground', label: 'GND', x: 40, y: 200, rotation: 0, props: {} },
        { id: 'r1', type: 'resistor', label: 'R1', x: 120, y: 100, rotation: 0, props: { resistance: 2200, maxPower: 0.5 } },
        { id: 'c1', type: 'capacitor', label: 'C1', x: 180, y: 140, rotation: 90, props: { capacitance: 1e-6 } },
        { id: 'gnd_c1', type: 'ground', label: 'GND', x: 180, y: 200, rotation: 0, props: {} },
        { id: 'r2', type: 'resistor', label: 'R2', x: 240, y: 100, rotation: 0, props: { resistance: 2200, maxPower: 0.5 } },
        { id: 'c2', type: 'capacitor', label: 'C2', x: 300, y: 140, rotation: 90, props: { capacitance: 1e-6 } },
        { id: 'gnd_c2', type: 'ground', label: 'GND', x: 300, y: 200, rotation: 0, props: {} },
        { id: 'op1', type: 'opamp', label: 'OP1', x: 420, y: 120, rotation: 0, props: { gain: 100000, railV: 12 } },
        { id: 'rg', type: 'resistor', label: 'Rg', x: 340, y: 220, rotation: 0, props: { resistance: 1000, maxPower: 0.5 } },
        { id: 'gnd_rg', type: 'ground', label: 'GND', x: 280, y: 240, rotation: 0, props: {} },
        { id: 'rf', type: 'resistor', label: 'Rf', x: 440, y: 220, rotation: 0, props: { resistance: 4700, maxPower: 0.5 } },
        { id: 'r_load', type: 'resistor', label: 'R_LOAD', x: 540, y: 160, rotation: 90, props: { resistance: 2200, maxPower: 0.5 } },
        { id: 'gnd_load', type: 'ground', label: 'GND', x: 540, y: 220, rotation: 0, props: {} },
      ],
      wires: [
        { id: 'w_gen_r1', points: [{ x: 40, y: 100 }, { x: 80, y: 100 }] },
        { id: 'w_r1_c1', points: [{ x: 160, y: 100 }, { x: 180, y: 100 }] },
        { id: 'w_c1_r2', points: [{ x: 180, y: 100 }, { x: 200, y: 100 }] },
        { id: 'w_r2_c2', points: [{ x: 280, y: 100 }, { x: 300, y: 100 }] },
        { id: 'w_rc_op', points: [{ x: 300, y: 100 }, { x: 380, y: 100 }] },
        { id: 'w_rg_gnd', points: [{ x: 280, y: 220 }, { x: 300, y: 220 }] },
        { id: 'w_fb_node', points: [{ x: 380, y: 140 }, { x: 380, y: 220 }, { x: 400, y: 220 }] },
        { id: 'w_op_fb', points: [{ x: 460, y: 120 }, { x: 480, y: 120 }, { x: 480, y: 220 }] },
        { id: 'w_out_load', points: [{ x: 480, y: 120 }, { x: 540, y: 120 }] },
      ],
      probes: [
        { id: 'ch1', label: 'Sine Input', color: DEFAULT_PROBE_COLORS[0], targetKey: 'gen1:pos', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch2', label: 'RC Stage 1', color: DEFAULT_PROBE_COLORS[1], targetKey: 'c1:a', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch3', label: 'RC Phase Node', color: DEFAULT_PROBE_COLORS[2], targetKey: 'c2:a', enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch4', label: 'Op-Amp Out (5.7x)', color: DEFAULT_PROBE_COLORS[3], targetKey: 'op1:out', enabled: true, vDiv: 2, offset: 0 },
      ],
    },
  },
  // Real I2C / SPI / 1-Wire target labs (engine/protocol), wired by the deterministic auto-router
  ...PROTOCOL_SENSOR_PRESETS,
  ...LANGUAGE_DEMO_PRESETS,
];

export interface FeaturedDemoEntry {
  id: string;
  title: string;
  badge: string;
  summary: string;
  instrumentLabel: 'Oscilloscope' | 'Logic Analyzer';
}

export const FEATURED_DEMOS: FeaturedDemoEntry[] = [
  {
    id: 'avr-led-pwm-demo',
    title: 'Arduino/AVR Blinking LED & PWM Motor',
    badge: 'ATmega328P · avr8js',
    summary:
      'Executes real compiled ATmega328P machine code toggling D13 and breathing hardware PWM on D9 into an RC envelope filter & MOSFET motor load.',
    instrumentLabel: 'Oscilloscope',
  },
  {
    id: 'fpga-verilog-counter',
    title: 'FPGA Verilog Binary Counter -> 7-Segment',
    badge: 'iCE40 Verilog RTL',
    summary:
      'Synthesizes a live Verilog RTL counter and 7-segment LUT decoder into mixed-signal CMOS pin drivers illuminating a common-cathode display.',
    instrumentLabel: 'Oscilloscope',
  },
  {
    id: 'mcu-fpga-spi-demo',
    title: 'MCU-to-FPGA SPI Bus + Protocol Analyzer',
    badge: 'RV32 <-> FPGA SPI',
    summary:
      'WASM RISC-V SPI master exchanges live full-duplex bytes (0x37+ <-> 0xA5) with an FPGA SPI slave peripheral decoded on the Protocol Logic Analyzer.',
    instrumentLabel: 'Logic Analyzer',
  },
  {
    id: 'i2c-sensor-lab',
    title: 'I2C Sensor Lab: BMP280 · DS3231 · MPU6050 · EEPROM · BH1750',
    badge: 'Real I2C targets',
    summary:
      'Firmware bit-bangs open-drain I2C to five genuine register-level devices (calibration maths, BCD clock, sample registers, page EEPROM with ACK polling) and prints the results on the UART.',
    instrumentLabel: 'Logic Analyzer',
  },
  {
    id: 'opamp-oscillator-demo',
    title: 'Analog RC Filter & Op-Amp Amplifier',
    badge: 'MNA Analog AC',
    summary:
      '60Hz sine source cascading through a 2-stage RC phase-shift network and a 5.7x non-inverting Op-Amp amplifier showing multi-channel sinusoidal waves.',
    instrumentLabel: 'Oscilloscope',
  },
  {
    id: 'micropython-blink',
    title: 'MicroPython Blink',
    badge: 'MicroPython',
    summary:
      'A MicroPython program blinks an LED and prints a running count to the serial monitor.',
    instrumentLabel: 'Oscilloscope',
  },
  {
    id: 'wire-lcd-hello',
    title: 'I2C LCD with Wire',
    badge: 'Wire · LCD',
    summary:
      'An Arduino sketch writes text and a counter to a 16x2 LCD over I2C.',
    instrumentLabel: 'Logic Analyzer',
  },
  {
    id: 'serial-input-led',
    title: 'Serial Input LED Switch',
    badge: 'Serial input',
    summary:
      'Type 1 or 0 in the serial monitor to switch an LED and read the reply.',
    instrumentLabel: 'Oscilloscope',
  },
  {
    id: 'python-class-blink',
    title: 'Python Class Blinkers',
    badge: 'Python class',
    summary:
      'Two objects of one class blink two LEDs at different rates.',
    instrumentLabel: 'Oscilloscope',
  },
  {
    id: 'water-level-alarm',
    title: 'Water Level Alarm',
    badge: 'Sensor module',
    summary:
      'An Arduino reads a water sensor and lights an alarm LED.',
    instrumentLabel: 'Oscilloscope',
  },
  {
    id: 'fpga-display-ticks',
    title: 'FPGA $display Ticker',
    badge: 'Verilog',
    summary:
      'Verilog blinks an LED and prints each tick with $display.',
    instrumentLabel: 'Oscilloscope',
  },
  {
    id: 'cd4060-blinker',
    title: 'CD4060 Oscillator Blinker',
    badge: 'CD4060',
    summary:
      'One counter chip blinks two LEDs from its own oscillator.',
    instrumentLabel: 'Oscilloscope',
  },
];
