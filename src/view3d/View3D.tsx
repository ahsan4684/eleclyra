import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Html, Line, OrbitControls } from '@react-three/drei';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import * as THREE from 'three';

// @react-three/fiber still constructs THREE.Clock internally, which newer three.js reports as deprecated on every
// scene mount. It is harmless library-internal noise we cannot change, so only that one notice is dropped.
THREE.setConsoleFunction((level: 'log' | 'warn' | 'error', message: string, ...params: unknown[]) => {
  if (message.includes('THREE.Clock: This module has been deprecated')) return;
  console[level](message, ...params);
});
import { routeOrthogonalWire, simplifyPolyline, snapPoint } from '../canvas/router.ts';
import { COMPONENT_CATALOG, getAllWorldPins, getComponentDef } from '../engine/catalog.ts';
import type { ComponentDefinition, PlacedComponent, Point } from '../engine/types.ts';
import { GRID_SIZE } from '../engine/types.ts';
import { liveSimRef, useCircuitStore } from '../store/circuitStore.ts';
import {
  U,
  documentBounds,
  formatEngineering,
  resolveModelKind,
  selectionBox,
} from './helpers.ts';
import { BOARD_PIN_Y, BoardPinLabels, BoardPinPost } from './boardPins.tsx';
import { PartModel } from './PartModel.tsx';
import { PartActionsContext, type V3 } from './primitives.tsx';
import { contactShadowTexture, solderGeo, solderHotMat, solderMat, unitPlane, unitSphere } from './materials.ts';
import { Board, SCENE_BG, StudioLights, boardRect } from './Scenery.tsx';
import { CurrentBeads, getVmax, Junctions, WireLayer } from './WireLayer.tsx';

export interface View3DHandle {
  fitToScreen: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  rotatePlacement: () => void;
}

interface SceneHandle extends View3DHandle {
  setPreset: (preset: 'iso' | 'top' | 'front') => void;
}

interface DefEntry {
  comp: PlacedComponent;
  def: ComponentDefinition;
}

type DragState =
  | {
      kind: 'move';
      startSnapped: Point;
      orig: Map<string, Point>;
      moved: boolean;
      compId: string;
    }
  | { kind: 'push'; compId: string }
  | { kind: 'pot'; compId: string; startX: number; startWiper: number };

interface DraftWire {
  points: Point[];
  preferHorizontal: boolean;
}

interface HoverTarget {
  pos: V3;
  compute: () => string;
}

const toWorld = (v: THREE.Vector3): Point => ({ x: v.x * GRID_SIZE, y: v.z * GRID_SIZE });

// ---------------------------------------------------------------------------------------------
// Hover tooltip (text refreshed every frame so voltages/currents stay live)
// ---------------------------------------------------------------------------------------------

