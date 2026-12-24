import { describe, expect, it } from 'vitest';
import { acAnalysis, linearise, transferFunction } from '../../src/analysis/ac.ts';
import { acUnsupportedParts, AC_SUPPORTED_TYPES, asDcComponent, listNets, prepareCircuit, solveDc } from '../../src/analysis/common.ts';
import { toCsv } from '../../src/analysis/csv.ts';
import { dcSweep, operatingPoint } from '../../src/analysis/dc.ts';
import { spectrum } from '../../src/analysis/fft.ts';
import { decimate, formatSI, parseSI } from '../../src/analysis/plotMath.ts';
import { toleranceAnalysis } from '../../src/analysis/tolerance.ts';
import { fftAnalysis } from '../../src/analysis/transient.ts';
import { getComponentDef, getWorldPinPosition } from '../../src/engine/catalog.ts';
import type { CircuitDocument, ComponentType, PlacedComponent, PropValue } from '../../src/engine/types.ts';

type Part = [id: string, type: ComponentType, props?: Record<string, PropValue>];

/** Places parts far apart and joins the named pins ("R1.a") with straight wires. "0" means ground. */
function circuit(parts: Part[], nets: string[][]): CircuitDocument {
  const components: PlacedComponent[] = [...parts, ['gnd', 'ground'] as Part].map(([id, type, props], i) => ({
    id,
    type,
    label: id,
    x: i * 1000 + i * i * 20,
    y: i * i * 740,
    rotation: 0,
    props: { ...getComponentDef({ id, type, label: id, x: 0, y: 0, rotation: 0, props: {} }).defaultProps, ...props },
  }));
  const at = (ref: string) => {
    const [id, pin] = ref === '0' ? ['gnd', 'gnd'] : ref.split('.');
    const point = getWorldPinPosition(components.find((c) => c.id === id)!, pin!);
    if (!point) throw new Error(`no pin ${ref}`);
    return point;
  };
  const wires = nets.flatMap((refs, n) => refs.slice(1).map((ref, k) => ({ id: `w${n}_${k}`, points: [at(refs[0]!), at(ref)] })));
  return { version: 1, name: 't', components, wires, probes: [] };
}

const node = (doc: CircuitDocument, ref: string): number => {
  const [id, pin] = ref.split('.');
  return prepareCircuit(doc).netlist.pinToNode[`${id}:${pin}`]!;
};

const ac = (doc: CircuitDocument, out: string, sourceId = 'V1', fStart = 1, fStop = 1e6) =>
  acAnalysis({ doc, sourceId, outNode: node(doc, out), fStart, fStop, pointsPerDecade: 30 });

const lowPass = () =>
  circuit(
    [
      ['V1', 'func_gen', { waveform: 'sine', amplitude: 2, frequency: 1000, offset: 0 }],
      ['R1', 'resistor', { resistance: 1000 }],
      ['C1', 'capacitor', { capacitance: 100e-9 }],
    ],
    [['V1.pos', 'R1.a'], ['R1.b', 'C1.a'], ['C1.b', 'V1.neg', '0']],
  );

const F3 = 1 / (2 * Math.PI * 1000 * 100e-9);

