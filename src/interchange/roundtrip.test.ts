import { describe, expect, it } from 'vitest';
import { acAnalysis, isStimulusType } from '../analysis/ac.ts';
import { listNets, prepareCircuit } from '../analysis/common.ts';
import { operatingPoint } from '../analysis/dc.ts';
import { fftAnalysis } from '../analysis/transient.ts';
import { parseSI } from '../analysis/plotMath.ts';
import { compileNetlist } from '../engine/netlist.ts';
import { PRESET_CIRCUITS } from '../engine/presets.ts';
import type { CircuitDocument } from '../engine/types.ts';
import { runErc } from '../erc/index.ts';
import { spiceNetlist } from '../export/spice.ts';
import { buildLessonDocument } from '../lessons/layout.ts';
import { LESSONS } from '../lessons/index.ts';
import { decodeSharePayload, encodeSharePayload } from '../share/shareLink.ts';
import { serializeCircuitFile, parseCircuitFile } from '../types/circuit.ts';
import { exportKicadNetlist } from './kicadExport.ts';
import { importSpiceNetlist } from './spiceImport.ts';

/** The importer fills in default props, so both sides are compared after one pass through it. */
const filled = (d: CircuitDocument) => parseCircuitFile(JSON.stringify({ name: d.name, components: d.components, wires: d.wires, probes: d.probes, customIcs: d.customIcs })).document;

const docs: Array<[string, CircuitDocument]> = [
  ...PRESET_CIRCUITS.map((p, i): [string, CircuitDocument] => [`preset ${i} ${p.document.name}`, p.document]),
  ...LESSONS.map((l): [string, CircuitDocument] => [`lesson ${l.id}`, buildLessonDocument(l)]),
];

const shape = (d: CircuitDocument) => ({
  c: d.components.map((c) => [c.id, c.type, c.props]),
  w: d.wires.map((w) => w.points),
  p: d.probes.map((p) => [p.label, p.targetKey, p.enabled]),
  n: compileNetlist(d.components, d.wires, d.customIcs).pinToNode,
});

/** Errors an analysis may raise on purpose, with a readable message */
const refusal = /AC analysis|no small-signal|did not converge|too large|script custom|solver steps|cannot|Pick |Add |needs|no source/i;

const tryRun = (problems: string[], what: string, f: () => unknown) => {
  try {
    const r = f();
    const bad = JSON.stringify(r, (_k, v) => (typeof v === 'number' && !Number.isFinite(v) ? '__NF__' : v));
    if (bad?.includes('__NF__')) problems.push(`${what}: non-finite value`);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (!(e instanceof Error) || e.name !== 'Error' || !refusal.test(m)) problems.push(`${what}: ${m}`);
  }
};

describe('round trips on every preset and lesson', () => {
  it.each(docs)('%s', async (_name, doc) => {
    const problems: string[] = [];

    const saved = serializeCircuitFile(doc, compileNetlist(doc.components, doc.wires, doc.customIcs));
    const text = typeof saved === 'string' ? saved : JSON.stringify(saved);
    const reopened = parseCircuitFile(text).document;
    expect(shape(reopened)).toEqual(shape(filled(doc)));
    expect(shape(await decodeSharePayload(await encodeSharePayload(doc)))).toEqual(shape(filled(doc)));

    runErc(doc);
    const kicad = exportKicadNetlist(doc).text;
    expect(kicad).not.toMatch(/undefined|NaN/);

    const spice = spiceNetlist(doc);
    expect(spice.text).not.toMatch(/undefined|NaN|Infinity/);
    const elements = spice.text.split('\n').filter((l) => /^[RCLVIDQMJKBE]/.test(l));
    if (elements.length > 0) {
      const back = importSpiceNetlist(spice.text);
      for (const i of back.issues) if (i.severity === 'skipped') problems.push(`import: ${i.message}`);
    }

    tryRun(problems, 'op', () => operatingPoint(doc));
    const p = prepareCircuit(doc);
    const node = listNets(p)[0]?.node;
    if (node !== undefined) {
      const src = doc.components.find((c) => isStimulusType(c));
      if (src) tryRun(problems, 'ac', () => acAnalysis({ doc, sourceId: src.id, outNode: node, fStart: 10, fStop: 10000, pointsPerDecade: 5 } as never));
      tryRun(problems, 'fft', () => fftAnalysis({ doc, node, sampleRate: 20000, samples: 512, settle: 0, window: 'hann' }));
    }
    expect(problems).toEqual([]);
  }, 30000);
});

