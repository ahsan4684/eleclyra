/** Full-screen 2D board editor: place, solder, wire, power up and probe real packages. */
import { type ChangeEvent, type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState, type WheelEvent } from 'react';
import { getComponentDef } from '../engine/catalog.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import type { PlacedComponent, PropValue } from '../engine/types.ts';
import { useCircuitStore } from '../store/circuitStore.ts';
import { BoardArt, BridgeArt, PartArt, pinState, TraceArt, WireArt } from './BenchArt.tsx';
import { useBenchStore } from './benchStore.ts';
import { BOARD_LABELS, boardRect } from './boards.ts';
import { type BenchMeter, compileBench, endpointNet, METER_ID, type MeterMode } from './compile.ts';
import { listFootprintsFor, parseFootprint, placedRects } from './footprints.ts';
import { buildLibrary, type LibraryEntry } from './library.ts';
import * as model from './model.ts';
import { packageBenchAsIc } from './packageIc.ts';
import { MAX_BENCH_BYTES, parseBench, serializeBench } from './serialize.ts';
import { type BenchDoc, type BoardKind, pinKeyOf } from './types.ts';
import type { Rotation, Vec } from './units.ts';
import { nextRotation } from './units.ts';
import { useBenchSim } from './useBenchSim.ts';

/** Below 1024px a side panel floats over the bench (bottom sheet on phones) */
const DRAWER = 'max-lg:absolute max-lg:inset-y-0 max-lg:z-10 max-md:inset-x-0 max-md:top-auto max-md:h-3/5 max-md:w-full';

type Tool = 'select' | 'place' | 'solder' | 'desolder' | 'jumper' | 'trace' | 'cut' | 'delete' | 'probe';

const TOOLS: Array<{ id: Tool; label: string; hint: string }> = [
  { id: 'select', label: 'Select / Move', hint: 'Click a part (Shift adds). Drag to move, drag empty space to pan. R rotates.' },
  { id: 'place', label: 'Place', hint: 'Pick a part on the left, then click the board. R rotates.' },
  { id: 'solder', label: 'Solder', hint: 'Click a pin to solder it (Shift = bad cold joint). Click two neighbouring pads to bridge them.' },
  { id: 'desolder', label: 'Desolder', hint: 'Click a joint or a solder bridge to remove it.' },
  { id: 'jumper', label: 'Jumper', hint: 'Click two pads or part leads to run a wire.' },
  { id: 'trace', label: 'PCB trace', hint: 'Bare PCB: click two pads. Clicking empty copper adds a pad.' },
  { id: 'cut', label: 'Cut track', hint: 'Stripboard: click a hole to cut (or restore) the strip there.' },
  { id: 'delete', label: 'Delete', hint: 'Click a wire, trace, bridge or part.' },
  { id: 'probe', label: 'DMM probes', hint: 'Click the red probe point, then the black one.' },
];

const METER_MODES: Array<[MeterMode, string]> = [
  ['dcv', 'DC volts'],
  ['acv', 'AC volts'],
  ['dca', 'DC amps (in series)'],
  ['ohms', 'Ohms'],
  ['continuity', 'Continuity'],
  ['diode', 'Diode test'],
];

const ADAPTERS = ['SOIC-8', 'SOIC-14', 'SOIC-16', 'MSOP-8', 'TSSOP-14', 'TSSOP-20', 'SSOP-28', 'QFN-16', 'QFN-32', 'SOT-23', 'SOT-23-5', 'SOT-23-6'];

const BTN = 'rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200 hover:border-cyan-400/60 disabled:opacity-40';
const FIELD = 'w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-xs text-slate-100';

function eng(v: number, unit: string): string {
  const a = Math.abs(v);
  if (!Number.isFinite(v)) return '-';
  if (a < 1e-9) return `0 ${unit}`;
  if (a < 1e-3) return `${(v * 1e6).toFixed(2)} µ${unit}`;
  if (a < 1) return `${(v * 1e3).toFixed(2)} m${unit}`;
  return `${v.toFixed(3)} ${unit}`;
}