describe('AC analysis against analytic answers', () => {
  it('RC low-pass: -3 dB and -45 degrees at 1/(2πRC)', () => {
    const r = ac(lowPass(), 'C1.a');
    expect(r.gainDb[0]).toBeCloseTo(0, 2);
    expect(r.lowCorner).toBeNull();
    expect(r.highCorner!.freq / F3).toBeCloseTo(1, 3);
    expect(r.highCorner!.phaseDeg).toBeCloseTo(-45, 1);
    // At 1 MHz the capacitor's 20 mΩ ESR adds its zero back: -atan(ω(R+esr)C) + atan(ω·esr·C)
    const w = 2 * Math.PI * 1e6 * 100e-9;
    expect(r.phaseDeg.at(-1)).toBeCloseTo(((Math.atan(w * 0.02) - Math.atan(w * 1000.02)) * 180) / Math.PI, 2);
  });

  it('CR high-pass has the lower corner with +45 degrees', () => {
    const doc = circuit(
      [['V1', 'dc_source'], ['C1', 'capacitor', { capacitance: 100e-9 }], ['R1', 'resistor', { resistance: 1000 }]],
      [['V1.pos', 'C1.a'], ['C1.b', 'R1.a'], ['R1.b', 'V1.neg', '0']],
    );
    const r = ac(doc, 'R1.a');
    expect(r.lowCorner!.freq / F3).toBeCloseTo(1, 3);
    expect(r.lowCorner!.phaseDeg).toBeCloseTo(45, 1);
    expect(r.highCorner).toBeNull();
  });

  it('series RLC peaks at the resonant frequency with gain Q', () => {
    const doc = circuit(
      [
        ['V1', 'dc_source'],
        ['R1', 'resistor', { resistance: 10 }],
        ['L1', 'inductor', { inductance: 10e-3, dcr: 0.005 }],
        ['C1', 'capacitor', { capacitance: 1e-6 }],
      ],
      [['V1.pos', 'R1.a'], ['R1.b', 'L1.a'], ['L1.b', 'C1.a'], ['C1.b', 'V1.neg', '0']],
    );
    const r = acAnalysis({ doc, sourceId: 'V1', outNode: node(doc, 'C1.a'), fStart: 100, fStop: 10_000, pointsPerDecade: 500 });
    const f0 = 1 / (2 * Math.PI * Math.sqrt(10e-3 * 1e-6));
    expect(r.peak.freq / f0).toBeCloseTo(1, 2);
    const q = Math.sqrt(10e-3 / 1e-6) / (10 + 0.005 + 0.02);
    expect(10 ** (r.peak.gainDb / 20) / q).toBeCloseTo(1, 1);
  });

  it('non-inverting and inverting op-amp stages', () => {
    const parts: Part[] = [
      ['V1', 'dc_source', { voltage: 0.1 }],
      ['U1', 'opamp'],
      ['Rg', 'resistor', { resistance: 1000 }],
      ['Rf', 'resistor', { resistance: 10_000 }],
    ];
    const nonInv = circuit(parts, [['V1.pos', 'U1.inp'], ['U1.inn', 'Rg.a', 'Rf.a'], ['U1.out', 'Rf.b'], ['Rg.b', 'V1.neg', '0']]);
    const a = ac(nonInv, 'U1.out');
    expect(10 ** (a.gainDb[0]! / 20)).toBeCloseTo(11, 2);
    expect(a.phaseDeg[0]).toBeCloseTo(0, 3);

    const inv = circuit(parts, [['V1.pos', 'Rg.a'], ['Rg.b', 'U1.inn', 'Rf.a'], ['U1.out', 'Rf.b'], ['U1.inp', 'V1.neg', '0']]);
    const b = ac(inv, 'U1.out');
    expect(10 ** (b.gainDb[0]! / 20)).toBeCloseTo(10, 2);
    expect(Math.abs(b.phaseDeg[0]!)).toBeCloseTo(180, 3);
  });

  it('common-emitter gain matches gm·Rc and the slope of the DC transfer curve', () => {
    const doc = circuit(
      [['VCC', 'dc_source', { voltage: 12 }], ['VB', 'dc_source', { voltage: 0.7 }], ['RC', 'resistor', { resistance: 2200 }], ['Q1', 'npn_bjt']],
      [['VCC.pos', 'RC.a'], ['RC.b', 'Q1.c'], ['VB.pos', 'Q1.b'], ['VCC.neg', 'VB.neg', 'Q1.e', '0']],
    );
    const r = ac(doc, 'Q1.c', 'VB');
    const gain = 10 ** (r.gainDb[0]! / 20);
    expect(Math.abs(r.phaseDeg[0]!)).toBeCloseTo(180, 3);

    const op = operatingPoint(doc);
    const ic = op.parts.find((p) => p.id === 'RC')!.pins[0]!.current;
    const analytic = ((ic / 0.02585) * 2200) / (1 + (ic * 2200) / 100);
    expect(gain / analytic).toBeGreaterThan(0.93);
    expect(gain / analytic).toBeLessThan(1.07);

    const sweep = dcSweep({ doc, compId: 'VB', start: 0.6999, stop: 0.7001, points: 3, log: false, nodes: [node(doc, 'Q1.c')] });
    const y = sweep.voltages[0]!.y;
    expect(gain / Math.abs((y[2]! - y[0]!) / 0.0002)).toBeCloseTo(1, 3);
  });

  /**
   * Every supported two/three/multi pin part, fed through a resistor per pin: the AC gain near 0 Hz must equal the
   * slope of the DC solution. This checks each small-signal stamp against the simulator's own large-signal model.
   */
  it('near 0 Hz every supported part matches the slope of the DC solution', () => {
    const skip = new Set<ComponentType>([
      'ground', 'logic_probe', 'custom_ic', 'mcu_rv32', 'mcu_avr', 'mcu_rp2040', 'dc_source', 'func_gen', 'battery',
    ]);
    const bad: string[] = [];
    for (const type of AC_SUPPORTED_TYPES) {
      if (skip.has(type)) continue;
      const def = getComponentDef({ id: 'X', type, label: 'X', x: 0, y: 0, rotation: 0, props: {} });
      const fed = def.pins.slice(0, -1);
      const doc = circuit(
        [['V1', 'dc_source', { voltage: 3 }], ['X', type], ...fed.map((_, i): Part => [`R${i}`, 'resistor', { resistance: 1000 * (i + 1) ** 2 }])],
        [
          ['V1.pos', ...fed.map((_, i) => `R${i}.a`)],
          ...fed.map((pin, i) => [`R${i}.b`, `X.${pin.id}`]),
          ['V1.neg', `X.${def.pins.at(-1)!.id}`, '0'],
        ],
      );
      const p = prepareCircuit(doc);
      const solve = (volts: number) =>
        solveDc(p, p.flat.map((c) => asDcComponent(c.id === 'V1' ? { ...c, props: { voltage: volts } } : c)));
      const model = linearise(p, solve(3), 'V1');
      const lo = solve(2.999).res.nodeVoltages;
      const hi = solve(3.001).res.nodeVoltages;
      for (const net of listNets(p)) {
        const h = transferFunction(model, net.node)(1e-7);
        const slope = (hi[net.node]! - lo[net.node]!) / 0.002;
        if (!Number.isFinite(h.re) || Math.abs(h.re - slope) > 0.01 + 0.01 * Math.abs(slope)) {
          bad.push(`${type} net ${net.label}: ac ${h.re} dc ${slope}`);
        }
      }
    }
    expect(bad).toEqual([]);
  }, 30_000);

  it('names unsupported parts instead of returning numbers, and ignores unwired ones', () => {
    const base = lowPass();
    const orphan = circuit([['V1', 'dc_source'], ['U9', 'comparator']], [['V1.neg', '0']]);
    expect(acUnsupportedParts(prepareCircuit(orphan))).toEqual([]);
    expect(acUnsupportedParts(prepareCircuit(base))).toEqual([]);

    const wired = circuit(
      [['V1', 'dc_source'], ['U1', 'comparator'], ['G1', 'gate_and'], ['R1', 'resistor']],
      [['V1.pos', 'U1.inp', 'G1.a', 'R1.a'], ['V1.neg', 'R1.b', '0']],
    );
    expect(acUnsupportedParts(prepareCircuit(wired)).map((u) => u.label).sort()).toEqual(['G1', 'U1']);
    expect(() => ac(wired, 'R1.a')).toThrow(/cannot model: .*U1/);
    expect(operatingPoint(wired).warnings.join(' ')).toMatch(/G1: digital logic is not simulated/);
  });
});

