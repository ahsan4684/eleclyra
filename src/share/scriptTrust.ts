/**
 * Which custom IC scripts the user has already written or allowed, so their own files reopen without a question.
 */
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import type { CircuitDocument } from '../engine/types.ts';

const KEY = 'eleclyra.trustedScripts.v1';
const MAX_CHARS = 500_000;

let session: string[] = [];

function stored(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

export function scriptsOf(ics: CustomIcDefinition[], doc?: CircuitDocument): string[] {
  const all = [...ics, ...Object.values(doc?.customIcs ?? {})];
  const parts = [...(doc?.components ?? []), ...all.flatMap((ic) => ic.subcircuit?.components ?? [])];
  return [
    ...all.map((ic) => ic.script?.source),
    ...parts.map((p) => p.props.script),
  ].filter((s) => s !== undefined && s !== '').map(String);
}

export function trustScripts(sources: string[]): void {
  if (sources.length === 0) return;
  const next = [...new Set([...sources, ...session, ...stored()])];
  let size = 0;
  session = next.filter((s) => (size += s.length) <= MAX_CHARS);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(session));
  } catch {
    // trust then lasts for this session only
  }
}

/** True when the circuit carries a script the user has neither written nor allowed before */
export function hasUnknownScripts(doc: CircuitDocument, library: CustomIcDefinition[], current: CircuitDocument): boolean {
  const known = new Set([...scriptsOf(library, current), ...session, ...stored()]);
  return scriptsOf([], doc).some((s) => !known.has(s));
}

/** Asks the user; without a way to ask, the answer is no */
export function askToRunScripts(name: string): boolean {
  if (typeof window === 'undefined' || typeof window.confirm !== 'function') return false;
  return window.confirm(
    `"${name}" contains JavaScript that this browser has not run before. Only allow it if you trust where it came from.\n\n` +
      'OK: run the scripts.\nCancel: open with the scripts removed.',
  );
}
