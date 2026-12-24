import { test, expect } from 'vitest';
import * as cat from '../../src/engine/catalog.ts';
import { MnaSolver } from '../../src/engine/mna/mnaSolver.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
// Each pin is driven through 100 ohms; the reported pin current must match what that resistor carries.
test('pin currents match the external circuit (current in equals current out)', () => {
  const all: any = (cat as any).COMPONENT_CATALOG;
  const out: string[] = [];
  for (const def of Object.values(all) as any[]) {
    const pins = def.pins;
    const n = pins.length;
    if (n < 2 || (n > 3 && !['buck_conv','boost_conv','ldo_reg','charge_pump'].includes(def.type))) continue;
    let bad = false;
    for (const volts of [[12,0,5],[0,12,5],[5,0,0],[24,12,0]]) {
      const comp: any = { id: 'x', type: def.type, x: 0, y: 0, rotation: 0, props: { ...(def.defaultProps ?? {}), closed: true, pressed: true } };
      const comps: any[] = [comp, { id: 'g', type: 'ground', x: 0, y: 5000, rotation: 0, props: {} }];
      pins.forEach((p: any, i: number) => {
        comps.push({ id: 'v' + i, type: 'dc_source', x: 1000 * (i + 1), y: 1000, rotation: 0, props: { voltage: p.id === 'gnd' ? 0 : volts[i % 3] } });
        comps.push({ id: 'r' + i, type: 'resistor', x: 1000 * (i + 1), y: 2000, rotation: 0, props: { resistance: 100 } });
      });
      const nl: any = compileNetlist(comps, []);
      const p2n = nl.pinToNode;
      p2n['g:' + all.ground.pins[0].id] = 0;
      pins.forEach((p: any, i: number) => {
        p2n['v' + i + ':neg'] = 0;
        p2n['v' + i + ':pos'] = p2n['r' + i + ':a'] = 1 + i * 2;
        p2n['r' + i + ':b'] = p2n['x:' + p.id] = p.id === 'gnd' ? 0 : 2 + i * 2;
      });
      nl.nodeCount = 1 + 2 * n;
      const m: any = new (MnaSolver as any)();
      let res: any;
      for (let k = 1; k <= 300; k++) res = m.step(comps, nl, k * 1e-2, 1e-2, [], 0);
      // A converter pulling its own input below ground never settles; that run says nothing about telemetry.
      if (res.nodeVoltages.some((u: number) => u < -1)) continue;
      const cur = res.pinCurrentsByComp.x ?? [];
      const ext = pins.map((_: any, i: number) => res.pinCurrentsByComp['r' + i][0]);
      const sum = cur.reduce((a: number, b: number) => a + b, 0);
      // Single-ended outputs (op-amp style) return through an implicit ground, so they cannot sum to zero.
      if (!bad && !['opamp', 'inamp'].includes(def.type) && Math.abs(sum) > 1e-5) { out.push(`${def.type} sum=${sum} V=${volts}`); bad = true; }
      if (ext.some((e: number) => Math.abs(e) > 1e-5)) {
        if (ext.some((e: number, i: number) => pins[i].id !== 'gnd' && Math.abs((cur[i] ?? 0) - e) > Math.max(1e-4, Math.abs(e) * 0.05)))
          { if (!bad) out.push(`${def.type} [${pins.map((p: any) => p.id)}] V=${volts} got=${cur.map((c: number) => c.toPrecision(3))} exp=${ext.map((c: number) => c.toPrecision(3))}`); bad = true; }
      }
    }
  }
  expect(out).toEqual([]);
}, 60_000);
