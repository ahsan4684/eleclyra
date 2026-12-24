import { describe, expect, it } from 'vitest';
import { acAnalysis } from '../../src/analysis/ac.ts';
import { getComponentDef, getWorldPinPosition } from '../../src/engine/catalog.ts';
import { DigitalEngine } from '../../src/engine/digital/digitalEngine.ts';
import { sketchBoard } from '../../src/engine/mcu/sketchMcu.ts';
import { MnaSolver } from '../../src/engine/mna/mnaSolver.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
import { SOURCE_DEVICE_DEFS } from '../../src/engine/sources/defs.ts';
import type { CircuitDocument, ComponentType, PlacedComponent, PropValue } from '../../src/engine/types.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';
import { pythonTemplate } from '../../src/python/boards.ts';
import { compilePython } from '../../src/python/compile.ts';

type Part = [id: string, type: ComponentType, props?: Record<string, PropValue>];

/** Places parts far apart and joins the named pins ("R1.a") with straight wires. */
function circuit(parts: Part[], nets: string[][]): CircuitDocument {
  const components: PlacedComponent[] = parts.map(([id, type, props], i) => {
    const base = { id, type, label: id, x: i * 1000 + i * i * 20, y: i * i * 740, rotation: 0 as const };
    const deviceId = props?.deviceId as string | undefined;
    const defaults = deviceId
      ? SOURCE_DEVICE_DEFS[deviceId]!.defaultProps
      : getComponentDef({ ...base, props: {} }).defaultProps;
    return { ...base, props: { ...defaults, ...props } };
  });
  const at = (ref: string) => {
    const [id, pin] = ref.split('.');
    return getWorldPinPosition(components.find((c) => c.id === id)!, pin!)!;
  };
  const wires = nets.flatMap((net, n) => net.slice(1).map((ref, i) => ({ id: `w${n}_${i}`, points: [at(net[0]!), at(ref)] })));
  return { components, wires, probes: [], customIcs: {} } as unknown as CircuitDocument;
}

describe('Nano A6/A7', () => {
  it('sends digital use of the analog-only pins nowhere', () => {
    const nano = sketchBoard('avr_nano');
    for (const n of [20, 21]) expect(nano.pins.some((p) => p.bitIndex === nano.remap![n])).toBe(false);
  });
});

describe('Python starter script', () => {
  it('compiles on boards with and without an on-board LED', () => {
    for (const arch of ['pic16f877a', 'intel_8051', 'avr_atmega328p', 'arm_rp2040', 'rv32im']) {
      expect(compilePython(pythonTemplate(arch), arch).errors, arch).toEqual([]);
    }
  });
});

describe('ring oscillator', () => {
  it('does not stall the other logic', () => {
    const doc = circuit(
      [['n1', 'gate_not'], ['clk', 'clock', { frequency: 10000 }], ['n2', 'gate_not'], ['gnd', 'ground']],
      [['n1.y', 'n1.a'], ['clk.out', 'n2.a']],
    );
    const netlist = compileNetlist(doc.components, doc.wires);
    const volts = new Float64Array(netlist.nodeCount);
    const engine = new DigitalEngine();
    const seen: string[] = [];
    const ring: string[] = [];
    for (let i = 0; i < 40; i++) {
      const res = engine.step(doc.components, netlist, volts, i * 25e-6, (i + 1) * 25e-6);
      seen.push(res.logicByComp.n2!.y!);
      ring.push(res.logicByComp.n1!.y!);
    }
    // 10 kHz sampled every 25 us: the inverter must keep following the clock to the end
    expect(new Set(seen.slice(-8))).toEqual(new Set(['0', '1']));
    expect(new Set(ring.slice(-8))).toEqual(new Set(['0', '1']));
  });
});

describe('555 reset', () => {
  it('runs with the reset pin unwired and stops with it grounded', () => {
    const out = (nets: string[][]) => {
      const doc = circuit(
        [['v', 'dc_source', { voltage: 5 }], ['u', 'timer_555'], ['gnd', 'ground']],
        [['v.pos', 'u.vcc'], ['v.neg', 'u.gnd', 'gnd.gnd', 'u.trig', ...nets.flat()]],
      );
      const netlist = compileNetlist(doc.components, doc.wires);
      const mna = new MnaSolver();
      let v = 0;
      for (let i = 0; i < 5; i++) {
        v = mna.step(doc.components, netlist, i * 1e-4, 1e-4).nodeVoltages[netlist.pinToNode['u:out'] ?? 0] ?? 0;
      }
      return v;
    };
    expect(out([])).toBeGreaterThan(3);
    expect(out([['u.reset']])).toBeLessThan(0.5);
  });
});

describe('AC analysis of dependent sources', () => {
  const gain = (deviceId: string, props: Record<string, PropValue>) => {
    const behavioural = deviceId === 'src_behavioral';
    const doc = circuit(
      [
        ['v', 'dc_source', { voltage: 1 }],
        ['s', 'comparator', { deviceId, ...props }],
        ['r', 'resistor', { resistance: 1000 }],
        ['gnd', 'ground'],
      ],
      [
        ['v.pos', behavioural ? 's.in1' : 's.cp'],
        ['s.pos', 'r.a'],
        ['gnd.gnd', 'v.neg', 's.neg', 'r.b', behavioural ? 's.in2' : 's.cn'],
      ],
    );
    const out = compileNetlist(doc.components, doc.wires).pinToNode['r:a']!;
    return acAnalysis({ doc, sourceId: 'v', outNode: out, fStart: 10, fStop: 1000, pointsPerDecade: 2 }).gainDb[0]!;
  };

  it('models voltage, current and formula sources', () => {
    expect(gain('src_vcvs', { gain: 10 })).toBeCloseTo(20, 3);
    expect(gain('src_vccs', { gm: 0.01 })).toBeCloseTo(20, 2);
    // slope of v1^2 at 1 V is 2
    expect(gain('src_behavioral', { expr: 'v1*v1' })).toBeCloseTo(6.0206, 2);
    expect(gain('src_behavioral', { expr: '0.005*v1', output: 'current' })).toBeCloseTo(13.979, 2);
  });
});

describe('time step', () => {
  it('follows the frequency of a waveform current source', () => {
    const doc = circuit([['i', 'current_source', { waveform: 'sine', frequency: 2000 }]], []);
    const kernel = new SimulationKernel(doc);
    expect(kernel.chooseSubStep(1)).toBeCloseTo(1 / 48000, 8);
  });
});
