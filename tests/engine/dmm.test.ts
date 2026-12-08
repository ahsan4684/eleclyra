import { describe, expect, it } from 'vitest';
import { applyDmmProbe, moveDmmRedLeadToJack, pickDmmTarget } from '../../src/canvas/dmmProbe.ts';
import { CatalogSearchEngine } from '../../src/catalog/searchIndex.ts';
import { getAllWorldPins } from '../../src/engine/catalog.ts';
import { DMM_MODE_LIST } from '../../src/engine/models/dmm.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
import { createEmptyProbes } from '../../src/engine/presets.ts';
import type { CircuitDocument, ComponentType, DmmTelemetry, PlacedComponent, PropValue } from '../../src/engine/types.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';

type Spec = [id: string, type: ComponentType, props?: Record<string, PropValue>];

/** Components are scattered so the straight two-point wires never run through a foreign pin. */
function build(specs: Spec[], links: Array<[string, string]>): CircuitDocument {
  const components: PlacedComponent[] = specs.map(([id, type, props], i) => ({
    id, type, label: id, x: i * 260, y: ((i * i * 130) % 970) + i * 10, rotation: 0, props: { ...(props ?? {}) },
  }));
  const pos = (key: string) => {
    const [cid, pid] = key.split(':');
    const p = getAllWorldPins(components.find((c) => c.id === cid)!).find((q) => q.pinId === pid)!;
    return { x: p.x, y: p.y };
  };
  const wires = links.map(([a, b], i) => ({ id: `w${i}`, points: [pos(a), pos(b)] }));
  return { version: 1, name: 'dmm', components, wires, probes: createEmptyProbes() };
}

function run(doc: CircuitDocument, seconds = 0.05, meterId = 'M'): DmmTelemetry {
  const kernel = new SimulationKernel(doc);
  let snap = kernel.getSnapshot();
  for (let t = 0; t < seconds - 1e-9; t += 0.002) snap = kernel.advance(0.002, 100, 5000);
  return snap.componentTelemetry[meterId]!.dmm!;
}

const meter = (mode: string): Spec => ['M', 'dmm', { mode, range: 'auto' }];

