import type { PlacedComponent } from '../types.ts';

export type CapacitorType =
  | 'mlcc'
  | 'electrolytic'
  | 'tantalum'
  | 'film'
  | 'mica'
  | 'supercap'
  | 'trimmer';

export interface CapacitorStampEval {
  capacitance: number;
  esr: number;
  gEff: number;
  iHist: number;
  gLeak: number;
  polarized: boolean;
  reverseFault: boolean;
  overvoltageFault: boolean;
}

const DEFAULT_CAP_ESR: Record<CapacitorType, number> = {
  mlcc: 0.02,
  film: 0.03,
  mica: 0.02,
  trimmer: 0.05,
  electrolytic: 0.25,
  tantalum: 0.35,
  supercap: 0.6,
};

const DEFAULT_CAP_LEAK_G: Record<CapacitorType, number> = {
  mlcc: 1e-10,
  film: 1e-11,
  mica: 1e-11,
  trimmer: 1e-10,
  electrolytic: 2e-7,
  tantalum: 3e-7,
  supercap: 5e-6,
};

/**
 * Evaluates capacitor subtype Backward-Euler Norton stamp with ESR, dielectric leakage,
 * and polarized electrolytic/tantalum reverse-polarity or overvoltage breakdown.
 */
export function evaluateCapacitorModel(
  comp: PlacedComponent,
  dt: number,
  vCapPrev: number,
  vTerminalDiff: number,
  alreadyFailed: boolean,
  iCapPrev?: number,
): CapacitorStampEval {
  const capType = (String(comp.props.capType ?? 'mlcc') as CapacitorType) || 'mlcc';
  const baseC = Math.max(1e-12, Number(comp.props.capacitance ?? 10e-6));
  const trimFactor = capType === 'trimmer' ? Math.max(0.1, Math.min(1.5, Number(comp.props.trimFactor ?? 1.0))) : 1.0;
  const capacitance = baseC * trimFactor;
  const esr = Math.max(1e-4, Number(comp.props.esr ?? DEFAULT_CAP_ESR[capType] ?? 0.02));
  const gLeak = DEFAULT_CAP_LEAK_G[capType] ?? 1e-10;
  const ratedVoltage = Math.max(1, Number(comp.props.ratedVoltage ?? (capType === 'supercap' ? 2.7 : 25)));
  const polarized = capType === 'electrolytic' || capType === 'tantalum';

  const revLimit = capType === 'tantalum' ? -0.3 : -0.8;
  const reverseFault = polarized && vTerminalDiff < revLimit;
  const overvoltageFault =
    (polarized && Math.abs(vTerminalDiff) > ratedVoltage * 1.35) ||
    (!polarized && Math.abs(vTerminalDiff) > ratedVoltage * 2.0);
  const failed = alreadyFailed || reverseFault || overvoltageFault;

  if (failed) {
    // Electrolytic/tantalum breakdown vents & forms low-ohmic damaged leakage path (~15 ohm)
    return {
      capacitance,
      esr,
      gEff: 1 / 15,
      iHist: 0,
      gLeak: 0,
      polarized,
      reverseFault,
      overvoltageFault,
    };
  }

  if (dt <= 0) {
    return {
      capacitance,
      esr,
      gEff: 1e-10 + gLeak,
      iHist: 0,
      gLeak,
      polarized,
      reverseFault: false,
      overvoltageFault: false,
    };
  }

  // Backward-Euler series (ESR + ideal C): Req = esr + dt/C => Geff = C / (dt + esr*C)
  // With the previous current known, use trapezoidal: Req = esr + dt/(2C), no artificial damping
  const trapz = iCapPrev !== undefined;
  const h = trapz ? dt / 2 : dt;
  const g = capacitance / (h + esr * capacitance);
  const gEff = g + gLeak;
  const iHist = g * (vCapPrev + (trapz ? (h * iCapPrev) / capacitance : 0));

  return {
    capacitance,
    esr,
    gEff,
    iHist,
    gLeak,
    polarized,
    reverseFault: false,
    overvoltageFault: false,
  };
}

/**
 * Evaluates Photoresistor (LDR) resistance R(lux) = rDark * (max(1, lux)/10)^(-gamma).
 */
export function computeLdrResistance(comp: PlacedComponent): number {
  const lux = Math.max(0.5, Number(comp.props.lux ?? 250));
  const rDark = Math.max(1000, Number(comp.props.rDark ?? 200_000));
  const gamma = Math.max(0.2, Math.min(1.2, Number(comp.props.gamma ?? 0.72)));
  return Math.max(50, Math.min(rDark, rDark * Math.pow(lux / 10, -gamma)));
}

/**
 * Evaluates NTC/PTC Thermistor using Steinhart-Hart Beta equation including ambient/self temp.
 */
export function computeThermistorResistance(comp: PlacedComponent, selfHeatC = 0): number {
  // the inspector writes thermType / temperatureC; thermMode / tempC are the older names
  const mode = String(comp.props.thermType ?? comp.props.thermMode ?? 'ntc');
  const r25 = Math.max(1, Number(comp.props.r25 ?? 10_000));
  const beta = Math.max(500, Number(comp.props.beta ?? 3950));
  const tempC = Math.max(-55, Math.min(200, Number(comp.props.temperatureC ?? comp.props.tempC ?? 25) + selfHeatC));
  const tk = tempC + 273.15;
  const t0 = 298.15;

  if (mode === 'ptc') {
    const tTrip = Number(comp.props.tripTempC ?? 85);
    if (tempC <= tTrip) {
      return r25 * Math.exp(0.006 * (tempC - 25));
    }
    return Math.min(1e6, r25 * Math.exp(0.006 * (tTrip - 25) + 0.14 * (tempC - tTrip)));
  }

  // Standard NTC exponential Beta curve
  return Math.max(1, Math.min(1e7, r25 * Math.exp(beta * (1 / tk - 1 / t0))));
}

/**
 * Evaluates symmetric Metal Oxide Varistor (MOV) power-law clamp: I = sgn(V) * Iref * (|V|/Vclamp)^alpha.
 */
export function evaluateVaristor(v: number, vClamp: number, alpha = 14): { id: number; gd: number } {
  const vc = Math.max(3, vClamp);
  const absV = Math.abs(v);
  const ratio = absV / vc;
  const gLeak = 1e-8;
  const iRef = 1e-3; // 1mA knee at Vclamp

  if (ratio <= 0.1) {
    return { id: gLeak * v, gd: gLeak };
  }
  const cappedRatio = Math.min(ratio, 2.2);
  const mag = iRef * Math.pow(cappedRatio, alpha);
  const deriv = (iRef * alpha * Math.pow(cappedRatio, alpha - 1)) / vc;
  if (ratio <= 2.2) {
    return {
      id: Math.sign(v) * mag + gLeak * v,
      gd: deriv + gLeak,
    };
  }
  const vEdge = vc * 2.2;
  const excess = absV - vEdge;
  return {
    id: Math.sign(v) * (mag + deriv * excess) + gLeak * v,
    gd: deriv + gLeak,
  };
}
