import type { PlacedComponent } from '../types';
import { evaluateDiode } from '../mna/devices.ts';

export interface DcMotorStepResult {
  rArmature: number;
  lArmature: number;
  backEmf: number;
  omegaRadSec: number;
  rpm: number;
  torqueNm: number;
  burnedOut: boolean;
}

export interface ServoStepResult {
  angleDeg: number;
  iDrawAmps: number;
}

export interface StepperStepResult {
  angleDeg: number;
  rpm: number;
  rCoil: number;
  lCoil: number;
}

export interface OptocouplerResult {
  ledVf: number;
  ledConducting: boolean;
  ledCurrent: number;
  collectorLimitAmps: number;
  rCeEffective: number;
}

export interface BusTransceiverResult {
  busPlusV: number;
  busMinusV: number;
  rxOutHigh: boolean;
}

/**
 * Integrates DC brush motor rotor dynamics: electrical armature resistance/inductance
 * coupled with speed-proportional back-EMF and mechanical inertia + viscous damping.
 */
export function stepDcMotor(
  vPlus: number,
  vMinus: number,
  prevOmegaRadSec: number,
  comp: PlacedComponent,
  dt: number,
): DcMotorStepResult {
  const rArmature = Math.max(0.2, Number(comp.props.resistance ?? 4.5));
  const lArmature = Math.max(1e-5, Number(comp.props.inductance ?? 0.002));
  const ke = Math.max(0.002, Number(comp.props.ke ?? 0.025)); // V / (rad/s)
  const kt = Math.max(0.002, Number(comp.props.kt ?? ke)); // N*m / A
  const inertia = Math.max(1e-7, Number(comp.props.inertia ?? 2e-5)); // kg*m^2
  const damping = Math.max(1e-7, Number(comp.props.damping ?? 4e-5)); // N*m/(rad/s)
  const loadTorque = Math.max(0, Number(comp.props.loadTorque ?? 0));

  const vApplied = vPlus - vMinus;
  const backEmf = ke * prevOmegaRadSec;
  const iEst = (vApplied - backEmf) / rArmature;

  const emTorque = kt * iEst;
  const netTorque =
    emTorque - damping * prevOmegaRadSec - Math.sign(prevOmegaRadSec || iEst) * loadTorque;
  const safeDt = Math.max(1e-7, Math.min(0.02, dt));
  const nextOmega = Math.max(
    -4000,
    Math.min(4000, prevOmegaRadSec + (netTorque / inertia) * safeDt),
  );
  const rpm = (nextOmega * 60) / (2 * Math.PI);
  const powerLoss = iEst * iEst * rArmature;
  const maxWatts = Math.max(1, Number(comp.props.maxPower ?? 25));

  return {
    rArmature,
    lArmature,
    backEmf,
    omegaRadSec: nextOmega,
    rpm,
    torqueNm: emTorque,
    burnedOut: powerLoss > maxWatts * 2.5,
  };
}

/**
 * Evaluates a standard hobby servo actuator driven by a 50Hz PWM duty or target voltage.
 */
export function stepServoMotor(
  pwmVoltage: number,
  vcc: number,
  gnd: number,
  prevAngleDeg: number,
  dutyEstimate: number,
  dt: number,
): ServoStepResult {
  const supply = vcc - gnd;
  if (supply < 3.0) {
    return { angleDeg: prevAngleDeg, iDrawAmps: 1e-4 };
  }
  // Map typical 5%..10% duty (or high fraction 0..1 when driven directly) cleanly to 0..180 deg
  let norm = dutyEstimate;
  if (!Number.isFinite(norm) || norm < 0) {
    norm = pwmVoltage > gnd + 1.5 ? 0.5 : 0;
  }
  const targetDeg = Math.max(0, Math.min(180, norm * 180));
  const maxSlew = 360 * Math.max(1e-5, Math.min(0.05, dt)); // 360 deg/s slew
  const err = targetDeg - prevAngleDeg;
  const delta = Math.sign(err) * Math.min(Math.abs(err), maxSlew);
  const moving = Math.abs(err) > 0.5;
  return {
    angleDeg: prevAngleDeg + delta,
    iDrawAmps: moving ? 0.25 : 0.015,
  };
}

/** Measures the pulse train on a servo signal pin. `norm` (0..1 of travel) stays null until a pulse is seen. */
export interface ServoPwm {
  t: number;
  high: boolean;
  riseAt: number | null;
  period: number | null;
  norm: number | null;
}

export function createServoPwm(): ServoPwm {
  return { t: 0, high: false, riseAt: null, period: null, norm: null };
}

export function trackServoPwm(s: ServoPwm, high: boolean, dt: number): void {
  s.t += dt;
  if (high === s.high) return;
  s.high = high;
  if (high) {
    if (s.riseAt !== null) s.period = s.t - s.riseAt;
    s.riseAt = s.t;
    return;
  }
  if (s.riseAt === null) return;
  const width = s.t - s.riseAt;
  if (width <= 0.0026 && (s.period === null || s.period >= 0.008)) {
    // Hobby servo pulse, 544..2400 us (Arduino Servo library range) -> 0..180 deg
    s.norm = Math.max(0, Math.min(1, (width - 0.000544) / (0.0024 - 0.000544)));
  } else if (s.period !== null && s.period > 0) {
    s.norm = Math.max(0, Math.min(1, width / s.period));
  }
}

/**
 * Evaluates a 2-phase bipolar stepper motor from coil A/B differential voltages.
 */
