import { test, expect } from 'vitest';
import { MnaSolver } from '../../src/engine/mna/mnaSolver.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
import '../../src/engine/wave3Devices.ts';

test('a joystick saved as a potentiometer still drives its X output', () => {
  const comp = (id: string, type: string, props: Record<string, unknown> = {}): any => ({ id, type, x: 0, y: 0, rotation: 0, props });
  const comps = [
    comp('g', 'ground'),
    comp('b', 'dc_source', { voltage: 5 }),
    comp('j', 'potentiometer', { deviceId: 'joy_xy', joyX: 0.25 }),
    comp('rl', 'resistor', { resistance: 1e7 }),
  ];
  const nl: any = compileNetlist(comps, []);
  Object.assign(nl.pinToNode, {
    'g:gnd': 0, 'b:neg': 0, 'b:pos': 1, 'j:vcc': 1, 'j:gnd': 0, 'j:vrx': 2, 'rl:a': 2, 'rl:b': 0,
  });
  nl.nodeCount = 3;
  const solver: any = new (MnaSolver as any)();
  const res = solver.step(comps, nl, 0.01, 0.01, [], 0);
  expect(res.nodeVoltages[2]).toBeGreaterThan(0.5);
  expect(res.nodeVoltages[2]).toBeLessThan(4.5);
});
