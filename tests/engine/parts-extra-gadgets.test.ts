import { describe, expect, it } from 'vitest';
import { SUBCATEGORY_BY_ID } from '../../src/catalog/taxonomy.ts';
import { BUILTIN_DEVICE_DEFS } from '../../src/engine/builtinDevices.ts';
import { EXTRA_PARTS } from '../../src/engine/parts-extra/defs.ts';
import '../../src/engine/parts-extra/register.ts';
import { detailFor } from '../../src/view3d/models/detail.ts';

const GADGETS = ['laser_ky008', 'vibration_motor'];

describe('extra gadgets: laser module and vibration motor', () => {
  it('are registered, searchable by alias and have a taxonomy leaf', () => {
    for (const id of GADGETS) {
      const part = EXTRA_PARTS.find((p) => p.def.deviceId === id);
      expect(part, id).toBeDefined();
      expect(BUILTIN_DEVICE_DEFS[id], id).toBe(part!.def);
      expect(SUBCATEGORY_BY_ID[part!.leaf], id).toBeDefined();
      expect(part!.aliases.length, id).toBeGreaterThan(0);
    }
  });

  it('have a purpose-built 3D model rather than the generic fallback', () => {
    for (const id of GADGETS) expect(detailFor(id), id).not.toBeNull();
  });

  it('expose a supply pair and a single digital input', () => {
    const laser = BUILTIN_DEVICE_DEFS.laser_ky008!;
    const motor = BUILTIN_DEVICE_DEFS.vibration_motor!;
    expect(laser.pins.map((p) => p.id).sort()).toEqual(['gnd', 's', 'vcc']);
    expect(motor.pins.map((p) => p.id).sort()).toEqual(['gnd', 'in', 'vcc']);
  });
});
