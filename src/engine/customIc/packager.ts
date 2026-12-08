import { LIMITS } from '../../security/limits.ts';
import {
  SecurityError,
  finiteNumber,
  isPlainRecord,
  parseJsonSafe,
  sanitizeColor,
  sanitizeCoordinate,
  sanitizeId,
  sanitizeProps,
  sanitizeSvgMarkup,
  sanitizeText,
} from '../../security/safeJson.ts';
import { boundedArray, sanitizeComponents, sanitizeWires } from '../../security/schematicSchema.ts';
import { getAllWorldPins, getComponentDef } from '../catalog.ts';
import type { PlacedComponent, PropSchema, WireSegment } from '../types.ts';
import { buildCustomIcSvg, buildPackageLayout, getBrainAccentColor, type DraftPinInput } from './packages.ts';
import type { CustomIcDefinition, SubcircuitPortBinding } from './types.ts';

export interface PackagedSelectionDraft {
  pins: DraftPinInput[];
  portBindings: SubcircuitPortBinding[];
  internalComponents: PlacedComponent[];
  internalWires: WireSegment[];
  centerX: number;
  centerY: number;
}

function ptKey(x: number, y: number): string {
  return `${Math.round(x)},${Math.round(y)}`;
}

/**
 * Extracts selected components on the schematic into an encapsulated subcircuit,
 * automatically exposing external boundary pins wherever wires cross to outside components
 * or remain unconnected on the schematic perimeter.
 */
export function packageSelectionIntoSubcircuit(
  selectedCompIds: string[],
  allComponents: PlacedComponent[],
  allWires: WireSegment[],
  customIcs: Record<string, CustomIcDefinition> = {},
): PackagedSelectionDraft | null {
  const selectedSet = new Set(selectedCompIds);
  const selectedComps = allComponents.filter((c) => selectedSet.has(c.id));
  if (selectedComps.length === 0) return null;

  const outsideComps = allComponents.filter((c) => !selectedSet.has(c.id));
  const outsidePinCoords = new Set<string>();
  for (const c of outsideComps) {
    for (const wp of getAllWorldPins(c, customIcs)) {
      outsidePinCoords.add(ptKey(wp.x, wp.y));
    }
  }

  // Classify wires touching selected components
  const internalWires: WireSegment[] = [];
  const boundaryWireCoords = new Set<string>();
  const internalEndpointCoords = new Set<string>();

  for (const w of allWires) {
    const first = w.points[0];
    const last = w.points[w.points.length - 1];
    if (!first || !last) continue;
    const touchesOutside = outsidePinCoords.has(ptKey(first.x, first.y)) || outsidePinCoords.has(ptKey(last.x, last.y));
    const matchesSelectedPin = selectedComps.some((c) =>
      getAllWorldPins(c, customIcs).some(
        (wp) =>
          (Math.round(wp.x) === Math.round(first.x) && Math.round(wp.y) === Math.round(first.y)) ||
          (Math.round(wp.x) === Math.round(last.x) && Math.round(wp.y) === Math.round(last.y)),
      ),
    );
    if (matchesSelectedPin && touchesOutside) {
      boundaryWireCoords.add(ptKey(first.x, first.y));
      boundaryWireCoords.add(ptKey(last.x, last.y));
    } else if (matchesSelectedPin) {
      internalWires.push(structuredClone(w));
      for (const pt of w.points) {
        internalEndpointCoords.add(ptKey(pt.x, pt.y));
      }
    }
  }

  // Track which internal pins connect to at least one other internal pin
  const coordCount = new Map<string, number>();
  for (const c of selectedComps) {
    for (const wp of getAllWorldPins(c, customIcs)) {
      const k = ptKey(wp.x, wp.y);
      coordCount.set(k, (coordCount.get(k) ?? 0) + 1);
    }
  }
  for (const w of internalWires) {
    const a = ptKey(w.points[0]!.x, w.points[0]!.y);
    const b = ptKey(w.points[w.points.length - 1]!.x, w.points[w.points.length - 1]!.y);
    coordCount.set(a, (coordCount.get(a) ?? 0) + 1);
    coordCount.set(b, (coordCount.get(b) ?? 0) + 1);
  }

  const pins: DraftPinInput[] = [];
  const portBindings: SubcircuitPortBinding[] = [];
  const seenExposedKeys = new Set<string>();

  for (const c of selectedComps) {
    const def = getComponentDef(c, customIcs);
    const worldPins = getAllWorldPins(c, customIcs);
    for (const wp of worldPins) {
      const k = ptKey(wp.x, wp.y);
      const isBoundary = boundaryWireCoords.has(k) || outsidePinCoords.has(k);
      const isUnconnected = (coordCount.get(k) ?? 0) <= 1 && !internalEndpointCoords.has(k);
      if (isBoundary || isUnconnected) {
        if (seenExposedKeys.has(k)) continue;
        seenExposedKeys.add(k);
        const pDef = def.pins.find((p) => p.id === wp.pinId);
        const pinLabel = c.type === 'ground' ? 'GND' : `${c.label}_${wp.label}`.slice(0, 10);
        const extId = `${c.label}_${wp.pinId}`.toLowerCase().replace(/[^a-z0-9_]/g, '_');
        pins.push({
          id: extId,
          label: pinLabel,
          domain: pDef?.domain ?? 'analog',
          direction: pDef?.direction ?? 'bidir',
        });
        portBindings.push({
          externalPinId: extId,
          internalCompId: c.id,
          internalPinId: wp.pinId,
        });
      }
    }
  }

  const avgX = selectedComps.reduce((s, c) => s + c.x, 0) / selectedComps.length;
  const avgY = selectedComps.reduce((s, c) => s + c.y, 0) / selectedComps.length;
  const centerX = Math.round(avgX / 20) * 20;
  const centerY = Math.round(avgY / 20) * 20;

  return {
    pins,
    portBindings,
    internalComponents: selectedComps.map((c) => structuredClone(c)),
    internalWires,
    centerX,
    centerY,
  };
}

