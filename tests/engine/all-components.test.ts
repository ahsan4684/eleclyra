import { describe, expect, it } from 'vitest';
import { COMPONENT_CATALOG, getAllWorldPins } from '../../src/engine/catalog.ts';
import type { CustomIcDefinition } from '../../src/engine/customIc/types.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
import type { CircuitDocument, ComponentDefinition, PlacedComponent, WireSegment } from '../../src/engine/types.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';
import { parseCircuitFile, serializeCircuitFile } from '../../src/types/circuit.ts';

const SAMPLE_CUSTOM_IC: CustomIcDefinition = {
  schema: 'eleclyra.ic.v1',
  version: 1,
  id: 'ic_sweep_buffer',
  name: 'Sweep Buffer IC',
  shortName: 'BUF',
  description: 'Test harness behavioral buffer custom IC',
  packageType: 'dip',
  brainMode: 'script',
  symbolSvg: '',
  width: 120,
  height: 80,
  pins: [
    { pinNumber: 1, id: 'in', label: 'IN', domain: 'mixed', direction: 'in', side: 'left', dx: -60, dy: 0 },
    { pinNumber: 2, id: 'out', label: 'OUT', domain: 'mixed', direction: 'out', side: 'right', dx: 60, dy: 0 },
  ],
  script: {
    source: 'function onTick(pins) {\n  return { out: (pins.in ?? 0) > 2.0 ? 5.0 : 0.0 };\n}',
  },
};

