import { describe, expect, it } from 'vitest';
import { getAllCatalogParts, type CatalogPart } from '../../src/catalog/parametricGenerator.ts';
import { drawComponent } from '../../src/canvas/symbols.ts';
import { getAllWorldPins, getComponentDef } from '../../src/engine/catalog.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
import type { CircuitDocument, PlacedComponent, WireSegment } from '../../src/engine/types.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';
import { resolveModelKind } from '../../src/view3d/helpers.ts';

/** One entry per distinct model: same archetype, device id and non-numeric settings behave alike */
function distinctModels(): CatalogPart[] {
  const seen = new Map<string, CatalogPart>();
  for (const p of getAllCatalogParts()) {
    const variant = Object.entries(p.props)
      .filter(([k, v]) => k !== 'code' && (k === 'deviceId' || typeof v !== 'number'))
      .map(([k, v]) => `${k}=${String(v)}`)
      .sort()
      .join(',');
    const key = `${p.archetype}|${variant}`;
    if (!seen.has(key)) seen.set(key, p);
  }
  return [...seen.values()];
}

const SUPPLY = /^(vcc\d*|vdd\w*|vs|vss\w*|vin|vbat|vm|vmot|v\+|5v|3v3|vlogic|avcc)$/i;
const GROUND = /^(gnd\w*|vss\w*|agnd|dgnd|com|v-)$/i;

function place(part: CatalogPart, extra: Record<string, boolean> = {}): PlacedComponent {
  const comp: PlacedComponent = {
    id: 'uut',
    type: part.archetype,
    label: 'U1',
    x: 0,
    y: 0,
    rotation: 0,
    props: { ...part.props },
  };
  comp.props = { ...getComponentDef(comp).defaultProps, ...part.props, ...extra };
  return comp;
}

/** Patterns 4+: every combination for small parts, a fixed pseudo-random mix for large ones */
const noise = (pattern: number, i: number, n: number) => {
  if (n <= 5) return (((pattern - 4) >> i) & 1) === 1;
  let h = (pattern * 977 + i * 7919 + 1) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return ((h >>> 16) & 1) === 1;
};

/** Every pin goes through its own resistor to 5 V or ground; the pattern picks which */
function harness(uut: PlacedComponent, pattern: number) {
  const pins = getAllWorldPins(uut);
  const def = getComponentDef(uut);
  const maxLane = 3000 + pins.length * 100;
  const components: PlacedComponent[] = [
    uut,
    { id: 'v5', type: 'dc_source', label: 'V5', x: 4300, y: 700, rotation: 0, props: { voltage: 5 } },
    { id: 'g5', type: 'ground', label: 'G', x: 4300, y: 760, rotation: 0, props: {} },
  ];
  const wires: WireSegment[] = [
    { id: 'bus', points: [{ x: 4300, y: 660 }, { x: 4400, y: 660 }, { x: 4400, y: maxLane }] },
  ];
  const drives = pins.map((wp, i) => {
    const supply = SUPPLY.test(wp.pinId) && !GROUND.test(wp.pinId);
    const ground = GROUND.test(wp.pinId);
    const high = supply || (!ground && (pattern === 0 ? i % 2 === 0 : pattern === 1 ? i % 2 === 1 : pattern === 2 ? true : pattern === 3 ? false : noise(pattern, i, pins.length)));
    const lane = 3000 + i * 100;
    const rx = 4000;
    let pts: Array<{ x: number; y: number }>;
    if (Math.abs(wp.x) >= def.width / 2 - 1) {
      const esc = Math.sign(wp.x) * (600 + i * 20);
      pts = [{ x: wp.x, y: wp.y }, { x: esc, y: wp.y }, { x: esc, y: lane }, { x: rx - 40, y: lane }];
    } else {
      const escY = Math.sign(wp.y || 1) * (600 + i * 20);
      const escX = 1800 + i * 20;
      pts = [{ x: wp.x, y: wp.y }, { x: wp.x, y: escY }, { x: escX, y: escY }, { x: escX, y: lane }, { x: rx - 40, y: lane }];
    }
    wires.push({ id: `w${i}`, points: pts });
    components.push({
      id: `r${i}`,
      type: 'resistor',
      label: `R${i}`,
      x: rx,
      y: lane,
      rotation: 0,
      props: { resistance: supply || ground ? 1 : 1000, maxPower: 10 },
    });
    if (high) {
      wires.push({ id: `p${i}`, points: [{ x: rx + 40, y: lane }, { x: 4400, y: lane }] });
    } else {
      components.push({ id: `g${i}`, type: 'ground', label: `G${i}`, x: rx + 60, y: lane + 20, rotation: 0, props: {} });
      wires.push({ id: `q${i}`, points: [{ x: rx + 40, y: lane }, { x: rx + 60, y: lane }] });
    }
    return { pinId: wp.pinId, rail: high ? 5 : 0, supply: supply || ground };
  });
  const doc: CircuitDocument = { version: 1, name: 'sweep', components, wires, probes: [] };
  return { doc, drives };
}

