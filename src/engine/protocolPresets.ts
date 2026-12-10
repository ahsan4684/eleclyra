import { routeNets, stackComponents, type NetSpec } from './autoWire.ts';
import type { PresetDefinition } from './presets.ts';
import type { CircuitDocument, PlacedComponent, ProbeChannel } from './types.ts';

/**
 * Presets that exercise the real bus-protocol targets in `engine/protocol/` with firmware that bit-bangs the
 * buses exactly the way an Arduino sketch would: no part is told what the firmware wants, every value travels
 * as I2C / SPI / 1-Wire bits through the MNA nets.
 */

// ===================================================================================================
// I2C SENSOR LAB
// ===================================================================================================
/** Software I2C master shared by the I2C labs: open-drain, ~16 kHz, SCL = D2, SDA = D3 (needs external pull-ups) */
export const I2C_BITBANG_C = `#define SCL 2
#define SDA 3

int buf[16];

void hd() { delayMicroseconds(30); }
void sclLo() { digitalWrite(SCL, 0); pinMode(SCL, OUTPUT); }
void sclHi() { pinMode(SCL, INPUT); }
void sdaLo() { digitalWrite(SDA, 0); pinMode(SDA, OUTPUT); }
void sdaHi() { pinMode(SDA, INPUT); }

void i2cStart() { sdaHi(); sclHi(); hd(); sdaLo(); hd(); sclLo(); hd(); }
void i2cStop() { sdaLo(); hd(); sclHi(); hd(); sdaHi(); hd(); }

int i2cWrite(int b) {
  for (int i = 7; i >= 0; i--) {
    if ((b >> i) & 1) sdaHi(); else sdaLo();
    hd(); sclHi(); hd(); sclLo(); hd();
  }
  sdaHi(); hd(); sclHi(); hd();
  int ack = 1 - digitalRead(SDA);
  sclLo(); hd();
  return ack;
}

int i2cRead(int ack) {
  int v = 0;
  sdaHi();
  for (int i = 0; i < 8; i++) {
    hd(); sclHi(); hd();
    v = (v << 1) | digitalRead(SDA);
    sclLo(); hd();
  }
  if (ack) sdaLo(); else sdaHi();
  hd(); sclHi(); hd(); sclLo(); hd();
  sdaHi();
  return v;
}

int wrReg(int addr, int reg, int val) {
  i2cStart();
  int ok = i2cWrite(addr << 1);
  if (ok) { i2cWrite(reg); i2cWrite(val); }
  i2cStop();
  return ok;
}

int rdRegs(int addr, int reg, int n) {
  i2cStart();
  if (!i2cWrite(addr << 1)) { i2cStop(); return 0; }
  i2cWrite(reg);
  i2cStart();
  i2cWrite((addr << 1) | 1);
  for (int i = 0; i < n; i++) buf[i] = i2cRead(i < n - 1);
  i2cStop();
  return 1;
}

int s16(int lo, int hi) {
  int v = (hi << 8) | lo;
  if (v > 32767) v = v - 65536;
  return v;
}

`;

