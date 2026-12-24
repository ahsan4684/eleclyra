import { describe, expect, it } from 'vitest';
import { McuInstance } from '../../src/engine/mcu/mcuInstance.ts';
import { createVirtualMcu } from '../../src/engine/mcu/registry.ts';
import type { VirtualMCU } from '../../src/engine/mcu/virtualMcu.ts';

const SKETCH = `
void setup() { Serial.begin(9600); }
void loop() {
  if (Serial.available() > 0) {
    int n = Serial.parseInt();
    Serial.read();
    String word = Serial.readStringUntil('\\n');
    char c = Serial.read();
    Serial.println(n * 2);
    Serial.println(word);
    Serial.println(c);
    Serial.println(Serial.read());
  }
}
`;

function run(mcu: VirtualMCU): string {
  const res = mcu.loadSource(SKETCH, 'c', 16_000_000);
  expect(res.errors ?? []).toEqual([]);
  mcu.reset();
  mcu.serialWrite('-21,hello\n!');
  for (let i = 0; i < 100; i++) mcu.step(1e-3);
  return mcu.getTelemetry().uartOutput;
}

describe('serial input', () => {
  it('reaches sketches on the RV32 board', () => {
    expect(run(new McuInstance(16_000_000))).toBe('-42\nhello\n!\n-1');
  });

  it('reaches sketches on the AVR board', () => {
    expect(run(createVirtualMcu('mcu_avr', 16_000_000))).toBe('-42\nhello\n!\n-1');
  });
});
