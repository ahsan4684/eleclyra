import { describe, expect, it } from 'vitest';
import { BUILTIN_DEVICE_DEFS } from '../../src/engine/builtinDevices.ts';
import { getComponentDef } from '../../src/engine/catalog.ts';
import type { PlacedComponent } from '../../src/engine/types.ts';
import { resolveModelKind } from '../../src/view3d/helpers.ts';
import { detailFor } from '../../src/view3d/models/detail.ts';

describe('detailed 3D models', () => {
  it('leaves no breakout module on the bare fallback', () => {
    const own = /^(hc_sr04|dht|pir|tcrt|ir_|l298|l293|cytron)/;
    const missing = Object.entries(BUILTIN_DEVICE_DEFS)
      .filter(([id, d]) => {
        const comp: PlacedComponent = { id: 'x', type: d.type, label: 'X', x: 0, y: 0, rotation: 0, props: { deviceId: id } };
        return resolveModelKind(comp, getComponentDef(comp)) === 'sensor_module' && !own.test(id) && !detailFor(id);
      })
      .map(([id]) => id);
    expect(missing).toEqual([]);
  });

  it('draws bare microcontrollers as chips and boards as their own board', () => {
    for (const id of ['atmega32a_dip', 'atmega16a_dip', 'attiny85', 'pic16f877a']) expect(detailFor(id), id).toBe('dip_chip');
    expect(detailFor('arduino_mega')).toBe('mega');
    expect(detailFor('stm32f103')).toBe('pill');
    expect(detailFor('ws2812b')).toBe('neopixel');
    expect(detailFor('arduino_nano')).toBeNull();
    expect(detailFor(undefined)).toBeNull();
  });
});