export function stepStepperMotor(
  vCoilA: number,
  vCoilB: number,
  prevAngleDeg: number,
  comp: PlacedComponent,
  dt: number,
): StepperStepResult {
  const rCoil = Math.max(1, Number(comp.props.coilResistance ?? 12));
  const lCoil = Math.max(1e-4, Number(comp.props.coilInductance ?? 0.008));
  const stepDeg = Math.max(0.45, Number(comp.props.stepAngle ?? 1.8));
  const mag = Math.hypot(vCoilA, vCoilB);
  if (mag < 0.8) {
    return { angleDeg: prevAngleDeg, rpm: 0, rCoil, lCoil };
  }
  const elecRad = Math.atan2(vCoilB, vCoilA);
  // 4 electrical cycles maps 4 full steps around magnetic stator pole
  const mechPerElec = (4 * stepDeg) / (2 * Math.PI);
  const targetOffset = elecRad * mechPerElec;
  const sector = Math.round(prevAngleDeg / (4 * stepDeg)) * (4 * stepDeg);
  let targetDeg = sector + targetOffset;
  if (targetDeg - prevAngleDeg > 2 * stepDeg) targetDeg -= 4 * stepDeg;
  if (targetDeg - prevAngleDeg < -2 * stepDeg) targetDeg += 4 * stepDeg;
  const dAngle = targetDeg - prevAngleDeg;
  const safeDt = Math.max(1e-6, dt);
  const rpm = (dAngle / 360) * (60 / safeDt);
  return {
    angleDeg: targetDeg,
    rpm: Math.max(-1200, Math.min(1200, rpm)),
    rCoil,
    lCoil,
  };
}

/**
 * Galvanically isolated optocoupler (IR LED input -> phototransistor output) using CTR%.
 */
export function evaluateOptocoupler(
  vAnode: number,
  vCathode: number,
  vCollector: number,
  vEmitter: number,
  comp: PlacedComponent,
): OptocouplerResult {
  const vf = Math.max(0.8, Number(comp.props.vf ?? 1.2));
  const ctr = Math.max(10, Number(comp.props.ctr ?? 100)) / 100;
  const vDiff = vAnode - vCathode;
  // Same diode law as the LED stamp, so the CTR follows the current that actually flows
  const id = evaluateDiode(vDiff, { vf, rs: 8.0, n: 1.8, isZener: false, vz: 0 }).id;
  const ledCurrent = Math.min(0.06, Math.max(1e-8, id));
  const conducting = ledCurrent > 1e-5;
  const collectorLimit = ledCurrent * ctr;
  const vCe = vCollector - vEmitter;
  // Phototransistor pulls C->E softly when Vce > 0.2V and LED is lit
  let rCeEffective = 1e8;
  if (collectorLimit > 1e-5 && vCe > -0.05) {
    const rSat = Math.max(15, 0.25 / collectorLimit);
    const rActive = Math.max(rSat, vCe / collectorLimit);
    rCeEffective = Math.min(1e7, rActive);
  }
  return {
    ledVf: vf,
    ledConducting: conducting,
    ledCurrent,
    collectorLimitAmps: collectorLimit,
    rCeEffective,
  };
}

/**
 * Evaluates differential/bipolar industrial bus transceivers (RS-485, CAN, RS-232, USB-UART).
 */
export function evaluateBusTransceiver(
  protocol: string,
  txHigh: boolean,
  txEnable: boolean,
  vBusPlus: number,
  vBusMinus: number,
  vcc: number,
  gnd: number,
): BusTransceiverResult {
  const rail = Math.max(3.3, vcc - gnd);
  if (protocol === 'rs232') {
    const outV = txHigh ? -9.0 : 9.0; // RS-232 inverted mark/space +/-9V
    const rxHigh = vBusPlus < -2.0;
    return { busPlusV: outV, busMinusV: gnd, rxOutHigh: rxHigh };
  }
  if (protocol === 'can') {
    // Dominant = CANH ~ 3.5V, CANL ~ 1.5V (TX=0); Recessive = both 2.5V (TX=1)
    const dominant = txEnable && !txHigh;
    const busPlusV = dominant ? gnd + 3.5 : gnd + 2.5;
    const busMinusV = dominant ? gnd + 1.5 : gnd + 2.5;
    const rxOutHigh = vBusPlus - vBusMinus < 0.7;
    return { busPlusV, busMinusV, rxOutHigh };
  }
  // RS-485 differential pair
  const busPlusV = txEnable ? (txHigh ? gnd + rail * 0.85 : gnd + 0.3) : gnd + rail * 0.5;
  const busMinusV = txEnable ? (txHigh ? gnd + 0.3 : gnd + rail * 0.85) : gnd + rail * 0.5;
  const rxOutHigh = vBusPlus - vBusMinus >= -0.2;
  return { busPlusV, busMinusV, rxOutHigh };
}

/**
 * Evaluates a tri-state buffer or bi-directional voltage level shifter channel.
 */
export function evaluateLevelShifterOutput(
  vcca: number,
  vccb: number,
  gnd: number,
  inHigh: boolean,
  dirAtoB: boolean,
  oeActive: boolean,
): { driven: boolean; targetVoltage: number } {
  if (!oeActive) {
    return { driven: false, targetVoltage: gnd };
  }
  const destRail = dirAtoB ? vccb : vcca;
  return {
    driven: true,
    targetVoltage: inHigh ? Math.max(gnd, destRail) : gnd,
  };
}
