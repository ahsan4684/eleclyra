import type { CircuitDocument } from '../engine/types.ts';
import { Bench, type CheckItem } from './bench.ts';
import type { Lesson } from './types.ts';

export interface CheckReport {
  passed: boolean;
  items: CheckItem[];
}

function missing(lesson: Lesson, doc: CircuitDocument): CheckReport | null {
  const have = new Set(doc.components.map((c) => c.id));
  const gone = lesson.parts.filter((p) => !have.has(p.id));
  if (gone.length === 0) return null;
  return {
    passed: false,
    items: [
      {
        label: 'Lesson parts are on the canvas',
        ok: false,
        detail: `Missing ${gone.map((p) => p.label).join(', ')}. Press "Open circuit" to load the lesson again.`,
      },
    ],
  };
}

const report = (items: CheckItem[]): CheckReport => ({
  passed: items.length > 0 && items.every((i) => i.ok),
  items,
});

/** Synchronous version (tests). */
export function checkLessonSync(lesson: Lesson, doc: CircuitDocument): CheckReport {
  const early = missing(lesson, doc);
  if (early) return early;
  const bench = new Bench(doc);
  for (const _ of lesson.check(bench)) {
    // run to completion
  }
  return report(bench.items);
}

/** UI version: gives the browser a turn every few tens of milliseconds. */
export async function checkLesson(lesson: Lesson, doc: CircuitDocument): Promise<CheckReport> {
  const early = missing(lesson, doc);
  if (early) return early;
  const bench = new Bench(doc);
  const started = performance.now();
  let lastYield = started;
  for (const _ of lesson.check(bench)) {
    const now = performance.now();
    if (now - started > 30_000) {
      bench.expect('Check finished in time', false, 'The check took too long for this circuit.');
      break;
    }
    if (now - lastYield > 30) {
      await new Promise((r) => setTimeout(r, 0));
      lastYield = performance.now();
    }
  }
  return report(bench.items);
}
