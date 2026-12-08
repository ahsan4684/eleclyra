/** Everything that can be placed on the bench: the whole engine catalog, built-in chips, Custom ICs and SMD shortcuts. */
import { BUILTIN_DEVICE_DEFS } from '../engine/builtinDevices.ts';
import { COMPONENT_CATALOG } from '../engine/catalog.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import type { ComponentType, PropValue } from '../engine/types.ts';
import { defaultFootprintId } from './footprints.ts';
import { pinIdsOfTemplate } from './model.ts';

export interface LibraryEntry {
  key: string;
  name: string;
  group: string;
  type: ComponentType;
  props: Record<string, PropValue>;
  footprintId: string;
  pinCount: number;
}

export function buildLibrary(customIcs: Record<string, CustomIcDefinition>): LibraryEntry[] {
  const out: LibraryEntry[] = [];
  const add = (key: string, name: string, group: string, type: ComponentType, props: Record<string, PropValue>, footprint?: string) => {
    const pinCount = pinIdsOfTemplate(type, props, customIcs).length;
    out.push({
      key,
      name,
      group,
      type,
      props,
      pinCount,
      footprintId: footprint ?? defaultFootprintId({ type, pinCount }),
    });
  };
  const smd = (key: string, name: string, type: ComponentType, footprint: string) =>
    add(`smd:${key}`, name, 'SMD', type, { ...COMPONENT_CATALOG[type].defaultProps }, footprint);

  smd('r', 'Chip resistor 0805', 'resistor', '0805');
  smd('c', 'Chip capacitor 0603', 'capacitor', '0603');
  smd('led', 'Chip LED 0805', 'led', '0805');
  smd('npn', 'NPN SOT-23', 'npn_bjt', 'SOT-23');
  smd('555', '555 timer SOIC-8', 'timer_555', 'SOIC-8');
  smd('opamp', 'Op-amp SOIC-8', 'opamp', 'SOIC-8');

  for (const def of Object.values(COMPONENT_CATALOG)) {
    if (def.type === 'custom_ic') continue;
    add(def.type, def.name, def.category, def.type, { ...def.defaultProps });
  }
  for (const def of Object.values(BUILTIN_DEVICE_DEFS)) {
    add(`dev:${def.deviceId}`, def.name, 'chips', def.type, { ...def.defaultProps, deviceId: def.deviceId });
  }
  for (const ic of Object.values(customIcs)) {
    add(`ic:${ic.id}`, ic.name, 'custom', 'custom_ic', { customIcId: ic.id, vdd: 5 });
  }
  return out;
}
