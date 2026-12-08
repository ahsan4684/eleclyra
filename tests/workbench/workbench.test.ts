import { describe, expect, it } from 'vitest';
import { compileNetlist } from '../../src/engine/netlist.ts';
import type { CircuitDocument, ComponentType, PropValue } from '../../src/engine/types.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';
import { adapterLandingOrigin } from '../../src/workbench/boards.ts';
import { type CompiledBench, compileBench, endpointNet, METER_ID } from '../../src/workbench/compile.ts';
import {
  addBoard,
  addBridge,
  addJoint,
  addTrace,
  addExtraPad,
  addWire,
  findPadAtPoint,
  movePart,
  type OpResult,
  placePart,
  removeJoint,
  solderAll,
  toggleCut,
} from '../../src/workbench/model.ts';
import { packageBenchAsIc } from '../../src/workbench/packageIc.ts';
import { parseBench, serializeBench } from '../../src/workbench/serialize.ts';
import { type BenchDoc, emptyBenchDoc } from '../../src/workbench/types.ts';
import type { Rotation } from '../../src/workbench/units.ts';

function ok(r: OpResult): BenchDoc {
  if (!r.ok) throw new Error(r.error);
  return r.doc;
}

const hole = (c: number, r: number) => ({ x: c * 254, y: r * 254 });
const pad = (c: number, r: number) => `b1:c${c}r${r}`;

function put(
  doc: BenchDoc,
  type: ComponentType,
  props: Record<string, PropValue>,
  footprintId: string,
  at: { x: number; y: number },
  rotation: Rotation = 0,
): BenchDoc {
  return ok(placePart(doc, { type, props, footprintId }, at, rotation));
}

/** 5 V source -> 330 ohm -> red LED -> jumper back, laid out vertically on stripboard rows. */
function ledBench(): BenchDoc {
  let d = ok(addBoard(emptyBenchDoc(), { kind: 'stripboard' }));
  d = put(d, 'dc_source', { voltage: 5 }, 'TERM-2', hole(3, 2), 90); // rows 2 / 4
  d = put(d, 'resistor', { resistance: 330, maxPower: 0.5 }, 'AXIAL-400', hole(8, 2), 90); // rows 2 / 6
  d = put(d, 'led', { color: 'red', maxCurrentMa: 35 }, 'RADIAL-100', hole(13, 6), 90); // rows 6 / 7
  return ok(addWire(d, pad(18, 7), pad(18, 4)));
}

function simulate(components: CircuitDocument['components'], wires: CircuitDocument['wires'], customIcs = {}) {
  const kernel = new SimulationKernel({ version: 1, name: 't', components, wires, probes: [], customIcs });
  return kernel.advance(0.005, 60, 2000);
}

/** The engine's netlist must group the pins exactly like the bench does: no extra shorts, no lost links. */
function expectFaithfulNetlist(c: CompiledBench): void {
  const netlist = compileNetlist(c.components, c.wires);
  const nodes = c.nets.filter((n) => n.length > 0).map((keys) => new Set(keys.map((k) => netlist.pinToNode[k])));
  for (const n of nodes) expect(n.size).toBe(1);
  expect(new Set(nodes.map((n) => [...n][0])).size).toBe(nodes.length);
}

