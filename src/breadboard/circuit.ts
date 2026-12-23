/**
 * Breadboard -> CircuitDocument. Connectivity is solved by the workbench compiler (breadboard strips, rails
 * and jumpers), then the result goes through the same validator as an imported `.circuit.json`.
 */
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import type { CircuitDocument } from '../engine/types.ts';
import { parseCircuitFile } from '../types/circuit.ts';
import { compileBench, type CompiledBench } from '../workbench/compile.ts';
import type { BenchDoc } from '../workbench/types.ts';

export interface BreadboardCircuit {
  document: CircuitDocument;
  /** The bench compilation with its components / wires replaced by the validated ones. */
  compiled: CompiledBench;
}

export function toCircuitDocument(doc: BenchDoc, customIcs: Record<string, CustomIcDefinition> = {}): BreadboardCircuit {
  const compiled = compileBench(doc, customIcs);
  const components = compiled.components.map((c) =>
    // The carrier schematic is drawn with today's board symbols, so the loader must not "migrate" its wires.
    typeof c.props.deviceId === 'string' ? { ...c, props: { ...c.props, pinoutRev: 2 } } : c,
  );
  const { document } = parseCircuitFile(
    JSON.stringify({
      schema: 'eleclyra.circuit.v1',
      version: 1,
      name: doc.name,
      components,
      wires: compiled.wires,
      probes: [],
      customIcs: components.some((c) => c.type === 'custom_ic') ? customIcs : undefined,
    }),
  );
  return { document, compiled: { ...compiled, components: document.components, wires: document.wires } };
}
