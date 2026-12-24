import { test, expect } from 'vitest';
import { MnaSolver } from '../../src/engine/mna/mnaSolver.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
import '../../src/engine/wave3Devices.ts'; // registers the 79xx / LM337 component defs

// battery (with series resistance) -> regulator -> load resistor
// negative: battery pos on ground, so the regulator input sits at -volts (79xx / LM337 topology)
function run(type: string, volts: number, rs: number, load: number, props: Record<string, unknown> = {}, negative = false) {
  const comp = (id: string, t: string, p: Record<string, unknown> = {}): any => ({ id, type: t, x: 0, y: 0, rotation: 0, props: p });
  const comps = [
    comp('g', 'ground'), comp('b', 'dc_source', { voltage: volts }), comp('rs', 'resistor', { resistance: rs }),
    comp('u', type, negative ? { deviceId: type, ...props } : props), comp('rl', 'resistor', { resistance: load }),
  ];
  const nl: any = compileNetlist(comps, []);
  const [vin, vout] = type === 'ldo_reg' || negative ? ['in', 'out'] : ['vin', 'vout'];
  const [bPos, bNeg] = negative ? [0, 1] : [1, 0];
  Object.assign(nl.pinToNode, {
    'g:gnd': 0, 'b:neg': bNeg, 'b:pos': bPos, 'rs:a': 1, 'rs:b': 2, [`u:${vin}`]: 2, 'u:gnd': 0,
    [`u:${vout}`]: 3, 'u:en': 2, 'rl:a': 3, 'rl:b': 0,
    ...(type === 'reg_lm337' ? { 'u:adj': 0 } : {}),
  });
  nl.nodeCount = 4;
  const m: any = new (MnaSolver as any)();
  let res: any;
  for (let k = 1; k <= 100; k++) res = m.step(comps, nl, k * 1e-2, 1e-2, [], 0);
  return { vIn: res.nodeVoltages[2], vOut: res.nodeVoltages[3], iBat: Math.abs(res.pinCurrentsByComp.rs[0]) };
}

test('linear regulator draws its load current from the battery', () => {
  const r = run('ldo_reg', 9, 2, 50, { vOut: 5 });
  expect(r.vOut).toBeCloseTo(5, 1);
  expect(r.iBat).toBeCloseTo(r.vOut / 50, 2);
  expect(r.vIn).toBeCloseTo(9 - 2 * r.iBat, 3);
});

test('regulator in dropout follows the sagging battery', () => {
  const r = run('ldo_reg', 5, 10, 20, { vOut: 5, vDropout: 0.35 });
  expect(r.vOut).toBeCloseTo(r.vIn - 0.35 - (0.15 * r.vOut) / 20, 2);
  expect(r.iBat).toBeCloseTo(r.vOut / 20, 2);
});

test.each([
  ['buck_conv', 12, 5, 10],
  ['boost_conv', 5, 12, 100],
] as const)('%s draws input power = output power / efficiency', (type, volts, target, load) => {
  const r = run(type, volts, 0.5, load, { vOut: target, efficiency: 0.9 });
  expect(r.vOut).toBeGreaterThan(target * 0.95);
  const pIn = r.vIn * r.iBat;
  const pOut = (r.vOut * r.vOut) / load;
  expect(pOut / pIn).toBeCloseTo(0.9, 1);
});

test('fixed negative regulator (79xx) holds its rated output and draws load current from the battery', () => {
  const r = run('reg_7905', 9, 2, 50, {}, true);
  expect(r.vOut).toBeCloseTo(-5, 1);
  expect(Math.abs(r.vIn)).toBeCloseTo(9 - 2 * r.iBat, 2);
  expect(r.iBat).toBeGreaterThan(Math.abs(r.vOut) / 50 - 1e-3);
});

test('negative regulator in dropout follows the sagging negative battery', () => {
  const r = run('reg_7912', 6, 10, 20, {}, true);
  expect(Math.abs(r.vOut)).toBeLessThan(12);
  expect(r.vOut).toBeCloseTo(r.vIn + 2, 1);
});

test('LM337 holds OUT 1.25 V below a grounded ADJ pin', () => {
  const r = run('reg_lm337', 9, 2, 50, {}, true);
  expect(r.vOut).toBeCloseTo(-1.25, 1);
});
