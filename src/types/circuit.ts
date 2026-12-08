import { getAllWorldPins, getComponentDef } from '../engine/catalog.ts';
import { parseCustomIcFile } from '../engine/customIc/packager.ts';
import { migrateLegacyPinouts } from '../engine/legacyPinouts.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import type {
  CircuitDocument,
  CompiledNetlist,
  PinDirection,
  PinDomain,
  PlacedComponent,
  ProbeChannel,
  WireSegment,
} from '../engine/types.ts';
import { LIMITS } from '../security/limits.ts';
import {
  finiteNumber,
  isPlainRecord,
  parseJsonSafe,
  sanitizeColor,
  sanitizeId,
  sanitizeText,
} from '../security/safeJson.ts';
import { boundedArray, sanitizeComponents, sanitizeWires } from '../security/schematicSchema.ts';

/**
 * Canonical Pin JSON schema for Eleclyra schematics.
 * Supports analog, digital, power, and bidirectional mixed-signal pins.
 */
export type CircuitPinKind = 'analog' | 'digital' | 'power' | 'bidirectional';

export interface CircuitPinSchema {
  id: string;
  label: string;
  kind: CircuitPinKind;
  domain: PinDomain;
  direction: PinDirection;
  /** World grid X/Y coordinates of the pin */
  x: number;
  y: number;
  /** Connected electrical node ID */
  nodeId?: number;
}

export interface CircuitNodeSchema {
  id: number;
  isGround: boolean;
  pinKeys: string[];
  wireIds: string[];
}

export interface CircuitNetSchema {
  id: string;
  name: string;
  nodeId: number;
  domain: CircuitPinKind;
  pinKeys: string[];
  wireIds: string[];
}

export interface CircuitComponentSchema extends PlacedComponent {
  pins?: CircuitPinSchema[];
}

export interface CircuitWireSchema extends WireSegment {
  nodeId?: number;
}

export interface CircuitCameraSchema {
  panX: number;
  panY: number;
  zoom: number;
}

/**
 * Full `.circuit.json` serialization format preserving exact schematic, net, node,
 * probe, and optional camera state.
 */
export interface CircuitFileSchema {
  schema: 'eleclyra.circuit.v1';
  version: 1;
  name: string;
  exportedAt: string;
  components: CircuitComponentSchema[];
  wires: CircuitWireSchema[];
  probes: ProbeChannel[];
  nodes: CircuitNodeSchema[];
  nets: CircuitNetSchema[];
  customIcs?: Record<string, CustomIcDefinition>;
  camera?: CircuitCameraSchema;
}

export function mapPinKind(domain: PinDomain, direction: PinDirection): CircuitPinKind {
  if (domain === 'power') return 'power';
  if (direction === 'bidir' && domain !== 'analog') return 'bidirectional';
  if (domain === 'digital' || domain === 'mixed') return direction === 'bidir' ? 'bidirectional' : 'digital';
  return 'analog';
}

export function serializeCircuitFile(
  doc: CircuitDocument,
  netlist: CompiledNetlist,
  camera?: CircuitCameraSchema,
): CircuitFileSchema {
  const wiresByNode = new Map<number, string[]>();
  for (const w of doc.wires) {
    const node = netlist.wireToNode[w.id] ?? 0;
    const list = wiresByNode.get(node) ?? [];
    list.push(w.id);
    wiresByNode.set(node, list);
  }

  const nodes: CircuitNodeSchema[] = [];
  const nets: CircuitNetSchema[] = [];

  for (let nodeId = 0; nodeId < netlist.nodeCount; nodeId++) {
    const pinKeys = netlist.nodePins[nodeId] ?? [];
    const wireIds = wiresByNode.get(nodeId) ?? [];
    if (nodeId > 0 && pinKeys.length === 0 && wireIds.length === 0) continue;

    nodes.push({
      id: nodeId,
      isGround: nodeId === 0,
      pinKeys: [...pinKeys],
      wireIds: [...wireIds],
    });

    let netDomain: CircuitPinKind = nodeId === 0 ? 'power' : 'analog';
    for (const pk of pinKeys) {
      const [compId, pinId] = pk.split(':');
      const comp = doc.components.find((c) => c.id === compId);
      const pinDef = comp
        ? getComponentDef(comp, doc.customIcs).pins.find((p) => p.id === pinId)
        : undefined;
      if (pinDef) {
        if (pinDef.domain === 'power') {
          netDomain = 'power';
          break;
        }
        if (pinDef.domain === 'digital' || pinDef.domain === 'mixed') {
          netDomain = 'digital';
        }
      }
    }

    nets.push({
      id: nodeId === 0 ? 'net_gnd' : `net_${nodeId}`,
      name: nodeId === 0 ? 'GND' : `NET_${nodeId}`,
      nodeId,
      domain: netDomain,
      pinKeys: [...pinKeys],
      wireIds: [...wireIds],
    });
  }

  const components: CircuitComponentSchema[] = doc.components.map((comp) => {
    const def = getComponentDef(comp, doc.customIcs);
    const worldPins = getAllWorldPins(comp, doc.customIcs);
    const pins: CircuitPinSchema[] = worldPins.map((wp) => {
      const pDef = def.pins.find((p) => p.id === wp.pinId);
      return {
        id: wp.pinId,
        label: wp.label,
        kind: pDef ? mapPinKind(pDef.domain, pDef.direction) : 'analog',
        domain: pDef?.domain ?? 'analog',
        direction: pDef?.direction ?? 'bidir',
        x: wp.x,
        y: wp.y,
        nodeId: netlist.pinToNode[`${comp.id}:${wp.pinId}`],
      };
    });
    return {
      ...structuredClone(comp),
      pins,
    };
  });

  const wires: CircuitWireSchema[] = doc.wires.map((w) => ({
    ...structuredClone(w),
    nodeId: netlist.wireToNode[w.id],
  }));

  const bundledCustomIcs =
    doc.customIcs && Object.keys(doc.customIcs).length > 0
      ? structuredClone(doc.customIcs)
      : undefined;

  return {
    schema: 'eleclyra.circuit.v1',
    version: 1,
    name: doc.name,
    exportedAt: new Date().toISOString(),
    components,
    wires,
    probes: structuredClone(doc.probes),
    nodes,
    nets,
    customIcs: bundledCustomIcs,
    camera,
  };
}

