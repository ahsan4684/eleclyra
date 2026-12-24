import type { CDebugInfo } from '../engine/mcu/compiler.ts';

/** What a source-level debugger needs to know about the loaded program. */
export interface DebugProgram {
  mode: 'c' | 'asm';
  source: string;
  /** Final assembly, after any board linking */
  asm: string;
  c?: CDebugInfo;
  labels: Map<string, number>;
  codeLines: Array<{ line: number; addr: number; size: number }>;
}

/**
 * Attached to an MCU to take over execution (breakpoints, stepping).
 * The debugger itself is not built yet, so nothing attaches one today.
 */
export interface McuDebugHook {
  reset(): void;
  run(cycles: number): void;
}
