import { describe, expect, it } from 'vitest';
import { createWorkerDebugger } from '../../src/debugger/workerDebugger.ts';
import type { DebugState } from '../../src/debugger/protocol.ts';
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

function setup() {
  const doc: CircuitDocument = {
    components: [{ id: 'mcu1', type: 'mcu_rv32', label: 'U1', x: 0, y: 0, rotation: 0, props: { code: SKETCH, mode: 'c' } }],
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
