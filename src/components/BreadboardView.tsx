/** Full-screen solderless breadboard: plug in parts, run jumpers, power it up. */
import { type ChangeEvent, type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useReturnFocus } from './useReturnFocus';
import { autoColor, addJumper, addPowerSupply, BOARD_SIZES, connectedHoles, endpointAt, endpointPos, holeAt, JUMPER_COLORS, moveOnBoard, newBreadboard, occupancy, offBoardSpot, partCenter, placeOnBoard, rotateOnBoard, setColumns, snapPart } from '../breadboard/model.ts';
import { BreadboardArt, eng, Jumper, PartArt } from '../breadboard/art.tsx';
import { buildFromSchematic } from '../breadboard/autoBuild.ts';
import { toCircuitDocument } from '../breadboard/circuit.ts';
import { loadBreadboard, MAX_BREADBOARD_BYTES, serializeBreadboard, useBreadboardStore } from '../breadboard/store.ts';
import { getComponentDef } from '../engine/catalog.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import type { PropValue } from '../engine/types.ts';
import { useCircuitStore } from '../store/circuitStore.ts';
import { boardRect, padGroup } from '../workbench/boards.ts';
import { parseFootprint, placedRects, resolvePartFootprint } from '../workbench/footprints.ts';
import { buildLibrary, type LibraryEntry } from '../workbench/library.ts';
import * as model from '../workbench/model.ts';
import { pinKeyOf } from '../workbench/types.ts';
import type { Rotation, Vec } from '../workbench/units.ts';
import { useBenchSim } from '../workbench/useBenchSim.ts';

type Tool = 'select' | 'wire' | 'delete' | 'place';
type Drag =
  | { kind: 'pan'; at: Vec }
  | { kind: 'move'; id: string; from: Vec; to: Vec; grab: Vec }
  | { kind: 'wire'; from: string; start: Vec }
  | { kind: 'press'; id: string };

const BTN = 'rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200 hover:border-cyan-400/60 disabled:opacity-40';
const ON = '!border-cyan-400 !bg-cyan-500/25';
const FIELD = 'w-full rounded-md border border-slate-700 bg-slate-900 px-1.5 py-1 text-xs text-slate-100';
const POPULAR = ['resistor', 'led', 'capacitor', 'pushbutton', 'switch_spst', 'potentiometer', 'diode', 'npn_bjt', 'timer_555', 'dc_source', 'battery', 'ground'];
const DRAG_TYPE = 'application/x-eleclyra-part';
const HINTS: Record<Tool, string> = {
  select: 'Drag parts to move them. Drag from a free hole to run a wire. Click a switch or button to use it. R rotates, Del removes.',
  wire: 'Click two holes (or a supply terminal) to join them.',
  delete: 'Click a part or a wire to remove it.',
  place: 'Click the board to plug the part in. R rotates, Esc stops.',
};

interface BreadboardViewProps {
  open: boolean;
  onClose: () => void;
}

export default function BreadboardView({ open, onClose }: BreadboardViewProps) {
  return open ? <Breadboard onClose={onClose} /> : null;
}