export function serializeCustomIcFile(ic: CustomIcDefinition): string {
  const withSvg: CustomIcDefinition = {
    ...structuredClone(ic),
    schema: 'eleclyra.ic.v1',
    version: 1,
    symbolSvg: ic.symbolSvg || buildCustomIcSvg(ic),
  };
  return JSON.stringify(withSvg, null, 2);
}

function brainSource(brain: Record<string, unknown>, maxChars: number, label: string): string {
  const source = typeof brain.source === 'string' ? brain.source : '';
  // Reject rather than truncate: half a program is worse than none.
  if (source.length > maxChars) throw new SecurityError(`${label} source is too large (limit ${maxChars} characters).`);
  return source;
}

function sanitizeParamSchemas(raw: unknown): PropSchema[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const text = (v: unknown) => sanitizeText(v, 128);
  return raw
    .slice(0, LIMITS.maxPropsPerComponent)
    .filter(isPlainRecord)
    .map((s) => ({
      key: sanitizeId(s.key, 'param'),
      label: text(s.label ?? s.key),
      kind:
        s.kind === 'select' || s.kind === 'boolean' || s.kind === 'range' || s.kind === 'code' ? s.kind : 'number',
      ...(s.unit !== undefined && { unit: text(s.unit) }),
      ...(Number.isFinite(s.min) && { min: s.min as number }),
      ...(Number.isFinite(s.max) && { max: s.max as number }),
      ...(Number.isFinite(s.step) && { step: s.step as number }),
      ...(Array.isArray(s.options) && {
        options: s.options
          .slice(0, 256)
          .filter(isPlainRecord)
          .map((o) => ({ label: text(o.label), value: text(o.value) })),
      }),
    }));
}

function sanitizeBrains(
  parsed: Record<string, unknown>,
): Pick<CustomIcDefinition, 'subcircuit' | 'script' | 'verilog' | 'spice'> {
  const out: Pick<CustomIcDefinition, 'subcircuit' | 'script' | 'verilog' | 'spice'> = {};
  const { subcircuit, script, verilog, spice } = parsed;
  if (isPlainRecord(subcircuit)) {
    out.subcircuit = {
      components: sanitizeComponents(subcircuit.components, LIMITS.maxSubcircuitComponents),
      wires: sanitizeWires(subcircuit.wires, LIMITS.maxSubcircuitWires),
      portBindings: boundedArray(subcircuit.portBindings, LIMITS.maxPortBindings, 'port bindings')
        .filter(isPlainRecord)
        .map((b) => ({
          externalPinId: sanitizeId(b.externalPinId, 'p'),
          internalCompId: sanitizeId(b.internalCompId, 'c'),
          internalPinId: sanitizeId(b.internalPinId, 'p'),
        })),
    };
  }
  if (isPlainRecord(script)) {
    const paramSchemas = sanitizeParamSchemas(script.paramSchemas);
    out.script = {
      source: brainSource(script, LIMITS.maxScriptSourceChars, 'Script'),
      ...(script.defaultParams !== undefined && { defaultParams: sanitizeProps(script.defaultParams) }),
      ...(paramSchemas && { paramSchemas }),
    };
  }
  if (isPlainRecord(verilog)) {
    out.verilog = {
      source: brainSource(verilog, LIMITS.maxVerilogIcChars, 'Verilog'),
      ...(Number.isFinite(verilog.vdd) && { vdd: verilog.vdd as number }),
    };
  }
  if (isPlainRecord(spice)) {
    out.spice = { source: brainSource(spice, LIMITS.maxSpiceIcChars, 'SPICE') };
  }
  return out;
}

