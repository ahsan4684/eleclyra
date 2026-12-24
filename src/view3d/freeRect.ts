import { useEffect, useState, type RefObject } from 'react';
import type { ScreenRect } from './framing.ts';

/**
 * The part of the 3D canvas no floating panel covers: the empty spacer between the drawing tools and the hint bar
 * inside the app's `[data-canvas-aperture]` column. Falls back to the column, then the whole canvas, when the
 * window is too small for that to be useful.
 */
export function measureFreeRect(host: Element): ScreenRect {
  const own = host.getBoundingClientRect();
  const full = { x: 0, y: 0, width: own.width, height: own.height };
  const column = document.querySelector('[data-canvas-aperture]');
  if (!column) return full;
  const usable = (el: Element | null): ScreenRect | null => {
    const r = el?.getBoundingClientRect();
    if (!r || r.width < 220 || r.height < 140) return null;
    return { x: r.left - own.left, y: r.top - own.top, width: r.width, height: r.height };
  };
  return usable(column.querySelector(':scope > .flex-1')) ?? usable(column) ?? full;
}

/** Same rectangle as state, following panels opening, closing and resizing. */
export function useFreeRect(host: RefObject<HTMLElement | null>): ScreenRect | null {
  const [rect, setRect] = useState<ScreenRect | null>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const update = () => {
      const next = measureFreeRect(el);
      setRect((prev) =>
        prev && prev.x === next.x && prev.y === next.y && prev.width === next.width && prev.height === next.height
          ? prev
          : next,
      );
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    const column = document.querySelector('[data-canvas-aperture]');
    if (column) {
      ro.observe(column);
      for (const child of column.children) ro.observe(child);
    }
    return () => ro.disconnect();
  }, [host]);
  return rect;
}
