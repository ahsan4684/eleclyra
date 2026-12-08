import type { ViewportCamera } from '../canvas/renderer.ts';
import { COMPONENT_CATALOG, getAllWorldPins, getComponentDef } from '../engine/catalog.ts';
import { compileNetlist } from '../engine/netlist.ts';
import { liveSimRef, scopeBufferRef, useCircuitStore } from '../store/circuitStore.ts';

export interface RegistryComponentInfo {
  id: string;
  type: string;
  name: string;
  shortName: string;
  category: string;
  inPalette: boolean;
  width: number;
  height: number;
  pins: Array<{
    id: string;
    label: string;
    domain: string;
    direction: string;
    dx: number;
    dy: number;
  }>;
}

export interface PinScreenPosition {
  x: number;
  y: number;
  worldX: number;
  worldY: number;
  pinId: string;
  label: string;
}

export interface EleclyraTestHook {
  getComponentRegistry: () => RegistryComponentInfo[];
  getPinScreenPosition: (componentId: string, pinName: string) => PinScreenPosition | null;
  worldToScreen: (worldX: number, worldY: number) => { x: number; y: number } | null;
  getCircuitState: () => Record<string, unknown>;
}

let boundCanvas: HTMLCanvasElement | null = null;
let boundGetCamera: (() => ViewportCamera) | null = null;

export function registerTestViewport(
  canvas: HTMLCanvasElement,
  getCamera: () => ViewportCamera,
): void {
  boundCanvas = canvas;
  boundGetCamera = getCamera;
  installEleclyraTestHook();
}

export function unregisterTestViewport(canvas: HTMLCanvasElement): void {
  if (boundCanvas === canvas) {
    boundCanvas = null;
    boundGetCamera = null;
  }
}

function shouldExposeTestHook(): boolean {
  if (typeof window === 'undefined') return false;
  if (import.meta.env.DEV || import.meta.env.MODE === 'test') return true;
  try {
    return new URLSearchParams(window.location.search).has('e2e');
  } catch {
    return false;
  }
}

