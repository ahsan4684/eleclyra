import { describe, expect, it } from 'vitest';
import { DigitalEngine } from '../../src/engine/digital/digitalEngine.ts';
import { MnaSolver } from '../../src/engine/mna/mnaSolver.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';
import type { CompiledNetlist, PlacedComponent } from '../../src/engine/types.ts';

const part = (id: string, type: string, props: PlacedComponent['props'] = {}): PlacedComponent =>
  ({ id, type, label: id, x: 0, y: 0, rotation: 0, props }) as PlacedComponent;

const net = (pinToNode: Record<string, number>): CompiledNetlist => ({
  nodeCount: Math.max(...Object.values(pinToNode)) + 1,
  hasGround: true,
  pinToNode,
  wireToNode: {},
  nodePins: [],
  junctions: [],
  diagnostics: [],
});

const source = (id: string, voltage: number) => part(id, 'dc_source', { voltage });
const res = (id: string, resistance: number) => part(id, 'resistor', { resistance, maxPower: 1e9 });

function settle(parts: PlacedComponent[], nl: CompiledNetlist, steps = 20, dt = 1e-4) {
  const solver = new MnaSolver();
  let r = solver.step(parts, nl, dt, dt);
  for (let k = 2; k <= steps; k++) r = solver.step(parts, nl, k * dt, dt);
  return r;
}

describe('simulation fixes', () => {
  it('keeps solving with two different sources in parallel', () => {
    const r = settle(
      [source('a', 9), source('b', 5), res('r', 1000)],
      net({ 'a:pos': 1, 'a:neg': 0, 'b:pos': 1, 'b:neg': 0, 'r:a': 1, 'r:b': 0 }),
    );
    expect(r.converged).toBe(true);
  });

  it('survives a shorted source and an open current source', () => {
    const shorted = settle(
      [source('a', 9), source('b', 5), res('r', 1000)],
      net({ 'a:pos': 1, 'a:neg': 1, 'b:pos': 2, 'b:neg': 0, 'r:a': 2, 'r:b': 0 }),
    );
    expect(shorted.converged).toBe(true);
    const open = settle(
      [part('i', 'current_source', { current: 0.01 }), source('b', 5), res('r', 1000)],
      net({ 'i:pos': 1, 'i:neg': 0, 'b:pos': 2, 'b:neg': 0, 'r:a': 2, 'r:b': 0 }),
    );
    expect(open.converged).toBe(true);
  });

  it('saturates an open-loop op-amp at the rail', () => {
    const r = settle(
      [source('v', 2), part('u', 'opamp', { railV: 12 }), res('r', 10000)],
      net({ 'v:pos': 1, 'v:neg': 0, 'u:inp': 1, 'u:inn': 0, 'u:out': 2, 'r:a': 2, 'r:b': 0 }),
    );
    expect(r.converged).toBe(true);
    expect(r.nodeVoltages[2]).toBeCloseTo(12, 1);
  });

  it('oscillates a 1k/10k/100nF 555 astable near 686 Hz', () => {
    const kernel = new SimulationKernel({ version: 1, name: 't', components: [], wires: [], probes: [] });
    const parts = [
      source('v', 9),
      part('u', 'timer_555'),
      res('ra', 1000),
      res('rb', 10000),
      part('c', 'capacitor', { capacitance: 100e-9 }),
      res('load', 10000),
    ];
    const nl = net({
      'v:pos': 1, 'v:neg': 0, 'u:vcc': 1, 'u:reset': 1, 'u:gnd': 0, 'u:disch': 2,
      'u:trig': 3, 'u:thres': 3, 'u:out': 4, 'ra:a': 1, 'ra:b': 2, 'rb:a': 2, 'rb:b': 3,
      'c:a': 3, 'c:b': 0, 'load:a': 4, 'load:b': 0,
    });
    kernel['doc'].components = parts;
    kernel['netlist'] = nl;
    const dt = kernel.chooseSubStep(0.02);
    const solver = new MnaSolver();
    const rises: number[] = [];
    let high = false;
    for (let k = 1; k * dt < 0.02; k++) {
      const now = solver.step(parts, nl, k * dt, dt).nodeVoltages[4]! > 4;
      if (now && !high) rises.push(k * dt);
      high = now;
    }
    const hz = (rises.length - 2) / (rises[rises.length - 1]! - rises[1]!);
    expect(hz).toBeGreaterThan(650);
    expect(hz).toBeLessThan(710);
  });

  it('turns a servo to the angle of its input pulses', () => {
    const pulse = source('p', 0);
    const parts = [source('v', 5), pulse, part('s', 'servo_motor', { targetDuty: 0.5 })];
    const nl = net({ 'v:pos': 1, 'v:neg': 0, 'p:pos': 2, 'p:neg': 0, 's:vcc': 1, 's:gnd': 0, 's:pwm': 2 });
    const solver = new MnaSolver();
    const dt = 25e-6;
    let angle = 0;
    for (let k = 0; k < 24000; k++) {
      pulse.props.voltage = k % 800 < 80 ? 5 : 0; // 2 ms every 20 ms
      angle = solver.step(parts, nl, (k + 1) * dt, dt).motorRpmByComp.s!;
    }
    expect(angle).toBeGreaterThan(135);
    expect(angle).toBeLessThan(150);
  });

  it('conducts an optocoupler at a few mA of LED current', () => {
    const r = settle(
      [source('v', 5), res('rled', 1000), part('o', 'optocoupler', { ctr: 100 }), res('rl', 1000)],
      net({
        'v:pos': 1, 'v:neg': 0, 'rled:a': 1, 'rled:b': 2, 'o:a': 2, 'o:k': 0,
        'rl:a': 1, 'rl:b': 3, 'o:c': 3, 'o:e': 0,
      }),
    );
    expect(r.converged).toBe(true);
    expect(r.nodeVoltages[3]).toBeLessThan(3);
  });
});