function simulate(uut: PlacedComponent, pattern: number) {
  const { doc, drives } = harness(uut, pattern);
  const compiled = compileNetlist(doc.components, doc.wires);
  const errors = compiled.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message);
  const kernel = new SimulationKernel(structuredClone(doc));
  let snap = kernel.getSnapshot();
  let active = false;
  let bad = false;
  for (let step = 0; step < 100; step++) {
    snap = kernel.advance(100e-6, 1, 500);
    if (snap.nodeVoltages.some((v) => !Number.isFinite(v))) bad = true;
    const tel = snap.componentTelemetry['uut'];
    if (tel && !tel.pinCurrents.every(Number.isFinite)) bad = true;
    for (const d of drives) {
      const node = compiled.pinToNode[`uut:${d.pinId}`];
      if (node !== undefined && !d.supply && Math.abs((snap.nodeVoltages[node] ?? 0) - d.rail) > 0.005) active = true;
    }
  }
  const tel = snap.componentTelemetry['uut'];
  if (tel?.display || tel?.lcdLines || tel?.motorRpm || tel?.brightness || tel?.relayClosed || tel?.dmm) active = true;
  const supplyOnly = !active && (tel?.pinCurrents.some((c) => Math.abs(c) > 1e-5) ?? false);
  return { errors, bad, active, supplyOnly, tel };
}

function drawOk(comp: PlacedComponent): number {
  let calls = 0;
  const target: Record<string | symbol, unknown> = {};
  const ctx = new Proxy(target, {
    get(t, key) {
      if (key in t) return t[key];
      if (key === 'measureText') return () => ({ width: 10 });
      return () => {
        calls++;
        return { addColorStop() {} };
      };
    },
    set(t, key, value) {
      t[key] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  drawComponent({ ctx, comp, selected: false, hovered: false, zoom: 1 } as Parameters<typeof drawComponent>[0]);
  return calls;
}

const models = distinctModels();

/** Parts that rightly show nothing in a 5 V, 10 ms bench */
const QUIET: Record<string, string> = {
  mcu_esp32_wroom32: 'a 3.3 V module, the bench feeds it 5 V',
  semi_cap_var: 'capacitor, settled long before the first step',
  'c_pas_cap_mica_CD15FD_1e-11_100': 'capacitor, settled long before the first step',
  x_bb112: 'varactor, modelled as a voltage-dependent capacitance',
  x_db4: 'breakover voltage above 5 V',
  x_s07k11: 'clamp voltage above 5 V',
  arch_ground: 'the reference itself',
  arch_logic_probe: 'input only',
  arch_custom_ic: 'empty until the user picks a chip',
};

describe('component sweep', () => {
  it('every distinct model places, draws, has a 3D model and reacts', () => {
    const rows: string[] = [];
    for (const part of models) {
      const problems: string[] = [];
      try {
        const comp = place(part);
        const def = getComponentDef(comp);
        const dev = String(part.props.deviceId ?? '');
        if (dev && (def as { deviceId?: string }).deviceId !== dev) problems.push(`unknown-device`);
        if (def.pins.length === 0) problems.push('no-pins');
        if (resolveModelKind(comp, def) === 'generic') problems.push('generic-3d');
        if (drawOk(comp) < 4) problems.push('no-symbol');
        const flags: Record<string, boolean> = {};
        for (const [k, v] of Object.entries(comp.props)) {
          if (typeof v === 'boolean') flags[k] = !v;
          if (k === 'pressedKey') flags[k] = 0 as never;
          if (k === 'remoteSends') flags[k] = 'U' as never;
        }
        let active = false;
        let supplyOnly = false;
        for (const extra of [{}, flags]) {
          for (let pattern = 0; pattern < 36 && !active; pattern++) {
            const r = simulate(place(part, extra), pattern);
            if (r.errors.length) problems.push(`error:${r.errors[0]}`);
            if (r.bad) problems.push('nan');
            if (r.tel?.scriptError) problems.push(`script:${r.tel.scriptError}`);
            active ||= r.active;
            supplyOnly ||= r.supplyOnly;
          }
        }
        if (!active) problems.push(supplyOnly ? 'supply-only' : 'inert');
      } catch (e) {
        problems.push(`throw:${(e as Error).message}`);
      }
      // connectors are bare contacts
      const quiet = part.id in QUIET || String(part.props.deviceId ?? '').startsWith('conn_');
      if (quiet && problems.join() === 'inert') continue;
      if (problems.length) rows.push(`${part.id} [${part.archetype}] ${[...new Set(problems)].join('; ')}`);
    }
    expect(models.length).toBeGreaterThan(350);
    expect(rows).toEqual([]);
  }, 500_000);
});
