import { evaluateDiode, pnjlim } from './devices.ts';
import type { LinearSystem } from './linearSolver.ts';
import type { DmmTelemetry, PlacedComponent } from '../types.ts';
import {
  computeLdrResistance,
  computeThermistorResistance,
  evaluateCapacitorModel,
  evaluateVaristor,
} from '../models/passives.ts';
import { buildTransformerWindings, evaluateInductorParams } from '../models/magnetics.ts';
import {
  evaluateBatteryModel,
  evaluateSolarCell,
  updateProtectionDevice,
  type ProtectionTripState,
} from '../models/powerProtection.ts';
import {
  evaluateDarlingtonNpn,
  evaluateDepletionOrJfet,
  evaluateIgbt,
  evaluatePhotodiode,
  evaluateThyristorConduction,
  evaluateTunnelDiode,
  evaluateVaractorCapacitance,
  evaluateVaractorConduction,
  nextThyristorLatchState,
} from '../models/semiconductors.ts';
import {
  evaluateComparatorOutput,
  evaluateDacVoltage,
  evaluateDigipotResistances,
  evaluateInAmpTransfer,
  evaluateLdoRegulator,
  evaluateSwitchingConverter,
  stepTimer555,
  timer555Drive,
} from '../models/analogIcs.ts';
import {
  evaluateOptocoupler,
  stepDcMotor,
  stepServoMotor,
  createServoPwm,
  trackServoPwm,
  type ServoPwm,
  stepStepperMotor,
} from '../models/sensorsActuators.ts';
import {
  extractBuiltinAnalogTelemetry,
  stampBuiltinAnalogDevice,
} from '../models/builtinAnalogDevices.ts';
import { getDmmRuntime, planDmm, stepDmm, type DmmRuntime } from '../models/dmm.ts';

export interface ParametricSolverState {
  capPrevV: Map<string, number>;
  /** Trapezoidal integration (linear AC circuits only): previous capacitor current and inductor voltage */
  trapz?: boolean;
  capPrevI: Map<string, number>;
  indPrevV: Map<string, number>;
  capFailedReason: Map<string, string>;
  indPrevI: Map<string, number>;
  multiBranchPrevI: Map<string, number[]>;
  protectionState: Map<string, ProtectionTripState>;
  batterySoc: Map<string, number>;
  thyristorLatch: Map<string, -1 | 0 | 1>;
  timer555Out: Map<string, boolean>;
  compOutHigh: Map<string, boolean>;
  motorOmega: Map<string, number>;
  servoAngle: Map<string, number>;
  servoPwm: Map<string, ServoPwm>;
  stepperAngle: Map<string, number>;
  diodePrevVd: Map<string, number>;
  bjtPrevVbe: Map<string, number>;
  bjtPrevVbc: Map<string, number>;
  prevPower: Map<string, number>;
  /** Digital multimeter runtime state (sample windows, fuse heat, capacitance cycle, hold/rel/min-max) */
  dmm: Map<string, DmmRuntime>;
}

export function createParametricSolverState(): ParametricSolverState {
  return {
    capPrevV: new Map(),
    capPrevI: new Map(),
    indPrevV: new Map(),
    capFailedReason: new Map(),
    indPrevI: new Map(),
    multiBranchPrevI: new Map(),
    protectionState: new Map(),
    batterySoc: new Map(),
    thyristorLatch: new Map(),
    timer555Out: new Map(),
    compOutHigh: new Map(),
    motorOmega: new Map(),
    servoAngle: new Map(),
    servoPwm: new Map(),
    stepperAngle: new Map(),
    diodePrevVd: new Map(),
    bjtPrevVbe: new Map(),
    bjtPrevVbc: new Map(),
    prevPower: new Map(),
    dmm: new Map(),
  };
}

export function clearParametricSolverState(st: ParametricSolverState): void {
  st.capFailedReason.clear();
  st.capPrevI.clear();
  st.indPrevV.clear();
  st.multiBranchPrevI.clear();
  st.protectionState.clear();
  st.batterySoc.clear();
  st.thyristorLatch.clear();
  st.timer555Out.clear();
  st.compOutHigh.clear();
  st.motorOmega.clear();
  st.servoAngle.clear();
  st.servoPwm.clear();
  st.stepperAngle.clear();
  st.prevPower.clear();
  st.dmm.clear();
}

export function countComponentBranches(type: PlacedComponent['type']): number {
  switch (type) {
    case 'dc_source':
    case 'func_gen':
    case 'inductor':
    case 'solenoid':
    case 'opamp':
    case 'inamp':
    case 'battery':
    case 'dc_motor':
      return 1;
    case 'transformer':
    case 'coupled_inductor':
    case 'stepper_motor':
      return 2;
    case 'transformer_ct':
      return 3;
    default:
      return 0;
  }
}

export interface StampEnv {
  sys: LinearSystem;
  dt: number;
  xPrev: Float64Array;
  branchIndex: Map<string, number>;
  matIdx: (node: number) => number;
  getPinNode: (compId: string, pinId: string) => number;
  nodeV: (node: number) => number;
  stampG: (nA: number, nB: number, g: number) => void;
  stampI: (nFrom: number, nTo: number, current: number) => void;
  state: ParametricSolverState;
  iterDiodeVd: Map<string, number>;
  iterBjtVbe: Map<string, number>;
  iterBjtVbc: Map<string, number>;
  onLimit: () => void;
}

function stampShockleyPair(
  env: StampEnv,
  trackKey: string,
  nA: number,
  nK: number,
  opts: { vf: number; rs: number; n: number; isZener: boolean; vz: number },
): void {
  const rawVd = env.nodeV(nA) - env.nodeV(nK);
  const prev = env.iterDiodeVd.get(trackKey) ?? env.state.diodePrevVd.get(trackKey);
  let vd = rawVd;
  if (prev !== undefined) {
    vd = pnjlim(rawVd, prev, 0.02585 * opts.n, opts.vf);
    if (Math.abs(vd - rawVd) > 1e-6) {
      env.onLimit();
    }
  }
  env.iterDiodeVd.set(trackKey, vd);
  const ev = evaluateDiode(vd, opts);
  env.stampG(nA, nK, ev.gd);
  const iEq = ev.id - ev.gd * vd;
  env.stampI(nA, nK, iEq);
}

/**
 * Stamps parametric passives, magnetics, batteries, protection, semiconductors, analog ICs, and motors.
 * Returns true if the component type was handled here.
 */
const CONVERTER_IQ = 2e-4;

/** Input amps per output amp of a switching converter */
function converterRatio(outRel: number, vinRel: number, efficiency: unknown): number {
  const eff = Math.max(0.4, Math.min(0.98, Number(efficiency ?? 0.9)));
  return outRel / (eff * Math.max(0.5, vinRel));
}

/** How strongly a converter's output follows its input: non-zero once the input limits it */
function inputGain(type: string, outRel: number, vinRel: number, rOut: number): number {
  if (rOut >= 1e5) return 0;
  if (type === 'buck_conv') return outRel >= vinRel * 0.97 - 1e-9 ? 0.97 : 0;
  if (type !== 'charge_pump') return 0;
  if (outRel < 0) return -1;
  return outRel >= 2 * vinRel - 0.15 - 1e-9 ? 2 : 0;
}

/**
 * Regulated output (source `vSrc` behind `rOut`) whose delivered current, times `ratio`,
 * is drawn from the input node. A non-zero `gain` means the source follows the input voltage (solved implicitly).
 */
function stampRegulated(
  env: StampEnv,
  nIn: number,
  nGnd: number,
  nOut: number,
  vSrc: number,
  rOut: number,
  ratio: number,
  gain: number,
  sourcing: boolean,
): void {
  const { sys, matIdx, nodeV } = env;
  const g = 1 / rOut;
  const o = nOut > 0 ? matIdx(nOut) : -1;
  const i = nIn > 0 ? matIdx(nIn) : -1;
  const ref = nGnd > 0 ? matIdx(nGnd) : -1;
  const h = i >= 0 ? gain : 0;
  const offset = vSrc - h * nodeV(nIn);
  // current delivered to the output node: g * (offset + h*V(in) - V(out))
  const rows: [number, number][] = [[o, -1]];
  if (sourcing) rows.push([i, ratio], [ref, -ratio]);
  for (const [row, k] of rows) {
    if (row < 0) continue;
    if (o >= 0) sys.addMatrix(row, o, -k * g);
    if (h) sys.addMatrix(row, i, k * g * h);
    sys.addRhs(row, -k * g * offset);
  }
}