describe('SPICE export keeps what the simulator does', () => {
  const src = (id: string, type: string, props: Record<string, unknown>) => ({ id, type, label: id, x: 0, y: 0, rotation: 0, props });
  const exported = (props: Record<string, unknown>) =>
    spiceNetlist(filled({ name: 'w', components: [src('V1', 'func_gen', props)], wires: [], probes: [] } as unknown as CircuitDocument)).text;

  it('writes square waves as offset±amplitude and pulses from offset upwards', () => {
    expect(exported({ waveform: 'square', amplitude: 2, offset: 1, frequency: 100, duty: 0.2 })).toMatch(/PULSE\(-1 3 0 \S+ \S+ 0\.005 0\.01\)/);
    expect(exported({ waveform: 'pulse', amplitude: 2, offset: 1, frequency: 100, duty: 0.2 })).toMatch(/PULSE\(1 3 0 \S+ \S+ 0\.002 0\.01\)/);
  });

  it('brings JFETs, transformers, op-amps, regulators and gates back', () => {
    const types = ['jfet_n', 'transformer', 'transformer_ct', 'opamp', 'ldo_reg', 'gate_and', 'gate_nand', 'gate_or', 'gate_nor', 'gate_xor', 'gate_not'];
    for (const type of types) {
      const doc = filled({ name: type, components: [src('X1', type, {})], wires: [], probes: [] } as unknown as CircuitDocument);
      const first = spiceNetlist(doc).text;
      const back = importSpiceNetlist(first);
      expect(back.issues.filter((i) => i.severity === 'skipped')).toEqual([]);
      const part = back.document.components.find((c) => c.type === type);
      expect(part, type).toBeDefined();
      for (const [key, value] of Object.entries(doc.components[0]!.props)) {
        if (key !== 'maxPower' && typeof value === 'number') expect(part!.props[key], `${type} ${key}`).toBeCloseTo(value, 6);
      }
    }
  });

  it('says that P-channel JFETs are left out', () => {
    const back = importSpiceNetlist('J1 d g 0 JP\n.model JP PJF(Vto=-2 Beta=1m)\nR1 d 0 1k\n');
    expect(back.issues.some((i) => i.severity === 'skipped' && /P-channel/.test(i.message))).toBe(true);
  });

  it('brings LED colours and diode forward voltages back unchanged', () => {
    const back = importSpiceNetlist('D_LED1 a 0 DLED_AMBER\nD1 a 0 DVF70\n.model DLED_AMBER D(Is=1e-20 N=1.8)\n.model DVF70 D(Is=2.927e-9 N=1.8 Rs=1.5)\n').document;
    expect(back.components.find((c) => c.type === 'led')?.props.color).toBe('amber');
    expect(back.components.find((c) => c.type === 'diode')?.props.vf).toBe(0.7);
  });
});

describe('value fields', () => {
  it('reads unit prefixes whatever their case, keeping milli and mega apart', () => {
    expect(['10U', '2N', '5P', '1g', '3K', '1m', '1M', '1MEG'].map((t) => parseSI(t))).toEqual(
      [10e-6, 2e-9, 5e-12, 1e9, 3000, 0.001, 1e6, 1e6].map((v) => expect.closeTo(v, 12)),
    );
  });
});
