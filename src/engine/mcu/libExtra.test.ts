import { describe, expect, it } from 'vitest';
import { getAllWorldPins } from '../catalog.ts';
import type { PlacedComponent, WireSegment } from '../types.ts';
import { SimulationKernel } from '../worker/simKernel.ts';
import { createEmptyProbes } from '../presets.ts';
import { compileArduinoCToRv32 } from './compiler.ts';
import { assembleRv32im } from './assembler.ts';

/** Runs `code` on an mcu_rv32 with `parts` wired as `links` say, until the serial output matches. */
function run(code: string, parts: Array<[string, string, Record<string, unknown>]>, links: Array<[string, string]>, done: RegExp, press?: string) {
  const built = compileArduinoCToRv32(code);
  expect(built.errors).toEqual([]);
  expect(assembleRv32im(built.assembly).errors).toEqual([]);
  const components = [
    { id: 'mcu', type: 'mcu_rv32', label: 'U1', x: 0, y: 0, rotation: 0, props: { code, mode: 'c', clockHz: 1_000_000 } },
    ...parts.map(([id, type, props], i) => ({ id, type: 'comparator', label: id, x: 400 * (i + 1), y: 0, rotation: 0, props: { ...props, deviceId: type } })),
  ] as PlacedComponent[];
  const at = (key: string) => {
    const [id, pin] = key.split(':');
    const found = getAllWorldPins(components.find((c) => c.id === id)!, {}).find((p) => p.pinId === pin);
    if (!found) throw new Error(`no pin ${key}`);
    return { x: found.x, y: found.y };
  };
  const wires: WireSegment[] = links.map(([a, b], i) => ({ id: `w${i}`, points: [at(a), at(b)] }));
  const doc = { version: 1, name: 't', components, wires, probes: createEmptyProbes() } as never;
  const kernel = new SimulationKernel(doc);
  let out = '';
  for (let t = 0; t < 4 && !done.test(out); t += 0.01) {
    if (press && t > 0.1 && !components.some((c) => c.props.pressed)) {
      components.find((c) => c.id === press)!.props.pressed = true;
      kernel.loadDocument(doc, false);
    }
    out = kernel.advance(0.01, 2000, 5000).mcuStates['mcu']?.uartOutput ?? '';
  }
  return out;
}

const power = (id: string, vcc = 'vcc'): Array<[string, string]> => [['mcu:5v', `${id}:${vcc}`], ['mcu:gnd', `${id}:gnd`]];

describe('Extra Arduino libraries', () => {
  it('DHT reads temperature and humidity from a DHT22', () => {
    const code = `
      #include <DHT.h>
      DHT dht(2, DHT22);
      void setup() { Serial.begin(9600); dht.begin(); }
      void loop() {
        float h = dht.readHumidity();
        float t = dht.readTemperature();
        if (isnan(h) || isnan(t)) Serial.println("fail");
        else { Serial.print(t, 1); Serial.print(" "); Serial.println(h, 1); }
        delay(100);
      }`;
    const out = run(code, [['s', 'dht22', { tempC: 31.5, humidityPct: 64, timeScale: 5, onboardPullup: true }]], [...power('s'), ['mcu:d2', 's:data']], /\n/);
    expect(out).toContain('31.5 64.0');
  });

  it('DallasTemperature reads a DS18B20 over OneWire', () => {
    const code = `
      #include <OneWire.h>
      #include <DallasTemperature.h>
      OneWire oneWire(2);
      DallasTemperature sensors(&oneWire);
      void setup() { Serial.begin(9600); sensors.begin(); }
      void loop() { sensors.requestTemperatures(); Serial.println(sensors.getTempCByIndex(0)); }`;
    const out = run(code, [['s', 'ds18b20', { tempC: 23.5, timeScale: 10, onboardPullup: true }]], [...power('s', 'vdd'), ['mcu:d2', 's:dq']], /\n/);
    expect(out).toContain('23.50');
  });

  it('Stepper drives the four coil pins in sequence', () => {
    const code = `
      #include <Stepper.h>
      Stepper motor(200, 8, 9, 10, 11);
      void setup() {
        Serial.begin(9600);
        motor.setSpeed(60);
        for (int i = 0; i < 4; i++) {
          motor.step(1);
          Serial.print(digitalRead(8)); Serial.print(digitalRead(9)); Serial.print(digitalRead(10)); Serial.println(digitalRead(11));
        }
        unsigned long t = millis();
        motor.step(-20);
        Serial.println(millis() - t >= 100);
      }
      void loop() {}`;
    expect(run(code, [], [], /\n1\n/)).toContain('0110\n0101\n1001\n1010\n1');
  });

  it('EEPROM keeps bytes and numbers', () => {
    const code = `
      #include <EEPROM.h>
      void setup() {
        Serial.begin(9600);
        Serial.println(EEPROM.read(0));
        EEPROM.write(0, 42);
        float f = 2.5;
        long n = -100000;
        EEPROM.put(4, f);
        EEPROM.put(8, n);
        f = 0; n = 0;
        EEPROM.get(4, f);
        EEPROM.get(8, n);
        Serial.println(EEPROM.read(0));
        Serial.println(f);
        Serial.println(n);
      }
      void loop() {}`;
    expect(run(code, [], [], /-100000/)).toBe('255\n42\n2.50\n-100000');
  });

  it('SPI shifts bytes out of MOSI and in on MISO', () => {
    const code = `
      #include <SPI.h>
      void setup() {
        Serial.begin(9600);
        SPI.begin();
        SPI.beginTransaction(SPISettings(1000000, MSBFIRST, SPI_MODE0));
        Serial.println(SPI.transfer(0xA5));
        SPI.endTransaction();
      }
      void loop() {}`;
    // MOSI is wired back to MISO
    expect(run(code, [], [['mcu:d11', 'mcu:d12']], /\n/)).toContain('165');
  });

  it('IRremote decodes a key of the NEC remote', () => {
    const code = `
      #include <IRremote.h>
      void setup() { Serial.begin(9600); IrReceiver.begin(2, ENABLE_LED_FEEDBACK); }
      void loop() {
        if (IrReceiver.decode()) {
          Serial.println(IrReceiver.decodedIRData.command, HEX);
          IrReceiver.resume();
        }
      }`;
    const out = run(code, [['s', 'ir_remote_rx', { button: 'PLAY', pressed: false }]], [...power('s'), ['mcu:d2', 's:out']], /\n/, 's');
    expect(out).toContain('43');
  });

  it('leaves sketches that define the same names alone', () => {
    const own = `
      #include <EEPROM.h>
      #include <DHT.h>
      int EEPROM[4];
      int SPI = 3;
      int DHT(int x) { return x; }
      int isnan(int x) { return 0; }
      void setup() { EEPROM[0] = DHT(SPI) + isnan(1); }
      void loop() {}`;
    expect(compileArduinoCToRv32(own).errors).toEqual([]);
    expect(compileArduinoCToRv32('int Stepper = 1; void setup() { Stepper++; } void loop() {}').ok).toBe(true);
  });
});
