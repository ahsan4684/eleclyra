import { describe, expect, it } from 'vitest';
import { parseProgress, useLessons } from '../../src/lessons/lessonsStore.ts';

describe('lesson progress', () => {
  it('ignores damaged stored data', () => {
    expect(parseProgress(null)).toEqual([]);
    expect(parseProgress('{oops')).toEqual([]);
    expect(parseProgress('{"done":5}')).toEqual([]);
    expect(parseProgress('{"done":["a","a",3,null]}')).toEqual(['a']);
  });

  it('marks and unmarks lessons without storage', () => {
    useLessons.getState().setDone('first-led', true);
    expect(useLessons.getState().done).toContain('first-led');
    useLessons.getState().setDone('first-led', false);
    expect(useLessons.getState().done).not.toContain('first-led');
  });
});
