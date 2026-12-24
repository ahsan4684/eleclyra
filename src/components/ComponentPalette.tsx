import { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ChevronDown,
  ChevronRight,
  Download,
  Globe,
  Layers,
  PanelLeftClose,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { resolveExternalParts } from '../catalog/externalResolver.ts';
import type { CatalogPart } from '../catalog/parametricGenerator.ts';
import { CatalogSearchEngine, type SearchResponse } from '../catalog/searchIndex.ts';
import { ALL_SUBCATEGORIES, CATALOG_TAXONOMY, SUBCATEGORY_BY_ID } from '../catalog/taxonomy.ts';
import type { CatalogWorkerIn, CatalogWorkerOut } from '../catalog/searchWorker.ts';
import { COMPONENT_CATALOG } from '../engine/catalog.ts';
import { parseCustomIcFile, serializeCustomIcFile } from '../engine/customIc/packager.ts';
import { LIMITS } from '../security/limits.ts';
import { parseJsonSafe } from '../security/safeJson.ts';
import type { ComponentCategory, ComponentType } from '../engine/types.ts';

const BASIC_PARTS: ReadonlyArray<readonly [ComponentType, string]> = [
  ['battery', 'Battery'],
  ['resistor', 'Resistor'],
  ['led', 'LED'],
  ['switch_spst', 'Switch'],
  ['pushbutton', 'Button'],
  ['ground', 'Ground'],
  ['capacitor', 'Capacitor'],
  ['potentiometer', 'Knob'],
  ['dc_motor', 'Motor'],
  ['dc_source', 'Power'],
  ['mcu_avr', 'Arduino'],
  ['dmm', 'Meter'],
];
import { useCircuitStore } from '../store/circuitStore.ts';
import { LEGACY_IC_SCHEMA } from '../store/legacyName.ts';

export function ComponentPalette() {
  const icUploadRef = useRef<HTMLInputElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const workerRef = useRef<Worker | null>(null);
  const fallbackEngineRef = useRef<CatalogSearchEngine | null>(null);
  const reqSeqRef = useRef(0);
  const reqKeyMapRef = useRef(new Map<number, string>());
  const autoExtTriedRef = useRef(new Set<string>());
  const prevCustomCountRef = useRef<number | null>(null);

  const [query, setQuery] = useState('');
  const [viewTab, setViewTab] = useState<'parts' | 'categories' | 'custom'>('parts');
  const [selectedDomain, setSelectedDomain] = useState<ComponentCategory | 'all'>('all');
  const [selectedSubcat, setSelectedSubcat] = useState<string | null>(null);
  const [expandedDomains, setExpandedDomains] = useState<Record<string, boolean>>({});
  const [settledSearchKey, setSettledSearchKey] = useState('|all|');

  const [searchResult, setSearchResult] = useState<SearchResponse>(() => {
    const engine = new CatalogSearchEngine();
    fallbackEngineRef.current = engine;
    return engine.search({ query: '', categoryFilter: 'all', subcategoryFilter: null, limit: 200 });
  });
  const [extBusy, setExtBusy] = useState(false);
  const [extStatus, setExtStatus] = useState('');
  const [icDropActive, setIcDropActive] = useState(false);
  const [icStatus, setIcStatus] = useState('');

  const tool = useCircuitStore((s) => s.tool);
  const placingType = useCircuitStore((s) => s.placingType);
  const placingPartLabel = useCircuitStore((s) => s.placingPartLabel);
  const placingCustomIcId = useCircuitStore((s) => s.placingCustomIcId);
  const customIcLibrary = useCircuitStore((s) => s.customIcLibrary);
  useEffect(() => {
    if (prevCustomCountRef.current !== null && customIcLibrary.length > prevCustomCountRef.current) {
      setViewTab('custom');
    }
    prevCustomCountRef.current = customIcLibrary.length;
  }, [customIcLibrary.length]);
  const setTool = useCircuitStore((s) => s.setTool);
  const setShowPalette = useCircuitStore((s) => s.setShowPalette);
  const setShowCustomIcStudio = useCircuitStore((s) => s.setShowCustomIcStudio);
  const importCustomIc = useCircuitStore((s) => s.importCustomIc);
  const deleteCustomIc = useCircuitStore((s) => s.deleteCustomIc);

  // Spin up FlexSearch catalog Web Worker cleanly on mount
  useEffect(() => {
    let w: Worker | null = null;
    try {
      w = new Worker(new URL('../catalog/searchWorker.ts', import.meta.url), { type: 'module' });
      workerRef.current = w;
      w.onmessage = (ev: MessageEvent<CatalogWorkerOut>) => {
        const msg = ev.data;
        if (msg.type === 'results' && msg.reqId === reqSeqRef.current) {
          setSearchResult(msg.payload);
          setSettledSearchKey(reqKeyMapRef.current.get(msg.reqId) ?? '');
        } else if (msg.type === 'ready') {
          setSearchResult((prev) => ({ ...prev, totalCatalogCount: msg.totalCount }));
        }
      };
    } catch {
      workerRef.current = null;
    }
    return () => {
      w?.terminate();
      workerRef.current = null;
    };
  }, []);

  const currentSearchKey = `${query.trim().toLowerCase()}|${selectedDomain}|${selectedSubcat ?? ''}`;

  // Re-run FlexSearch off-main-thread whenever query or category filter changes
  useEffect(() => {
    const reqId = ++reqSeqRef.current;
    reqKeyMapRef.current.set(reqId, currentSearchKey);
    const payload = {
      query,
      categoryFilter: selectedDomain,
      subcategoryFilter: selectedSubcat,
      limit: 300,
    };
    if (workerRef.current) {
      workerRef.current.postMessage({ type: 'search', reqId, payload } satisfies CatalogWorkerIn);
    } else if (fallbackEngineRef.current) {
      setSearchResult(fallbackEngineRef.current.search(payload));
      setSettledSearchKey(currentSearchKey);
    }
  }, [query, selectedDomain, selectedSubcat, currentSearchKey]);

  const filteredCustomIcs = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return customIcLibrary;
    return customIcLibrary.filter(
      (ic) =>
        ic.name.toLowerCase().includes(q) ||
        ic.shortName.toLowerCase().includes(q) ||
        ic.brainMode.toLowerCase().includes(q) ||
        ic.description.toLowerCase().includes(q),
    );
  }, [customIcLibrary, query]);

  const visibleParts = useMemo(
    () => searchResult.parts.filter((p) => p.archetype !== 'custom_ic'),
    [searchResult.parts],
  );

  const virtualizer = useVirtualizer({
    count: visibleParts.length,
    getScrollElement: () => listScrollRef.current,
    estimateSize: () => 56,
    overscan: 8,
  });

  const handleIcText = (txt: string, fileName?: string) => {
    try {
      const ic = parseCustomIcFile(txt);
      setTool('place', 'custom_ic', importCustomIc(ic));
      setIcStatus(`Loaded ${ic.name} (${ic.packageType.toUpperCase()})`);
    } catch (err) {
      setIcStatus(err instanceof Error ? err.message : `Invalid .ic.json (${fileName ?? 'file'})`);
    }
  };

  const handleQueryExternalDb = async (overrideQuery?: string) => {
    const q = (overrideQuery ?? query).trim();
    if (!q) {
      setExtStatus('Type an MPN (e.g. LM1117, BSS138, CH340G) first.');
      return;
    }
    setExtBusy(true);
    setExtStatus(`Resolving "${q}" via external catalog...`);
    try {
      const { parts, origin } = await resolveExternalParts(q);
      if (parts.length > 0) {
        if (workerRef.current) {
          workerRef.current.postMessage({ type: 'register_parts', parts } satisfies CatalogWorkerIn);
        }
        fallbackEngineRef.current?.registerParts(parts);
        setSearchResult((prev) => ({
          ...prev,
          parts: [
            ...parts,
            ...prev.parts.filter((p) => !parts.some((np) => np.id === p.id)),
          ],
          totalCatalogCount: prev.totalCatalogCount + parts.length,
        }));
        setViewTab('parts');
        setExtStatus(`Bound ${parts.length} external part(s) via ${origin}`);
      } else {
        setExtStatus(`No external parts found for "${q}"`);
      }
    } finally {
      setExtBusy(false);
    }
  };

  // Automatic debounced fallback to External MPN Resolver when local catalog returns 0 hits
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      if (!q && extStatus) setExtStatus('');
      return;
    }
    if (settledSearchKey !== currentSearchKey) return;
    if (visibleParts.length > 0 || extBusy) return;
    if (autoExtTriedRef.current.has(currentSearchKey)) return;

    const timer = window.setTimeout(() => {
      autoExtTriedRef.current.add(currentSearchKey);
      void handleQueryExternalDb(q);
    }, 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, settledSearchKey, currentSearchKey, visibleParts.length, extBusy]);

  const selectPartForPlacement = (part: CatalogPart) => {
    const labelTag = part.source === 'archetype' ? null : part.mpn.slice(0, 12);
    const propsArg = part.source === 'archetype' ? null : part.props;
    setTool('place', part.archetype, null, propsArg, labelTag);
  };

  return (
    <aside
      onDragOver={(e) => {
        if (e.dataTransfer?.types.includes('Files')) {
          e.preventDefault();
          e.stopPropagation();
          setIcDropActive(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIcDropActive(false);
      }}
      onDrop={async (e) => {
        const file = e.dataTransfer?.files?.[0];
        if (!file) return;
        if (file.name.endsWith('.ic.json') || file.name.endsWith('.json')) {
          e.preventDefault();
          e.stopPropagation();
          setIcDropActive(false);
          if (file.size > LIMITS.maxFileBytes) {
            setIcStatus(`${file.name} is too large to import`);
            return;
          }
          const txt = await file.text();
          try {
            const parsed = parseJsonSafe(txt) as Record<string, unknown>;
            if (parsed.schema === 'eleclyra.ic.v1' || parsed.schema === LEGACY_IC_SCHEMA || (parsed.pins && parsed.brainMode)) {
              handleIcText(txt, file.name);
            }
          } catch {
            setIcStatus(`Could not parse ${file.name}`);
          }
        }
      }}
      className={`glass-panel relative z-10 flex w-64 shrink-0 flex-col overflow-hidden rounded-xl border transition ${
        icDropActive
          ? 'border-cyan-400 shadow-[0_0_24px_rgba(0,240,255,0.35)]'
          : 'border-cyan-500/20 shadow-[0_8px_32px_rgba(0,0,0,0.6)]'
      }`}
    >
      {/* Top Header + Search Bar */}
      <div className="border-b border-slate-800/80 p-2.5">
        <div className="mb-2 flex items-center justify-between gap-1 whitespace-nowrap">
          <button
            type="button"
            onClick={() => setShowPalette(false)}
            aria-label="Hide component library"
            title="Hide component library"
            className="shrink-0 rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-cyan-200"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
          <div className="flex min-w-0 items-center gap-1">
            <span className="text-[11px] font-bold tracking-wide text-slate-300 uppercase">
              Library
            </span>
            <span
              data-testid="catalog-count-badge"
              className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[11px] text-cyan-300 tabular-nums"
              title={`Parts in the library, in ${ALL_SUBCATEGORIES.length} groups`}
            >
              {searchResult.totalCatalogCount.toLocaleString()} parts
            </span>
          </div>
          {tool === 'place' && placingType ? (
            <button
              type="button"
              onClick={() => setTool('select')}
              className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[11px] font-medium text-cyan-300 hover:bg-cyan-500/30"
            >
              Cancel (Esc)
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setShowCustomIcStudio(true)}
              title="Design your own chip"
              className="flex shrink-0 items-center gap-0.5 rounded border border-cyan-500/40 bg-cyan-500/15 px-1 py-0.5 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25"
            >
              <Plus className="h-3 w-3" /> Custom IC
            </button>
          )}
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-500" />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (viewTab !== 'parts' && viewTab !== 'custom') setViewTab('parts');
            }}
            placeholder="Search: LED, 4.7k, STM32, 555..."
            aria-label="Search components"
            className="w-full rounded-md border border-slate-700/80 bg-slate-950/75 py-1.5 pr-2.5 pl-8 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-cyan-400"
          />
        </div>

        {/* Navigation Tabs & Timing Telemetry */}
        <div className="mt-2 flex items-center justify-between gap-1 text-[11px]">
          <div className="flex flex-1 rounded-md border border-slate-800 bg-slate-950/60 p-0.5">
            <button
              type="button"
              onClick={() => setViewTab('parts')}
              className={`flex-1 rounded px-1.5 py-1 font-medium transition ${
                viewTab === 'parts' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Parts
            </button>
            <button
              type="button"
              onClick={() => setViewTab('categories')}
              className={`flex-1 rounded px-1.5 py-1 font-medium transition ${
                viewTab === 'categories' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              120+ Tree
            </button>
            <button
              type="button"
              onClick={() => setViewTab('custom')}
              className={`flex-1 rounded px-1.5 py-1 font-medium transition ${
                viewTab === 'custom' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              IC ({customIcLibrary.length})
            </button>
          </div>
          <button
            type="button"
            disabled={extBusy}
            onClick={() => void handleQueryExternalDb()}
            title="Resolve real-world KiCad / LCSC MPNs into physics models"
            className="flex items-center gap-1 rounded border border-indigo-500/40 bg-indigo-500/15 px-1.5 py-1 font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50"
          >
            <Globe className="h-3 w-3" />
            Ext
          </button>
        </div>

        {selectedSubcat && (
          <div className="mt-1.5 flex items-center justify-between rounded bg-cyan-500/10 px-2 py-1 text-[11px] text-cyan-200">
            <span className="truncate">{SUBCATEGORY_BY_ID[selectedSubcat]?.label ?? selectedSubcat}</span>
            <button
              type="button"
              onClick={() => setSelectedSubcat(null)}
              className="ml-1 font-bold text-cyan-300 hover:text-white"
            >
              ×
            </button>
          </div>
        )}

        {extStatus && (
          <div className="mt-1.5 truncate rounded bg-indigo-500/15 px-2 py-0.5 font-mono text-[11px] text-indigo-200">
            {extStatus}
          </div>
        )}
      </div>

      {/* One-click everyday parts, so a first-time user never has to know what to search for */}
      {viewTab === 'parts' && !query && !selectedSubcat && (
        <div className="border-b border-slate-800/80 px-2 py-2">
          <div className="mb-1 text-[11px] font-bold tracking-wider text-slate-400 uppercase">
            Basic building blocks
          </div>
          <div className="grid grid-cols-3 gap-1">
            {BASIC_PARTS.map(([type, name]) => (
              <button
                key={type}
                type="button"
                data-testid={`basic-${type}`}
                title={`Place a ${name}: click here, then click the board`}
                onClick={() => setTool('place', type)}
                className="rounded-md border border-slate-700/80 bg-slate-900/70 px-1 py-1.5 text-[11px] font-medium text-slate-200 hover:border-cyan-400/70 hover:text-cyan-200"
              >
                {name}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Tab 1: Virtualized High-Speed Search Results & Archetypes */}
      {viewTab === 'parts' && (
        <div ref={listScrollRef} className="scroller relative flex-1 overflow-y-auto px-2 py-1.5">
          {visibleParts.length === 0 ? (
            <div className="px-2 py-6 text-center text-xs text-slate-400">
              No local hits. Click <span className="font-semibold text-indigo-300">Ext</span> above to bind KiCad/LCSC parts!
            </div>
          ) : (
            <div
              style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative', width: '100%' }}
            >
              {virtualizer.getVirtualItems().map((vRow) => {
                const part = visibleParts[vRow.index]!;
                const def = COMPONENT_CATALOG[part.archetype];
                const isSelected =
                  tool === 'place' &&
                  placingType === part.archetype &&
                  ((part.source === 'archetype' && !placingPartLabel) || placingPartLabel === part.mpn.slice(0, 12));
                return (
                  <div
                    key={part.id}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                      paddingBottom: '4px',
                    }}
                  >
                    <button
                      type="button"
                      data-testid={`palette-part-${part.id}`}
                      onClick={() => selectPartForPlacement(part)}
                      title={part.description}
                      className={`group flex h-full w-full items-center justify-between rounded-md border px-2.5 py-1 text-left transition ${
                        isSelected
                          ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-200 shadow-[0_0_12px_rgba(0,240,255,0.16)]'
                          : part.source === 'synthetic'
                            ? 'border-amber-500/45 bg-amber-500/10 text-amber-100 hover:border-amber-400'
                            : part.source === 'external'
                              ? 'border-indigo-500/45 bg-indigo-500/10 text-indigo-100 hover:border-indigo-400'
                              : 'border-slate-800/80 bg-slate-900/50 text-slate-300 hover:border-cyan-500/40 hover:bg-slate-800/70'
                      }`}
                    >
                      <div className="min-w-0 flex-1 pr-1.5">
                        <div className="truncate text-xs font-medium">{part.name}</div>
                        <div className="truncate font-mono text-[11px] text-slate-400">
                          {part.mpn} · {part.packageName}
                          {part.source === 'synthetic' ? ' · AUTO-VAL' : part.source === 'external' ? ' · EXT-DB' : ''}
                        </div>
                      </div>
                      <span className="shrink-0 rounded bg-slate-950/90 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-cyan-300">
                        {def.shortName}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: 120+ Collapsible Category Taxonomy Tree */}
      {viewTab === 'categories' && (
        <div className="scroller flex-1 overflow-y-auto p-2">
          <button
            type="button"
            onClick={() => {
              setSelectedDomain('all');
              setSelectedSubcat(null);
              setViewTab('parts');
            }}
            className="mb-2 flex w-full items-center justify-between rounded-md border border-slate-800 bg-slate-900/60 px-2.5 py-1.5 text-xs font-medium text-cyan-300 hover:border-cyan-500/50"
          >
            <span className="flex items-center gap-1.5">
              <Layers className="h-3.5 w-3.5" /> All Domains ({ALL_SUBCATEGORIES.length} categories)
            </span>
          </button>

          {CATALOG_TAXONOMY.map((dom) => {
            const isOpen = Boolean(expandedDomains[dom.id]);
            return (
              <div key={dom.id} className="mb-1.5 rounded-lg border border-slate-800/80 bg-slate-950/40">
                <button
                  type="button"
                  onClick={() =>
                    setExpandedDomains((prev) => ({ ...prev, [dom.id]: !prev[dom.id] }))
                  }
                  className="flex w-full items-center justify-between px-2 py-1.5 text-left text-[11px] font-semibold text-slate-200 hover:bg-slate-800/50"
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <span
                      className="inline-block h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: dom.accentColor }}
                    />
                    <span className="truncate">{dom.label}</span>
                    <span className="font-mono text-[11px] text-slate-500">({dom.subcategories.length})</span>
                  </span>
                  {isOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  )}
                </button>

                {isOpen && (
                  <div className="space-y-0.5 border-t border-slate-800/70 p-1">
                    {dom.subcategories.map((sub) => (
                      <button
                        key={sub.id}
                        type="button"
                        onClick={() => {
                          setSelectedDomain(dom.id);
                          setSelectedSubcat(sub.id);
                          setViewTab('parts');
                        }}
                        className="flex w-full items-center justify-between rounded px-2 py-1 text-left text-[11px] text-slate-300 hover:bg-cyan-500/15 hover:text-cyan-200"
                      >
                        <span className="truncate">{sub.label}</span>
                        <span className="ml-1 shrink-0 font-mono text-[11px] text-slate-500">
                          {sub.archetypes.length}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Tab 3: User-Invented Custom ICs & `.ic.json` Library */}
      {viewTab === 'custom' && (
        <div className="scroller flex-1 overflow-y-auto p-2">
          <div className="mb-1.5 flex items-center justify-between px-1">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold text-cyan-300">
              <Sparkles className="h-3 w-3" /> User Custom ICs ({filteredCustomIcs.length})
            </span>
            <button
              type="button"
              onClick={() => icUploadRef.current?.click()}
              title="Import .ic.json Custom IC"
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-cyan-300"
            >
              <Upload className="h-3 w-3" /> .ic.json
            </button>
            <input
              ref={icUploadRef}
              type="file"
              accept=".ic.json,.json,application/json"
              aria-label="Import .ic.json Custom IC"
              className="hidden"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (file && file.size <= LIMITS.maxFileBytes) handleIcText(await file.text(), file.name);
                else if (file) setIcStatus(`${file.name} is too large to import`);
                e.target.value = '';
              }}
            />
          </div>

          {filteredCustomIcs.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-700/80 bg-slate-900/40 px-2.5 py-3 text-center text-[11px] text-slate-400">
              Drop a <span className="font-mono text-cyan-300">.ic.json</span> here or click{' '}
              <button
                type="button"
                onClick={() => setShowCustomIcStudio(true)}
                className="font-semibold text-cyan-300 underline hover:text-cyan-200"
              >
                + Custom IC
              </button>{' '}
              to invent custom chips from scratch.
            </div>
          ) : (
            <div className="space-y-1">
              {filteredCustomIcs.map((ic) => {
                const active = tool === 'place' && placingType === 'custom_ic' && placingCustomIcId === ic.id;
                return (
                  <div
                    key={ic.id}
                    className={`flex items-center justify-between rounded-md border px-2 py-1.5 transition ${
                      active
                        ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-200'
                        : 'border-slate-800/80 bg-slate-900/55 text-slate-300 hover:border-cyan-500/40'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setTool('place', 'custom_ic', ic.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="truncate text-xs font-medium">{ic.name}</div>
                      <div className="truncate font-mono text-[11px] text-slate-500">
                        {ic.packageType.toUpperCase()}-{ic.pins.length} · {ic.brainMode}
                      </div>
                    </button>
                    <div className="ml-1 flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        aria-label={`Export ${ic.name} as .ic.json`}
                        onClick={() => {
                          const blob = new Blob([serializeCustomIcFile(ic)], { type: 'application/json' });
                          const url = URL.createObjectURL(blob);
                          const a = window.document.createElement('a');
                          a.href = url;
                          a.download = `${ic.shortName.toLowerCase()}.ic.json`;
                          a.click();
                          URL.revokeObjectURL(url);
                        }}
                        className="rounded p-1 text-slate-500 hover:text-cyan-300"
                      >
                        <Download className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${ic.name}`}
                        onClick={() => deleteCustomIc(ic.id)}
                        className="rounded p-1 text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {icStatus && (
            <div role="status" aria-live="polite" className="mt-1.5 rounded bg-slate-900 px-2 py-1 font-mono text-[11px] text-cyan-300">
              {icStatus}
            </div>
          )}
        </div>
      )}

      <div className="flex items-center justify-between border-t border-slate-800/80 px-3 py-1.5 text-[11px] text-slate-400">
        <span>Click part → canvas · <kbd className="rounded bg-slate-800 px-1">R</kbd> rotate</span>
        <span className="font-mono text-emerald-400">{searchResult.elapsedMs.toFixed(1)}ms</span>
      </div>
    </aside>
  );
}
