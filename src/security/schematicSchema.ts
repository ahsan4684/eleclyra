import { COMPONENT_CATALOG } from '../engine/catalog.ts';
import type { ComponentType, PlacedComponent, WireSegment } from '../engine/types.ts';
import { LIMITS } from './limits.ts';
import {
  SecurityError,
  hasOwn,
  isPlainRecord,
  sanitizeCoordinate,
  sanitizeId,
  sanitizeProps,
  sanitizeText,
} from './safeJson.ts';

/** Schema validation for the schematic objects found in `.circuit.json` and `.ic.json` files. */

export function boundedArray(raw: unknown, max: number, label: string): unknown[] {
  if (!Array.isArray(raw)) return [];
  if (raw.length > max) throw new SecurityError(`Too many ${label} (${raw.length} > ${max}).`);
  return raw;
}

/** Rebuilds a component from allow-listed fields. Throws on an unknown component type. */
export function sanitizeComponent(c: Record<string, unknown>, idx: number): PlacedComponent {
  const type = String(c.type ?? 'resistor');
  // hasOwn, not `in`: "toString" is `in` every object.
  if (!hasOwn(COMPONENT_CATALOG, type)) {
    throw new Error(`Unsupported component type '${sanitizeText(type, 64)}'`);
  }
  const rot = Number(c.rotation ?? 0);
  const props = sanitizeProps(c.props);
  if (props.customIcId !== undefined) props.customIcId = sanitizeId(props.customIcId, '');
  // These are used as lookup keys in plain objects: `deviceId: "toString"` would resolve to a
  // function and crash the netlist compiler.
  for (const key of ['deviceId', 'customIcId'] as const) {
    if (String(props[key]) in Object.prototype) delete props[key];
  }
  return {
    id: sanitizeId(c.id, `c_${idx}`),
    type: type as ComponentType,
    label: sanitizeText(c.label, LIMITS.maxLabelChars, COMPONENT_CATALOG[type as ComponentType].shortName),
    x: sanitizeCoordinate(c.x),
    y: sanitizeCoordinate(c.y),
    rotation: rot === 90 || rot === 180 || rot === 270 ? rot : 0,
    props,
  };
}

export function sanitizeComponents(raw: unknown, max: number): PlacedComponent[] {
  return boundedArray(raw, max, 'components').filter(isPlainRecord).map(sanitizeComponent);
}

export function sanitizeWires(raw: unknown, max: number): WireSegment[] {
  return boundedArray(raw, max, 'wires')
    .filter(isPlainRecord)
    .map((w, idx) => ({
      id: sanitizeId(w.id, `w_${idx}`),
      points: boundedArray(w.points, LIMITS.maxWirePoints, 'wire points')
        .filter(isPlainRecord)
        .map((p) => ({ x: sanitizeCoordinate(p.x), y: sanitizeCoordinate(p.y) })),
    }))
    .filter((w) => w.points.length >= 2);
}
