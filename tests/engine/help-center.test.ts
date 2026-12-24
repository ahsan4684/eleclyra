import { describe, expect, it } from 'vitest';
import { wrapIndex } from '../../src/help/a11y.ts';
import { HELP_SECTIONS } from '../../src/help/content.ts';
import { isChunkLoadError, recoveryFileName, recoveryJson } from '../../src/help/recovery.ts';
import { searchHelp } from '../../src/help/search.ts';
import { markTourDone, placeCard, shouldAutoStartTour, TOUR_DONE_KEY } from '../../src/help/tour.ts';
import { PRESET_CIRCUITS } from '../../src/engine/presets.ts';
import { parseCircuitFile } from '../../src/types/circuit.ts';

describe('user guide', () => {
  it('has unique ids and finds sections by any word, title matches first', () => {
    expect(new Set(HELP_SECTIONS.map((s) => s.id)).size).toBe(HELP_SECTIONS.length);
    expect(searchHelp(HELP_SECTIONS, '')).toHaveLength(HELP_SECTIONS.length);
    expect(searchHelp(HELP_SECTIONS, 'Multimeter')[0]!.id).toBe('meter');
    expect(searchHelp(HELP_SECTIONS, 'arduino hex').map((s) => s.id)).toContain('code');
    expect(searchHelp(HELP_SECTIONS, 'zzzz')).toEqual([]);
  });
});

describe('tour', () => {
  const storage = (value: string | null) => ({ getItem: () => value });

  it('runs once for people and never under automation', () => {
    expect(shouldAutoStartTour({ search: '', webdriver: false, storage: storage(null) })).toBe(true);
    expect(shouldAutoStartTour({ search: '', webdriver: false, storage: storage('1') })).toBe(false);
    expect(shouldAutoStartTour({ search: '', webdriver: true, storage: storage(null) })).toBe(false);
    expect(shouldAutoStartTour({ search: '?e2e=1', webdriver: false, storage: storage(null) })).toBe(false);
    expect(shouldAutoStartTour({ search: '', webdriver: false, storage: null })).toBe(false);
    expect(shouldAutoStartTour({ search: '?tour=1', webdriver: true, storage: storage('1') })).toBe(true);
  });

  it('remembers being finished', () => {
    const saved: string[] = [];
    markTourDone({ setItem: (k: string, v: string) => saved.push(`${k}=${v}`) });
    expect(saved).toEqual([`${TOUR_DONE_KEY}=1`]);
  });

  it('keeps the card inside the window', () => {
    const view = { width: 400, height: 700 };
    const card = { width: 288, height: 160 };
    for (const target of [null, { left: 0, top: 0, width: 40, height: 40 }, { left: 370, top: 660, width: 30, height: 30 }, { left: 0, top: 0, width: 260, height: 700 }]) {
      const at = placeCard(target, card, view);
      expect(at.left).toBeGreaterThanOrEqual(8);
      expect(at.left + card.width).toBeLessThanOrEqual(view.width);
      expect(at.top).toBeGreaterThanOrEqual(8);
      expect(at.top + card.height).toBeLessThanOrEqual(view.height);
    }
  });
});

describe('recovery and focus', () => {
  it('writes a circuit the importer opens again', () => {
    const doc = PRESET_CIRCUITS[0]!.document;
    const back = parseCircuitFile(recoveryJson(doc)).document;
    expect(back.components).toHaveLength(doc.components.length);
    expect(recoveryFileName('  My / Board!  ')).toBe('my-board-recovered.circuit.json');
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: x'))).toBe(true);
    expect(isChunkLoadError(new Error('boom'))).toBe(false);
  });

  it('wraps Tab at both ends', () => {
    expect(wrapIndex(2, 3, false)).toBe(0);
    expect(wrapIndex(0, 3, true)).toBe(2);
    expect(wrapIndex(1, 3, false)).toBeNull();
  });
});