function segmentDistance(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

function endpointPos(doc: BenchDoc, ep: string): Vec | null {
  const pin = model.parsePinEndpoint(ep);
  if (!pin) return model.getPad(doc, ep);
  const part = doc.parts.find((p) => p.id === pin.partId);
  return part ? model.partPinWorld(part, pin.pin) : null;
}

function endpointName(doc: BenchDoc, ep: string): string {
  const pin = model.parsePinEndpoint(ep);
  if (pin) return `${doc.parts.find((p) => p.id === pin.partId)?.label ?? '?'} pin ${pin.pin + 1}`;
  const pad = model.getPad(doc, ep);
  return pad ? `${model.boardOf(doc, pad.boardId)?.name ?? ''} ${pad.label}` : '?';
}

export default function Workbench() {
  const { doc, past, future, message, apply, say, undo, redo, setOpen, replace, clear } = useBenchStore();
  const icLibrary = useCircuitStore((s) => s.customIcLibrary);
  const docIcs = useCircuitStore((s) => s.document.customIcs);
  const customIcs = useMemo<Record<string, CustomIcDefinition>>(
    () => ({ ...(docIcs ?? {}), ...Object.fromEntries(icLibrary.map((ic) => [ic.id, ic])) }),
    [icLibrary, docIcs],
  );
  const library = useMemo(() => buildLibrary(customIcs), [customIcs]);

  const [drawer, setDrawer] = useState<'parts' | 'meter' | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [search, setSearch] = useState('');
  const [entry, setEntry] = useState<LibraryEntry | null>(null);
  const [footprintId, setFootprintId] = useState('');
  const [rotation, setRotation] = useState<Rotation>(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [meter, setMeter] = useState<BenchMeter>({ red: null, black: null, mode: 'dcv' });
  const [running, setRunning] = useState(true);
  const [boardKind, setBoardKind] = useState<BoardKind>('stripboard');
  const [adapterFor, setAdapterFor] = useState('SOIC-8');
  const [icName, setIcName] = useState('My Bench IC');
  const [packedIc, setPackedIc] = useState<string | null>(null);
  const [view, setView] = useState({ tx: 80, ty: 80, s: 0.12 });
  const [cursor, setCursor] = useState<Vec | null>(null);
  const [screen, setScreen] = useState<Vec>({ x: 0, y: 0 });
  const [drag, setDrag] = useState<{ kind: 'pan'; at: Vec } | { kind: 'move'; id: string; from: Vec; to: Vec } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const compiled = useMemo(() => compileBench(doc, customIcs, { meter }), [doc, customIcs, meter]);
  const sim = useBenchSim(compiled, customIcs, running);
  const joints = useMemo(() => new Map(doc.joints.map((j) => [pinKeyOf(j.partId, j.pin), j.quality])), [doc.joints]);

  const fit = (target: BenchDoc = useBenchStore.getState().doc) => {
    const el = svgRef.current;
    if (!el || target.boards.length === 0) return;
    const rects = [...target.boards.map(boardRect), ...target.parts.flatMap((p) => model.partBounds(p) ?? [])];
    const x0 = Math.min(...rects.map((r) => r.x0));
    const y0 = Math.min(...rects.map((r) => r.y0)) - 250;
    const x1 = Math.max(...rects.map((r) => r.x1));
    const y1 = Math.max(...rects.map((r) => r.y1));
    const { width, height } = el.getBoundingClientRect();
    const s = Math.min((width - 40) / (x1 - x0), (height - 40) / (y1 - y0), 0.6);
    setView({ s, tx: (width - (x1 - x0) * s) / 2 - x0 * s, ty: (height - (y1 - y0) * s) / 2 - y0 * s });
  };
  useEffect(() => fit(), []);

  const choose = (next: Tool) => {
    setTool(next);
    setPending(null);
    say('');
  };

  const removeSelected = () => {
    for (const id of selected) apply(model.removePart(useBenchStore.getState().doc, id));
    setSelected([]);
  };
  const rotate = () => {
    if (tool === 'place') setRotation(nextRotation(rotation));
    else for (const id of selected) apply(model.rotatePart(useBenchStore.getState().doc, id));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return;
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.ctrlKey || e.metaKey) && key === 'y') {
        e.preventDefault();
        redo();
      } else if (key === 'r') rotate();
      else if (key === 'delete' || key === 'backspace') {
        e.preventDefault();
        removeSelected();
      } else if (key === 'escape') {
        setPending(null);
        setTool('select');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const toWorld = (clientX: number, clientY: number): Vec => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: (clientX - r.left - view.tx) / view.s, y: (clientY - r.top - view.ty) / view.s };
  };
  const tolerance = Math.max(40, Math.min(130, 9 / view.s));

  /** What a jumper / probe attaches to at this point: a pad, otherwise a hanging lead. */
  const endpointAt = (p: Vec): string | null => {
    const pad = model.findPadAtPoint(doc, p.x, p.y, tolerance);
    if (pad) return pad.key;
    const pin = model.findPinAtPoint(doc, p.x, p.y, tolerance);
    return pin ? `@${pin.part.id}.${pin.pin}` : null;
  };

  const linkAt = (p: Vec) => {
    for (const w of [...doc.wires, ...doc.traces]) {
      const a = endpointPos(doc, w.a);
      const b = endpointPos(doc, w.b);
      if (a && b && segmentDistance(p, a, b) < tolerance) return w.id;
    }
    return null;
  };
  const bridgeAt = (p: Vec) =>
    doc.bridges.find((br) => {
      const a = model.getPad(doc, br.a);
      const b = model.getPad(doc, br.b);
      return a && b && segmentDistance(p, a, b) < tolerance;
    })?.id;

  const click = (p: Vec, shift: boolean) => {
    const pin = model.findPinAtPoint(doc, p.x, p.y, tolerance);
    const pad = model.findPadAtPoint(doc, p.x, p.y, tolerance);
    switch (tool) {
      case 'place': {
        if (!entry) return say('Pick a part from the library first');
        const result = model.placePart(doc, { type: entry.type, props: entry.props, footprintId }, p, rotation);
        if (apply(result) && result.ok) {
          setSelected([]);
          const part = result.doc.parts.find((q) => q.id === result.id);
          if (part && Array.from({ length: parseFootprint(footprintId)!.pinCount }, (_, i) => model.padUnderPin(result.doc, part, i)).some((x) => !x)) {
            say(parseFootprint(footprintId)!.smd ? 'Not on copper: SMD parts need an SMD adapter or a bare PCB' : 'Some pins are not over a hole');
          }
        }
        return;
      }
      case 'solder': {
        const key = pin ? pinKeyOf(pin.part.id, pin.pin) : '';
        if (pin && pending === null && joints.get(key) !== (shift ? 'cold' : 'good')) {
          apply(model.addJoint(doc, pin.part.id, pin.pin, shift ? 'cold' : 'good'));
          return;
        }
        if (!pad) return say('Click a pin or a pad');
        if (pending === null) {
          setPending(pad.key);
          say('Now click a neighbouring pad to bridge to (Esc cancels)');
        } else {
          apply(model.addBridge(doc, pending, pad.key));
          setPending(null);
        }
        return;
      }
      case 'desolder': {
        if (pin && joints.has(pinKeyOf(pin.part.id, pin.pin))) apply(model.removeJoint(doc, pin.part.id, pin.pin));
        else {
          const id = bridgeAt(p);
          if (id) apply(model.removeBridge(doc, id));
          else say('No solder there');
        }
        return;
      }
      case 'jumper':
      case 'trace': {
        let ep = endpointAt(p);
        if (tool === 'trace' && !pad) {
          const board = doc.boards.find((b) => b.kind === 'pcb' && model.inPcb({ ...doc, boards: [b] }, p.x, p.y));
          if (!board) return say('Traces are drawn on a bare PCB (add one at the top)');
          apply(model.addExtraPad(doc, board.id, p));
          return;
        }
        if (tool === 'trace') ep = pad!.key;
        if (!ep) return say('Click a pad or a part lead');
        if (pending === null) setPending(ep);
        else {
          apply(tool === 'jumper' ? model.addWire(doc, pending, ep) : model.addTrace(doc, pending, ep));
          setPending(null);
        }
        return;
      }
      case 'cut':
        if (pad) apply(model.toggleCut(doc, pad.key));
        return;
      case 'delete': {
        const link = linkAt(p);
        const bridge = bridgeAt(p);
        const part = model.findPartAtPoint(doc, p.x, p.y);
        if (part && pin) apply(model.removePart(doc, part.id));
        else if (link) apply(doc.wires.some((w) => w.id === link) ? model.removeWire(doc, link) : model.removeTrace(doc, link));
        else if (bridge) apply(model.removeBridge(doc, bridge));
        else if (part) apply(model.removePart(doc, part.id));
        setSelected((ids) => ids.filter((id) => useBenchStore.getState().doc.parts.some((q) => q.id === id)));
        return;
      }
      case 'probe': {
        const ep = endpointAt(p);
        if (!ep) return say('Touch a pad or a part lead');
        setMeter((m) => (m.red === null || m.black !== null ? { ...m, red: ep, black: null } : { ...m, black: ep }));
        return;
      }
      case 'select':
        return;
    }
  };

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    const p = toWorld(e.clientX, e.clientY);
    if (e.button === 1 || e.button === 2) {
      setDrag({ kind: 'pan', at: { x: e.clientX, y: e.clientY } });
    } else if (tool === 'select') {
      const part = model.findPartAtPoint(doc, p.x, p.y);
      if (part) {
        setSelected((ids) =>
          e.shiftKey ? (ids.includes(part.id) ? ids.filter((i) => i !== part.id) : [...ids, part.id]) : [part.id],
        );
        setDrag({ kind: 'move', id: part.id, from: p, to: p });
      } else {
        if (!e.shiftKey) setSelected([]);
        setDrag({ kind: 'pan', at: { x: e.clientX, y: e.clientY } });
      }
    } else {
      click(p, e.shiftKey);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const p = toWorld(e.clientX, e.clientY);
    const r = e.currentTarget.getBoundingClientRect();
    setCursor(p);
    setScreen({ x: e.clientX - r.left, y: e.clientY - r.top });
    if (drag?.kind === 'pan') {
      setView((v) => ({ ...v, tx: v.tx + e.clientX - drag.at.x, ty: v.ty + e.clientY - drag.at.y }));
      setDrag({ kind: 'pan', at: { x: e.clientX, y: e.clientY } });
    } else if (drag?.kind === 'move') setDrag({ ...drag, to: p });
  };
  const onPointerUp = () => {
    if (drag?.kind === 'move' && Math.hypot(drag.to.x - drag.from.x, drag.to.y - drag.from.y) > 100) {
      const part = doc.parts.find((q) => q.id === drag.id);
      if (part) apply(model.movePart(doc, part.id, { x: part.x + drag.to.x - drag.from.x, y: part.y + drag.to.y - drag.from.y }));
    }
    setDrag(null);
  };
  const onWheel = (e: WheelEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    setView((v) => {
      const s = Math.max(0.02, Math.min(3, v.s * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
      return { s, tx: mx - ((mx - v.tx) * s) / v.s, ty: my - ((my - v.ty) * s) / v.s };
    });
  };

  // ------------------------------------------------------------------ readouts
  const netVoltage = (net: number | undefined): number | null => {
    const key = net === undefined ? undefined : compiled.nets[net]?.[0];
    const node = key ? sim?.data.pinToNode[key] : undefined;
    return node === undefined ? null : (sim!.voltages[node] ?? 0);
  };
  const hover = (() => {
    if (!cursor || drag) return null;
    const pin = model.findPinAtPoint(doc, cursor.x, cursor.y, tolerance);
    if (pin) {
      const key = pinKeyOf(pin.part.id, pin.pin);
      const ref = compiled.pinRefs.get(key);
      const state = pinState(doc, joints, pin.part, pin.pin);
      const v = netVoltage(compiled.leadNet.get(key));
      const i = ref ? sim?.data.componentTelemetry[ref.compId]?.pinCurrents[ref.index] : undefined;
      return [
        `${pin.part.label} pin ${pin.pin + 1}${ref ? ` (${ref.pinId})` : ' (not used)'}`,
        state === 'open' ? 'NOT SOLDERED' : state === 'air' ? 'NOT ON A PAD' : state === 'cold' ? 'cold joint' : state,
        `V = ${v === null ? '-' : eng(v, 'V')}`,
        `I = ${i === undefined ? '-' : eng(i, 'A')}`,
      ];
    }
    const pad = model.findPadAtPoint(doc, cursor.x, cursor.y, tolerance);
    if (!pad) return null;
    const v = netVoltage(endpointNet(doc, compiled, pad.key));
    return [endpointName(doc, pad.key), v === null ? 'nothing connected' : `V = ${eng(v, 'V')}`];
  })();

  const reading = sim?.data.componentTelemetry[METER_ID]?.dmm;
  const filtered = useMemo(
    () => library.filter((l) => `${l.name} ${l.group} ${l.footprintId}`.toLowerCase().includes(search.toLowerCase())),
    [library, search],
  );
  const ghost = tool === 'place' && entry && cursor ? model.snapPlacement(doc, footprintId, cursor) : null;
  const ghostBad = ghost ? Boolean(model.findCollision(doc, { footprintId, x: ghost.x, y: ghost.y, rotation })) : false;
  const part = selected.length === 1 ? doc.parts.find((p) => p.id === selected[0]) : undefined;
  const partComp: PlacedComponent | undefined = part && { id: part.id, type: part.type, label: part.label, x: 0, y: 0, rotation: 0, props: part.props };
  const partDef = partComp && getComponentDef(partComp, customIcs);
  const setProp = (key: string, value: PropValue) => part && apply(model.updatePart(doc, part.id, { props: { [key]: value } }, customIcs));

  // ------------------------------------------------------------------ layers
  // Built only when their inputs change: the pointer readout re-renders the editor on every mouse move.
  const traceEls = useMemo(
    () =>
      doc.traces.map((t) => {
        const a = endpointPos(doc, t.a);
        const b = endpointPos(doc, t.b);
        return a && b ? <TraceArt key={t.id} points={[a, ...t.via, b]} /> : null;
      }),
    [doc],
  );
  const linkEls = useMemo(
    () => (
      <>
        {doc.bridges.map((br) => {
          const a = model.getPad(doc, br.a);
          const b = model.getPad(doc, br.b);
          return a && b ? <BridgeArt key={br.id} a={a} b={b} width={Math.min(a.w, b.w) * 0.8} /> : null;
        })}
        {doc.wires.map((w) => {
          const a = endpointPos(doc, w.a);
          const b = endpointPos(doc, w.b);
          return a && b ? <WireArt key={w.id} a={a} b={b} color={w.color} /> : null;
        })}
      </>
    ),
    [doc],
  );
  // `choose` only calls state setters, so the copy captured here never goes stale
  const libraryEls = useMemo(
    () =>
      filtered.map((l) => (
        <li key={l.key}>
          <button
            type="button"
            className={`flex w-full justify-between gap-1 rounded px-1.5 py-0.5 text-left text-xs hover:bg-slate-800 ${entry?.key === l.key ? 'bg-cyan-500/20' : ''}`}
            onClick={() => {
              setEntry(l);
              setFootprintId(l.footprintId);
              choose('place');
              setDrawer(null);
            }}
          >
            <span className="truncate">{l.name}</span>
            <span className="shrink-0 text-slate-500">{l.footprintId}</span>
          </button>
        </li>
      )),
    [filtered, entry?.key],
  );

  // ------------------------------------------------------------------ file actions
  const save = () => {
    const url = URL.createObjectURL(new Blob([serializeBench(doc)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${doc.name.replace(/[^\w-]+/g, '_') || 'bench'}.bench.json`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const load = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_BENCH_BYTES) return say('File is too large');
    const result = parseBench(await file.text());
    if ('error' in result) return say(result.error);
    replace(result.doc);
    setSelected([]);
    setMeter((m) => ({ ...m, red: null, black: null }));
    fit(result.doc);
  };
  const addNewBoard = () => {
    const result = model.addBoard(doc, { kind: boardKind, adapterFor });
    if (apply(result) && result.ok) requestAnimationFrame(() => fit());
  };
  const packageIc = () => {
    const result = packageBenchAsIc(doc, selected.length > 0 ? selected : doc.parts.map((p) => p.id), icName, customIcs);
    if ('error' in result) return say(result.error);
    useCircuitStore.getState().registerCustomIc(result.ic);
    setPackedIc(result.ic.id);
    say(`Saved "${result.ic.name}" (${result.ic.pins.length} pins) to your Custom IC library`);
  };
  const placePacked = () => {
    useCircuitStore.getState().setTool('place', 'custom_ic', packedIc);
    setOpen(false);
  };

  return (
    <div role="dialog" aria-modal="true" aria-label="Workbench" data-testid="workbench" className="fixed inset-0 z-[60] flex flex-col bg-slate-950 text-slate-100">
      <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800 px-2 py-1.5 max-lg:flex-nowrap max-lg:overflow-x-auto max-lg:whitespace-nowrap max-lg:[&>*]:shrink-0">
        {(["parts", "meter"] as const).map((d) => (
          <button key={d} type="button" aria-pressed={drawer === d} className={`${BTN} lg:hidden`} onClick={() => setDrawer(drawer === d ? null : d)}>
            {d === "parts" ? "Tools & parts" : "Meter & checks"}
          </button>
        ))}
        <strong className="mr-1 text-sm text-cyan-300">Workbench</strong>
        <select aria-label="Board type" className={`${FIELD} !w-36`} value={boardKind} onChange={(e) => setBoardKind(e.target.value as BoardKind)}>
          {Object.entries(BOARD_LABELS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        {boardKind === 'adapter' && (
          <select aria-label="Adapter package" className={`${FIELD} !w-24`} value={adapterFor} onChange={(e) => setAdapterFor(e.target.value)}>
            {ADAPTERS.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        )}
        <button type="button" className={BTN} onClick={addNewBoard}>
          Add board
        </button>
        <button type="button" className={BTN} onClick={undo} disabled={past.length === 0}>
          Undo
        </button>
        <button type="button" className={BTN} onClick={redo} disabled={future.length === 0}>
          Redo
        </button>
        <button type="button" className={BTN} onClick={() => apply(model.solderAll(doc, selected.length > 0 ? selected : undefined))}>
          {selected.length > 0 ? 'Solder selected' : 'Solder all'}
        </button>
        <button type="button" className={BTN} onClick={rotate}>
          Rotate
        </button>
        <button type="button" className={BTN} onClick={() => fit()}>
          Fit
        </button>
        <button type="button" className={BTN} onClick={() => setRunning(!running)}>
          {running ? 'Pause sim' : 'Run sim'}
        </button>
        <button type="button" className={BTN} onClick={save}>
          Save
        </button>
        <button type="button" className={BTN} onClick={() => fileRef.current?.click()}>
          Load
        </button>
        <input ref={fileRef} type="file" accept=".json,application/json" aria-label="Load bench file" className="hidden" onChange={load} />
        <button
          type="button"
          className={BTN}
          onClick={() => {
            clear();
            setSelected([]);
            setMeter((m) => ({ ...m, red: null, black: null }));
          }}
        >
          New
        </button>
        <input aria-label="Custom IC name" className={`${FIELD} !w-32`} value={icName} maxLength={40} onChange={(e) => setIcName(e.target.value)} />
        <button type="button" className={BTN} onClick={packageIc} title="Selected parts (or all) become a Custom IC">
          Package as Custom IC
        </button>
        {packedIc && (
          <button type="button" className={BTN} onClick={placePacked}>
            Place on schematic
          </button>
        )}
        <button type="button" className={`${BTN} ml-auto max-lg:sticky max-lg:right-0 max-lg:!bg-slate-900`} onClick={() => setOpen(false)}>
          Close
        </button>
      </div>

      <div className="relative flex min-h-0 flex-1">
        <aside className={`flex w-56 flex-col gap-1.5 border-r border-slate-800 bg-slate-950 p-2 ${DRAWER} max-lg:left-0 ${drawer === "parts" ? "" : "max-lg:hidden"}`}>
          <div className="grid grid-cols-2 gap-1">
            {TOOLS.map((t) => (
              <button key={t.id} type="button" aria-pressed={tool === t.id} title={t.hint} className={`${BTN} ${tool === t.id ? '!border-cyan-400 !bg-cyan-500/25' : ''}`} onClick={() => choose(t.id)}>
                {t.label}
              </button>
            ))}
          </div>
          <input aria-label="Search parts" placeholder={`Search ${library.length} parts`} className={FIELD} value={search} onChange={(e) => setSearch(e.target.value)} />
          {entry && (
            <select
              aria-label="Package"
              className={FIELD}
              value={footprintId}
              onChange={(e) => setFootprintId(e.target.value)}
            >
              {[...new Set([entry.footprintId, ...listFootprintsFor(entry.pinCount)])].map((f) => (
                <option key={f} value={f}>
                  {parseFootprint(f)?.name ?? f}
                </option>
              ))}
            </select>
          )}
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {libraryEls}
          </ul>
        </aside>

        <main className="relative min-w-0 flex-1">
          <svg
            ref={svgRef}
            data-testid="bench-canvas"
            className="h-full w-full touch-none select-none bg-slate-900"
            style={{ cursor: tool === 'select' ? 'default' : 'crosshair' }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={() => setCursor(null)}
            onContextMenu={(e) => e.preventDefault()}
            onWheel={onWheel}
          >
            <g transform={`translate(${view.tx} ${view.ty}) scale(${view.s})`}>
              {doc.boards.map((b) => (
                <BoardArt key={b.id} board={b} />
              ))}
              {traceEls}
              {doc.parts.map((p) => {
                const tel = sim?.data.componentTelemetry[p.id];
                const moving = drag?.kind === 'move' && drag.id === p.id;
                return (
                  <g key={p.id} transform={moving ? `translate(${drag.to.x - drag.from.x} ${drag.to.y - drag.from.y})` : undefined}>
                    <PartArt doc={doc} joints={joints} part={p} selected={selected.includes(p.id)} glow={tel?.brightness ?? 0} burned={tel?.burnedOut ?? false} tel={tel} running={running} />
                  </g>
                );
              })}
              {linkEls}
              {([['red', meter.red, '#ef4444'], ['black', meter.black, '#020617'], ['pending', pending, '#22d3ee']] as const).map(([name, ep, color]) => {
                const p = ep ? endpointPos(doc, ep) : null;
                return p ? <circle key={name} cx={p.x} cy={p.y} r={110} fill="none" stroke={color} strokeWidth={50} /> : null;
              })}
              {ghost &&
                (() => {
                  const fp = parseFootprint(footprintId);
                  if (!fp) return null;
                  const r = placedRects(fp, ghost.x, ghost.y, rotation);
                  return (
                    <g opacity={0.55} pointerEvents="none">
                      {[r.body, ...r.pads].map((q, i) => (
                        <rect key={i} x={q.x0} y={q.y0} width={q.x1 - q.x0} height={q.y1 - q.y0} fill={ghostBad ? '#ef4444' : '#22d3ee'} />
                      ))}
                    </g>
                  );
                })()}
            </g>
          </svg>
          {hover && (
            <div data-testid="bench-hover" className="pointer-events-none absolute rounded border border-slate-600 bg-slate-950/95 px-2 py-1 text-xs" style={{ left: screen.x + 14, top: screen.y + 14 }}>
              {hover.map((line) => (
                <div key={line}>{line}</div>
              ))}
            </div>
          )}
          <div role="status" className="pointer-events-none absolute bottom-0 left-0 right-0 bg-slate-950/85 px-2 py-1 text-xs text-slate-300">
            {message || TOOLS.find((t) => t.id === tool)!.hint}
          </div>
        </main>

        <aside className={`flex w-60 flex-col gap-2 overflow-y-auto border-l border-slate-800 bg-slate-950 p-2 text-xs ${DRAWER} max-lg:right-0 ${drawer === "meter" ? "" : "max-lg:hidden"}`}>
          <section className="rounded border border-slate-700 p-2">
            <div className="mb-1 flex items-center justify-between">
              <strong>Multimeter</strong>
              <button type="button" className={BTN} onClick={() => setMeter((m) => ({ ...m, red: null, black: null }))}>
                Lift probes
              </button>
            </div>
            <select aria-label="Meter function" className={FIELD} value={meter.mode} onChange={(e) => setMeter((m) => ({ ...m, mode: e.target.value as MeterMode }))}>
              {METER_MODES.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
            <output data-testid="bench-dmm" className="my-1 block rounded bg-emerald-950 px-2 py-1 text-right font-mono text-xl text-emerald-300">
              {meter.red && meter.black && reading ? `${reading.text} ${reading.unit}` : '----'}
            </output>
            <div className="text-red-400">Red: {meter.red ? endpointName(doc, meter.red) : 'use DMM probes tool'}</div>
            <div className="text-slate-400">Black: {meter.black ? endpointName(doc, meter.black) : '-'}</div>
          </section>

          {part && partDef ? (
            <section className="space-y-1 rounded border border-slate-700 p-2">
              <strong>
                {part.label} · {partDef.shortName}
              </strong>
              <label className="block">
                Package
                <select className={FIELD} value={part.footprintId} onChange={(e) => apply(model.updatePart(doc, part.id, { footprintId: e.target.value }, customIcs))}>
                  {[...new Set([part.footprintId, ...listFootprintsFor(partDef.pins.length)])].map((f) => (
                    <option key={f}>{f}</option>
                  ))}
                </select>
              </label>
              {partDef.propSchemas.map((schema) => {
                const value = part.props[schema.key] ?? partDef.defaultProps[schema.key];
                return (
                  <label key={schema.key} className="block">
                    {schema.label}
                    {schema.unit ? ` (${schema.unit})` : ''}
                    {schema.kind === 'boolean' ? (
                      <input type="checkbox" className="ml-2" checked={Boolean(value)} onChange={(e) => setProp(schema.key, e.target.checked)} />
                    ) : schema.kind === 'select' ? (
                      <select className={FIELD} value={String(value ?? '')} onChange={(e) => setProp(schema.key, e.target.value)}>
                        {schema.options?.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    ) : schema.kind === 'code' ? (
                      <textarea key={part.id} className={`${FIELD} h-24 font-mono`} defaultValue={String(value ?? '')} onBlur={(e) => setProp(schema.key, e.target.value)} />
                    ) : (
                      <input
                        key={`${part.id}:${String(value)}`}
                        type="number"
                        className={FIELD}
                        min={schema.min}
                        max={schema.max}
                        step="any"
                        defaultValue={Number(value ?? 0)}
                        onBlur={(e) => Number.isFinite(e.target.valueAsNumber) && e.target.valueAsNumber !== value && setProp(schema.key, e.target.valueAsNumber)}
                        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                      />
                    )}
                  </label>
                );
              })}
              <button type="button" className={BTN} onClick={removeSelected}>
                Delete part
              </button>
            </section>
          ) : (
            <section className="text-slate-400">{selected.length > 1 ? `${selected.length} parts selected` : 'Select a part to edit its values.'}</section>
          )}

          <section className="space-y-1">
            <strong>Boards</strong>
            {doc.boards.map((b) => (
              <div key={b.id} className="flex items-center justify-between">
                <span>{b.name}</span>
                <button type="button" className={BTN} aria-label={`Remove ${b.name}`} onClick={() => apply(model.removeBoard(doc, b.id))}>
                  Remove
                </button>
              </div>
            ))}
          </section>

          <section>
            <strong>Checks</strong>
            {compiled.diagnostics.length === 0 && <div className="text-slate-500">All pins accounted for.</div>}
            {compiled.diagnostics.slice(0, 30).map((d, i) => (
              <div key={i} className={d.severity === 'error' ? 'text-red-400' : d.severity === 'warn' ? 'text-amber-300' : 'text-slate-400'}>
                {d.message}
              </div>
            ))}
            {sim?.data.diagnostics
              .filter((d) => d.severity === 'error')
              .map((d) => (
                <div key={d.message} className="text-red-400">
                  {d.message}
                </div>
              ))}
          </section>
        </aside>
      </div>
    </div>
  );
}
