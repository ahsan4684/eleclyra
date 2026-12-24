import { describe, expect, it } from 'vitest';
import { compileArduinoCToRv32 } from '../../src/engine/mcu/compiler.ts';
import { buildProtocolLab } from '../../src/engine/protocolPresets.ts';
import type { PlacedComponent } from '../../src/engine/types.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';

const part = (id: string, type: PlacedComponent['type'], props: PlacedComponent['props']): PlacedComponent => ({
  id, type, label: id, x: 0, y: 0, rotation: 0, props,
});

/** An Uno with one part on 5 V; `signals` are [mcu pin, part pin] pairs */
function run(code: string, dev: PlacedComponent, signals: Array<[string, string]>, seconds: number) {
  const components = [
    part('mcu1', 'mcu_avr', { code, mode: 'c', clockHz: 16_000_000, mcuArch: 'avr_atmega328p' }),
    part('v5', 'dc_source', { voltage: 5 }),
    part('gnd1', 'ground', {}),
    dev,
  ];
  const nets = [
    { name: '5V', pins: [['v5', 'pos'], [dev.id, 'vcc']] as Array<[string, string]> },
    { name: 'GND', pins: [['gnd1', 'gnd'], ['v5', 'neg'], [dev.id, 'gnd']] as Array<[string, string]> },
    ...signals.map(([m, d]) => ({ name: m, pins: [['mcu1', m], [dev.id, d]] as Array<[string, string]> })),
  ];
  const kernel = new SimulationKernel(buildProtocolLab('libs', { components, nets, probes: [] }));
  let snap = kernel.getSnapshot();
  for (let t = 0; t < seconds; t += 0.01) snap = kernel.advance(0.01, 4000, 1e9);
  return snap;
}

const i2cBus: Array<[string, string]> = [['a4', 'sda'], ['a5', 'scl']];

describe('Arduino libraries on the built-in compiler', () => {
  it('Wire writes and reads back an I2C EEPROM', () => {
    const code = `#include <Wire.h>
void setup() {
  Serial.begin(9600);
  Wire.begin();
  Wire.beginTransmission(0x50); Wire.write(0); Wire.write(5); Wire.write("Hi");
  Serial.println(Wire.endTransmission());
  delay(10);
  Wire.beginTransmission(0x50); Wire.write(0); Wire.write(5); Wire.endTransmission(false);
  Serial.println(Wire.requestFrom(0x50, 2));
  while (Wire.available()) { char c = Wire.read(); Serial.print(c); }
  Serial.println();
  Wire.beginTransmission(0x11);
  Serial.println(Wire.endTransmission());
}
void loop() {}`;
    const snap = run(code, part('eep', 'comparator', { deviceId: 'at24c256', vdd: 5, onboardPullup: false }), i2cBus, 0.15);
    expect(snap.mcuStates['mcu1']?.uartOutput).toBe('0\n2\nHi\n2');
  }, 120_000);

  it('LiquidCrystal_I2C prints text and numbers', () => {
    const code = `#include <Wire.h>
#include <LiquidCrystal_I2C.h>
LiquidCrystal_I2C lcd(0x27, 16, 2);
void setup() {
  lcd.init();
  lcd.backlight();
  lcd.clear();
  lcd.print("Hi");
  lcd.setCursor(2, 1);
  lcd.print(42);
}
void loop() {}`;
    const snap = run(code, part('lcd', 'lcd_16x2', { deviceId: 'lcd_16x2_i2c', vdd: 5 }), i2cBus, 0.6);
    const text = JSON.stringify(snap.componentTelemetry['lcd']);
    expect(text).toContain('Hi              ');
    expect(text).toContain('  42            ');
  }, 120_000);

  it('Servo turns a servo motor', () => {
    const code = `#include <Servo.h>
Servo s;
void setup() { s.attach(9); s.write(150); }
void loop() {}`;
    const snap = run(code, part('m', 'servo_motor', {}), [['d9', 'pwm']], 0.6);
    // the telemetry field carries the shaft angle in degrees
    expect(snap.componentTelemetry['m']?.motorRpm).toBeCloseTo(150, -1);
  }, 120_000);

  it('rejects unsupported calls by name', () => {
    for (const [src, msg] of [
      ['void setup(){ Wire.setClock(1); }', "'Wire.setClock()' is not supported"],
      ['Servo s; void setup(){ s.read(); }', "'Servo.read()' is not supported"],
      ['void setup(){ Servo s; }', 'declared globally'],
    ] as const) {
      expect(compileArduinoCToRv32(`${src}\nvoid loop(){}`).errors[0]?.message).toContain(msg);
    }
  });
});
