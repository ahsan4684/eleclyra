import { acAnalysis, type AcRequest, type AcResult } from './ac.ts';
import { dcSweep, operatingPoint, type OpResult, type SweepRequest, type SweepResult } from './dc.ts';
import { fftAnalysis, type FftRequest, type FftResult } from './transient.ts';
import type { CircuitDocument } from '../engine/types.ts';

export type AnalysisJob =
  | { kind: 'op'; request: { doc: CircuitDocument } }
  | { kind: 'sweep'; request: SweepRequest }
  | { kind: 'ac'; request: AcRequest }
  | { kind: 'fft'; request: FftRequest };

export interface AnalysisResults {
  op: OpResult;
  sweep: SweepResult;
  ac: AcResult;
  fft: FftResult;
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
  }
}
