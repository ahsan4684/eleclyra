import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Cpu, Search, X } from 'lucide-react';
import { REGISTER_BIT_NAMES } from '../engine/mcu/registerMaps.ts';
import { isMcuComponentType } from '../engine/mcu/registry.ts';
import type { McuRegisterEntry } from '../engine/types.ts';
import { useCircuitStore } from '../store/circuitStore.ts';

type Radix = 'hex' | 'dec' | 'bin';

const FLASH_MS = 700;

function fmt(value: number, width: number, radix: Radix): string {
  const v = value >>> 0;
  if (radix === 'dec') return String(width === 32 ? v : v & ((1 << width) - 1));
  if (radix === 'bin') return v.toString(2).padStart(width, '0');
  return `0x${v.toString(16).toUpperCase().padStart(width / 4, '0')}`;
}

const fmtAddr = (addr: number): string =>
  addr < 0 ? '—' : `0x${addr.toString(16).toUpperCase().padStart(addr > 0xffff ? 8 : 4, '0')}`;

const BitRow = memo(function BitRow({ entry }: { entry: McuRegisterEntry }) {
  const names = REGISTER_BIT_NAMES[entry.name];
  const bits = Math.min(entry.width, 8);
  return (
    <div className="flex gap-0.5 px-2 pt-1 pb-1.5" data-testid={`bits-${entry.name}`}>
      {Array.from({ length: bits }, (_, i) => bits - 1 - i).map((b) => {
        const on = ((entry.value >>> b) & 1) === 1;
        const label = names?.[b];
        return (
          <div
            key={b}
            title={`bit ${b}${label ? ` · ${label}` : ' · reserved'} = ${on ? 1 : 0}`}
            className={`flex min-w-0 flex-1 flex-col items-center rounded border px-0.5 py-0.5 text-[11px] leading-tight ${
              on
                ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200'
                : 'border-slate-700/70 bg-slate-950/70 text-slate-500'
            }`}
          >
            <span className="font-mono text-[11px] font-bold">{on ? 1 : 0}</span>
            <span className="max-w-full truncate">{label || `b${b}`}</span>
          </div>
        );
      })}
    </div>
  );
});

