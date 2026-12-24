/** KiCad netlist (the S-expression `.net` format Pcbnew reads through "Import Netlist"). */
import { getComponentDef } from '../engine/catalog.ts';
import { compileNetlist } from '../engine/netlist.ts';
import type { CircuitDocument, ComponentType, PlacedComponent } from '../engine/types.ts';

/** Instruments and drawing symbols that are not parts of a board */
const NOT_PARTS = new Set<ComponentType>(['ground', 'logic_probe', 'logic_in', 'dmm']);

interface Symbol {
  prefix: string;
  lib: string;
  part: string;
  /** our pin id → KiCad pin number */
  pins?: Record<string, string>;
}

const two = (prefix: string, part: string, lib = 'Device'): Symbol => ({ prefix, lib, part, pins: { a: '1', b: '2' } });
const source = (prefix: string, part: string): Symbol => ({ prefix, lib: 'Simulation_SPICE', part, pins: { pos: '1', neg: '2' } });
const diode = (prefix: string, part: string): Symbol => ({ prefix, lib: 'Device', part, pins: { k: '1', a: '2' } });
const transistor = (lib: string, part: string, pins: Record<string, string>): Symbol => ({ prefix: 'Q', lib, part, pins });

const SYMBOLS: Partial<Record<ComponentType, Symbol>> = {
  resistor: two('R', 'R'),
  capacitor: two('C', 'C'),
  inductor: two('L', 'L'),
  switch_spst: two('SW', 'SW_SPST', 'Switch'),
  pushbutton: two('SW', 'SW_Push', 'Switch'),
  fuse: two('F', 'Fuse'),
  diode: diode('D', 'D'),
  led: diode('D', 'LED'),
  zener: diode('D', 'D_Zener'),
  npn_bjt: transistor('Transistor_BJT', 'Q_NPN_BCE', { b: '1', c: '2', e: '3' }),
  pnp_bjt: transistor('Transistor_BJT', 'Q_PNP_BCE', { b: '1', c: '2', e: '3' }),
  nmos: transistor('Transistor_FET', 'Q_NMOS_GDS', { g: '1', d: '2', s: '3' }),
  pmos: transistor('Transistor_FET', 'Q_PMOS_GDS', { g: '1', d: '2', s: '3' }),
  dc_source: source('V', 'VDC'),
  func_gen: source('V', 'VSIN'),
  current_source: source('I', 'IDC'),
  battery: { prefix: 'BT', lib: 'Device', part: 'Battery_Cell', pins: { pos: '1', neg: '2' } },
};

const quote = (s: string) =>
  `"${s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const PREFIXES: Array<[number, string]> = [[1e9, 'G'], [1e6, 'Meg'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'u'], [1e-9, 'n'], [1e-12, 'p']];

export function kicadValue(v: number): string {
  if (v === 0 || !Number.isFinite(v)) return '0';
  const [scale, unit] = PREFIXES.find(([s]) => Math.abs(v) >= s * 0.9999) ?? [1e-12, 'p'];
  return `${Number((v / scale).toPrecision(4))}${unit}`;
}

function valueOf(comp: PlacedComponent, fallback: string): string {
  const key = ({ resistor: 'resistance', capacitor: 'capacitance', inductor: 'inductance', dc_source: 'voltage', current_source: 'current', battery: 'voltage', zener: 'vz' } as Partial<Record<ComponentType, string>>)[comp.type];
  if (comp.type === 'led') return String(comp.props.color ?? 'LED');
  const v = key ? comp.props[key] : undefined;
  return typeof v === 'number' ? kicadValue(v) : fallback;
}

export interface KicadExport {
  text: string;
  /** Labels of parts left out (instruments and probes) */
  skipped: string[];
}

export function exportKicadNetlist(doc: CircuitDocument, now = new Date()): KicadExport {
  const netlist = compileNetlist(doc.components, doc.wires, doc.customIcs);
  const skipped: string[] = [];
  const used = new Set<string>();
  const counters = new Map<string, number>();
  const comps: string[] = [];
  const nets = new Map<number, Array<{ ref: string; pin: string; name: string }>>();
  const parts = doc.components.filter((c) => {
    if (!NOT_PARTS.has(c.type)) return true;
    if (c.type !== 'ground') skipped.push(c.label || c.id);
    return false;
  });

  // keep designators the user already has (R1, U3) before numbering the rest
  const refs = new Map<string, string>();
  for (const c of parts) {
    const prefix = c.props.deviceId ? 'U' : (SYMBOLS[c.type]?.prefix ?? 'U');
    const label = (c.label || '').toUpperCase();
    if (new RegExp(`^${prefix}\\d{1,5}$`).test(label) && !used.has(label)) {
      used.add(label);
      refs.set(c.id, label);
    }
  }
  for (const comp of parts) {
    const symbol = comp.props.deviceId ? undefined : SYMBOLS[comp.type];
    const prefix = symbol?.prefix ?? 'U';
    let ref = refs.get(comp.id);
    if (!ref) {
      let n = counters.get(prefix) ?? 0;
      do ref = `${prefix}${++n}`;
      while (used.has(ref));
      counters.set(prefix, n);
      used.add(ref);
    }
    const def = getComponentDef(comp, doc.customIcs);
    const value = valueOf(comp, def.shortName);
    comps.push(
      `    (comp (ref ${quote(ref)})\n      (value ${quote(value)})\n` +
        `      (libsource (lib ${quote(symbol?.lib ?? 'Eleclyra')}) (part ${quote(symbol?.part ?? def.shortName)}) (description ${quote(def.name)}))\n` +
        `      (property (name "Eleclyra label") (value ${quote(comp.label)}))\n      (tstamps ${quote(comp.id)}))`,
    );
    def.pins.forEach((pin, i) => {
      const node = netlist.pinToNode[`${comp.id}:${pin.id}`];
      if (node === undefined) return;
      const list = nets.get(node) ?? [];
      list.push({ ref: ref!, pin: symbol?.pins?.[pin.id] ?? String(i + 1), name: pin.label });
      nets.set(node, list);
    });
  }

  const netText = [...nets]
    .sort(([a], [b]) => a - b)
    .map(([node, pins], i) => {
      const first = pins[0]!;
      const name = node === 0 ? 'GND' : pins.length === 1 ? `unconnected-(${first.ref}-Pad${first.pin})` : `Net-(${first.ref}-Pad${first.pin})`;
      const nodes = pins.map((p) => `      (node (ref ${quote(p.ref)}) (pin ${quote(p.pin)}) (pinfunction ${quote(p.name)}))`);
      return `    (net (code "${i + 1}") (name ${quote(name)})\n${nodes.join('\n')})`;
    });

  const text =
    `(export (version "E")\n  (design\n    (source ${quote(doc.name)})\n    (date ${quote(now.toISOString())})\n    (tool "Eleclyra"))\n` +
    `  (components\n${comps.join('\n')})\n  (nets\n${netText.join('\n')}))\n`;
  return { text, skipped };
}
