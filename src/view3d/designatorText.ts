import type { PlacedComponent } from '../engine/types.ts';
import { formatEngineering } from './helpers.ts';

/** Which property is worth printing next to a part, and its unit. */
const VALUE_PROP: Partial<Record<PlacedComponent['type'], [string, string]>> = {
  resistor: ['resistance', 'Ω'],
  potentiometer: ['resistance', 'Ω'],
  capacitor: ['capacitance', 'F'],
  inductor: ['inductance', 'H'],
  dc_source: ['voltage', 'V'],
  battery: ['voltage', 'V'],
};

/** "R1  4.7 kΩ" for passives and supplies, just the reference designator for everything else. */
export function designatorText(comp: PlacedComponent): string {
  const spec = VALUE_PROP[comp.type];
  const value = spec ? Number(comp.props[spec[0]]) : NaN;
  if (!spec || !Number.isFinite(value) || value === 0) return comp.label.slice(0, 14);
  // "4.70 kΩ" -> "4.7 kΩ", "100.00 nF" -> "100 nF"
  const text = formatEngineering(value, spec[1]).replace(/(\.\d*?)0+ /, '$1 ').replace('. ', ' ');
  return `${comp.label.slice(0, 8)}  ${text}`;
}
