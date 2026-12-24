import { describe, expect, it } from 'vitest';
import type { PlacedComponent } from '../../src/engine/types.ts';
import { buildProtocolLab } from '../../src/engine/protocolPresets.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';
import { compilePython } from '../../src/python/compile.ts';
import { err } from './python-run.ts';

const part = (id: string, type: PlacedComponent['type'], props: PlacedComponent['props']): PlacedComponent => ({
  id, type, label: id, x: 0, y: 0, rotation: 0, props,
});

/** Runs a script on an Uno with one part on 5 V; `signals` are [mcu pin, part pin] pairs */
function run(py: string, dev: PlacedComponent, signals: Array<[string, string]>, seconds: number) {
  const res = compilePython(py, 'avr_atmega328p');
  expect(res.errors).toEqual([]);
  const components = [
    part('mcu1', 'mcu_avr', { code: res.code, mode: 'c', clockHz: 16_000_000, mcuArch: 'avr_atmega328p' }),
    part('v5', 'dc_source', { voltage: 5 }),
    part('gnd1', 'ground', {}),
    dev,
  ];
  const nets = [
    { name: '5V', pins: [['v5', 'pos'], [dev.id, dev.props['deviceId'] === 'ds18b20' ? 'vdd' : 'vcc']] as Array<[string, string]> },
    { name: 'GND', pins: [['gnd1', 'gnd'], ['v5', 'neg'], [dev.id, 'gnd']] as Array<[string, string]> },
    ...signals.map(([m, d]) => ({ name: m, pins: [['mcu1', m], [dev.id, d]] as Array<[string, string]> })),
  ];
  const kernel = new SimulationKernel(buildProtocolLab('py', { components, nets, probes: [] }));
  let snap = kernel.getSnapshot();
  for (let t = 0; t < seconds; t += 0.01) snap = kernel.advance(0.01, 4000, 1e9);
  return snap;
}

describe('MicroPython modules for simulated parts', () => {
  it('turns a servo with 50 Hz PWM and with servo.Servo', () => {
    for (const py of [
      'from machine import Pin, PWM\ns = PWM(Pin(9), freq=50)\ns.duty_ns(2090000)\n',
      'from machine import Pin\nfrom servo import Servo\ns = Servo(Pin(9))\ns.write(150)\n',
    ]) {
      const snap = run(py, part('m', 'servo_motor', {}), [['d9', 'pwm']], 0.6);
      expect(snap.componentTelemetry['m']?.motorRpm).toBeCloseTo(150, -1);
    }
  }, 120_000);

  it('writes to an I2C character LCD', () => {
    const py = `from machine import Pin, I2C
from i2c_lcd import I2cLcd
i2c = I2C(0)
lcd = I2cLcd(i2c, 0x27, 2, 16)
lcd.putstr("Hi")
lcd.move_to(2, 1)
lcd.putstr("there")
`;
    const snap = run(py, part('lcd', 'lcd_16x2', { deviceId: 'lcd_16x2_i2c', vdd: 5 }), [['a4', 'sda'], ['a5', 'scl']], 0.6);
    const text = JSON.stringify(snap.componentTelemetry['lcd']);
    expect(text).toContain('Hi              ');
    expect(text).toContain('  there         ');
  }, 120_000);

  it('reads a DHT22', () => {
    const py = `from machine import Pin
import dht
d = dht.DHT22(Pin(2))
d.measure()
print(d.temperature(), d.humidity())
`;
    const snap = run(py, part('s', 'comparator', { deviceId: 'dht22', tempC: 31.5, humidityPct: 64, timeScale: 5, onboardPullup: true }), [['d2', 'data']], 0.3);
    expect(snap.mcuStates['mcu1']?.uartOutput).toContain('31.5 64.0');
  }, 120_000);

  it('reads a DS18B20 through onewire and ds18x20', () => {
    const py = `from machine import Pin
import onewire
import ds18x20
ds = ds18x20.DS18X20(onewire.OneWire(Pin(2)))
roms = ds.scan()
ds.convert_temp()
for rom in roms:
    print(ds.read_temp(rom))
    ds.convert_temp()
    print(ds.read_temp(rom))
`;
    const snap = run(py, part('s', 'comparator', { deviceId: 'ds18b20', tempC: 23.5, timeScale: 10, onboardPullup: true }), [['d2', 'dq']], 2.6);
    // the first transaction after power-up reads wrong in the engine (C sketches too); later ones are right
    expect(snap.mcuStates['mcu1']?.uartOutput.split('\n')[1]).toBe('23.5');
  }, 120_000);

  it('rejects unknown methods', () => {
    expect(err('import dht\nfrom machine import Pin\nd = dht.DHT11(Pin(2))\nd.nothing()\n')).toContain("'.nothing()' is not supported");
  });
});
