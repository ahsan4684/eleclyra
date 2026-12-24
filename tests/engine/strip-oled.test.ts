import { AvrMcuInstance } from '../../src/engine/mcu/avrInstance.ts';
import { describe, expect, it } from 'vitest';
import { getAllWorldPins } from '../../src/engine/catalog.ts';
import type { PlacedComponent, WireSegment } from '../../src/engine/types.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';
import { createEmptyProbes } from '../../src/engine/presets.ts';

function sim(type: string, code: string, parts: Array<[string, string, Record<string, unknown>]>, links: Array<[string, string]>, secs: number) {
  const components = [
    { id: 'mcu', type, label: 'U1', x: 0, y: 0, rotation: 0, props: { code, mode: 'c', clockHz: 16_000_000 } },
    ...parts.map(([id, dev, props], i) => ({ id, type: dev === 'resistor' ? 'resistor' : 'comparator', label: id, x: 600 * (i + 1), y: 0, rotation: 0, props: dev === 'resistor' ? props : { ...props, deviceId: dev } })),
  ] as PlacedComponent[];
  const at = (key: string) => {
    const [id, pin] = key.split(':');
    const found = getAllWorldPins(components.find((c) => c.id === id)!, {}).find((p) => p.pinId === pin);
    if (!found) throw new Error(`no pin ${key}`);
    return { x: found.x, y: found.y };
  };
  const wires: WireSegment[] = links.map(([a, b], i) => ({ id: `w${i}`, points: [at(a), at(b)] }));
  const kernel = new SimulationKernel({ version: 1, name: 't', components, wires, probes: createEmptyProbes() } as never);
  let last = kernel.advance(0.01, 2000, 5000);
  for (let t = 0; t < secs; t += 0.01) last = kernel.advance(0.01, 2000, 5000);
  return last;
}

describe('NeoPixel, SSD1306, EEPROM and the first DS18B20 reading', () => {
  const ds = `#include <OneWire.h>
#include <DallasTemperature.h>
OneWire oneWire(2);
DallasTemperature sensors(&oneWire);
void setup() { Serial.begin(9600); sensors.begin(); sensors.requestTemperatures(); Serial.println(sensors.getTempCByIndex(0)); }
void loop() {}`;
  for (const onboard of [true, false]) {
    it(`Uno reads it first time, onboard pullup ${onboard}`, () => {
      const parts: Array<[string, string, Record<string, unknown>]> = [['s', 'ds18b20', { tempC: 23.5, timeScale: 10, onboardPullup: onboard }]];
      const links: Array<[string, string]> = [['mcu:5v', 's:vdd'], ['mcu:gnd', 's:gnd'], ['mcu:d2', 's:dq']];
      if (!onboard) { parts.push(['r', 'resistor', { resistance: 4700 }]); links.push(['mcu:5v', 'r:a'], ['mcu:d2', 'r:b']); }
      expect(sim('mcu_avr', ds, parts, links, 3).mcuStates['mcu']?.uartOutput).toContain('23.50');
    });
  }
  it('Adafruit_SSD1306 draws on the OLED', () => {
    const code = `#include <Wire.h>
#include <Adafruit_SSD1306.h>
Adafruit_SSD1306 display(128, 64, &Wire, -1);
void setup() { Serial.begin(9600); display.begin(SSD1306_SWITCHCAPVCC, 0x3C); display.clearDisplay(); display.setTextColor(SSD1306_WHITE); display.setCursor(0, 0); display.println("Hi"); display.print(42); display.display(); Serial.println("done"); }
void loop() {}`;
    const snap = sim('mcu_avr', code, [['o', 'ssd1306_oled', {}]], [['mcu:5v', 'o:vcc'], ['mcu:gnd', 'o:gnd'], ['mcu:a4', 'o:sda'], ['mcu:a5', 'o:scl']], 1.5);
    expect(snap.mcuStates['mcu']?.uartOutput).toContain('done');
    const d = snap.componentTelemetry['o']?.display;
    expect(d?.kind).toBeDefined();
    expect(d?.kind === 'oled' && d.pixels.some((v) => v !== 0)).toBe(true);
  });

  it('lights chained WS2812 parts and keeps EEPROM over a restart', () => {
    const code = `#include <Adafruit_NeoPixel.h>
#include <EEPROM.h>
Adafruit_NeoPixel px(2, 6, NEO_GRB + NEO_KHZ800);
void setup() { Serial.begin(9600); int n = EEPROM.read(0); if (n == 255) n = 0; EEPROM.write(0, n + 1); Serial.println(n);
  px.begin(); px.setPixelColor(0, px.Color(255, 0, 0)); px.setPixelColor(1, 0, 0, 255); px.show(); }
void loop() {}`;
    for (const type of ['mcu_avr', 'mcu_rv32']) {
      const snap = sim(type, code, [['a', 'ws2812b', {}], ['b', 'ws2812b', {}]], [
        [`mcu:5v`, 'a:vdd'], ['mcu:gnd', 'a:gnd'], [`mcu:5v`, 'b:vdd'], ['mcu:gnd', 'b:gnd'], ['mcu:d6', 'a:din'], ['a:dout', 'b:din'],
      ], 0.3);
      expect(snap.componentTelemetry['a']?.rgb).toBe('#ff0000');
      expect(snap.componentTelemetry['b']?.rgb).toBe('#0000ff');
    }
    {
      const Mcu = new AvrMcuInstance();
      const out = () => { for (let i = 0; i < 100; i++) Mcu.step(0.001); return String(Mcu.getTelemetry().uartOutput).trim(); };
      Mcu.loadSource(code, 'c', 4_000_000);
      expect(out()).toBe('0');
      Mcu.reset();
      expect(out()).toBe('1');
      Mcu.loadSource(`${code}\n// again`, 'c', 4_000_000);
      expect(out()).toBe('2');
    }
  });
});
