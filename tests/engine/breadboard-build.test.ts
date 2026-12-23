import { describe, expect, it } from 'vitest';
import { buildFromSchematic } from '../../src/breadboard/autoBuild.ts';
import { toCircuitDocument } from '../../src/breadboard/circuit.ts';
import { addPowerSupply, connectedHoles, newBreadboard, occupancy, placeOnBoard, snapPart } from '../../src/breadboard/model.ts';
import { getComponentDef } from '../../src/engine/catalog.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
import { PRESET_CIRCUITS } from '../../src/engine/presets.ts';
import type { CircuitDocument } from '../../src/engine/types.ts';
import { boardPad } from '../../src/workbench/boards.ts';

/** Partition of component pins into nets, as sorted "a:pin|b:pin" groups of two or more. */
function partition(doc: CircuitDocument, rename: (compId: string) => string | null): string[] {
  const netlist = compileNetlist(doc.components, doc.wires, doc.customIcs);
  const groups = new Map<number, string[]>();
  for (const comp of doc.components) {
    const id = rename(comp.id);
    if (!id || comp.type === 'ground') continue;
    for (const pin of getComponentDef(comp, doc.customIcs).pins) {
      const node = netlist.pinToNode[`${comp.id}:${pin.id}`]!;
      groups.set(node, [...(groups.get(node) ?? []), `${id}:${pin.id}`]);
    }
  }
  return [...groups.values()].filter((g) => g.length > 1).map((g) => g.sort().join('|')).sort();
}

describe('breadboard connectivity', () => {
  it('joins the 5-hole strips and whole rails, but not across the gap', () => {
    const doc = newBreadboard(30);
    const b = doc.boards[0]!.id;
    expect(connectedHoles(doc, `${b}:c3r0`).map((p) => p.id)).toEqual(['c3r0', 'c3r1', 'c3r2', 'c3r3', 'c3r4']);
    expect(connectedHoles(doc, `${b}:c3r5`)).toHaveLength(5);
    expect(connectedHoles(doc, `${b}:t0c4`)).toHaveLength(30);
  });

  it('seats a DIP across the centre gap', () => {
    const doc = newBreadboard(30);
    const board = doc.boards[0]!;
    const mid = boardPad(board, 'c10r2')!;
    const at = snapPart(doc, 'DIP-8', mid, 0);
    expect(at.rotation).toBe(270);
    expect(at.y).toBe(boardPad(board, 'c0r5')!.y);
    const r = placeOnBoard(doc, { type: 'timer_555', props: {}, footprintId: 'DIP-8' }, mid);
    expect(r.ok).toBe(true);
    if (r.ok) expect(occupancy(r.doc).size).toBe(8);
  });

  it('feeds the rails from a supply', () => {
    const r = addPowerSupply(newBreadboard(30), 5);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const { document } = toCircuitDocument(r.doc);
    expect(document.components.some((c) => c.type === 'dc_source')).toBe(true);
    expect(r.doc.wires).toHaveLength(4);
  });
});

describe('build from schematic', () => {
  for (const preset of PRESET_CIRCUITS) {
    it(`keeps the nets of "${preset.name}"`, () => {
      const built = buildFromSchematic(preset.document);
      if ('error' in built) throw new Error(built.error);
      expect(built.notes).toEqual([]);
      const { document } = toCircuitDocument(built.doc, preset.document.customIcs);
      const original = new Map(Object.entries(built.partOf).map(([comp, part]) => [part, comp]));
      expect(partition(document, (id) => original.get(id) ?? null)).toEqual(partition(preset.document, (id) => id));
    });
  }
});