export const I2C_LAB_C_CODE = `// I2C Sensor Lab - software I2C master (open-drain, ~16 kHz) reading real register files
// SCL = D2, SDA = D3, 4.7k pull-ups to 3.3V. Devices: BMP280 0x76, DS3231 0x68, MPU6050 0x69,
// AT24C256 0x50, BH1750 0x23. Results are printed on the UART console.
${I2C_BITBANG_C}
int bcd(int b) { return (b >> 4) * 10 + (b & 15); }

void printTemp(int centi) {
  if (centi < 0) { Serial.print("-"); centi = 0 - centi; }
  Serial.print(centi / 100);
  Serial.print(".");
  if (centi % 100 < 10) Serial.print("0");
  Serial.print(centi % 100);
}

void bmp280() {
  if (!rdRegs(0x76, 0x88, 6)) { Serial.println("BMP280 NACK"); return; }
  int t1 = (buf[1] << 8) | buf[0];
  int t2 = s16(buf[2], buf[3]);
  int t3 = s16(buf[4], buf[5]);
  wrReg(0x76, 0xF4, 0x25); // osrs_t x1, osrs_p x1, forced mode
  delay(10);
  rdRegs(0x76, 0xFA, 3);
  int adc = (buf[0] << 12) | (buf[1] << 4) | (buf[2] >> 4);
  int v1 = (((adc >> 3) - (t1 << 1)) * t2) >> 11;
  int d = (adc >> 4) - t1;
  int v2 = (((d * d) >> 12) * t3) >> 14;
  int tf = v1 + v2;
  int centi = (tf * 5 + 128) >> 8;
  Serial.print("BMP280 T="); printTemp(centi); Serial.println(" C");
}

void ds3231() {
  if (!rdRegs(0x68, 0x00, 7)) { Serial.println("DS3231 NACK"); return; }
  Serial.print("DS3231 time=");
  Serial.print(bcd(buf[2])); Serial.print(":");
  Serial.print(bcd(buf[1])); Serial.print(":");
  Serial.println(bcd(buf[0]));
}

void mpu6050() {
  wrReg(0x69, 0x6B, 0x00); // clear SLEEP
  delay(5);
  if (!rdRegs(0x69, 0x3B, 6)) { Serial.println("MPU6050 NACK"); return; }
  Serial.print("MPU6050 acc raw x="); Serial.print(s16(buf[1], buf[0]));
  Serial.print(" y="); Serial.print(s16(buf[3], buf[2]));
  Serial.print(" z="); Serial.println(s16(buf[5], buf[4]));
}

void eeprom() {
  // read the boot counter at 0x0000, increment it, write it back, ACK-poll the write cycle
  i2cStart(); i2cWrite(0x50 << 1); i2cWrite(0); i2cWrite(0);
  i2cStart(); i2cWrite((0x50 << 1) | 1);
  int n = i2cRead(0);
  i2cStop();
  if (n == 255) n = 0;
  n = n + 1;
  i2cStart(); i2cWrite(0x50 << 1); i2cWrite(0); i2cWrite(0); i2cWrite(n); i2cStop();
  int polls = 0;
  while (polls < 100) {
    i2cStart();
    int ok = i2cWrite(0x50 << 1);
    i2cStop();
    if (ok) break;
    polls = polls + 1;
  }
  Serial.print("AT24C256 boot count="); Serial.print(n);
  Serial.print(" (ACK polls="); Serial.print(polls); Serial.println(")");
}

void bh1750() {
  wrReg(0x23, 0x01, 0x10); // power on, continuous high-resolution mode
  delay(180); // first conversion takes up to 180 ms; reading earlier returns 0 like real silicon
  i2cStart();
  i2cWrite((0x23 << 1) | 1);
  int hi = i2cRead(1);
  int lo = i2cRead(0);
  i2cStop();
  int raw = (hi << 8) | lo;
  Serial.print("BH1750 lux="); Serial.println((raw * 10) / 12);
}

void setup() {
  Serial.begin(115200);
  sclHi(); sdaHi();
  Serial.println("I2C sensor lab ready");
}

void loop() {
  bmp280();
  ds3231();
  mpu6050();
  eeprom();
  bh1750();
  delay(100);
}
`;