describe('digital fixes', () => {
  const run = (parts: PlacedComponent[], nl: CompiledNetlist) => {
    const engine = new DigitalEngine();
    let r = engine.step(parts, nl, new Float64Array(nl.nodeCount), 0, 1e-4);
    for (let k = 1; k < 5; k++) r = engine.step(parts, nl, new Float64Array(nl.nodeCount), k * 1e-4, (k + 1) * 1e-4);
    return r;
  };
  const input = (id: string, state: boolean) => part(id, 'logic_in', { state, vdd: 5 });

  it('lets a disabled tri-state buffer leave the bus alone', () => {
    const r = run(
      [
        input('hi', true), input('lo', false),
        part('on', 'buffer_tristate'), part('off', 'buffer_tristate'), part('n', 'gate_not'),
      ],
      net({
        'hi:out': 1, 'lo:out': 2, 'on:a': 1, 'on:oe': 1, 'off:a': 2, 'off:oe': 2,
        'on:y': 3, 'off:y': 3, 'n:a': 3, 'n:y': 4,
      }),
    );
    expect(r.logicByComp.n!.y).toBe('0');
  });

  it('settles a NOR latch without stalling other gates', () => {
    const r = run(
      [
        input('s', false), input('r', false), input('x', false),
        part('g1', 'gate_nor'), part('g2', 'gate_nor'), part('n', 'gate_not'),
      ],
      net({
        's:out': 1, 'r:out': 2, 'x:out': 5, 'g1:a': 2, 'g1:b': 4, 'g1:y': 3,
        'g2:a': 1, 'g2:b': 3, 'g2:y': 4, 'n:a': 5, 'n:y': 6,
      }),
    );
    expect(r.logicByComp.n!.y).toBe('1');
    expect([r.logicByComp.g1!.y, r.logicByComp.g2!.y].sort()).toEqual(['0', '1']);
  });
});
