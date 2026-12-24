import { describe, expect, it } from 'vitest';
import { SUBCATEGORY_BY_ID } from '../../src/catalog/taxonomy.ts';
import { BUILTIN_DEVICE_DEFS } from '../../src/engine/builtinDevices.ts';
import { EXTRA_PARTS } from '../../src/engine/parts-extra/defs.ts';
import '../../src/engine/parts-extra/register.ts';
import { detailFor } from '../../src/view3d/models/detail.ts';

const GAS = ['mq135_gas', 'mq7_co'];

describe('extra gadgets: gas sensor modules', () => {
  it('are registered, searchable by alias and have a taxonomy leaf', () => {
    for (const id of GAS) {
      const part = EXTRA_PARTS.find((p) => p.def.deviceId === id);
      expect(part, id).toBeDefined();
      expect(BUILTIN_DEVICE_DEFS[id], id).toBe(part!.def);
      expect(SUBCATEGORY_BY_ID[part!.leaf], id).toBeDefined();
      expect(part!.aliases.length, id).toBeGreaterThan(0);
    }
  });

  it('have a purpose-built 3D model rather than the generic fallback', () => {
    for (const id of GAS) expect(detailFor(id), id).toBe('gas');
  });

  it('expose a supply pair, an analog output and an active-low digital output', () => {
    const mq135 = BUILTIN_DEVICE_DEFS.mq135_gas!;
    expect(mq135.pins.map((p) => p.id).sort()).toEqual(['ao', 'do', 'gnd', 'vcc']);
    expect(mq135.defaultProps?.levelPct).toBe(5);
  });
});
