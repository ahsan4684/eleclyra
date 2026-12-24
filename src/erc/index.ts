/**
 * Electrical rules check: beginner-friendly problems found by reading the schematic (no simulation). The rules only
 * report what they can tell for certain; anything behind a custom IC, firmware or an unknown part is left alone.
 */
import type { CircuitDocument } from '../engine/types.ts';
import { buildModel } from './model.ts';
import { checkGround, checkOpenPins, checkSourceConflicts, checkSupplies, type Report } from './powerChecks.ts';
import {
  checkCapacitors,
  checkFlyback,
  checkPinLimits,
  checkFloatingInputs,
  checkI2cAddresses,
  checkI2cPullups,
  checkLeds,
  checkOutputs,
} from './signalChecks.ts';
import type { ErcProblem, ErcSeverity } from './types.ts';

export type { ErcProblem, ErcRule, ErcSeverity } from './types.ts';

const RANK: Record<ErcSeverity, number> = { error: 0, warn: 1, info: 2 };
const CHECKS = [
  checkSourceConflicts,
  checkSupplies,
  checkOutputs,
  checkLeds,
  checkCapacitors,
  checkFlyback,
  checkPinLimits,
  checkI2cAddresses,
  checkI2cPullups,
  checkGround,
  checkOpenPins,
  checkFloatingInputs,
];

/** Problems in a circuit, errors first. Never throws: a rule that cannot cope with a document stays silent. */
export function runErc(doc: CircuitDocument): ErcProblem[] {
  if (doc.components.length === 0) return [];
  const problems = new Map<string, ErcProblem>();
  const report: Report = ({ key = '', ...p }) => {
    const id = `${p.rule}|${p.componentIds.join(',')}|${key}`;
    problems.set(id, { id, ...p });
  };
  try {
    const model = buildModel(doc);
    for (const check of CHECKS) {
      try {
        check(model, report);
      } catch {
        // one broken rule must not hide the others
      }
    }
  } catch {
    return [];
  }
  return [...problems.values()].sort((a, b) => RANK[a.severity] - RANK[b.severity]);
}

/** How many problems deserve attention (hints are not counted) */
export function countIssues(problems: ErcProblem[]): { errors: number; warnings: number } {
  return {
    errors: problems.filter((p) => p.severity === 'error').length,
    warnings: problems.filter((p) => p.severity === 'warn').length,
  };
}
