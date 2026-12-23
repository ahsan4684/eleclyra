import { useSyncExternalStore } from 'react';

/** True while the CSS media query matches; false outside a browser */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** Below this the side panels become drawers that float over the board */
export const COMPACT_QUERY = '(max-width: 1023.98px)';
/** Wide enough for the Inspector to sit beside a second panel */
export const WIDE_QUERY = '(min-width: 1900px)';
