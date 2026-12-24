const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Index to focus next when Tab would leave the dialog, or null to let the browser move on its own. */
export function wrapIndex(current: number, count: number, shift: boolean): number | null {
  if (count === 0) return null;
  if (shift) return current <= 0 ? count - 1 : null;
  return current === -1 || current === count - 1 ? 0 : null;
}

/** onKeyDown for a dialog: keeps Tab inside it. Esc is handled by the native <dialog>. */
export function trapTab(e: { key: string; shiftKey: boolean; currentTarget: HTMLElement; preventDefault: () => void }): void {
  if (e.key !== 'Tab') return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
  const next = wrapIndex(items.indexOf(document.activeElement as HTMLElement), items.length, e.shiftKey);
  if (next === null) return;
  e.preventDefault();
  items[next]?.focus();
}
