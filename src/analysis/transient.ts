/**
 * Records one net voltage from a fresh run of the full mixed-signal simulation kernel (analog, digital and MCU
 * firmware) at a fixed sample rate, then takes its spectrum. Runs in the analysis worker.
 */
import { SimulationKernel } from '../engine/worker/simKernel.ts';
import type { CircuitDocument } from '../engine/types.ts';
import { listNets, netlistWarnings, netName, prepareCircuit } from './common.ts';
import { spectrum, type Spectrum, type WindowKind } from './fft.ts';

export const FFT_SIZES = [512, 1024, 2048, 4096, 8192, 16384] as const;
export const MAX_SAMPLE_RATE = 500_000;
/** Upper bound on solver steps, so a long capture of a slow signal cannot run for hours */
export const MAX_SOLVER_STEPS = 1_500_000;

export interface FftRequest {
  doc: CircuitDocument;
  node: number;
  sampleRate: number;
  samples: number;
  /** Simulated time thrown away before recording (start-up transients) */
  settle: number;
  window: WindowKind;
}

export interface FftResult extends Spectrum {
  time: number[];
  signal: number[];
  sampleRate: number;
  outputName: string;
  warnings: string[];
}

export function fftAnalysis(req: FftRequest, onProgress?: (done: number) => void): FftResult {
  const p = prepareCircuit(req.doc);
  if (p.flat.some((c) => c.type === 'custom_ic' && p.customIcs[String(c.props.customIcId ?? '')]?.brainMode === 'script')) {
    throw new Error('Circuits with script custom ICs cannot be captured here: scripts only run in the live simulation.');
  }
  if (!FFT_SIZES.includes(req.samples as (typeof FFT_SIZES)[number])) throw new Error('Unsupported number of samples.');
  if (!(req.sampleRate >= 1 && req.sampleRate <= MAX_SAMPLE_RATE)) {
    throw new Error(`Sample rate must be between 1 Hz and ${MAX_SAMPLE_RATE / 1000} kHz.`);
  }
  if (!(req.settle >= 0 && req.settle <= 100)) throw new Error('Settle time must be between 0 and 100 seconds.');
  if (!(req.node > 0 && req.node < p.netlist.nodeCount)) throw new Error('Pick a net to record.');

  const kernel = new SimulationKernel({ ...structuredClone(req.doc), probes: [] });
  const ts = 1 / req.sampleRate;
  const subStep = kernel.chooseSubStep(ts);
  const steps = req.samples * Math.max(1, Math.round(ts / subStep)) + Math.ceil(req.settle / kernel.chooseSubStep(1));
  if (steps > MAX_SOLVER_STEPS) {
    throw new Error(
      `That capture needs about ${(steps / 1e6).toFixed(1)} million solver steps (limit ${MAX_SOLVER_STEPS / 1e6} million). Use fewer samples, a higher sample rate or a shorter settle time.`,
    );
  }

  // Backward Euler damps coarse steps: split each sample into finer solves while the step budget allows
  const over = Math.max(1, Math.min(8, Math.floor(MAX_SOLVER_STEPS / steps), Math.floor(ts / 1e-6)));
  let failed = 0;
  for (let left = req.settle; left > 1e-9; left -= 0.01) {
    kernel.advance(Math.min(0.01, left), Infinity, Infinity);
    onProgress?.(0.5 * (1 - left / req.settle));
  }
  const time: number[] = [];
  const signal: number[] = [];
  const start = kernel.simTime;
  for (let i = 0; i < req.samples; i++) {
    let snap = kernel.advance(ts / over, Infinity, Infinity);
    for (let k = 1; k < over; k++) snap = kernel.advance(ts / over, Infinity, Infinity);
    if (!snap.converged) failed++;
    time.push(kernel.simTime - start);
    signal.push(snap.nodeVoltages[req.node] ?? 0);
    if (i % 256 === 255) onProgress?.(0.5 + (0.5 * (i + 1)) / req.samples);
  }

  const net = listNets(p).find((n) => n.node === req.node);
  const warnings = netlistWarnings(p);
  if (failed > 0) warnings.unshift(`${failed} samples come from solver steps that did not converge.`);
  return {
    ...spectrum(signal, req.sampleRate, req.window),
    time,
    signal,
    sampleRate: req.sampleRate,
    outputName: net ? netName(net) : `node ${req.node}`,
    warnings,
  };
}
