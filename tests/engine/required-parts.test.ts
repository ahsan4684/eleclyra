import { describe, expect, it } from 'vitest';
import { CURATED_NAMED_PARTS } from '../../src/catalog/namedParts.ts';
import type { CatalogPart } from '../../src/catalog/parametricGenerator.ts';
import { CatalogSearchEngine } from '../../src/catalog/searchIndex.ts';
import { getAllWorldPins, getComponentDef } from '../../src/engine/catalog.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
import type { CircuitDocument, PlacedComponent, WireSegment } from '../../src/engine/types.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';

const MANDATORY_QUERIES: string[] = [
  // Microcontrollers (18 + aliases)
  'esp32',
  'esp-32',
  'esp32-s3',
  'esp32-c3',
  'esp8266',
  'nodemcu',
  'arduino uno',
  'arduino nano',
  'arduino mega',
  'arduino leonardo',
  'attiny85',
  'rp2040',
  'raspberry pi pico',
  'stm32f103',
  'blue pill',
  'stm32f401',
  'nucleo',
  'stm32f411',
  'pic16f877a',
  '8051',
  'at89c51',
  'msp430',
  'teensy',
  'eleclyrauno',
  // FPGAs & PLDs (4 + aliases)
  'ice40',
  'ice40up5k',
  'artix-7',
  'basys3',
  'cyclone',
  'generic verilog fpga',
  // Sensors & Modules (16 + aliases)
  'hc-sr04',
  'hcsr04',
  'dht11',
  'dht22',
  'pir',
  'tcrt5000',
  'tcrt5900',
  'tsop38238',
  'vl53l0x',
  'mpu6050',
  'acs712',
  'zmpt101b',
  'mq-2',
  'hall effect',
  'rotary encoder',
  'analog joystick',
  '4x4 keypad',
  // Motor Drivers & Displays (10 + aliases)
  'l298n',
  'l293d',
  'drv8825',
  'a4988',
  'cytron md10c',
  '7-segment',
  '16x2 i2c lcd',
  'ssd1306',
  'oled',
  '8x8 led matrix',
  'ws2812b',
  'neopixel',
  // Power & Analog ICs (15)
  'lm7805',
  'lm7812',
  'ams1117',
  'lm317',
  'lm2596',
  'mt3608',
  'ne555',
  '555',
  'ne556',
  'lm741',
  'lm358',
  'tl072',
  'ads1115',
  'mcp3008',
  'mcp4725',
  'pc817',
  // Missing Named Semiconductors & Passives
  '1n4007',
  '1n4148',
  '1n5819',
  'zener',
  'tvs diode',
  '2n2222',
  'bc547',
  '2n3904',
  '2n3906',
  'tip122',
  'irfz44n',
  'irlz44n',
  '2n7000',
  'irf9540',
  'igbt',
  'scr',
  'triac',
  'diac',
  'ceramic capacitor',
  'electrolytic',
  'tantalum',
  'film capacitor',
  'supercapacitor',
  'variable capacitor',
  'potentiometer',
  'ldr',
  'ntc thermistor',
  'ptc thermistor',
  'varistor',
  'transformer',
  // Digital Logic (74xx & 40xx)
  '74hc00',
  '74hc04',
  '74hc08',
  '74hc32',
  '74hc86',
  '74hc595',
  '74hc165',
  '74hc138',
  '74hc244',
  '74hc245',
  'cd4017',
  'cd4026',
];

