import { Component, type ErrorInfo, type ReactNode } from 'react';
import { saveFile } from '../files/fileLibrary.ts';
import { isChunkLoadError, recoveryFileName, recoveryJson } from '../help/recovery.ts';
import { useCircuitStore } from '../store/circuitStore.ts';

interface ErrorBoundaryProps {
  children: ReactNode;
  /** `app` covers the screen and offers to rescue the circuit; `view3d` sits behind the panels and offers 2D */
  variant?: 'app' | 'view3d';
}

interface State {
  error: Error | null;
  note: string;
}

const BTN = 'rounded-md border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-slate-100 hover:border-cyan-400';

export class ErrorBoundary extends Component<ErrorBoundaryProps, State> {
  state: State = { error: null, note: '' };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(error, info.componentStack);
  }

  private download = () => {
    try {
      const doc = useCircuitStore.getState().document;
      const url = URL.createObjectURL(new Blob([recoveryJson(doc)], { type: 'application/json' }));
      const a = window.document.createElement('a');
      a.href = url;
      a.download = recoveryFileName(doc.name);
      a.click();
      URL.revokeObjectURL(url);
      this.setState({ note: 'Circuit downloaded.' });
    } catch {
      this.setState({ note: 'The circuit could not be downloaded.' });
    }
  };

  private saveInBrowser = () => {
    try {
      const doc = useCircuitStore.getState().document;
      const res = saveFile(window.localStorage, `Recovered: ${doc.name}`, recoveryJson(doc));
      this.setState({ note: res.ok ? `Saved as "${res.file.name}". Open it from Files after reloading.` : res.error });
    } catch {
      this.setState({ note: 'This browser blocks saving. Download the circuit instead.' });
    }
  };

  render() {
    const { error, note } = this.state;
    if (!error) return this.props.children;
    const offline = isChunkLoadError(error);

    if (this.props.variant === 'view3d') {
      return (
        <div role="alert" className="absolute inset-0 z-0 flex flex-col items-center justify-center gap-3 bg-[#05080f] px-6 text-center">
          <p className="max-w-sm text-sm text-slate-200">
            {offline ? 'The 3D view could not be downloaded. Check your connection, then reload.' : 'The 3D view stopped. It needs WebGL with hardware acceleration.'}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className={BTN}
              onClick={() => {
                useCircuitStore.getState().setViewMode('2d');
                this.setState({ error: null });
              }}
            >
              Back to 2D
            </button>
          </div>
        </div>
      );
    }

    return (
      <main role="alert" className="flex min-h-screen w-screen items-center justify-center bg-[#05080f] p-4 text-slate-100">
        <div className="w-full max-w-md space-y-3 rounded-xl border border-rose-500/50 bg-slate-950 p-5">
          <h1 className="text-lg font-bold">Something went wrong</h1>
          <p className="text-sm text-slate-300">
            {offline ? 'Part of the app could not be downloaded.' : 'The screen stopped working.'} Keep a copy of your circuit first: reloading does not keep the board.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" autoFocus className={BTN} onClick={this.download}>
              Download my circuit
            </button>
            <button type="button" className={BTN} onClick={this.saveInBrowser}>
              Save in browser
            </button>
            <button
              type="button"
              className={BTN}
              onClick={() => {
                // a crash in the 3D view must not come back on every load
                try {
                  window.localStorage.setItem('eleclyra.viewMode', '2d');
                } catch {
                  // storage blocked
                }
                window.location.reload();
              }}
            >
              Reload
            </button>
          </div>
          <p role="status" className="text-sm text-emerald-300">
            {note}
          </p>
          <details className="text-xs text-slate-400">
            <summary className="cursor-pointer">Error details</summary>
            <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap">{error.message}</pre>
          </details>
        </div>
      </main>
    );
  }
}
