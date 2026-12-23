import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { routeOrthogonalWire } from '../../src/canvas/router.ts';
import { getAllWorldPins } from '../../src/engine/catalog.ts';
import { compileNetlist, isPointOnSegment } from '../../src/engine/netlist.ts';
import type { CircuitDocument, PlacedComponent, Point, WireSegment } from '../../src/engine/types.ts';

const AUTOSAVE_KEY = 'eleclyra.autosave.v1';
const storage = new Map<string, string>();
let store: typeof import('../../src/store/circuitStore.ts').useCircuitStore;

const fakeStorage = {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
  removeItem: (k: string) => void storage.delete(k),
};

const resistor = (id: string, x: number, y: number): PlacedComponent => ({
  id,
  type: 'resistor',
  label: id,
  x,
  y,
  rotation: 0,
  props: { resistance: 1000 },
});
const wire = (id: string, ...pts: Array<[number, number]>): WireSegment => ({
  id,
  points: pts.map(([x, y]) => ({ x, y })),
});
const board = (components: PlacedComponent[], wires: WireSegment[] = []): CircuitDocument => ({
  version: 1,
  name: 'test',
  components,
  wires,
  probes: [{ id: 'ch1', label: 'CH1', color: '#00f0ff', targetKey: null, enabled: true, vDiv: 2, offset: 0 }],
});

const state = () => store.getState();
const doc = () => state().document;
const load = (d: CircuitDocument) => state().importDocument(d);
const pinNode = (key: string) => compileNetlist(doc().components, doc().wires).pinToNode[key];
const wireNode = (id: string) => compileNetlist(doc().components, doc().wires).wireToNode[id];
const isOrthogonal = (pts: Point[]) => pts.every((p, i) => i === 0 || p.x === pts[i - 1]!.x || p.y === pts[i - 1]!.y);

beforeAll(async () => {
  vi.stubGlobal('window', { localStorage: fakeStorage, innerWidth: 1600 });
  vi.stubGlobal('localStorage', fakeStorage);
  storage.set(AUTOSAVE_KEY, JSON.stringify({ ...board([resistor('saved', 20, 40)]), activePresetId: 'custom' }));
  store = (await import('../../src/store/circuitStore.ts')).useCircuitStore;
});

beforeEach(() => load(board([])));

describe('autosave', () => {
  it('restores the saved circuit at startup', () => {
    // the import in beforeEach is undoable, so the first history entry is what was restored
    expect(state().undoStack[0]!.components.map((c) => c.id)).toEqual(['saved']);
  });

  it('writes after a short pause and skips documents that are too big', () => {
    vi.useFakeTimers();
    load(board([resistor('r1', 0, 0)]));
    vi.advanceTimersByTime(600);
    expect(JSON.parse(storage.get(AUTOSAVE_KEY)!).components[0].id).toBe('r1');
    state().updateComponentProp('r1', 'blob', 'x'.repeat(2_100_000));
    vi.advanceTimersByTime(600);
    expect(storage.get(AUTOSAVE_KEY)!.length).toBeLessThan(10_000);
    vi.useRealTimers();
  });
});

describe('wires follow parts', () => {
  const wired = () =>
    board([resistor('r1', 0, 0)], [wire('w1', [-140, 0], [-40, 0]), wire('w2', [40, 0], [140, 0])]);

  it('stays connected and orthogonal through a rotation', () => {
    load(wired());
    state().selectItems(['r1'], []);
    state().rotateSelected();
    expect(pinNode('r1:a')).toBe(wireNode('w1'));
    expect(pinNode('r1:b')).toBe(wireNode('w2'));
    expect(pinNode('r1:a')).not.toBe(pinNode('r1:b'));
    expect(doc().wires.every((w) => isOrthogonal(w.points))).toBe(true);
    expect(doc().wires[0]!.points[0]).toEqual({ x: -140, y: 0 });
  });

  it('keeps wires orthogonal while moving and restores them when dragged back', () => {
    load(wired());
    state().moveComponents([{ id: 'r1', x: 40, y: 60 }], true);
    state().moveComponents([{ id: 'r1', x: 40, y: 100 }], false);
    expect(doc().wires.every((w) => isOrthogonal(w.points))).toBe(true);
    expect(pinNode('r1:a')).toBe(wireNode('w1'));
    expect(pinNode('r1:b')).toBe(wireNode('w2'));
    state().moveComponents([{ id: 'r1', x: 0, y: 0 }], false);
    expect(doc().wires).toEqual(wired().wires);
  });

  it('does not pick up a loose wire end it is dragged past', () => {
    const loose = wire('w3', [120, -100], [120, 0]);
    load(board([resistor('r1', 0, 0)], [loose]));
    state().moveComponents([{ id: 'r1', x: 20, y: 0 }], true);
    for (let x = 40; x <= 200; x += 20) state().moveComponents([{ id: 'r1', x, y: 0 }], false);
    expect(doc().wires[0]).toEqual(loose);
  });

  it('keeps a T junction on a re-routed wire', () => {
    load(board([resistor('r1', 0, 0)], [wire('w1', [40, 0], [200, 0]), wire('w2', [100, 0], [100, -80])]));
    state().moveComponents([{ id: 'r1', x: 0, y: 100 }], true);
    expect(wireNode('w2')).toBe(wireNode('w1'));
    expect(pinNode('r1:b')).toBe(wireNode('w1'));
  });

  it('turns a selection as a group and returns after four turns', () => {
    const d = board([resistor('r1', 0, 0), resistor('r2', 200, 0)], [wire('w1', [40, 0], [160, 0])]);
    load(d);
    state().selectItems(['r1', 'r2'], ['w1']);
    state().rotateSelected();
    expect(doc().components[0]!.x).toBe(doc().components[1]!.x);
    expect(pinNode('r1:b')).toBe(pinNode('r2:a'));
    for (let i = 0; i < 3; i++) state().rotateSelected();
    expect(doc().components.map((c) => [c.x, c.y, c.rotation])).toEqual([[0, 0, 0], [200, 0, 0]]);
    expect(doc().wires).toEqual(d.wires);
  });
});

