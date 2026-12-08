import { describe, expect, it } from 'vitest';
import { compileNetlist } from '../engine/netlist.ts';
import { PRESET_CIRCUITS } from '../engine/presets.ts';
import { parseCircuitFile, serializeCircuitFile } from './circuit.ts';

describe('Circuit JSON Schema (.circuit.json)', () => {
  it('serializes components, pins, wires, nodes, nets, probes, and camera then restores exact state', () => {
    const preset = PRESET_CIRCUITS[0]!;
    const doc = structuredClone(preset.document);
    const netlist = compileNetlist(doc.components, doc.wires);
    const camera = { panX: 120, panY: 85, zoom: 1.25 };

    const fileObj = serializeCircuitFile(doc, netlist, camera);
    expect(fileObj.schema).toBe('eleclyra.circuit.v1');
    expect(fileObj.nodes.length).toBeGreaterThan(1);
    expect(fileObj.nets.length).toBe(fileObj.nodes.length);

    // Every component pin has explicit schema kind (analog | digital | power | bidirectional)
    const mcu = fileObj.components.find((c) => c.id === 'mcu1')!;
    expect(mcu.pins?.find((p) => p.id === '5v')?.kind).toBe('power');
    expect(mcu.pins?.find((p) => p.id === 'd9')?.kind).toBe('bidirectional');

    const res = fileObj.components.find((c) => c.id === 'r_pwm')!;
    expect(res.pins?.find((p) => p.id === 'a')?.kind).toBe('analog');

    const jsonText = JSON.stringify(fileObj);
    const restored = parseCircuitFile(jsonText);
    expect(restored.document.name).toBe(doc.name);
    expect(restored.document.components).toEqual(doc.components);
    expect(restored.document.wires).toEqual(doc.wires);
    expect(restored.document.probes).toEqual(doc.probes);
    expect(restored.camera).toEqual(camera);
  });
});
