/**
 * "Package as Custom IC": selected bench parts become a subcircuit Custom IC that uses the same
 * CustomIcDefinition path as the schematic packager.
 */
import { getComponentDef } from '../engine/catalog.ts';
import { buildCustomIcSvg, buildPackageLayout, getBrainAccentColor, type DraftPinInput } from '../engine/customIc/packages.ts';
import type { CustomIcDefinition, SubcircuitPortBinding } from '../engine/customIc/types.ts';
import { compileBench, layoutAndRoute, METER_ID, REF_GROUND_ID } from './compile.ts';
import type { BenchDoc } from './types.ts';

export const MAX_IC_PINS = 64;

/**
 * A net becomes an external pin when it also reaches an unselected part, or when only one selected pin
 * is on it (a free end of your circuit).
 */
export function packageBenchAsIc(
  doc: BenchDoc,
  partIds: string[],
  name: string,
  customIcs: Record<string, CustomIcDefinition> = {},
  icId = `ic_bench_${Date.now().toString(36)}`,
): { ic: CustomIcDefinition } | { error: string } {
  const selected = new Set(partIds);
  const compiled = compileBench(doc, customIcs);
  const compOf = (key: string) => key.slice(0, key.indexOf(':'));
  const chosen = compiled.components.filter((c) => selected.has(c.id));
  if (chosen.length === 0) return { error: 'Select at least one part to package' };

  const netTouchesSelection = compiled.nets.map((keys) => keys.some((k) => selected.has(compOf(k))));
  const keep = new Set(selected);
  for (const r of compiled.resistors) {
    if ((r.partId && selected.has(r.partId)) || (netTouchesSelection[r.netA] && netTouchesSelection[r.netB])) {
      keep.add(r.compId);
    }
  }

  const draft: DraftPinInput[] = [];
  const targets: Array<{ compId: string; pinId: string }> = [];
  const innerNets: string[][] = [];
  for (const keys of compiled.nets) {
    const inner = keys.filter((k) => keep.has(compOf(k)));
    innerNets.push(inner);
    const first = inner.find((k) => selected.has(compOf(k)));
    if (!first) continue;
    const outside = keys.some((k) => {
      const id = compOf(k);
      return !keep.has(id) && id !== REF_GROUND_ID && id !== METER_ID;
    });
    if (!outside && inner.length > 1) continue;
    const compId = compOf(first);
    const pinId = first.slice(compId.length + 1);
    const comp = chosen.find((c) => c.id === compId)!;
    if (comp.type === 'ground') continue;
    const pin = getComponentDef(comp, customIcs).pins.find((p) => p.id === pinId);
    draft.push({
      id: `${comp.label}_${pinId}`,
      label: `${comp.label}_${pin?.label ?? pinId}`.slice(0, 10),
      domain: pin?.domain ?? 'analog',
      direction: 'bidir',
    });
    targets.push({ compId, pinId });
  }
  if (draft.length === 0) return { error: 'Nothing to bring out: leave at least one free or outgoing connection' };
  if (draft.length > MAX_IC_PINS) return { error: `Too many external pins (${draft.length} > ${MAX_IC_PINS})` };

  const components = structuredClone(compiled.components.filter((c) => keep.has(c.id)));
  const wires = layoutAndRoute(components, innerNets, customIcs);
  const layout = buildPackageLayout('dip', draft);
  const portBindings: SubcircuitPortBinding[] = targets.map((t, i) => ({
    externalPinId: layout.pins[i]!.id,
    internalCompId: t.compId,
    internalPinId: t.pinId,
  }));

  const cleanName = name.trim().slice(0, 40) || 'Bench IC';
  const ic: CustomIcDefinition = {
    schema: 'eleclyra.ic.v1',
    version: 1,
    id: icId,
    name: cleanName,
    shortName: cleanName.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'IC',
    description: `Built on the workbench: ${chosen.length} parts, ${draft.length} pins`,
    packageType: 'dip',
    width: layout.width,
    height: layout.height,
    pins: layout.pins,
    brainMode: 'subcircuit',
    accentColor: getBrainAccentColor('subcircuit'),
    symbolSvg: '',
    createdAt: new Date().toISOString(),
    subcircuit: { components, wires, portBindings },
  };
  ic.symbolSvg = buildCustomIcSvg(ic);
  return { ic };
}
