import type { PropValue } from './types.ts';

/**
 * Frequency a Clock part really toggles at in the simulation: its nominal `frequency` divided by `slowdown`.
 * A real 100 MHz clock cannot be simulated in a browser (the engine would have to resolve 5 ns edges for every
 * simulated microsecond), so a slow-down factor lets the nominal value be entered as-is and run at a speed the
 * simulation can follow. 1 means real speed.
 */
export function clockHz(props: Record<string, PropValue>): number {
  const nominal = Math.max(0.1, Number(props.frequency ?? 2));
  const slowdown = Math.max(1, Number(props.slowdown ?? 1));
  const hz = nominal / (Number.isFinite(slowdown) ? slowdown : 1);
  return Number.isFinite(hz) ? Math.max(0.1, hz) : 2;
}
