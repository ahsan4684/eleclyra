import { useId, useState, type KeyboardEvent } from 'react';
import { Activity, Binary, Columns2, LineChart, Maximize2, Minimize2, X } from 'lucide-react';
import { useCircuitStore } from '../store/circuitStore.ts';
import { LogicAnalyzerPanel } from './LogicAnalyzerPanel.tsx';
import { OscilloscopePanel } from './OscilloscopePanel.tsx';
import { SerialPlotter } from './instruments/SerialPlotter.tsx';

export function BottomInstrumentsDock() {
  const baseId = useId();
  const [packetCount, setPacketCount] = useState(0);
  // The plotter tab is local to the dock; the store only knows the two analyzers and their split view
  const [plotter, setPlotter] = useState(false);

  const showDock = useCircuitStore((s) => s.showInstrumentsDock);
  const activeTab = useCircuitStore((s) => s.activeInstrumentTab);
  const dockHeight = useCircuitStore((s) => s.instrumentDockHeight);
  const probes = useCircuitStore((s) => s.document.probes);
  const logicChannels = useCircuitStore((s) => s.logicChannels);

  const setShowDock = useCircuitStore((s) => s.setShowInstrumentsDock);
  const setStoreTab = useCircuitStore((s) => s.setActiveInstrumentTab);
  const setDockHeight = useCircuitStore((s) => s.setInstrumentDockHeight);

  if (!showDock) return null;

  const setActiveTab = (tab: 'oscilloscope' | 'analyzer' | 'split') => {
    setPlotter(false);
    setStoreTab(tab);
  };

  const activeProbesCount = probes.filter((p) => p.enabled && p.targetKey).length;
  const tabs: Array<'oscilloscope' | 'analyzer' | 'split'> = ['oscilloscope', 'analyzer', 'split'];

  const handleTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = tabs.indexOf(activeTab);
    if (idx < 0) return;
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = tabs.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      const targetTab = tabs[nextIdx]!;
      setActiveTab(targetTab);
      const nextBtn = window.document.getElementById(`${baseId}-${targetTab}`);
      nextBtn?.focus();
    }
  };

  const heightClass =
    dockHeight === 'tall'
      ? activeTab === 'split'
        ? 'h-[26rem]'
        : 'h-80'
      : activeTab === 'split'
        ? 'h-80'
        : 'h-60';

  return (
    <section
      aria-label="Virtual Lab Instruments"
      className={`glass-panel @container z-10 flex max-h-[40vh] shrink-0 flex-col overflow-hidden rounded-xl border border-cyan-500/25 shadow-[0_8px_32px_rgba(0,0,0,0.65)] transition-[height] duration-150 ${heightClass}`}
    >
      {/* Dock Header + ARIA Tablist */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/60 px-2.5">
        <div
          role="tablist"
          aria-label="Virtual Lab Instruments"
          onKeyDown={handleTabKeyDown}
          className="flex min-w-0 flex-nowrap items-center gap-1 overflow-x-auto [scrollbar-width:none] @max-xl:[&_svg]:hidden @max-xl:[&_button]:px-1.5 @max-md:[&_button>span+span]:hidden"
        >
          <button
            type="button"
            id={`${baseId}-oscilloscope`}
            role="tab"
            aria-selected={!plotter && activeTab === 'oscilloscope'}
            tabIndex={!plotter && activeTab === 'oscilloscope' ? 0 : -1}
            onClick={() => setActiveTab('oscilloscope')}
            className={`eleclyra-tab flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold transition ${
              activeTab === 'oscilloscope'
                ? 'text-cyan-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            <span>Oscilloscope</span>
            <span className="rounded-full bg-slate-800 px-1.5 py-0.2 font-mono text-[11px] text-cyan-300 tabular-nums">
              {activeProbesCount}ch
            </span>
          </button>

          <button
            type="button"
            id={`${baseId}-analyzer`}
            role="tab"
            aria-selected={!plotter && activeTab === 'analyzer'}
            tabIndex={!plotter && activeTab === 'analyzer' ? 0 : -1}
            onClick={() => setActiveTab('analyzer')}
            className={`eleclyra-tab flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold transition ${
              activeTab === 'analyzer'
                ? 'text-emerald-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Binary className="h-3.5 w-3.5" />
            <span>Logic Analyzer</span>
            <span className="rounded-full bg-slate-800 px-1.5 py-0.2 font-mono text-[11px] text-emerald-300 tabular-nums">
              {packetCount > 0 ? `${packetCount} pkt` : `${logicChannels.length} pin`}
            </span>
          </button>

          <button
            type="button"
            id={`${baseId}-split`}
            role="tab"
            aria-selected={!plotter && activeTab === 'split'}
            tabIndex={!plotter && activeTab === 'split' ? 0 : -1}
            onClick={() => setActiveTab('split')}
            className={`eleclyra-tab flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold transition ${
              activeTab === 'split'
                ? 'text-purple-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Columns2 className="h-3.5 w-3.5" />
            <span>Dual Split</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={plotter}
            onClick={() => setPlotter(true)}
            className={`eleclyra-tab flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap transition ${
              plotter ? 'text-amber-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <LineChart className="h-3.5 w-3.5" />
            <span>Serial Plotter</span>
          </button>
        </div>

        <div className="flex items-center gap-1 py-1">
          <button
            type="button"
            onClick={() => setDockHeight(dockHeight === 'compact' ? 'tall' : 'compact')}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-cyan-300"
            title={dockHeight === 'compact' ? 'Expand Instrument Dock' : 'Compact Instrument Dock'}
            aria-label={dockHeight === 'compact' ? 'Expand Instrument Dock' : 'Compact Instrument Dock'}
          >
            {dockHeight === 'compact' ? (
              <Maximize2 className="h-3.5 w-3.5" />
            ) : (
              <Minimize2 className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setShowDock(false)}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            title="Minimize Bottom Instruments Dock"
            aria-label="Close Virtual Lab Instruments"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Dock Body: Oscilloscope / Logic Analyzer / Split Stack */}
      <div className="flex min-h-0 flex-1 flex-col">
        {plotter && (
          <div role="tabpanel" className="flex min-h-0 flex-1 flex-col">
            <SerialPlotter />
          </div>
        )}

        {!plotter && activeTab === 'oscilloscope' && (
          <div
            role="tabpanel"
            aria-labelledby={`${baseId}-oscilloscope`}
            className="flex min-h-0 flex-1 flex-col"
          >
            <OscilloscopePanel embedded />
          </div>
        )}

        {!plotter && activeTab === 'analyzer' && (
          <div
            role="tabpanel"
            aria-labelledby={`${baseId}-analyzer`}
            className="flex min-h-0 flex-1 flex-col"
          >
            <LogicAnalyzerPanel embedded onPacketCountChange={setPacketCount} />
          </div>
        )}

        {!plotter && activeTab === 'split' && (
          <div
            role="tabpanel"
            aria-labelledby={`${baseId}-split`}
            className="flex min-h-0 flex-1 flex-col divide-y divide-slate-800/80"
          >
            <div className="flex min-h-0 flex-1 flex-col">
              <OscilloscopePanel embedded />
            </div>
            <div className="flex min-h-0 flex-1 flex-col">
              <LogicAnalyzerPanel embedded onPacketCountChange={setPacketCount} />
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
