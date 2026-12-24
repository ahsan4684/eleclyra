import { describe, expect, it } from 'vitest';
import { buildFromSchematic } from '../../src/breadboard/autoBuild.ts';
import { toCircuitDocument } from '../../src/breadboard/circuit.ts';
import { BUILTIN_DEVICE_DEFS } from '../../src/engine/builtinDevices.ts';
import { COMPONENT_CATALOG, getComponentDef } from '../../src/engine/catalog.ts';
import type { CircuitDocument, PlacedComponent } from '../../src/engine/types.ts';
import { resolvePartFootprint } from '../../src/workbench/footprints.ts';

const parts = [
  ...Object.values(COMPONENT_CATALOG).map((d) => ({ type: d.type, props: { ...d.defaultProps } })),
  ...Object.entries(BUILTIN_DEVICE_DEFS).map(([deviceId, d]) => ({ type: d.type, props: { ...d.defaultProps, deviceId } })),
].filter((p) => p.type !== 'custom_ic' && p.type !== 'ground');

describe('breadboard: every part and board', () => {
  it('places each one without errors', () => {
    const failed: string[] = [];
    for (const p of parts) {
      const comp = { id: 'u', label: 'U1', x: 0, y: 0, rotation: 0, ...p } as PlacedComponent;
      const built = buildFromSchematic({ name: 't', components: [comp], wires: [] } as unknown as CircuitDocument);
      const bad =
        'error' in built ||
        built.notes.length > 0 ||
        toCircuitDocument(built.doc).compiled.diagnostics.some((d) => d.severity === 'error');
      if (bad) failed.push(String((p.props as { deviceId?: string }).deviceId ?? p.type));
    }
    // 168 pins need more columns than the longest breadboard has
    expect(failed).toEqual(['fpga_olimex_hx8k_evb']);
  });

  it('has the Mega IOREF and all Pico grounds, and still takes the old Pico footprint', () => {
    const mega = getComponentDef({ type: 'mcu_avr', props: { deviceId: 'arduino_mega' } } as unknown as PlacedComponent);
    expect(mega.pins.some((p) => p.id === 'ioref')).toBe(true);
    const pico = COMPONENT_CATALOG.mcu_rp2040.pins;
    expect(pico.filter((p) => /^gnd\d*$/.test(p.id))).toHaveLength(8);
    expect(new Set(pico.map((p) => `${p.dx},${p.dy}`)).size).toBe(pico.length);
    expect(resolvePartFootprint('DIP-36', pico.map((p) => p.id), { type: 'mcu_rp2040' })).not.toHaveProperty('error');
  });
});
