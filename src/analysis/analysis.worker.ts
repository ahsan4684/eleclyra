/** Worker entry: runs one analysis off the UI thread. The UI cancels by terminating the worker. */
import { lockdownRealm } from '../security/realmLockdown.ts';
import { runJob, type AnalysisJob, type AnalysisMessage } from './jobs.ts';

// Same hardening as the simulation worker: the analyses never need the network or dynamic code.
lockdownRealm(globalThis as unknown as Record<string, unknown>);

const post = (msg: AnalysisMessage) => self.postMessage(msg);

self.onmessage = (event: MessageEvent<AnalysisJob>) => {
  try {
    post({ type: 'done', result: runJob(event.data, (done) => post({ type: 'progress', done })) });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : 'The analysis failed.' });
  }
};
