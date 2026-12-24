import type { ComponentType, PropValue } from '../engine/types.ts';
import type { Bench } from './bench.ts';

export type LessonLevel = 'beginner' | 'intermediate' | 'advanced';

export interface LessonPart {
  id: string;
  type: ComponentType;
  label: string;
  x: number;
  y: number;
  rotation: 0 | 90 | 180 | 270;
  props: Record<string, PropValue>;
}

export interface Lesson {
  id: string;
  level: LessonLevel;
  title: string;
  /** Short topic word shown on the card and searchable */
  topic: string;
  goal: string;
  steps: string[];
  observe: string[];
  parts: LessonPart[];
  /** Each net is a list of "componentId.pinId" that must be connected */
  nets: string[][];
  /** Simulation speed used when the lesson is opened */
  speed: number;
  /** Scope channels: [label, "componentId:pinId"] */
  probes?: Array<[string, string]>;
  /** Behaviour test, run on a copy of the circuit. Yields between simulation chunks. */
  check: (bench: Bench) => Generator<void, void, void>;
}

export function part(
  id: string,
  type: ComponentType,
  label: string,
  x: number,
  y: number,
  props: Record<string, PropValue> = {},
  rotation: LessonPart['rotation'] = 0,
): LessonPart {
  return { id, type, label, x, y, rotation, props };
}
