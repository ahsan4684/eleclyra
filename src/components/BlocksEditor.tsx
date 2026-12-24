/** Block programming editor: click or drag blocks into setup and loop; it writes the Arduino-style C for you. */
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Code2,
  Copy,
  Download,
  FilePlus2,
  FolderOpen,
  GripVertical,
  Play,
  Redo2,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { generateCode, isGeneratedByBlocks, programWarnings, variableUses } from '../blocks/generate.ts';
import {
  BLOCK_LIMITS,
  cleanText,
  PIN_MODES,
  starterProgram,
  variableNameProblem,
  type PinModeName,
  type Program,
  type Stmt,
  type StmtKind,
} from '../blocks/model.ts';
import {
  duplicateBlock,
  indent,
  insertAt,
  insertProblem,
  getList,
  locate,
  locations,
  moveBy,
  moveTo,
  outdent,
  removeBlock,
  replaceBlock,
  type ListKey,
} from '../blocks/ops.ts';
import { CATEGORIES, CATEGORY_STYLE, freeName, PALETTE, type Category, type PaletteItem } from '../blocks/palette.ts';
import { boardPins } from '../blocks/pins.ts';
import { parseProgram, serializeProgram } from '../blocks/serialize.ts';
import { ExprField, FIELD, NumberField, PinSelect, type ExprContext } from '../blocks/ui/ExprField.tsx';

export interface BlocksEditorProps {
  /** Saved program (JSON made by this editor). Empty starts with a blink program. */
  value?: string;
  /** Called with the program JSON after every edit, so it can be kept with the circuit. */
  onChange?: (json: string) => void;
  /** MCU architecture id of the target board, for the pin list. */
  arch?: string;
  /** The sketch now on the chip; used to warn before replacing hand-written code. */
  currentCode?: string;
  /** Put the generated sketch into the code editor. */
  onApply: (code: string) => void;
  /** Compile the generated sketch and run it on the chip. */
  onRun?: (code: string) => void;
}

const TITLES: Record<StmtKind, { title: string; category: Category }> = {
  pinMode: { title: 'Pin mode', category: 'Pins' },
  digitalWrite: { title: 'Digital write', category: 'Pins' },
  pwmWrite: { title: 'PWM write', category: 'Pins' },
  wait: { title: 'Wait', category: 'Time & Serial' },
  printText: { title: 'Print text', category: 'Time & Serial' },
  printValue: { title: 'Print value', category: 'Time & Serial' },
  setVar: { title: 'Set variable', category: 'Variables' },
  changeVar: { title: 'Change variable', category: 'Variables' },
  if: { title: 'If', category: 'Control' },
  repeat: { title: 'Repeat', category: 'Control' },
  while: { title: 'While', category: 'Control' },
  for: { title: 'Count', category: 'Control' },
  break: { title: 'Break', category: 'Control' },
  tone: { title: 'Play tone', category: 'Pins' },
  noTone: { title: 'Stop tone', category: 'Pins' },
};

const ICON_BUTTON =
  'rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 focus-visible:ring-1 focus-visible:ring-cyan-400 outline-none disabled:opacity-30 disabled:hover:bg-transparent';

type DragPayload = { from: 'palette'; item: PaletteItem } | { from: 'block'; id: number };

function load(value: string | undefined): { program: Program; error: string } {
  if (!value) return { program: starterProgram(), error: '' };
  const res = parseProgram(value);
  return res.ok ? { program: res.program, error: '' } : { program: starterProgram(), error: res.error };
}