function HoverTip({ target }: { target: HoverTarget | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useFrame(() => {
    if (!ref.current || !target) return;
    const t = target.compute();
    if (ref.current.textContent !== t) ref.current.textContent = t;
  });
  if (!target) return null;
  return (
    <Html position={target.pos} center zIndexRange={[30, 0]} style={{ pointerEvents: 'none' }}>
      <div
        ref={ref}
        data-testid="view3d-tooltip"
        className="-translate-y-8 rounded-md border border-cyan-400/40 bg-slate-950/90 px-2 py-1 font-mono text-[11px] whitespace-nowrap text-cyan-100 shadow-lg"
      />
    </Html>
  );
}

// ---------------------------------------------------------------------------------------------
// One placed component: model + pins + selection outline
// ---------------------------------------------------------------------------------------------

/** Never drawn, still ray-cast: the generous click target around each solder joint. */
const pinHitMat = new THREE.MeshBasicMaterial({ visible: false });

let contactMat: THREE.MeshBasicMaterial | null = null;
/** Soft fake ambient occlusion under each part (one shared material, no extra render pass). */
const contactShadowMat = (): THREE.MeshBasicMaterial =>
  (contactMat ??= new THREE.MeshBasicMaterial({
    map: contactShadowTexture(),
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  }));

const noRaycast = () => null;

interface Component3DProps {
  entry: DefEntry;
  selected: boolean;
  hovered: boolean;
  pinHover: string | null;
  onDown: (e: ThreeEvent<PointerEvent>, comp: PlacedComponent) => void;
  onHover: (compId: string | null) => void;
  onPinDown: (e: ThreeEvent<PointerEvent>, comp: PlacedComponent, pinId: string) => void;
  onPinHover: (compId: string, pinId: string | null) => void;
}

const Component3D = memo(
  function Component3D({ entry, selected, hovered, pinHover, onDown, onHover, onPinDown, onPinHover }: Component3DProps) {
    const { comp, def } = entry;
    const box = useMemo(() => selectionBox(def), [def]);
    const outline = useMemo(() => {
      const g = new THREE.BoxGeometry(box.hx * 2, 2.6, box.hz * 2);
      const e = new THREE.EdgesGeometry(g);
      g.dispose();
      return e;
    }, [box]);
    useEffect(() => () => outline.dispose(), [outline]);
    // boards and breakout modules carry their header pins on top (nothing blocks the click), names printed beside them
    const kind = resolveModelKind(comp, def);
    const isBoard = kind.startsWith('board_') || kind === 'sensor_module';

    return (
      <group
        position={[U(comp.x), 0, U(comp.y)]}
        rotation={[0, (-comp.rotation * Math.PI) / 180, 0]}
        userData={{ compId: comp.id, kind: resolveModelKind(comp, def) }}
        onPointerDown={(e) => onDown(e, comp)}
        onPointerOver={(e) => {
          e.stopPropagation();
          onHover(comp.id);
        }}
        onPointerOut={() => onHover(null)}
      >
        <mesh
          position={[box.cx, 0.006, box.cz]}
          rotation={[-Math.PI / 2, 0, 0]}
          scale={[box.hx * 2 - 0.3, box.hz * 2 - 0.3, 1]}
          geometry={unitPlane()}
          material={contactShadowMat()}
          raycast={noRaycast}
          renderOrder={1}
        />
        <PartModel comp={comp} def={def} />
        {isBoard && <BoardPinLabels def={def} />}
        {def.pins.map((p) => {
          const hot = pinHover === p.id;
          return (
            <group key={p.id}>
              <mesh
                position={[U(p.dx), 0, U(p.dy)]}
                scale={hot ? 1.4 : 1}
                geometry={solderGeo()}
                material={hot ? solderHotMat() : solderMat()}
                raycast={noRaycast}
              />
              {isBoard && <BoardPinPost x={U(p.dx)} z={U(p.dy)} hot={hot} />}
              <mesh
                position={[U(p.dx), isBoard ? BOARD_PIN_Y : 0.1, U(p.dy)]}
                scale={hot ? 0.34 : 0.24}
                geometry={unitSphere()}
                material={pinHitMat}
                onPointerDown={(e) => onPinDown(e, comp, p.id)}
                onPointerOver={(e) => {
                  e.stopPropagation();
                  onPinHover(comp.id, p.id);
                }}
                onPointerOut={() => onPinHover(comp.id, null)}
              />
            </group>
          );
        })}
        {(selected || hovered) && (
          <lineSegments position={[box.cx, 1.3, box.cz]} geometry={outline} raycast={() => null}>
            <lineBasicMaterial color={selected ? '#22d3ee' : '#7dd3fc'} transparent opacity={selected ? 1 : 0.55} />
          </lineSegments>
        )}
      </group>
    );
  },
  (a, b) =>
    a.entry === b.entry &&
    a.selected === b.selected &&
    a.hovered === b.hovered &&
    a.pinHover === b.pinHover &&
    a.onDown === b.onDown &&
    a.onHover === b.onHover &&
    a.onPinDown === b.onPinDown &&
    a.onPinHover === b.onPinHover,
);

// ---------------------------------------------------------------------------------------------
// Scene
// ---------------------------------------------------------------------------------------------

const Scene = forwardRef<SceneHandle>(function Scene(_props, ref) {
  const { camera, gl } = useThree();
  const controlsRef = useRef<OrbitControlsImpl | null>(null);

  const doc = useCircuitStore((s) => s.document);
  const selectedCompIds = useCircuitStore((s) => s.selectedCompIds);
  const selectedWireIds = useCircuitStore((s) => s.selectedWireIds);
  const tool = useCircuitStore((s) => s.tool);
  const placingType = useCircuitStore((s) => s.placingType);
  const activePresetId = useCircuitStore((s) => s.activePresetId);

  const [hoverComp, setHoverComp] = useState<string | null>(null);
  const [hoverPin, setHoverPin] = useState<{ compId: string; pinId: string } | null>(null);
  const [hoverWire, setHoverWire] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftWire | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [placeRot, setPlaceRot] = useState<0 | 90 | 180 | 270>(0);

  const dragRef = useRef<DragState | null>(null);
  const selectedSet = useMemo(() => new Set(selectedCompIds), [selectedCompIds]);

  const entries = useMemo<DefEntry[]>(
    () => doc.components.map((comp) => ({ comp, def: getComponentDef(comp, doc.customIcs) })),
    [doc.components, doc.customIcs],
  );
  const entryById = useMemo(() => new Map(entries.map((e) => [e.comp.id, e])), [entries]);

  const bounds = useMemo(
    () => documentBounds(entries.map((e) => ({ x: e.comp.x, y: e.comp.y, def: e.def })), doc.wires),
    [entries, doc.wires],
  );
  const boardSize = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ, 12);
  const boardCx = (bounds.minX + bounds.maxX) / 2;
  const boardCz = (bounds.minZ + bounds.maxZ) / 2;
  const rect = useMemo(() => boardRect(bounds), [bounds]);

  // ----- camera ----------------------------------------------------------------------------
  const frameCamera = useCallback(
    (preset: 'iso' | 'top' | 'front') => {
      const cam = camera as THREE.PerspectiveCamera;
      const w = bounds.maxX - bounds.minX;
      const d = bounds.maxZ - bounds.minZ;
      const fov = (cam.fov * Math.PI) / 180;
      const aspect = cam.aspect || 1.6;
      // frame inside the part of the screen the floating panels leave free
      let crowd = 1;
      const aperture = document.querySelector('[data-canvas-aperture]')?.getBoundingClientRect();
      const view = document.querySelector('canvas[aria-label="Schematic Circuit Viewport"]')?.getBoundingClientRect();
      if (aperture && view && aperture.width >= 240 && view.width > 0) {
        const shiftX = view.width / 2 - (aperture.left - view.left + aperture.width / 2);
        const shiftY = view.height / 2 - (aperture.top - view.top + aperture.height / 2);
        cam.setViewOffset(view.width, view.height, shiftX, shiftY, view.width, view.height);
        crowd = Math.min(1.7, Math.max(1, view.width / aperture.width));
      } else {
        cam.clearViewOffset();
      }
      const dist = (Math.max(w / aspect, d, 8) / (2 * Math.tan(fov / 2))) * 1.25 * crowd + 4;
      const cx = boardCx;
      const cz = boardCz;
      const dir =
        preset === 'top'
          ? new THREE.Vector3(0, 1, 0.0001)
          : preset === 'front'
            ? new THREE.Vector3(0, 0.38, 0.93)
            : new THREE.Vector3(0.0, 0.8, 0.6);
      dir.normalize().multiplyScalar(dist);
      cam.position.set(cx + dir.x, dir.y, cz + dir.z);
      cam.near = 0.4; // keeps enough depth precision for the thin layers on the board surface
      cam.far = Math.max(500, dist * 12);
      cam.updateProjectionMatrix();
      const c = controlsRef.current;
      if (c) {
        c.target.set(cx, 0, cz);
        c.update();
      } else {
        cam.lookAt(cx, 0, cz);
      }
    },
    [camera, bounds, boardCx, boardCz],
  );

  const frameRef = useRef(frameCamera);
  frameRef.current = frameCamera;

  useImperativeHandle(ref, () => ({
    fitToScreen: () => frameRef.current('iso'),
    setPreset: (p) => frameRef.current(p),
    zoomIn: () => {
      const c = controlsRef.current;
      if (!c) return;
      const dir = camera.position.clone().sub(c.target).multiplyScalar(1 / 1.2);
      camera.position.copy(c.target.clone().add(dir));
      c.update();
    },
    zoomOut: () => {
      const c = controlsRef.current;
      if (!c) return;
      const dir = camera.position.clone().sub(c.target).multiplyScalar(1.2);
      camera.position.copy(c.target.clone().add(dir));
      c.update();
    },
    rotatePlacement: () => setPlaceRot((r) => ((r + 90) % 360) as 0 | 90 | 180 | 270),
  }));

  // fit on mount and whenever a new preset circuit is loaded
  const fittedRef = useRef(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      frameRef.current('iso');
      fittedRef.current = true;
    });
    return () => cancelAnimationFrame(id);
  }, [activePresetId]);

  // ----- pointer → board plane --------------------------------------------------------------
  const raycaster = useMemo(() => new THREE.Raycaster(), []);
  const plane = useMemo(() => new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), []);
  const planePoint = useCallback(
    (clientX: number, clientY: number): Point | null => {
      const rect = gl.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);
      const out = new THREE.Vector3();
      if (!raycaster.ray.intersectPlane(plane, out)) return null;
      return toWorld(out);
    },
    [camera, gl, plane, raycaster],
  );

  const setControlsEnabled = useCallback((on: boolean) => {
    if (controlsRef.current) controlsRef.current.enabled = on;
  }, []);

  // cursor style per tool
  useEffect(() => {
    gl.domElement.style.cursor =
      tool === 'wire' || tool === 'place' || tool === 'probe' ? 'crosshair' : 'default';
  }, [tool, gl]);

  // Esc cancels in-progress wire
  useEffect(() => {
    if (!draft) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDraft(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [draft]);

  useEffect(() => {
    if (tool !== 'wire' && tool !== 'select') setDraft(null);
  }, [tool]);

  // ----- component interaction ---------------------------------------------------------------
  const finishDrag = useCallback(() => {
    const d = dragRef.current;
    dragRef.current = null;
    setControlsEnabled(true);
    if (!d) return;
    const st = useCircuitStore.getState();
    if (d.kind === 'push') {
      st.updateComponentProp(d.compId, 'pressed', false, false);
    } else if (d.kind === 'move' && !d.moved) {
      const comp = st.document.components.find((c) => c.id === d.compId);
      if (!comp) return;
      if (comp.type === 'switch_spst') st.updateComponentProp(comp.id, 'closed', !Boolean(comp.props.closed), false);
      else if (comp.type === 'breaker') st.updateComponentProp(comp.id, 'tripped', !Boolean(comp.props.tripped), false);
      else if (comp.type === 'rotary_switch')
        st.updateComponentProp(comp.id, 'position', (Math.round(Number(comp.props.position ?? 0)) + 1) % 4, false);
      else if (comp.type === 'logic_in') st.updateComponentProp(comp.id, 'state', !Boolean(comp.props.state), false);
    }
  }, [setControlsEnabled]);

  const onWindowMove = useRef<(e: PointerEvent) => void>(() => {});
  onWindowMove.current = (e: PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const world = planePoint(e.clientX, e.clientY);
    if (!world) return;
    const st = useCircuitStore.getState();
    if (d.kind === 'move') {
      const cur = snapPoint(world);
      const dx = cur.x - d.startSnapped.x;
      const dy = cur.y - d.startSnapped.y;
      if (dx === 0 && dy === 0) return;
      const commit = !d.moved;
      d.moved = true;
      const moves: Array<{ id: string; x: number; y: number }> = [];
      for (const [id, orig] of d.orig) moves.push({ id, x: orig.x + dx, y: orig.y + dy });
      st.moveComponents(moves, commit);
    } else if (d.kind === 'pot') {
      const w = Math.max(0.01, Math.min(0.99, d.startWiper + (world.x - d.startX) / 60));
      st.updateComponentProp(d.compId, 'wiper', Number(w.toFixed(2)), false);
    }
  };

  const beginDrag = useCallback(
    (state: DragState) => {
      dragRef.current = state;
      setControlsEnabled(false);
      const move = (e: PointerEvent) => onWindowMove.current(e);
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        finishDrag();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    },
    [finishDrag, setControlsEnabled],
  );

  const onCompDown = useCallback(
    (e: ThreeEvent<PointerEvent>, comp: PlacedComponent) => {
      if (e.nativeEvent.button !== 0) return;
      const st = useCircuitStore.getState();
      if (st.tool !== 'select') return; // place / wire / probe tools fall through to the board plane
      e.stopPropagation();

      const sel = new Set(st.selectedCompIds);
      if (e.nativeEvent.shiftKey) {
        if (sel.has(comp.id)) sel.delete(comp.id);
        else sel.add(comp.id);
        st.selectItems(Array.from(sel), []);
      } else if (!sel.has(comp.id)) {
        sel.clear();
        sel.add(comp.id);
        st.selectItems([comp.id], []);
      }

      const world = planePoint(e.nativeEvent.clientX, e.nativeEvent.clientY) ?? toWorld(e.point);

      if (comp.type === 'pushbutton') {
        st.updateComponentProp(comp.id, 'pressed', true, false);
        beginDrag({ kind: 'push', compId: comp.id });
        return;
      }
      if (comp.type === 'potentiometer' && e.nativeEvent.altKey) {
        beginDrag({ kind: 'pot', compId: comp.id, startX: world.x, startWiper: Number(comp.props.wiper ?? 0.5) });
        return;
      }

      const orig = new Map<string, Point>();
      for (const id of sel) {
        const c = st.document.components.find((item) => item.id === id);
        if (c) orig.set(id, { x: c.x, y: c.y });
      }
      beginDrag({ kind: 'move', startSnapped: snapPoint(world), orig, moved: false, compId: comp.id });
    },
    [beginDrag, planePoint],
  );

  const pinWorld = useCallback(
    (comp: PlacedComponent, pinId: string): Point | null => {
      const st = useCircuitStore.getState();
      const p = getAllWorldPins(comp, st.document.customIcs).find((q) => q.pinId === pinId);
      return p ? { x: p.x, y: p.y } : null;
    },
    [],
  );

  const extendDraft = useCallback(
    (d: DraftWire, target: Point, terminal: boolean) => {
      const st = useCircuitStore.getState();
      const last = d.points[d.points.length - 1]!;
      const seg = routeOrthogonalWire(last, target, d.preferHorizontal, st.document.components, st.document.customIcs);
      const combined = simplifyPolyline([...d.points, ...seg.slice(1)]);
      if (terminal) {
        if (combined.length >= 2) st.addWire(combined);
        setDraft(null);
      } else {
        setDraft({ points: combined, preferHorizontal: !d.preferHorizontal });
      }
    },
    [],
  );

  const onPinDown = useCallback(
    (e: ThreeEvent<PointerEvent>, comp: PlacedComponent, pinId: string) => {
      if (e.nativeEvent.button !== 0) return;
      const st = useCircuitStore.getState();
      if (st.tool === 'place') return;
      e.stopPropagation();
      if (st.tool === 'probe') {
        st.attachProbe(st.activeProbeIndex, `${comp.id}:${pinId}`);
        return;
      }
      const pt = pinWorld(comp, pinId);
      if (!pt) return;
      if (draft) extendDraft(draft, pt, true);
      else setDraft({ points: [pt], preferHorizontal: true });
    },
    [draft, extendDraft, pinWorld],
  );

  const onWireDown = useCallback(
    (wireId: string, e: { stopPropagation: () => void; nativeEvent: PointerEvent }) => {
      const st = useCircuitStore.getState();
      if (st.tool === 'place') return;
      e.stopPropagation();
      if (st.tool === 'probe') {
        st.attachProbe(st.activeProbeIndex, `wire:${wireId}`);
        return;
      }
      if (draft || st.tool === 'wire') {
        const world = planePoint(e.nativeEvent.clientX, e.nativeEvent.clientY);
        if (!world) return;
        const snapped = snapPoint(world);
        if (draft) extendDraft(draft, snapped, true);
        else setDraft({ points: [snapped], preferHorizontal: true });
        return;
      }
      st.selectItems([], [wireId]);
    },
    [draft, extendDraft, planePoint],
  );

  const onPlaneDown = useCallback(
    (e: ThreeEvent<PointerEvent>) => {
      if (e.nativeEvent.button !== 0) return;
      const st = useCircuitStore.getState();
      const world = planePoint(e.nativeEvent.clientX, e.nativeEvent.clientY);
      if (!world) return;
      const snapped = snapPoint(world);
      if (st.tool === 'place' && st.placingType) {
        e.stopPropagation();
        st.addComponent(st.placingType, snapped.x, snapped.y, placeRot);
        return;
      }
      if (draft) {
        e.stopPropagation();
        extendDraft(draft, snapped, false);
        return;
      }
      if (st.tool === 'wire') {
        e.stopPropagation();
        setDraft({ points: [snapped], preferHorizontal: true });
      }
    },
    [draft, extendDraft, placeRot, planePoint],
  );

  const onPlaneClick = useCallback((e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 4) return;
    const st = useCircuitStore.getState();
    if (st.tool === 'select') st.selectItems([], []);
  }, []);

  const onPlaneContext = useCallback((e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 4) return;
    e.nativeEvent.preventDefault();
    const st = useCircuitStore.getState();
    if (draft) setDraft(null);
    else if (st.tool !== 'select') st.setTool('select');
  }, [draft]);

  const onPlaneMove = useCallback(
    (e: ThreeEvent<PointerEvent>) => {
      const st = useCircuitStore.getState();
      if (draft || st.tool === 'place') setCursor(snapPoint(toWorld(e.point)));
    },
    [draft],
  );

  const onCompHover = useCallback((id: string | null) => setHoverComp(id), []);
  const onPinHover = useCallback(
    (compId: string, pinId: string | null) => setHoverPin(pinId ? { compId, pinId } : null),
    [],
  );
  const onWireHover = useCallback((id: string | null) => setHoverWire(id), []);

  const actions = useMemo(
    () => ({
      setProp: (id: string, key: string, value: boolean | number) =>
        useCircuitStore.getState().updateComponentProp(id, key, value, false),
    }),
    [],
  );

  // ----- tooltip ---------------------------------------------------------------------------
  const tip = useMemo<HoverTarget | null>(() => {
    if (hoverPin) {
      const entry = entryById.get(hoverPin.compId);
      const pinIdx = entry?.def.pins.findIndex((p) => p.id === hoverPin.pinId) ?? -1;
      const pin = entry?.def.pins[pinIdx];
      if (!entry || !pin) return null;
      const wp = pinWorld(entry.comp, pin.id);
      if (!wp) return null;
      return {
        pos: [U(wp.x), 1.2, U(wp.y)],
        compute: () => {
          const sim = liveSimRef.current;
          const node = sim?.pinToNode[`${entry.comp.id}:${pin.id}`] ?? 0;
          const v = sim?.nodeVoltages[node] ?? 0;
          const i = sim?.componentTelemetry[entry.comp.id]?.pinCurrents[pinIdx] ?? 0;
          return `${entry.comp.label}.${pin.label}  ${v.toFixed(3)} V  ${formatEngineering(i, 'A')}`;
        },
      };
    }
    if (hoverComp) {
      const entry = entryById.get(hoverComp);
      if (!entry) return null;
      return {
        pos: [U(entry.comp.x), 2.6, U(entry.comp.y)],
        compute: () => {
          const t = liveSimRef.current?.componentTelemetry[entry.comp.id];
          const extra = t?.burnedOut ? '  ⚠ FAILED' : '';
          return `${entry.comp.label} · ${entry.def.name}  P=${formatEngineering(t?.powerWatts ?? 0, 'W')}${extra}`;
        },
      };
    }
    if (hoverWire) {
      const w = doc.wires.find((q) => q.id === hoverWire);
      const idx = doc.wires.findIndex((q) => q.id === hoverWire);
      if (!w) return null;
      const mid = w.points[Math.floor(w.points.length / 2)] ?? w.points[0]!;
      return {
        pos: [U(mid.x), 0.9, U(mid.y)],
        compute: () => {
          const sim = liveSimRef.current;
          const node = sim?.wireToNode[w.id] ?? 0;
          const v = sim?.nodeVoltages[node] ?? 0;
          const i = sim?.wireCurrents[idx] ?? 0;
          return `NET #${node}  ${v.toFixed(3)} V  ${formatEngineering(i, 'A')}`;
        },
      };
    }
    return null;
  }, [hoverPin, hoverComp, hoverWire, entryById, doc.wires, pinWorld]);

  // ----- test/debug stats ------------------------------------------------------------------
  const frameCount = useRef(0);
  useFrame(() => {
    if (++frameCount.current % 20 !== 1) return;
    if (!import.meta.env.DEV && !new URLSearchParams(window.location.search).has('e2e')) return;
    const kinds: Record<string, string> = {};
    for (const e of entries) kinds[e.comp.id] = resolveModelKind(e.comp, e.def);
    (window as unknown as { __ELECLYRA_3D__?: unknown }).__ELECLYRA_3D__ = {
      // only "ready" once the initial camera fit has been applied, so projected coordinates are stable
      ready: fittedRef.current,
      components: entries.length,
      wires: doc.wires.length,
      kinds,
      cameraPosition: camera.position.toArray(),
      tool,
      /** Aims the orbit camera at a schematic world point from `dist` scene units away (dev/e2e only). */
      lookAt: (wx: number, wy: number, dist = 14, elevation = 0.7) => {
        const c = controlsRef.current;
        const target = new THREE.Vector3(U(wx), 0, U(wy));
        camera.position.set(target.x, dist * elevation, target.z + dist * Math.sqrt(1 - elevation * elevation));
        if (c) {
          c.target.copy(target);
          c.update();
        } else camera.lookAt(target);
      },
      /** Inverse of `project`: the schematic world point under a client pixel (on the board plane). */
      unproject: (clientX: number, clientY: number) => planePoint(clientX, clientY),
      /** Projects a schematic world point (at `height` scene units above the board) to client pixels. */
      project: (wx: number, wy: number, height = 0.4) => {
        const v = new THREE.Vector3(U(wx), height, U(wy)).project(camera);
        const rect = gl.domElement.getBoundingClientRect();
        return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
      },
    };
  });

  const placeDef = tool === 'place' && placingType ? COMPONENT_CATALOG[placingType] : null;
  const ghost = placeDef ? selectionBox(placeDef) : null;

  const draftPts = useMemo<V3[]>(() => {
    if (!draft) return [];
    const pts = draft.points.map((p): V3 => [U(p.x), 0.3, U(p.y)]);
    if (cursor) {
      const last = draft.points[draft.points.length - 1]!;
      const st = useCircuitStore.getState();
      const seg = routeOrthogonalWire(last, cursor, draft.preferHorizontal, st.document.components, st.document.customIcs);
      for (const p of seg.slice(1)) pts.push([U(p.x), 0.3, U(p.y)]);
    }
    return pts;
  }, [draft, cursor]);

  return (
    <PartActionsContext.Provider value={actions}>
      <color attach="background" args={[SCENE_BG]} />
      <fog attach="fog" args={[SCENE_BG, boardSize * 2.2, boardSize * 6]} />
      <StudioLights rect={rect} />
      <Board rect={rect} />

      {/* Invisible interaction plane (place / wire / deselect) */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[boardCx, 0, boardCz]}
        onPointerDown={onPlaneDown}
        onPointerMove={onPlaneMove}
        onClick={onPlaneClick}
        onContextMenu={onPlaneContext}
        visible={false}
      >
        <planeGeometry args={[boardSize * 3, boardSize * 3]} />
        <meshBasicMaterial />
      </mesh>

      {entries.map((entry) => (
        <Component3D
          key={entry.comp.id}
          entry={entry}
          selected={selectedSet.has(entry.comp.id)}
          hovered={hoverComp === entry.comp.id}
          pinHover={hoverPin && hoverPin.compId === entry.comp.id ? hoverPin.pinId : null}
          onDown={onCompDown}
          onHover={onCompHover}
          onPinDown={onPinDown}
          onPinHover={onPinHover}
        />
      ))}

      <WireLayer
        wires={doc.wires}
        selectedWireIds={selectedWireIds}
        hoveredWireId={hoverWire}
        onWireDown={onWireDown}
        onWireHover={onWireHover}
      />
      <CurrentBeads wires={doc.wires} />
      <Junctions />

      {draft && draftPts.length >= 2 && <Line points={draftPts} color="#facc15" lineWidth={3} dashed dashSize={0.3} gapSize={0.15} />}

      {ghost && cursor && (
        <group position={[U(cursor.x), 0, U(cursor.y)]} rotation={[0, (-placeRot * Math.PI) / 180, 0]}>
          <mesh position={[ghost.cx, 0.6, ghost.cz]} raycast={() => null}>
            <boxGeometry args={[ghost.hx * 2, 1.2, ghost.hz * 2]} />
            <meshBasicMaterial color="#22d3ee" transparent opacity={0.28} depthWrite={false} />
          </mesh>
        </group>
      )}

      <HoverTip target={tip} />

      <OrbitControls
        ref={controlsRef as never}
        makeDefault
        enableDamping
        dampingFactor={0.12}
        maxPolarAngle={Math.PI / 2 - 0.02}
        minDistance={3}
        maxDistance={boardSize * 4}
        zoomToCursor
      />
    </PartActionsContext.Provider>
  );
});

