import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PartArt } from '../../src/workbench/BenchArt.tsx';
import { parseFootprint, resolvePartFootprint } from '../../src/workbench/footprints.ts';
import { buildLibrary } from '../../src/workbench/library.ts';
import { pinIdsOfTemplate } from '../../src/workbench/model.ts';
import { type BenchPart, emptyBenchDoc } from '../../src/workbench/types.ts';

const library = buildLibrary({});
const draw = (e: (typeof library)[number]): string => {
  const part: BenchPart = { id: 'p1', label: 'X1', type: e.type, props: e.props, footprintId: e.footprintId, x: 0, y: 0, rotation: 0 };
  return renderToStaticMarkup(createElement('svg', null, createElement(PartArt, { doc: emptyBenchDoc(), joints: new Map(), part, selected: false })));
};

describe('every library part in the bench view', () => {
  it('draws, with a pad for every pin', () => {
    const bad: string[] = [];
    for (const e of library) {
      const ids = pinIdsOfTemplate(e.type, e.props);
      const res = resolvePartFootprint(e.footprintId, ids, { type: e.type });
      if ('error' in res) {
        bad.push(`${e.key}: ${res.error}`);
        continue;
      }
      const missing = ids.filter((id) => !res.pinIds.includes(id) && !(e.type === 'mcu_rp2040' && /^gnd/.test(id)));
      const markup = draw(e);
      const drawn = markup.match(/data-pin=/g)?.length ?? 0;
      if (missing.length || drawn !== parseFootprint(e.footprintId)!.pinCount || /NaN|undefined/.test(markup)) bad.push(`${e.key}: missing [${missing}] drawn ${drawn}`);
    }
    expect(library.length).toBeGreaterThan(100);
    expect(bad).toEqual([]);
  });

  it('gives gas, flow and water sensors their own art with the set value', () => {
    for (const [id, text] of [['mq135_gas', '5%'], ['water_tds', '150 ppm'], ['water_turbidity', '0 NTU'], ['water_flow', '0 L/min']] as const) {
      const markup = draw(library.find((e) => e.key === `dev:${id}`)!);
      expect(markup).toContain('data-art=');
      expect(markup).toContain(text);
    }
  });
});
