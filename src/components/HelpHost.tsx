import { lazy, Suspense, useEffect, useState } from 'react';
import { OPEN_HELP_EVENT } from '../help/events.ts';
import { OnboardingTour } from './OnboardingTour.tsx';

// the guide text downloads the first time help is opened
const HelpCenter = lazy(() => import('./HelpCenter.tsx').then((m) => ({ default: m.HelpCenter })));

/** Mount once in the app: shows the guide on `openHelp()` and runs the first-visit tour. */
export function HelpHost() {
  const [help, setHelp] = useState<{ section?: string } | null>(null);
  const [tourRequest, setTourRequest] = useState(0);

  useEffect(() => {
    const open = (e: Event) => {
      const detail = (e as CustomEvent<unknown>).detail;
      setHelp({ section: typeof detail === 'string' ? detail : undefined });
    };
    window.addEventListener(OPEN_HELP_EVENT, open);
    return () => window.removeEventListener(OPEN_HELP_EVENT, open);
  }, []);

  return (
    <>
      {help && (
        <Suspense fallback={null}>
          <HelpCenter
            initialSectionId={help.section}
            onClose={() => setHelp(null)}
            onStartTour={() => {
              setHelp(null);
              setTourRequest((n) => n + 1);
            }}
          />
        </Suspense>
      )}
      <OnboardingTour request={tourRequest} />
    </>
  );
}
