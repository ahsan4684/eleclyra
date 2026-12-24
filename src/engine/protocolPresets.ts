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

// ---- Language demos: MicroPython, Wire + LiquidCrystal_I2C, serial input ----

export const PYTHON_BLINK_DEMO_PY = `from machine import Pin
import time

led = Pin(13, Pin.OUT)
count = 0

while True:
    led.value(1)
    time.sleep_ms(250)
    led.value(0)
    time.sleep_ms(250)
    count += 1
    print("blink", count)
`;

const LCD_HELLO_CODE = `#include <Wire.h>
#include <LiquidCrystal_I2C.h>

LiquidCrystal_I2C lcd(0x27, 16, 2);
int n = 0;

void setup() {
  Serial.begin(9600);
  lcd.init();
  lcd.backlight();
  lcd.setCursor(0, 0);
  lcd.print("Hello, Eleclyra");
  Serial.println("LCD ready");
}

void loop() {
  lcd.setCursor(0, 1);
  lcd.print(n);
  n = n + 1;
  delay(10);
}
`;

const SERIAL_ECHO_CODE = `// Type 1 or 0 in the serial monitor to switch the LED
void setup() {
  Serial.begin(9600);
  pinMode(13, OUTPUT);
  Serial.println("Send 1 or 0");
}

void loop() {
  if (Serial.available() > 0) {
    int c = Serial.read();
    if (c == '1') {
      digitalWrite(13, HIGH);
      Serial.println("LED on");
    }
    if (c == '0') {
      digitalWrite(13, LOW);
      Serial.println("LED off");
    }
  }
}
`;

function ledDemoParts(props: PlacedComponent['props']): ProtocolLab {
  return {
    components: [
      part('mcu1', 'mcu_rv32', 'U1', { clockHz: 1_000_000, ...props }),
      part('gnd1', 'ground', 'GND', {}),
      part('r1', 'resistor', 'R1', { resistance: 220 }),
      part('led1', 'led', 'D13 LED', { color: 'green', maxCurrentMa: 35 }),
    ],
    nets: [
      { name: 'D13', pins: [['mcu1', 'd13'], ['r1', 'a']] },
      { name: 'LED', pins: [['r1', 'b'], ['led1', 'a']] },
      { name: 'GND', pins: [['gnd1', 'gnd'], ['mcu1', 'gnd'], ['led1', 'k']] },
    ],
    probes: probes([['D13', 'mcu1:d13']]),
  };
}

/** compilePython(PYTHON_BLINK_DEMO_PY, 'rv32im').code, stored so the Python compiler stays out of the first download. A test keeps it current. */
export const PYTHON_BLINK_DEMO_C = "// Generated from MicroPython. Edit the Python source, not this file.\nint g_led;\nint g_count;\nvoid pyrt_fail(const char *what, int line) {\n  Serial.print(what);\n  Serial.println(line);\n  while (1) { }\n}\nint pyrt_add(int a, int b, int line) {\n  int c = a + b;\n  if (((a ^ c) & (b ^ c)) < 0) pyrt_fail(\"OverflowError on line \", line);\n  return c;\n}\nint pyrt_dir[96];\nint pyrt_out[96];\nvoid pyrt_pin_init(int p, int mode) {\n  pinMode(p, mode);\n  pyrt_dir[p] = mode == 1;\n  delayMicroseconds(200);\n}\nvoid pyrt_pin_set(int p, int v) {\n  pyrt_out[p] = v != 0;\n  digitalWrite(p, pyrt_out[p]);\n}\nint pyrt_pin_get(int p) {\n  if (pyrt_dir[p]) return pyrt_out[p];\n  return digitalRead(p);\n}\nvoid pyrt_sleep_ms(int ms) {\n  while (ms > 1000) {\n    delay(1000);\n    ms = ms - 1000;\n  }\n  delay(ms);\n}\nvoid setup() {\n  pyrt_pin_init(13, 1);\n  g_led = 13;\n  g_count = 0;\n  while (1) {\n    pyrt_pin_set(g_led, 1);\n    pyrt_sleep_ms(250);\n    pyrt_pin_set(g_led, 0);\n    pyrt_sleep_ms(250);\n    g_count = pyrt_add(g_count, 1, 12);\n    Serial.print(\"blink\");\n    Serial.print(\" \");\n    Serial.print(g_count);\n    Serial.print(\"\\n\");\n  }\n}\nvoid loop() {\n}\n";

function pythonDemoParts(): ProtocolLab {
  return ledDemoParts({ python: PYTHON_BLINK_DEMO_PY, code: PYTHON_BLINK_DEMO_C, mode: 'c' });
}

