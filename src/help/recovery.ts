import { compileNetlist } from '../engine/netlist.ts';
import type { CircuitDocument } from '../engine/types.ts';
import { serializeCircuitFile } from '../types/circuit.ts';

/** `.circuit.json` text for a crash screen: falls back to the raw document if building the netlist is what broke. */
export function recoveryJson(doc: CircuitDocument): string {
  try {
    return JSON.stringify(serializeCircuitFile(doc, compileNetlist(doc.components, doc.wires, doc.customIcs)), null, 2);
  } catch {
    return JSON.stringify({ schema: 'eleclyra.circuit.v1', ...doc }, null, 2);
  }
}

export function recoveryFileName(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  return `${slug || 'circuit'}-recovered.circuit.json`;
}

/** A lazy-loaded piece failed to download (offline, or the app was updated while open). */
export function isChunkLoadError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /ChunkLoadError|dynamically imported module|Importing a module script failed/i.test(text);
}
