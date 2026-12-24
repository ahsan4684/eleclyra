import { ADVANCED_LESSONS } from './advanced.ts';
import { BEGINNER_LESSONS } from './beginner.ts';
import { INTERMEDIATE_LESSONS } from './intermediate.ts';
import { NEW_PART_LESSONS } from './newParts.ts';
import type { Lesson, LessonLevel } from './types.ts';

export type { Lesson, LessonLevel } from './types.ts';

export const LESSONS: Lesson[] = [...BEGINNER_LESSONS, ...NEW_PART_LESSONS, ...INTERMEDIATE_LESSONS, ...ADVANCED_LESSONS];

export const LEVELS: Array<{ id: LessonLevel; title: string }> = [
  { id: 'beginner', title: 'Beginner' },
  { id: 'intermediate', title: 'Intermediate' },
  { id: 'advanced', title: 'Advanced' },
];

export function searchLessons(query: string, lessons: Lesson[] = LESSONS): Lesson[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return lessons.filter((l) => {
    const text = `${l.title} ${l.topic} ${l.goal} ${l.level}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}
