import { describe, expect, it } from 'vitest';
import { createVirtualMcu } from '../../src/engine/mcu/registry.ts';

const sketch = `void setup(){ Serial.begin(9600); pinMode(LED_BUILTIN, OUTPUT); Serial.println("UP"); }
void loop(){ digitalWrite(LED_BUILTIN, HIGH); delay(1); digitalWrite(LED_BUILTIN, LOW); delay(1); }`;

describe('Arduino sketches on AVR / Pico boards', () => {
  for (const mcuArch of ['avr_atmega328p', 'avr_nano', 'avr_mega', 'avr_leonardo', 'avr_attiny85', 'avr_atmega32', 'avr_atmega16', 'avr_atmega8']) {
    it(`${mcuArch} runs the sketch and rejects garbage`, () => {
      const mcu = createVirtualMcu('mcu_avr', 16_000_000, { mcuArch });
      expect(mcu.loadSource(sketch, 'c', 16_000_000)).toEqual({ ok: true, errors: [] });
      mcu.step(0.0005);
      expect(mcu.getTelemetry().uartOutput).toContain('UP');
      expect(mcu.loadSource('garbage !!!', 'c', 16_000_000).ok).toBe(false);
    });
  }
  it('Pico runs the sketch', () => {
    const mcu = createVirtualMcu('mcu_rp2040', 12_000_000);
    expect(mcu.loadSource(sketch, 'c', 12_000_000).ok).toBe(true);
    mcu.step(0.0005);
    expect(mcu.getTelemetry().uartOutput).toContain('UP');
  });
});