export function stampParametricComponent(comp: PlacedComponent, env: StampEnv): boolean {
  const { sys, dt, branchIndex, matIdx, getPinNode, nodeV, stampG, stampI, state } = env;
  const devId = typeof comp.props.deviceId === 'string' ? comp.props.deviceId : '';
  if (devId && stampBuiltinAnalogDevice(comp, devId, env)) {
    return true;
  }

  switch (comp.type) {
    case 'capacitor': {
      const nA = getPinNode(comp.id, 'a');
      const nB = getPinNode(comp.id, 'b');
      const vDiff = nodeV(nA) - nodeV(nB);
      const vCapPrev = state.capPrevV.get(comp.id) ?? 0;
      const model = evaluateCapacitorModel(
        comp,
        dt,
        vCapPrev,
        vDiff,
        state.capFailedReason.has(comp.id),
        state.trapz ? state.capPrevI.get(comp.id) : undefined,
      );
      stampG(nA, nB, model.gEff);
      if (dt > 0 && !model.reverseFault && !model.overvoltageFault && !state.capFailedReason.has(comp.id)) {
        stampI(nB, nA, model.iHist);
      }
      return true;
    }

    case 'inductor':
    case 'solenoid': {
      const nA = getPinNode(comp.id, 'a');
      const nB = getPinNode(comp.id, 'b');
      const bIdx = branchIndex.get(comp.id)!;
      const iA = matIdx(nA);
      const iB = matIdx(nB);
      const iPrev = state.indPrevI.get(comp.id) ?? 0;
      const { lEff, rDcr } = evaluateInductorParams(comp, iPrev);

      if (iA >= 0) {
        sys.addMatrix(iA, bIdx, 1);
        sys.addMatrix(bIdx, iA, 1);
      }
      if (iB >= 0) {
        sys.addMatrix(iB, bIdx, -1);
        sys.addMatrix(bIdx, iB, -1);
      }
      const vPrevL = state.trapz && comp.type === 'inductor' ? state.indPrevV.get(comp.id) : undefined;
      const req = dt > 0 ? ((vPrevL === undefined ? 1 : 2) * lEff) / dt : 0;
      sys.addMatrix(bIdx, bIdx, -(req + rDcr));
      if (dt > 0) {
        sys.addRhs(bIdx, -req * iPrev - (vPrevL ?? 0));
      }
      return true;
    }

    case 'transformer':
    case 'coupled_inductor':
    case 'transformer_ct': {
      const bBase = branchIndex.get(comp.id)!;
      const prevCurr = state.multiBranchPrevI.get(comp.id) ?? [];
      const spec = buildTransformerWindings(comp, getPinNode, bBase, prevCurr);
      const kCount = spec.windings.length;
      for (let w = 0; w < kCount; w++) {
        const wInfo = spec.windings[w]!;
        const iP = matIdx(wInfo.nA);
        const iN = matIdx(wInfo.nB);
        const bRow = wInfo.branchIdx;
        if (iP >= 0) {
          sys.addMatrix(iP, bRow, 1);
          sys.addMatrix(bRow, iP, 1);
        }
        if (iN >= 0) {
          sys.addMatrix(iN, bRow, -1);
          sys.addMatrix(bRow, iN, -1);
        }
        sys.addMatrix(bRow, bRow, -wInfo.rWinding);
        if (dt > 0) {
          let rhsSum = 0;
          for (let j = 0; j < kCount; j++) {
            const reqMat = (spec.mutualMatrix[w]![j] ?? 0) / dt;
            if (reqMat !== 0) {
              sys.addMatrix(bRow, bBase + j, -reqMat);
              rhsSum -= reqMat * (prevCurr[j] ?? 0);
            }
          }
          sys.addRhs(bRow, rhsSum);
        }
      }
      return true;
    }

    case 'ldr': {
      const r = computeLdrResistance(comp);
      stampG(getPinNode(comp.id, 'a'), getPinNode(comp.id, 'b'), 1 / r);
      return true;
    }

    case 'thermistor': {
      const prevP = state.prevPower.get(comp.id) ?? 0;
      const rise = Math.min(85, prevP * Number(comp.props.rThermal ?? 40));
      const r = computeThermistorResistance(comp, rise);
      stampG(getPinNode(comp.id, 'a'), getPinNode(comp.id, 'b'), 1 / r);
      return true;
    }

    case 'varistor': {
      const nA = getPinNode(comp.id, 'a');
      const nB = getPinNode(comp.id, 'b');
      const vDiff = nodeV(nA) - nodeV(nB);
      const vClamp = Number(comp.props.vClamp ?? 18);
      const alpha = Number(comp.props.alpha ?? 14);
      const ev = evaluateVaristor(vDiff, vClamp, alpha);
      stampG(nA, nB, ev.gd);
      stampI(nA, nB, ev.id - ev.gd * vDiff);
      return true;
    }

    case 'res_array': {
      const r = Math.max(0.1, Number(comp.props.resistance ?? 10000));
      const g = 1 / r;
      stampG(getPinNode(comp.id, 'a1'), getPinNode(comp.id, 'b1'), g);
      stampG(getPinNode(comp.id, 'a2'), getPinNode(comp.id, 'b2'), g);
      stampG(getPinNode(comp.id, 'a3'), getPinNode(comp.id, 'b3'), g);
      stampG(getPinNode(comp.id, 'a4'), getPinNode(comp.id, 'b4'), g);
      return true;
    }

    case 'current_source': {
      const nPos = getPinNode(comp.id, 'pos');
      const nNeg = getPinNode(comp.id, 'neg');
      const iVal = Number(comp.props.current ?? 0.01);
      stampI(nNeg, nPos, iVal);
      stampG(nPos, nNeg, 1e-8);
      return true;
    }

    case 'battery': {
      const nPos = getPinNode(comp.id, 'pos');
      const nNeg = getPinNode(comp.id, 'neg');
      const bIdx = branchIndex.get(comp.id)!;
      const iPos = matIdx(nPos);
      const iNeg = matIdx(nNeg);
      const soc = state.batterySoc.get(comp.id) ?? Number(comp.props.socPct ?? 100) / 100;
      const ev = evaluateBatteryModel(comp, soc);

      if (iPos >= 0) {
        sys.addMatrix(iPos, bIdx, 1);
        sys.addMatrix(bIdx, iPos, 1);
      }
      if (iNeg >= 0) {
        sys.addMatrix(iNeg, bIdx, -1);
        sys.addMatrix(bIdx, iNeg, -1);
      }
      sys.addMatrix(bIdx, bIdx, -ev.rInt);
      sys.addRhs(bIdx, ev.voc);
      return true;
    }

    case 'solar_cell': {
      const nPos = getPinNode(comp.id, 'pos');
      const nNeg = getPinNode(comp.id, 'neg');
      const vCell = nodeV(nPos) - nodeV(nNeg);
      const ev = evaluateSolarCell(comp, vCell);
      stampG(nPos, nNeg, ev.gEq);
      stampI(nPos, nNeg, ev.iNetIntoPos - ev.gEq * vCell);
      return true;
    }

    case 'fuse':
    case 'ptc_fuse':
    case 'breaker': {
      const pSt = state.protectionState.get(comp.id);
      const tripped =
        comp.type === 'breaker'
          ? Boolean(pSt?.tripped || comp.props.tripped)
          : Boolean(pSt?.tripped);
      const rOn = Math.max(0.01, Number(comp.props.resistance ?? 0.05));
      stampG(getPinNode(comp.id, 'a'), getPinNode(comp.id, 'b'), tripped ? 1e-8 : 1 / rOn);
      return true;
    }

    case 'tvs_diode': {
      const nA = getPinNode(comp.id, 'a');
      const nK = getPinNode(comp.id, 'k');
      const vz = Math.max(1.8, Number(comp.props.vBreakdown ?? 15));
      const bidir = Boolean(comp.props.bidirectional ?? true);
      if (bidir) {
        const vd = nodeV(nA) - nodeV(nK);
        const absV = Math.abs(vd);
        if (absV > vz) {
          const excess = absV - vz;
          const g = 2.0;
          const i = Math.sign(vd) * (excess * g);
          stampG(nA, nK, g);
          stampI(nA, nK, i - g * vd);
        } else {
          stampG(nA, nK, 1e-7);
        }
      } else {
        stampShockleyPair(env, comp.id, nA, nK, { vf: 0.7, rs: 0.5, n: 1.5, isZener: true, vz });
      }
      return true;
    }

    case 'photodiode': {
      const nA = getPinNode(comp.id, 'a');
      const nK = getPinNode(comp.id, 'k');
      const vd = nodeV(nA) - nodeV(nK);
      const ev = evaluatePhotodiode(comp, vd);
      stampG(nA, nK, ev.gd);
      stampI(nA, nK, ev.id - ev.gd * vd);
      return true;
    }

    case 'varactor': {
      const nA = getPinNode(comp.id, 'a');
      const nK = getPinNode(comp.id, 'k');
      const vPrev = state.capPrevV.get(comp.id) ?? 0;
      const cVar = evaluateVaractorCapacitance(comp, vPrev);
      const vdNow = nodeV(nA) - nodeV(nK);
      const fwd = evaluateVaractorConduction(comp, vdNow);
      stampG(nA, nK, fwd.gd + 1e-9);
      stampI(nA, nK, fwd.id - fwd.gd * vdNow);
      if (dt > 0) {
        const geq = cVar / dt;
        stampG(nA, nK, geq);
        stampI(nK, nA, geq * vPrev);
      }
      return true;
    }

    case 'tunnel_diode': {
      const nA = getPinNode(comp.id, 'a');
      const nK = getPinNode(comp.id, 'k');
      const vd = nodeV(nA) - nodeV(nK);
      const ev = evaluateTunnelDiode(
        vd,
        Number(comp.props.iPeak ?? 0.01),
        Number(comp.props.vPeak ?? 0.065),
      );
      stampG(nA, nK, ev.gd);
      stampI(nA, nK, ev.id - ev.gd * vd);
      return true;
    }

    case 'bridge_rectifier': {
      const nAc1 = getPinNode(comp.id, 'ac1');
      const nAc2 = getPinNode(comp.id, 'ac2');
      const nPos = getPinNode(comp.id, 'pos');
      const nNeg = getPinNode(comp.id, 'neg');
      const vf = Number(comp.props.vf ?? 0.7);
      const opts = { vf, rs: 0.4, n: 1.7, isZener: false, vz: 0 };
      stampShockleyPair(env, `${comp.id}:d1`, nAc1, nPos, opts);
      stampShockleyPair(env, `${comp.id}:d2`, nAc2, nPos, opts);
      stampShockleyPair(env, `${comp.id}:d3`, nNeg, nAc1, opts);
      stampShockleyPair(env, `${comp.id}:d4`, nNeg, nAc2, opts);
      return true;
    }

    case 'darlington_npn': {
      const nB = getPinNode(comp.id, 'b');
      const nC = getPinNode(comp.id, 'c');
      const nE = getPinNode(comp.id, 'e');
      const vb = nodeV(nB);
      const vc = nodeV(nC);
      const ve = nodeV(nE);
      const rawV1 = vb - ve;
      const rawV2 = vb - vc;
      const prevBe = env.iterBjtVbe.get(comp.id) ?? state.bjtPrevVbe.get(comp.id) ?? rawV1;
      const prevBc = env.iterBjtVbc.get(comp.id) ?? state.bjtPrevVbc.get(comp.id) ?? rawV2;
      const v1 = pnjlim(rawV1, prevBe, 0.0517, 1.25);
      const v2 = pnjlim(rawV2, prevBc, 0.02585, 0.65);
      if (Math.abs(v1 - rawV1) > 1e-6 || Math.abs(v2 - rawV2) > 1e-6) {
        env.onLimit();
      }
      env.iterBjtVbe.set(comp.id, v1);
      env.iterBjtVbc.set(comp.id, v2);
      const ev = evaluateDarlingtonNpn(v1, v2, Number(comp.props.beta ?? 2500));
      const iB = matIdx(nB);
      const iC = matIdx(nC);
      const iE = matIdx(nE);
      const addJ = (row: number, col: number, g: number) => {
        if (row >= 0 && col >= 0) sys.addMatrix(row, col, g);
      };
      addJ(iB, iB, ev.gbb);
      addJ(iB, iC, ev.gbc);
      addJ(iB, iE, ev.gbe);
      addJ(iC, iB, ev.gcb);
      addJ(iC, iC, ev.gcc);
      addJ(iC, iE, ev.gce);
      addJ(iE, iB, ev.geb);
      addJ(iE, iC, ev.gec);
      addJ(iE, iE, ev.gee);
      const ibLin = -ev.gbe * v1 - ev.gbc * v2;
      const icLin = -ev.gce * v1 - ev.gcc * v2;
      const ieLin = -ev.gee * v1 - ev.gec * v2;
      if (iB >= 0) sys.addRhs(iB, ibLin - ev.ib);
      if (iC >= 0) sys.addRhs(iC, icLin - ev.ic);
      if (iE >= 0) sys.addRhs(iE, ieLin - ev.ie);
      return true;
    }

    case 'nmos_depletion':
    case 'jfet_n': {
      const nG = getPinNode(comp.id, 'g');
      const nD = getPinNode(comp.id, 'd');
      const nS = getPinNode(comp.id, 's');
      const vg = nodeV(nG);
      const vd = nodeV(nD);
      const vs = nodeV(nS);
      if (comp.type === 'jfet_n') {
        stampShockleyPair(env, `${comp.id}:gs`, nG, nS, {
          vf: 0.7,
          rs: 5,
          n: 1.5,
          isZener: false,
          vz: 0,
        });
      } else {
        stampG(nG, nS, 1e-8);
      }
      const ev = evaluateDepletionOrJfet(comp.type, vg, vd, vs, comp);
      const iG = matIdx(nG);
      const iD = matIdx(nD);
      const iS = matIdx(nS);
      const dId_dVg = ev.reversed ? -ev.gm : ev.gm;
      const dId_dVd = ev.reversed ? -(ev.gm + ev.gds) : ev.gds;
      const dId_dVs = ev.reversed ? -ev.gds : -(ev.gm + ev.gds);
      const addJ = (row: number, col: number, g: number) => {
        if (row >= 0 && col >= 0) sys.addMatrix(row, col, g);
      };
      addJ(iD, iG, dId_dVg);
      addJ(iD, iD, dId_dVd);
      addJ(iD, iS, dId_dVs);
      addJ(iS, iG, -dId_dVg);
      addJ(iS, iD, -dId_dVd);
      addJ(iS, iS, -dId_dVs);
      const idLin = dId_dVg * vg + dId_dVd * vd + dId_dVs * vs;
      const rhsD = idLin - ev.id;
      if (iD >= 0) sys.addRhs(iD, rhsD);
      if (iS >= 0) sys.addRhs(iS, -rhsD);
      return true;
    }

    case 'igbt': {
      const nG = getPinNode(comp.id, 'g');
      const nC = getPinNode(comp.id, 'c');
      const nE = getPinNode(comp.id, 'e');
      stampG(nG, nE, 1e-8);
      const vg = nodeV(nG);
      const vc = nodeV(nC);
      const ve = nodeV(nE);
      const ev = evaluateIgbt(vg, vc, ve, comp);
      const iC = matIdx(nC);
      const iE = matIdx(nE);
      const dIc_dVg = ev.reversed ? -ev.gm : ev.gm;
      const dIc_dVc = ev.reversed ? -(ev.gm + ev.gds) : ev.gds;
      const dIc_dVe = ev.reversed ? -ev.gds : -(ev.gm + ev.gds);
      const addJ = (row: number, col: number, g: number) => {
        if (row >= 0 && col >= 0) sys.addMatrix(row, col, g);
      };
      const iG = matIdx(nG);
      addJ(iC, iG, dIc_dVg);
      addJ(iC, iC, dIc_dVc);
      addJ(iC, iE, dIc_dVe);
      addJ(iE, iG, -dIc_dVg);
      addJ(iE, iC, -dIc_dVc);
      addJ(iE, iE, -dIc_dVe);
      const icLin = dIc_dVg * vg + dIc_dVc * vc + dIc_dVe * ve;
      const rhsC = icLin - ev.id;
      if (iC >= 0) sys.addRhs(iC, rhsC);
      if (iE >= 0) sys.addRhs(iE, -rhsC);
      return true;
    }

    case 'scr':
    case 'triac':
    case 'diac': {
      const pMainA = comp.type === 'triac' ? 'mt2' : 'a';
      const pMainK = comp.type === 'triac' ? 'mt1' : comp.type === 'scr' ? 'k' : 'b';
      const n1 = getPinNode(comp.id, pMainA);
      const n2 = getPinNode(comp.id, pMainK);
      const vMain = nodeV(n1) - nodeV(n2);
      const nG = comp.type === 'diac' ? 0 : getPinNode(comp.id, 'g');
      const vGate = comp.type === 'diac' ? 0 : nodeV(nG) - nodeV(n2);
      const latched = state.thyristorLatch.get(comp.id) ?? 0;
      const ev = evaluateThyristorConduction(comp.type, vMain, vGate, latched);
      stampG(n1, n2, ev.gMain);
      stampI(n1, n2, ev.iMain - ev.gMain * vMain);
      if (comp.type !== 'diac' && nG > 0) {
        stampG(nG, n2, ev.gGate);
        stampI(nG, n2, ev.iGate - ev.gGate * vGate);
      }
      return true;
    }

    case 'comparator': {
      const nP = getPinNode(comp.id, 'inp');
      const nN = getPinNode(comp.id, 'inn');
      const nVcc = getPinNode(comp.id, 'vcc');
      const nVee = getPinNode(comp.id, 'vee');
      const nOut = getPinNode(comp.id, 'out');
      stampG(nP, nN, 1e-7);
      stampG(nVcc, nVee, 1e-5);
      const prevHigh = state.compOutHigh.get(comp.id) ?? false;
      const res = evaluateComparatorOutput(
        nodeV(nP),
        nodeV(nN),
        nodeV(nVcc),
        nodeV(nVee),
        Number(comp.props.hysteresisMv ?? 10),
        prevHigh,
      );
      if (nOut > 0) {
        const gOut = 1 / 25;
        const idx = matIdx(nOut);
        sys.addMatrix(idx, idx, gOut);
        sys.addRhs(idx, gOut * res.outVoltage);
      }
      return true;
    }

    case 'inamp': {
      const nP = getPinNode(comp.id, 'inp');
      const nN = getPinNode(comp.id, 'inn');
      const nRef = getPinNode(comp.id, 'ref');
      const nOut = getPinNode(comp.id, 'out');
      const bIdx = branchIndex.get(comp.id)!;
      stampG(nP, nN, 1e-7);
      const vp = nodeV(nP);
      const vn = nodeV(nN);
      const vref = nodeV(nRef);
      const rail = Math.max(2, Number(comp.props.railV ?? 12));
      const gain = Number(comp.props.gain ?? 10);
      const vTarget = evaluateInAmpTransfer(vp, vn, vref, rail, -rail, gain);
      const iOut = matIdx(nOut);
      if (iOut >= 0) {
        sys.addMatrix(iOut, bIdx, 1);
        sys.addMatrix(bIdx, iOut, 1);
      }
      sys.addMatrix(bIdx, bIdx, -1.0);
      sys.addRhs(bIdx, vTarget);
      return true;
    }

    case 'timer_555': {
      const nVcc = getPinNode(comp.id, 'vcc');
      const nGnd = getPinNode(comp.id, 'gnd');
      const nTrig = getPinNode(comp.id, 'trig');
      const nThres = getPinNode(comp.id, 'thres');
      const nReset = getPinNode(comp.id, 'reset');
      const nCtrl = getPinNode(comp.id, 'ctrl');
      const nDisch = getPinNode(comp.id, 'disch');
      const nOut = getPinNode(comp.id, 'out');

      // Internal 5k-5k-5k divider network across Vcc..Ctrl..Gnd
      stampG(nVcc, nGnd, 1 / 15000);
      if (nCtrl > 0) {
        stampG(nVcc, nCtrl, 1 / 5000);
        stampG(nCtrl, nGnd, 1 / 10000);
      }
      // RESET is pulled high, so leaving it unwired lets the timer run
      if (nReset > 0) stampG(nReset, nVcc, 1e-5);
      for (const pid of [nTrig, nThres]) {
        if (pid > 0) sys.addMatrix(matIdx(pid), matIdx(pid), 1e-8);
      }

      // Latch is held during the Newton solve; comparators update it after convergence
      const res = timer555Drive(nodeV(nVcc), nodeV(nGnd), state.timer555Out.get(comp.id) ?? false);
      stampG(nDisch, nGnd, 1 / res.rDischarge);
      if (nOut > 0) {
        const gOut = 1 / 25;
        const idx = matIdx(nOut);
        sys.addMatrix(idx, idx, gOut);
        sys.addRhs(idx, gOut * res.outVoltage);
      }
      return true;
    }

    case 'ldo_reg': {
      const nIn = getPinNode(comp.id, 'in');
      const nGnd = getPinNode(comp.id, 'gnd');
      const nOut = getPinNode(comp.id, 'out');
      const nEn = getPinNode(comp.id, 'en');
      const res = evaluateLdoRegulator(
        nodeV(nIn),
        nodeV(nGnd),
        nEn > 0 ? nodeV(nEn) : null,
        Number(comp.props.vOut ?? 3.3),
        Number(comp.props.vDropout ?? 0.35),
      );
      stampG(nIn, nGnd, 1 / 20000);
      stampI(nIn, nGnd, res.iInQuiescent);
      // The load current is drawn from IN. In dropout the output tracks IN, so solve that implicitly.
      const gain = res.inDropout && res.rOut < 1e5 ? 1 : 0;
      stampRegulated(env, nIn, nGnd, nOut, res.vOut, res.rOut, 1, gain, nodeV(nOut) <= res.vOut);
      return true;
    }

    case 'buck_conv':
    case 'boost_conv':
    case 'charge_pump': {
      const nIn = getPinNode(comp.id, 'vin');
      const nGnd = getPinNode(comp.id, 'gnd');
      const nOut = getPinNode(comp.id, 'vout');
      const nEn = comp.type === 'charge_pump' ? 0 : getPinNode(comp.id, 'en');
      const vTarget = Number(comp.props.vOut ?? (comp.type === 'boost_conv' ? 12 : comp.type === 'charge_pump' ? 10 : 3.3));
      const vOutNow = nodeV(nOut);
      const res = evaluateSwitchingConverter(
        comp.type,
        nodeV(nIn),
        nodeV(nGnd),
        nEn > 0 ? nodeV(nEn) : null,
        vTarget,
        0,
        Number(comp.props.efficiency ?? 0.9),
      );
      stampG(nIn, nGnd, 1 / 15000);
      stampI(nIn, nGnd, res.rOut < 1e5 ? CONVERTER_IQ : 1e-6);
      // Power balance: Vin * Iin * efficiency = Vout * Iout
      const outRel = res.vOut - nodeV(nGnd);
      const ratio = res.rOut < 1e5 ? converterRatio(outRel, nodeV(nIn) - nodeV(nGnd), comp.props.efficiency) : 0;
      stampRegulated(env, nIn, nGnd, nOut, res.vOut, res.rOut, ratio, inputGain(comp.type, outRel, nodeV(nIn) - nodeV(nGnd), res.rOut), outRel * (res.vOut - vOutNow) >= 0);
      return true;
    }

    case 'adc_ic': {
      for (const pid of ['ain', 'vref', 'gnd']) {
        const n = getPinNode(comp.id, pid);
        if (n > 0) sys.addMatrix(matIdx(n), matIdx(n), 1e-7);
      }
      return true;
    }

    case 'dac_ic': {
      const nRef = getPinNode(comp.id, 'vref');
      const nGnd = getPinNode(comp.id, 'gnd');
      const nOut = getPinNode(comp.id, 'out');
      stampG(nRef, nGnd, 1e-6);
      let code = 0;
      for (let b = 0; b < 4; b++) {
        const nb = getPinNode(comp.id, `d${b}`);
        if (nodeV(nb) > 1.5) code |= 1 << b;
      }
      const vOut = evaluateDacVoltage(nodeV(nRef), nodeV(nGnd), code / 15);
      if (nOut > 0) {
        const gOut = 1 / 15;
        const idx = matIdx(nOut);
        sys.addMatrix(idx, idx, gOut);
        sys.addRhs(idx, gOut * vOut);
      }
      return true;
    }

    case 'digipot': {
      const res = evaluateDigipotResistances(comp);
      const nA = getPinNode(comp.id, 'a');
      const nW = getPinNode(comp.id, 'w');
      const nB = getPinNode(comp.id, 'b');
      stampG(nA, nW, 1 / res.rTop);
      stampG(nW, nB, 1 / res.rBottom);
      const nInc = getPinNode(comp.id, 'inc');
      if (nInc > 0) sys.addMatrix(matIdx(nInc), matIdx(nInc), 1e-7);
      return true;
    }

    case 'dip_switch4': {
      for (let i = 0; i < 4; i++) {
        const closed = Boolean(comp.props[`sw${i}`]);
        stampG(getPinNode(comp.id, `a${i}`), getPinNode(comp.id, `b${i}`), closed ? 100 : 1e-8);
      }
      return true;
    }

    case 'rotary_switch': {
      const pos = Math.max(0, Math.min(3, Math.round(Number(comp.props.position ?? 0))));
      const nCom = getPinNode(comp.id, 'com');
      for (let i = 0; i < 4; i++) {
        stampG(nCom, getPinNode(comp.id, `p${i}`), i === pos ? 100 : 1e-8);
      }
      return true;
    }

    case 'keypad_4x4': {
      const pressed = Number(comp.props.pressedKey ?? -1);
      const activeR = pressed >= 0 && pressed < 16 ? Math.floor(pressed / 4) : -1;
      const activeC = pressed >= 0 && pressed < 16 ? pressed % 4 : -1;
      for (let r = 0; r < 4; r++) {
        const nR = getPinNode(comp.id, `r${r}`);
        for (let c = 0; c < 4; c++) {
          const nC = getPinNode(comp.id, `c${c}`);
          const closed = r === activeR && c === activeC;
          stampG(nR, nC, closed ? 50 : 1e-8);
        }
      }
      return true;
    }

    case 'pull_bus': {
      const nVdd = getPinNode(comp.id, 'vdd');
      const r = Math.max(100, Number(comp.props.resistance ?? 10000));
      const g = 1 / r;
      for (let i = 0; i < 4; i++) {
        stampG(nVdd, getPinNode(comp.id, `d${i}`), g);
      }
      return true;
    }

    case 'optocoupler': {
      const nA = getPinNode(comp.id, 'a');
      const nK = getPinNode(comp.id, 'k');
      const nC = getPinNode(comp.id, 'c');
      const nE = getPinNode(comp.id, 'e');
      const ev = evaluateOptocoupler(nodeV(nA), nodeV(nK), nodeV(nC), nodeV(nE), comp);
      stampShockleyPair(env, `${comp.id}:led`, nA, nK, {
        vf: ev.ledVf,
        rs: 8.0,
        n: 1.8,
        isZener: false,
        vz: 0,
      });
      // Active region is a current source, saturation a resistor
      const active = ev.rCeEffective < 1e7 && ev.rCeEffective > Math.max(15, 0.25 / ev.collectorLimitAmps);
      if (active) stampI(nC, nE, ev.collectorLimitAmps);
      else stampG(nC, nE, 1 / ev.rCeEffective);
      return true;
    }

    case 'dc_motor': {
      const nPos = getPinNode(comp.id, 'pos');
      const nNeg = getPinNode(comp.id, 'neg');
      const bIdx = branchIndex.get(comp.id)!;
      const iP = matIdx(nPos);
      const iN = matIdx(nNeg);
      const prevOmega = state.motorOmega.get(comp.id) ?? 0;
      const iPrev = state.indPrevI.get(comp.id) ?? 0;
      const mRes = stepDcMotor(nodeV(nPos), nodeV(nNeg), prevOmega, comp, Math.max(1e-6, dt));
      if (iP >= 0) {
        sys.addMatrix(iP, bIdx, 1);
        sys.addMatrix(bIdx, iP, 1);
      }
      if (iN >= 0) {
        sys.addMatrix(iN, bIdx, -1);
        sys.addMatrix(bIdx, iN, -1);
      }
      const req = dt > 0 ? mRes.lArmature / dt : 0;
      sys.addMatrix(bIdx, bIdx, -(req + mRes.rArmature));
      sys.addRhs(bIdx, mRes.backEmf - (dt > 0 ? req * iPrev : 0));
      return true;
    }

    case 'stepper_motor': {
      const bBase = branchIndex.get(comp.id)!;
      const prevCurr = state.multiBranchPrevI.get(comp.id) ?? [0, 0];
      const stRes = stepStepperMotor(0, 0, state.stepperAngle.get(comp.id) ?? 0, comp, Math.max(1e-6, dt));
      const coils: [string, string, number][] = [
        ['a_p', 'a_n', 0],
        ['b_p', 'b_n', 1],
      ];
      for (const [p, n, idx] of coils) {
        const iP = matIdx(getPinNode(comp.id, p));
        const iN = matIdx(getPinNode(comp.id, n));
        const bRow = bBase + idx;
        if (iP >= 0) {
          sys.addMatrix(iP, bRow, 1);
          sys.addMatrix(bRow, iP, 1);
        }
        if (iN >= 0) {
          sys.addMatrix(iN, bRow, -1);
          sys.addMatrix(bRow, iN, -1);
        }
        const req = dt > 0 ? stRes.lCoil / dt : 0;
        sys.addMatrix(bRow, bRow, -(req + stRes.rCoil));
        if (dt > 0) sys.addRhs(bRow, -req * (prevCurr[idx] ?? 0));
      }
      return true;
    }

    case 'servo_motor': {
      const nVcc = getPinNode(comp.id, 'vcc');
      const nGnd = getPinNode(comp.id, 'gnd');
      const nPwm = getPinNode(comp.id, 'pwm');
      if (nPwm > 0) sys.addMatrix(matIdx(nPwm), matIdx(nPwm), 1e-7);
      const prevAng = state.servoAngle.get(comp.id) ?? 90;
      const duty = state.servoPwm.get(comp.id)?.norm ?? Number(comp.props.targetDuty ?? 0.5);
      const sRes = stepServoMotor(nodeV(nPwm), nodeV(nVcc), nodeV(nGnd), prevAng, duty, dt);
      stampI(nVcc, nGnd, sRes.iDrawAmps);
      stampG(nVcc, nGnd, 1e-4);
      return true;
    }

    case 'dmm': {
      const plan = planDmm(comp, getDmmRuntime(state.dmm, comp));
      const nVp = getPinNode(comp.id, 'vp');
      const nCom = getPinNode(comp.id, 'com');
      const nMa = getPinNode(comp.id, 'ma');
      stampG(nVp, nCom, plan.gVpCom);
      stampG(nMa, nCom, plan.gMaCom);
      if (plan.gSrc > 0 && plan.vSrc !== 0) stampI(nCom, nVp, plan.vSrc * plan.gSrc);
      return true;
    }

    default:
      return false;
  }
}