// ===================================================================================================
// 1-WIRE + SPI LAB
// ===================================================================================================
export const ONEWIRE_SPI_LAB_C_CODE = `// 1-Wire + SPI Lab - DS18B20 on D4, MAX6675 (CS D10) and MCP3008 (CS D9) sharing SCK D13 / MISO D12 / MOSI D11
// The DS18B20 "Protocol Time Stretch" is x10, so every 1-Wire slot below is 10x the datasheet value.
#define OW 4
#define CS_TC 10
#define CS_ADC 9
#define MOSI 11
#define MISO 12
#define SCK 13

void owLow() { digitalWrite(OW, 0); pinMode(OW, OUTPUT); }
void owRel() { pinMode(OW, INPUT); }

int owReset() {
  owLow(); delayMicroseconds(4800);
  owRel(); delayMicroseconds(700);
  int presence = 1 - digitalRead(OW);
  delayMicroseconds(4100);
  return presence;
}

void owWriteBit(int b) {
  owLow();
  if (b) { delayMicroseconds(60); owRel(); delayMicroseconds(640); }
  else { delayMicroseconds(600); owRel(); delayMicroseconds(100); }
}

int owReadBit() {
  owLow(); delayMicroseconds(60); owRel(); delayMicroseconds(90);
  int v = digitalRead(OW);
  delayMicroseconds(550);
  return v;
}

void owWrite(int b) { for (int i = 0; i < 8; i++) owWriteBit((b >> i) & 1); }

int owRead() {
  int v = 0;
  for (int i = 0; i < 8; i++) v = v | (owReadBit() << i);
  return v;
}

int crc8(int crc, int b) {
  for (int i = 0; i < 8; i++) {
    int mix = (crc ^ b) & 1;
    crc = crc >> 1;
    if (mix) crc = crc ^ 140;
    b = b >> 1;
  }
  return crc;
}

int scratch[9];

void printCenti(int centi) {
  if (centi < 0) { Serial.print("-"); centi = 0 - centi; }
  Serial.print(centi / 100); Serial.print(".");
  if (centi % 100 < 10) Serial.print("0");
  Serial.print(centi % 100);
}

void ds18b20() {
  if (!owReset()) { Serial.println("DS18B20 no presence"); return; }
  owWrite(0xCC); owWrite(0x4E); owWrite(0x4B); owWrite(0x46); owWrite(0x1F); // 9-bit resolution
  owReset(); owWrite(0xCC); owWrite(0x44);
  delay(110); // 9-bit conversion takes 93.75 ms
  owReset(); owWrite(0xCC); owWrite(0xBE);
  int crc = 0;
  for (int i = 0; i < 9; i++) { scratch[i] = owRead(); crc = crc8(crc, scratch[i]); }
  owReset();
  int raw = (scratch[1] << 8) | scratch[0];
  if (raw > 32767) raw = raw - 65536;
  Serial.print("DS18B20 T="); printCenti((raw * 100) >> 4);
  if (crc == 0) Serial.println(" C (CRC ok)"); else Serial.println(" C (CRC FAIL)");
}

void spiPause() { delayMicroseconds(30); }

int spiBit(int bit) {
  digitalWrite(MOSI, bit); spiPause();
  digitalWrite(SCK, 1); spiPause();
  int rx = digitalRead(MISO);
  digitalWrite(SCK, 0); spiPause();
  return rx;
}

void max6675() {
  digitalWrite(CS_TC, 0); spiPause();
  int raw = 0;
  for (int i = 0; i < 16; i++) raw = (raw << 1) | spiBit(0);
  digitalWrite(CS_TC, 1); spiPause();
  Serial.print("MAX6675 T=");
  if (raw & 4) Serial.println("open thermocouple");
  else { printCenti(((raw >> 3) & 4095) * 25); Serial.println(" C"); }
}

int mcp3008(int ch) {
  digitalWrite(CS_ADC, 0); spiPause();
  spiBit(1); spiBit(1);
  spiBit((ch >> 2) & 1); spiBit((ch >> 1) & 1); spiBit(ch & 1);
  spiBit(0); // sample-and-hold clock
  spiBit(0); // null bit
  int v = 0;
  for (int i = 0; i < 10; i++) v = (v << 1) | spiBit(0);
  digitalWrite(CS_ADC, 1); spiPause();
  return v;
}

void setup() {
  Serial.begin(115200);
  pinMode(CS_TC, OUTPUT); pinMode(CS_ADC, OUTPUT);
  pinMode(MOSI, OUTPUT); pinMode(SCK, OUTPUT); pinMode(MISO, INPUT);
  digitalWrite(CS_TC, 1); digitalWrite(CS_ADC, 1); digitalWrite(SCK, 0);
  owRel();
  Serial.println("1-Wire + SPI lab ready");
}

void loop() {
  ds18b20();
  max6675();
  Serial.print("MCP3008 CH0="); Serial.println(mcp3008(0));
  delay(50);
}
`;