function Breadboard({ onClose }: { onClose: () => void }) {
  const { doc, past, future, message, apply, hold, replace, undo, redo, say } = useBreadboardStore();
  const icLibrary = useCircuitStore((s) => s.customIcLibrary);
  const schematic = useCircuitStore((s) => s.document);
  const customIcs = useMemo<Record<string, CustomIcDefinition>>(
    () => ({ ...(schematic.customIcs ?? {}), ...Object.fromEntries(icLibrary.map((ic) => [ic.id, ic])) }),
    [icLibrary, schematic.customIcs],
  );
  const library = useMemo(
    () =>
      buildLibrary(customIcs)
        .filter((l) => !l.key.startsWith('smd:') && l.pinCount <= 64)
        .map((l) => (l.type === 'ground' ? { ...l, footprintId: 'HDR-1' } : l)),
    [customIcs],
  );

  const [tool, setTool] = useState<Tool>('select');
  const [search, setSearch] = useState('');
  const [entry, setEntry] = useState<LibraryEntry | null>(null);
  const [rotation, setRotation] = useState<Rotation>(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [color, setColor] = useState<string>('');
  const [running, setRunning] = useState(true);
  const [panel, setPanel] = useState<'parts' | 'info' | null>(null);
  const [view, setView] = useState({ tx: 0, ty: 0, s: 0.1 });
  const [cursor, setCursor] = useState<Vec | null>(null);
  const [screen, setScreen] = useState<Vec>({ x: 0, y: 0 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const circuit = useMemo(() => {
    try {
      return { ...toCircuitDocument(doc, customIcs), error: '' };
    } catch (err) {
      const empty = toCircuitDocument(newBreadboard());
      return { ...empty, error: err instanceof Error ? err.message : 'This board cannot be simulated' };
    }
  }, [doc, customIcs]);
  const { compiled } = circuit;
  const sim = useBenchSim(compiled, customIcs, running);
  const taken = useMemo(() => occupancy(doc), [doc]);
  const pinIds = useMemo(
    () =>
      new Map(
        doc.parts.map((p) => {
          const def = getComponentDef({ id: p.id, type: p.type, label: p.label, x: 0, y: 0, rotation: 0, props: p.props }, customIcs);
          const res = resolvePartFootprint(p.footprintId, def.pins.map((q) => q.id), { type: p.type });
          return [p.id, 'error' in res ? [] : res.pinIds];
        }),
      ),
    [doc.parts, customIcs],
  );

  const fit = () => {
    const el = svgRef.current;
    const current = useBreadboardStore.getState().doc;
    if (!el) return;
    const rects = [...current.boards.map(boardRect), ...current.parts.flatMap((p) => model.partBounds(p) ?? [])];
    if (rects.length === 0) return;
    const x0 = Math.min(...rects.map((r) => r.x0)) - 200;
    const y0 = Math.min(...rects.map((r) => r.y0)) - 300;
    const x1 = Math.max(...rects.map((r) => r.x1)) + 200;
    const y1 = Math.max(...rects.map((r) => r.y1)) + 200;
    const { width, height } = el.getBoundingClientRect();
    const s = Math.max(0.02, Math.min(width / (x1 - x0), height / (y1 - y0), 0.4));
    setView({ s, tx: (width - (x1 - x0) * s) / 2 - x0 * s, ty: (height - (y1 - y0) * s) / 2 - y0 * s });
  };

  const zoom = (factor: number, mx?: number, my?: number) => {
    const r = svgRef.current?.getBoundingClientRect();
    if (!r) return;
    const x = mx ?? r.width / 2;
    const y = my ?? r.height / 2;
    setView((v) => {
      const s = Math.max(0.02, Math.min(1.5, v.s * factor));
      return { s, tx: x - ((x - v.tx) * s) / v.s, ty: y - ((y - v.ty) * s) / v.s };
    });
  };

  // Mounted only while open: restores focus to the opener on unmount.
  useReturnFocus(true);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    fit();
    const el = svgRef.current;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el!.getBoundingClientRect();
      zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top);
    };
    el?.addEventListener('wheel', onWheel, { passive: false });
    return () => el?.removeEventListener('wheel', onWheel);
  }, []);

  const remove = (id: string) => {
    const current = useBreadboardStore.getState().doc;
    apply(current.wires.some((w) => w.id === id) ? model.removeWire(current, id) : model.removePart(current, id));
    setSelected(null);
  };

  const rotate = () => {
    if (tool === 'place') setRotation(((rotation + 90) % 360) as Rotation);
    else if (selected && doc.parts.some((p) => p.id === selected)) apply(rotateOnBoard(doc, selected));
  };

  const escape = () => {
    if (pending || tool !== 'select' || selected) {
      setPending(null);
      setTool('select');
      setSelected(null);
    } else onClose();
  };

  // Capture phase: the schematic's global shortcuts must not act while the breadboard is on screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) return;
      const key = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && key === 'z') (e.shiftKey ? redo : undo)();
      else if (ctrl && key === 'y') redo();
      else if (!ctrl && key === 'r') rotate();
      else if (key === 'delete' || key === 'backspace') {
        if (selected) remove(selected);
      } else if (key === 'escape') escape();
      else {
        if (!ctrl && key !== 'tab' && key !== 'enter' && key !== ' ') e.stopPropagation();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    const onKeyUp = (e: KeyboardEvent) => e.stopPropagation();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  });

  const toWorld = (clientX: number, clientY: number): Vec => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: (clientX - r.left - view.tx) / view.s, y: (clientY - r.top - view.ty) / view.s };
  };
  const tolerance = Math.max(127, Math.min(220, 10 / view.s));

  const wireAt = (p: Vec): string | null => {
    for (let i = doc.wires.length - 1; i >= 0; i--) {
      const w = doc.wires[i]!;
      const a = endpointPos(doc, w.a);
      const b = endpointPos(doc, w.b);
      if (!a || !b) continue;
      // same arc as <Jumper>
      const lift = Math.min(700, 120 + Math.hypot(b.x - a.x, b.y - a.y) * 0.16);
      for (let t = 0; t <= 1; t += 0.02) {
        const x = (1 - t) * (1 - t) * a.x + 2 * t * (1 - t) * ((a.x + b.x) / 2) + t * t * b.x;
        const y = (1 - t) * (1 - t) * a.y + 2 * t * (1 - t) * ((a.y + b.y) / 2 - lift) + t * t * b.y;
        if (Math.hypot(x - p.x, y - p.y) < 130) return w.id;
      }
    }
    return null;
  };

  const connect = (a: string, b: string) => {
    apply(addJumper(doc, a, b, color || autoColor(doc, a, b)));
    setPending(null);
  };

  const place = (what: LibraryEntry, at: Vec) => {
    const off = what.footprintId.startsWith('TERM');
    const center = off && doc.boards.some((b) => at.y > boardRect(b).y0 && at.y < boardRect(b).y1) ? offBoardSpot(doc, what.footprintId) : at;
    const r = placeOnBoard(doc, { type: what.type, props: what.props, footprintId: what.footprintId }, center, rotation);
    if (apply(r) && r.ok) setSelected(r.id ?? null);
  };

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    const p = toWorld(e.clientX, e.clientY);
    const pan: Drag = { kind: 'pan', at: { x: e.clientX, y: e.clientY } };
    const capture = () => e.currentTarget.setPointerCapture(e.pointerId);
    if (e.button !== 0) {
      capture();
      return setDrag(pan);
    }
    if (tool === 'place') return entry ? place(entry, p) : undefined;
    const part = model.findPartAtPoint(doc, p.x, p.y);
    const lead = model.findPinAtPoint(doc, p.x, p.y, 120);
    if (tool === 'delete') {
      const id = wireAt(p) ?? part?.id;
      if (id) remove(id);
      return;
    }
    if (tool === 'wire') {
      const ep = endpointAt(doc, taken, p, tolerance);
      if (!ep) say('Click a hole or a supply terminal');
      else if (pending && pending !== ep) connect(pending, ep);
      else {
        setPending(ep);
        capture();
        setDrag({ kind: 'wire', from: ep, start: p });
      }
      return;
    }
    capture();
    // A supply terminal or a free hole starts a wire.
    const terminal = lead && !model.padUnderPin(doc, lead.part, lead.pin) && lead.part.footprintId.startsWith('TERM');
    const hole = holeAt(doc, p.x, p.y, 100);
    if (terminal || (!part && hole && !taken.has(hole.key))) {
      const ep = endpointAt(doc, taken, p, tolerance);
      if (ep) {
        setSelected(null);
        setPending(ep);
        return setDrag({ kind: 'wire', from: ep, start: p });
      }
    }
    const wire = wireAt(p);
    if (wire && !lead) return setSelected(wire);
    if (part) {
      setSelected(part.id);
      if (part.type === 'pushbutton') {
        hold(model.updatePart(doc, part.id, { props: { pressed: true } }, customIcs));
        if (Math.hypot(p.x - partCenter(part).x, p.y - partCenter(part).y) < 260) return setDrag({ kind: 'press', id: part.id });
      }
      const c = partCenter(part);
      return setDrag({ kind: 'move', id: part.id, from: p, to: p, grab: { x: c.x - p.x, y: c.y - p.y } });
    }
    setSelected(null);
    setDrag(pan);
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

  const onPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const p = toWorld(e.clientX, e.clientY);
    // releasing anywhere lets go of every held push button (first, so a move is not saved with it held)
    for (const part of useBreadboardStore.getState().doc.parts) {
      if (part.type === 'pushbutton' && part.props.pressed) {
        hold(model.updatePart(useBreadboardStore.getState().doc, part.id, { props: { pressed: false } }, customIcs));
      }
    }
    const current = useBreadboardStore.getState().doc;
    if (drag?.kind === 'move') {
      const part = current.parts.find((q) => q.id === drag.id);
      if (part && Math.hypot(p.x - drag.from.x, p.y - drag.from.y) > 120) {
        apply(moveOnBoard(current, part.id, { x: p.x + drag.grab.x, y: p.y + drag.grab.y }));
      } else if (part?.type === 'switch_spst') {
        apply(model.updatePart(current, part.id, { props: { closed: !(part.props.closed ?? true) } }, customIcs));
      }
    } else if (drag?.kind === 'wire' && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) > 150) {
      const to = endpointAt(current, taken, p, tolerance);
      if (to && to !== drag.from) connect(drag.from, to);
      else setPending(null);
    } else if (drag?.kind === 'wire' && tool === 'select') setPending(null);
    setDrag(null);
  };

  const save = () => {
    const url = URL.createObjectURL(new Blob([serializeBreadboard(doc)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${doc.name.replace(/[^\w-]+/g, '_') || 'breadboard'}.breadboard.json`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const load = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_BREADBOARD_BYTES) return say('File is too large');
    const r = loadBreadboard(await file.text());
    if ('error' in r) return say(r.error);
    replace(r.doc, `Loaded ${r.doc.name}`);
    setSelected(null);
    requestAnimationFrame(fit);
  };
  const build = () => {
    const r = buildFromSchematic(schematic, customIcs);
    if ('error' in r) return say(r.error);
    replace(r.doc, r.notes.join('. ') || 'Built from your schematic (Undo brings the old board back)');
    setSelected(null);
    requestAnimationFrame(fit);
  };

  const netVoltage = (net: number | undefined): number | null => {
    const key = net === undefined ? undefined : compiled.nets[net]?.[0];
    const node = key ? sim?.data.pinToNode[key] : undefined;
    return node === undefined ? null : (sim!.voltages[node] ?? 0);
  };

  const hoverHole = cursor && drag?.kind !== 'pan' && drag?.kind !== 'move' ? holeAt(doc, cursor.x, cursor.y, 127) : null;
  const tip = (() => {
    if (!cursor || drag) return null;
    const pin = model.findPinAtPoint(doc, cursor.x, cursor.y, 110);
    if (pin) {
      const key = pinKeyOf(pin.part.id, pin.pin);
      const ref = compiled.pinRefs.get(key);
      const v = netVoltage(compiled.leadNet.get(key));
      const i = ref ? sim?.data.componentTelemetry[ref.compId]?.pinCurrents[ref.index] : undefined;
      return [`${pin.part.label} ${ref?.pinId ?? `pin ${pin.pin + 1}`}`, v === null ? '' : eng(v, 'V'), i === undefined ? '' : eng(i, 'A')].filter(Boolean);
    }
    if (!hoverHole) return null;
    const board = model.boardOf(doc, hoverHole.boardId);
    const v = board ? netVoltage(compiled.groupNet.get(padGroup(board, hoverHole.id))) : null;
    return [hoverHole.label, v === null ? '' : eng(v, 'V')].filter(Boolean);
  })();

  const ghost = tool === 'place' && entry && cursor ? snapPart(doc, entry.footprintId, cursor, rotation) : null;
  const moving = drag?.kind === 'move' ? doc.parts.find((p) => p.id === drag.id) : undefined;
  const movingAt = moving && drag?.kind === 'move' ? snapPart(doc, moving.footprintId, { x: drag.to.x + drag.grab.x, y: drag.to.y + drag.grab.y }, moving.rotation) : null;
  const pendingAt = pending ? endpointPos(doc, pending) : null;

  const part = doc.parts.find((p) => p.id === selected);
  const partDef = part && getComponentDef({ id: part.id, type: part.type, label: part.label, x: 0, y: 0, rotation: 0, props: part.props }, customIcs);
  const wire = doc.wires.find((w) => w.id === selected);
  const setProp = (key: string, value: PropValue) => part && apply(model.updatePart(doc, part.id, { props: { [key]: value } }, customIcs));

  const q = search.trim().toLowerCase();
  const listed = q
    ? library.filter((l) => `${l.name} ${l.group}`.toLowerCase().includes(q))
    : [...library].sort((a, b) => (POPULAR.indexOf(a.key) + 1 || 99) - (POPULAR.indexOf(b.key) + 1 || 99));
  const problems = [
    circuit.error,
    ...compiled.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message),
    ...(sim?.data.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message) ?? []),
  ].filter(Boolean);

  const side = (name: 'parts' | 'info') =>
    `${panel === name ? 'flex absolute inset-y-0 z-10 shadow-2xl' : 'hidden'} ${name === 'parts' ? 'left-0 border-r' : 'right-0 border-l'} md:static md:flex md:shadow-none w-56 shrink-0 flex-col gap-1.5 border-slate-800 bg-slate-950 p-2`;

  return (
    <dialog
      ref={dialogRef}
      aria-label="Breadboard"
      data-testid="breadboard"
      onCancel={(e) => e.preventDefault()}
      className="fixed inset-0 m-0 flex h-full max-h-none w-full max-w-none flex-col border-0 bg-slate-950 p-0 text-slate-100"
    >
      <div className="flex items-start gap-1.5 border-b border-slate-800 px-2 py-1.5">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        <strong className="mr-1 text-sm text-cyan-300">Breadboard</strong>
        <button type="button" className={`${BTN} md:hidden`} onClick={() => setPanel(panel === 'parts' ? null : 'parts')}>Parts</button>
        {(['select', 'wire', 'delete'] as const).map((t) => (
          <button key={t} type="button" aria-pressed={tool === t} className={`${BTN} capitalize ${tool === t ? ON : ''}`} onClick={() => { setTool(t); setPending(null); }}>
            {t}
          </button>
        ))}
        <span className="flex items-center gap-1" role="group" aria-label="Wire colour">
          <button type="button" aria-pressed={color === ''} className={`${BTN} ${color === '' ? ON : ''}`} title="Red on +, black on −, otherwise a new colour" onClick={() => setColor('')}>Auto</button>
          {JUMPER_COLORS.map((c) => (
            <button key={c.value} type="button" aria-label={`${c.name} wire`} aria-pressed={color === c.value} className={`h-5 w-5 rounded-full border-2 ${color === c.value ? 'border-cyan-300' : 'border-slate-600'}`} style={{ background: c.value }} onClick={() => setColor(c.value)} />
          ))}
        </span>
        <button type="button" className={BTN} onClick={undo} disabled={past.length === 0}>Undo</button>
        <button type="button" className={BTN} onClick={redo} disabled={future.length === 0}>Redo</button>
        <button type="button" className={BTN} onClick={rotate}>Rotate</button>
        <button type="button" className={BTN} onClick={() => apply(addPowerSupply(doc, 5)) && requestAnimationFrame(fit)}>Add 5 V power</button>
        <button type="button" className={BTN} onClick={build}>Build from schematic</button>
        <select aria-label="Board size" className={`${FIELD} !w-auto`} value={doc.boards[0]?.cols} onChange={(e) => apply(setColumns(doc, doc.boards[0]!.id, Number(e.target.value))) && requestAnimationFrame(fit)}>
          {!BOARD_SIZES.some((b) => b.cols === doc.boards[0]?.cols) && <option value={doc.boards[0]?.cols}>{doc.boards[0]?.cols} columns</option>}
          {BOARD_SIZES.map((b) => <option key={b.id} value={b.cols}>{b.label}</option>)}
        </select>
        <button type="button" className={BTN} onClick={() => setRunning(!running)}>{running ? 'Pause' : 'Run'}</button>
        <button type="button" className={BTN} onClick={save}>Save</button>
        <button type="button" className={BTN} onClick={() => fileRef.current?.click()}>Load</button>
        <input ref={fileRef} type="file" accept=".json,application/json" aria-label="Load breadboard file" className="hidden" onChange={load} />
        <button type="button" className={BTN} onClick={() => { replace(newBreadboard(doc.boards[0]?.cols ?? 30), 'Cleared (Undo brings it back)'); setSelected(null); requestAnimationFrame(fit); }}>Clear</button>
        <button type="button" className={`${BTN} md:hidden`} onClick={() => setPanel(panel === 'info' ? null : 'info')}>Info</button>
      </div>
        <button type="button" className={`${BTN} shrink-0`} onClick={onClose}>Close</button>
      </div>

      <div className="relative flex min-h-0 flex-1">
        <aside className={side('parts')}>
          <input aria-label="Search parts" placeholder={`Search ${library.length} parts`} className={FIELD} value={search} onChange={(e) => setSearch(e.target.value)} />
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {listed.map((l) => (
              <li key={l.key}>
                <button
                  type="button"
                  draggable
                  onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, l.key); setEntry(l); }}
                  onClick={() => { setEntry(l); setTool('place'); setPending(null); setPanel(null); }}
                  className={`w-full truncate rounded px-1.5 py-1 text-left text-xs hover:bg-slate-800 ${tool === 'place' && entry?.key === l.key ? 'bg-cyan-500/25' : ''}`}
                >
                  {l.name}
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <main className="relative min-w-0 flex-1">
          <svg
            ref={svgRef}
            data-testid="breadboard-canvas"
            className="h-full w-full touch-none select-none"
            style={{ background: 'radial-gradient(circle at 50% 40%, #1e293b, #020617)', cursor: tool === 'select' ? 'default' : 'crosshair' }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onPointerLeave={() => setCursor(null)}
            onContextMenu={(e) => e.preventDefault()}
            onDragOver={(e) => e.dataTransfer.types.includes(DRAG_TYPE) && e.preventDefault()}
            onDrop={(e) => {
              const what = library.find((l) => l.key === e.dataTransfer.getData(DRAG_TYPE));
              if (!what) return;
              e.preventDefault();
              e.stopPropagation();
              place(what, toWorld(e.clientX, e.clientY));
            }}
          >
            <g transform={`translate(${view.tx} ${view.ty}) scale(${view.s})`}>
              {doc.boards.map((b) => <BreadboardArt key={b.id} board={b} />)}
              {hoverHole && connectedHoles(doc, hoverHole.key).map((h) => <circle key={h.key} cx={h.x} cy={h.y} r={100} fill="#22c55e" opacity={0.55} />)}
              {doc.parts.map((p) => {
                const tel = sim?.data.componentTelemetry[p.id];
                return (
                  <PartArt
                    key={p.id}
                    part={p.id === moving?.id && movingAt ? { ...p, ...movingAt } : p}
                    pinIds={pinIds.get(p.id) ?? []}
                    selected={p.id === selected}
                    brightness={running ? (tel?.brightness ?? 0) : 0}
                    burned={tel?.burnedOut ?? false}
                  />
                );
              })}
              {doc.wires.map((w) => {
                const a = endpointPos(doc, w.a);
                const b = endpointPos(doc, w.b);
                return a && b ? <Jumper key={w.id} a={a} b={b} color={w.color} selected={w.id === selected} /> : null;
              })}
              {pendingAt && cursor && <Jumper a={pendingAt} b={cursor} color={color || '#22d3ee'} selected={false} />}
              {ghost && entry && parseFootprint(entry.footprintId) && (() => {
                const r = placedRects(parseFootprint(entry.footprintId)!, ghost.x, ghost.y, ghost.rotation);
                return (
                  <g opacity={0.45} pointerEvents="none" fill="#06b6d4">
                    {[r.body, ...r.pads].map((b, i) => <rect key={i} x={b.x0} y={b.y0} width={b.x1 - b.x0} height={b.y1 - b.y0} rx={50} />)}
                  </g>
                );
              })()}
            </g>
          </svg>
          {tip && (
            <div data-testid="breadboard-tip" className="pointer-events-none absolute rounded-md border border-slate-600 bg-slate-950/95 px-2 py-1 text-xs" style={{ left: screen.x + 14, top: screen.y + 14 }}>
              {tip.join(' · ')}
            </div>
          )}
          <div className="absolute right-2 top-2 flex flex-col gap-1">
            <button type="button" aria-label="Zoom in" className={BTN} onClick={() => zoom(1.25)}>+</button>
            <button type="button" aria-label="Zoom out" className={BTN} onClick={() => zoom(0.8)}>−</button>
            <button type="button" className={BTN} onClick={fit}>Fit</button>
          </div>
          <div role="status" className="pointer-events-none absolute inset-x-0 bottom-0 bg-slate-950/85 px-2 py-1 text-xs text-slate-300">
            {message || HINTS[tool]}
          </div>
        </main>

        <aside className={`${side('info')} overflow-y-auto text-xs`}>
          {part && partDef ? (
            <section className="space-y-1 rounded-md border border-slate-700 p-2">
              <strong>{part.label} · {partDef.shortName}</strong>
              {partDef.propSchemas.map((s) => {
                const value = part.props[s.key] ?? partDef.defaultProps[s.key];
                return (
                  <label key={s.key} className="block">
                    {s.label}{s.unit ? ` (${s.unit})` : ''}
                    {s.kind === 'boolean' ? (
                      <input type="checkbox" className="ml-2" checked={Boolean(value)} onChange={(e) => setProp(s.key, e.target.checked)} />
                    ) : s.kind === 'select' ? (
                      <select className={FIELD} value={String(value ?? '')} onChange={(e) => setProp(s.key, e.target.value)}>
                        {s.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                    ) : s.kind === 'code' ? (
                      <textarea key={part.id} className={`${FIELD} h-32 font-mono`} defaultValue={String(value ?? '')} onBlur={(e) => e.target.value !== value && setProp(s.key, e.target.value)} />
                    ) : s.kind === 'range' ? (
                      <input type="range" className="w-full" min={s.min} max={s.max} step={s.step ?? 'any'} value={Number(value ?? 0)} onChange={(e) => setProp(s.key, Number(e.target.value))} />
                    ) : (
                      <input
                        key={`${part.id}:${String(value)}`}
                        type="number"
                        className={FIELD}
                        min={s.min}
                        max={s.max}
                        step="any"
                        defaultValue={Number(value ?? 0)}
                        onBlur={(e) => Number.isFinite(e.target.valueAsNumber) && e.target.valueAsNumber !== value && setProp(s.key, e.target.valueAsNumber)}
                        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                      />
                    )}
                  </label>
                );
              })}
              <button type="button" className={BTN} onClick={() => remove(part.id)}>Remove part</button>
            </section>
          ) : wire ? (
            <button type="button" className={BTN} onClick={() => remove(wire.id)}>Remove wire</button>
          ) : (
            <p className="text-slate-400">Select a part to change its values.</p>
          )}

          <section>
            <strong>Live readings</strong>
            {doc.parts.filter((p) => p.type !== 'ground').map((p) => {
              const tel = sim?.data.componentTelemetry[p.id];
              const current = tel ? Math.max(0, ...tel.pinCurrents.map(Math.abs)) : null;
              const a = netVoltage(compiled.leadNet.get(pinKeyOf(p.id, 0)));
              const b = netVoltage(compiled.leadNet.get(pinKeyOf(p.id, 1)));
              const two = parseFootprint(p.footprintId)?.pinCount === 2;
              const extra = tel?.burnedOut ? 'BURNED OUT' : tel?.lcdLines ? tel.lcdLines.join(' / ') : tel?.motorRpm !== undefined ? `${Math.round(tel.motorRpm)} rpm` : '';
              return (
                <button key={p.id} type="button" onClick={() => setSelected(p.id)} className="flex w-full justify-between gap-2 rounded px-1 text-left hover:bg-slate-800">
                  <span>{p.label}</span>
                  <span className={tel?.burnedOut ? 'text-red-400' : 'text-slate-400'}>
                    {[two && a !== null && b !== null ? eng(Math.abs(a - b), 'V') : '', current === null ? '' : eng(current, 'A'), extra].filter(Boolean).join(' · ')}
                  </span>
                </button>
              );
            })}
            {doc.parts.length === 0 && <p className="text-slate-500">Add 5 V power, then plug in parts from the list.</p>}
          </section>

          {problems.length > 0 && (
            <section>
              <strong>Problems</strong>
              {[...new Set(problems)].slice(0, 12).map((m) => <p key={m} className="text-red-400">{m}</p>)}
            </section>
          )}
        </aside>
      </div>
    </dialog>
  );
}
