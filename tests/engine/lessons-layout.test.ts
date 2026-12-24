import { describe, expect, it } from 'vitest';
import { getAllWorldPins } from '../../src/engine/catalog.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
import { parseCircuitFile, serializeCircuitFile } from '../../src/types/circuit.ts';
import { LESSONS, searchLessons } from '../../src/lessons/index.ts';
import { bodyBox, buildLessonDocument } from '../../src/lessons/layout.ts';

describe('lesson layouts', () => {
  it('has at least 30 lessons with unique ids and full text', () => {
    expect(LESSONS.length).toBeGreaterThanOrEqual(30);
    expect(new Set(LESSONS.map((l) => l.id)).size).toBe(LESSONS.length);
    for (const l of LESSONS) {
      expect(l.goal.length).toBeGreaterThan(10);
      expect(l.steps.length).toBeGreaterThan(0);
      expect(l.observe.length).toBeGreaterThan(0);
    }
  });

  it('searches titles, topics and goals', () => {
    expect(searchLessons('nand').map((l) => l.id)).toContain('nand-gate');
    expect(searchLessons('zzzz')).toEqual([]);
  });

  it.each(LESSONS.map((l) => [l.id, l] as const))('%s is tidy and wired as declared', (_id, lesson) => {
    const doc = buildLessonDocument(lesson);

    // no overlapping parts
    const boxes = doc.components.map(bodyBox);
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlap = a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
        expect(overlap, `${doc.components[i]!.id} overlaps ${doc.components[j]!.id}`).toBe(false);
      }
    }

    // no wire through the inside of a part body
    for (const w of doc.wires) {
      for (let s = 0; s + 1 < w.points.length; s++) {
        const p = w.points[s]!;
        const q = w.points[s + 1]!;
        for (const b of boxes) {
          const through =
            // 10 px margin: the relay's pins sit slightly inside its body outline
            Math.max(p.x, q.x) > b.x0 + 10 && Math.min(p.x, q.x) < b.x1 - 10 && Math.max(p.y, q.y) > b.y0 + 10 && Math.min(p.y, q.y) < b.y1 - 10;
          expect(through, `${w.id} crosses a part`).toBe(false);
        }
      }
    }

    // electrical nets are exactly the declared ones
    const netlist = compileNetlist(doc.components, doc.wires);
    expect(netlist.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const nodeOfNet = new Map<number, string>();
    const declared = new Set<string>();
    for (const net of lesson.nets) {
      const nodes = new Set(net.map((p) => netlist.pinToNode[p.replace('.', ':')]));
      expect(nodes.size, `net ${net.join(' ')} is not joined`).toBe(1);
      const node = [...nodes][0]!;
      net.forEach((p) => declared.add(p.replace('.', ':')));
      if (node === 0) continue;
      expect(nodeOfNet.get(node), `nets merged: ${net.join(' ')}`).toBeUndefined();
      nodeOfNet.set(node, net.join(' '));
    }
    for (const c of doc.components) {
      for (const pin of getAllWorldPins(c)) {
        const k = `${c.id}:${pin.pinId}`;
        if (declared.has(k)) continue;
        const node = netlist.pinToNode[k]!;
        if (node !== 0) expect(netlist.nodePins[node], `${k} is connected by accident`).toEqual([k]);
      }
    }

    // survives save / load
    const again = parseCircuitFile(JSON.stringify(serializeCircuitFile(doc, compileNetlist(doc.components, doc.wires)))).document;
    expect(again.components.length).toBe(doc.components.length);
    expect(again.wires.length).toBe(doc.wires.length);
  });
});