// ===================================================================================================
// I2C CONVERTER LAB (DAC -> ADC analog loopback + I/O expander LED)
// ===================================================================================================
export const I2C_CONVERTER_LAB_C_CODE = `// I2C Converter Lab - an MCP4725 DAC feeds an ADS1115 ADC through the analog solver, and a PCF8574
// I/O expander sinks an LED. DAC 0x60, ADS1115 0x48 (A0 = DAC output), PCF8574 0x20.
${I2C_BITBANG_C}
void dacWrite(int code) {
  // fast-mode write: 0 0 PD1 PD0 D11..D8, then D7..D0
  wrReg(0x60, (code >> 8) & 15, code & 255);
}

int adsRead() {
  // single-shot, AIN0 vs GND, +/-4.096 V, 128 SPS
  i2cStart();
  i2cWrite(0x48 << 1); i2cWrite(0x01); i2cWrite(0xC3); i2cWrite(0x83);
  i2cStop();
  delay(12);
  rdRegs(0x48, 0x00, 2);
  return s16(buf[1], buf[0]);
}

int pcfWrite(int v) {
  i2cStart();
  int ok = i2cWrite(0x20 << 1);
  if (ok) i2cWrite(v);
  i2cStop();
  return ok;
}

int pcfRead() {
  i2cStart();
  i2cWrite((0x20 << 1) | 1);
  int v = i2cRead(0);
  i2cStop();
  return v;
}

void step(int code, int port) {
  dacWrite(code);
  delay(2);
  int raw = adsRead();
  pcfWrite(port);
  Serial.print("DAC="); Serial.print(code);
  Serial.print(" ADC_mV="); Serial.print(raw / 8);
  Serial.print(" PCF="); Serial.println(pcfRead());
}

void setup() {
  Serial.begin(115200);
  sclHi(); sdaHi();
  Serial.println("I2C converter lab ready");
}

void loop() {
  step(1024, 254); // 0.825 V, P0 low (LED on)
  step(2048, 255); // 1.650 V, port released (LED off)
  step(3072, 253); // 2.475 V, P1 low
  delay(50);
}
`;

// ===================================================================================================
// Builders
// ===================================================================================================
const PROBE_COLORS = ['#00f0ff', '#f43f5e', '#10b981', '#f59e0b'] as const;

function probes(targets: Array<[string, string]>): ProbeChannel[] {
  return PROBE_COLORS.map((color, i) => {
    const t = targets[i];
    return {
      id: `ch${i + 1}`,
      label: t ? t[0] : `CH${i + 1}`,
      color,
      targetKey: t ? t[1] : null,
      enabled: Boolean(t),
      vDiv: 2,
      offset: 0,
    };
  });
}

function part(id: string, type: PlacedComponent['type'], label: string, props: PlacedComponent['props']): PlacedComponent {
  return { id, type, label, x: 0, y: 0, rotation: 0, props };
}

function buildDoc(name: string, components: PlacedComponent[], nets: NetSpec[], probeList: ProbeChannel[]): CircuitDocument {
  stackComponents(components, 400, 60, 120, undefined, nets.length);
  return { version: 1, name, components, wires: routeNets(components, nets), probes: probeList };
}

export interface ProtocolLab {
  components: PlacedComponent[];
  nets: NetSpec[];
  probes: ProbeChannel[];
}

export function i2cLabParts(code = I2C_LAB_C_CODE): ProtocolLab {
  const dev = (id: string, label: string, deviceId: string, extra: PlacedComponent['props'] = {}) =>
    part(id, 'comparator', label, { deviceId, vdd: 3.3, onboardPullup: false, ...extra });
  const components: PlacedComponent[] = [
    part('mcu1', 'mcu_rv32', 'U1', { code, mode: 'c', clockHz: 1_000_000, simStepUs: 10 }),
    part('v33', 'dc_source', '3V3', { voltage: 3.3 }),
    part('gnd1', 'ground', 'GND', {}),
    part('r_scl', 'resistor', 'R_SCL', { resistance: 4700 }),
    part('r_sda', 'resistor', 'R_SDA', { resistance: 4700 }),
    dev('bmp', 'BMP280', 'bmp280', { tempC: 23.5, pressureHPa: 1008.5 }),
    dev('rtc', 'DS3231', 'ds3231', { tempC: 24 }),
    dev('imu', 'MPU6050', 'mpu6050', { accelX: 0.25, accelY: -0.5, accelZ: 0.8 }),
    dev('eep', 'AT24C256', 'at24c256'),
    dev('lux', 'BH1750', 'bh1750', { lux: 340 }),
  ];
  const sup = (id: string, pin = 'vcc') => [id, pin] as const;
  const nets: NetSpec[] = [
    {
      name: '3V3',
      pins: [sup('v33', 'pos'), ['r_scl', 'a'], ['r_sda', 'a'], sup('bmp'), sup('rtc'), sup('imu'), ['imu', 'ad0'], sup('eep'), sup('lux')],
    },
    {
      name: 'GND',
      pins: [
        ['gnd1', 'gnd'],
        ['v33', 'neg'],
        ['mcu1', 'gnd'],
        ['bmp', 'gnd'],
        ['bmp', 'sdo'],
        ['rtc', 'gnd'],
        ['imu', 'gnd'],
        ['eep', 'gnd'],
        ['eep', 'a0'],
        ['eep', 'a1'],
        ['eep', 'a2'],
        ['eep', 'wp'],
        ['lux', 'gnd'],
        ['lux', 'addr'],
      ],
    },
    { name: 'SCL', pins: [['mcu1', 'd2'], ['r_scl', 'b'], ['bmp', 'scl'], ['rtc', 'scl'], ['imu', 'scl'], ['eep', 'scl'], ['lux', 'scl']] },
    { name: 'SDA', pins: [['mcu1', 'd3'], ['r_sda', 'b'], ['bmp', 'sda'], ['rtc', 'sda'], ['imu', 'sda'], ['eep', 'sda'], ['lux', 'sda']] },
  ];
  return {
    components,
    nets,
    probes: probes([
      ['I2C SCL (D2)', 'mcu1:d2'],
      ['I2C SDA (D3)', 'mcu1:d3'],
    ]),
  };
}