export const PYTHON_CLASS_DEMO_PY = `from machine import Pin
import time

class Blinker:
    def __init__(self, name, led):
        self.name = name
        self.led = led
        self.count = 0

    def toggle(self):
        self.led.value(not self.led.value())
        self.count += 1
        print(self.name, self.count)

fast = Blinker("fast", Pin(13, Pin.OUT))
slow = Blinker("slow", Pin(12, Pin.OUT))
ticks = 0

while True:
    fast.toggle()
    if ticks % 3 == 0:
        slow.toggle()
    ticks += 1
    time.sleep_ms(200)
`;

/** compilePython(PYTHON_CLASS_DEMO_PY, 'rv32im').code, stored like PYTHON_BLINK_DEMO_C */
export const PYTHON_CLASS_DEMO_C = "// Generated from MicroPython. Edit the Python source, not this file.\nint g_fast;\nint g_slow;\nint g_ticks;\nint nobj0;\nconst char *f0_name[16];\nint f0_led[16];\nint f0_count[16];\nvoid pyrt_fail(const char *what, int line) {\n  Serial.print(what);\n  Serial.println(line);\n  while (1) { }\n}\nint pyrt_add(int a, int b, int line) {\n  int c = a + b;\n  if (((a ^ c) & (b ^ c)) < 0) pyrt_fail(\"OverflowError on line \", line);\n  return c;\n}\nint pyrt_mod(int a, int b, int line) {\n  if (b == 0) pyrt_fail(\"ZeroDivisionError on line \", line);\n  if (b == -1) return 0;\n  int r = a % b;\n  if (r != 0 && (r < 0) != (b < 0)) r = r + b;\n  return r;\n}\nint pyrt_dir[96];\nint pyrt_out[96];\nvoid pyrt_pin_init(int p, int mode) {\n  pinMode(p, mode);\n  pyrt_dir[p] = mode == 1;\n  delayMicroseconds(200);\n}\nvoid pyrt_pin_set(int p, int v) {\n  pyrt_out[p] = v != 0;\n  digitalWrite(p, pyrt_out[p]);\n}\nint pyrt_pin_get(int p) {\n  if (pyrt_dir[p]) return pyrt_out[p];\n  return digitalRead(p);\n}\nvoid pyrt_sleep_ms(int ms) {\n  while (ms > 1000) {\n    delay(1000);\n    ms = ms - 1000;\n  }\n  delay(ms);\n}\nvoid um0___init__(int l0_self, const char *l0_name, int l0_led);\nvoid um0_toggle(int l1_self);\nvoid um0___init__(int l0_self, const char *l0_name, int l0_led) {\n  f0_name[l0_self] = l0_name;\n  f0_led[l0_self] = l0_led;\n  f0_count[l0_self] = 0;\n}\nvoid um0_toggle(int l1_self) {\n  const char *t2_;\n  pyrt_pin_set(f0_led[l1_self], (!pyrt_pin_get(f0_led[l1_self])));\n  f0_count[l1_self] = pyrt_add(f0_count[l1_self], 1, 12);\n  t2_ = f0_name[l1_self];\n  Serial.print(t2_);\n  Serial.print(\" \");\n  Serial.print(f0_count[l1_self]);\n  Serial.print(\"\\n\");\n}\nvoid setup() {\n  int t0_;\n  int t1_;\n  if (nobj0 >= 16) pyrt_fail(\"MemoryError: too many Blinker objects on line \", 15);\n  t0_ = nobj0;\n  nobj0 = nobj0 + 1;\n  pyrt_pin_init(13, 1);\n  um0___init__(t0_, \"fast\", 13);\n  g_fast = t0_;\n  if (nobj0 >= 16) pyrt_fail(\"MemoryError: too many Blinker objects on line \", 16);\n  t1_ = nobj0;\n  nobj0 = nobj0 + 1;\n  pyrt_pin_init(12, 1);\n  um0___init__(t1_, \"slow\", 12);\n  g_slow = t1_;\n  g_ticks = 0;\n  while (1) {\n    um0_toggle(g_fast);\n    if ((pyrt_mod(g_ticks, 3, 21) == 0)) {\n      um0_toggle(g_slow);\n    }\n    g_ticks = pyrt_add(g_ticks, 1, 23);\n    pyrt_sleep_ms(200);\n  }\n}\nvoid loop() {\n}\n";

