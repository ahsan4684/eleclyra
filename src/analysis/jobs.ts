import { acAnalysis, type AcRequest, type AcResult } from './ac.ts';
import { dcSweep, operatingPoint, type OpResult, type SweepRequest, type SweepResult } from './dc.ts';
import { fftAnalysis, type FftRequest, type FftResult } from './transient.ts';
import { toleranceAnalysis, type ToleranceRequest, type ToleranceResult } from './tolerance.ts';
import type { CircuitDocument } from '../engine/types.ts';

export type AnalysisJob =
  | { kind: 'op'; request: { doc: CircuitDocument } }
  | { kind: 'sweep'; request: SweepRequest }
  | { kind: 'ac'; request: AcRequest }
  | { kind: 'fft'; request: FftRequest }
  | { kind: 'tolerance'; request: ToleranceRequest };

export interface AnalysisResults {
  op: OpResult;
  sweep: SweepResult;
  ac: AcResult;
  fft: FftResult;
  tolerance: ToleranceResult;
}

export type AnalysisKind = keyof AnalysisResults;

export type AnalysisMessage =
  | { type: 'progress'; done: number }
  | { type: 'done'; result: AnalysisResults[AnalysisKind] }
  | { type: 'error'; message: string };

export function runJob(job: AnalysisJob, onProgress?: (done: number) => void): AnalysisResults[AnalysisKind] {
  switch (job.kind) {
    case 'op':
      return operatingPoint(job.request.doc);
    case 'sweep':
      return dcSweep(job.request, onProgress);
    case 'ac':
      return acAnalysis(job.request, onProgress);
    case 'fft':
      return fftAnalysis(job.request, onProgress);
    case 'tolerance':
      return toleranceAnalysis(job.request, onProgress);
  }
}
