import type { ComponentCategory, ComponentType, PropValue } from '../types.ts';
import { EXTRA_PARTS } from './defs.ts';

type Add = (
  mpn: string,
  name: string,
  archetype: ComponentType,
  category: ComponentCategory,
  subcategoryId: string,
  valueDisplay: string,
  packageName: string,
  manufacturer: string,
  description: string,
  props: Record<string, PropValue>,
  aliases?: string[],
) => void;

interface Existing {
  mpn: string;
  archetype: ComponentType;
  category: ComponentCategory;
  description: string;
  props: Record<string, PropValue>;
}

/** Lists every extra part in the searchable catalog; a part already listed under the same MPN is upgraded in place */
export function registerPartsExtra(add: Add, existing: Existing[]): void {
  for (const { def, mpn, leaf, pkg, aliases } of EXTRA_PARTS) {
    const listed = existing.filter((p) => p.mpn.toLowerCase() === mpn.toLowerCase());
    for (const p of listed) {
      p.archetype = def.type;
      p.category = def.category;
      p.description = def.description;
      p.props = { ...p.props, ...def.defaultProps };
    }
    if (listed.length) continue;
    add(mpn, def.name, def.type, def.category, leaf, mpn, pkg, 'Generic', def.description, { ...def.defaultProps }, aliases);
  }
}
