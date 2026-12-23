import type { PlacedComponent } from '../types';

export interface ComparatorState {
  outHigh: boolean;
  outVoltage: number;
}

export interface Timer555Result {
  outHigh: boolean;
  outVoltage: number;
  dischargeClosed: boolean;
  rDischarge: number;
}

export interface RegulatorResult {
  vOut: number;
  rOut: number;
  iInQuiescent: number;
  inDropout: boolean;
}

export interface DigipotResult {
  rTop: number;
  rBottom: number;
  wiperRatio: number;
}

/**
 * Evaluates a comparator with configurable hysteresis band (in mV) and rail clamping.
 */
export function evaluateComparatorOutput(
  vPlus: number,
  vMinus: number,
  vcc: number,
  vee: number,
  hysteresisMv: number,
  prevHigh: boolean,
): ComparatorState {
  const hystV = Math.max(0, hysteresisMv) * 1e-3;
  const halfHyst = hystV * 0.5;
  const diff = vPlus - vMinus;
  const high = prevHigh ? diff >= -halfHyst : diff > halfHyst;
  const lowRail = Math.min(vee, vcc - 0.1);
  const highRail = Math.max(vcc - 0.15, lowRail + 0.05);
  return {
    outHigh: high,
    outVoltage: high ? highRail : lowRail,
  };
}

/**
 * Evaluates an ideal instrumentation amplifier: Vout = clamp(Gain * (V+ - V-) + Vref).
 */
export function evaluateInAmpTransfer(
  vPlus: number,
  vMinus: number,
  vRef: number,
  vcc: number,
  vee: number,
  gain: number,
): number {
  const safeGain = Math.max(1, Math.min(10000, gain || 10));
  const raw = safeGain * (vPlus - vMinus) + vRef;
  const lo = Math.min(vee + 0.05, vcc - 0.1);
  const hi = Math.max(vcc - 0.05, lo + 0.05);
  return Math.max(lo, Math.min(hi, raw));
}

/** 555 output and discharge drive for a given latch state (the latch itself only moves between time steps). */
export function timer555Drive(vcc: number, gnd: number, outHigh: boolean): { outVoltage: number; rDischarge: number } {
  if (vcc - gnd < 1.5) return { outVoltage: gnd, rDischarge: 1e9 };
  return outHigh
    ? { outVoltage: Math.max(gnd, vcc - 1.2), rDischarge: 1e8 }
    : { outVoltage: gnd + 0.05, rDischarge: 15 };
}

/**
 * Simulates internal 555 Timer threshold comparators, SR flip-flop, output stage,
 * and open-collector discharge transistor.
 */
export function stepTimer555(
  vcc: number,
  gnd: number,
  trig: number,
  thresh: number,
  reset: number,
  ctrlVoltage: number | null,
  prevOutHigh: boolean,
): Timer555Result {
  const supply = Math.max(0, vcc - gnd);
  if (supply < 1.5) {
    return {
      outHigh: false,
      outVoltage: gnd,
      dischargeClosed: false,
      rDischarge: 1e9,
    };
  }

  // CTRL node defaults to 2/3 of supply above GND when left floating
  const vUpper =
    ctrlVoltage !== null && Number.isFinite(ctrlVoltage)
      ? Math.max(gnd + 0.3, Math.min(vcc - 0.2, ctrlVoltage))
      : gnd + (2 / 3) * supply;
  const vLower = gnd + 0.5 * (vUpper - gnd);

  let outHigh = prevOutHigh;
  const resetActive = reset - gnd < 0.7;
  if (resetActive) {
    outHigh = false;
  } else if (trig < vLower) {
    // Trigger takes priority over threshold when both asserted
    outHigh = true;
  } else if (thresh > vUpper) {
    outHigh = false;
  }

  const outVoltage = outHigh ? Math.max(gnd, vcc - 1.2) : gnd + 0.05;
  const dischargeClosed = !outHigh;
  return {
    outHigh,
    outVoltage,
    dischargeClosed,
    rDischarge: dischargeClosed ? 15 : 1e8,
  };
}

/**
 * Evaluates a linear Low-Dropout (LDO) voltage regulator with dropout & quiescent loss.
 */