function buildTestHook(): EleclyraTestHook {
  const hook: EleclyraTestHook = {
    getComponentRegistry() {
      return Object.values(COMPONENT_CATALOG).map((def) => ({
        id: def.type,
        type: def.type,
        name: def.name,
        shortName: def.shortName,
        category: def.category,
        inPalette: def.type !== 'custom_ic',
        width: def.width,
        height: def.height,
        pins: def.pins.map((p) => ({
          id: p.id,
          label: p.label,
          domain: p.domain,
          direction: p.direction,
          dx: p.dx,
          dy: p.dy,
        })),
      }));
    },

    getPinScreenPosition(componentId: string, pinName: string) {
      if (!boundCanvas || !boundGetCamera) return null;
      const doc = useCircuitStore.getState().document;
      const comp = doc.components.find((c) => c.id === componentId);
      if (!comp) return null;

      const worldPins = getAllWorldPins(comp, doc.customIcs);
      const q = pinName.toLowerCase();
      const matched =
        worldPins.find((p) => p.pinId === pinName) ??
        worldPins.find((p) => p.pinId.toLowerCase() === q) ??
        worldPins.find((p) => p.label === pinName) ??
        worldPins.find((p) => p.label.toLowerCase() === q);
      if (!matched) return null;

      const rect = boundCanvas.getBoundingClientRect();
      const cam = boundGetCamera();
      return {
        x: rect.left + cam.panX + matched.x * cam.zoom,
        y: rect.top + cam.panY + matched.y * cam.zoom,
        worldX: matched.x,
        worldY: matched.y,
        pinId: matched.pinId,
        label: matched.label,
      };
    },

    worldToScreen(worldX: number, worldY: number) {
      if (!boundCanvas || !boundGetCamera) return null;
      const rect = boundCanvas.getBoundingClientRect();
      const cam = boundGetCamera();
      return {
        x: rect.left + cam.panX + worldX * cam.zoom,
        y: rect.top + cam.panY + worldY * cam.zoom,
      };
    },

    getCircuitState() {
      const st = useCircuitStore.getState();
      const doc = st.document;
      const sim = liveSimRef.current;
      const netlist = compileNetlist(doc.components, doc.wires, doc.customIcs);
      const nodeVoltages = sim ? Array.from(sim.nodeVoltages) : [];
      const wireCurrentsArr = sim ? Array.from(sim.wireCurrents) : [];

      const wireIdsByNode = new Map<number, string[]>();
      for (const w of doc.wires) {
        const nId = netlist.wireToNode[w.id] ?? 0;
        const list = wireIdsByNode.get(nId) ?? [];
        list.push(w.id);
        wireIdsByNode.set(nId, list);
      }

      const nets = Array.from({ length: netlist.nodeCount }, (_, nodeId) => ({
        nodeId,
        isGround: nodeId === 0,
        pinKeys: [...(netlist.nodePins[nodeId] ?? [])],
        wireIds: [...(wireIdsByNode.get(nodeId) ?? [])],
        voltage: nodeVoltages[nodeId] ?? 0,
      })).filter((n) => n.nodeId === 0 || n.pinKeys.length > 0 || n.wireIds.length > 0);

      const branchCurrentsByComponent: Record<string, number[]> = {};
      const components = doc.components.map((c) => {
        const def = getComponentDef(c, doc.customIcs);
        const tel = sim?.componentTelemetry[c.id] ?? st.componentTelemetry[c.id];
        const pinCurrents = tel ? [...tel.pinCurrents] : [];
        branchCurrentsByComponent[c.id] = pinCurrents;
        return {
          id: c.id,
          type: c.type,
          label: c.label,
          shortName: def.shortName,
          x: c.x,
          y: c.y,
          rotation: c.rotation,
          props: structuredClone(c.props),
          pins: getAllWorldPins(c, doc.customIcs).map((wp) => ({
            ...wp,
            nodeId: netlist.pinToNode[`${c.id}:${wp.pinId}`] ?? 0,
            voltage: nodeVoltages[netlist.pinToNode[`${c.id}:${wp.pinId}`] ?? 0] ?? 0,
          })),
          powerWatts: tel?.powerWatts ?? 0,
          pinCurrents,
        };
      });

      const branchCurrentsByWire: Record<string, number> = {};
      const wires = doc.wires.map((w, idx) => {
        const cur = wireCurrentsArr[idx] ?? 0;
        branchCurrentsByWire[w.id] = cur;
        return {
          id: w.id,
          points: structuredClone(w.points),
          nodeId: netlist.wireToNode[w.id] ?? 0,
          currentAmps: cur,
        };
      });

      const frames = scopeBufferRef.frames;
      const scopeStats = doc.probes.map((ch, idx) => {
        if (!ch.enabled || frames.length === 0) {
          return { id: ch.id, targetKey: ch.targetKey, sampleCount: 0, min: 0, max: 0 };
        }
        let min = Infinity;
        let max = -Infinity;
        let count = 0;
        for (let i = Math.max(0, frames.length - 600); i < frames.length; i++) {
          const v = frames[i]!.voltages[idx]!;
          if (Number.isFinite(v)) {
            if (v < min) min = v;
            if (v > max) max = v;
            count++;
          }
        }
        return {
          id: ch.id,
          targetKey: ch.targetKey,
          sampleCount: count,
          min: Number.isFinite(min) ? min : 0,
          max: Number.isFinite(max) ? max : 0,
        };
      });

      return structuredClone({
        activePresetId: st.activePresetId,
        tool: st.tool,
        placingType: st.placingType,
        running: st.running,
        workerReady: st.workerReady,
        converged: st.converged,
        simTime: st.simTime,
        stepCount: st.stepCount,
        selectedCompIds: st.selectedCompIds,
        selectedWireIds: st.selectedWireIds,
        camera: boundGetCamera ? boundGetCamera() : null,
        components,
        wires,
        nets,
        nodeVoltages,
        branchCurrents: {
          byComponent: branchCurrentsByComponent,
          byWire: branchCurrentsByWire,
        },
        probes: st.document.probes,
        scopeFrameCount: frames.length,
        scopeStats,
        mcuStates: sim?.mcuStates ?? st.mcuStates,
        fpgaStates: sim?.fpgaStates ?? st.fpgaStates,
        customIcLibraryCount: st.customIcLibrary.length,
        documentCustomIcIds: Object.keys(doc.customIcs ?? {}),
        diagnostics: netlist.diagnostics,
      });
    },
  };

  return Object.freeze(hook);
}

export function installEleclyraTestHook(): void {
  if (!shouldExposeTestHook()) return;
  const win = window as unknown as { __ELECLYRA_TEST__?: EleclyraTestHook };
  if (!win.__ELECLYRA_TEST__) {
    Object.defineProperty(win, '__ELECLYRA_TEST__', {
      value: buildTestHook(),
      writable: false,
      configurable: false,
      enumerable: true,
    });
  }
}
