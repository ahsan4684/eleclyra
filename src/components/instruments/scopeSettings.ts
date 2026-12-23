/** Front panel settings of the oscilloscope; kept outside React so they survive tab switches and dock closing. */
import { create } from 'zustand';
import type { Capture, TriggerMode } from './acquire.ts';
import type { Slope } from './measure.ts';

export type ScopeView = 'yt' | 'xy' | 'fft';
export type Coupling = 'dc' | 'ac';

export interface ScopeCursors {
  on: boolean;
  /** Time cursors as a share of the screen width */
  x1: number;
  x2: number;
  /** Voltage cursors in divisions above the zero line */
  y1: number;
  y2: number;
  /** Channel whose V/div the voltage cursors read */
  channel: number;
}

export interface ScopeSettings {
  msPerDiv: number;
  view: ScopeView;
  triggerMode: TriggerMode;
  slope: Slope;
  source: number;
  level: number;
  position: number;
  coupling: Coupling[];
  xyX: number;
  xyY: number;
  fftChannel: number;
  /** Highest frequency shown, 0 = chosen automatically */
  fftSpan: number;
  persist: boolean;
  cursors: ScopeCursors;
  /** Record frozen by Hold, null while live */
  held: Capture | null;
  /** Simulation time when single shot was armed; `singleShot` counts re-arms */
  armT: number;
  singleShot: number;
  set: (patch: Partial<ScopeSettings>) => void;
  setCursors: (patch: Partial<ScopeCursors>) => void;
}

export const useScopeSettings = create<ScopeSettings>((set) => ({
  msPerDiv: 2,
  view: 'yt',
  triggerMode: 'auto',
  slope: 'rising',
  source: 0,
  level: 1.5,
  position: 0.2,
  coupling: ['dc', 'dc', 'dc', 'dc'],
  xyX: 0,
  xyY: 1,
  fftChannel: 0,
  fftSpan: 0,
  persist: false,
  cursors: { on: false, x1: 0.3, x2: 0.7, y1: 2, y2: 0, channel: 0 },
  held: null,
  armT: 0,
  singleShot: 0,
  set: (patch) => set(patch),
  setCursors: (patch) => set((s) => ({ cursors: { ...s.cursors, ...patch } })),
}));