function buildPartHarness(part: CatalogPart): { doc: CircuitDocument; uutId: string } {
  const baseDef = getComponentDef({
    id: 'probe_tmp',
    type: part.archetype,
    label: part.mpn,
    x: 0,
    y: 0,
    rotation: 0,
    props: { ...part.props },
  });

  const uut: PlacedComponent = {
    id: `uut_${part.id}`,
    type: part.archetype,
    label: part.mpn.slice(0, 12),
    x: 0,
    y: 0,
    rotation: 0,
    props: { ...baseDef.defaultProps, ...part.props },
  };
  const def = getComponentDef(uut);
  const worldPins = getAllWorldPins(uut);
  const components: PlacedComponent[] = [uut];
  const wires: WireSegment[] = [];

  if (uut.type === 'ground' || uut.type === 'dc_source' || uut.type === 'func_gen') {
    components.push(
      { id: 'r_lim', type: 'resistor', label: 'R_LIM', x: 200, y: 0, rotation: 0, props: { resistance: 470, maxPower: 1 } },
      { id: 'gnd_ref', type: 'ground', label: 'GND', x: 240, y: 60, rotation: 0, props: {} },
    );
    const p0 = worldPins[0]!;
    wires.push({ id: 'w0', points: [{ x: p0.x, y: p0.y }, { x: 160, y: 0 }] });
    if (worldPins[1]) {
      wires.push({ id: 'w1', points: [{ x: worldPins[1].x, y: worldPins[1].y }, { x: 240, y: 40 }] });
    } else {
      wires.push({ id: 'w1', points: [{ x: 240, y: 0 }, { x: 240, y: 40 }] });
    }
  } else {
    const maxLaneY = 1400 + worldPins.length * 100;
    // boards with 70+ header pins need the probe column further out than the pin escape routes
    const reach = worldPins.length * 40;
    components.push(
      { id: 'v5', type: 'dc_source', label: 'V5', x: 2300 + reach, y: 700, rotation: 0, props: { voltage: 5 } },
      { id: 'gnd_v5', type: 'ground', label: 'GND0', x: 2300 + reach, y: 760, rotation: 0, props: {} },
    );
    wires.push({
      id: 'w_v5_bus',
      points: [
        { x: 2300 + reach, y: 660 },
        { x: 2400 + reach, y: 660 },
        { x: 2400 + reach, y: maxLaneY },
      ],
    });

    worldPins.forEach((wp, idx) => {
      const pid = wp.pinId.toLowerCase();
      const isGroundPin = /^gnd\d*$/.test(pid) || pid === 'vss' || pid === 'com';
      const driveFrom5V = !isGroundPin && (idx % 2 === 0 || pid === 'vcc' || pid === 'vdd' || pid === 'vs' || pid === '3v3' || pid === '5v');
      const laneY = 1400 + idx * 100;
      const rx = 2000 + reach;

      let wirePts: Array<{ x: number; y: number }>;
      if (wp.x <= -def.width / 2 + 1 && wp.x < 0) {
        const escX = -500 - idx * 40;
        wirePts = [{ x: wp.x, y: wp.y }, { x: escX, y: wp.y }, { x: escX, y: laneY }, { x: rx - 40, y: laneY }];
      } else if (wp.x >= def.width / 2 - 1 && wp.x > 0) {
        const escX = 500 + idx * 40;
        wirePts = [{ x: wp.x, y: wp.y }, { x: escX, y: wp.y }, { x: escX, y: laneY }, { x: rx - 40, y: laneY }];
      } else {
        const escY = wp.y < 0 ? -400 - idx * 40 : 400 + idx * 40;
        const escX = 600 + idx * 40;
        wirePts = [{ x: wp.x, y: wp.y }, { x: wp.x, y: escY }, { x: escX, y: escY }, { x: escX, y: laneY }, { x: rx - 40, y: laneY }];
      }

      if (isGroundPin) {
        wirePts[wirePts.length - 1] = { x: rx, y: laneY };
        components.push({ id: `gnd_${idx}`, type: 'ground', label: `G_${idx}`, x: rx, y: laneY + 20, rotation: 0, props: {} });
        wires.push({ id: `w_pin_${idx}`, points: wirePts });
      } else {
        components.push({ id: `r_${idx}`, type: 'resistor', label: `R_${idx}`, x: rx, y: laneY, rotation: 0, props: { resistance: 470, maxPower: 1 } });
        wires.push({ id: `w_pin_${idx}`, points: wirePts });
        if (driveFrom5V) {
          wires.push({ id: `w_pwr_${idx}`, points: [{ x: rx + 40, y: laneY }, { x: 2400 + reach, y: laneY }] });
        } else {
          components.push({ id: `gnd_${idx}`, type: 'ground', label: `G_${idx}`, x: rx + 60, y: laneY + 20, rotation: 0, props: {} });
          wires.push({ id: `w_gnd_${idx}`, points: [{ x: rx + 40, y: laneY }, { x: rx + 60, y: laneY }] });
        }
      }
    });
  }

  return {
    uutId: uut.id,
    doc: {
      version: 1,
      name: `Audit_${part.id}`,
      components,
      wires,
      probes: [
        { id: 'ch1', label: 'CH1', color: '#00f0ff', targetKey: null, enabled: false, vDiv: 2, offset: 0 },
        { id: 'ch2', label: 'CH2', color: '#f43f5e', targetKey: null, enabled: false, vDiv: 2, offset: 0 },
        { id: 'ch3', label: 'CH3', color: '#10b981', targetKey: null, enabled: false, vDiv: 2, offset: 0 },
        { id: 'ch4', label: 'CH4', color: '#f59e0b', targetKey: null, enabled: false, vDiv: 2, offset: 0 },
      ],
    },
  };
}