export function i2cConverterLabParts(code = I2C_CONVERTER_LAB_C_CODE): ProtocolLab {
  const dev = (id: string, label: string, deviceId: string, extra: PlacedComponent['props'] = {}) =>
    part(id, 'comparator', label, { deviceId, vdd: 3.3, onboardPullup: false, ...extra });
  const components: PlacedComponent[] = [
    part('mcu1', 'mcu_rv32', 'U1', { code, mode: 'c', clockHz: 1_000_000, simStepUs: 10 }),
    part('v33', 'dc_source', '3V3', { voltage: 3.3 }),
    part('gnd1', 'ground', 'GND', {}),
    part('r_scl', 'resistor', 'R_SCL', { resistance: 4700 }),
    part('r_sda', 'resistor', 'R_SDA', { resistance: 4700 }),
    dev('dac', 'MCP4725', 'mcp4725'),
    part('r_load', 'resistor', 'R_LOAD', { resistance: 10000 }),
    dev('adc', 'ADS1115', 'ads1115'),
    dev('pcf', 'PCF8574', 'pcf8574'),
    part('r_led', 'resistor', 'R_LED', { resistance: 330 }),
    part('led1', 'led', 'P0 LED', { color: 'green', maxCurrentMa: 35 }),
  ];
  const nets: NetSpec[] = [
    {
      name: '3V3',
      pins: [['v33', 'pos'], ['r_scl', 'a'], ['r_sda', 'a'], ['dac', 'vdd'], ['adc', 'vdd'], ['pcf', 'vcc'], ['r_led', 'a']],
    },
    {
      name: 'GND',
      pins: [
        ['gnd1', 'gnd'],
        ['v33', 'neg'],
        ['mcu1', 'gnd'],
        ['dac', 'gnd'],
        ['dac', 'a0'],
        ['r_load', 'b'],
        ['adc', 'gnd'],
        ['adc', 'addr'],
        ['adc', 'a1'],
        ['adc', 'a2'],
        ['adc', 'a3'],
        ['pcf', 'gnd'],
        ['pcf', 'a0'],
        ['pcf', 'a1'],
        ['pcf', 'a2'],
      ],
    },
    { name: 'SCL', pins: [['mcu1', 'd2'], ['r_scl', 'b'], ['dac', 'scl'], ['adc', 'scl'], ['pcf', 'scl']] },
    { name: 'SDA', pins: [['mcu1', 'd3'], ['r_sda', 'b'], ['dac', 'sda'], ['adc', 'sda'], ['pcf', 'sda']] },
    { name: 'DACOUT', pins: [['dac', 'out'], ['r_load', 'a'], ['adc', 'a0']] },
    { name: 'LEDA', pins: [['r_led', 'b'], ['led1', 'a']] },
    { name: 'P0', pins: [['led1', 'k'], ['pcf', 'p0']] },
  ];
  return {
    components,
    nets,
    probes: probes([
      ['I2C SCL (D2)', 'mcu1:d2'],
      ['I2C SDA (D3)', 'mcu1:d3'],
      ['DAC VOUT', 'dac:out'],
      ['PCF8574 P0', 'pcf:p0'],
    ]),
  };
}

