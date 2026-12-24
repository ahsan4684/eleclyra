import { describe, expect, it } from 'vitest';
import { COMPONENT_CATALOG } from '../engine/catalog.ts';
import type { CircuitDocument, ComponentType, PlacedComponent } from '../engine/types.ts';
import { bomCsv } from '../export/bom.ts';
import { spiceNetlist } from '../export/spice.ts';
import { exportKicadNetlist } from './kicadExport.ts';
import { importSpiceNetlist } from './spiceImport.ts';

/** Every part in the library, placed alone with its default props, must survive every exporter. */
const types = Object.keys(COMPONENT_CATALOG) as ComponentType[];

const docFor = (type: ComponentType): CircuitDocument => {
  const def = COMPONENT_CATALOG[type];
  const comp: PlacedComponent = { id: 'X1', type, label: 'X1', x: 0, y: 0, rotation: 0, props: { ...def.defaultProps } };
  return { version: 1, name: `sweep ${type}`, components: [comp], wires: [], probes: [] };
};

/** Drops quoted strings so only the S-expression structure is counted */
const unquoted = (s: string) => s.replace(/"(?:[^"\\]|\\.)*"/g, '""');

describe('part library sweep: every part exports and re-imports', () => {
  it('has no export or re-import problems for any catalog part', () => {
    const problems: string[] = [];

    for (const type of types) {
      const what = `${type}`;
      const doc = docFor(type);
      const def = COMPONENT_CATALOG[type];
      try {
        const kicad = exportKicadNetlist(doc).text;
        if (/undefined|NaN/.test(kicad)) problems.push(`${what}: kicad has undefined/NaN`);
        const body = unquoted(kicad);
        const open = (body.match(/\(/g) ?? []).length;
        const close = (body.match(/\)/g) ?? []).length;
        if (open !== close) problems.push(`${what}: kicad unbalanced parentheses`);
        const pinCount = (kicad.match(/\(pinfunction /g) ?? []).length;
        if (!['ground', 'logic_probe', 'logic_in', 'dmm'].includes(type) && pinCount !== def.pins.length) {
          problems.push(`${what}: kicad lists ${pinCount} of ${def.pins.length} pins`);
        }
      } catch (e) {
        problems.push(`${what}: kicad threw ${(e as Error).message}`);
      }

      try {
        const spice = spiceNetlist(doc);
        if (/undefined|NaN|Infinity/.test(spice.text)) problems.push(`${what}: spice has undefined/NaN/Infinity`);
        const elements = spice.text.split('\n').filter((l) => /^[RCLVIDQMXJKBEFGHSU]/.test(l));
        if (elements.length > 0) {
          const back = importSpiceNetlist(spice.text);
          for (const i of back.issues) if (i.severity === 'skipped') problems.push(`${what}: spice re-import ${i.message}`);
        }
      } catch (e) {
        problems.push(`${what}: spice threw ${(e as Error).message}`);
      }

      try {
        const csv = bomCsv(doc);
        if (/undefined|NaN/.test(csv)) problems.push(`${what}: bom has undefined/NaN`);
      } catch (e) {
        problems.push(`${what}: bom threw ${(e as Error).message}`);
      }

      if (def.pins.length === 0) problems.push(`${what}: catalog part has no pins`);
    }

    expect(problems).toEqual([]);
  });
});