describe('digital multimeter', () => {
  it('DC volts reads a divider, including the 10 MΩ loading error', () => {
    const divider = (r: number) =>
      build(
        [['V', 'dc_source', { voltage: 10 }], ['R1', 'resistor', { resistance: r }], ['R2', 'resistor', { resistance: r }], ['G', 'ground'], meter('dcv')],
        [['V:pos', 'R1:a'], ['R1:b', 'R2:a'], ['R2:b', 'V:neg'], ['V:neg', 'G:gnd'], ['M:vp', 'R2:a'], ['M:com', 'R2:b']],
      );
    expect(run(divider(1000)).value).toBeCloseTo(5, 2);
    // 1 MΩ || 10 MΩ = 909.1 kΩ -> 4.762 V instead of 5 V
    expect(run(divider(1e6)).value).toBeCloseTo(4.762, 2);
  });

  it('DC amps in series shows the burden of the shunt', () => {
    const t = run(
      build(
        [['V', 'dc_source', { voltage: 5 }], ['R', 'resistor', { resistance: 100, maxPower: 5 }], ['G', 'ground'], meter('dca')],
        [['V:pos', 'M:ma'], ['M:com', 'R:a'], ['R:b', 'V:neg'], ['V:neg', 'G:gnd']],
      ),
    );
    expect(t.value).toBeCloseTo(5 / 101, 4); // 1 Ω shunt: 49.50 mA, not 50 mA
    expect(t.fuseBlown).toBe(false);
    expect(t.unit).toBe('mA');
  });

  it('measures resistance and reads OL on open leads', () => {
    for (const r of [47, 4700, 1e6]) {
      const t = run(build([['R', 'resistor', { resistance: r }], meter('ohms')], [['M:vp', 'R:a'], ['M:com', 'R:b']]));
      expect(Math.abs(t.value - r) / r).toBeLessThan(0.01);
    }
    expect(run(build([meter('ohms')], [])).text).toBe('OL');
  });

  it('reads wrong when measuring ohms on a live circuit', () => {
    const t = run(
      build(
        [['V', 'dc_source', { voltage: 5 }], ['R1', 'resistor', { resistance: 1000 }], ['R2', 'resistor', { resistance: 1000 }], ['G', 'ground'], meter('ohms')],
        [['V:pos', 'R1:a'], ['R1:b', 'R2:a'], ['R2:b', 'V:neg'], ['V:neg', 'G:gnd'], ['M:vp', 'R2:a'], ['M:com', 'R2:b']],
      ),
    );
    expect(t.overload || Math.abs(t.value - 500) > 100).toBe(true);
  });

  it('diode test shows Vf forward and OL reversed', () => {
    const d = (fwd: boolean) =>
      run(build([['D', 'diode'], meter('diode')], [['M:vp', fwd ? 'D:a' : 'D:k'], ['M:com', fwd ? 'D:k' : 'D:a']]));
    const f = d(true);
    expect(f.overload).toBe(false);
    expect(f.value).toBeGreaterThan(0.4);
    expect(f.value).toBeLessThan(0.85);
    expect(d(false).text).toBe('OL');
  });

  it('continuity beeps below 30 Ω only', () => {
    const c = (r: number) =>
      run(build([['R', 'resistor', { resistance: r }], meter('continuity')], [['M:vp', 'R:a'], ['M:com', 'R:b']]));
    expect(c(2).beeping).toBe(true);
    expect(c(220).beeping).toBe(false);
  });

  it('measures capacitance', () => {
    for (const c of [100e-9, 10e-6]) {
      const t = run(
        build([['C', 'capacitor', { capacitance: c }], meter('capacitance')], [['M:vp', 'C:a'], ['M:com', 'C:b']]),
        1,
      );
      expect(t.overload).toBe(false);
      expect(Math.abs(t.value - c) / c).toBeLessThan(0.15);
    }
  });

  it('reads true RMS and frequency of a sine, DC volts averages it out', () => {
    const sine = (mode: string) =>
      build(
        [['F', 'func_gen', { waveform: 'sine', amplitude: 5, frequency: 100, offset: 1 }], ['G', 'ground'], meter(mode)],
        [['F:neg', 'G:gnd'], ['M:vp', 'F:pos'], ['M:com', 'F:neg']],
      );
    const ac = run(sine('acv'), 0.2);
    expect(ac.value).toBeCloseTo(5 / Math.SQRT2, 1); // AC coupled: the 1 V offset is excluded
    expect(ac.frequency).toBeCloseTo(100, 0);
    expect(run(sine('frequency'), 0.2).value).toBeCloseTo(100, 0);
    expect(run(sine('dcv'), 0.2).value).toBeCloseTo(1, 1);
  });

  it('AC amps reads the RMS current', () => {
    const t = run(
      build(
        [['F', 'func_gen', { waveform: 'sine', amplitude: 5, frequency: 100 }], ['R', 'resistor', { resistance: 999 }], ['G', 'ground'], meter('aca')],
        [['F:pos', 'M:ma'], ['M:com', 'R:a'], ['R:b', 'F:neg'], ['F:neg', 'G:gnd']],
      ),
      0.2,
    );
    expect(t.value * 1000).toBeCloseTo(5 / Math.SQRT2, 1);
  });

  it('blows the fuse on a short across a supply, stays open, and can be replaced', () => {
    const doc = build(
      [['V', 'dc_source', { voltage: 5 }], ['G', 'ground'], meter('dca')],
      [['V:pos', 'M:ma'], ['M:com', 'V:neg'], ['V:neg', 'G:gnd']],
    );
    const kernel = new SimulationKernel(doc);
    let snap = kernel.getSnapshot();
    for (let i = 0; i < 25; i++) snap = kernel.advance(0.002, 100, 5000);
    const tel = snap.componentTelemetry.M!;
    expect(tel.dmm!.fuseBlown).toBe(true);
    expect(Math.abs(tel.pinCurrents[0]!)).toBeLessThan(1e-3);
    // Replace the fuse and remove the short
    const fixed: CircuitDocument = {
      ...doc,
      wires: doc.wires.slice(1),
      components: doc.components.map((c) => (c.id === 'M' ? { ...c, props: { ...c.props, fuseReset: 1 } } : c)),
    };
    kernel.loadDocument(fixed, false);
    for (let i = 0; i < 5; i++) snap = kernel.advance(0.002, 100, 5000);
    expect(snap.componentTelemetry.M!.dmm!.fuseBlown).toBe(false);
  });

  it('stays finite for 200 steps with floating or half-connected probes in every mode', () => {
    for (const mode of DMM_MODE_LIST) {
      for (const links of [[], [['M:vp', 'V:pos']]] as Array<Array<[string, string]>>) {
        const kernel = new SimulationKernel(build([['V', 'dc_source'], ['G', 'ground'], meter(mode)], [['V:neg', 'G:gnd'], ...links]));
        for (let i = 0; i < 200; i++) {
          const snap = kernel.advance(0.0005, 20, 5000);
          expect(snap.converged, mode).toBe(true);
          const tel = snap.componentTelemetry.M!;
          const nums = [...tel.pinCurrents, tel.powerWatts, tel.dmm!.value, tel.dmm!.raw, tel.dmm!.frequency];
          expect(nums.every(Number.isFinite), mode).toBe(true);
          expect(tel.dmm!.text).not.toMatch(/NaN|Infinity/);
        }
      }
    }
  });

  it('is found in the catalog by its everyday names', () => {
    const engine = new CatalogSearchEngine();
    for (const query of ['multimeter', 'dmm', 'voltmeter', 'ammeter']) {
      expect(engine.search({ query, limit: 10 }).parts.some((p) => p.archetype === 'dmm'), query).toBe(true);
    }
  });
});