// ---------------------------------------------------------------------------------------------
// Public component
// ---------------------------------------------------------------------------------------------

/** Legend end label: the voltage that the colour ramp's red end currently stands for. */
function MaxRailLabel() {
  const [vmax, setVmax] = useState(() => getVmax(liveSimRef.current));
  useEffect(() => {
    const id = window.setInterval(() => setVmax(getVmax(liveSimRef.current)), 400);
    return () => window.clearInterval(id);
  }, []);
  const text = vmax >= 100 ? vmax.toFixed(0) : vmax >= 10 ? vmax.toFixed(1) : vmax.toFixed(2);
  return <span title="Wires turn red at the highest voltage in the circuit">{text} V (max rail)</span>;
}

export const View3D = forwardRef<View3DHandle>(function View3D(_props, ref) {
  const sceneRef = useRef<SceneHandle>(null);
  const tool = useCircuitStore((s) => s.tool);
  const placingType = useCircuitStore((s) => s.placingType);

  useImperativeHandle(ref, () => ({
    fitToScreen: () => sceneRef.current?.fitToScreen(),
    zoomIn: () => sceneRef.current?.zoomIn(),
    zoomOut: () => sceneRef.current?.zoomOut(),
    rotatePlacement: () => sceneRef.current?.rotatePlacement(),
  }));

  return (
    <div className="absolute inset-0 z-0 overflow-hidden bg-[#05080f]" data-testid="view3d-root">
      <Canvas
        shadows="percentage"
        dpr={[1, 2]}
        camera={{ position: [0, 24, 18], fov: 45, near: 0.4, far: 1000 }}
        gl={{
          antialias: true,
          preserveDrawingBuffer: true,
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.05,
        }}
        aria-label="3D Circuit Viewport"
      >
        <Scene ref={sceneRef} />
      </Canvas>

      {/* View presets */}
      <div className="pointer-events-none absolute top-16 left-1/2 z-20 flex -translate-x-1/2 flex-col items-center gap-1.5">
        <div className="glass-panel pointer-events-auto flex items-center gap-1 rounded-full border border-cyan-500/30 px-1.5 py-1 text-[11px] shadow-lg">
          <span className="px-2 font-bold tracking-wider text-cyan-300">3D</span>
          {(
            [
              ['iso', 'Isometric'],
              ['top', 'Top'],
              ['front', 'Front'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => sceneRef.current?.setPreset(k)}
              className="rounded-full px-2.5 py-0.5 font-medium text-slate-200 hover:bg-cyan-500/20 hover:text-cyan-200"
            >
              {label}
            </button>
          ))}
        </div>
        {(tool === 'place' || tool === 'wire' || tool === 'probe') && (
          <div className="rounded-full border border-cyan-400/40 bg-slate-950/90 px-3.5 py-1 text-[11px] font-medium text-cyan-200 shadow-lg">
            {tool === 'place' && placingType
              ? `Click the board to place ${placingType.toUpperCase()} · R rotates · Right-click or Esc to finish`
              : tool === 'probe'
                ? 'Click any pin or wire to attach the Oscilloscope probe'
                : 'Click a pin to start wiring, click empty board to add corners, click another pin to finish · Esc cancels'}
          </div>
        )}
      </div>

      {/* Voltage legend */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-20 hidden items-center gap-2 rounded-lg border border-slate-700/60 bg-slate-950/80 px-2.5 py-1.5 text-[10px] text-slate-300 lg:flex">
        <span>0 V</span>
        <div className="h-2 w-28 rounded-full bg-gradient-to-r from-[#3359bf] via-[#1acdd9] via-60% via-[#f2cc33] to-[#f24033]" />
        <MaxRailLabel />
        <span className="ml-2 text-slate-500">Orbit: drag · Pan: right-drag · Zoom: wheel</span>
      </div>
    </div>
  );
});

export default View3D;
