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

describe('a wrong answer does not pass', () => {
  it.each(LESSONS.map((l) => [l.id, l] as const))(
    '%s fails without its wires',
    (_id, lesson) => {
      expect(checkLessonSync(lesson, { ...buildLessonDocument(lesson), wires: [] }).passed).toBe(false);
    },
    60_000,
  );

  it('first-led still passes with the 1000 ohm resistor its steps ask for', () => {
    const lesson = LESSONS.find((l) => l.id === 'first-led')!;
    const doc = buildLessonDocument(lesson);
    doc.components.find((c) => c.id === 'r1')!.props.resistance = 1000;
    expect(checkLessonSync(lesson, doc).passed).toBe(true);
  });
});