export interface TelemetryEnv {
  dt: number;
  converged: boolean;
  nodeVoltages: Float64Array;
  xPrev: Float64Array;
  branchIndex: Map<string, number>;
  getPinNode: (compId: string, pinId: string) => number;
  state: ParametricSolverState;
  pinCurrentsByComp: Record<string, number[]>;
  powerByComp: Record<string, number>;
  overloadedByComp: Record<string, boolean>;
  burnedOutByComp: Record<string, boolean>;
  failureReasonByComp: Record<string, string>;
  motorRpmByComp: Record<string, number>;
  socPctByComp: Record<string, number>;
  latchStateByComp: Record<string, string>;
  /** Digital multimeter display state per meter (optional so older callers keep compiling) */
  dmmByComp?: Record<string, DmmTelemetry>;
  /** Light output per LED-like part (optional; extra modules such as the laser module report it) */
  ledBrightnessByComp?: Record<string, number>;
}

/**
 * Post-solve telemetry computation & stateful updates for all parametric component families.
 */
export function extractParametricTelemetry(comp: PlacedComponent, env: TelemetryEnv, pinsLen = 2): boolean {
  const { dt, converged, nodeVoltages, xPrev, branchIndex, getPinNode, state } = env;
  const nv = (pinId: string) => nodeVoltages[getPinNode(comp.id, pinId)] ?? 0;
  const devId = typeof comp.props.deviceId === 'string' ? comp.props.deviceId : '';
  if (devId && extractBuiltinAnalogTelemetry(comp, devId, env, pinsLen)) {
    return true;
  }

  switch (comp.type) {
    case 'capacitor': {
      const vDiff = nv('a') - nv('b');
      const vCapPrev = state.capPrevV.get(comp.id) ?? 0;
      const alreadyFailed = state.capFailedReason.has(comp.id);
      const iCapPrev = state.trapz ? state.capPrevI.get(comp.id) : undefined;
      const model = evaluateCapacitorModel(comp, dt, vCapPrev, vDiff, alreadyFailed, iCapPrev);
      const failed = alreadyFailed || model.reverseFault || model.overvoltageFault;
      let i = 0;
      if (failed) {
        i = model.gEff * vDiff;
        const reason =
          state.capFailedReason.get(comp.id) ??
          (model.reverseFault
            ? `${comp.label} reverse-polarity breakdown (${vDiff.toFixed(2)}V)!`
            : `${comp.label} overvoltage dielectric failure (${vDiff.toFixed(1)}V)!`);
        if (converged && !alreadyFailed) {
          state.capFailedReason.set(comp.id, reason);
        }
        env.burnedOutByComp[comp.id] = true;
        env.overloadedByComp[comp.id] = true;
        env.failureReasonByComp[comp.id] = reason;
      } else if (dt > 0) {
        i = model.gEff * vDiff - model.iHist;
        const iCap = i - vDiff * model.gLeak;
        const iMean = iCapPrev === undefined ? iCap : (iCap + iCapPrev) / 2;
        if (converged) {
          state.capPrevV.set(comp.id, vCapPrev + (iMean * dt) / model.capacitance);
          state.capPrevI.set(comp.id, iCap);
        }
      }
      env.pinCurrentsByComp[comp.id] = [i, -i];
      env.powerByComp[comp.id] = Math.abs(vDiff * i);
      return true;
    }

    case 'inductor':
    case 'solenoid': {
      const bIdx = branchIndex.get(comp.id)!;
      const i = xPrev[bIdx]!;
      const vDiff = nv('a') - nv('b');
      if (converged) {
        const { rDcr } = evaluateInductorParams(comp, state.indPrevI.get(comp.id) ?? 0);
        state.indPrevI.set(comp.id, i);
        state.indPrevV.set(comp.id, vDiff - rDcr * i);
      }
      env.pinCurrentsByComp[comp.id] = [i, -i];
      env.powerByComp[comp.id] = Math.abs(vDiff * i);
      return true;
    }

    case 'transformer':
    case 'coupled_inductor':
    case 'transformer_ct': {
      const bBase = branchIndex.get(comp.id)!;
      const kCount = countComponentBranches(comp.type);
      const curr: number[] = [];
      for (let k = 0; k < kCount; k++) curr.push(xPrev[bBase + k] ?? 0);
      if (converged) state.multiBranchPrevI.set(comp.id, curr);
      if (comp.type === 'transformer_ct') {
        const i1 = curr[0]!;
        const i2 = curr[1]!;
        const i3 = curr[2]!;
        env.pinCurrentsByComp[comp.id] = [i1, -i1, i2, i3 - i2, -i3];
      } else {
        env.pinCurrentsByComp[comp.id] = [curr[0]!, -curr[0]!, curr[1]!, -curr[1]!];
      }
      env.powerByComp[comp.id] = Math.abs((nv('p1') - nv('p2')) * curr[0]!);
      return true;
    }

    case 'ldr':
    case 'thermistor': {
      const r =
        comp.type === 'ldr'
          ? computeLdrResistance(comp)
          : computeThermistorResistance(comp, (state.prevPower.get(comp.id) ?? 0) * 40);
      const vDiff = nv('a') - nv('b');
      const i = vDiff / r;
      const p = Math.abs(vDiff * i);
      if (converged) state.prevPower.set(comp.id, p);
      env.pinCurrentsByComp[comp.id] = [i, -i];
      env.powerByComp[comp.id] = p;
      env.overloadedByComp[comp.id] = p > Number(comp.props.maxPower ?? 0.5);
      return true;
    }

    case 'varistor': {
      const vDiff = nv('a') - nv('b');
      const ev = evaluateVaristor(
        vDiff,
        Number(comp.props.vClamp ?? 18),
        Number(comp.props.alpha ?? 14),
      );
      env.pinCurrentsByComp[comp.id] = [ev.id, -ev.id];
      env.powerByComp[comp.id] = Math.abs(vDiff * ev.id);
      return true;
    }

    case 'res_array': {
      const r = Math.max(0.1, Number(comp.props.resistance ?? 10000));
      const currents: number[] = [];
      let p = 0;
      for (let k = 1; k <= 4; k++) {
        const vd = nv(`a${k}`) - nv(`b${k}`);
        const ik = vd / r;
        currents.push(ik, -ik);
        p += Math.abs(vd * ik);
      }
      env.pinCurrentsByComp[comp.id] = currents;
      env.powerByComp[comp.id] = p;
      return true;
    }

    case 'current_source': {
      const iVal = Number(comp.props.current ?? 0.01);
      const vDiff = nv('pos') - nv('neg');
      env.pinCurrentsByComp[comp.id] = [-iVal, iVal];
      env.powerByComp[comp.id] = Math.abs(vDiff * iVal);
      return true;
    }

    case 'battery': {
      const bIdx = branchIndex.get(comp.id)!;
      const iBranch = xPrev[bIdx]!;
      const prevSoc = state.batterySoc.get(comp.id) ?? Number(comp.props.socPct ?? 100) / 100;
      const capMah = Math.max(10, Number(comp.props.capacityMah ?? 2200));
      const nextSoc =
        converged && dt > 0
          ? Math.max(0, Math.min(1, prevSoc + (iBranch * dt) / (capMah * 3.6)))
          : prevSoc;
      if (converged) state.batterySoc.set(comp.id, nextSoc);
      env.pinCurrentsByComp[comp.id] = [iBranch, -iBranch];
      env.powerByComp[comp.id] = Math.abs((nv('pos') - nv('neg')) * iBranch);
      env.socPctByComp[comp.id] = Math.round(nextSoc * 1000) / 10;
      return true;
    }

    case 'solar_cell': {
      const vCell = nv('pos') - nv('neg');
      const ev = evaluateSolarCell(comp, vCell);
      env.pinCurrentsByComp[comp.id] = [ev.iNetIntoPos, -ev.iNetIntoPos];
      env.powerByComp[comp.id] = Math.abs(vCell * ev.iNetIntoPos);
      return true;
    }

    case 'fuse':
    case 'ptc_fuse':
    case 'breaker': {
      const prev: ProtectionTripState = state.protectionState.get(comp.id) ?? {
        tripped: Boolean(comp.props.tripped),
        thermalEnergy: 0,
      };
      const rOn = Math.max(0.01, Number(comp.props.resistance ?? 0.05));
      const vDiff = nv('a') - nv('b');
      const i = vDiff / (prev.tripped ? 1e8 : rOn);
      const stepRes = converged
        ? updateProtectionDevice(comp, prev, i, Math.max(0, dt))
        : { nextState: prev, resistance: rOn };
      if (converged) state.protectionState.set(comp.id, stepRes.nextState);
      env.pinCurrentsByComp[comp.id] = [i, -i];
      env.powerByComp[comp.id] = Math.abs(vDiff * i);
      if (stepRes.nextState.tripped) {
        env.burnedOutByComp[comp.id] = true;
        env.overloadedByComp[comp.id] = true;
        env.failureReasonByComp[comp.id] = `${comp.label} tripped on overcurrent (${Math.abs(i).toFixed(2)}A)`;
      }
      return true;
    }

    case 'tvs_diode': {
      const vd = nv('a') - nv('k');
      const vz = Math.max(1.8, Number(comp.props.vBreakdown ?? 15));
      const i = Math.abs(vd) > vz ? Math.sign(vd) * (Math.abs(vd) - vz) * 2.0 : vd * 1e-7;
      env.pinCurrentsByComp[comp.id] = [i, -i];
      env.powerByComp[comp.id] = Math.abs(vd * i);
      return true;
    }

    case 'photodiode': {
      const vd = nv('a') - nv('k');
      const ev = evaluatePhotodiode(comp, vd);
      env.pinCurrentsByComp[comp.id] = [ev.id, -ev.id];
      env.powerByComp[comp.id] = Math.abs(vd * ev.id);
      return true;
    }

    case 'varactor': {
      const vd = nv('a') - nv('k');
      const vPrev = state.capPrevV.get(comp.id) ?? 0;
      const cVar = evaluateVaractorCapacitance(comp, vPrev);
      const fwd = evaluateVaractorConduction(comp, vd);
      const iCap = dt > 0 ? (cVar / dt) * (vd - vPrev) : vd * 1e-9;
      const i = iCap + fwd.id;
      if (converged) state.capPrevV.set(comp.id, vd);
      env.pinCurrentsByComp[comp.id] = [i, -i];
      env.powerByComp[comp.id] = Math.abs(vd * i);
      return true;
    }

    case 'tunnel_diode': {
      const vd = nv('a') - nv('k');
      const ev = evaluateTunnelDiode(
        vd,
        Number(comp.props.iPeak ?? 0.01),
        Number(comp.props.vPeak ?? 0.065),
      );
      env.pinCurrentsByComp[comp.id] = [ev.id, -ev.id];
      env.powerByComp[comp.id] = Math.abs(vd * ev.id);
      return true;
    }

    case 'bridge_rectifier': {
      const ac1 = nv('ac1');
      const ac2 = nv('ac2');
      const pos = nv('pos');
      const neg = nv('neg');
      const vf = Number(comp.props.vf ?? 0.7);
      const opts = { vf, rs: 0.4, n: 1.7, isZener: false, vz: 0 };
      const d1 = evaluateDiode(ac1 - pos, opts).id;
      const d2 = evaluateDiode(ac2 - pos, opts).id;
      const d3 = evaluateDiode(neg - ac1, opts).id;
      const d4 = evaluateDiode(neg - ac2, opts).id;
      env.pinCurrentsByComp[comp.id] = [d1 - d3, d2 - d4, -(d1 + d2), d3 + d4];
      env.powerByComp[comp.id] =
        Math.max(0, (ac1 - pos) * d1) +
        Math.max(0, (ac2 - pos) * d2) +
        Math.max(0, (neg - ac1) * d3) +
        Math.max(0, (neg - ac2) * d4);
      return true;
    }

    case 'darlington_npn': {
      const vb = nv('b');
      const vc = nv('c');
      const ve = nv('e');
      const ev = evaluateDarlingtonNpn(vb - ve, vb - vc, Number(comp.props.beta ?? 2500));
      env.pinCurrentsByComp[comp.id] = [ev.ib, ev.ic, ev.ie];
      const p = Math.max(0, vb * ev.ib + vc * ev.ic + ve * ev.ie);
      env.powerByComp[comp.id] = p;
      env.overloadedByComp[comp.id] = p > Number(comp.props.maxPower ?? 1.5);
      return true;
    }

    case 'nmos_depletion':
    case 'jfet_n': {
      const vg = nv('g');
      const vd = nv('d');
      const vs = nv('s');
      const ev = evaluateDepletionOrJfet(comp.type, vg, vd, vs, comp);
      // The JFET gate is a real junction: it conducts when forward biased.
      const ig =
        comp.type === 'jfet_n'
          ? evaluateDiode(vg - vs, { vf: 0.7, rs: 5, n: 1.5, isZener: false, vz: 0 }).id
          : 1e-8 * (vg - vs);
      env.pinCurrentsByComp[comp.id] = [ig, ev.id, ev.is - ig];
      const p = Math.max(0, (vd - vs) * ev.id);
      env.powerByComp[comp.id] = p;
      env.overloadedByComp[comp.id] = p > Number(comp.props.maxPower ?? 0.625);
      return true;
    }

    case 'igbt': {
      const vg = nv('g');
      const vc = nv('c');
      const ve = nv('e');
      const ev = evaluateIgbt(vg, vc, ve, comp);
      env.pinCurrentsByComp[comp.id] = [1e-8 * (vg - ve), ev.id, ev.is];
      const p = Math.max(0, (vc - ve) * ev.id);
      env.powerByComp[comp.id] = p;
      env.overloadedByComp[comp.id] = p > Number(comp.props.maxPower ?? 25);
      return true;
    }

    case 'scr':
    case 'triac':
    case 'diac': {
      const pMainA = comp.type === 'triac' ? 'mt2' : 'a';
      const pMainK = comp.type === 'triac' ? 'mt1' : comp.type === 'scr' ? 'k' : 'b';
      const vMain = nv(pMainA) - nv(pMainK);
      const vGate = comp.type === 'diac' ? 0 : nv('g') - nv(pMainK);
      const prevLatch = state.thyristorLatch.get(comp.id) ?? 0;
      const ev = evaluateThyristorConduction(comp.type, vMain, vGate, prevLatch);
      const nextLatch = converged
        ? nextThyristorLatchState(comp.type, prevLatch, vMain, ev.iMain, vGate, ev.iGate, comp)
        : prevLatch;
      if (converged) state.thyristorLatch.set(comp.id, nextLatch);
      env.pinCurrentsByComp[comp.id] =
        comp.type === 'diac'
          ? [ev.iMain, -ev.iMain]
          : comp.type === 'triac'
            ? [-(ev.iMain + ev.iGate), ev.iMain, ev.iGate]
            : [ev.iMain, -(ev.iMain + ev.iGate), ev.iGate];
      env.powerByComp[comp.id] = Math.abs(vMain * ev.iMain) + Math.abs(vGate * ev.iGate);
      env.latchStateByComp[comp.id] =
        nextLatch > 0 ? 'LATCHED (+)' : nextLatch < 0 ? 'LATCHED (-)' : 'BLOCKING';
      return true;
    }

    case 'comparator': {
      const res = evaluateComparatorOutput(
        nv('inp'),
        nv('inn'),
        nv('vcc'),
        nv('vee'),
        Number(comp.props.hysteresisMv ?? 10),
        state.compOutHigh.get(comp.id) ?? false,
      );
      if (converged) state.compOutHigh.set(comp.id, res.outHigh);
      const iOut = (res.outVoltage - nv('out')) / 25;
      env.pinCurrentsByComp[comp.id] = [0, 0, 1e-4, -1e-4, -iOut];
      env.powerByComp[comp.id] = Math.abs(nv('out') * iOut);
      return true;
    }

    case 'inamp': {
      const bIdx = branchIndex.get(comp.id)!;
      const iOut = xPrev[bIdx]!;
      env.pinCurrentsByComp[comp.id] = [0, 0, 0, iOut];
      env.powerByComp[comp.id] = Math.abs(nv('out') * iOut);
      return true;
    }

    case 'timer_555': {
      const ctrlNode = getPinNode(comp.id, 'ctrl');
      const solvedHigh = state.timer555Out.get(comp.id) ?? false;
      const res = stepTimer555(
        nv('vcc'),
        nv('gnd'),
        nv('trig'),
        nv('thres'),
        nv('reset'),
        ctrlNode > 0 ? nv('ctrl') : null,
        state.timer555Out.get(comp.id) ?? false,
      );
      if (converged) state.timer555Out.set(comp.id, res.outHigh);
      const drive = timer555Drive(nv('vcc'), nv('gnd'), solvedHigh);
      const iOut = (nv('out') - drive.outVoltage) / 25;
      const iDisch = (nv('disch') - nv('gnd')) / drive.rDischarge;
      env.pinCurrentsByComp[comp.id] = [
        (nv('vcc') - nv('gnd')) / 5000,
        -(nv('vcc') - nv('gnd')) / 5000,
        0,
        0,
        iDisch,
        0,
        iOut,
        0,
      ];
      env.powerByComp[comp.id] = Math.abs((nv('vcc') - nv('gnd')) * 2e-3);
      env.latchStateByComp[comp.id] = res.outHigh ? 'HIGH' : 'LOW (DISCH)';
      return true;
    }

    case 'ldo_reg': {
      const res = evaluateLdoRegulator(
        nv('in'),
        nv('gnd'),
        getPinNode(comp.id, 'en') > 0 ? nv('en') : null,
        Number(comp.props.vOut ?? 3.3),
        Number(comp.props.vDropout ?? 0.35),
      );
      const iOut = (nv('out') - res.vOut) / res.rOut;
      const iIn = Math.max(0, -iOut) + res.iInQuiescent + (nv('in') - nv('gnd')) / 20000;
      env.pinCurrentsByComp[comp.id] = [iIn, 0, iOut, -(iIn + iOut)]; // in, en, out, gnd
      env.powerByComp[comp.id] = Math.abs((nv('in') - nv('out')) * iIn);
      return true;
    }

    case 'buck_conv':
    case 'boost_conv':
    case 'charge_pump': {
      const vTarget = Number(comp.props.vOut ?? (comp.type === 'boost_conv' ? 12 : comp.type === 'charge_pump' ? 10 : 3.3));
      const enNode = comp.type === 'charge_pump' ? 0 : env.getPinNode(comp.id, 'en');
      const vOutNow = nv('vout');
      const res = evaluateSwitchingConverter(
        comp.type,
        nv('vin'),
        nv('gnd'),
        enNode > 0 ? nv('en') : null,
        vTarget,
        0,
        Number(comp.props.efficiency ?? 0.9),
      );
      const iOut = (vOutNow - res.vOut) / res.rOut;
      const on = res.rOut < 1e5;
      const ratio = on ? converterRatio(res.vOut - nv('gnd'), nv('vin') - nv('gnd'), comp.props.efficiency) : 0;
      const iLoad = Math.max(0, ratio * -iOut);
      const iIn = iLoad + (on ? CONVERTER_IQ : 1e-6) + (nv('vin') - nv('gnd')) / 15000;
      env.pinCurrentsByComp[comp.id] =
        comp.type === 'charge_pump'
          ? [iIn, iOut, -(iIn + iOut)]
          : [iIn, 0, iOut, -(iIn + iOut)];
      env.powerByComp[comp.id] = Math.abs((nv('vin') - nv('gnd')) * iIn - (vOutNow - nv('gnd')) * -iOut);
      return true;
    }

    case 'dac_ic': {
      const iOut = (nv('out') - nv('gnd')) / 15;
      env.pinCurrentsByComp[comp.id] = [0, 0, 0, 0, 0, 0, iOut];
      env.powerByComp[comp.id] = Math.abs(nv('out') * iOut);
      return true;
    }

    case 'digipot': {
      const res = evaluateDigipotResistances(comp);
      const ia = (nv('a') - nv('w')) / res.rTop;
      const ib = (nv('b') - nv('w')) / res.rBottom;
      env.pinCurrentsByComp[comp.id] = [ia, -(ia + ib), ib, 0];
      env.powerByComp[comp.id] = Math.abs(ia * (nv('a') - nv('w'))) + Math.abs(ib * (nv('b') - nv('w')));
      return true;
    }

    case 'dip_switch4': {
      const currents: number[] = [];
      let p = 0;
      for (let i = 0; i < 4; i++) {
        const vd = nv(`a${i}`) - nv(`b${i}`);
        const curr = vd * (Boolean(comp.props[`sw${i}`]) ? 100 : 1e-8);
        currents.push(curr, -curr);
        p += Math.abs(vd * curr);
      }
      env.pinCurrentsByComp[comp.id] = currents;
      env.powerByComp[comp.id] = p;
      return true;
    }

    case 'rotary_switch': {
      const pos = Math.max(0, Math.min(3, Math.round(Number(comp.props.position ?? 0))));
      const vCom = nv('com');
      const throws: number[] = [];
      let sum = 0;
      for (let i = 0; i < 4; i++) {
        const curr = (nv(`p${i}`) - vCom) * (i === pos ? 100 : 1e-8);
        throws.push(curr);
        sum -= curr;
      }
      env.pinCurrentsByComp[comp.id] = [sum, ...throws];
      env.powerByComp[comp.id] = 0;
      return true;
    }

    case 'keypad_4x4': {
      env.pinCurrentsByComp[comp.id] = [0, 0, 0, 0, 0, 0, 0, 0];
      env.powerByComp[comp.id] = 0;
      return true;
    }

    case 'pull_bus': {
      const vdd = nv('vdd');
      const r = Math.max(100, Number(comp.props.resistance ?? 10000));
      const ds: number[] = [];
      let sum = 0;
      let p = 0;
      for (let i = 0; i < 4; i++) {
        const id = (nv(`d${i}`) - vdd) / r;
        ds.push(id);
        sum -= id;
        p += Math.abs((nv(`d${i}`) - vdd) * id);
      }
      env.pinCurrentsByComp[comp.id] = [sum, ...ds];
      env.powerByComp[comp.id] = p;
      return true;
    }

    case 'optocoupler': {
      const ev = evaluateOptocoupler(nv('a'), nv('k'), nv('c'), nv('e'), comp);
      const vCe = nv('c') - nv('e');
      const iC = vCe / ev.rCeEffective;
      env.pinCurrentsByComp[comp.id] = [ev.ledCurrent, -ev.ledCurrent, iC, -iC];
      env.powerByComp[comp.id] = Math.abs((nv('a') - nv('k')) * ev.ledCurrent) + Math.abs(vCe * iC);
      return true;
    }

    case 'dc_motor': {
      const bIdx = branchIndex.get(comp.id)!;
      const iArm = xPrev[bIdx]!;
      const prevOmega = state.motorOmega.get(comp.id) ?? 0;
      const mRes = stepDcMotor(nv('pos'), nv('neg'), prevOmega, comp, Math.max(1e-6, dt));
      if (converged) {
        state.indPrevI.set(comp.id, iArm);
        state.motorOmega.set(comp.id, mRes.omegaRadSec);
      }
      env.pinCurrentsByComp[comp.id] = [iArm, -iArm];
      env.powerByComp[comp.id] = Math.abs((nv('pos') - nv('neg')) * iArm);
      env.motorRpmByComp[comp.id] = Math.round(mRes.rpm);
      if (mRes.burnedOut) {
        env.burnedOutByComp[comp.id] = true;
        env.overloadedByComp[comp.id] = true;
        env.failureReasonByComp[comp.id] = 'Motor armature winding burned out due to excess stall power';
      }
      return true;
    }

    case 'stepper_motor': {
      const bBase = branchIndex.get(comp.id)!;
      const iA = xPrev[bBase]!;
      const iB = xPrev[bBase + 1]!;
      if (converged) state.multiBranchPrevI.set(comp.id, [iA, iB]);
      const stRes = stepStepperMotor(
        nv('a_p') - nv('a_n'),
        nv('b_p') - nv('b_n'),
        state.stepperAngle.get(comp.id) ?? 0,
        comp,
        Math.max(1e-6, dt),
      );
      if (converged) state.stepperAngle.set(comp.id, stRes.angleDeg);
      env.pinCurrentsByComp[comp.id] = [iA, -iA, iB, -iB];
      env.powerByComp[comp.id] =
        Math.abs((nv('a_p') - nv('a_n')) * iA) + Math.abs((nv('b_p') - nv('b_n')) * iB);
      env.motorRpmByComp[comp.id] = Math.round(stRes.rpm);
      return true;
    }

    case 'servo_motor': {
      // Current was stamped with the duty known before this step's PWM sample.
      const stampedDuty = state.servoPwm.get(comp.id)?.norm ?? Number(comp.props.targetDuty ?? 0.5);
      const drawn = stepServoMotor(nv('pwm'), nv('vcc'), nv('gnd'), state.servoAngle.get(comp.id) ?? 90, stampedDuty, dt).iDrawAmps;
      let pwm = state.servoPwm.get(comp.id);
      if (converged) {
        if (!pwm) state.servoPwm.set(comp.id, (pwm = createServoPwm()));
        trackServoPwm(pwm, nv('pwm') - nv('gnd') > 1.5, dt);
      }
      const sRes = stepServoMotor(
        nv('pwm'),
        nv('vcc'),
        nv('gnd'),
        state.servoAngle.get(comp.id) ?? 90,
        pwm?.norm ?? Number(comp.props.targetDuty ?? 0.5),
        dt,
      );
      if (converged) state.servoAngle.set(comp.id, sRes.angleDeg);
      const iVcc = drawn + 1e-4 * (nv('vcc') - nv('gnd'));
      env.pinCurrentsByComp[comp.id] = [iVcc, -iVcc, 0];
      env.powerByComp[comp.id] = Math.abs((nv('vcc') - nv('gnd')) * sRes.iDrawAmps);
      env.motorRpmByComp[comp.id] = Math.round(sRes.angleDeg);
      return true;
    }

    case 'dmm': {
      const rt = getDmmRuntime(state.dmm, comp);
      const plan = planDmm(comp, rt);
      const vVp = nv('vp');
      const vCom = nv('com');
      const vMa = nv('ma');
      const vm = vVp - vCom;
      const iMa = (vMa - vCom) * plan.gMaCom;
      const iVp = plan.gVpCom * vm - plan.vSrc * plan.gSrc;
      const tel = stepDmm(comp, rt, plan, { vm, iA: iMa, dt, advance: converged });
      if (env.dmmByComp) env.dmmByComp[comp.id] = tel;
      env.pinCurrentsByComp[comp.id] = [iMa, -(iMa + iVp), iVp];
      env.powerByComp[comp.id] = Math.abs(vm * iVp) + Math.abs((vMa - vCom) * iMa);
      if (tel.fuseBlown && (plan.mode === 'dca' || plan.mode === 'aca')) {
        env.overloadedByComp[comp.id] = true;
        env.failureReasonByComp[comp.id] = `${comp.label} internal fuse blown (overcurrent)`;
      }
      return true;
    }

    default:
      return false;
  }
}