export const WATER_ALARM_CODE = `// Water Level Alarm: the sensor output S goes to A0, the alarm LED to D13
void setup() {
  pinMode(13, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  int level = analogRead(A0);
  digitalWrite(13, level > 300 ? HIGH : LOW);
  Serial.print("Water=");
  Serial.println(level);
  delay(200);
}
`;

function pythonClassDemoParts(): ProtocolLab {
  const lab = ledDemoParts({ python: PYTHON_CLASS_DEMO_PY, code: PYTHON_CLASS_DEMO_C, mode: 'c' });
  lab.components.push(part('r2', 'resistor', 'R2', { resistance: 220 }), part('led2', 'led', 'D12 LED', { color: 'red', maxCurrentMa: 35 }));
  lab.nets.find((n) => n.name === 'GND')!.pins.push(['led2', 'k']);
  lab.nets.push({ name: 'D12', pins: [['mcu1', 'd12'], ['r2', 'a']] }, { name: 'LED2', pins: [['r2', 'b'], ['led2', 'a']] });
  return { ...lab, probes: probes([['D13', 'mcu1:d13'], ['D12', 'mcu1:d12']]) };
}

function waterAlarmParts(): ProtocolLab {
  const lab = ledDemoParts({ code: WATER_ALARM_CODE, mode: 'c' });
  lab.components.push(part('v5', 'dc_source', '5V', { voltage: 5 }), part('water', 'comparator', 'Water Sensor', { deviceId: 'water_level', levelPct: 70 }));
  lab.nets.find((n) => n.name === 'GND')!.pins.push(['v5', 'neg'], ['water', 'gnd']);
  lab.nets.push({ name: '5V', pins: [['v5', 'pos'], ['water', 'vcc']] }, { name: 'S', pins: [['water', 's'], ['mcu1', 'a0']] });
  return { ...lab, probes: probes([['Sensor S', 'water:s'], ['D13', 'mcu1:d13']]) };
}

export const FPGA_DISPLAY_VERILOG = `module top(input clk, output reg blink);
  integer count = 0;
  always @(posedge clk) begin
    blink <= ~blink;
    count = count + 1;
    $display("tick %0d", count);
  end
  initial blink = 0;
endmodule
`;

function fpgaDisplayParts(): ProtocolLab {
  return {
    components: [
      part('clk1', 'clock', 'CLK 4Hz', { frequency: 4 }),
      part('fpga1', 'fpga', 'ICE-64', { verilog: FPGA_DISPLAY_VERILOG, vdd: 3.3 }),
      part('r1', 'resistor', 'R1', { resistance: 220 }),
      part('led1', 'led', 'LED', { color: 'green', maxCurrentMa: 35 }),
      part('gnd1', 'ground', 'GND', {}),
    ],
    nets: [
      { name: 'CLK', pins: [['clk1', 'out'], ['fpga1', 'clk']] },
      { name: 'Q', pins: [['fpga1', 'blink'], ['r1', 'a']] },
      { name: 'LEDA', pins: [['r1', 'b'], ['led1', 'a']] },
      { name: 'GND', pins: [['gnd1', 'gnd'], ['led1', 'k']] },
    ],
    probes: probes([['CLK', 'clk1:out'], ['LED', 'fpga1:blink']]),
  };
}

function cd4060Parts(): ProtocolLab {
  const components = [part('v5', 'dc_source', '5V', { voltage: 5 }), part('gnd1', 'ground', 'GND', {}), part('u1', 'comparator', 'CD4060', { deviceId: 'ic_cd4060', vdd: 5, crystalHz: 32768 })];
  const gnd: Array<[string, string]> = [['gnd1', 'gnd'], ['v5', 'neg'], ['u1', 'gnd'], ['u1', 'rst']];
  const nets: ProtocolLab['nets'] = [{ name: '5V', pins: [['v5', 'pos'], ['u1', 'vcc']] }, { name: 'GND', pins: gnd }];
  for (const [n, q, color] of [[1, 'q14', 'red'], [2, 'q13', 'green']] as const) {
    components.push(part(`r${n}`, 'resistor', `R${n}`, { resistance: 470 }), part(`led${n}`, 'led', `${q.toUpperCase()} LED`, { color, maxCurrentMa: 35 }));
    nets.push({ name: q.toUpperCase(), pins: [['u1', q], [`r${n}`, 'a']] }, { name: `LED${n}`, pins: [[`r${n}`, 'b'], [`led${n}`, 'a']] });
    gnd.push([`led${n}`, 'k']);
  }
  return { components, nets, probes: probes([['Q14 2 Hz', 'u1:q14'], ['Q13 4 Hz', 'u1:q13']]) };
}

