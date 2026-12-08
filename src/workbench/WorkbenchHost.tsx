import { lazy, Suspense } from 'react';
import { useBenchStore } from './benchStore.ts';

const Workbench = lazy(() => import('./Workbench.tsx'));

/** Mounts the workbench screen only while it is open. */
export function WorkbenchHost() {
  const open = useBenchStore((s) => s.open);
  return open ? (
    <Suspense fallback={null}>
      <Workbench />
    </Suspense>
  ) : null;
}
