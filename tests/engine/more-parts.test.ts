import { describe, expect, it } from 'vitest';
import { CURATED_NAMED_PARTS } from '../../src/catalog/namedParts.ts';
import { EXTRA_NAMED_PARTS } from '../../src/catalog/namedPartsExtra.ts';
import { getAllCatalogParts } from '../../src/catalog/parametricGenerator.ts';
import { CatalogSearchEngine } from '../../src/catalog/searchIndex.ts';
import { SUBCATEGORY_BY_ID } from '../../src/catalog/taxonomy.ts';
import { BUILTIN_DEVICE_DEFS } from '../../src/engine/builtinDevices.ts';
import { COMPONENT_CATALOG, getComponentDef } from '../../src/engine/catalog.ts';
import { stampBuiltinAnalogDevice } from '../../src/engine/models/builtinAnalogDevices.ts';
import type { StampEnv } from '../../src/engine/mna/parametricStamp.ts';
import { createEmptyProbes } from '../../src/engine/presets.ts';
import type { PlacedComponent, PropValue, WireSegment } from '../../src/engine/types.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';

// ---------------------------------------------------------------------------------------------
// Catalog integrity
// ---------------------------------------------------------------------------------------------
describe('second-wave named parts: catalog integrity', () => {
  it('adds a large number of new parts on top of the original 85', () => {
    expect(EXTRA_NAMED_PARTS.length).toBeGreaterThan(300);
    // 85 originals + the bare ESP32-WROOM-32 module + the Olimex iCE40HX8K-EVB board
    expect(CURATED_NAMED_PARTS.length).toBe(87 + EXTRA_NAMED_PARTS.length);
  });

  it('has globally unique ids and MPNs (no collision with the originals or the famous-MPN list)', () => {
    const ids = new Set<string>();
    const mpns = new Set<string>();
    for (const p of CURATED_NAMED_PARTS) {
      expect(ids.has(p.id), `duplicate id ${p.id}`).toBe(false);
      expect(mpns.has(p.mpn.toLowerCase()), `duplicate mpn ${p.mpn}`).toBe(false);
      ids.add(p.id);
      mpns.add(p.mpn.toLowerCase());
    }
    const all = getAllCatalogParts();
    const allIds = new Set<string>();
    for (const p of all) {
      expect(allIds.has(p.id), `duplicate catalog id ${p.id}`).toBe(false);
      allIds.add(p.id);
    }
  });

  it('every part targets a real archetype and a real taxonomy leaf under the matching top-level domain', () => {
    for (const p of EXTRA_NAMED_PARTS) {
      expect(COMPONENT_CATALOG[p.archetype], `${p.mpn} archetype`).toBeDefined();
      const sub = SUBCATEGORY_BY_ID[p.subcategoryId];
      expect(sub, `${p.mpn} subcategory ${p.subcategoryId}`).toBeDefined();
      expect(sub!.parentCategory, `${p.mpn} category vs ${p.subcategoryId}`).toBe(p.category);
      expect(p.aliases.length).toBeGreaterThan(0);
      expect(p.description.length).toBeGreaterThan(10);
    }
  });

  it('every part resolves a component definition whose property values are finite where numeric', () => {
    for (const p of EXTRA_NAMED_PARTS) {
      const comp: PlacedComponent = { id: 'c', type: p.archetype, label: p.mpn, x: 0, y: 0, rotation: 0, props: { ...p.props } };
      const def = getComponentDef(comp);
      expect(def.pins.length, p.mpn).toBeGreaterThan(0);
      for (const [k, v] of Object.entries(p.props)) {
        if (typeof v === 'number') expect(Number.isFinite(v), `${p.mpn}.${k}`).toBe(true);
      }
    }
  });

  it('is searchable by MPN, family and alias', () => {
    const engine = new CatalogSearchEngine();
    for (const q of [
      'lm35', 'tmp36', 'temt6000', 'gp2y0a21', 'lm386', 'ina169', 'cr2032', 'eneloop', 'lifepo4', 'irf520n', 'irlb8721',
      'bc337', 'bc557', 'tip31c', 'tip120', '2n3055', 'lm324', 'ne5532', 'tl082', 'opa2134', 'lm311', 'lm339',
      '7809', 'lm1117', 'mcp1700', 'xl4015', 'mp1584', 'xl6009', 'mcp41010', 'x9c103', 'tc7660', 'cd4046',
      '74hc74', '74hc161', 'cd4013', 'cd4081', '74hc153', 'mf-r110', 'smaj12a', 's10k275', 'srd-05vdc', 'mg996r',
      '28byj-48', 'nema 23', 'speaker', 'piezo', 'ir led', 'uv led', 'ferrite bead', 'flex sensor', 'fsr402',
      'bpw34', 'lm4040', 'btA16', 'bta16-600b', 'ntc 100k', 'gl5528', 'slow blow', 'blade fuse', 'solar panel',
    ]) {
      const res = engine.search({ query: q, limit: 10 });
      expect(res.parts.filter((p) => p.source !== 'external').length, `search "${q}"`).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// New behavioral sensor / amplifier devices: stamp math checked against a fake solver environment
// ---------------------------------------------------------------------------------------------
interface FakeResult {
  /** Voltage a Norton driver pulls a node toward (rhs / g), by node index */
  target: Map<number, number>;
  /** Output conductance of that driver */
  gOut: Map<number, number>;
  currents: Array<{ from: number; to: number; i: number }>;
  shunts: Array<{ a: number; b: number; g: number }>;
}

function stampDevice(deviceId: string, props: Record<string, PropValue>, volts: Record<string, number>): { env: FakeResult; handled: boolean } {
  const def = BUILTIN_DEVICE_DEFS[deviceId]!;
  expect(def, deviceId).toBeDefined();
  const pinNode = new Map<string, number>();
  const nodeVolt = new Map<number, number>([[0, 0]]);
  let next = 1;
  for (const p of def.pins) {
    if (p.id === 'gnd') {
      pinNode.set(p.id, 0);
      continue;
    }
    pinNode.set(p.id, next);
    nodeVolt.set(next, volts[p.id] ?? 0);
    next++;
  }
  const G = new Map<number, number>();
  const R = new Map<number, number>();
  const res: FakeResult = { target: new Map(), gOut: new Map(), currents: [], shunts: [] };
  const env = {
    sys: {
      addMatrix: (i: number, j: number, v: number) => {
        if (i === j) G.set(i, (G.get(i) ?? 0) + v);
      },
      addRhs: (i: number, v: number) => R.set(i, (R.get(i) ?? 0) + v),
    },
    matIdx: (n: number) => n - 1,
    getPinNode: (_c: string, pin: string) => pinNode.get(pin) ?? 0,
    nodeV: (n: number) => nodeVolt.get(n) ?? 0,
    stampG: (a: number, b: number, g: number) => res.shunts.push({ a, b, g }),
    stampI: (from: number, to: number, i: number) => res.currents.push({ from, to, i }),
    state: { timer555Out: new Map() },
  } as unknown as StampEnv;
  const comp: PlacedComponent = { id: 'u', type: def.type, label: 'U', x: 0, y: 0, rotation: 0, props: { deviceId, ...props } };
  const handled = stampBuiltinAnalogDevice(comp, deviceId, env);
  for (const [idx, g] of G) {
    res.gOut.set(idx + 1, g);
    res.target.set(idx + 1, (R.get(idx) ?? 0) / g);
  }
  return { env: res, handled };
}

const outNode = (deviceId: string, pin: string) => {
  const def = BUILTIN_DEVICE_DEFS[deviceId]!;
  let n = 1;
  for (const p of def.pins) {
    if (p.id === 'gnd') continue;
    if (p.id === pin) return n;
    n++;
  }
  throw new Error('pin');
};

describe('new analog devices: real transfer functions', () => {
  it('LM35: +10 mV/°C, cannot swing below ground, needs ≥4V', () => {
    const v = (t: number, vcc = 5) => stampDevice('lm35', { temperatureC: t }, { vcc }).env.target.get(outNode('lm35', 'out'));
    expect(v(25)).toBeCloseTo(0.25, 6);
    expect(v(100)).toBeCloseTo(1.0, 6);
    expect(v(150)).toBeCloseTo(1.5, 6);
    expect(v(-20)).toBeCloseTo(0, 6);
    expect(v(25, 3)).toBeCloseTo(0, 6);
  });

  it('TMP36: 500 mV offset + 10 mV/°C reads negative temperatures on a single supply', () => {
    const v = (t: number, vcc = 5) => stampDevice('tmp36', { temperatureC: t }, { vcc }).env.target.get(outNode('tmp36', 'out'));
    expect(v(25)).toBeCloseTo(0.75, 6);
    expect(v(-40)).toBeCloseTo(0.1, 6);
    expect(v(125)).toBeCloseTo(1.75, 6);
    expect(v(25, 2)).toBeCloseTo(0, 6);
  });

  it('TEMT6000: ≈5 mV/lux into a 10kΩ load, clamped near the rail', () => {
    const r = stampDevice('temt6000', { lux: 100 }, { vcc: 5 });
    const n = outNode('temt6000', 'sig');
    expect(r.env.target.get(n)).toBeCloseTo(0.5, 6);
    expect(1 / r.env.gOut.get(n)!).toBeCloseTo(10_000, 3);
    expect(stampDevice('temt6000', { lux: 5000 }, { vcc: 5 }).env.target.get(n)).toBeCloseTo(4.9, 6);
    expect(stampDevice('temt6000', { lux: 0 }, { vcc: 5 }).env.target.get(n)).toBeCloseTo(0, 6);
  });

  it('GP2Y0A21: follows the datasheet curve and folds back inside 6cm', () => {
    const v = (d: number, vcc = 5) => stampDevice('gp2y0a21', { distanceCm: d }, { vcc }).env.target.get(outNode('gp2y0a21', 'vo'))!;
    expect(v(10)).toBeGreaterThan(2.2);
    expect(v(10)).toBeLessThan(2.4);
    expect(v(20)).toBeCloseTo(1.3, 1);
    expect(v(30)).toBeCloseTo(0.9, 1);
    expect(v(80)).toBeGreaterThan(0.3);
    expect(v(80)).toBeLessThan(0.45);
    // monotonic fall-off with distance in the valid range
    expect(v(15)).toBeGreaterThan(v(25));
    expect(v(25)).toBeGreaterThan(v(60));
    // fold-back below the 6cm peak
    expect(v(3)).toBeLessThan(v(6));
    expect(v(10, 3)).toBeCloseTo(0, 6); // under-powered
  });

  it('capacitive soil probe: output falls as moisture rises', () => {
    const v = (pct: number) => stampDevice('soil_moisture', { moisturePct: pct }, { vcc: 5 }).env.target.get(outNode('soil_moisture', 'aout'))!;
    expect(v(0)).toBeCloseTo(4.25, 6);
    expect(v(100)).toBeCloseTo(1.8, 6);
    expect(v(20)).toBeGreaterThan(v(60));
  });

  it('INA169: injects Iout = Vsense/1kΩ into OUT and collapses at compliance', () => {
    const base = { vs: 5, vinp: 12.0, vinn: 11.988, out: 0 };
    const r = stampDevice('ina169', {}, base);
    const vsNode = outNode('ina169', 'vs');
    const oNode = outNode('ina169', 'out');
    const src = r.env.currents.find((c) => c.from === vsNode && c.to === oNode);
    expect(src).toBeDefined();
    expect(src!.i).toBeCloseTo(0.012 / 1000, 9);
    // driving into a high load voltage collapses the output current (compliance ~0.8V below V+)
    const hi = stampDevice('ina169', {}, { ...base, out: 4.3 });
    expect(hi.env.currents.find((c) => c.to === oNode)!.i).toBe(0);
    // reverse sense polarity is unidirectional (no current)
    const rev = stampDevice('ina169', {}, { ...base, vinp: 11.988, vinn: 12.0 });
    expect(rev.env.currents.find((c) => c.to === oNode)!.i).toBe(0);
  });

  it('LM386: idles at Vs/2 and amplifies by the selected gain with rail clipping', () => {
    const v = (inp: number, gain: number, vs = 5) => stampDevice('lm386', { gain }, { vs, inp, inn: 0 }).env.target.get(outNode('lm386', 'out'))!;
    expect(v(0, 20)).toBeCloseTo(2.5, 6);
    expect(v(0.05, 20)).toBeCloseTo(3.5, 6);
    expect(v(-0.05, 20)).toBeCloseTo(1.5, 6);
    expect(v(0.05, 200)).toBeCloseTo(4.0, 6); // clips 1V below the rail
    expect(v(-0.5, 200)).toBeCloseTo(0.4, 6);
    expect(v(0.05, 20, 3)).toBeCloseTo(0, 6); // below 4V minimum supply
  });
});

// ---------------------------------------------------------------------------------------------
// Whole-solver behaviour: the new parts really differ in simulation
// ---------------------------------------------------------------------------------------------
function runChain(components: PlacedComponent[], wires: WireSegment[], steps = 6) {
  const kernel = new SimulationKernel({ version: 1, name: 'more parts', components, wires, probes: createEmptyProbes() });
  let snap = kernel.getSnapshot();
  for (let i = 0; i < steps; i++) snap = kernel.advance(0.001, 25, 2000);
  expect(snap.converged).toBe(true);
  return snap;
}

/** 5V source → 220Ω → LED → ground */
function ledRig(color: string): PlacedComponent[] {
  return [
    { id: 'v', type: 'dc_source', label: 'V', x: 200, y: 200, rotation: 0, props: { voltage: 5 } }, // pos (200,160) neg (200,240)
    { id: 'r', type: 'resistor', label: 'R', x: 360, y: 160, rotation: 0, props: { resistance: 220 } }, // a (320,160) b (400,160)
    { id: 'd', type: 'led', label: 'D', x: 520, y: 160, rotation: 0, props: { color, maxCurrentMa: 30 } }, // a (480,160) k (560,160)
    { id: 'g', type: 'ground', label: 'G', x: 560, y: 260, rotation: 0, props: {} }, // gnd (560,240)
  ];
}
const LED_WIRES: WireSegment[] = [
  { id: 'w1', points: [{ x: 200, y: 160 }, { x: 320, y: 160 }] },
  { id: 'w2', points: [{ x: 400, y: 160 }, { x: 480, y: 160 }] },
  { id: 'w3', points: [{ x: 560, y: 160 }, { x: 560, y: 240 }] },
  { id: 'w4', points: [{ x: 200, y: 240 }, { x: 560, y: 240 }] },
];

describe('new parts behave differently in the solver', () => {
  it('LED colours conduct at their real forward voltages (IR 1.25V < red < white 3.2V)', () => {
    const vAnode = (color: string) => {
      const snap = runChain(ledRig(color), LED_WIRES);
      return snap.nodeVoltages[snap.netlist.pinToNode['d:a']!]!;
    };
    const ir = vAnode('ir');
    const red = vAnode('red');
    const yellow = vAnode('yellow');
    const white = vAnode('white');
    const uv = vAnode('uv');
    expect(ir).toBeGreaterThan(1.0);
    expect(ir).toBeLessThan(1.6);
    expect(red).toBeGreaterThan(1.7);
    expect(red).toBeLessThan(2.2);
    expect(yellow).toBeGreaterThan(red);
    expect(white).toBeGreaterThan(3.0);
    expect(white).toBeLessThan(3.6);
    expect(uv).toBeGreaterThan(white);
    expect(uv).toBeLessThan(3.8);
    expect(ir).toBeLessThan(red);
  });

  /** battery → 100Ω load → ground; returns battery terminal voltage */
  const batteryUnderLoad = (props: Record<string, PropValue>, loadOhms = 100) => {
    const comps: PlacedComponent[] = [
      { id: 'b', type: 'battery', label: 'B', x: 200, y: 200, rotation: 0, props: { socPct: 100, ...props } }, // pos (200,160) neg (200,240)
      { id: 'r', type: 'resistor', label: 'R', x: 360, y: 160, rotation: 0, props: { resistance: loadOhms } },
      { id: 'g', type: 'ground', label: 'G', x: 400, y: 260, rotation: 0, props: {} }, // gnd (400,240)
    ];
    const wires: WireSegment[] = [
      { id: 'w1', points: [{ x: 200, y: 160 }, { x: 320, y: 160 }] },
      { id: 'w2', points: [{ x: 400, y: 160 }, { x: 400, y: 240 }] },
      { id: 'w3', points: [{ x: 200, y: 240 }, { x: 400, y: 240 }] },
    ];
    const snap = runChain(comps, wires, 4);
    return snap.nodeVoltages[snap.netlist.pinToNode['b:pos']!]!;
  };
  const cell = (mpn: string) => {
    const p = CURATED_NAMED_PARTS.find((q) => q.mpn === mpn)!;
    expect(p, mpn).toBeDefined();
    expect(p.archetype).toBe('battery');
    return p.props;
  };

  it('a CR2032 coin cell sags under load far more than a CR123A or AA (15Ω vs 0.4Ω vs 0.15Ω internal)', () => {
    const coin = batteryUnderLoad(cell('CR2032'));
    const cr123 = batteryUnderLoad(cell('CR123A'));
    const aa = batteryUnderLoad(cell('AA-ALK'));
    expect(coin).toBeGreaterThan(2.4);
    expect(coin).toBeLessThan(2.9); // 3.03V × 100/(100+15)
    expect(cr123).toBeGreaterThan(2.95);
    expect(cr123).toBeGreaterThan(coin + 0.25);
    expect(aa).toBeGreaterThan(1.5);
    expect(aa).toBeLessThan(1.7);
  });

  it('chemistries have distinct nominal voltages: NiMH 1.2V, alkaline 1.5V, LiFePO4 3.2V, Li-ion 3.6V, 12V SLA, 4S LiPo', () => {
    const nimh = batteryUnderLoad(cell('AA-NIMH'));
    const alk = batteryUnderLoad(cell('AA-ALK'));
    const lfp = batteryUnderLoad(cell('LFP-18650'));
    const li = batteryUnderLoad(cell('NCR18650B'));
    const sla = batteryUnderLoad(cell('SLA-12V-7AH'), 1000);
    const lipo4 = batteryUnderLoad(cell('LIPO-4S-5000'), 1000);
    expect(nimh).toBeGreaterThan(1.2);
    expect(nimh).toBeLessThan(1.4);
    expect(alk).toBeGreaterThan(nimh + 0.15);
    expect(lfp).toBeGreaterThan(3.1);
    expect(lfp).toBeLessThan(3.4);
    expect(li).toBeGreaterThan(lfp);
    expect(sla).toBeGreaterThan(11.5);
    expect(lipo4).toBeGreaterThan(sla);
  });

  it('the LM35 works end-to-end through the netlist at the right voltage', () => {
    const def = BUILTIN_DEVICE_DEFS.lm35!;
    const dut: PlacedComponent = { id: 'u', type: 'comparator', label: 'U', x: 600, y: 300, rotation: 0, props: { ...def.defaultProps, temperatureC: 40 } };
    const pins = Object.fromEntries(def.pins.map((p) => [p.id, { x: 600 + p.dx, y: 300 + p.dy }]));
    const comps: PlacedComponent[] = [
      dut,
      { id: 'v', type: 'dc_source', label: 'V', x: 200, y: 333, rotation: 0, props: { voltage: 5 } }, // pos (200,293) neg (200,373)
      { id: 'g', type: 'ground', label: 'G', x: 200, y: 413, rotation: 0, props: {} }, // gnd (200,393)
    ];
    const wires: WireSegment[] = [
      { id: 'w1', points: [{ x: 200, y: 373 }, { x: 200, y: 393 }] },
      { id: 'w2', points: [pins.vcc!, { x: 560, y: pins.vcc!.y }, { x: 560, y: 293 }, { x: 200, y: 293 }] },
      { id: 'w3', points: [pins.gnd!, { x: 540, y: pins.gnd!.y }, { x: 540, y: 393 }, { x: 200, y: 393 }] },
    ];
    const snap = runChain(comps, wires, 4);
    expect(snap.nodeVoltages[snap.netlist.pinToNode['u:out']!]!).toBeCloseTo(0.4, 2);
    expect(snap.nodeVoltages[snap.netlist.pinToNode['u:vcc']!]!).toBeGreaterThan(4.9);
  });
});
