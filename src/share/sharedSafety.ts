/**
 * What a circuit from a stranger carries that runs as code, and how to keep it from running unasked.
 *
 * Custom IC JavaScript is the only code that leaves the emulators, so it is removed unless the user allows it (pausing
 * is not enough: the simulator runs one start-up step even when paused). Firmware and Verilog only run inside the CPU
 * and logic emulators; the circuit is still loaded paused.
 */
import { parseCustomIcFile } from '../engine/customIc/packager.ts';
import { isMcuComponentType } from '../engine/mcu/registry.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import type { CircuitDocument, PlacedComponent } from '../engine/types.ts';

export interface SharedSummary {
  parts: number;
  wires: number;
  customIcs: number;
  /** Custom ICs (or placed parts) carrying JavaScript */
  scripts: number;
  /** Microcontrollers with an uploaded firmware image */
  firmware: number;
  /** Microcontrollers with source code */
  programs: number;
  /** Verilog designs on FPGAs or in custom ICs */
  verilog: number;
}

const allIcs = (doc: CircuitDocument): CustomIcDefinition[] => Object.values(doc.customIcs ?? {});
const allParts = (doc: CircuitDocument): PlacedComponent[] => [
  ...doc.components,
  ...allIcs(doc).flatMap((ic) => ic.subcircuit?.components ?? []),
];

export function summarizeShared(doc: CircuitDocument): SharedSummary {
  const parts = allParts(doc);
  const mcus = parts.filter((c) => isMcuComponentType(c.type));
  const firmware = mcus.filter((c) => String(c.props.firmwareData ?? '') !== '').length;
  return {
    parts: doc.components.length,
    wires: doc.wires.length,
    customIcs: allIcs(doc).length,
    scripts:
      allIcs(doc).filter((ic) => Boolean(ic.script?.source)).length +
      parts.filter((c) => c.props.script !== undefined).length,
    firmware,
    programs: mcus.filter((c) => String(c.props.firmwareData ?? '') === '' && String(c.props.code ?? '') !== '').length,
    verilog:
      parts.filter((c) => c.type === 'fpga' && c.props.verilog !== undefined).length +
      allIcs(doc).filter((ic) => ic.brainMode === 'verilog').length,
  };
}

const DISABLED_SCRIPT = `// Scripts from the shared link or imported file were turned off and removed.
// To get them back, open it again and allow the scripts.
function onTick(pins, dt, state) {}
`;

/** A copy of the circuit with every JavaScript behaviour replaced by an empty one. */
export function disableScripts(doc: CircuitDocument): CircuitDocument {
  const out = structuredClone(doc);
  for (const ic of allIcs(out)) {
    if (ic.script) ic.script.source = DISABLED_SCRIPT;
  }
  // a per-part `script` prop overrides the IC's own source
  for (const part of allParts(out)) delete part.props.script;
  return out;
}

const fingerprint = (ic: CustomIcDefinition) => {
  let normal = ic;
  try {
    // a chip fresh from the studio and the same chip read back from a file must compare equal
    normal = parseCustomIcFile(JSON.stringify(ic));
  } catch {
    // compare as it is
  }
  const rest: Partial<CustomIcDefinition> = { ...normal };
  delete rest.createdAt;
  delete rest.id;
  return JSON.stringify(rest, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
};

/**
 * Loading a circuit copies its custom ICs into the local library, replacing any with the same id. A link must not
 * overwrite the user's own chips, so a different chip with a used id gets a new one.
 */
export function protectLocalIcs(doc: CircuitDocument, library: CustomIcDefinition[]): CircuitDocument {
  if (!doc.customIcs) return doc;
  const out = structuredClone(doc);
  const local = new Map(library.map((ic) => [ic.id, ic]));
  const incoming = Object.entries(out.customIcs!);
  const taken = new Set([...local.keys(), ...incoming.map(([id]) => id)]);
  const renamed = new Map<string, string>();
  const next: Record<string, CustomIcDefinition> = {};
  for (const [key, ic] of incoming) {
    // the entry ends up stored under its key, whatever id it claims inside: check the key
    const mine = local.get(key);
    let id = key;
    if (mine && fingerprint(mine) !== fingerprint(ic)) {
      const stem = key.slice(0, 80);
      ic.name = `${ic.name} (shared)`;
      // opening the same circuit again reuses the copy made last time
      const wanted = fingerprint(ic);
      const copy = library.find((c) => c.id.startsWith(`${stem}_shared`) && !(c.id in next) && fingerprint(c) === wanted);
      id = copy?.id ?? `${stem}_shared`;
      for (let n = 2; !copy && taken.has(id); n++) id = `${stem}_shared${n}`;
      taken.add(id);
      renamed.set(key, id);
    }
    ic.id = id;
    next[id] = ic;
  }
  out.customIcs = next;
  for (const part of allParts(out)) {
    const to = renamed.get(String(part.props.customIcId ?? ''));
    if (to !== undefined) part.props.customIcId = to;
  }
  return out;
}
