import { describe, expect, it } from 'vitest';
import { partMarking, resistorBands, smdCode, valueText } from '../../src/workbench/BenchArt.tsx';

describe('workbench part markings', () => {
  it('computes resistor colour bands', () => {
    const [brown, black, red, orange, yellow, violet, gold] = ['#7c3f12', '#111111', '#dc2626', '#f97316', '#facc15', '#7c3aed', '#d4af37'];
    expect(resistorBands(1000)).toEqual([brown, black, red, gold]);
    expect(resistorBands(330)).toEqual([orange, orange, brown, gold]);
    expect(resistorBands(4700)).toEqual([yellow, violet, red, gold]);
    expect(resistorBands(4.7)).toEqual([yellow, violet, gold, gold]);
    expect(resistorBands(0)).toEqual([black]);
  });

  it('formats SMD codes and values', () => {
    expect(smdCode(330)).toBe('331');
    expect(smdCode(4.7)).toBe('4R7');
    expect(valueText(4700)).toBe('4k7');
    expect(valueText(1e-5, 'F')).toBe('10µF');
  });

  it('names chips from the device or the part type', () => {
    expect(partMarking('timer_555', {})).toBe('NE555');
    expect(partMarking('comparator', { deviceId: 'toString' })).toBe('LM393');
  });
});
