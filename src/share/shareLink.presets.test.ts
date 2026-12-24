import { describe, expect, it } from 'vitest';
import { PRESET_CIRCUITS } from '../engine/presets.ts';
import type { CircuitDocument } from '../engine/types.ts';
import { parseCircuitFile } from '../types/circuit.ts';
import { decodeSharePayload, encodeSharePayload, readSharePayload, buildShareUrl } from './shareLink.ts';

/** The importer fills in default props, so both sides are compared after one pass through it. */
const normalize = (d: CircuitDocument) =>
  parseCircuitFile(JSON.stringify({ name: d.name, components: d.components, wires: d.wires, probes: d.probes, customIcs: d.customIcs })).document;

const shape = (d: CircuitDocument) => ({
  name: d.name,
  parts: d.components.map((c) => [c.id, c.type, c.props]),
  wires: d.wires.map((w) => [w.id, w.points]),
  probes: d.probes.map((p) => [p.label, p.targetKey, p.enabled]),
  customIcs: d.customIcs ?? {},
});

describe('share links round-trip every preset', () => {
  PRESET_CIRCUITS.forEach((preset, i) => {
    it(`preset ${i} ${preset.document.name}`, async () => {
      const doc = normalize(preset.document);
      const payload = await encodeSharePayload(doc);
      const url = buildShareUrl(payload, { origin: 'https://example.test', pathname: '/' });
      const back = await decodeSharePayload(readSharePayload(url) ?? '');
      expect(shape(back)).toEqual(shape(doc));
    });
  });
});
