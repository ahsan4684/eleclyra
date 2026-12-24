/** Runs an analysis in its own worker, with progress and cancel. */
import { useEffect, useRef, useState } from 'react';
import type { CircuitDocument } from '../engine/types.ts';
import type { AnalysisJob, AnalysisKind, AnalysisMessage, AnalysisResults } from './jobs.ts';

export interface JobState<K extends AnalysisKind> {
  running: boolean;
  progress: number;
  error: string | null;
  result: AnalysisResults[K] | null;
  /** The circuit the result was computed from, to flag stale results */
  doc: CircuitDocument | null;
  run: (job: Extract<AnalysisJob, { kind: K }>) => void;
  cancel: () => void;
}

export function useAnalysisJob<K extends AnalysisKind>(): JobState<K> {
  const worker = useRef<Worker | null>(null);
  const [state, setState] = useState<Pick<JobState<K>, 'running' | 'progress' | 'error' | 'result' | 'doc'>>({
    running: false,
    progress: 0,
    error: null,
    result: null,
    doc: null,
  });

  const stop = () => {
    worker.current?.terminate();
    worker.current = null;
  };
  useEffect(() => stop, []);

  const run = (job: Extract<AnalysisJob, { kind: K }>) => {
    stop();
    setState({ running: true, progress: 0, error: null, result: null, doc: null });
    const fail = (message: string) => {
      stop();
      setState({ running: false, progress: 0, error: message, result: null, doc: null });
    };
    try {
      const w = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
      worker.current = w;
      w.onerror = () => fail('The analysis worker could not run.');
      w.onmessage = (event: MessageEvent<AnalysisMessage>) => {
        const msg = event.data;
        if (msg.type === 'progress') setState((s) => ({ ...s, progress: msg.done }));
        else if (msg.type === 'error') fail(msg.message);
        else {
          stop();
          setState({ running: false, progress: 1, error: null, result: msg.result as AnalysisResults[K], doc: job.request.doc });
        }
      };
      w.postMessage(job);
    } catch (err) {
      fail(err instanceof Error ? err.message : 'The analysis could not start.');
    }
  };

  const cancel = () => {
    stop();
    setState((s) => ({ ...s, running: false }));
  };

  return { ...state, run, cancel };
}
