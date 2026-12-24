/** Bill of materials as CSV: identical parts are grouped into one row with a quantity. */
import { formatEng } from '../canvas/symbols.ts';
import { getComponentDef } from '../engine/catalog.ts';
import type { CircuitDocument, PlacedComponent } from '../engine/types.ts';

/** Schematic symbols and instruments that are not something you buy for the board. */
const NOT_PARTS = new Set(['ground', 'logic_probe', 'logic_in', 'dmm']);

/** The properties that make two parts of one kind different things to buy. */
const VALUE_PROPS: Array<[key: string, prefix: string, unit: string]> = [
  ['resistance', '', 'Ω'],
  ['capacitance', '', 'F'],
  ['inductance', '', 'H'],
  ['primaryInductance', 'Lp ', 'H'],
  ['coilResistance', 'coil ', 'Ω'],
  ['voltage', '', 'V'],
  ['current', '', 'A'],
  ['capacityMah', '', 'mAh'],
  ['ratingAmps', '', 'A'],
  ['holdAmps', 'hold ', 'A'],
  ['tripAmps', 'trip ', 'A'],
  ['vz', 'Vz ', 'V'],
  ['vOut', 'out ', 'V'],
  ['vBreakdown', 'Vbr ', 'V'],
  ['vClamp', 'clamp ', 'V'],
  ['frequencyHz', '', 'Hz'],
  ['frequency', '', 'Hz'],
  ['r25', 'R25 ', 'Ω'],
];

const TEXT_PROPS = ['color', 'chemistry', 'thermType'];

export function partValue(comp: PlacedComponent): string {
  const out: string[] = [];
  for (const [key, prefix, unit] of VALUE_PROPS) {
    const v = comp.props[key];
    if (typeof v === 'number') out.push(`${prefix}${unit === 'mAh' ? `${v}mAh` : formatEng(v, unit)}`);
  }
  for (const key of TEXT_PROPS) {
    const v = comp.props[key];
    if (typeof v === 'string') out.push(v);
  }
  return out.join(', ');
}

/**
 * One CSV cell. Spreadsheets run cells that start with = + - @ (also after blanks, or as full-width characters) as
 * formulas, so text like that gets a leading apostrophe.
 */
export function csvCell(value: string | number): string {
  if (typeof value === 'number') return String(value);
  const text = /^[\s\u0000-\u001f]*[=+\-@＝＋－＠]|^[\t\r\n]/.test(value) ? `'${value}` : value;
  return `"${text.replace(/"/g, '""')}"`;
}

export interface BomRow {
  quantity: number;
  references: string[];
  part: string;
  value: string;
  partNumber: string;
}

export function bomRows(doc: CircuitDocument): BomRow[] {
  const rows = new Map<string, BomRow>();
  for (const comp of doc.components) {
    if (NOT_PARTS.has(comp.type)) continue;
    const part = getComponentDef(comp, doc.customIcs).name;
    const value = partValue(comp);
    const partNumber = String(comp.props.mpn ?? comp.props.partNumber ?? '');
    const key = JSON.stringify([part, value, partNumber]);
    let row = rows.get(key);
    if (!row) rows.set(key, (row = { quantity: 0, references: [], part, value, partNumber }));
    row.quantity++;
    row.references.push(comp.label || comp.id);
  }
  const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
  const out = [...rows.values()];
  for (const r of out) r.references.sort(natural);
  return out.sort((a, b) => natural(a.part, b.part) || natural(a.value, b.value));
}

export function bomCsv(doc: CircuitDocument): string {
  const lines = [['Quantity', 'References', 'Part', 'Value', 'Part number'].map(csvCell).join(',')];
  for (const r of bomRows(doc)) {
    lines.push([r.quantity, r.references.join(' '), r.part, r.value, r.partNumber].map(csvCell).join(','));
  }
  // the byte-order mark makes Excel read Ω and µ correctly
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