export function parseCircuitFile(rawJson: string): {
  document: CircuitDocument;
  camera?: CircuitCameraSchema;
} {
  const parsed = parseJsonSafe(rawJson, { label: 'Schematic file' });
  if (!isPlainRecord(parsed)) {
    throw new Error('Invalid JSON schematic payload');
  }
  if (!Array.isArray(parsed.components) || !Array.isArray(parsed.wires)) {
    throw new Error('Schematic JSON must contain components and wires arrays');
  }

  const customIcs: Record<string, CustomIcDefinition> = {};
  if (isPlainRecord(parsed.customIcs)) {
    const entries = Object.entries(parsed.customIcs);
    boundedArray(entries, LIMITS.maxCustomIcs, 'bundled custom ICs');
    for (const [icId, rawIc] of entries) {
      if (!isPlainRecord(rawIc)) continue;
      try {
        customIcs[sanitizeId(icId, 'ic')] = parseCustomIcFile(JSON.stringify(rawIc));
      } catch {
        // Skip invalid bundled custom IC entries
      }
    }
  }

  const rawComponents = parsed.components.filter(isPlainRecord);
  const components: PlacedComponent[] = sanitizeComponents(rawComponents, LIMITS.maxComponents).map((comp, idx) => {
    const resolvedDef = getComponentDef(comp, customIcs);
    const hasLabel = rawComponents[idx]?.label !== undefined;
    return {
      ...comp,
      label: hasLabel ? comp.label : resolvedDef.shortName,
      props: { ...resolvedDef.defaultProps, ...comp.props },
    };
  });

  const wires: WireSegment[] = sanitizeWires(parsed.wires, LIMITS.maxWires);

  const probes: ProbeChannel[] = Array.isArray(parsed.probes)
    ? parsed.probes
        .filter(isPlainRecord)
        .slice(0, LIMITS.maxProbes)
        .map((p, idx) => ({
          id: sanitizeId(p.id, `ch${idx + 1}`),
          label: sanitizeText(p.label, LIMITS.maxLabelChars, `CH${idx + 1}`),
          color: sanitizeColor(p.color, '#00f0ff'),
          targetKey: p.targetKey ? sanitizeText(p.targetKey, 256) : null,
          enabled: Boolean(p.enabled),
          vDiv: finiteNumber(p.vDiv, 1e-9, 1e9, 2),
          offset: finiteNumber(p.offset, -1e9, 1e9, 0),
        }))
    : [
        { id: 'ch1', label: 'CH1', color: '#00f0ff', targetKey: null, enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch2', label: 'CH2', color: '#f43f5e', targetKey: null, enabled: true, vDiv: 2, offset: 0 },
        { id: 'ch3', label: 'CH3', color: '#10b981', targetKey: null, enabled: false, vDiv: 2, offset: 0 },
        { id: 'ch4', label: 'CH4', color: '#f59e0b', targetKey: null, enabled: false, vDiv: 2, offset: 0 },
      ];

  let camera: CircuitCameraSchema | undefined;
  if (isPlainRecord(parsed.camera)) {
    const cam = parsed.camera;
    if (
      Number.isFinite(Number(cam.panX)) &&
      Number.isFinite(Number(cam.panY)) &&
      Number.isFinite(Number(cam.zoom))
    ) {
      camera = {
        panX: Number(cam.panX),
        panY: Number(cam.panY),
        zoom: Math.max(0.25, Math.min(3.5, Number(cam.zoom))),
      };
    }
  }

  const upgraded = migrateLegacyPinouts(components, wires);

  return {
    document: {
      version: 1,
      name: sanitizeText(parsed.name, 200, 'Imported Circuit'),
      components: upgraded.components,
      wires: upgraded.wires,
      probes,
      customIcs: Object.keys(customIcs).length > 0 ? customIcs : undefined,
    },
    camera,
  };
}