function buildSafeTestHarness(def: ComponentDefinition): {
  doc: CircuitDocument;
  uutId: string;
} {
  const customIcs = def.type === 'custom_ic' ? { [SAMPLE_CUSTOM_IC.id]: structuredClone(SAMPLE_CUSTOM_IC) } : undefined;
  const uut: PlacedComponent = {
    id: `uut_${def.type}`,
    type: def.type,
    label: `U_${def.shortName}`,
    x: 0,
    y: 0,
    rotation: 0,
    props:
      def.type === 'custom_ic'
        ? { ...def.defaultProps, customIcId: SAMPLE_CUSTOM_IC.id }
        : { ...def.defaultProps },
  };

  const components: PlacedComponent[] = [uut];
  const wires: WireSegment[] = [];

  if (def.type === 'ground') {
    components.push(
      { id: 'v5', type: 'dc_source', label: 'V5', x: 200, y: -40, rotation: 0, props: { voltage: 5 } },
      { id: 'r_lim', type: 'resistor', label: 'R_LIM', x: 100, y: -80, rotation: 0, props: { resistance: 470, maxPower: 1 } },
    );
    // V5.pos (200,-80) -> R_LIM.b (140,-80), R_LIM.a (60,-80) -> G.gnd (0,-20), V5.neg (200,0) -> G.gnd (0,-20)
    wires.push(
      { id: 'w_v_r', points: [{ x: 200, y: -80 }, { x: 140, y: -80 }] },
      { id: 'w_r_g', points: [{ x: 60, y: -80 }, { x: 0, y: -80 }, { x: 0, y: -20 }] },
      { id: 'w_vneg', points: [{ x: 200, y: 0 }, { x: 0, y: 0 }, { x: 0, y: -20 }] },
    );
  } else if (def.type === 'dc_source' || def.type === 'func_gen') {
    components.push(
      { id: 'gnd_h', type: 'ground', label: 'GND', x: 0, y: 120, rotation: 0, props: {} },
      { id: 'r_lim', type: 'resistor', label: 'R_LIM', x: 120, y: -40, rotation: 0, props: { resistance: 470, maxPower: 1 } },
    );
    // UUT.pos (0,-40) -> R_LIM.a (80,-40), R_LIM.b (160,-40) -> GND (0,100), UUT.neg (0,40) -> GND (0,100)
    wires.push(
      { id: 'w_pos', points: [{ x: 0, y: -40 }, { x: 80, y: -40 }] },
      { id: 'w_ret', points: [{ x: 160, y: -40 }, { x: 160, y: 100 }, { x: 0, y: 100 }] },
      { id: 'w_neg', points: [{ x: 0, y: 40 }, { x: 0, y: 100 }] },
    );
  } else {
    // General harness: 5V supply -> current-limiting resistor(s) -> UUT pins -> GND
    // Arrange every resistor neatly in column rx=2000 and 5V vertical rail at x=2400
    const worldPins = getAllWorldPins(uut, customIcs);
    const maxLaneY = 1400 + worldPins.length * 100;
    components.push(
      { id: 'v5', type: 'dc_source', label: 'V5', x: 2300, y: 700, rotation: 0, props: { voltage: 5 } },
      { id: 'gnd_v5', type: 'ground', label: 'GND0', x: 2300, y: 760, rotation: 0, props: {} }, // gnd=(2300,740) -> v5.neg
    );
    wires.push({
      id: 'w_v5_bus',
      points: [
        { x: 2300, y: 660 },
        { x: 2400, y: 660 },
        { x: 2400, y: maxLaneY },
      ],
    });

    worldPins.forEach((wp, idx) => {
      const pid = wp.pinId.toLowerCase();
      const isGroundPin = /^gnd\d*$/.test(pid) || pid === 'vss' || pid === 'com';
      const driveFrom5V = !isGroundPin && (idx % 2 === 0 || pid === 'inp' || pid === 'a' || pid === 'b' || pid === 'c' || pid === 'd' || pid === 'coil_a' || pid === 'vdd');

      // Escape perpendicular to the component boundary edge based on def.width / def.height
      const laneY = 1400 + idx * 100;
      const rx = 2000;
      let wirePts: Array<{ x: number; y: number }>;

      const onLeftEdge = wp.x <= -def.width / 2 + 1;
      const onRightEdge = wp.x >= def.width / 2 - 1;
      const onTopEdge = wp.y <= -def.height / 2 + 1;

      if (onLeftEdge && wp.x < 0) {
        const escX = -500 - idx * 40;
        wirePts = [
          { x: wp.x, y: wp.y },
          { x: escX, y: wp.y },
          { x: escX, y: laneY },
          { x: rx - 40, y: laneY },
        ];
      } else if (onRightEdge && wp.x > 0) {
        const escX = 500 + idx * 40;
        wirePts = [
          { x: wp.x, y: wp.y },
          { x: escX, y: wp.y },
          { x: escX, y: laneY },
          { x: rx - 40, y: laneY },
        ];
      } else if (onTopEdge || wp.y < 0) {
        const escY = -400 - idx * 40;
        const escX = 600 + idx * 40;
        wirePts = [
          { x: wp.x, y: wp.y },
          { x: wp.x, y: escY },
          { x: escX, y: escY },
          { x: escX, y: laneY },
          { x: rx - 40, y: laneY },
        ];
      } else {
        const escY = 400 + idx * 40;
        const escX = 600 + idx * 40;
        wirePts = [
          { x: wp.x, y: wp.y },
          { x: wp.x, y: escY },
          { x: escX, y: escY },
          { x: escX, y: laneY },
          { x: rx - 40, y: laneY },
        ];
      }

      if (isGroundPin) {
        wirePts[wirePts.length - 1] = { x: rx, y: laneY };
        components.push({
          id: `gnd_${idx}`,
          type: 'ground',
          label: `G_${idx}`,
          x: rx,
          y: laneY + 20,
          rotation: 0,
          props: {},
        });
        wires.push({ id: `w_pin_${idx}`, points: wirePts });
      } else {
        components.push({
          id: `r_${idx}`,
          type: 'resistor',
          label: `R_${idx}`,
          x: rx,
          y: laneY,
          rotation: 0,
          props: { resistance: 470, maxPower: 1 },
        });
        wires.push({ id: `w_pin_${idx}`, points: wirePts });

        if (driveFrom5V) {
          wires.push({
            id: `w_pwr_${idx}`,
            points: [
              { x: rx + 40, y: laneY },
              { x: 2400, y: laneY },
            ],
          });
        } else {
          components.push({
            id: `gnd_${idx}`,
            type: 'ground',
            label: `G_${idx}`,
            x: rx + 60,
            y: laneY + 20,
            rotation: 0,
            props: {},
          });
          wires.push({
            id: `w_gnd_${idx}`,
            points: [
              { x: rx + 40, y: laneY },
              { x: rx + 60, y: laneY },
            ],
          });
        }
      }
    });
  }

  return {
    uutId: uut.id,
    doc: {
      version: 1,
      name: `Sweep_${def.type}`,
      components,
      wires,
      probes: [
        { id: 'ch1', label: 'CH1', color: '#00f0ff', targetKey: null, enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch2', label: 'CH2', color: '#f43f5e', targetKey: null, enabled: false, vDiv: 2, offset: 0 },
        { id: 'ch3', label: 'CH3', color: '#10b981', targetKey: null, enabled: false, vDiv: 2, offset: 0 },
        { id: 'ch4', label: 'CH4', color: '#f59e0b', targetKey: null, enabled: false, vDiv: 2, offset: 0 },
      ],
      customIcs,
    },
  };
}

describe('Exhaustive Component Registry Sweep', () => {
  const registryEntries = Object.entries(COMPONENT_CATALOG);

  it('contains a complete registry with unique IDs/types across all components', () => {
    expect(registryEntries.length).toBeGreaterThanOrEqual(30);
    const seenTypes = new Set<string>();
    for (const [key, def] of registryEntries) {
      expect(key).toBe(def.type);
      expect(seenTypes.has(def.type)).toBe(false);
      seenTypes.add(def.type);
    }
  });

  for (const [compType, def] of registryEntries) {
    it(`[${compType}] has valid metadata/pins, simulates 50 timesteps safely, and round-trips .circuit.json`, () => {
      // (a) Valid metadata, unique pin IDs, non-empty pins, finite integer coordinates
      expect(def.type).toBe(compType);
      expect(def.name.trim().length).toBeGreaterThan(0);
      expect(def.shortName.trim().length).toBeGreaterThan(0);
      expect(def.width).toBeGreaterThan(0);
      expect(def.height).toBeGreaterThan(0);
      expect(def.pins.length).toBeGreaterThan(0);

      const pinIds = new Set<string>();
      for (const pin of def.pins) {
        expect(pin.id.trim().length).toBeGreaterThan(0);
        expect(pinIds.has(pin.id)).toBe(false);
        pinIds.add(pin.id);
        expect(Number.isFinite(pin.dx)).toBe(true);
        expect(Number.isFinite(pin.dy)).toBe(true);
        expect(['analog', 'digital', 'power', 'mixed']).toContain(pin.domain);
        expect(['in', 'out', 'bidir']).toContain(pin.direction);
      }

      // (b) Instantiate in solver harness, simulate 50 timesteps with zero NaN/Infinity/errors
      const { doc, uutId } = buildSafeTestHarness(def);
      const compiled = compileNetlist(doc.components, doc.wires, doc.customIcs);
      expect(compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

      const kernel = new SimulationKernel(structuredClone(doc));
      let lastSnap = kernel.getSnapshot();
      for (let step = 0; step < 50; step++) {
        lastSnap = kernel.advance(100e-6, 1, 500);
        for (let n = 0; n < lastSnap.nodeVoltages.length; n++) {
          const v = lastSnap.nodeVoltages[n]!;
          expect(Number.isFinite(v)).toBe(true);
          expect(Number.isNaN(v)).toBe(false);
        }
        for (let w = 0; w < lastSnap.wireCurrents.length; w++) {
          const cur = lastSnap.wireCurrents[w]!;
          expect(Number.isFinite(cur)).toBe(true);
          expect(Number.isNaN(cur)).toBe(false);
        }
      }
      expect(lastSnap.stepCount).toBe(50);

      const uutTel = lastSnap.componentTelemetry[uutId];
      expect(uutTel).toBeDefined();
      for (const pc of uutTel!.pinCurrents) {
        expect(Number.isFinite(pc)).toBe(true);
        expect(Number.isNaN(pc)).toBe(false);
      }

      // (c) Serialize to .circuit.json and deserialize identically
      const serialized = serializeCircuitFile(doc, compiled);
      expect(serialized.schema).toBe('eleclyra.circuit.v1');
      const parsed = parseCircuitFile(JSON.stringify(serialized));

      expect(parsed.document.name).toBe(doc.name);
      expect(parsed.document.components.length).toBe(doc.components.length);
      expect(parsed.document.wires.length).toBe(doc.wires.length);

      const origUut = doc.components.find((c) => c.id === uutId)!;
      const roundUut = parsed.document.components.find((c) => c.id === uutId)!;
      expect(roundUut).toBeDefined();
      expect(roundUut.type).toBe(origUut.type);
      expect(roundUut.label).toBe(origUut.label);
      expect(roundUut.x).toBe(origUut.x);
      expect(roundUut.y).toBe(origUut.y);
      expect(roundUut.rotation).toBe(origUut.rotation);
      expect(roundUut.props).toEqual(origUut.props);

      const recompiled = compileNetlist(
        parsed.document.components,
        parsed.document.wires,
        parsed.document.customIcs,
      );
      expect(recompiled.nodeCount).toBe(compiled.nodeCount);
      expect(recompiled.pinToNode).toEqual(compiled.pinToNode);
    });
  }
});