describe('DC operating point and sweep', () => {
  const divider = () =>
    circuit(
      [['V1', 'dc_source', { voltage: 10 }], ['R1', 'resistor', { resistance: 1000 }], ['R2', 'resistor', { resistance: 3000 }]],
      [['V1.pos', 'R1.a'], ['R1.b', 'R2.a'], ['R2.b', 'V1.neg', '0']],
    );

  it('tabulates the divider', () => {
    const r = operatingPoint(divider());
    expect(r.nets.map((n) => n.voltage).sort((a, b) => a - b)).toEqual([expect.closeTo(7.5, 5), expect.closeTo(10, 5)]);
    const r2 = r.parts.find((p) => p.id === 'R2')!;
    expect(r2.vAcross).toBeCloseTo(7.5, 5);
    expect(r2.pins[0]!.current).toBeCloseTo(0.0025, 8);
    expect(r2.power).toBeCloseTo(0.01875, 7);
    expect(r.warnings).toEqual([]);
  });

  it('sweeps a source and a resistor', () => {
    const doc = divider();
    const out = node(doc, 'R2.a');
    const v = dcSweep({ doc, compId: 'V1', start: 0, stop: 8, points: 5, log: false, nodes: [out], currentOf: 'R1' });
    expect(v.x).toEqual([0, 2, 4, 6, 8]);
    v.voltages[0]!.y.forEach((y, i) => expect(y).toBeCloseTo(0.75 * v.x[i]!, 5));
    expect(v.current!.y[4]).toBeCloseTo(0.002, 7);

    const res = dcSweep({ doc, compId: 'R2', start: 100, stop: 100_000, points: 4, log: true, nodes: [out] });
    res.voltages[0]!.y.forEach((y, i) => expect(y).toBeCloseTo((10 * res.x[i]!) / (1000 + res.x[i]!), 4));
    expect(() => dcSweep({ doc, compId: 'R2', start: 0, stop: 10, points: 3, log: false, nodes: [out] })).toThrow();
  });
});