export function oneWireSpiLabParts(code = ONEWIRE_SPI_LAB_C_CODE): ProtocolLab {
  const components: PlacedComponent[] = [
    part('mcu1', 'mcu_rv32', 'U1', { code, mode: 'c', clockHz: 1_000_000, simStepUs: 10 }),
    part('v33', 'dc_source', '3V3', { voltage: 3.3 }),
    part('gnd1', 'ground', 'GND', {}),
    part('r_dq', 'resistor', 'R_DQ', { resistance: 4700 }),
    part('pot', 'potentiometer', 'CH0 POT', { resistance: 10000, wiper: 0.5 }),
    part('ds', 'comparator', 'DS18B20', { deviceId: 'ds18b20', tempC: 21.5, vdd: 3.3, onboardPullup: false, timeScale: 10 }),
    part('tc', 'comparator', 'MAX6675', { deviceId: 'max6675', tempC: 312.25, vdd: 3.3 }),
    part('adc', 'comparator', 'MCP3008', { deviceId: 'mcp3008', vdd: 3.3 }),
  ];
  const nets: NetSpec[] = [
    {
      name: '3V3',
      pins: [['v33', 'pos'], ['r_dq', 'a'], ['pot', 'a'], ['ds', 'vdd'], ['tc', 'vcc'], ['adc', 'vdd'], ['adc', 'vref']],
    },
    {
      name: 'GND',
      pins: [['gnd1', 'gnd'], ['v33', 'neg'], ['mcu1', 'gnd'], ['pot', 'b'], ['ds', 'gnd'], ['tc', 'gnd'], ['adc', 'gnd']],
    },
    { name: 'DQ', pins: [['mcu1', 'd4'], ['r_dq', 'b'], ['ds', 'dq']] },
    { name: 'SCK', pins: [['mcu1', 'd13'], ['tc', 'sck'], ['adc', 'clk']] },
    { name: 'MISO', pins: [['mcu1', 'd12'], ['tc', 'so'], ['adc', 'dout']] },
    { name: 'MOSI', pins: [['mcu1', 'd11'], ['adc', 'din']] },
    { name: 'CS_TC', pins: [['mcu1', 'd10'], ['tc', 'cs']] },
    { name: 'CS_ADC', pins: [['mcu1', 'd9'], ['adc', 'cs']] },
    { name: 'CH0', pins: [['pot', 'w'], ['adc', 'ch0']] },
  ];
  return {
    components,
    nets,
    probes: probes([
      ['1-Wire DQ (D4)', 'mcu1:d4'],
      ['SPI SCK (D13)', 'mcu1:d13'],
      ['SPI MISO (D12)', 'mcu1:d12'],
      ['MAX6675 CS (D10)', 'mcu1:d10'],
    ]),
  };
}

export function buildProtocolLab(name: string, lab: ProtocolLab): CircuitDocument {
  return buildDoc(name, lab.components, lab.nets, lab.probes);
}

export const PROTOCOL_SENSOR_PRESETS: PresetDefinition[] = [
  {
    id: 'i2c-sensor-lab',
    name: 'I2C Sensors: BMP280, RTC, IMU, EEPROM',
    badge: 'REAL I2C',
    description:
      'RV32 firmware bit-bangs open-drain I2C to five parts with genuine register files: BMP280 calibration + compensation maths, DS3231 BCD clock, MPU6050 sample registers, AT24C256 page EEPROM with ACK polling, BH1750 lux. Watch the UART console and the logic analyzer.',
    recommendedSpeed: 0.02,
    preferredInstrumentTab: 'analyzer',
    document: buildProtocolLab('I2C Sensor Lab', i2cLabParts()),
  },
  {
    id: 'i2c-converter-lab',
    name: 'DAC to ADC Loopback + I/O Expander',
    badge: 'MIXED I2C',
    description:
      'Firmware writes MCP4725 codes over I2C; the DAC drives a real analog node that an ADS1115 digitises back over I2C, while a PCF8574 quasi-bidirectional port sinks an LED. Digital bits become volts and volts become bits.',
    recommendedSpeed: 0.02,
    preferredInstrumentTab: 'split',
    document: buildProtocolLab('I2C DAC-ADC Loopback', i2cConverterLabParts()),
  },
  {
    id: 'onewire-spi-lab',
    name: 'DS18B20 + MAX6675 + MCP3008',
    badge: '1-WIRE/SPI',
    description:
      'Firmware talks 1-Wire to a DS18B20 (reset/presence, SKIP ROM, CONVERT T, CRC8-checked scratchpad) and SPI to a MAX6675 thermocouple and an MCP3008 ADC sampling a live potentiometer on a shared bus with tri-stated MISO.',
    recommendedSpeed: 0.02,
    preferredInstrumentTab: 'analyzer',
    document: buildProtocolLab('1-Wire + SPI Lab', oneWireSpiLabParts()),
  },
];
