import { lazy, Suspense, type ReactNode } from 'react';
import { PanelRightClose, SlidersHorizontal } from 'lucide-react';
import { useCircuitStore, type RightTab } from '../store/circuitStore.ts';
import { PanelBoundary } from './PanelBoundary.tsx';
import { PropertyInspector } from './PropertyInspector.tsx';
import { RegisterInspector } from './RegisterInspector.tsx';
import { COMPACT_QUERY, useMediaQuery, WIDE_QUERY } from './useMediaQuery.ts';

const CodeStudioPanel = lazy(() => import('./CodeStudioPanel.tsx'));
const AiAssistantPanel = lazy(() => import('./AiAssistantPanel.tsx').then((m) => ({ default: m.AiAssistantPanel })));

const LABELS: Record<RightTab, string> = { inspector: 'Inspector', code: 'Code', ai: 'AI', regs: 'Regs' };

/**
 * The single right-hand slot. Inspector, Code, AI and Regs are tabs of it; open panels stay mounted when another
 * tab is in front, so editor drafts and AI answers survive. On very wide screens the Inspector gets its own column.
 * Below 1024px the slot is a drawer (bottom sheet on phones) over the board.
 */
export function RightDock({ onAiApplied }: { onAiApplied: () => void }) {
  const showCode = useCircuitStore((s) => s.showCodeStudio);
  const showAi = useCircuitStore((s) => s.showAiAssistant);
  const showRegs = useCircuitStore((s) => s.showRegisterInspector);
  const selectedLabel = useCircuitStore((s) =>
    s.selectedCompIds.length === 1
      ? s.document.components.find((c) => c.id === s.selectedCompIds[0])?.label
      : undefined,
  );
  const rightTab = useCircuitStore((s) => s.rightTab);
  const drawerOpen = useCircuitStore((s) => s.rightDrawerOpen);
  const setRightTab = useCircuitStore((s) => s.setRightTab);
  const setDrawerOpen = useCircuitStore((s) => s.setRightDrawerOpen);
  const compact = useMediaQuery(COMPACT_QUERY);
  const wide = useMediaQuery(WIDE_QUERY);

  const hasInspector = selectedLabel !== undefined;
  const tools: RightTab[] = [];
  if (showCode) tools.push('code');
  if (showAi) tools.push('ai');
  if (showRegs) tools.push('regs');

  const inspectorBeside = wide && hasInspector && tools.length > 0;
  const tabs: RightTab[] = hasInspector && !inspectorBeside ? ['inspector', ...tools] : tools;
  if (tabs.length === 0) return null;

  // on a phone or tablet a selection must not cover the board by itself: offer a button instead
  if (compact && !drawerOpen) {
    return (
      <button
        type="button"
        data-testid="open-right-panel"
        onClick={() => setDrawerOpen(true)}
        className="eleclyra-btn pointer-events-auto absolute top-16 right-0 z-20 border-cyan-500/40 bg-slate-950/90 text-cyan-200 shadow-lg"
      >
        <SlidersHorizontal className="h-3.5 w-3.5" />
        {hasInspector ? `Edit ${selectedLabel}` : 'Open panel'}
      </button>
    );
  }

  const active: RightTab = tabs.includes(rightTab) ? rightTab : tabs[tabs.length - 1]!;

  const panel = (id: RightTab, node: ReactNode) =>
    tabs.includes(id) && (
      <div key={id} role="tabpanel" aria-label={LABELS[id]} className="eleclyra-dock-body" hidden={active !== id}>
        <PanelBoundary name={`${LABELS[id]} panel`}>{node}</PanelBoundary>
      </div>
    );

  return (
    <div className="eleclyra-right pointer-events-auto flex min-h-0 gap-2.5">
      {inspectorBeside && (
        <div className="eleclyra-dock-body eleclyra-beside">
          <PanelBoundary name="Inspector panel">
            <PropertyInspector />
          </PanelBoundary>
        </div>
      )}
      <div className="eleclyra-dock flex min-h-0 flex-col gap-1.5">
        {(tabs.length > 1 || compact) && (
          <div className="glass-panel flex shrink-0 items-center gap-1 rounded-xl p-1">
            <div role="tablist" aria-label="Side panels" className="flex min-w-0 flex-1 gap-1">
              {tabs.map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active === id}
                  onClick={() => setRightTab(id)}
                  className={`flex-1 truncate rounded-lg px-2 py-1 text-xs font-semibold transition ${
                    active === id ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                  }`}
                >
                  {LABELS[id]}
                </button>
              ))}
            </div>
            {compact && (
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Hide side panel"
                title="Hide side panel"
                className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-cyan-200"
              >
                <PanelRightClose className="h-4 w-4" />
              </button>
            )}
          </div>
        )}
        {!inspectorBeside && panel('inspector', <PropertyInspector />)}
        {panel(
          'code',
          <Suspense
            fallback={
              <aside className="glass-panel flex items-center justify-center rounded-xl border border-purple-500/25 text-xs text-slate-400">
                Loading Monaco Code Studio...
              </aside>
            }
          >
            <CodeStudioPanel />
          </Suspense>,
        )}
        {panel(
          'ai',
          <Suspense
            fallback={
              <aside className="glass-panel flex items-center justify-center rounded-xl text-xs text-slate-400">
                Loading AI assistant...
              </aside>
            }
          >
            <AiAssistantPanel onApplied={onAiApplied} />
          </Suspense>,
        )}
        {panel('regs', <RegisterInspector />)}
      </div>
    </div>
  );
}
