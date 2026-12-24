import { Component, type ErrorInfo, type ReactNode } from 'react';
import { isChunkLoadError } from '../help/recovery.ts';

interface Props {
  /** What stopped, e.g. "Code studio" */
  name: string;
  children: ReactNode;
  /** Dialogs and overlays: show the message above the board */
  floating?: boolean;
  onClose?: () => void;
}

const BTN = 'rounded-md border border-slate-600 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 hover:border-cyan-400';

/** Keeps a crash inside one panel: the board and the other panels stay usable. */
export class PanelBoundary extends Component<Props, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(error, info.componentStack);
  }

  private retry = () => this.setState({ error: null });

  private close = () => {
    this.props.onClose?.();
    this.retry();
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const { name, floating, onClose } = this.props;
    return (
      <div
        role="alert"
        className={`glass-panel pointer-events-auto space-y-2 rounded-xl border border-rose-500/50 bg-slate-950 p-3 text-sm text-slate-200 ${
          floating ? 'fixed top-1/3 left-1/2 z-50 w-80 max-w-[90vw] -translate-x-1/2' : ''
        }`}
      >
        <p>
          {name} {isChunkLoadError(error) ? 'could not be downloaded. Check your connection, then reload.' : 'stopped working.'} Your
          circuit is still here.
        </p>
        <div className="flex gap-2">
          <button type="button" className={BTN} onClick={this.retry}>
            Try again
          </button>
          {onClose && (
            <button type="button" className={BTN} onClick={this.close}>
              Close
            </button>
          )}
        </div>
      </div>
    );
  }
}