function lcdDemoParts(): ProtocolLab {
  const [sda, scl] = ['a4', 'a5'];
  return {
    components: [
      part('mcu1', 'mcu_rv32', 'U1', { code: LCD_HELLO_CODE, mode: 'c', clockHz: 1_000_000, simStepUs: 10 }),
      part('v5', 'dc_source', '5V', { voltage: 5 }),
      part('gnd1', 'ground', 'GND', {}),
      part('r_scl', 'resistor', 'R_SCL', { resistance: 4700 }),
      part('r_sda', 'resistor', 'R_SDA', { resistance: 4700 }),
      part('lcd', 'comparator', 'I2C LCD', { deviceId: 'lcd_16x2_i2c' }),
    ],
    nets: [
      { name: '5V', pins: [['v5', 'pos'], ['lcd', 'vcc'], ['r_scl', 'a'], ['r_sda', 'a']] },
      { name: 'GND', pins: [['gnd1', 'gnd'], ['v5', 'neg'], ['mcu1', 'gnd'], ['lcd', 'gnd']] },
      { name: 'SDA', pins: [['mcu1', sda], ['r_sda', 'b'], ['lcd', 'sda']] },
      { name: 'SCL', pins: [['mcu1', scl], ['r_scl', 'b'], ['lcd', 'scl']] },
    ],
    probes: probes([
      ['SCL', `mcu1:${scl}`],
      ['SDA', `mcu1:${sda}`],
    ]),
  };
}

export const LANGUAGE_DEMO_PRESETS: PresetDefinition[] = [
  {
    id: 'micropython-blink',
    name: 'MicroPython Blink',
    badge: 'MICROPYTHON',
    description: 'A MicroPython program blinks an LED on D13 and prints a count to the serial monitor.',
    recommendedSpeed: 1.0,
    preferredInstrumentTab: 'oscilloscope',
    document: buildProtocolLab('MicroPython Blink', pythonDemoParts()),
  },
  {
    id: 'wire-lcd-hello',
    name: 'I2C LCD with Wire',
    badge: 'WIRE / LCD',
    description: 'An Arduino sketch drives a 16x2 I2C LCD through Wire and LiquidCrystal_I2C.',
    recommendedSpeed: 1.0,
    preferredInstrumentTab: 'analyzer',
    document: buildProtocolLab('I2C LCD Hello', lcdDemoParts()),
  },
  {
    id: 'serial-input-led',
    name: 'Serial Input LED Switch',
    badge: 'SERIAL INPUT',
    description: 'Send 1 or 0 from the serial monitor to switch the LED; the sketch replies on the same port.',
    recommendedSpeed: 1.0,
    preferredInstrumentTab: 'oscilloscope',
    document: buildProtocolLab('Serial Input LED', ledDemoParts({ code: SERIAL_ECHO_CODE, mode: 'c' })),
  },
  {
    id: 'python-class-blink',
    name: 'Python Class Blinkers',
    badge: 'PYTHON CLASS',
    description: 'Two objects of one Python class blink two LEDs at different rates and print their counts.',
    recommendedSpeed: 1.0,
    preferredInstrumentTab: 'oscilloscope',
    document: buildProtocolLab('Python Class Blinkers', pythonClassDemoParts()),
  },
  {
    id: 'water-level-alarm',
    name: 'Water Level Alarm',
    badge: 'SENSOR MODULE',
    description: 'An Arduino reads a water level sensor and lights the alarm LED. Change the water depth in the inspector.',
    recommendedSpeed: 1.0,
    preferredInstrumentTab: 'oscilloscope',
    document: buildProtocolLab('Water Level Alarm', waterAlarmParts()),
  },
  {
    id: 'fpga-display-ticks',
    name: 'FPGA $display Ticker',
    badge: 'VERILOG',
    description: 'Verilog toggles an LED on each clock edge and prints a tick count with $display.',
    recommendedSpeed: 1.0,
    preferredInstrumentTab: 'oscilloscope',
    document: buildProtocolLab('FPGA $display Ticker', fpgaDisplayParts()),
  },
  {
    id: 'cd4060-blinker',
    name: 'CD4060 Oscillator Blinker',
    badge: 'CD4060',
    description: 'A CD4060 divides its 32768 Hz oscillator down to blink LEDs at 2 Hz and 4 Hz.',
    recommendedSpeed: 1.0,
    preferredInstrumentTab: 'oscilloscope',
    document: buildProtocolLab('CD4060 Oscillator Blinker', cd4060Parts()),
  },
];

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