describe('connectivity rules', () => {
  it('an unsoldered pin is not connected', () => {
    const d = ledBench();
    const c = compileBench(d);
    expect(endpointNet(d, c, '@p2.0')).not.toBe(endpointNet(d, c, pad(8, 2)));
    expect(c.diagnostics.some((x) => x.code === 'open-pins')).toBe(true);
    const snap = simulate(c.components, c.wires);
    expect(Math.abs(snap.componentTelemetry.p3!.pinCurrents[0] ?? 0)).toBeLessThan(1e-6);
  });

  it('soldering on stripboard conducts the expected LED current, desoldering stops it', () => {
    let d = ok(solderAll(ledBench()));
    const c = compileBench(d);
    expectFaithfulNetlist(c);
    expect(endpointNet(d, c, pad(0, 2))).toBe(endpointNet(d, c, '@p2.0'));
    const snap = simulate(c.components, c.wires);
    const v = (ep: string) => snap.nodeVoltages[snap.netlist.pinToNode[c.nets[endpointNet(d, c, ep)!]![0]!]!]!;
    const drop = v(pad(0, 2)) - v(pad(0, 6));
    const i = Math.abs(snap.componentTelemetry.p3!.pinCurrents[0]!);
    expect(i).toBeGreaterThan(0.007);
    expect(i).toBeLessThan(0.012);
    expect(i).toBeCloseTo(drop / 330, 4);

    d = ok(removeJoint(d, 'p3', 0));
    const open = compileBench(d);
    const off = simulate(open.components, open.wires);
    expect(Math.abs(off.componentTelemetry.p3!.pinCurrents[0] ?? 0)).toBeLessThan(1e-6);
  });

  it('a track cut splits a strip and a cold joint adds resistance', () => {
    let d = ok(solderAll(ledBench()));
    d = ok(toggleCut(d, pad(5, 2)));
    const c = compileBench(d);
    expect(endpointNet(d, c, pad(0, 2))).not.toBe(endpointNet(d, c, pad(9, 2)));
    d = ok(toggleCut(d, pad(5, 2)));
    d = ok(addJoint(d, 'p2', 0, 'cold'));
    const cold = compileBench(d);
    expectFaithfulNetlist(cold);
    const i = Math.abs(simulate(cold.components, cold.wires).componentTelemetry.p3!.pinCurrents[0]!);
    expect(i).toBeLessThan(0.002);
    expect(i).toBeGreaterThan(0.0002);
  });

  it('breadboard columns connect without solder; the ravine separates them', () => {
    const d = ok(addBoard(emptyBenchDoc(), { kind: 'breadboard' }));
    const c0 = compileBench(ok(addWire(ok(addWire(d, 'b1:c3r0', 'b1:c8r0')), 'b1:c3r4', 'b1:c3r5')));
    expect(c0.groupNet.get('b1|col|3|0')).toBe(c0.groupNet.get('b1|col|8|0'));
    expect(c0.groupNet.get('b1|col|3|0')).toBe(c0.groupNet.get('b1|col|3|1'));
    const c1 = compileBench(ok(addWire(d, 'b1:c3r0', 'b1:c3r5')));
    const c2 = compileBench(ok(addWire(d, 'b1:t0c0', 'b1:t0c9')));
    expect(c1.groupNet.size).toBe(2);
    expect(c2.groupNet.size).toBe(1);
  });

  it('solder bridges join adjacent pads only; perfboard holes are isolated', () => {
    let d = ok(addBoard(emptyBenchDoc(), { kind: 'perfboard' }));
    expect(addBridge(d, pad(1, 1), pad(5, 1)).ok).toBe(false);
    d = ok(addBridge(d, pad(1, 1), pad(2, 1)));
    const c = compileBench(d);
    expect(endpointNet(d, c, pad(1, 1))).toBe(endpointNet(d, c, pad(2, 1)));
    expect(endpointNet(d, c, pad(3, 1))).toBeUndefined();
  });

  it('PCB traces connect their two pads', () => {
    let d = ok(addBoard(emptyBenchDoc(), { kind: 'pcb' }));
    d = ok(addExtraPad(d, 'b1', { x: 500, y: 500 }));
    d = ok(addExtraPad(d, 'b1', { x: 2000, y: 500 }));
    expect(findPadAtPoint(d, 1200, 1200)).toBeNull();
    expect(findPadAtPoint(d, 520, 490)?.key).toBe('b1:p500_500');
    d = ok(addTrace(d, 'b1:p500_500', 'b1:p2000_500'));
    const c = compileBench(d);
    expect(endpointNet(d, c, 'b1:p500_500')).toBe(endpointNet(d, c, 'b1:p2000_500'));
  });

  it('rejects overlapping parts and pulls joints apart on move', () => {
    const d = ok(solderAll(ledBench()));
    expect(placePart(d, { type: 'resistor', props: {}, footprintId: 'AXIAL-400' }, hole(8, 2), 90).ok).toBe(false);
    const moved = ok(movePart(d, 'p2', hole(20, 8)));
    expect(moved.joints.some((j) => j.partId === 'p2')).toBe(false);
  });

  it('SOIC-8 soldered on its adapter breaks out every pin to a header hole', () => {
    let d = ok(addBoard(emptyBenchDoc(), { kind: 'adapter', adapterFor: 'SOIC-8' }));
    const origin = adapterLandingOrigin(d.boards[0]!)!;
    d = put(d, 'timer_555', {}, 'SOIC-8', { x: origin.x + 60, y: origin.y - 40 });
    expect(d.parts[0]).toMatchObject(origin);
    const before = compileBench(ok(addWire(d, 'b1:H1', 'b1:H8')));
    expect(before.leadNet.get('p1.0')).not.toBe(before.groupNet.get('b1|adp|1'));
    d = ok(solderAll(d));
    expect(d.joints).toHaveLength(8);
    d = ok(addWire(d, 'b1:H1', 'b1:H8'));
    const c = compileBench(d);
    for (let pin = 0; pin < 8; pin++) expect(endpointNet(d, c, `b1:H${pin + 1}`)).toBe(c.leadNet.get(`p1.${pin}`));
    expect(c.pinRefs.get('p1.0')!.pinId).toBe('gnd');
    expect(c.pinRefs.get('p1.7')!.pinId).toBe('vcc');
  });

  it('the two bench probes drive the real multimeter model', () => {
    const d = ok(solderAll(ledBench()));
    const volts = compileBench(d, {}, { meter: { red: pad(0, 2), black: pad(0, 4), mode: 'dcv' } });
    expectFaithfulNetlist(volts);
    const reading = simulate(volts.components, volts.wires).componentTelemetry[METER_ID]!.dmm!;
    expect(reading.value).toBeCloseTo(5, 1);
  });

  it('routes a dense mix of multi-pin parts without accidental shorts', () => {
    let d = ok(addBoard(emptyBenchDoc(), { kind: 'perfboard', cols: 60, rows: 40 }));
    d = put(d, 'timer_555', {}, 'DIP-8', hole(2, 2));
    d = put(d, 'timer_555', {}, 'DIP-8', hole(10, 2));
    d = put(d, 'npn_bjt', {}, 'TO-92', hole(18, 4));
    d = put(d, 'dmm', {}, 'TERM-3', hole(26, 4));
    d = put(d, 'ground', {}, 'TERM-1', hole(40, 4));
    d = put(d, 'opamp', {}, 'DIP-8', hole(2, 14));
    const ends = d.parts.flatMap((p, k) => (k === 4 ? ['@p5.0'] : [0, 1, 2].map((i) => `@${p.id}.${i}`)));
    for (let i = 0; i + 4 < ends.length; i += 3) d = ok(addWire(d, ends[i]!, ends[i + 4]!));
    expectFaithfulNetlist(compileBench(d));
  });
});

