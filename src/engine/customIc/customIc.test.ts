import { describe, expect, it } from 'vitest';
import { createEmptyProbes } from '../presets.ts';
import type { CircuitDocument, PlacedComponent, WireSegment } from '../types.ts';
import { compileNetlist } from '../netlist.ts';
import { SimulationKernel } from '../worker/simKernel.ts';
import { serializeCircuitFile, parseCircuitFile } from '../../types/circuit.ts';
import { buildCustomIcSvg, buildPackageLayout } from './packages.ts';
import {
  packageSelectionIntoSubcircuit,
  parseCustomIcFile,
  serializeCustomIcFile,
} from './packager.ts';
import {
  DEFAULT_VERILOG_IC_TEMPLATE,
  HC_SR04_SCRIPT_TEMPLATE,
} from './scriptEngine.ts';
import type { CustomIcDefinition } from './types.ts';

function makeDoc(
  name: string,
  components: PlacedComponent[],
  wires: WireSegment[] = [],
  customIcs?: Record<string, CustomIcDefinition>,
): CircuitDocument {
  return {
    version: 1,
    name,
    components,
    wires,
    probes: createEmptyProbes(),
    customIcs,
  };
}

describe('Phase 6: Custom IC Studio, Sub-Circuit Packaging & SPICE Importer', () => {
  it('encapsulates selected canvas parts into reusable Sub-Circuit Custom ICs in unified MNA', () => {
    // Source circuit: V1(10V) -> R1(1k) -> R2(1k) -> GND
    // r1 at (140, 100): a=(100,100), b=(180,100)
    // r2 at (180, 140, rot=90): a=(180,100), b=(180,180)
    const rawComps: PlacedComponent[] = [
      { id: 'v1', type: 'dc_source', label: 'V1', x: 60, y: 140, rotation: 0, props: { voltage: 10 } },
      { id: 'gnd1', type: 'ground', label: 'GND1', x: 60, y: 200, rotation: 0, props: {} },
      { id: 'r1', type: 'resistor', label: 'R1', x: 140, y: 100, rotation: 0, props: { resistance: 1000 } },
      { id: 'r2', type: 'resistor', label: 'R2', x: 180, y: 140, rotation: 90, props: { resistance: 1000 } },
      { id: 'gnd2', type: 'ground', label: 'GND2', x: 180, y: 200, rotation: 0, props: {} },
    ];
    const rawWires: WireSegment[] = [
      { id: 'w_in', points: [{ x: 60, y: 100 }, { x: 100, y: 100 }] },
      { id: 'w_gnd_ext', points: [{ x: 180, y: 180 }, { x: 180, y: 180 }] },
    ];

    const pkg = packageSelectionIntoSubcircuit(['r1', 'r2'], rawComps, rawWires);
    expect(pkg).not.toBeNull();
    // Should expose r1:a (external V1) and r2:b (external gnd2), keeping r1:b <-> r2:a internal!
    expect(pkg!.portBindings.some((b) => b.internalCompId === 'r1' && b.internalPinId === 'a')).toBe(true);
    expect(pkg!.portBindings.some((b) => b.internalCompId === 'r2' && b.internalPinId === 'b')).toBe(true);
    // Also expose r1:b or r2:a ONLY if boundary, here let's explicitly build a 3-pin divider IC ('in', 'out', 'gnd')
    const layout = buildPackageLayout('dip', [
      { id: 'in', label: 'IN', domain: 'analog', direction: 'in' },
      { id: 'out', label: 'OUT', domain: 'analog', direction: 'out' },
      { id: 'gnd', label: 'GND', domain: 'power', direction: 'bidir' },
    ]);

    const divIc: CustomIcDefinition = {
      schema: 'eleclyra.ic.v1',
      version: 1,
      id: 'ic_divider_2to1',
      name: 'Half-Scale Divider',
      shortName: 'DIV2',
      description: '1k/1k resistive divider subcircuit',
      packageType: 'dip',
      width: layout.width,
      height: layout.height,
      pins: layout.pins,
      brainMode: 'subcircuit',
      symbolSvg: buildCustomIcSvg({
        shortName: 'DIV2',
        packageType: 'dip',
        width: layout.width,
        height: layout.height,
        pins: layout.pins,
        brainMode: 'subcircuit',
      }),
      subcircuit: {
        components: [
          { id: 'r1', type: 'resistor', label: 'R1', x: 140, y: 100, rotation: 0, props: { resistance: 1000 } },
          { id: 'r2', type: 'resistor', label: 'R2', x: 180, y: 140, rotation: 90, props: { resistance: 1000 } },
        ],
        wires: [],
        portBindings: [
          { externalPinId: 'in', internalCompId: 'r1', internalPinId: 'a' },
          { externalPinId: 'out', internalCompId: 'r1', internalPinId: 'b' },
          { externalPinId: 'gnd', internalCompId: 'r2', internalPinId: 'b' },
        ],
      },
    };

    const divIn = layout.pins.find((p) => p.id === 'in')!;
    const divGnd = layout.pins.find((p) => p.id === 'gnd')!;

    // Place TWO independent instances at different voltages (10V and 6V) to verify hierarchical isolation
    const doc = makeDoc(
      'dual-subckt',
      [
        { id: 'v1', type: 'dc_source', label: 'V1', x: 60, y: 120, rotation: 0, props: { voltage: 10 } },
        { id: 'g1', type: 'ground', label: 'GND1', x: 60, y: 180, rotation: 0, props: {} },
        { id: 'ic1', type: 'custom_ic', label: 'U1', x: 200, y: 100, rotation: 0, props: { customIcId: divIc.id } },
        { id: 'g1r', type: 'ground', label: 'GND', x: 200 + divGnd.dx, y: 100 + divGnd.dy + 20, rotation: 0, props: {} },

        { id: 'v2', type: 'dc_source', label: 'V2', x: 60, y: 320, rotation: 0, props: { voltage: 6 } },
        { id: 'g2', type: 'ground', label: 'GND2', x: 60, y: 380, rotation: 0, props: {} },
        { id: 'ic2', type: 'custom_ic', label: 'U2', x: 200, y: 300, rotation: 0, props: { customIcId: divIc.id } },
        { id: 'g2r', type: 'ground', label: 'GND', x: 200 + divGnd.dx, y: 300 + divGnd.dy + 20, rotation: 0, props: {} },
      ],
      [
        { id: 'w1', points: [{ x: 60, y: 80 }, { x: 200 + divIn.dx, y: 100 + divIn.dy }] },
        { id: 'w2', points: [{ x: 60, y: 280 }, { x: 200 + divIn.dx, y: 300 + divIn.dy }] },
      ],
      { [divIc.id]: divIc },
    );

    const kernel = new SimulationKernel(doc);
    const snap = kernel.advance(0.001);
    expect(snap.converged).toBe(true);
    expect(snap.nodeVoltages[snap.netlist.pinToNode['ic1:out']!]!).toBeCloseTo(5.0, 4);
    expect(snap.nodeVoltages[snap.netlist.pinToNode['ic2:out']!]!).toBeCloseTo(3.0, 4);

    // Aggregated KCL pin current (pin 0 = IN = 5mA on U1, 3mA on U2) & total power
    expect(snap.componentTelemetry['ic1']!.pinCurrents[0]!).toBeCloseTo(0.005, 5);
    expect(snap.componentTelemetry['ic1']!.powerWatts).toBeCloseTo(0.05, 4);
    expect(snap.componentTelemetry['ic2']!.pinCurrents[0]!).toBeCloseTo(0.003, 5);
  });

  it('executes sandboxed TS/JS behavioral sensor script (HC-SR04 Ultrasonic) with zero global escape', () => {
    const layout = buildPackageLayout('dip', [
      { id: 'vcc', label: 'VCC', domain: 'power', direction: 'in' },
      { id: 'trig', label: 'TRIG', domain: 'mixed', direction: 'in' },
      { id: 'echo', label: 'ECHO', domain: 'mixed', direction: 'out' },
      { id: 'gnd', label: 'GND', domain: 'power', direction: 'bidir' },
    ]);

    // Check sandbox blocks window/globalThis/fetch cleanly while preserving Math & state
    const escapeTestSrc = `
      function onTick(pins: any, dt: number, state: any): void {
        const escaped = (typeof globalThis !== 'undefined' || typeof window !== 'undefined' || typeof fetch !== 'undefined');
        pins.ECHO = escaped ? 0 : 4.2;
      }
    `;
    const escIc: CustomIcDefinition = {
      schema: 'eleclyra.ic.v1',
      version: 1,
      id: 'ic_sandbox_chk',
      name: 'Sandbox Checker',
      shortName: 'SBOX',
      description: 'Sandbox test',
      packageType: 'dip',
      width: layout.width,
      height: layout.height,
      pins: layout.pins,
      brainMode: 'script',
      symbolSvg: '',
      script: { source: escapeTestSrc },
    };
    const escDoc = makeDoc(
      'sandbox-chk',
      [{ id: 'u1', type: 'custom_ic', label: 'U1', x: 200, y: 200, rotation: 0, props: { customIcId: escIc.id } }],
      [],
      { [escIc.id]: escIc },
    );
    const escKernel = new SimulationKernel(escDoc);
    const escSnap = escKernel.advance(0.0001);
    expect(escSnap.nodeVoltages[escSnap.netlist.pinToNode['u1:echo']!]!).toBeCloseTo(4.2, 1);

    // Real HC-SR04 Ultrasonic Distance Sensor timing test (distanceCm=10 -> 580us ECHO pulse)
    const sr04Ic: CustomIcDefinition = {
      schema: 'eleclyra.ic.v1',
      version: 1,
      id: 'ic_hcsr04',
      name: 'HC-SR04 Ultrasonic',
      shortName: 'SR04',
      description: 'Ultrasonic rangefinder',
      packageType: 'dip',
      width: layout.width,
      height: layout.height,
      pins: layout.pins,
      brainMode: 'script',
      symbolSvg: '',
      script: {
        source: HC_SR04_SCRIPT_TEMPLATE,
        defaultParams: { distanceCm: 10 },
      },
    };

    const srVcc = layout.pins.find((p) => p.id === 'vcc')!;
    const srTrig = layout.pins.find((p) => p.id === 'trig')!;
    const srGnd = layout.pins.find((p) => p.id === 'gnd')!;

    const doc = makeDoc(
      'hcsr04-test',
      [
        { id: 'v5b', type: 'dc_source', label: '5V', x: 20, y: 80, rotation: 0, props: { voltage: 5 } }, // pos=(20,40), neg=(20,120)
        { id: 'gnd', type: 'ground', label: 'GND', x: 20, y: 140, rotation: 0, props: {} }, // gnd=(20,120)
        { id: 'trig_in', type: 'logic_in', label: 'TRIG', x: 200 + srTrig.dx - 80, y: 100 + srTrig.dy, rotation: 0, props: { state: false, vdd: 5 } },
        { id: 'sr04', type: 'custom_ic', label: 'U1', x: 200, y: 100, rotation: 0, props: { customIcId: sr04Ic.id, distanceCm: 10 } },
        { id: 'gnd_ic', type: 'ground', label: 'GND2', x: 200 + srGnd.dx, y: 100 + srGnd.dy + 20, rotation: 0, props: {} },
      ],
      [
        { id: 'wv', points: [{ x: 20, y: 40 }, { x: 200 + srVcc.dx, y: 100 + srVcc.dy }] },
        { id: 'wt', points: [{ x: 200 + srTrig.dx - 40, y: 100 + srTrig.dy }, { x: 200 + srTrig.dx, y: 100 + srTrig.dy }] },
      ],
      { [sr04Ic.id]: sr04Ic },
    );

    const kernel = new SimulationKernel(doc);
    // Initial IDLE: ECHO ~ 0V
    let f = kernel.advance(0.0001, 200, 2000);
    const echoNode = f.netlist.pinToNode['sr04:echo']!;
    expect(f.nodeVoltages[echoNode]!).toBeLessThan(0.5);

    // Pulse TRIG HIGH for 30 us (>= 8us)
    doc.components.find((c) => c.id === 'trig_in')!.props.state = true;
    kernel.loadDocument(doc, false);
    kernel.advance(0.00004, 200, 2000);

    // Drop TRIG LOW -> sensor starts emitting ~580us ECHO HIGH pulse!
    doc.components.find((c) => c.id === 'trig_in')!.props.state = false;
    kernel.loadDocument(doc, false);
    f = kernel.advance(0.0001, 200, 2000); // 100us into 580us echo -> HIGH (~5V)
    expect(f.nodeVoltages[echoNode]!).toBeGreaterThan(4.5);

    // Wait past 580us -> ECHO returns LOW (~0V)
    f = kernel.advance(0.0006, 200, 2000);
    expect(f.nodeVoltages[echoNode]!).toBeLessThan(0.5);
  });

  it('executes QFP Behavioral Verilog Custom IC inside event-driven digital + MNA solver', () => {
    const layout = buildPackageLayout('qfp', [
      { id: 'clk', label: 'CLK', domain: 'digital', direction: 'in' },
      { id: 'rst', label: 'RST', domain: 'digital', direction: 'in' },
      { id: 'in0', label: 'IN0', domain: 'digital', direction: 'in' },
      { id: 'in1', label: 'IN1', domain: 'digital', direction: 'in' },
      { id: 'q0', label: 'Q0', domain: 'digital', direction: 'out' },
      { id: 'q1', label: 'Q1', domain: 'digital', direction: 'out' },
    ]);

    const verilogIc: CustomIcDefinition = {
      schema: 'eleclyra.ic.v1',
      version: 1,
      id: 'ic_qfp_cnt',
      name: 'XOR Accumulator IC',
      shortName: 'XACC',
      description: 'Clocked XOR counter',
      packageType: 'qfp',
      width: layout.width,
      height: layout.height,
      pins: layout.pins,
      brainMode: 'verilog',
      symbolSvg: buildCustomIcSvg({
        shortName: 'XACC',
        packageType: 'qfp',
        width: layout.width,
        height: layout.height,
        pins: layout.pins,
        brainMode: 'verilog',
      }),
      verilog: { source: DEFAULT_VERILOG_IC_TEMPLATE, vdd: 5.0 },
    };

    const icComp: PlacedComponent = {
      id: 'u_qfp',
      type: 'custom_ic',
      label: 'U1',
      x: 300,
      y: 200,
      rotation: 0,
      props: { customIcId: verilogIc.id, vdd: 5.0 },
    };

    const clkPinPos = layout.pins.find((p) => p.id === 'clk')!;
    const in0PinPos = layout.pins.find((p) => p.id === 'in0')!;

    // Place logic_in sources directly aligned to clk & in0 pins
    const doc = makeDoc(
      'verilog-qfp',
      [
        { id: 'clk_in', type: 'logic_in', label: 'CLK', x: 300 + clkPinPos.dx - 40, y: 200 + clkPinPos.dy, rotation: 0, props: { state: false, vdd: 5 } },
        { id: 'a_in', type: 'logic_in', label: 'IN0', x: 300 + in0PinPos.dx - 40, y: 200 + in0PinPos.dy, rotation: 0, props: { state: true, vdd: 5 } },
        icComp,
      ],
      [],
      { [verilogIc.id]: verilogIc },
    );

    const kernel = new SimulationKernel(doc);
    let snap = kernel.advance(0.001);
    const nQ0 = snap.netlist.pinToNode['u_qfp:q0']!;
    const nQ1 = snap.netlist.pinToNode['u_qfp:q1']!;
    expect(snap.nodeVoltages[nQ0]!).toBeLessThan(0.5);

    // Rising edge 1: in0=1, in1=0 -> 1^0=1 -> q = 1 (q0=5V, q1=0V)
    doc.components[0]!.props.state = true;
    kernel.loadDocument(doc, false);
    snap = kernel.advance(0.001);
    expect(snap.nodeVoltages[nQ0]!).toBeGreaterThan(4.5);
    expect(snap.nodeVoltages[nQ1]!).toBeLessThan(0.5);

    // Falling + Rising edge 2 -> q = 2 (q0=0V, q1=5V)
    doc.components[0]!.props.state = false;
    kernel.loadDocument(doc, false);
    kernel.advance(0.001);
    doc.components[0]!.props.state = true;
    kernel.loadDocument(doc, false);
    snap = kernel.advance(0.001);
    expect(snap.nodeVoltages[nQ0]!).toBeLessThan(0.5);
    expect(snap.nodeVoltages[nQ1]!).toBeGreaterThan(4.5);
  });

  it('imports SPICE .subckt & .model cards into real MNA Newton-Raphson physics', () => {
    // 1. SPICE RC Low-Pass Filter (.subckt RC_LPF IN OUT GND: R=1k, C=1u -> tau = 1ms)
    const rcLayout = buildPackageLayout('bga', [
      { id: 'in', label: 'IN', domain: 'analog', direction: 'in' },
      { id: 'out', label: 'OUT', domain: 'analog', direction: 'out' },
      { id: 'gnd', label: 'GND', domain: 'power', direction: 'bidir' },
    ]);
    const rcSpiceIc: CustomIcDefinition = {
      schema: 'eleclyra.ic.v1',
      version: 1,
      id: 'ic_spice_rc',
      name: 'SPICE RC Filter',
      shortName: 'RCLPF',
      description: 'SPICE .subckt 1k/1uF filter',
      packageType: 'bga',
      width: rcLayout.width,
      height: rcLayout.height,
      pins: rcLayout.pins,
      brainMode: 'spice',
      symbolSvg: '',
      spice: {
        source: `* 1ms Low-Pass Filter\n.subckt RC_LPF IN OUT GND\nR1 IN OUT 1k\nC1 OUT GND 1u\n.ends`,
      },
    };

    const inPos = rcLayout.pins.find((p) => p.id === 'in')!;
    const gndPos = rcLayout.pins.find((p) => p.id === 'gnd')!;
    const rcDoc = makeDoc(
      'spice-rc-test',
      [
        { id: 'v5', type: 'dc_source', label: 'VIN', x: 100, y: 140, rotation: 0, props: { voltage: 5.0 } },
        { id: 'gv', type: 'ground', label: 'GND1', x: 100, y: 200, rotation: 0, props: {} },
        { id: 'u_rc', type: 'custom_ic', label: 'U_RC', x: 260, y: 140, rotation: 0, props: { customIcId: rcSpiceIc.id } },
        { id: 'gu', type: 'ground', label: 'GND2', x: 260 + gndPos.dx, y: 140 + gndPos.dy + 20, rotation: 0, props: {} },
      ],
      [
        { id: 'w_vin', points: [{ x: 100, y: 100 }, { x: 260 + inPos.dx, y: 140 + inPos.dy }] },
      ],
      { [rcSpiceIc.id]: rcSpiceIc },
    );

    const rcKernel = new SimulationKernel(rcDoc);
    // Advance 1 ms (= 1 time constant): Vout(1ms) ~ 5*(1 - e^-1) ~ 3.16V (Backward Euler gives ~3.10-3.25V)
    const rcSnap = rcKernel.advance(0.001);
    const vOut1ms = rcSnap.nodeVoltages[rcSnap.netlist.pinToNode['u_rc:out']!]!;
    expect(vOut1ms).toBeGreaterThan(2.9);
    expect(vOut1ms).toBeLessThan(3.4);

    // 2. Standalone SPICE `.model` NPN BJT (2N2222) common-emitter active check
    const npnLayout = buildPackageLayout('dip', [
      { id: 'c', label: 'C', domain: 'analog', direction: 'bidir' },
      { id: 'b', label: 'B', domain: 'analog', direction: 'in' },
      { id: 'e', label: 'E', domain: 'analog', direction: 'bidir' },
    ]);
    const npnSpiceIc: CustomIcDefinition = {
      schema: 'eleclyra.ic.v1',
      version: 1,
      id: 'ic_2n2222',
      name: '2N2222A NPN Model',
      shortName: '2N2222',
      description: 'SPICE BJT .model',
      packageType: 'dip',
      width: npnLayout.width,
      height: npnLayout.height,
      pins: npnLayout.pins,
      brainMode: 'spice',
      symbolSvg: '',
      spice: { source: `.model Q2N2222 NPN(BF=200 IS=1e-14)` },
    };

    const cPin = npnLayout.pins.find((p) => p.id === 'c')!;
    const bPin = npnLayout.pins.find((p) => p.id === 'b')!;
    const ePin = npnLayout.pins.find((p) => p.id === 'e')!;
    // Base resistor Rb = 100k to 5V (~43uA base current * 200 ~ saturation through Rc=1k)
    const npnDoc = makeDoc(
      'spice-npn-test',
      [
        { id: 'vcc', type: 'dc_source', label: 'VCC', x: 60, y: 140, rotation: 0, props: { voltage: 5.0 } },
        { id: 'g0', type: 'ground', label: 'GND', x: 60, y: 200, rotation: 0, props: {} },
        { id: 'rc', type: 'resistor', label: 'RC', x: 180, y: 100, rotation: 0, props: { resistance: 1000 } },
        { id: 'rb', type: 'resistor', label: 'RB', x: 180, y: 140, rotation: 0, props: { resistance: 100000 } },
        { id: 'u_npn', type: 'custom_ic', label: 'Q1', x: 340, y: 160, rotation: 0, props: { customIcId: npnSpiceIc.id } },
        { id: 'ge', type: 'ground', label: 'GND_E', x: 340 + ePin.dx, y: 160 + ePin.dy + 20, rotation: 0, props: {} },
      ],
      [
        { id: 'w_vcc', points: [{ x: 60, y: 100 }, { x: 140, y: 100 }, { x: 140, y: 140 }] },
        { id: 'w_c', points: [{ x: 220, y: 100 }, { x: 340 + cPin.dx, y: 160 + cPin.dy }] },
        { id: 'w_b', points: [{ x: 220, y: 140 }, { x: 340 + bPin.dx, y: 160 + bPin.dy }] },
      ],
      { [npnSpiceIc.id]: npnSpiceIc },
    );

    const npnKernel = new SimulationKernel(npnDoc);
    const npnSnap = npnKernel.advance(0.001);
    const vc = npnSnap.nodeVoltages[npnSnap.netlist.pinToNode['u_npn:c']!]!;
    const vb = npnSnap.nodeVoltages[npnSnap.netlist.pinToNode['u_npn:b']!]!;
    expect(vb).toBeGreaterThan(0.55);
    expect(vb).toBeLessThan(0.85);
    expect(vc).toBeLessThan(0.6); // Driven strongly into saturation (< 0.6V from 5V rail through 1k)
  });

  it('exports/imports standalone .ic.json and bundles Custom ICs inside saved .circuit.json files', () => {
    const layout = buildPackageLayout('custom', [
      { id: 'a', label: 'A', domain: 'analog', direction: 'in', side: 'left' },
      { id: 'y', label: 'Y', domain: 'analog', direction: 'out', side: 'top' },
    ]);
    const originalIc: CustomIcDefinition = {
      schema: 'eleclyra.ic.v1',
      version: 1,
      id: 'ic_amp_gain2',
      name: 'Precision Buffer x2',
      shortName: 'BUF2',
      description: 'Gain-of-2 custom buffer',
      packageType: 'custom',
      width: layout.width,
      height: layout.height,
      pins: layout.pins,
      brainMode: 'script',
      symbolSvg: '',
      script: { source: 'function onTick(pins) { pins.Y = pins.A * 2; }' },
    };

    // 1. Standalone `.ic.json` round-trip (verifies embedded custom SVG & schema)
    const icJson = serializeCustomIcFile(originalIc);
    expect(icJson).toContain('eleclyra.ic.v1');
    expect(icJson).toContain('<svg');
    const parsedIc = parseCustomIcFile(icJson);
    expect(parsedIc.id).toBe(originalIc.id);
    expect(parsedIc.packageType).toBe('custom');
    expect(parsedIc.pins).toHaveLength(2);
    expect(parsedIc.symbolSvg.startsWith('<svg')).toBe(true);

    // 2. `.circuit.json` bundled Custom IC round-trip & simulation without external registry
    const doc = makeDoc(
      'shared-bundle',
      [
        { id: 'vin', type: 'dc_source', label: 'VIN', x: 60, y: 120, rotation: 0, props: { voltage: 2.1 } },
        { id: 'g', type: 'ground', label: 'GND', x: 60, y: 180, rotation: 0, props: {} },
        { id: 'u1', type: 'custom_ic', label: 'U1', x: 200, y: 100, rotation: 0, props: { customIcId: parsedIc.id } },
      ],
      [
        {
          id: 'w1',
          points: [
            { x: 60, y: 80 },
            { x: 200 + parsedIc.pins.find((p) => p.id === 'a')!.dx, y: 100 + parsedIc.pins.find((p) => p.id === 'a')!.dy },
          ],
        },
      ],
      { [parsedIc.id]: parsedIc },
    );

    const net = compileNetlist(doc.components, doc.wires, doc.customIcs);
    const circuitJson = JSON.stringify(serializeCircuitFile(doc, net));
    const restored = parseCircuitFile(circuitJson);
    expect(restored.document.customIcs?.[parsedIc.id]?.name).toBe('Precision Buffer x2');

    // Simulating directly from restored `.circuit.json` produces exact 4.2V output!
    const simKernel = new SimulationKernel(restored.document);
    const snap = simKernel.advance(0.0005);
    expect(snap.nodeVoltages[snap.netlist.pinToNode['u1:y']!]!).toBeCloseTo(4.2, 2);
  });
});