export default function BlocksEditor({ value, onChange, arch, currentCode, onApply, onRun }: BlocksEditorProps) {
  const [initial] = useState(() => load(value));
  const [history, setHistory] = useState(() => ({ past: [] as Program[], now: initial.program, future: [] as Program[] }));
  const program = history.now;
  const [selected, setSelected] = useState<number | null>(null);
  const [target, setTarget] = useState<ListKey>('loop');
  const [category, setCategory] = useState<Category>('Pins');
  const [showCode, setShowCode] = useState(false);
  const [message, setMessage] = useState(initial.error);
  const [newVar, setNewVar] = useState('');
  const [confirm, setConfirm] = useState<'apply' | 'run' | null>(null);
  const [dragging, setDragging] = useState(false);
  const [over, setOver] = useState('');

  const drag = useRef<DragPayload | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const pendingFocus = useRef<number | null>(null);

  const pins = useMemo(() => boardPins(arch), [arch]);
  const ctx: ExprContext = useMemo(() => ({ pins, variables: program.variables.map((v) => v.name) }), [pins, program.variables]);
  const code = useMemo(() => generateCode(program), [program]);
  const warnings = useMemo(() => programWarnings(program, pins.known), [program, pins]);
  const uses = useMemo(() => variableUses(program), [program]);

  // Saving: tell the owner about edits, and reload when the saved program changes from outside (e.g. a file is opened)
  const lastJson = useRef<string | null>(null);
  if (lastJson.current === null) lastJson.current = serializeProgram(initial.program);
  const lastValue = useRef(value);
  useEffect(() => {
    const json = serializeProgram(program);
    if (json === lastJson.current) return;
    lastJson.current = json;
    onChange?.(json);
    // onChange is a new function on every parent render; only program edits matter here
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [program]);
  useEffect(() => {
    if (value === lastValue.current) return;
    lastValue.current = value;
    if (value === lastJson.current) return;
    const next = load(value);
    lastJson.current = serializeProgram(next.program);
    setHistory({ past: [], now: next.program, future: [] });
    setMessage(next.error);
    setSelected(null);
    setTarget('loop');
  }, [value]);

  useEffect(() => {
    const id = pendingFocus.current;
    if (id === null) return;
    pendingFocus.current = null;
    rootRef.current?.querySelector<HTMLElement>(`[data-block-title="${id}"]`)?.focus();
  });

  const commit = (next: Program, note = '') => {
    if (next === program) return;
    setHistory((h) => ({ past: [...h.past.slice(-99), h.now], now: next, future: [] }));
    setMessage(note);
    setConfirm(null);
  };
  const undo = () => {
    setHistory((h) => (h.past.length ? { past: h.past.slice(0, -1), now: h.past[h.past.length - 1]!, future: [h.now, ...h.future] } : h));
    setMessage('Undone.');
  };
  const redo = () => {
    setHistory((h) => (h.future.length ? { past: [...h.past, h.now], now: h.future[0]!, future: h.future.slice(1) } : h));
    setMessage('Redone.');
  };

  // Where the next clicked block goes: after the selected block, otherwise at the end of the chosen slot
  const selectedAt = selected === null ? undefined : locate(program, selected);
  const slotKey: ListKey = selectedAt ? selectedAt.key : getList(program, target) ? target : 'loop';
  const slotName = (key: ListKey): string => {
    if (key === 'setup' || key === 'loop') return key;
    const [id, branch] = key.split(':') as [string, string];
    const owner = locate(program, Number(id));
    return owner ? `${TITLES[owner.stmt.kind].title} (${branch === 'body' ? 'inside' : branch}) in ${slotName(owner.key)}` : key;
  };

  const addBlock = (item: PaletteItem, key: ListKey, index: number) => {
    const made = item.make(program, pins);
    const withVar = made.newVariable
      ? { ...program, variables: [...program.variables, { name: made.newVariable, initial: 0 }] }
      : program;
    const problem = insertProblem(withVar, key, made.stmt);
    if (problem) return setMessage(problem);
    commit(insertAt(withVar, key, index, made.stmt), `Added "${item.label}" to ${slotName(key)}.`);
    const s = made.stmt;
    if (s.kind === 'if' || s.kind === 'repeat' || s.kind === 'while' || s.kind === 'for') {
      // The next click goes inside the new block
      setTarget(`${s.id}:${s.kind === 'if' ? 'then' : 'body'}`);
      setSelected(null);
    } else {
      setSelected(s.id);
      setTarget(key);
    }
  };
  const clickAdd = (item: PaletteItem) =>
    addBlock(item, slotKey, selectedAt ? selectedAt.index + 1 : (getList(program, slotKey)?.length ?? 0));

  const remove = (id: number) => {
    const order = locations(program).map((l) => l.stmt.id);
    const next = removeBlock(program, id);
    const left = new Set(locations(next).map((l) => l.stmt.id));
    const i = order.indexOf(id);
    pendingFocus.current = order.slice(i + 1).find((x) => left.has(x)) ?? order.slice(0, i).reverse().find((x) => left.has(x)) ?? null;
    const at = locate(program, id);
    if (selected !== null && !left.has(selected)) setSelected(null);
    if (at) setTarget(at.key);
    commit(next, 'Block deleted. Undo brings it back.');
  };

  const change = (next: Program, id: number, note: string) => {
    if (next === program) return;
    pendingFocus.current = id;
    setSelected(id);
    commit(next, note);
  };
  const duplicate = (id: number) => {
    const res = duplicateBlock(program, id);
    if (res.id === null) return setMessage('No room for another copy.');
    change(res.program, res.id, 'Block copied.');
  };

  const blockKeys = (e: KeyboardEvent, id: number) => {
    const order = locations(program).map((l) => l.stmt.id);
    const focusAt = (i: number) => {
      const next = order[i];
      if (next === undefined) return;
      setSelected(next);
      rootRef.current?.querySelector<HTMLElement>(`[data-block-title="${next}"]`)?.focus();
    };
    let handled = true;
    if (e.altKey && e.key === 'ArrowUp') change(moveBy(program, id, -1), id, 'Moved up.');
    else if (e.altKey && e.key === 'ArrowDown') change(moveBy(program, id, 1), id, 'Moved down.');
    else if (e.altKey && e.key === 'ArrowRight') change(indent(program, id), id, 'Moved inside the block above.');
    else if (e.altKey && e.key === 'ArrowLeft') change(outdent(program, id), id, 'Moved out.');
    else if (e.key === 'ArrowUp') focusAt(order.indexOf(id) - 1);
    else if (e.key === 'ArrowDown') focusAt(order.indexOf(id) + 1);
    else if (e.key === 'Delete' || e.key === 'Backspace') remove(id);
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') duplicate(id);
    else handled = false;
    if (handled) e.preventDefault();
  };

  // Keys pressed in here must not reach the schematic's shortcuts (Delete would remove the selected part)
  const rootKeys = (e: KeyboardEvent) => {
    const key = e.key.toLowerCase();
    const command = e.ctrlKey || e.metaKey;
    if (!command || ['z', 'y', 'd', 'a', 'c', 'v', 'x'].includes(key)) e.stopPropagation();
    const typing = e.target instanceof HTMLInputElement && e.target.type === 'text';
    if (command && !typing && (key === 'z' || key === 'y')) {
      e.preventDefault();
      if (key === 'y' || e.shiftKey) redo();
      else undo();
    } else if (e.key === 'Escape') {
      setSelected(null);
    }
  };

  const startDrag = (e: DragEvent, payload: DragPayload) => {
    drag.current = payload;
    e.dataTransfer.effectAllowed = 'copyMove';
    e.dataTransfer.setData('text/plain', '');
    // Changing the layout inside dragstart cancels the drag in Chrome
    setTimeout(() => setDragging(drag.current !== null), 0);
  };
  const endDrag = () => {
    drag.current = null;
    setDragging(false);
    setOver('');
  };
  const drop = (e: DragEvent, key: ListKey, index: number) => {
    const payload = drag.current;
    if (!payload) return;
    e.preventDefault();
    e.stopPropagation();
    endDrag();
    if (payload.from === 'palette') addBlock(payload.item, key, index);
    else {
      const next = moveTo(program, payload.id, key, index);
      if (next !== program) change(next, payload.id, 'Block moved.');
    }
  };
  const dropProps = (key: ListKey, index: number) => ({
    onDragOver: (e: DragEvent) => {
      if (!drag.current) return;
      e.preventDefault();
      e.stopPropagation();
      setOver(`${key}@${index}`);
    },
    onDragLeave: () => setOver((o) => (o === `${key}@${index}` ? '' : o)),
    onDrop: (e: DragEvent) => drop(e, key, index),
  });

  const DropSlot = (key: ListKey, index: number) => (
    <div
      key={`drop-${index}`}
      aria-hidden="true"
      data-drop={`${key}@${index}`}
      {...dropProps(key, index)}
      className={`rounded transition-all ${
        over === `${key}@${index}` ? 'my-1 h-6 border border-dashed border-cyan-300 bg-cyan-500/20' : dragging ? 'h-3 bg-slate-700/30' : 'h-1'
      }`}
    />
  );

  const fields = (s: Stmt): ReactNode => {
    const set = (next: Stmt) => commit(replaceBlock(program, next));
    const pinField = (pin: string, onPin: (p: string) => void) => (
      <PinSelect label="Pin" value={pin} options={pins.digital} onChange={onPin} />
    );
    const word = (text: string) => <span className="text-[11px] text-slate-400">{text}</span>;
    const variableField = (name: string, onName: (n: string) => void) => (
      <select aria-label="Variable" value={name} onChange={(e) => onName(e.target.value)} className={`${FIELD} text-violet-200`}>
        {program.variables.map((v) => (
          <option key={v.name} value={v.name}>
            {v.name}
          </option>
        ))}
      </select>
    );
    const newline = (checked: boolean, onToggle: (b: boolean) => void) => (
      <label className="flex items-center gap-1 text-[11px] text-slate-400">
        <input type="checkbox" checked={checked} onChange={(e) => onToggle(e.target.checked)} />
        new line
      </label>
    );
    switch (s.kind) {
      case 'pinMode':
        return (
          <>
            {pinField(s.pin, (pin) => set({ ...s, pin }))}
            {word('as')}
            <select aria-label="Mode" value={s.mode} onChange={(e) => set({ ...s, mode: e.target.value as PinModeName })} className={FIELD}>
              {PIN_MODES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </>
        );
      case 'digitalWrite':
      case 'pwmWrite':
        return (
          <>
            {pinField(s.pin, (pin) => set({ ...s, pin }))}
            {word(s.kind === 'pwmWrite' ? 'level (0-255)' : 'to')}
            <ExprField label="Value" value={s.value} ctx={ctx} onChange={(v) => set({ ...s, value: v })} />
          </>
        );
      case 'wait':
        return (
          <>
            <ExprField label="Milliseconds" value={s.ms} ctx={ctx} onChange={(ms) => set({ ...s, ms })} />
            {word('ms')}
          </>
        );
      case 'printText':
        return (
          <>
            <input
              type="text"
              aria-label="Text to print"
              value={s.text}
              maxLength={BLOCK_LIMITS.maxTextChars}
              onChange={(e) => set({ ...s, text: cleanText(e.target.value) })}
              className={`${FIELD} min-w-0 flex-1`}
            />
            {newline(s.newline, (n) => set({ ...s, newline: n }))}
          </>
        );
      case 'printValue':
        return (
          <>
            <ExprField label="Value to print" value={s.value} ctx={ctx} onChange={(v) => set({ ...s, value: v })} />
            {newline(s.newline, (n) => set({ ...s, newline: n }))}
          </>
        );
      case 'setVar':
        return (
          <>
            {variableField(s.name, (name) => set({ ...s, name }))}
            {word('to')}
            <ExprField label="New value" value={s.value} ctx={ctx} onChange={(v) => set({ ...s, value: v })} />
          </>
        );
      case 'changeVar':
        return (
          <>
            {variableField(s.name, (name) => set({ ...s, name }))}
            {word('by')}
            <ExprField label="Amount" value={s.by} ctx={ctx} onChange={(by) => set({ ...s, by })} />
          </>
        );
      case 'if':
      case 'while':
        return <ExprField label="Condition" value={s.cond} ctx={ctx} onChange={(cond) => set({ ...s, cond })} />;
      case 'tone':
        return (
          <>
            {pinField(s.pin, (pin) => set({ ...s, pin }))}
            <ExprField label="Pitch" value={s.freq} ctx={ctx} onChange={(freq) => set({ ...s, freq })} />
            {word('Hz for')}
            <ExprField label="Duration" value={s.ms} ctx={ctx} onChange={(ms) => set({ ...s, ms })} />
            {word('ms')}
          </>
        );
      case 'noTone':
        return pinField(s.pin, (pin) => set({ ...s, pin }));
      case 'break':
        return word('leaves the loop around it');
      case 'for':
        return (
          <>
            {variableField(s.name, (name) => set({ ...s, name }))}
            {word('from')}
            <ExprField label="From" value={s.from} ctx={ctx} onChange={(from) => set({ ...s, from })} />
            {word('to')}
            <ExprField label="To" value={s.to} ctx={ctx} onChange={(to) => set({ ...s, to })} />
          </>
        );
      case 'repeat':
        return (
          <>
            <ExprField label="Times" value={s.count} ctx={ctx} onChange={(count) => set({ ...s, count })} />
            {word('times')}
          </>
        );
    }
  };

  const slotHeader = (key: ListKey, label: string, style: string) => (
    <button
      type="button"
      aria-pressed={slotKey === key && !selectedAt}
      title="Click to add new blocks here"
      onClick={() => {
        setTarget(key);
        setSelected(null);
      }}
      {...dropProps(key, getList(program, key)?.length ?? 0)}
      className={`rounded px-1.5 py-0.5 text-left font-mono text-[11px] font-bold outline-none focus-visible:ring-1 focus-visible:ring-cyan-400 ${style} ${
        slotKey === key && !selectedAt ? 'bg-cyan-500/20 ring-1 ring-cyan-400/60' : 'hover:bg-slate-800'
      }`}
    >
      {label}
    </button>
  );

  const slotList = (key: ListKey, list: Stmt[]): ReactNode => (
    <div>
      {list.map((s, i) => (
        <div key={s.id}>
          {DropSlot(key, i)}
          {block(s, i, list.length)}
        </div>
      ))}
      {DropSlot(key, list.length)}
      {list.length === 0 && (
        <div {...dropProps(key, 0)} className="rounded border border-dashed border-slate-700 px-2 py-1.5 text-[10px] text-slate-500">
          Empty. Click its name, then a block above, or drag a block here.
        </div>
      )}
    </div>
  );

  const block = (s: Stmt, index: number, total: number): ReactNode => {
    const { title, category: cat } = TITLES[s.kind];
    const style = CATEGORY_STYLE[cat];
    const nested = (branch: 'then' | 'else' | 'body', label: string, list: Stmt[]) => (
      <div className="mt-1 ml-1 border-l-2 border-amber-500/40 pl-2">
        {slotHeader(`${s.id}:${branch}`, label, 'text-amber-300')}
        {slotList(`${s.id}:${branch}`, list)}
      </div>
    );
    return (
      <div
        data-block={s.kind}
        onClick={(e) => {
          e.stopPropagation();
          setSelected(s.id);
        }}
        className={`rounded-lg border border-l-4 bg-slate-900/80 px-1.5 py-1 ${style.bar} ${
          selected === s.id ? 'border-cyan-400/70 ring-1 ring-cyan-400/50' : 'border-slate-700/80'
        }`}
      >
        <div
          draggable
          onDragStart={(e) => startDrag(e, { from: 'block', id: s.id })}
          onDragEnd={endDrag}
          className="flex cursor-grab items-center gap-1"
        >
          <GripVertical className="h-3 w-3 shrink-0 text-slate-600" aria-hidden="true" />
          <button
            type="button"
            data-block-title={s.id}
            aria-pressed={selected === s.id}
            aria-label={`${title} block, ${index + 1} of ${total}. Alt and arrows move it, Delete removes it.`}
            onKeyDown={(e) => blockKeys(e, s.id)}
            className={`flex-1 rounded text-left text-[11px] font-semibold outline-none focus-visible:ring-1 focus-visible:ring-cyan-400 ${style.title}`}
          >
            {title}
          </button>
          <button type="button" className={ICON_BUTTON} aria-label={`Move ${title} up`} disabled={index === 0} onClick={() => change(moveBy(program, s.id, -1), s.id, 'Moved up.')}>
            <ArrowUp className="h-3 w-3" />
          </button>
          <button type="button" className={ICON_BUTTON} aria-label={`Move ${title} down`} disabled={index === total - 1} onClick={() => change(moveBy(program, s.id, 1), s.id, 'Moved down.')}>
            <ArrowDown className="h-3 w-3" />
          </button>
          <button type="button" className={ICON_BUTTON} aria-label={`Copy ${title}`} onClick={(e) => (e.stopPropagation(), duplicate(s.id))}>
            <Copy className="h-3 w-3" />
          </button>
          <button type="button" className={`${ICON_BUTTON} hover:text-rose-300`} aria-label={`Delete ${title}`} onClick={(e) => (e.stopPropagation(), remove(s.id))}>
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1 pl-4">{fields(s)}</div>
        {s.kind === 'if' && (
          <>
            {nested('then', 'then', s.then)}
            {s.else ? nested('else', 'else', s.else) : null}
            <button
              type="button"
              className="mt-1 ml-3 rounded px-1 text-[10px] text-slate-500 hover:text-amber-300 disabled:opacity-40"
              disabled={Boolean(s.else && s.else.length > 0)}
              title={s.else && s.else.length > 0 ? 'Empty the else part first' : undefined}
              onClick={() => commit(replaceBlock(program, { ...s, else: s.else ? null : [] }))}
            >
              {s.else ? '- remove else' : '+ add else'}
            </button>
          </>
        )}
        {(s.kind === 'repeat' || s.kind === 'while' || s.kind === 'for') && nested('body', 'do', s.body)}
      </div>
    );
  };

  const addVariable = () => {
    const name = newVar.trim() || freeName(program);
    const problem =
      variableNameProblem(name) ??
      (program.variables.some((v) => v.name === name) ? `"${name}" already exists.` : null) ??
      (program.variables.length >= BLOCK_LIMITS.maxVariables ? 'Too many variables.' : null);
    if (problem) return setMessage(problem);
    commit({ ...program, variables: [...program.variables, { name, initial: 0 }] }, `Variable "${name}" added.`);
    setNewVar('');
  };

  const save = () => {
    const url = URL.createObjectURL(new Blob([serializeProgram(program)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'program.blocks.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const open = async (file: File) => {
    if (file.size > BLOCK_LIMITS.maxFileChars) return setMessage('That file is too large.');
    const res = parseProgram(await file.text());
    if (!res.ok) return setMessage(res.error);
    setSelected(null);
    setTarget('loop');
    commit(res.program, `Opened ${file.name}.`);
  };

  const send = (kind: 'apply' | 'run') => {
    const handWritten = Boolean(currentCode?.trim()) && !isGeneratedByBlocks(currentCode!);
    if (handWritten && confirm !== kind) {
      setConfirm(kind);
      setMessage('This replaces the sketch written in the Code tab. Press the button again to go ahead.');
      return;
    }
    setConfirm(null);
    if (kind === 'run') onRun?.(code);
    else onApply(code);
    setMessage(kind === 'run' ? 'Sent to the chip.' : 'Sketch copied to the Code tab.');
  };

  return (
    <div ref={rootRef} onKeyDown={rootKeys} className="flex h-full min-h-0 flex-col bg-slate-950/70 text-slate-200">
      <div className="flex items-center gap-0.5 border-b border-slate-800 px-2 py-1">
        <button type="button" className={ICON_BUTTON} aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!history.past.length} onClick={undo}>
          <Undo2 className="h-3.5 w-3.5" />
        </button>
        <button type="button" className={ICON_BUTTON} aria-label="Redo" title="Redo (Ctrl+Y)" disabled={!history.future.length} onClick={redo}>
          <Redo2 className="h-3.5 w-3.5" />
        </button>
        <span className="mx-1 h-4 w-px bg-slate-800" />
        <button type="button" className={ICON_BUTTON} aria-label="New block program" title="Start again (Undo brings it back)" onClick={() => { setSelected(null); setTarget('loop'); commit(starterProgram(), 'New program. Undo brings the old one back.'); }}>
          <FilePlus2 className="h-3.5 w-3.5" />
        </button>
        <button type="button" className={ICON_BUTTON} aria-label="Open block program file" title="Open .blocks.json" onClick={() => fileRef.current?.click()}>
          <FolderOpen className="h-3.5 w-3.5" />
        </button>
        <button type="button" className={ICON_BUTTON} aria-label="Save block program file" title="Save .blocks.json" onClick={save}>
          <Download className="h-3.5 w-3.5" />
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json"
          aria-label="Block program file"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void open(file);
          }}
        />
        <button
          type="button"
          aria-pressed={showCode}
          onClick={() => setShowCode((v) => !v)}
          className={`ml-auto flex items-center gap-1 rounded px-2 py-0.5 text-[11px] ${showCode ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-slate-200'}`}
        >
          <Code2 className="h-3 w-3" /> Show C code
        </button>
      </div>

      <div className="border-b border-slate-800 px-2 py-1">
        <div role="group" aria-label="Block categories" className="flex gap-1">
          {CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={category === c}
              onClick={() => setCategory(c)}
              className={`flex-1 rounded px-1 py-0.5 text-[10px] font-semibold ${category === c ? `bg-slate-800 ${CATEGORY_STYLE[c].title}` : 'text-slate-500 hover:text-slate-200'}`}
            >
              {c}
            </button>
          ))}
        </div>
        <div role="group" aria-label={`${category} blocks`} className="mt-1 flex min-h-7 flex-wrap gap-1">
          {PALETTE.filter((p) => p.category === category).map((item) => (
            <button
              key={item.id}
              type="button"
              draggable
              data-palette={item.id}
              title={item.hint}
              onClick={() => clickAdd(item)}
              onDragStart={(e) => startDrag(e, { from: 'palette', item })}
              onDragEnd={endDrag}
              className={`cursor-grab rounded-md border px-2 py-1 text-[11px] font-medium outline-none hover:brightness-125 focus-visible:ring-1 focus-visible:ring-cyan-300 ${CATEGORY_STYLE[category].chip}`}
            >
              + {item.label}
            </button>
          ))}
        </div>
        <div className="mt-1 truncate text-[10px] text-slate-500" title={slotName(slotKey)}>
          Next block goes {selectedAt ? `after "${TITLES[selectedAt.stmt.kind].title}" in` : 'at the end of'} {slotName(slotKey)}
        </div>
      </div>

      {(category === 'Variables' || program.variables.length > 0) && (
        <div className="scroller flex max-h-20 flex-wrap items-center gap-1 overflow-y-auto border-b border-slate-800 px-2 py-1">
          {program.variables.map((v) => (
            <span key={v.name} className="flex items-center gap-1 rounded-md border border-violet-500/30 bg-violet-500/10 pl-1.5 text-[11px]">
              <span className="font-mono text-violet-200">{v.name}</span>
              <span className="text-slate-500">=</span>
              <NumberField
                label={`Starting value of ${v.name}`}
                value={v.initial}
                onChange={(initialValue) => commit({ ...program, variables: program.variables.map((x) => (x.name === v.name ? { ...x, initial: initialValue } : x)) })}
              />
              <button
                type="button"
                className={ICON_BUTTON}
                aria-label={`Delete variable ${v.name}`}
                title={uses.get(v.name) ? 'Still used by a block' : 'Delete variable'}
                disabled={Boolean(uses.get(v.name))}
                onClick={() => commit({ ...program, variables: program.variables.filter((x) => x.name !== v.name) })}
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
          <input
            type="text"
            aria-label="New variable name"
            placeholder="new variable"
            value={newVar}
            maxLength={24}
            onChange={(e) => setNewVar(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addVariable()}
            className={`${FIELD} w-24`}
          />
          <button type="button" onClick={addVariable} className="rounded border border-violet-500/40 px-1.5 py-0.5 text-[11px] text-violet-200 hover:bg-violet-500/20">
            Add
          </button>
        </div>
      )}

      <div
        className="scroller min-h-0 flex-1 space-y-2 overflow-y-auto p-2"
        onClick={(e) => e.target === e.currentTarget && setSelected(null)}
      >
        {(['setup', 'loop'] as const).map((key) => (
          <section key={key} aria-label={key} className="rounded-lg border border-slate-800 bg-slate-950/60 p-1.5">
            <div className="flex items-baseline gap-2">
              {slotHeader(key, key, 'text-slate-200')}
              <span className="text-[10px] text-slate-500">{key === 'setup' ? 'runs once at power-on' : 'repeats forever'}</span>
            </div>
            {slotList(key, program[key])}
          </section>
        ))}
      </div>

      {showCode && (
        <pre aria-label="Generated C code" tabIndex={0} className="scroller max-h-48 shrink-0 overflow-auto border-t border-slate-800 bg-black/50 p-2 font-mono text-[11px] text-emerald-200">
          {code}
        </pre>
      )}

      {warnings.length > 0 && (
        <ul aria-label="Hints" className="scroller max-h-16 shrink-0 overflow-y-auto border-t border-amber-500/30 bg-amber-950/30 px-3 py-1 text-[10px] text-amber-200">
          {warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}

      <div className="flex items-center gap-2 border-t border-slate-800 px-2 py-1.5">
        <div role="status" className="min-w-0 flex-1 text-[10px] text-slate-400">
          {message}
        </div>
        <button type="button" onClick={() => send('apply')} className="shrink-0 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:border-cyan-400/50">
          {confirm === 'apply' ? 'Replace sketch?' : 'Copy to Code'}
        </button>
        {onRun && (
          <button type="button" onClick={() => send('run')} className="flex shrink-0 items-center gap-1 rounded-md bg-cyan-500/25 px-2.5 py-1 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/35">
            <Play className="h-3 w-3" /> {confirm === 'run' ? 'Replace and run?' : 'Run'}
          </button>
        )}
      </div>
    </div>
  );
}
