import { LIMITS } from '../../security/limits.ts';
import type { PlacedComponent, WireSegment } from '../types.ts';
import { compileSpiceNetlist } from './spiceParser.ts';
import type { CustomIcDefinition } from './types.ts';

export interface ExpandedCircuit {
  /** Components ready for netlist compilation & simulation */
  flatComponents: PlacedComponent[];
  /** Wires including scoped subcircuit wires */
  flatWires: WireSegment[];
  /** Direct pin-to-pin topological node bridges ("compId:pinId" <-> "otherCompId:otherPinId" or "GND") */
  nodeBridges: Array<[string, string]>;
  /** Maps top-level custom_ic component ID -> IDs of expanded internal child components */
  parentToChildren: Record<string, string[]>;
  /** For SPICE / Subcircuit custom ICs: boundary links from parent pin -> internal component pin */
  parentPinLinks: Record<string, Record<string, Array<{ compId: string; pinId: string }>>>;
}

/**
 * Recursively expands encapsulated `subcircuit` and `spice` Custom ICs into concrete primitive components,
 * scoped internal wires, and zero-ohm topological node bridges so MNA and Digital engines solve them natively.
 */
export function expandCustomSubcircuits(
  components: PlacedComponent[],
  wires: WireSegment[],
  customIcs: Record<string, CustomIcDefinition> = {},
  prefix = '',
  depth = 0,
  /** Shared across the whole recursion: nested ICs multiply (4000^4), so cap the total. */
  budget = { left: LIMITS.maxExpandedComponents },
): ExpandedCircuit {
  const flatComponents: PlacedComponent[] = [];
  const flatWires: WireSegment[] = [];
  const nodeBridges: Array<[string, string]> = [];
  const parentToChildren: Record<string, string[]> = {};
  const parentPinLinks: Record<string, Record<string, Array<{ compId: string; pinId: string }>>> = {};

  for (const w of wires) {
    flatWires.push({
      id: prefix ? `${prefix}${w.id}` : w.id,
      points: w.points.map((pt) => ({ x: pt.x, y: pt.y })),
    });
  }

  for (const comp of components) {
    // Over budget: remaining parts are left out rather than exhausting memory.
    if (budget.left-- <= 0) break;
    const scopedId = prefix ? `${prefix}${comp.id}` : comp.id;
    const scopedComp: PlacedComponent =
      scopedId === comp.id ? comp : { ...comp, id: scopedId };

    if (comp.type !== 'custom_ic') {
      flatComponents.push(scopedComp);
      continue;
    }

    const icId = String(comp.props.customIcId ?? '');
    const ic = customIcs[icId];
    if (!ic) {
      flatComponents.push(scopedComp);
      continue;
    }

    if (ic.brainMode === 'subcircuit' && ic.subcircuit && depth < 4) {
      // Keep parent stub component so its external world pins enter UnionFind at schematic XY,
      // and expand inner components/wires into scoped IDs bridged directly to external pins!
      flatComponents.push(scopedComp);
      const subPrefix = `${scopedId}__ic__`;
      const nested = expandCustomSubcircuits(
        ic.subcircuit.components,
        ic.subcircuit.wires,
        customIcs,
        subPrefix,
        depth + 1,
        budget,
      );

      const childIds: string[] = [];
      for (const child of nested.flatComponents) {
        flatComponents.push(child);
        childIds.push(child.id);
      }
      // Loops, not push(...array): spreading a huge array overflows the call stack.
      for (const w of nested.flatWires) flatWires.push(w);
      for (const b of nested.nodeBridges) nodeBridges.push(b);

      const pinLinks: Record<string, Array<{ compId: string; pinId: string }>> = {};
      for (const bind of ic.subcircuit.portBindings) {
        const targetCompId = `${subPrefix}${bind.internalCompId}`;
        nodeBridges.push([
          `${scopedId}:${bind.externalPinId}`,
          `${targetCompId}:${bind.internalPinId}`,
        ]);
        const list = pinLinks[bind.externalPinId] ?? [];
        list.push({ compId: targetCompId, pinId: bind.internalPinId });
        pinLinks[bind.externalPinId] = list;
      }

      parentToChildren[scopedId] = childIds;
      parentPinLinks[scopedId] = pinLinks;
      continue;
    }

    if (ic.brainMode === 'spice' && (ic.spice?.source || comp.props.spice)) {
      flatComponents.push(scopedComp);
      const spiceSrc = String(comp.props.spice ?? ic.spice?.source ?? '');
      const spPrefix = `${scopedId}__sp__`;
      const compiled = compileSpiceNetlist(spiceSrc, spPrefix);
      const childIds: string[] = [];
      const netFirstPin = new Map<string, string>();
      const pinLinks: Record<string, Array<{ compId: string; pinId: string }>> = {};

      // Map external IC pins cleanly to SPICE subckt ports by position or name match
      const externalByUpper = new Map<string, string>();
      for (const p of ic.pins) {
        externalByUpper.set(p.id.toUpperCase(), `${scopedId}:${p.id}`);
        externalByUpper.set(p.label.toUpperCase(), `${scopedId}:${p.id}`);
      }
      for (let i = 0; i < compiled.ports.length && i < ic.pins.length; i++) {
        const portUpper = compiled.ports[i]!.toUpperCase();
        if (!netFirstPin.has(portUpper)) {
          const extKey = externalByUpper.get(portUpper) ?? `${scopedId}:${ic.pins[i]!.id}`;
          netFirstPin.set(portUpper, extKey);
        }
      }

      for (const child of compiled.components) {
        if (budget.left-- <= 0) break;
        flatComponents.push(child);
        childIds.push(child.id);
        const pinMap = compiled.componentPinNets[child.id] ?? {};
        for (const [pinId, rawNet] of Object.entries(pinMap)) {
          const netUpper = rawNet.toUpperCase();
          const childPinKey = `${child.id}:${pinId}`;
          if (netUpper === '0' && !netFirstPin.has('0')) {
            // Unmapped SPICE node 0 connects directly to global MNA ground
            nodeBridges.push([childPinKey, 'GLOBAL_GND']);
            continue;
          }
          const extPin = externalByUpper.get(netUpper);
          const anchor = netFirstPin.get(netUpper) ?? extPin;
          if (!anchor) {
            netFirstPin.set(netUpper, childPinKey);
          } else {
            nodeBridges.push([anchor, childPinKey]);
            if (anchor.startsWith(`${scopedId}:`)) {
              const extPinId = anchor.slice(scopedId.length + 1);
              const list = pinLinks[extPinId] ?? [];
              list.push({ compId: child.id, pinId });
              pinLinks[extPinId] = list;
            }
          }
        }
      }

      parentToChildren[scopedId] = childIds;
      parentPinLinks[scopedId] = pinLinks;
      continue;
    }

    // 'script' or 'verilog' Custom ICs execute natively via the parent component itself
    flatComponents.push(scopedComp);
  }

  return {
    flatComponents,
    flatWires,
    nodeBridges,
    parentToChildren,
    parentPinLinks,
  };
}
