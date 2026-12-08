import type {
  ComponentCategory,
  ComponentDefinition,
  ComponentType,
  PinDef,
  PropSchema,
  PropValue,
} from './types.ts';

/** `[id, label, domain, direction]` — one pin of a generated package symbol */
export type PinSpec = [id: string, label: string, domain: PinDef['domain'], direction: PinDef['direction']];

/**
 * Builds a left/right-pin package symbol with every pin aligned to the 20px schematic grid.
 * Shared by `builtinDevices.ts` and the wave-3 device tables so the two never import each other.
 */
export function buildDipPackage(opts: {
  id: string;
  archetype: ComponentType;
  name: string;
  shortName: string;
  category: ComponentCategory;
  description: string;
  leftPins: PinSpec[];
  rightPins: PinSpec[];
  width?: number;
  defaultProps?: Record<string, PropValue>;
  propSchemas?: PropSchema[];
}): ComponentDefinition & { deviceId: string } {
  const maxSide = Math.max(opts.leftPins.length, opts.rightPins.length, 1);
  const height = Math.max(60, Math.ceil((maxSide * 20 + 20) / 40) * 40);
  const width = opts.width ?? 140;
  const hw = width / 2;

  const pins: PinDef[] = [];
  const placeEdge = (specs: PinSpec[], x: number) => {
    const startY = -((specs.length - 1) * 10);
    // Align every pin cleanly to 20px steps
    const alignedStart = Math.round(startY / 20) * 20;
    specs.forEach(([pid, label, domain, direction], idx) => {
      const dy = specs.length % 2 === 1 ? alignedStart + idx * 20 : -((specs.length / 2) * 20) + idx * 20 + (idx >= specs.length / 2 ? 20 : 0);
      pins.push({ id: pid, label, dx: x, dy, domain, direction });
    });
  };

  placeEdge(opts.leftPins, -hw);
  placeEdge(opts.rightPins, hw);

  return {
    deviceId: opts.id,
    type: opts.archetype,
    name: opts.name,
    shortName: opts.shortName,
    category: opts.category,
    description: opts.description,
    width,
    height,
    pins,
    defaultProps: { deviceId: opts.id, ...(opts.defaultProps ?? {}) },
    propSchemas: opts.propSchemas ?? [],
  };
}

export const PULLUP_PROP: PropSchema = { key: 'onboardPullup', label: 'On-board Pull-ups', kind: 'boolean' };

export const I2C_PINS: PinSpec[] = [
  ['scl', 'SCL', 'digital', 'in'],
  ['sda', 'SDA', 'digital', 'bidir'],
];

export const range = (key: string, label: string, unit: string, min: number, max: number, step: number): PropSchema => ({
  key,
  label,
  kind: 'range',
  unit,
  min,
  max,
  step,
});

export const num = (key: string, label: string, unit: string, min: number, max: number, step: number): PropSchema => ({
  key,
  label,
  kind: 'number',
  unit,
  min,
  max,
  step,
});

export const bool = (key: string, label: string): PropSchema => ({ key, label, kind: 'boolean' });

export const select = (key: string, label: string, options: Array<[string, string]>): PropSchema => ({
  key,
  label,
  kind: 'select',
  options: options.map(([value, lbl]) => ({ label: lbl, value })),
});
