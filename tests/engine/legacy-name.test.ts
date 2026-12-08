import { describe, expect, it } from 'vitest';
import { LEGACY_BENCH_SCHEMA, migrateLegacyStorage } from '../../src/store/legacyName.ts';
import { parseBench, serializeBench } from '../../src/workbench/serialize.ts';
import { emptyBenchDoc } from '../../src/workbench/types.ts';

function memoryStorage(seed: Record<string, string>) {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

describe('work saved under the old app name', () => {
  it('copies old browser storage without overwriting newer data', () => {
    const s = memoryStorage({
      'aethercircuit.customIcs.v1': '[1]',
      'aethercircuit.viewMode': '3d',
      'eleclyra.viewMode': '2d',
    });
    migrateLegacyStorage(s);
    expect(s.data.get('eleclyra.customIcs.v1')).toBe('[1]');
    expect(s.data.get('eleclyra.viewMode')).toBe('2d');
    expect(s.data.get('aethercircuit.customIcs.v1')).toBe('[1]');
  });

  it('opens an old workbench file', () => {
    const old = serializeBench(emptyBenchDoc('Old board')).replace('eleclyra.bench.v1', LEGACY_BENCH_SCHEMA);
    expect(old).toContain('aethercircuit.bench.v1');
    const result = parseBench(old);
    expect('doc' in result && result.doc.name).toBe('Old board');
  });
});