export function RegisterInspector() {
  const show = useCircuitStore((s) => s.showRegisterInspector);
  const setShow = useCircuitStore((s) => s.setShowRegisterInspector);
  const components = useCircuitStore((s) => s.document.components);
  const selectedCompIds = useCircuitStore((s) => s.selectedCompIds);
  const mcuStates = useCircuitStore((s) => s.mcuStates);

  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const [radix, setRadix] = useState<Radix>('hex');
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const mcus = useMemo(() => components.filter((c) => isMcuComponentType(c.type)), [components]);
  const selectedMcu = mcus.find((c) => selectedCompIds.includes(c.id));
  const target = selectedMcu ?? mcus.find((c) => c.id === pinnedId) ?? mcus[0] ?? null;
  const tel = target ? mcuStates[target.id] : undefined;
  const regMap = tel?.regMap;

  // Track when each register last changed, so changed values flash
  const prev = useRef<{ id: string | null; values: Map<string, number>; changedAt: Map<string, number> }>({
    id: null,
    values: new Map(),
    changedAt: new Map(),
  });
  const now = performance.now();
  if (prev.current.id !== (target?.id ?? null)) {
    prev.current = { id: target?.id ?? null, values: new Map(), changedAt: new Map() };
  }
  if (regMap) {
    for (const r of regMap) {
      const key = `${r.group}/${r.name}`;
      const old = prev.current.values.get(key);
      if (old !== undefined && old !== r.value) prev.current.changedAt.set(key, now);
      prev.current.values.set(key, r.value);
    }
  }

  // Re-render shortly after a flash starts so the highlight fades even when values stop changing
  const [, force] = useState(0);
  useEffect(() => {
    if (!show) return;
    const id = window.setTimeout(() => force((n) => n + 1), FLASH_MS + 50);
    return () => window.clearTimeout(id);
  });

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out = new Map<string, McuRegisterEntry[]>();
    for (const r of regMap ?? []) {
      if (q && !(r.name.toLowerCase().includes(q) || r.group.toLowerCase().includes(q) || fmtAddr(r.addr).toLowerCase().includes(q))) {
        continue;
      }
      const list = out.get(r.group) ?? [];
      list.push(r);
      out.set(r.group, list);
    }
    return out;
  }, [regMap, query]);

  if (!show) return null;

  const total = regMap?.length ?? 0;
  const toggle = (set: Set<string>, key: string, apply: (s: Set<string>) => void) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    apply(next);
  };

  return (
    <aside
      data-testid="register-inspector"
      className="glass-panel flex h-full w-[360px] shrink-0 flex-col overflow-hidden rounded-xl border border-amber-500/30 shadow-[0_8px_32px_rgba(0,0,0,0.6)]"
    >
      <header className="flex items-center justify-between gap-2 border-b border-slate-700/60 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Cpu className="h-4 w-4 shrink-0 text-amber-300" />
          <div className="min-w-0 leading-tight">
            <div className="text-xs font-bold tracking-wider text-amber-200 uppercase">Register Inspector</div>
            <div className="truncate font-mono text-[11px] text-slate-400">
              {target ? `${target.label} · ${tel?.arch ?? '…'} · ${total} registers` : 'no microcontroller in circuit'}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShow(false)}
          aria-label="Close register inspector"
          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
        >
          <X className="h-4 w-4" />
        </button>
      </header>

      {mcus.length > 1 && (
        <div className="flex gap-1 border-b border-slate-800 px-2 py-1.5">
          {mcus.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setPinnedId(m.id)}
              className={`rounded px-2 py-0.5 font-mono text-[11px] ${
                target?.id === m.id ? 'bg-amber-500/25 text-amber-100' : 'bg-slate-900 text-slate-400 hover:text-slate-200'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      )}

      <div className="flex items-center gap-2 border-b border-slate-800 px-2 py-1.5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1.5 left-2 h-3 w-3 text-slate-500" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, peripheral or address…"
            aria-label="Search registers"
            className="w-full rounded border border-slate-700 bg-slate-950/80 py-1 pr-2 pl-7 text-[11px] text-slate-200 outline-none placeholder:text-slate-600 focus:border-amber-400/60"
          />
        </div>
        <div className="flex overflow-hidden rounded border border-slate-700 text-[11px] font-semibold">
          {(['hex', 'dec', 'bin'] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRadix(r)}
              aria-pressed={radix === r}
              className={`px-1.5 py-1 uppercase ${radix === r ? 'bg-amber-500/25 text-amber-100' : 'bg-slate-900 text-slate-400 hover:text-slate-200'}`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      <div className="scroller min-h-0 flex-1 overflow-y-auto">
        {!target && (
          <div className="p-4 text-center text-[11px] text-slate-500">
            Place a microcontroller (ATmega328P, RP2040, RV32, ESP32, STM32 …) to inspect its live registers.
          </div>
        )}
        {target && !regMap && (
          <div className="p-4 text-center text-[11px] text-slate-500">Waiting for simulation snapshot… press Play.</div>
        )}
        {Array.from(groups.entries()).map(([group, rows]) => {
          const isCollapsed = collapsed.has(group) && !query;
          return (
            <section key={group} data-testid={`reg-group-${group}`}>
              <button
                type="button"
                onClick={() => toggle(collapsed, group, setCollapsed)}
                className="sticky top-0 z-10 flex w-full items-center gap-1 border-b border-slate-800 bg-slate-900/95 px-2 py-1 text-left text-[11px] font-bold tracking-wider text-slate-300 uppercase hover:bg-slate-800"
              >
                {isCollapsed ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                {group}
                <span className="ml-auto font-mono text-slate-500">{rows.length}</span>
              </button>
              {!isCollapsed &&
                rows.map((r) => {
                  const key = `${r.group}/${r.name}`;
                  const changed = now - (prev.current.changedAt.get(key) ?? -1e9) < FLASH_MS;
                  const hasBits = Boolean(REGISTER_BIT_NAMES[r.name]);
                  const open = expanded.has(key);
                  return (
                    <div key={key} data-testid={`reg-${r.name}`} className="border-b border-slate-800/60">
                      <button
                        type="button"
                        disabled={!hasBits && r.width !== 8}
                        onClick={() => toggle(expanded, key, setExpanded)}
                        className={`grid w-full grid-cols-[1fr_auto_auto] items-center gap-2 px-2 py-0.5 text-left font-mono text-[11px] tabular-nums ${
                          changed ? 'bg-amber-400/20' : 'hover:bg-slate-800/60'
                        }`}
                      >
                        <span className="truncate text-slate-200">{r.name}</span>
                        <span className="text-[11px] text-slate-500">{fmtAddr(r.addr)}</span>
                        <span className={`min-w-[5.5ch] text-right ${changed ? 'text-amber-200' : 'text-cyan-300'}`}>
                          {fmt(r.value, r.width, radix)}
                        </span>
                      </button>
                      {open && (hasBits || r.width === 8) && <BitRow entry={r} />}
                    </div>
                  );
                })}
            </section>
          );
        })}
        {target && regMap && groups.size === 0 && (
          <div className="p-4 text-center text-[11px] text-slate-500">No registers match “{query}”.</div>
        )}
      </div>
    </aside>
  );
}

export default RegisterInspector;