describe('spectrum', () => {
  const fs = 8192;
  const n = 4096;
  const wave = (f: (t: number) => number) => Float64Array.from({ length: n }, (_, i) => f(i / fs));

  it('finds frequency, amplitude, mean and near-zero THD of an off-bin sine', () => {
    const s = spectrum(wave((t) => 1.5 + 2 * Math.sin(2 * Math.PI * 441.3 * t)), fs);
    expect(s.fundamental!.freq).toBeCloseTo(441.3, 0);
    expect(s.fundamental!.amplitude).toBeCloseTo(2, 1);
    expect(s.dc).toBeCloseTo(1.5, 2);
    expect(s.acRms).toBeCloseTo(Math.SQRT2, 2);
    expect(s.thdPercent!).toBeLessThan(0.5);
  });

  it('measures the harmonics of a square wave', () => {
    const s = spectrum(wave((t) => ((t * 64) % 1 < 0.5 ? 1 : -1)), fs, 'blackmanharris');
    expect(s.fundamental!.amplitude).toBeCloseTo(4 / Math.PI, 1);
    expect(s.thdPercent!).toBeGreaterThan(41);
    expect(s.thdPercent!).toBeLessThan(45);
  });

  it('captures a transient run of the simulator', () => {
    const doc = lowPass();
    const r = fftAnalysis({ doc, node: node(doc, 'C1.a'), sampleRate: 64_000, samples: 1024, settle: 0.005, window: 'hann' });
    expect(r.fundamental!.freq).toBeCloseTo(1000, -1);
    // |H| at 1 kHz for f3 = 1591.5 Hz is 0.847; backward Euler at this step adds a little damping
    expect(r.fundamental!.amplitude / (2 / Math.hypot(1, 1000 / F3))).toBeCloseTo(1, 2);
    expect(r.signal).toHaveLength(1024);
    expect(() => fftAnalysis({ doc, node: 1, sampleRate: 1, samples: 16384, settle: 0, window: 'hann' })).toThrow(/solver steps/);
  }, 30_000);
});

describe('formatting and export', () => {
  it('writes CSV with quoting and formula protection', () => {
    expect(toCsv(['name', 'v'], [['a,"b"', -1.5], ['=HYPERLINK(1)', NaN]])).toBe(
      'name,v\r\n"a,""b""",-1.5\r\n\'=HYPERLINK(1),\r\n',
    );
  });

  it('reads and prints engineering numbers', () => {
    const read = ['4.7k', '1M', '1meg', '100u', '5m', '20 Hz'].map(parseSI);
    [4700, 1e6, 1e6, 100e-6, 0.005, 20].forEach((v, i) => expect(read[i]! / v).toBeCloseTo(1, 12));
    expect(parseSI('abc')).toBeNaN();
    expect(formatSI(0.0047, 'A')).toBe('4.7 mA');
    expect(formatSI(1591.5494, 'Hz')).toBe('1.592 kHz');
    expect(formatSI(-3.0103, 'dB')).toBe('-3.01 dB');
  });

  it('keeps spikes when thinning a long trace', () => {
    const y = Array.from({ length: 10_000 }, (_, i) => (i === 4321 ? 9 : 0));
    const kept = decimate(y, (i) => i / 100);
    expect(kept.length).toBeLessThan(420);
    expect(kept).toContain(4321);
  });
});

describe('Monte Carlo tolerance', () => {
  const divider = () =>
    circuit(
      [['V1', 'dc_source', { voltage: 10 }], ['R1', 'resistor', { resistance: 1000 }], ['R2', 'resistor', { resistance: 1000 }]],
      [['V1.pos', 'R1.a'], ['R1.b', 'R2.a'], ['R2.b', 'V1.neg', '0']],
    );

  it('spreads the divider inside its worst case and repeats with the same seed', () => {
    const r = toleranceAnalysis({ doc: divider(), percent: 10, runs: 200, seed: 7 });
    expect(r.resistors).toBe(2);
    expect(r.runs).toBe(200);
    const mid = r.nets.find((n) => Math.abs(n.nominal - 5) < 0.01)!;
    expect(mid.min).toBeGreaterThanOrEqual(4.5 - 1e-6);
    expect(mid.max).toBeLessThanOrEqual(5.5 + 1e-6);
    expect(mid.max - mid.min).toBeGreaterThan(0.5);
    expect(mid.mean).toBeCloseTo(5, 1);
    expect(mid.stdDev).toBeGreaterThan(0);
    expect(toleranceAnalysis({ doc: divider(), percent: 10, runs: 200, seed: 7 })).toEqual(r);
  });

  it('refuses a bad tolerance or a circuit without resistors', () => {
    expect(() => toleranceAnalysis({ doc: divider(), percent: 0, runs: 10 })).toThrow();
    const bare = circuit([['V1', 'dc_source', { voltage: 5 }]], [['V1.neg', '0']]);
    expect(() => toleranceAnalysis({ doc: bare, percent: 5, runs: 10 })).toThrow(/resistor/);
  });
});
