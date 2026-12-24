import { describe, expect, it } from 'vitest';
import { FEATURED_DEMOS, PRESET_CIRCUITS } from '../presets.ts';
import { SimulationKernel } from './simKernel.ts';

function start(id: string): SimulationKernel {
  expect(FEATURED_DEMOS.some((d) => d.id === id)).toBe(true);
  return new SimulationKernel(structuredClone(PRESET_CIRCUITS.find((p) => p.id === id)!.document));
}

describe('language demo presets', () => {
  it('MicroPython blink prints a count', () => {
    const kernel = start('micropython-blink');
    let snap = kernel.advance(0.05, 500, 2000);
    for (let i = 0; i < 40 && !snap.mcuStates['mcu1']?.uartOutput.includes('blink 2'); i++) snap = kernel.advance(0.05, 500, 2000);
    expect(snap.mcuStates['mcu1']?.compiled).toBe(true);
    expect(snap.mcuStates['mcu1']?.uartOutput).toContain('blink 2');
  });

  it('Wire LCD sketch writes to the display', () => {
    const kernel = start('wire-lcd-hello');
    let snap = kernel.advance(0.01, 1000, 2000);
    for (let i = 0; i < 200 && !snap.mcuStates['mcu1']?.uartOutput.includes('LCD ready'); i++) snap = kernel.advance(0.01, 1000, 2000);
    expect(snap.mcuStates['mcu1']?.uartOutput).toContain('LCD ready');
    expect(JSON.stringify(snap)).toContain('Hello, Eleclyra');
  }, 30_000);

  it('serial input switches the LED', () => {
    const kernel = start('serial-input-led');
    kernel.advance(0.01, 200, 2000);
    kernel.serialWrite('mcu1', '1');
    const snap = kernel.advance(0.02, 200, 2000);
    expect(snap.mcuStates['mcu1']?.uartOutput).toContain('LED on');
    expect(snap.componentTelemetry['led1']?.brightness).toBeGreaterThan(0.1);
  });
});
