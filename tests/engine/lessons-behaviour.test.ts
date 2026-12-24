import { describe, expect, it } from 'vitest';
import { LESSONS } from '../../src/lessons/index.ts';
import { buildLessonDocument } from '../../src/lessons/layout.ts';
import { checkLessonSync } from '../../src/lessons/runCheck.ts';

describe('every lesson circuit does what its lesson says', () => {
  it.each(LESSONS.map((l) => [l.id, l] as const))(
    '%s',
    (_id, lesson) => {
      const report = checkLessonSync(lesson, buildLessonDocument(lesson));
      expect(report.items.filter((i) => !i.ok)).toEqual([]);
      expect(report.passed).toBe(true);
    },
    60_000,
  );
});
