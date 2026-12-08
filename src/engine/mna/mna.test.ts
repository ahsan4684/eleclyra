import { describe, expect, it } from 'vitest';
import { compileNetlist } from '../netlist.ts';
import type { PlacedComponent, WireSegment } from '../types.ts';
import { MnaSolver } from './mnaSolver.ts';
import { computeWireCurrents } from './wireCurrents.ts';

function makeComp(
  id: string,
  type: PlacedComponent['type'],
  x: number,
  y: number,
  props: PlacedComponent['props'] = {},
  rotation: 0 | 90 | 180 | 270 = 0,
): PlacedComponent {
  return { id, type, label: id, x, y, rotation, props };
}

describe('MNA Analog & Mixed-Signal Physics Solver', () => {
  it('solves a 10V resistive voltage divider (1k + 3k) accurately with KCL', () => {
    const components: PlacedComponent[] = [
      makeComp('gnd', 'ground', 0, 160),
      makeComp('v1', 'dc_source', 0, 80, { voltage: 10 }),
      makeComp('r1', 'resistor', 100, 40, { resistance: 1000 }),
      makeComp('r2', 'resistor', 200, 100, { resistance: 3000 }, 90),
    ];
    // v1: pos=(0,40), neg=(0,120). gnd=(0,140).
    // r1(rot=0): a=(60,40), b=(140,40).
    // r2(rot=90): a=(200,60), b=(200,140).
    const wires: WireSegment[] = [
      { id: 'w1', points: [{ x: 0, y: 40 }, { x: 60, y: 40 }] },
      { id: 'w2', points: [{ x: 140, y: 40 }, { x: 200, y: 40 }, { x: 200, y: 60 }] },
      { id: 'w3', points: [{ x: 0, y: 120 }, { x: 0, y: 140 }] },
      { id: 'w4', points: [{ x: 200, y: 140 }, { x: 0, y: 140 }] },
    ];

    const netlist = compileNetlist(components, wires);
    const solver = new MnaSolver();
    const res = solver.step(components, netlist, 0, 0);

    expect(res.converged).toBe(true);
    const vMid = res.nodeVoltages[netlist.pinToNode['r1:b']!]!;
    expect(vMid).toBeCloseTo(7.5, 4); // 10 * 3000 / 4000 = 7.5V

    const iR1 = res.pinCurrentsByComp['r1']![0]!;
    expect(iR1).toBeCloseTo(0.0025, 6); // 2.5mA

    const wireCurrents = computeWireCurrents(components, wires, netlist, res.pinCurrentsByComp);
    expect(wireCurrents[0]!).toBeCloseTo(0.0025, 6);
    expect(wireCurrents[1]!).toBeCloseTo(0.0025, 6);
  });

  it('solves RC charging transient matching exponential tau = R * C', () => {
    // 5V -> 1k -> C(100uF) -> GND. tau = 1000 * 1e-4 = 0.1s.
    const components: PlacedComponent[] = [
      makeComp('gnd', 'ground', 0, 160),
      makeComp('v1', 'dc_source', 0, 80, { voltage: 5 }),
      makeComp('r1', 'resistor', 100, 40, { resistance: 1000 }),
      makeComp('c1', 'capacitor', 200, 100, { capacitance: 1e-4 }, 90),
    ];
    const wires: WireSegment[] = [
      { id: 'w1', points: [{ x: 0, y: 40 }, { x: 60, y: 40 }] },
      { id: 'w2', points: [{ x: 140, y: 40 }, { x: 200, y: 40 }, { x: 200, y: 60 }] },
      { id: 'w3', points: [{ x: 0, y: 120 }, { x: 0, y: 140 }] },
      { id: 'w4', points: [{ x: 200, y: 140 }, { x: 0, y: 140 }] },
    ];
    const netlist = compileNetlist(components, wires);
    const solver = new MnaSolver();

    // Start transient from rest (uncharged capacitor = 0V)
    const dt = 0.0005; // 0.5ms step
    const steps = 200; // t = 0.1s = 1 * tau
    let lastRes = solver.step(components, netlist, dt, dt);
    for (let k = 2; k <= steps; k++) {
      lastRes = solver.step(components, netlist, k * dt, dt);
    }

    const vCap = lastRes.nodeVoltages[netlist.pinToNode['c1:a']!]!;
    const expected = 5 * (1 - Math.exp(-1)); // ~3.1606V
    expect(Math.abs(vCap - expected)).toBeLessThan(0.02);

    // Verify DC operating point (dt=0) yields full steady-state 5V
    const dcSolver = new MnaSolver();
    const dcRes = dcSolver.step(components, netlist, 0, 0);
    expect(dcRes.nodeVoltages[netlist.pinToNode['c1:a']!]!).toBeCloseTo(5.0, 3);
  });

  it('solves Shockley LED current accurately and flags overload without series resistor', () => {
    // Circuit 1: 5V -> 220 ohm -> Red LED (Vf ~ 1.85V) -> GND
    const components: PlacedComponent[] = [
      makeComp('gnd', 'ground', 0, 160),
      makeComp('v1', 'dc_source', 0, 80, { voltage: 5 }),
      makeComp('r1', 'resistor', 100, 40, { resistance: 220 }),
      makeComp('led1', 'led', 200, 100, { color: 'red', maxCurrentMa: 35 }, 90),
    ];
    // led1 rot=90: a=(200,60), k=(200,140)
    const wires: WireSegment[] = [
      { id: 'w1', points: [{ x: 0, y: 40 }, { x: 60, y: 40 }] },
      { id: 'w2', points: [{ x: 140, y: 40 }, { x: 200, y: 40 }, { x: 200, y: 60 }] },
      { id: 'w3', points: [{ x: 0, y: 120 }, { x: 0, y: 140 }] },
      { id: 'w4', points: [{ x: 200, y: 140 }, { x: 0, y: 140 }] },
    ];
    const netlist = compileNetlist(components, wires);
    const solver = new MnaSolver();
    const res = solver.step(components, netlist, 0, 0);

    expect(res.converged).toBe(true);
    const iLed = res.pinCurrentsByComp['led1']![0]!;
    // (5 - 1.85) / 220 ~ 14.3mA
    expect(iLed).toBeGreaterThan(0.012);
    expect(iLed).toBeLessThan(0.017);
    expect(res.ledBrightnessByComp['led1']!).toBeGreaterThan(0.5);
    expect(res.overloadedByComp['led1']).toBe(false);

    // Circuit 2: Remove resistor -> 1 ohm wire short directly across 5V -> overloaded!
    components[2] = makeComp('r1', 'resistor', 100, 40, { resistance: 1 });
    const resOver = solver.step(components, netlist, 0, 0);
    expect(resOver.converged).toBe(true);
    expect(resOver.pinCurrentsByComp['led1']![0]!).toBeGreaterThan(0.1);
    expect(resOver.overloadedByComp['led1']).toBe(true);
  });

  it('solves Op-Amp non-inverting amplifier (G = 1 + 2k/1k = 3x)', () => {
    // Vin = 2.0V -> OpAmp inp; out -> R_fb(2k) -> inn -> R_g(1k) -> GND
    // opamp at (200, 100): inp=(160,80), inn=(160,120), out=(240,100)
    const components: PlacedComponent[] = [
      makeComp('gnd', 'ground', 0, 200),
      makeComp('vin', 'dc_source', 40, 120, { voltage: 2.0 }), // pos=(40,80), neg=(40,160)
      makeComp('op1', 'opamp', 200, 100, { gain: 100000, railV: 12 }),
      makeComp('rf', 'resistor', 200, 180, { resistance: 2000 }), // a=(160,180), b=(240,180)
      makeComp('rg', 'resistor', 80, 180, { resistance: 1000 }), // a=(40,180), b=(120,180)
    ];
    const wires: WireSegment[] = [
      { id: 'w_in', points: [{ x: 40, y: 80 }, { x: 160, y: 80 }] },
      { id: 'w_fb1', points: [{ x: 240, y: 100 }, { x: 240, y: 180 }] },
      { id: 'w_fb2', points: [{ x: 160, y: 120 }, { x: 160, y: 180 }, { x: 120, y: 180 }] },
      { id: 'w_gnd1', points: [{ x: 40, y: 160 }, { x: 40, y: 180 }, { x: 0, y: 180 }] },
    ];
    const netlist = compileNetlist(components, wires);
    const solver = new MnaSolver();
    const res = solver.step(components, netlist, 0, 0);

    expect(res.converged).toBe(true);
    const vOut = res.nodeVoltages[netlist.pinToNode['op1:out']!]!;
    expect(vOut).toBeCloseTo(6.0, 2); // 2V * (1 + 2000/1000) = 6V
  });

  it('solves NMOSFET switching circuit (gate HIGH turns load ON, LOW turns OFF)', () => {
    // 5V -> R_load(100) -> Drain; Source -> GND; Gate -> Vgate
    // nmos at (200, 100): g=(160,100), d=(220,60), s=(220,140)
    const components: PlacedComponent[] = [
      makeComp('gnd', 'ground', 0, 200),
      makeComp('vdd', 'dc_source', 0, 100, { voltage: 5 }), // pos=(0,60), neg=(0,140)
      makeComp('vgate', 'dc_source', 100, 140, { voltage: 5 }), // pos=(100,100), neg=(100,180)
      makeComp('rload', 'resistor', 140, 60, { resistance: 100 }), // a=(100,60), b=(180,60)
      makeComp('m1', 'nmos', 200, 100, { vth: 1.8, kp: 0.5 }),
    ];
    const wires: WireSegment[] = [
      { id: 'w1', points: [{ x: 0, y: 60 }, { x: 100, y: 60 }] },
      { id: 'w2', points: [{ x: 180, y: 60 }, { x: 220, y: 60 }] },
      { id: 'w3', points: [{ x: 100, y: 100 }, { x: 160, y: 100 }] },
      { id: 'w4', points: [{ x: 0, y: 140 }, { x: 0, y: 180 }, { x: 100, y: 180 }, { x: 220, y: 180 }, { x: 220, y: 140 }] },
    ];
    const netlist = compileNetlist(components, wires);
    const solver = new MnaSolver();
    const resOn = solver.step(components, netlist, 0, 0);
    expect(resOn.converged).toBe(true);
    const vDrainOn = resOn.nodeVoltages[netlist.pinToNode['m1:d']!]!;
    expect(vDrainOn).toBeLessThan(0.5); // MOSFET strongly conducting

    // Now set Gate = 0V -> Cutoff
    components[2] = makeComp('vgate', 'dc_source', 100, 140, { voltage: 0 });
    const resOff = solver.step(components, netlist, 0, 0);
    const vDrainOff = resOff.nodeVoltages[netlist.pinToNode['m1:d']!]!;
    expect(vDrainOff).toBeGreaterThan(4.99);
  });

  it('solves NPN BJT common-emitter switch in active/saturation and cutoff', () => {
    // 5V -> Rc(1k) -> C; E -> GND; Vb_src -> Rb(10k) -> B
    // npn_bjt at (200, 100): b=(160,100), c=(220,60), e=(220,140)
    const components: PlacedComponent[] = [
      makeComp('gnd', 'ground', 0, 200),
      makeComp('vcc', 'dc_source', 0, 100, { voltage: 5 }), // pos=(0,60), neg=(0,140)
      makeComp('vbin', 'dc_source', 80, 140, { voltage: 5 }), // pos=(80,100), neg=(80,180)
      makeComp('rc', 'resistor', 140, 60, { resistance: 1000 }), // a=(100,60), b=(180,60)
      makeComp('rb', 'resistor', 120, 100, { resistance: 10000 }), // a=(80,100), b=(160,100)
      makeComp('q1', 'npn_bjt', 200, 100, { beta: 150 }),
    ];
    const wires: WireSegment[] = [
      { id: 'w1', points: [{ x: 0, y: 60 }, { x: 100, y: 60 }] },
      { id: 'w2', points: [{ x: 180, y: 60 }, { x: 220, y: 60 }] },
      { id: 'w3', points: [{ x: 0, y: 140 }, { x: 0, y: 180 }, { x: 80, y: 180 }, { x: 220, y: 180 }, { x: 220, y: 140 }] },
    ];
    const netlist = compileNetlist(components, wires);
    const solver = new MnaSolver();
    const resSat = solver.step(components, netlist, 0, 0);
    expect(resSat.converged).toBe(true);
    const vC = resSat.nodeVoltages[netlist.pinToNode['q1:c']!]!;
    const vB = resSat.nodeVoltages[netlist.pinToNode['q1:b']!]!;
    expect(vB).toBeGreaterThan(0.65);
    expect(vB).toBeLessThan(0.85);
    expect(vC).toBeLessThan(0.3); // Saturated!

    // Base driven to 0V -> Cutoff -> Vc ~ 5V
    components[2] = makeComp('vbin', 'dc_source', 80, 140, { voltage: 0 });
    const resCut = solver.step(components, netlist, 0, 0);
    expect(resCut.converged).toBe(true);
    expect(resCut.nodeVoltages[netlist.pinToNode['q1:c']!]!).toBeGreaterThan(4.99);
  });

  it('solves Zener 3.3V shunt voltage regulator and RL transient current', () => {
    // Zener test: 10V -> 1k -> K; A -> GND
    // zener at (200, 100) rot=90: a=(200,60), k=(200,140). Reverse bias: k at top! rot=270: a=(200,140), k=(200,60)
    const components: PlacedComponent[] = [
      makeComp('gnd', 'ground', 0, 160),
      makeComp('v1', 'dc_source', 0, 80, { voltage: 10 }), // pos=(0,40), neg=(0,120)
      makeComp('r1', 'resistor', 100, 40, { resistance: 1000 }), // a=(60,40), b=(140,40)
      makeComp('z1', 'zener', 200, 100, { vz: 3.3 }, 270), // k=(200,60), a=(200,140)
    ];
    const wires: WireSegment[] = [
      { id: 'w1', points: [{ x: 0, y: 40 }, { x: 60, y: 40 }] },
      { id: 'w2', points: [{ x: 140, y: 40 }, { x: 200, y: 40 }, { x: 200, y: 60 }] },
      { id: 'w3', points: [{ x: 0, y: 120 }, { x: 0, y: 140 }] },
      { id: 'w4', points: [{ x: 200, y: 140 }, { x: 0, y: 140 }] },
    ];
    const netlist = compileNetlist(components, wires);
    const solver = new MnaSolver();
    const resZ = solver.step(components, netlist, 0, 0);
    expect(resZ.converged).toBe(true);
    const vZener = resZ.nodeVoltages[netlist.pinToNode['z1:k']!]!;
    expect(vZener).toBeGreaterThan(3.1);
    expect(vZener).toBeLessThan(3.5);

    // RL transient: 5V -> 10 ohm -> 10mH inductor -> GND; tau = L/R = 1ms
    const rlComps: PlacedComponent[] = [
      makeComp('gnd', 'ground', 0, 160),
      makeComp('v1', 'dc_source', 0, 80, { voltage: 5 }),
      makeComp('r1', 'resistor', 100, 40, { resistance: 10 }),
      makeComp('l1', 'inductor', 200, 100, { inductance: 0.01 }, 90),
    ];
    const rlNet = compileNetlist(rlComps, wires);
    const rlSolver = new MnaSolver();
    const dt = 0.00001; // 10us
    let resL = rlSolver.step(rlComps, rlNet, dt, dt);
    for (let k = 2; k <= 100; k++) {
      resL = rlSolver.step(rlComps, rlNet, k * dt, dt); // t = 1ms = tau
    }
    const iL = resL.pinCurrentsByComp['l1']![0]!;
    const expectedI = (5 / 10) * (1 - Math.exp(-1)); // 0.3161 A
    expect(Math.abs(iL - expectedI)).toBeLessThan(0.01);
  });

  it('solves complementary PNP BJT and P-Channel MOSFET high-side switches', () => {
    // PNP high-side switch: Emitter at +5V, Base pulled down to 0V through 10k -> Collector saturates near 5V
    // pnp_bjt at (200, 100): b=(160,100), e=(220,60), c=(220,140)
    const pnpComps: PlacedComponent[] = [
      makeComp('gnd', 'ground', 0, 200),
      makeComp('vcc', 'dc_source', 0, 100, { voltage: 5 }), // pos=(0,60), neg=(0,140)
      makeComp('vb', 'dc_source', 80, 140, { voltage: 0 }),  // pos=(80,100), neg=(80,180)
      makeComp('rb', 'resistor', 120, 100, { resistance: 10000 }), // a=(80,100), b=(160,100)
      makeComp('q_pnp', 'pnp_bjt', 200, 100, { beta: 150 }),
      makeComp('rl', 'resistor', 220, 180, { resistance: 1000 }, 90), // a=(220,140), b=(220,220)
    ];
    const pnpWires: WireSegment[] = [
      { id: 'w1', points: [{ x: 0, y: 60 }, { x: 220, y: 60 }] },
      { id: 'w2', points: [{ x: 0, y: 140 }, { x: 0, y: 180 }, { x: 80, y: 180 }, { x: 80, y: 220 }, { x: 220, y: 220 }] },
    ];
    const pnpNet = compileNetlist(pnpComps, pnpWires);
    const pnpSolver = new MnaSolver();
    const resOn = pnpSolver.step(pnpComps, pnpNet, 0, 0);
    expect(resOn.converged).toBe(true);
    expect(resOn.nodeVoltages[pnpNet.pinToNode['q_pnp:c']!]!).toBeGreaterThan(4.6);

    // Base pulled up to 5V -> PNP Cutoff -> Collector drops near 0V
    pnpComps[2] = makeComp('vb', 'dc_source', 80, 140, { voltage: 5 });
    const resOff = pnpSolver.step(pnpComps, pnpNet, 0, 0);
    expect(resOff.converged).toBe(true);
    expect(resOff.nodeVoltages[pnpNet.pinToNode['q_pnp:c']!]!).toBeLessThan(0.05);

    // PMOS high-side switch: Source at +5V, Gate at 0V (ON -> Vd near 5V), Gate at 5V (OFF -> Vd ~ 0V)
    // pmos at (200, 100): g=(160,100), s=(220,60), d=(220,140)
    const pmosComps: PlacedComponent[] = [
      makeComp('gnd', 'ground', 0, 200),
      makeComp('vcc', 'dc_source', 0, 100, { voltage: 5 }),
      makeComp('vg', 'dc_source', 80, 140, { voltage: 0 }), // pos=(80,100), neg=(80,180)
      makeComp('m1', 'pmos', 200, 100, { vth: 1.8, kp: 0.5 }),
      makeComp('rl', 'resistor', 220, 180, { resistance: 1000 }, 90),
    ];
    const pmosWires: WireSegment[] = [
      { id: 'pw1', points: [{ x: 0, y: 60 }, { x: 220, y: 60 }] },
      { id: 'pw2', points: [{ x: 80, y: 100 }, { x: 160, y: 100 }] },
      { id: 'pw3', points: [{ x: 0, y: 140 }, { x: 0, y: 180 }, { x: 80, y: 180 }, { x: 80, y: 220 }, { x: 220, y: 220 }] },
    ];
    const pmosNet = compileNetlist(pmosComps, pmosWires);
    const pmosSolver = new MnaSolver();
    const pmosOn = pmosSolver.step(pmosComps, pmosNet, 0, 0);
    expect(pmosOn.converged).toBe(true);
    expect(pmosOn.nodeVoltages[pmosNet.pinToNode['m1:d']!]!).toBeGreaterThan(4.6);

    pmosComps[2] = makeComp('vg', 'dc_source', 80, 140, { voltage: 5 });
    const pmosOff = pmosSolver.step(pmosComps, pmosNet, 0, 0);
    expect(pmosOff.converged).toBe(true);
    expect(pmosOff.nodeVoltages[pmosNet.pinToNode['m1:d']!]!).toBeLessThan(0.05);
  });

  it('actuates SPDT Relay with pickup/dropout hysteresis and flags resistor P = I^2*R overload', () => {
    // Relay at (200, 100): coil_a=(160,80), coil_b=(160,120), no=(240,80), com=(240,100), nc=(240,120)
    const comps: PlacedComponent[] = [
      makeComp('gnd', 'ground', 0, 200),
      makeComp('vcoil', 'dc_source', 80, 120, { voltage: 0 }),   // pos=(80,80), neg=(80,160)
      makeComp('vload', 'dc_source', 320, 140, { voltage: 10 }), // pos=(320,100), neg=(320,180)
      makeComp('rly', 'relay', 200, 100, { coilResistance: 120, pickupVoltage: 3.0 }),
      makeComp('rno', 'resistor', 240, 40, { resistance: 1000 }),  // a=(200,40), b=(280,40)
      makeComp('rnc', 'resistor', 240, 200, { resistance: 1000 }), // a=(200,200), b=(280,200)
    ];
    const wires: WireSegment[] = [
      { id: 'w_ca', points: [{ x: 80, y: 80 }, { x: 160, y: 80 }] },
      { id: 'w_cb', points: [{ x: 160, y: 120 }, { x: 160, y: 180 }, { x: 80, y: 180 }, { x: 80, y: 160 }, { x: 0, y: 180 }] },
      { id: 'w_com', points: [{ x: 320, y: 100 }, { x: 240, y: 100 }] },
      { id: 'w_no', points: [{ x: 240, y: 80 }, { x: 200, y: 80 }, { x: 200, y: 40 }] },
      { id: 'w_nc', points: [{ x: 240, y: 120 }, { x: 200, y: 120 }, { x: 200, y: 200 }] },
      { id: 'w_gnd', points: [{ x: 0, y: 180 }, { x: 320, y: 180 }, { x: 320, y: 200 }, { x: 280, y: 200 }, { x: 280, y: 40 }] },
    ];
    const net = compileNetlist(comps, wires);
    const solver = new MnaSolver();

    // 0V coil -> resting (COM connected to NC)
    let r = solver.step(comps, net, 0, 0);
    expect(r.relayClosedByComp['rly']).toBe(false);
    expect(r.nodeVoltages[net.pinToNode['rly:nc']!]!).toBeGreaterThan(9.9);
    expect(r.nodeVoltages[net.pinToNode['rly:no']!]!).toBeLessThan(0.1);

    // 5V coil -> energized (coil triggers actuation; contacts close on following step)
    comps[1] = makeComp('vcoil', 'dc_source', 80, 120, { voltage: 5 });
    r = solver.step(comps, net, 0.001, 0.001);
    expect(r.relayClosedByComp['rly']).toBe(true);
    r = solver.step(comps, net, 0.002, 0.001);
    expect(r.nodeVoltages[net.pinToNode['rly:no']!]!).toBeGreaterThan(9.9);
    expect(r.nodeVoltages[net.pinToNode['rly:nc']!]!).toBeLessThan(0.1);

    // Hysteresis check: drop coil to 2.2V (above 60% of 3V = 1.8V) -> remains closed!
    comps[1] = makeComp('vcoil', 'dc_source', 80, 120, { voltage: 2.2 });
    r = solver.step(comps, net, 0.003, 0.001);
    expect(r.relayClosedByComp['rly']).toBe(true);
    r = solver.step(comps, net, 0.004, 0.001);
    expect(r.nodeVoltages[net.pinToNode['rly:no']!]!).toBeGreaterThan(9.9);

    // Drop coil to 1.0V -> releases back to NC
    comps[1] = makeComp('vcoil', 'dc_source', 80, 120, { voltage: 1.0 });
    r = solver.step(comps, net, 0.005, 0.001);
    expect(r.relayClosedByComp['rly']).toBe(false);
    r = solver.step(comps, net, 0.006, 0.001);
    expect(r.nodeVoltages[net.pinToNode['rly:nc']!]!).toBeGreaterThan(9.9);

    // Resistor P = I^2 * R thermal overload: 10V across 10 ohm = 10W >> 0.5W rated
    const hotComps: PlacedComponent[] = [
      makeComp('gnd', 'ground', 0, 160),
      makeComp('v1', 'dc_source', 0, 80, { voltage: 10 }),
      makeComp('rhot', 'resistor', 100, 40, { resistance: 10, maxPower: 0.5 }),
    ];
    const hotWires: WireSegment[] = [
      { id: 'hw1', points: [{ x: 0, y: 40 }, { x: 60, y: 40 }] },
      { id: 'hw2', points: [{ x: 140, y: 40 }, { x: 140, y: 140 }, { x: 0, y: 140 }, { x: 0, y: 120 }] },
    ];
    const hotNet = compileNetlist(hotComps, hotWires);
    const hotRes = new MnaSolver().step(hotComps, hotNet, 0, 0);
    expect(hotRes.powerByComp['rhot']).toBeCloseTo(10, 2);
    expect(hotRes.overloadedByComp['rhot']).toBe(true);
  });
});
