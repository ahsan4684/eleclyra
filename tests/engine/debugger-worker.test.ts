import { describe, expect, it } from 'vitest';
import { createWorkerDebugger } from '../../src/debugger/workerDebugger.ts';
import type { DebugState } from '../../src/debugger/protocol.ts';
import { watchValue } from '../../src/debugger/store.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';
import type { CircuitDocument } from '../../src/engine/types.ts';

const SKETCH = `int count = 0;
int twice(int v) {
  int r = v * 2;
  return r;
}
void setup() {
  pinMode(13, OUTPUT);
}
void loop() {
  count = count + 1;
  int d = twice(count);
  digitalWrite(13, HIGH);
  delay(1);
}`;

function setup(type: CircuitDocument['components'][number]['type'] = 'mcu_rv32') {
  const doc: CircuitDocument = {
    components: [{ id: 'mcu1', type, label: 'U1', x: 0, y: 0, rotation: 0, props: { code: SKETCH, mode: 'c' } }],
    version: 1,
    name: 'dbg',
    wires: [],
    probes: [],
  };
  const kernel = new SimulationKernel(doc);
  let running = true;
  let state!: DebugState;
  const dbg = createWorkerDebugger({
    kernel: () => kernel,
    post: (m) => (state = m.state),
    setRunning: (r) => (running = r),
    emitSnapshot: () => {},
  });
  const run = () => {
    for (let i = 0; i < 200 && running; i++) {
      kernel.advance(1e-3);
      if (dbg.afterTick()) running = false;
    }
    expect(running).toBe(false);
    return state;
  };
  const go = (command: 'continue' | 'step' | 'over' | 'out') => {
    dbg.handle({ type: 'debug_command', componentId: 'mcu1', command });
    return run();
  };
  dbg.handle({ type: 'debug_breakpoints', componentId: 'mcu1', lines: [10] });
  return { dbg, run, go };
}

const value = (s: DebugState, name: string) => [...s.locals, ...s.globals].find((v) => v.name === name);

describe('debugger', () => {
  it.each(['mcu_avr', 'mcu_rp2040'] as const)('stops at a breakpoint in a sketch on %s', (type) => {
    const { run, go } = setup(type);
    const s = run();
    expect(s.line).toBe(10);
    expect(value(s, 'count')?.values[0]).toBe(0);
    expect(value(go('continue'), 'count')?.values[0]).toBe(1);
  });

  it('stops at a breakpoint and steps with live variables and pins', () => {
    const { run, go } = setup();
    let s = run();
    expect([s.status, s.reason, s.line]).toEqual(['paused', 'breakpoint', 10]);
    expect(value(s, 'count')!.values[0]).toBe(0);
    expect(value(s, 'd')!.set).toBe(false);

    s = go('over');
    expect(s.line).toBe(11);
    expect(value(s, 'count')!.values[0]).toBe(1);

    s = go('step');
    expect(s.line).toBe(3);
    expect(s.stack.map((f) => [f.name, f.line])).toEqual([['twice', 3], ['loop', 11]]);
    expect(value(s, 'v')!.values[0]).toBe(1);

    s = go('out');
    expect(s.line).toBe(12);
    expect(value(s, 'd')!.values[0]).toBe(2);

    s = go('over');
    expect(s.line).toBe(13);
    expect(s.pins.find((p) => p.pinId === 'd13')).toMatchObject({ mode: 'out', high: true });

    s = go('continue');
    expect([s.reason, s.line, value(s, 'count')!.values[0]]).toEqual(['breakpoint', 10, 1]);
  });

  it('steps over a call without entering it', () => {
    const { run, go } = setup();
    run();
    go('over');
    expect(go('over').line).toBe(12);
  });
});

describe('debugger variables and watches', () => {
  const sketch = `char tag[4] = "hi";
byte b[3] = {1, 200, 3};
int a[2] = {5, 6};
void setup() {
  Serial.begin(9600);
}
void loop() {
  int n = Serial.parseInt();
  delay(1);
}`;

  function start() {
    const doc: CircuitDocument = {
      components: [{ id: 'mcu1', type: 'mcu_rv32', label: 'U1', x: 0, y: 0, rotation: 0, props: { code: sketch, mode: 'c' } }],
      version: 1, name: 'dbg', wires: [], probes: [],
    };
    const kernel = new SimulationKernel(doc);
    let state!: DebugState;
    const dbg = createWorkerDebugger({ kernel: () => kernel, post: (m) => (state = m.state), setRunning: () => {}, emitSnapshot: () => {} });
    dbg.handle({ type: 'debug_breakpoints', componentId: 'mcu1', lines: [] });
    return { kernel, dbg, state: () => state };
  }

  it('decodes packed arrays, answers watches and stays on user code inside library calls', () => {
    const { kernel, dbg, state } = start();
    for (let i = 0; i < 20; i++) kernel.advance(1e-3);
    dbg.handle({ type: 'debug_command', componentId: 'mcu1', command: 'pause' });
    const s = state();
    expect(s.line).toBe(8);
    expect(s.stack.map((f) => f.name)).toEqual(['loop']);
    expect(s.globals.map((g) => g.name)).toEqual(['tag', 'b', 'a']);
    expect(watchValue(s, 'tag')!.text).toBe('hi');
    expect(watchValue(s, 'b')!.values).toEqual([1, 200, 3]);
    expect(watchValue(s, 'a[1]')!.values).toEqual([6]);
    expect(watchValue(s, 'a[9]')).toBeNull();
    expect(watchValue(s, 'nope')).toBeNull();
  });
});

describe('breakpoints after flashing another sketch', () => {
  it('follow their line of code, or go when it is gone', () => {
    const doc = (code: string): CircuitDocument => ({
      components: [{ id: 'mcu1', type: 'mcu_rv32', label: 'U1', x: 0, y: 0, rotation: 0, props: { code, mode: 'c' } }],
      version: 1, name: 'dbg', wires: [], probes: [],
    });
    const kernel = new SimulationKernel(doc(SKETCH));
    let state!: DebugState;
    const d = createWorkerDebugger({ kernel: () => kernel, post: (m) => (state = m.state), setRunning: () => {}, emitSnapshot: () => {} });
    d.handle({ type: 'debug_breakpoints', componentId: 'mcu1', lines: [10] });
    kernel.flashMcu('mcu1', `\n${SKETCH}`, 'c', 1_000_000);
    d.after({ type: 'flash_mcu' });
    expect(state.breakpoints.map((b) => b.line)).toEqual([11]);
    kernel.flashMcu('mcu1', 'void setup() {}\nvoid loop() {}', 'c', 1_000_000);
    d.after({ type: 'flash_mcu' });
    expect(state.breakpoints).toEqual([]);
  });
});