export function parseCustomIcFile(rawJson: string): CustomIcDefinition {
  const parsed = parseJsonSafe(rawJson, { maxChars: LIMITS.maxIcFileChars, label: 'Custom IC file' });
  if (!isPlainRecord(parsed)) {
    throw new Error('Invalid Custom IC JSON file');
  }
  const name = sanitizeText(parsed.name, 128).trim();
  const rawPins = boundedArray(parsed.pins, LIMITS.maxIcPins, 'IC pins').filter(isPlainRecord);
  if (!name || rawPins.length === 0) {
    throw new Error('Custom IC file must include name and pins[]');
  }

  const packageTypeRaw = String(parsed.packageType ?? 'dip');
  const packageType =
    packageTypeRaw === 'dip' || packageTypeRaw === 'qfp' || packageTypeRaw === 'bga' || packageTypeRaw === 'custom'
      ? packageTypeRaw
      : 'dip';
  const brainModeRaw = String(parsed.brainMode ?? 'script');
  const brainMode =
    brainModeRaw === 'subcircuit' ||
    brainModeRaw === 'script' ||
    brainModeRaw === 'verilog' ||
    brainModeRaw === 'spice'
      ? brainModeRaw
      : 'script';

  const pinsInput: DraftPinInput[] = rawPins.map((p, i) => ({
    id: p.id ? sanitizeId(p.id, `p${i + 1}`) : undefined,
    label: sanitizeText(p.label, LIMITS.maxLabelChars, `P${i + 1}`),
    domain:
      p.domain === 'analog' || p.domain === 'digital' || p.domain === 'power' || p.domain === 'mixed'
        ? p.domain
        : 'mixed',
    direction:
      p.direction === 'in' || p.direction === 'out' || p.direction === 'bidir' ? p.direction : 'bidir',
    side:
      p.side === 'left' || p.side === 'right' || p.side === 'top' || p.side === 'bottom'
        ? p.side
        : undefined,
  }));

  const hasValidGeo =
    Number.isFinite(Number(parsed.width)) &&
    Number.isFinite(Number(parsed.height)) &&
    rawPins.every((p) => Number.isFinite(Number(p.dx)) && Number.isFinite(Number(p.dy)));

  const layout = hasValidGeo
    ? {
        width: finiteNumber(parsed.width, 0, 20_000, 120),
        height: finiteNumber(parsed.height, 0, 20_000, 80),
        pins: rawPins.map((p, i) => ({
          id: sanitizeId(p.id, `p${i + 1}`),
          label: pinsInput[i]!.label,
          dx: sanitizeCoordinate(p.dx),
          dy: sanitizeCoordinate(p.dy),
          domain: pinsInput[i]!.domain,
          direction: pinsInput[i]!.direction,
          pinNumber: finiteNumber(p.pinNumber, 0, 100_000, i + 1),
          side: pinsInput[i]!.side ?? ('left' as const),
        })),
      }
    : buildPackageLayout(packageType, pinsInput);

  const shortName =
    typeof parsed.shortName === 'string' && parsed.shortName.trim()
      ? sanitizeText(parsed.shortName, 64).trim().slice(0, 10)
      : name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'IC';

  const ic: CustomIcDefinition = {
    schema: 'eleclyra.ic.v1',
    version: 1,
    id: sanitizeId(parsed.id, `ic_${Date.now().toString(36)}`),
    name,
    shortName,
    description: sanitizeText(
      parsed.description,
      LIMITS.maxDescriptionChars,
      `Custom ${packageType.toUpperCase()} (${brainMode})`,
    ),
    packageType,
    width: layout.width,
    height: layout.height,
    pins: layout.pins,
    brainMode,
    accentColor: sanitizeColor(parsed.accentColor, getBrainAccentColor(brainMode)),
    symbolSvg: '',
    createdAt: typeof parsed.createdAt === 'string' ? sanitizeText(parsed.createdAt, 40) : new Date().toISOString(),
    ...sanitizeBrains(parsed),
  };

  ic.symbolSvg = sanitizeSvgMarkup(parsed.symbolSvg) ?? buildCustomIcSvg(ic);

  return ic;
}
