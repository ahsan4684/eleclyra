import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCircuitStore } from '../../src/store/circuitStore.ts';
import type { CustomIcDefinition } from '../../src/engine/customIc/types.ts';
import { parseCustomIcFile } from '../../src/engine/customIc/packager.ts';

const chip = (source: string): CustomIcDefinition =>
  parseCustomIcFile(
    JSON.stringify({ id: 'ic_a', name: 'A', pins: [{ id: 'p1', name: 'P1' }], brainMode: 'script', script: { source } }),
  );
const doc = (source: string) => ({
  version: 1 as const,
  name: 'file',
  components: [],
  wires: [],
  probes: useCircuitStore.getState().document.probes,
  customIcs: { ic_a: chip(source) },
});
const st = () => useCircuitStore.getState();
const answer = (yes: boolean) => {
  const confirm = vi.fn(() => yes);
  vi.stubGlobal('window', { confirm });
  return confirm;
};

describe('importing files with scripts', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks, keeps the local chip, and reopens own files quietly', () => {
    st().registerCustomIc(chip('function onTick() { /* mine */ }'));

    const no = answer(false);
    st().importDocument(doc('function onTick() { /* theirs */ }'));
    st().importDocument(doc('function onTick() { /* theirs */ }'));
    expect(no).toHaveBeenCalled();
    expect(st().customIcLibrary.find((c) => c.id === 'ic_a')!.script!.source).toContain('mine');
    expect(st().customIcLibrary.map((c) => c.id).sort()).toEqual(['ic_a', 'ic_a_shared']);
    expect(JSON.stringify(st().document.customIcs)).not.toContain('theirs');

    const quiet = answer(false);
    st().importDocument(doc('function onTick() { /* mine */ }'));
    expect(quiet).not.toHaveBeenCalled();
    expect(Object.keys(st().document.customIcs!)).toEqual(['ic_a']);
  });

  it('protects a chip file import too', () => {
    answer(false);
    const id = st().importCustomIc(chip('function onTick() { /* other */ }'));
    expect(id).not.toBe('ic_a');
    expect(st().customIcLibrary.find((c) => c.id === id)!.script!.source).not.toContain('other');
  });
});
