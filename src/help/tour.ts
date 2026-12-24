export const TOUR_DONE_KEY = 'eleclyra.tourDone.v1';

export interface TourStep {
  title: string;
  text: string;
  /** element to highlight; the card is centred when it is missing or hidden */
  selector?: string;
}

export const TOUR_STEPS: TourStep[] = [
  { title: 'Welcome to Eleclyra', text: 'A short look around. Press Esc or Skip at any time.' },
  {
    title: 'Parts',
    text: 'Pick a part here, then click the board to put it down.',
    selector: 'aside:has(input[aria-label="Search components"])',
  },
  {
    title: 'Drawing tools',
    text: 'Select, wire, measure, turn, delete and undo. Click one pin, then another, to connect them.',
    selector: '[aria-label="Drawing tools"]',
  },
  { title: 'Run', text: 'Power the circuit with Run, or tap Space.', selector: 'button[title*="Simulation (Space)"]' },
  { title: '2D and 3D', text: 'Switch between the schematic and the 3D board.', selector: '[aria-label="View mode"]' },
  {
    title: 'Save your work',
    text: 'The board is autosaved in this browser. Use Files to keep a copy you care about.',
    selector: 'button[title^="Files:"]',
  },
  { title: 'More tools', text: 'Analysis, sharing, the workbench and help live here.', selector: '[data-testid="more-menu"]' },
];

export interface TourEnv {
  search: string;
  webdriver: boolean;
  storage: Pick<Storage, 'getItem'> | null;
}

/** `?tour=1` forces the tour; otherwise it runs once for a person, never under test automation. */
export function shouldAutoStartTour({ search, webdriver, storage }: TourEnv): boolean {
  const params = new URLSearchParams(search);
  if (params.get('tour') === '1') return true;
  if (webdriver || params.has('e2e') || !storage) return false; // without storage it would return on every visit
  try {
    return storage.getItem(TOUR_DONE_KEY) !== '1';
  } catch {
    return false;
  }
}

export function markTourDone(storage: Pick<Storage, 'setItem'> | null): void {
  try {
    storage?.setItem(TOUR_DONE_KEY, '1');
  } catch {
    // storage blocked: nothing to remember
  }
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Puts the card below the target, else above, else beside it, always inside the window. */
export function placeCard(
  target: Box | null,
  card: { width: number; height: number },
  view: { width: number; height: number },
  gap = 12,
): { left: number; top: number } {
  const clamp = (v: number, size: number, max: number) => Math.max(8, Math.min(v, max - size - 8));
  if (!target) {
    return { left: clamp((view.width - card.width) / 2, card.width, view.width), top: clamp((view.height - card.height) / 2, card.height, view.height) };
  }
  const below = target.top + target.height + gap;
  const above = target.top - gap - card.height;
  if (below + card.height <= view.height || above >= 0) {
    return {
      left: clamp(target.left + target.width / 2 - card.width / 2, card.width, view.width),
      top: clamp(below + card.height <= view.height ? below : above, card.height, view.height),
    };
  }
  const right = target.left + target.width + gap;
  return {
    left: clamp(right + card.width <= view.width ? right : target.left - gap - card.width, card.width, view.width),
    top: clamp(target.top, card.height, view.height),
  };
}
