import { useEffect, useRef } from 'react';

/**
 * Remembers the element that had focus when a dialog opened and gives
 * focus back to it when the dialog closes or unmounts.
 */
export function useReturnFocus(open: boolean): void {
  const priorRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    priorRef.current = active instanceof HTMLElement ? active : null;
    return () => {
      const prior = priorRef.current;
      priorRef.current = null;
      if (prior && prior.isConnected && typeof prior.focus === 'function') {
        prior.focus();
      }
    };
  }, [open]);
}