function setSourceState(
  kernel: SimulationKernel,
  doc: CircuitDocument,
  compId: string,
  stateVal: number,
): void {
  const c = doc.components.find((item) => item.id === compId);
  if (c) c.props.state = stateVal;
  kernel.loadDocument(structuredClone(doc), false);
}

describe('Mandatory Parts Catalog & Physics Simulation Audit', () => {
  const engine = new CatalogSearchEngine();
  // Warm up FlexSearch/V8 JIT once before timing assertions
  engine.search({ query: 'resistor', limit: 10 });
  const auditedPartsMap = new Map<string, CatalogPart>();
  const elapsedSamples: number[] = [];

  for (const query of MANDATORY_QUERIES) {
    it(`local search finds "${query}" cleanly`, () => {
      const res = engine.search({ query, limit: 25 });
      const localHits = res.parts.filter((p) => p.source !== 'external');
      expect(localHits.length).toBeGreaterThan(0);
      expect(res.elapsedMs).toBeLessThan(250);
      elapsedSamples.push(res.elapsedMs);
      if (!auditedPartsMap.has(localHits[0]!.id)) {
        auditedPartsMap.set(localHits[0]!.id, localHits[0]!);
      }
    });
  }

  it('maintains <15ms average search latency across all mandatory queries', () => {
    expect(elapsedSamples.length).toBe(MANDATORY_QUERIES.length);
    const avgMs = elapsedSamples.reduce((a, b) => a + b, 0) / elapsedSamples.length;
    expect(avgMs).toBeLessThan(15);
  });

  for (const seed of CURATED_NAMED_PARTS) {
    it(`[${seed.id}] (${seed.mpn}) instantiates cleanly and simulates 50 timesteps without NaN/Infinity`, () => {
      const { doc, uutId } = buildPartHarness({ ...seed, source: 'parametric' });
      const compiled = compileNetlist(doc.components, doc.wires, doc.customIcs);
      expect(compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

      const kernel = new SimulationKernel(structuredClone(doc));
      let snap = kernel.getSnapshot();
      for (let step = 0; step < 50; step++) {
        snap = kernel.advance(100e-6, 1, 500);
        for (let i = 0; i < snap.nodeVoltages.length; i++) {
          expect(Number.isFinite(snap.nodeVoltages[i]!)).toBe(true);
        }
      }
      expect(snap.stepCount).toBe(50);
      expect(snap.componentTelemetry[uutId]).toBeDefined();
    });
  }

  it('HC-SR04 emits calibrated ECHO pulse after >=10us TRIG excitation', () => {
    const doc: CircuitDocument = {
      version: 1,
      name: 'HC-SR04 Echo Physics',
      components: [
        { id: 'v5', type: 'dc_source', label: 'V5', x: -300, y: 0, rotation: 0, props: { voltage: 5 } },
        { id: 'gnd1', type: 'ground', label: 'GND', x: -300, y: 80, rotation: 0, props: {} },
        { id: 'trig', type: 'logic_in', label: 'TRIG_IN', x: -200, y: 20, rotation: 0, props: { state: 1 } },
        { id: 'us', type: 'comparator', label: 'U1', x: 0, y: 0, rotation: 0, props: { deviceId: 'hc_sr04', distanceCm: 10, vdd: 5.0 } },
        { id: 'r_echo', type: 'resistor', label: 'R_ECHO', x: 200, y: -20, rotation: 0, props: { resistance: 10000 } },
        { id: 'gnd2', type: 'ground', label: 'GND2', x: 260, y: 40, rotation: 0, props: {} },
      ],
      wires: [
        { id: 'w_v', points: [{ x: -300, y: -40 }, { x: -120, y: -40 }, { x: -120, y: -20 }, { x: -70, y: -20 }] },
        { id: 'w_g1', points: [{ x: -300, y: 40 }, { x: -300, y: 60 }] },
        { id: 'w_t', points: [{ x: -180, y: 20 }, { x: -70, y: 20 }] },
        { id: 'w_ug', points: [{ x: 70, y: 20 }, { x: 260, y: 20 }] },
        { id: 'w_e', points: [{ x: 70, y: -20 }, { x: 160, y: -20 }] },
        { id: 'w_er', points: [{ x: 240, y: -20 }, { x: 260, y: -20 }, { x: 260, y: 20 }] },
      ],
      probes: [],
    };
    const net = compileNetlist(doc.components, doc.wires);
    const echoNode = net.pinToNode['us:echo'];
    expect(echoNode).toBeGreaterThanOrEqual(0);

    const kernel = new SimulationKernel(structuredClone(doc));
    // Hold TRIG HIGH >= 15us (2 x 10us) then drop TRIG LOW to start ECHO pulse
    kernel.advance(10e-6, 1, 100);
    kernel.advance(10e-6, 1, 100);
    setSourceState(kernel, doc, 'trig', 0);
    const snap = kernel.advance(50e-6, 1, 100);
    expect(snap.nodeVoltages[echoNode!]).toBeGreaterThan(3.5);
  });

  it('74HC595 shifts serial bit DS=1 into Q0 on SHCP/STCP rising edges', () => {
    const doc: CircuitDocument = {
      version: 1,
      name: '74HC595 Shift Register Physics',
      components: [
        { id: 'v5', type: 'dc_source', label: 'V5', x: -300, y: -60, rotation: 0, props: { voltage: 5 } },
        { id: 'g0', type: 'ground', label: 'GND', x: -300, y: 60, rotation: 0, props: {} },
        { id: 'ds', type: 'logic_in', label: 'DS', x: -200, y: -40, rotation: 0, props: { state: 1 } },
        { id: 'shcp', type: 'logic_in', label: 'SHCP', x: -200, y: -20, rotation: 0, props: { state: 0 } },
        { id: 'stcp', type: 'logic_in', label: 'STCP', x: -200, y: 0, rotation: 0, props: { state: 0 } },
        { id: 'sr', type: 'counter4', label: 'U595', x: 0, y: 0, rotation: 0, props: { deviceId: 'ic_74hc595' } },
      ],
      wires: [
        { id: 'w_v', points: [{ x: -300, y: -100 }, { x: -75, y: -100 }, { x: -75, y: -60 }] },
        { id: 'w_mr', points: [{ x: -300, y: -100 }, { x: -120, y: 40 }, { x: -75, y: 40 }] },
        { id: 'w_oe', points: [{ x: -300, y: -20 }, { x: -300, y: 40 }] },
        { id: 'w_oeg', points: [{ x: -300, y: 40 }, { x: -100, y: 20 }, { x: -75, y: 20 }] },
        { id: 'w_srg', points: [{ x: -300, y: 40 }, { x: -100, y: 60 }, { x: -75, y: 60 }] },
        { id: 'w_ds', points: [{ x: -180, y: -40 }, { x: -75, y: -40 }] },
        { id: 'w_sh', points: [{ x: -180, y: -20 }, { x: -75, y: -20 }] },
        { id: 'w_st', points: [{ x: -180, y: 0 }, { x: -75, y: 0 }] },
      ],
      probes: [],
    };
    const net = compileNetlist(doc.components, doc.wires);
    const q0Node = net.pinToNode['sr:q0'];
    expect(q0Node).toBeGreaterThanOrEqual(0);

    const kernel = new SimulationKernel(structuredClone(doc));
    kernel.advance(10e-6, 1, 100);
    // Rising edge on SHCP shifts bit DS=1 into stage 0
    setSourceState(kernel, doc, 'shcp', 1);
    kernel.advance(10e-6, 1, 100);
    // Rising edge on STCP latches shifted bit onto Q0
    setSourceState(kernel, doc, 'stcp', 1);
    const snap = kernel.advance(10e-6, 1, 100);
    expect(snap.nodeVoltages[q0Node!]).toBeGreaterThan(3.5);
  });

  it('L298N Dual H-Bridge reverses motor output polarity when IN1/IN2 swap', () => {
    const doc: CircuitDocument = {
      version: 1,
      name: 'L298N H-Bridge Polarity',
      components: [
        { id: 'vs', type: 'dc_source', label: 'V12', x: -320, y: -80, rotation: 0, props: { voltage: 12 } },
        { id: 'gnd', type: 'ground', label: 'GND', x: -320, y: 60, rotation: 0, props: {} },
        { id: 'ena', type: 'logic_in', label: 'ENA', x: -220, y: -20, rotation: 0, props: { state: 1 } },
        { id: 'in1', type: 'logic_in', label: 'IN1', x: -220, y: 0, rotation: 0, props: { state: 1 } },
        { id: 'in2', type: 'logic_in', label: 'IN2', x: -220, y: 20, rotation: 0, props: { state: 0 } },
        { id: 'hb', type: 'comparator', label: 'L298N', x: 0, y: 0, rotation: 0, props: { deviceId: 'l298n' } },
        { id: 'load', type: 'resistor', label: 'R_MOT', x: 200, y: -20, rotation: 90, props: { resistance: 100, maxPower: 10 } },
      ],
      wires: [
        { id: 'w_vs', points: [{ x: -320, y: -120 }, { x: -80, y: -120 }, { x: -80, y: -80 }] },
        { id: 'w_g', points: [{ x: -320, y: -40 }, { x: -320, y: 40 }] },
        { id: 'w_hbg', points: [{ x: -320, y: 40 }, { x: -120, y: 40 }, { x: -120, y: -60 }, { x: -80, y: -60 }] },
        { id: 'w_ena', points: [{ x: -200, y: -20 }, { x: -80, y: -20 }] },
        { id: 'w_in1', points: [{ x: -200, y: 0 }, { x: -80, y: 0 }] },
        { id: 'w_in2', points: [{ x: -200, y: 20 }, { x: -80, y: 20 }] },
        { id: 'w_o1', points: [{ x: 80, y: -60 }, { x: 200, y: -60 }] },
        { id: 'w_o2', points: [{ x: 80, y: -40 }, { x: 200, y: -40 }, { x: 200, y: 20 }] },
      ],
      probes: [],
    };
    const net = compileNetlist(doc.components, doc.wires);
    const out1 = net.pinToNode['hb:out1']!;
    const out2 = net.pinToNode['hb:out2']!;

    const kernel = new SimulationKernel(structuredClone(doc));
    const fwdSnap = kernel.advance(100e-6, 1, 100);
    expect(fwdSnap.nodeVoltages[out1]! - fwdSnap.nodeVoltages[out2]!).toBeGreaterThan(5.0);

    setSourceState(kernel, doc, 'in1', 0);
    setSourceState(kernel, doc, 'in2', 1);
    const revSnap = kernel.advance(100e-6, 1, 100);
    expect(revSnap.nodeVoltages[out2]! - revSnap.nodeVoltages[out1]!).toBeGreaterThan(5.0);
  });

  it('LM317 Adjustable Regulator holds VOUT = Vadj + 1.25V with divider', () => {
    const doc: CircuitDocument = {
      version: 1,
      name: 'LM317 3.75V Regulation',
      components: [
        { id: 'vin', type: 'dc_source', label: 'V12', x: -220, y: 0, rotation: 0, props: { voltage: 12 } },
        { id: 'gnd', type: 'ground', label: 'GND', x: -220, y: 80, rotation: 0, props: {} },
        { id: 'reg', type: 'ldo_reg', label: 'U_LM317', x: 0, y: 0, rotation: 0, props: { deviceId: 'lm317' } },
        { id: 'r1', type: 'resistor', label: 'R1', x: 160, y: -40, rotation: 0, props: { resistance: 240 } },
        { id: 'r2', type: 'resistor', label: 'R2', x: 160, y: 80, rotation: 0, props: { resistance: 480 } },
        { id: 'g2', type: 'ground', label: 'GND2', x: 220, y: 100, rotation: 0, props: {} },
      ],
      wires: [
        { id: 'w_in', points: [{ x: -220, y: -40 }, { x: -70, y: -40 }, { x: -70, y: -20 }] },
        { id: 'w_g', points: [{ x: -220, y: 40 }, { x: -220, y: 60 }] },
        { id: 'w_out_r1', points: [{ x: 70, y: 0 }, { x: 120, y: 0 }, { x: 120, y: -40 }] },
        { id: 'w_r1_adj', points: [{ x: 200, y: -40 }, { x: 200, y: 20 }, { x: -70, y: 20 }] },
        { id: 'w_adj_r2', points: [{ x: -70, y: 20 }, { x: 120, y: 20 }, { x: 120, y: 80 }] },
        { id: 'w_r2_g', points: [{ x: 200, y: 80 }, { x: 220, y: 80 }] },
      ],
      probes: [],
    };
    const net = compileNetlist(doc.components, doc.wires);
    const outNode = net.pinToNode['reg:out']!;
    const kernel = new SimulationKernel(structuredClone(doc));
    const snap = kernel.advance(100e-6, 1, 100);
    // R1=240, R2=480 -> expected Vout = 1.25 * (1 + 480/240) = 3.75V
    expect(snap.nodeVoltages[outNode]!).toBeGreaterThan(3.4);
    expect(snap.nodeVoltages[outNode]!).toBeLessThan(4.1);
  });
});
