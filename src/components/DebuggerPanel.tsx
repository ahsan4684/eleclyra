import { useEffect, useState } from 'react';
import { ArrowDownToDot, ArrowUpFromDot, Pause, Play, Redo2 } from 'lucide-react';
import type { DebugCommand, DebugVar } from '../debugger/protocol.ts';
import { useDebuggerStore, watchValue } from '../debugger/store.ts';

const NONE: number[] = [];
const NO_WATCHES: string[] = [];

const show = (v: DebugVar): string => {
  if (!v.set) return 'not set yet';
  if (v.text !== undefined) return v.numeric ? v.text : `"${v.text}"`;
  return v.isArray ? `[${v.values.join(', ')}]` : `${v.values[0]} (0x${((v.values[0] ?? 0) >>> 0).toString(16)})`;
};

function Vars({ title, vars }: { title: string; vars: DebugVar[] }) {
  if (vars.length === 0) return null;
  return (
    <section>
      <h4 className="text-[10px] font-bold tracking-wider text-slate-500 uppercase">{title}</h4>
      {vars.map((v, i) => (
        <div key={`${v.name}-${i}`} data-testid={`var-${v.name}`} className="flex justify-between gap-2">
          <span className="text-slate-300">{v.name}</span>
          <span className="truncate text-cyan-300" title={show(v)}>
            {show(v)}
          </span>
        </div>
      ))}
    </section>
  );
}

function Watches({ componentId }: { componentId: string }) {
  const state = useDebuggerStore((s) => s.states[componentId]);
  const watches = useDebuggerStore((s) => s.watches[componentId] ?? NO_WATCHES);
  const add = useDebuggerStore((s) => s.addWatch);
  const remove = useDebuggerStore((s) => s.removeWatch);
  const [draft, setDraft] = useState('');
  return (
    <section>
      <h4 className="text-[10px] font-bold tracking-wider text-slate-500 uppercase">Watch</h4>
      {watches.map((w) => {
        const v = watchValue(state, w);
        return (
          <div key={w} data-testid={`watch-${w}`} className="flex items-center justify-between gap-2">
            <span className="text-slate-300">{w}</span>
            <span className="ml-auto truncate text-cyan-300">{v ? show(v) : 'not in scope'}</span>
            <button type="button" aria-label={`Stop watching ${w}`} onClick={() => remove(componentId, w)} className="text-slate-500 hover:text-rose-300">
              x
            </button>
          </div>
        );
      })}
      <input
        type="text"
        aria-label="Add watch"
        placeholder="watch a variable, e.g. count or a[2]"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key !== 'Enter') return;
          add(componentId, draft);
          setDraft('');
        }}
        className="w-full rounded border border-slate-700 bg-slate-950 px-1 py-0.5 text-slate-100 outline-none focus:border-cyan-400"
      />
    </section>
  );
}

/** Source-level debugger for sketches on the built-in RV32 core. Shows the flashed source. */
export default function DebuggerPanel({ componentId, source }: { componentId: string; source: string }) {
  const state = useDebuggerStore((s) => s.states[componentId]);
  const breakpoints = useDebuggerStore((s) => s.breakpoints[componentId] ?? NONE);
  const toggle = useDebuggerStore((s) => s.toggleBreakpoint);
  const command = useDebuggerStore((s) => s.command);
  const watch = useDebuggerStore((s) => s.watch);

  useEffect(() => watch(componentId), [watch, componentId, source]);

  const paused = state?.status === 'paused';
  const current = paused ? state.line : null;
  useEffect(() => {
    if (current) document.getElementById(`dbg-line-${current}`)?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const button = (cmd: DebugCommand, label: string, key: string, Icon: typeof Play, enabled: boolean) => (
    <button
      type="button"
      onClick={() => command(componentId, cmd)}
      disabled={!enabled}
      title={`${label} (${key})`}
      className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-200 hover:border-cyan-400/50 disabled:opacity-40"
    >
      <Icon className="h-3 w-3" />
      {label}
    </button>
  );

  return (
    <div
      data-testid="debugger-panel"
      className="flex h-full min-h-0 flex-col font-mono text-[11px]"
      tabIndex={-1}
      onKeyDown={(e) => {
        const cmd: DebugCommand | null =
          e.key === 'F5' ? (paused ? 'continue' : 'pause') : e.key === 'F10' ? 'over' : e.key === 'F11' ? (e.shiftKey ? 'out' : 'step') : null;
        if (!cmd) return;
        e.preventDefault();
        command(componentId, cmd);
      }}
    >
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-800 px-2 py-1">
        {paused ? button('continue', 'Continue', 'F5', Play, true) : button('pause', 'Pause', 'F5', Pause, true)}
        {button('over', 'Over', 'F10', Redo2, paused)}
        {button('step', 'Into', 'F11', ArrowDownToDot, paused)}
        {button('out', 'Out', 'Shift+F11', ArrowUpFromDot, paused && state.stack.length > 1)}
        <span aria-live="polite" data-testid="debugger-status" className={paused ? 'text-amber-300' : 'text-emerald-300'}>
          {state ? (paused ? `paused at line ${state.line ?? '?'} (${state.reason})` : state.status) : 'ready'}
        </span>
      </div>

      <ol className="scroller min-h-0 flex-1 overflow-auto py-1">
        {source.split('\n').map((text, i) => {
          const line = i + 1;
          const on = breakpoints.includes(line);
          const bound = state?.breakpoints.find((b) => b.line === line)?.bound;
          return (
            <li key={line} id={`dbg-line-${line}`} className={`flex whitespace-pre ${current === line ? 'bg-amber-400/20' : ''}`}>
              <button
                type="button"
                aria-label={`Breakpoint on line ${line}`}
                aria-pressed={on}
                title={on && bound !== line ? (bound ? `Stops at line ${bound}` : 'No code here') : 'Toggle breakpoint'}
                onClick={() => toggle(componentId, line)}
                className="w-10 shrink-0 pr-2 text-right text-slate-600 hover:text-rose-300"
              >
                {on && <span className={bound === null ? 'text-slate-500' : 'text-rose-400'}>● </span>}
                {line}
              </button>
              <span className="text-slate-200">{text}</span>
            </li>
          );
        })}
      </ol>

      {state && (
        <div className="scroller max-h-[40%] shrink-0 space-y-1.5 overflow-y-auto border-t border-slate-800 bg-slate-950/85 p-2">
          {state.stack.length > 0 && (
            <div className="text-slate-400">{state.stack.map((f) => `${f.name}():${f.line ?? '?'}`).join('  ←  ')}</div>
          )}
          <Watches componentId={componentId} />
          <Vars title="Locals" vars={state.locals} />
          <Vars title="Globals" vars={state.globals} />
          <section>
            <h4 className="text-[10px] font-bold tracking-wider text-slate-500 uppercase">Pins</h4>
            <div className="grid grid-cols-4 gap-1">
              {state.pins.map((p) => (
                <span key={p.pinId} className={p.high ? 'text-emerald-300' : 'text-slate-500'}>
                  {p.label} {p.mode === 'pwm' ? `PWM ${p.duty}` : `${p.mode} ${p.high ? 1 : 0}`}
                </span>
              ))}
            </div>
          </section>
          <details>
            <summary className="cursor-pointer text-slate-500">Registers, pc = 0x{state.pc.toString(16)}</summary>
            <div className="grid grid-cols-4 gap-1 text-slate-300">
              {state.registers.map((r, i) => (
                <span key={i}>
                  x{i} {(r >>> 0).toString(16)}
                </span>
              ))}
            </div>
          </details>
        </div>
      )}
    </div>
  );
}
