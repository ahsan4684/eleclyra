import { CatalogSearchEngine, type SearchQueryOptions, type SearchResponse } from './searchIndex.ts';
import type { CatalogPart } from './parametricGenerator.ts';

export type CatalogWorkerIn =
  | { type: 'search'; reqId: number; payload: SearchQueryOptions }
  | { type: 'register_parts'; parts: CatalogPart[] };

export type CatalogWorkerOut =
  | { type: 'ready'; totalCount: number }
  | { type: 'results'; reqId: number; payload: SearchResponse };

const engine = new CatalogSearchEngine();

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.postMessage({ type: 'ready', totalCount: engine.getTotalCount() } satisfies CatalogWorkerOut);

  // Index right after 'ready' so the first keystroke does not pay for it
  setTimeout(() => engine.warmUp(), 0);

  self.onmessage = (ev: MessageEvent<CatalogWorkerIn>) => {
    const msg = ev.data;
    if (msg.type === 'register_parts') {
      engine.registerParts(msg.parts);
      self.postMessage({ type: 'ready', totalCount: engine.getTotalCount() } satisfies CatalogWorkerOut);
    } else if (msg.type === 'search') {
      const res = engine.search(msg.payload);
      self.postMessage({
        type: 'results',
        reqId: msg.reqId,
        payload: res,
      } satisfies CatalogWorkerOut);
    }
  };
}