describe('probe-with-DMM tool', () => {
  const base = () =>
    build(
      [['V', 'dc_source', { voltage: 9 }], ['R1', 'resistor', { resistance: 1000 }], ['R2', 'resistor', { resistance: 2000 }], ['G', 'ground']],
      [['V:pos', 'R1:a'], ['R1:b', 'R2:a'], ['R2:b', 'V:neg'], ['V:neg', 'G:gnd']],
    );
  let n = 0;
  const probe = (doc: CircuitDocument, step: 'red' | 'black', key: string, preferredIds: string[] = []) => {
    const [cid, pid] = key.split(':');
    const p = getAllWorldPins(doc.components.find((c) => c.id === cid)!).find((q) => q.pinId === pid)!;
    return applyDmmProbe(doc, {
      step,
      target: pickDmmTarget(p, doc)!,
      preferredIds,
      makeId: (prefix) => `${prefix}_${++n}`,
      newLabel: () => 'DMM1',
    })!;
  };

  it('creates a meter, wires both leads without merging other nets, and reads the voltage', () => {
    const doc = base();
    const red = probe(doc, 'red', 'R2:a');
    const both = probe(red.doc, 'black', 'R2:b', [red.meterId]);
    const before = compileNetlist(doc.components, doc.wires).pinToNode;
    const after = compileNetlist(both.doc.components, both.doc.wires).pinToNode;
    const keys = Object.keys(before);
    for (const a of keys) for (const b of keys) expect(after[a] === after[b], `${a} ${b}`).toBe(before[a] === before[b]);
    expect(after[`${red.meterId}:vp`]).toBe(after['R2:a']);
    expect(after[`${red.meterId}:com`]).toBe(after['R2:b']);
    expect(run(both.doc, 0.05, red.meterId).value).toBeCloseTo(6, 2);

    // Re-probing moves the red lead instead of shorting two nodes together
    const moved = probe(both.doc, 'red', 'R1:a', [red.meterId]);
    expect(moved.doc.components.length).toBe(both.doc.components.length);
    expect(moved.doc.wires.length).toBe(both.doc.wires.length);
    expect(run(moved.doc, 0.05, red.meterId).value).toBeCloseTo(9, 2);

    // Switching to current mode: the lead can be re-plugged into the A jack
    const amps = {
      ...moved.doc,
      components: moved.doc.components.map((c) => (c.id === red.meterId ? { ...c, props: { ...c.props, mode: 'dca' } } : c)),
    };
    const plugged = moveDmmRedLeadToJack(amps, red.meterId)!;
    const nets = compileNetlist(plugged.components, plugged.wires).pinToNode;
    expect(nets[`${red.meterId}:ma`]).toBe(nets['R1:a']);
    expect(nets[`${red.meterId}:vp`]).not.toBe(nets['R1:a']);
  });
});