describe('router', () => {
  it('does not run a straight wire over the pins of a part in the way', () => {
    const parts = [resistor('r1', 0, 0), resistor('r2', 200, 0)];
    const path = routeOrthogonalWire({ x: 40, y: 0 }, { x: 240, y: 0 }, true, parts);
    expect(path[0]).toEqual({ x: 40, y: 0 });
    expect(path[path.length - 1]).toEqual({ x: 240, y: 0 });
    expect(isOrthogonal(path)).toBe(true);
    for (const pin of getAllWorldPins(parts[1]!).filter((p) => p.x === 160)) {
      expect(path.some((p, i) => i > 0 && isPointOnSegment(pin, path[i - 1]!, p))).toBe(false);
    }
  });
});

describe('undo', () => {
  it('covers property and label edits, coalescing typing', () => {
    load(board([resistor('r1', 0, 0)]));
    const before = state().undoStack.length;
    state().updateComponentLabel('r1', 'R');
    state().updateComponentLabel('r1', 'R9');
    state().updateComponentProp('r1', 'resistance', 4700);
    expect(state().undoStack.length).toBe(before + 2);
    state().undo();
    expect(doc().components[0]!.props.resistance).toBe(1000);
    expect(doc().components[0]!.label).toBe('R9');
    state().undo();
    expect(doc().components[0]!.label).toBe('r1');
  });

  it('records each toggle but not a held pushbutton', () => {
    load(board([{ ...resistor('s1', 0, 0), type: 'switch_spst', props: { closed: false } }]));
    const before = state().undoStack.length;
    state().updateComponentProp('s1', 'closed', true);
    state().updateComponentProp('s1', 'closed', false);
    state().updateComponentProp('s1', 'pressed', true);
    expect(state().undoStack.length).toBe(before + 2);
  });

  it('leaves an attached probe alone', () => {
    load(board([resistor('r1', 0, 0)]));
    state().moveComponents([{ id: 'r1', x: 100, y: 0 }], true);
    state().attachProbe(0, 'r1:a');
    state().undo();
    expect(doc().components[0]!.x).toBe(0);
    expect(doc().probes[0]!.targetKey).toBe('r1:a');
  });

  it('brings back the circuit a demo or blank board replaced', () => {
    load(board([resistor('mine', 0, 0)]));
    state().loadPreset('ac-rectifier-filter');
    state().undo();
    expect(doc().components.map((c) => c.id)).toEqual(['mine']);
    expect(state().activePresetId).toBe('custom');
    state().redo();
    expect(state().activePresetId).toBe('ac-rectifier-filter');
    state().undo();
    load(board([]));
    state().undo();
    expect(doc().components.map((c) => c.id)).toEqual(['mine']);
  });
});

describe('duplicate and paste', () => {
  it('copies the wires between the copied parts without touching the originals', () => {
    load(board([resistor('r1', 0, 0), resistor('r2', 200, 0)], [wire('w1', [40, 0], [160, 0])]));
    state().selectItems(['r1', 'r2'], []);
    state().duplicateSelected();
    expect(doc().components).toHaveLength(4);
    expect(doc().wires).toHaveLength(2);
    const [r1, , c1, c2] = doc().components;
    expect(pinNode(`${c1!.id}:b`)).toBe(pinNode(`${c2!.id}:a`));
    expect(pinNode(`${c1!.id}:b`)).not.toBe(pinNode(`${r1!.id}:b`));
    state().copySelected();
    state().pasteClipboard();
    expect(doc().components).toHaveLength(6);
    expect(new Set(doc().components.map((c) => c.label)).size).toBe(6);
  });
});
