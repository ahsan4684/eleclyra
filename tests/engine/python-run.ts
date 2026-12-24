import { expect } from 'vitest';
import { createVirtualMcu, type McuComponentType } from '../../src/engine/mcu/registry.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
import type { PlacedComponent } from '../../src/engine/types.ts';
import { compilePython } from '../../src/python/compile.ts';

/** Compiles for a board, runs it on that board's core and returns the serial output lines */
export function run(py: string, arch = 'rv32im', type: McuComponentType = 'mcu_rv32', ms = 60): string[] {
  const res = compilePython(py, arch);
  expect(res.errors).toEqual([]);
  const comp: PlacedComponent = { id: 'mcu', type, label: 'U1', x: 0, y: 0, rotation: 0, props: { mcuArch: arch } };
  const mcu = createVirtualMcu(type, 2_000_000, comp.props);
  expect(mcu.loadSource(res.code, 'c', 2_000_000).errors).toEqual([]);
  const netlist = compileNetlist([comp], []);
  const volts = new Float64Array(netlist.nodeCount);
  for (let i = 0; i < ms * 2; i++) {
    mcu.syncInputsFromMna(comp, netlist, volts);
    mcu.step(0.0005);
  }
  return mcu.getTelemetry().uartOutput.split('\n');
}

export const err = (py: string, arch = 'rv32im') => {
  const e = compilePython(py, arch).errors[0];
  return e ? `${e.line}: ${e.message}` : '';
};