export function evaluateLdoRegulator(
  vIn: number,
  gnd: number,
  enVoltage: number | null,
  vTarget: number,
  vDropout: number,
  iqAmps = 1e-4,
): RegulatorResult {
  const vinRel = vIn - gnd;
  const enabled = enVoltage === null ? vinRel > 0.6 : enVoltage - gnd >= 1.1;
  if (!enabled || vinRel <= 0.4) {
    return {
      vOut: gnd,
      rOut: 1e6,
      iInQuiescent: 1e-6,
      inDropout: true,
    };
  }
  const available = Math.max(0, vinRel - Math.max(0.05, vDropout));
  const inDropout = available < vTarget;
  const regulated = Math.min(vTarget, available);
  return {
    vOut: gnd + regulated,
    rOut: 0.15,
    iInQuiescent: Math.max(1e-5, iqAmps),
    inDropout,
  };
}

/**
 * Evaluates a buck, boost, or switched-capacitor charge-pump DC-DC converter.
 */
export function evaluateSwitchingConverter(
  mode: 'buck_conv' | 'boost_conv' | 'charge_pump',
  vIn: number,
  gnd: number,
  enVoltage: number | null,
  vTarget: number,
  iOutEstimated: number,
  efficiency = 0.88,
): { vOut: number; rOut: number; iInDraw: number } {
  const vinRel = vIn - gnd;
  const enabled = enVoltage === null ? vinRel > 0.8 : enVoltage - gnd >= 1.0;
  if (!enabled || vinRel < 0.8) {
    return { vOut: gnd, rOut: 1e6, iInDraw: 1e-6 };
  }

  let outRel = 0;
  let rOut = 0.25;
  if (mode === 'buck_conv') {
    outRel = Math.min(Math.max(0.5, vTarget), Math.max(0, vinRel * 0.97));
    rOut = 0.12;
  } else if (mode === 'boost_conv') {
    const maxBoost = vinRel * 5.0;
    outRel = Math.max(vinRel - 0.3, Math.min(maxBoost, Math.max(vinRel, vTarget)));
    rOut = 0.25;
  } else {
    // Switched-capacitor voltage doubler (or inverter when target < 0)
    if (vTarget < 0) {
      outRel = -(vinRel - 0.15);
    } else {
      outRel = Math.min(vTarget > 0 ? vTarget : 2 * vinRel, 2 * vinRel - 0.15);
    }
    rOut = 12;
  }

  const eff = Math.max(0.4, Math.min(0.98, efficiency));
  const pOut = Math.max(0, Math.abs(outRel * iOutEstimated));
  const iInDraw = pOut / (eff * Math.max(0.5, vinRel)) + 2e-4;
  return {
    vOut: gnd + outRel,
    rOut,
    iInDraw: Math.min(25, iInDraw),
  };
}

/**
 * Quantizes an analog input voltage relative to GND..VREF for ADC simulation.
 */
export function evaluateAdcSample(
  vIn: number,
  vRef: number,
  gnd: number,
  bits = 8,
): { code: number; normalized: number; clampedV: number } {
  const span = Math.max(0.1, vRef - gnd);
  const clamped = Math.max(0, Math.min(1, (vIn - gnd) / span));
  const levels = (1 << Math.max(4, Math.min(16, bits))) - 1;
  const code = Math.round(clamped * levels);
  return {
    code,
    normalized: code / levels,
    clampedV: gnd + (code / levels) * span,
  };
}

/**
 * Computes buffered analog output voltage from a normalized [0..1] DAC code or binary pins.
 */
export function evaluateDacVoltage(
  vRef: number,
  gnd: number,
  codeNormalized: number,
): number {
  const clamped = Math.max(0, Math.min(1, codeNormalized));
  return gnd + clamped * Math.max(0, vRef - gnd);
}

/**
 * Computes upper and lower leg resistance for a programmable digital potentiometer.
 */
export function evaluateDigipotResistances(comp: PlacedComponent): DigipotResult {
  const rTotal = Math.max(100, Number(comp.props.resistance ?? 10000));
  const steps = Math.max(8, Number(comp.props.steps ?? 128));
  const wiperRaw = Number(comp.props.wiper ?? 0.5);
  const ratio = Math.max(0.01, Math.min(0.99, Math.round(wiperRaw * steps) / steps));
  const rWiper = Number(comp.props.wiperResistance ?? 50);
  return {
    rTop: Math.max(rWiper, rTotal * (1 - ratio)),
    rBottom: Math.max(rWiper, rTotal * ratio),
    wiperRatio: ratio,
  };
}

/**
 * Evaluates a crystal oscillator or PLL square-wave output at simulation time `simTime`.
 */
export function evaluateOscillatorHigh(simTime: number, freqHz: number, enabled = true): boolean {
  if (!enabled) return false;
  const f = Math.max(1, Math.min(2e8, freqHz));
  const period = 1 / f;
  const phase = (simTime % period) / period;
  return phase < 0.5;
}
