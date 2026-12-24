import { describe, it, expect } from 'vitest';
import { BUILTIN_DEVICE_DEFS } from '../../src/engine/builtinDevices.ts';
import { COMPONENT_CATALOG } from '../../src/engine/catalog.ts';
import { CURATED_NAMED_PARTS } from '../../src/catalog/namedParts.ts';

const ids = (id: string) => BUILTIN_DEVICE_DEFS[id]!.pins.map((p) => p.id).sort();

describe('extra boards', () => {
  it('Pro Mini has its header and inboard pins', () => {
    const want = [...Array.from({ length: 14 }, (_, i) => `d${i}`), ...Array.from({ length: 8 }, (_, i) => `a${i}`)];
    expect(ids('arduino_pro_mini')).toEqual([...want, 'vin', '5v', 'gnd', 'gnd2', 'rst', 'rst2'].sort());
  });

  it('D1 mini has its 16 header pins', () => {
    expect(ids('wemos_d1_mini')).toEqual('3v3 5v a0 d0 d1 d2 d3 d4 d5 d6 d7 d8 gnd rst rx tx'.split(' '));
  });

  it('Pico W is listed and shares the Pico symbol', () => {
    const picoW = CURATED_NAMED_PARTS.find((p) => p.id === 'mcu_pico_w')!;
    expect(COMPONENT_CATALOG[picoW.archetype].pins.map((p) => p.id)).toContain('gp25');
  });
});
