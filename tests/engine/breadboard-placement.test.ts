import { describe, expect, it } from 'vitest';
import { newBreadboard, offBoardSpot, isOffBoardFootprint, placeOnBoard, shortedLeads, unseatedPins } from '../../src/breadboard/model.ts';
import { getComponentDef } from '../../src/engine/catalog.ts';
import { boardPad } from '../../src/workbench/boards.ts';
import { compileBench } from '../../src/workbench/compile.ts';
import { resolvePartFootprint } from '../../src/workbench/footprints.ts';
import { buildLibrary } from '../../src/workbench/library.ts';

// The same list the breadboard view offers.
const library = buildLibrary({})
  .filter((l) => !l.key.startsWith('smd:') && l.pinCount <= 64)
  .map((l) => (l.type === 'ground' ? { ...l, footprintId: 'HDR-1' } : l));

describe('breadboard: placing every library part by hand', () => {
  it('seats every lead on its own net', () => {
    const failed: string[] = [];
    for (const l of library) {
      for (const cols of [30, 63]) {
        const doc = newBreadboard(cols);
        const off = isOffBoardFootprint(l.footprintId);
        const at = off ? offBoardSpot(doc, l.footprintId) : boardPad(doc.boards[0]!, `c${cols >> 1}r2`)!;
        const r = placeOnBoard(doc, { type: l.type, props: l.props, footprintId: l.footprintId }, at);
        if (!r.ok) {
          failed.push(`${l.key}: ${r.error}`);
          continue;
        }
        const part = r.doc.parts[0]!;
        const def = getComponentDef({ id: part.id, type: part.type, label: part.label, x: 0, y: 0, rotation: 0, props: part.props });
        const res = resolvePartFootprint(l.footprintId, def.pins.map((p) => p.id), { type: l.type });
        if ('error' in res || (l.type !== 'mcu_rp2040' && def.pins.some((p) => !res.pinIds.includes(p.id)))) {
          failed.push(`${l.key}: pins without a lead`);
          continue;
        }
        if (l.type === 'ground') continue;
        const { leadNet } = compileBench(r.doc);
        const nets = res.pinIds.flatMap((id, i) => (id === null ? [] : [leadNet.get(`${part.id}.${i}`)]));
        if (nets.includes(undefined) || new Set(nets).size !== nets.length) failed.push(`${l.key}: shorted or open`);
        if (!off && (unseatedPins(r.doc, part) > 0 || r.note)) failed.push(`${l.key}: ${r.note}`);
      }
    }
    expect(failed).toEqual([]);
  }, 60000);

  it('stands a resistor across the centre gap, and warns when a turned part cannot avoid a short', () => {
    const doc = newBreadboard(30);
    const mid = boardPad(doc.boards[0]!, 'c10r4')!;
    const resistor = placeOnBoard(doc, { type: 'resistor', props: {}, footprintId: 'AXIAL-400' }, mid, 90);
    expect(resistor.ok && !shortedLeads(resistor.doc, resistor.doc.parts[0]!) && !resistor.note).toBe(true);
    const led = placeOnBoard(doc, { type: 'led', props: {}, footprintId: 'RADIAL-100' }, boardPad(doc.boards[0]!, 'c10r2')!, 90);
    expect(led.ok && led.note).toContain('shorted');
  });
});