describe('package as Custom IC', () => {
  it('exposes the free ends and behaves like the soldered circuit', () => {
    const d = ok(solderAll(ledBench()));
    const packed = packageBenchAsIc(d, ['p2', 'p3'], 'Indicator', {}, 'ic_t');
    if ('error' in packed) throw new Error(packed.error);
    expect(packed.ic.pins).toHaveLength(2);
    const [a, k] = packed.ic.pins;
    const snap = simulate(
      [
        { id: 'v', type: 'dc_source', label: 'V', x: -400, y: 0, rotation: 0, props: { voltage: 5 } },
        { id: 'u', type: 'custom_ic', label: 'U', x: 0, y: 0, rotation: 0, props: { customIcId: 'ic_t' } },
      ],
      [
        { id: 'w1', points: [{ x: -400, y: -40 }, { x: -400, y: -400 }, { x: a!.dx, y: -400 }, { x: a!.dx, y: a!.dy }] },
        { id: 'w2', points: [{ x: -400, y: 40 }, { x: -400, y: 400 }, { x: k!.dx, y: 400 }, { x: k!.dx, y: k!.dy }] },
      ],
      { ic_t: packed.ic },
    );
    const i = Math.max(...snap.componentTelemetry.u!.pinCurrents.map(Math.abs));
    expect(i).toBeGreaterThan(0.007);
    expect(i).toBeLessThan(0.012);
  });
});

describe('save / load', () => {
  it('round-trips a bench', () => {
    const d = ok(solderAll(ledBench()));
    const back = parseBench(serializeBench(d));
    expect(back).toEqual({ doc: d });
  });

  it.each([
    ['not json', 'nope{'],
    ['wrong schema', JSON.stringify({ schema: 'x' })],
    ['too large', ' '.repeat(1_000_001)],
  ])('rejects %s', (_n, text) => {
    expect(parseBench(text)).toHaveProperty('error');
  });

  it('rejects hostile field values', () => {
    const good = serializeBench(ok(solderAll(ledBench())));
    const mutate = (fn: (raw: Record<string, any>) => void) => {
      const raw = JSON.parse(good) as Record<string, any>;
      fn(raw);
      return parseBench(JSON.stringify(raw));
    };
    expect(mutate((r) => (r.parts[0].type = 'toString'))).toHaveProperty('error');
    expect(mutate((r) => (r.parts[0].footprintId = 'DIP-999999'))).toHaveProperty('error');
    expect(mutate((r) => (r.parts[0].props = { nested: { a: 1 } }))).toHaveProperty('error');
    expect(mutate((r) => (r.parts[0].x = 1e30))).toHaveProperty('error');
    expect(mutate((r) => (r.parts = new Array(5000).fill(r.parts[0])))).toHaveProperty('error');
    expect(mutate((r) => (r.parts[1].id = r.parts[0].id))).toHaveProperty('error');
    expect(parseBench(good.replace('"voltage": 5', '"__proto__": 5'))).toHaveProperty('error');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const dangling = mutate((r) => r.wires.push({ id: 'w9', a: '@zz.0', b: 'b9:c0r0', color: 'url(x)', ohms: 0 }));
    expect('doc' in dangling && dangling.doc.wires).toHaveLength(1);
  });
});
