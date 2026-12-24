import { getComponentDef } from '../catalog.ts';
import type { CustomIcDefinition } from '../customIc/types.ts';
import type {
  CompiledNetlist,
  DmmTelemetry,
  LogicValue,
  PlacedComponent,
  WaveformType,
} from '../types.ts';
import {
  evaluateDiode,
  evaluateNmos,
  evaluateNpnBjt,
  evaluatePmos,
  evaluatePnpBjt,
  evalWaveform,
  getLedVf,
  G_MIN,
  pnjlim,
} from './devices.ts';
import { LinearSystem } from './linearSolver.ts';
import {
  clearParametricSolverState,
  countComponentBranches,
  createParametricSolverState,
  extractParametricTelemetry,
  stampParametricComponent,
  type StampEnv,
  type TelemetryEnv,
} from './parametricStamp.ts';
import { sourceDeviceBranches, sourceDeviceTelemetry, stampSourceDevice } from '../sources/stamp.ts';

/** Supply voltage of a development-board power header pin (`3v3`, `3v32`, `5v` …), or null for other pins */
const railVoltages = new Map<string, number | null>();
function boardRailVoltage(pinId: string): number | null {
  let v = railVoltages.get(pinId);
  if (v === undefined) {
    v = /^3v3\d*$/.test(pinId) ? 3.3 : /^5v\d*$/.test(pinId) ? 5.0 : null;
    railVoltages.set(pinId, v);
  }
  return v;
}

export interface MixedSignalDriver {
  compId: string;
  pinId: string;
  node: number;
  state: LogicValue;
  vdd: number;
  rOut: number; // 25..40 ohm when driving, 1e7 when Z, or pullup
  pullup?: boolean;
  /** Optional analog override (e.g. PWM fast average or exact voltage) */
  analogVoltage?: number;
}

export interface MnaSolveResult {
  converged: boolean;
  iterations: number;
  nodeVoltages: Float64Array;
  pinCurrentsByComp: Record<string, number[]>;
  powerByComp: Record<string, number>;
  ledBrightnessByComp: Record<string, number>;
  overloadedByComp: Record<string, boolean>;
  burnedOutByComp: Record<string, boolean>;
  failureReasonByComp: Record<string, string>;
  motorRpmByComp: Record<string, number>;
  socPctByComp: Record<string, number>;
  latchStateByComp: Record<string, string>;
  relayClosedByComp: Record<string, boolean>;
  dmmByComp: Record<string, DmmTelemetry>;
}

/**
 * Stateful Modified Nodal Analysis (MNA) transient & DC operating-point solver.
 * Handles linear passives, Backward-Euler capacitors & inductors, voltage sources,
 * Shockley diodes/LEDs/Zeners, Ebers-Moll NPN/PNP BJTs, Shichman-Hodges NMOS/PMOS,
 * relays, saturating Op-Amps, and mixed-signal CMOS pin drivers.
 */
const TRAPZ_SAFE = new Set(['ground', 'func_gen', 'dc_source', 'resistor', 'capacitor', 'inductor']);

export class MnaSolver {
  private sys = new LinearSystem(64);
  private prevVoltages = new Float64Array(0);
  private pState = createParametricSolverState();
  private capPrevV = this.pState.capPrevV;
  private indPrevI = this.pState.indPrevI;
  private bjtPrevVbe = this.pState.bjtPrevVbe;
  private bjtPrevVbc = this.pState.bjtPrevVbc;
  private diodePrevVd = this.pState.diodePrevVd;
  private relayState = new Map<string, boolean>();
  private pinCaches = new WeakMap<CompiledNetlist['pinToNode'], Map<string, Map<string, number>>>();

  resetState(): void {
    this.prevVoltages.fill(0);
    this.capPrevV.clear();
    this.indPrevI.clear();
    this.pState.capPrevI.clear();
    this.pState.indPrevV.clear();
    this.bjtPrevVbe.clear();
    this.bjtPrevVbc.clear();
    this.diodePrevVd.clear();
    this.relayState.clear();
    clearParametricSolverState(this.pState);
  }

  /**
   * Solves one MNA step at time `t` with step size `dt` (dt === 0 means DC operating point).
   */
  step(
    components: PlacedComponent[],
    netlist: CompiledNetlist,
    t: number,
    dt: number,
    mixedDrivers: MixedSignalDriver[] = [],
    _bisectDepth = 0,
    customIcs?: Record<string, CustomIcDefinition>,
  ): MnaSolveResult {
    const nNodes = netlist.nodeCount;
    const nUnknownV = Math.max(0, nNodes - 1); // node 0 is GND

    // Count branch currents needed for ideal voltage sources, inductors, transformers, motors, op-amps
    const branchIndex = new Map<string, number>();
    let branchCount = 0;
    for (const comp of components) {
      const cnt = sourceDeviceBranches(comp) ?? countComponentBranches(comp.type);
      if (cnt > 0) {
        branchIndex.set(comp.id, nUnknownV + branchCount);
        branchCount += cnt;
      }
    }

    const totalDim = nUnknownV + branchCount;
    if (this.prevVoltages.length !== nNodes) {
      const next = new Float64Array(nNodes);
      next.set(this.prevVoltages.subarray(0, Math.min(this.prevVoltages.length, nNodes)));
      this.prevVoltages = next;
    }

    // Trapezoidal only for linear sine-driven or LC circuits (backward Euler damps resonance);
    // switching edges would make it ring
    this.pState.trapz =
      (components.some((c) => c.type === 'func_gen')
        ? components.every((c) => c.type !== 'func_gen' || (c.props.waveform ?? 'sine') === 'sine')
        : components.some((c) => c.type === 'inductor') && components.some((c) => c.type === 'capacitor')) &&
      components.every((c) => !c.props.deviceId && TRAPZ_SAFE.has(c.type));

    const xPrev = new Float64Array(totalDim);
    for (let n = 1; n < nNodes; n++) {
      xPrev[n - 1] = this.prevVoltages[n]!;
    }
    for (const comp of components) {
      if (comp.type === 'inductor' || comp.type === 'solenoid' || comp.type === 'dc_motor') {
        const bIdx = branchIndex.get(comp.id)!;
        xPrev[bIdx] = this.indPrevI.get(comp.id) ?? 0;
      } else if (
        comp.type === 'transformer' ||
        comp.type === 'coupled_inductor' ||
        comp.type === 'transformer_ct' ||
        comp.type === 'stepper_motor'
      ) {
        const bIdx = branchIndex.get(comp.id)!;
        const prev = this.pState.multiBranchPrevI.get(comp.id);
        if (prev) {
          for (let k = 0; k < prev.length; k++) {
            xPrev[bIdx + k] = prev[k] ?? 0;
          }
        }
      }
    }

    // Helper: map 1-based node (or 0 for GND) to matrix index (-1 for GND)
    const matIdx = (node: number): number => node - 1;
    // Looked up many times per step: cached per netlist to avoid building `comp:pin` strings each time
    let pinCache = this.pinCaches.get(netlist.pinToNode);
    if (!pinCache) {
      pinCache = new Map();
      this.pinCaches.set(netlist.pinToNode, pinCache);
    }
    const getPinNode = (compId: string, pinId: string): number => {
      let pins = pinCache.get(compId);
      if (!pins) {
        pins = new Map();
        pinCache.set(compId, pins);
      }
      let node = pins.get(pinId);
      if (node === undefined) {
        node = netlist.pinToNode[`${compId}:${pinId}`] ?? 0;
        pins.set(pinId, node);
      }
      return node;
    };

    const maxNewtonIters = 56;
    let converged = false;
    let iterations = 0;

    // Seed nonlinear junction tracking for Newton step damping
    const iterDiodeVd = new Map<string, number>();
    const iterBjtVbe = new Map<string, number>();
    const iterBjtVbc = new Map<string, number>();

    const buildAndSolve = (gminBoost: number, initMode: 'keep' | 'prev' | 'zero'): boolean => {
      if (initMode === 'prev') {
        for (let n = 1; n < nNodes; n++) {
          xPrev[n - 1] = this.prevVoltages[n]!;
        }
      } else if (initMode === 'zero') {
        xPrev.fill(0, 0, nUnknownV);
      }
      iterDiodeVd.clear();
      iterBjtVbe.clear();
      iterBjtVbc.clear();

      const opampLimit = new Map<number, number>();
      for (let iter = 0; iter < maxNewtonIters; iter++) {
        iterations = iter + 1;
        this.sys.reset(totalDim);
        let limitedThisIter = false;

        // Weak G_min from every non-ground node to ground to prevent floating subcircuit singularity
        const gGroundShunt = G_MIN + gminBoost;
        for (let i = 0; i < nUnknownV; i++) {
          this.sys.addMatrix(i, i, gGroundShunt);
        }

        const stampG = (nA: number, nB: number, g: number) => {
          const iA = matIdx(nA);
          const iB = matIdx(nB);
          if (iA >= 0) this.sys.addMatrix(iA, iA, g);
          if (iB >= 0) this.sys.addMatrix(iB, iB, g);
          if (iA >= 0 && iB >= 0) {
            this.sys.addMatrix(iA, iB, -g);
            this.sys.addMatrix(iB, iA, -g);
          }
        };

        const stampI = (nFrom: number, nTo: number, current: number) => {
          // Stamps current source flowing from nFrom -> nTo into RHS
          const iFrom = matIdx(nFrom);
          const iTo = matIdx(nTo);
          if (iFrom >= 0) this.sys.addRhs(iFrom, -current);
          if (iTo >= 0) this.sys.addRhs(iTo, current);
        };

        const nodeV = (node: number): number => (node === 0 ? 0 : xPrev[node - 1]!);

        const stampEnv: StampEnv = {
          sys: this.sys,
          dt,
          xPrev,
          branchIndex,
          matIdx,
          getPinNode,
          nodeV,
          stampG,
          stampI,
          state: this.pState,
          iterDiodeVd,
          iterBjtVbe,
          iterBjtVbc,
          onLimit: () => {
            limitedThisIter = true;
          },
        };

        // Stamp mixed-signal CMOS drivers
        for (const drv of mixedDrivers) {
          if (drv.node === 0) continue;
          const idx = matIdx(drv.node);
          if (drv.analogVoltage !== undefined) {
            const g = 1 / Math.max(1, drv.rOut);
            this.sys.addMatrix(idx, idx, g);
            this.sys.addRhs(idx, g * drv.analogVoltage);
          } else if (drv.state === '1') {
            const g = 1 / Math.max(1, drv.rOut);
            this.sys.addMatrix(idx, idx, g);
            this.sys.addRhs(idx, g * drv.vdd);
          } else if (drv.state === '0') {
            const g = 1 / Math.max(1, drv.rOut);
            this.sys.addMatrix(idx, idx, g);
          } else if (drv.state === 'X') {
            const g = 1 / 1000;
            this.sys.addMatrix(idx, idx, g);
            this.sys.addRhs(idx, g * (0.5 * drv.vdd));
          } else {
            // 'Z' high-impedance input (optional weak pull-up)
            if (drv.pullup) {
              const g = 1 / 20_000;
              this.sys.addMatrix(idx, idx, g);
              this.sys.addRhs(idx, g * drv.vdd);
            } else {
              this.sys.addMatrix(idx, idx, 1e-7);
            }
          }
        }

        // Stamp components
        for (const comp of components) {
          if (stampSourceDevice(comp, t, stampEnv)) continue;
          switch (comp.type) {
            case 'ground':
              break;

            case 'dc_source':
            case 'func_gen': {
              const nPos = getPinNode(comp.id, 'pos');
              const nNeg = getPinNode(comp.id, 'neg');
              const bIdx = branchIndex.get(comp.id)!;
              const iPos = matIdx(nPos);
              const iNeg = matIdx(nNeg);

              const vSrc =
                comp.type === 'dc_source'
                  ? Number(comp.props.voltage ?? 5)
                  : evalWaveform(
                    (comp.props.waveform as WaveformType) ?? 'sine',
                    t,
                    Number(comp.props.frequency ?? 120),
                    Number(comp.props.amplitude ?? 5),
                    Number(comp.props.offset ?? 0),
                    Number(comp.props.duty ?? 0.5),
                  );

              if (iPos >= 0) {
                this.sys.addMatrix(iPos, bIdx, 1);
                this.sys.addMatrix(bIdx, iPos, 1);
              }
              if (iNeg >= 0) {
                this.sys.addMatrix(iNeg, bIdx, -1);
                this.sys.addMatrix(bIdx, iNeg, -1);
              }
              // Tiny series resistance 1e-6 prevents hard singular crash if user shorts two ideal sources
              this.sys.addMatrix(bIdx, bIdx, -1e-6);
              this.sys.addRhs(bIdx, vSrc);
              break;
            }

            case 'mcu_rv32':
            case 'mcu_avr':
            case 'mcu_rp2040': {
              // Regulated onboard rails (50mOhm output impedance): every 3V3 / 5V header pin of the board
              const def = getComponentDef(comp, customIcs);
              for (const pin of def.pins) {
                const railV = boardRailVoltage(pin.id);
                const nRail = railV === null ? 0 : getPinNode(comp.id, pin.id);
                if (railV !== null && nRail > 0) {
                  const idx = matIdx(nRail);
                  const g = 20; // 1 / 0.05 ohm
                  this.sys.addMatrix(idx, idx, g);
                  this.sys.addRhs(idx, g * railV);
                }
              }
              break;
            }

            case 'resistor': {
              const nA = getPinNode(comp.id, 'a');
              const nB = getPinNode(comp.id, 'b');
              const r = Math.max(0.01, Number(comp.props.resistance ?? 220));
              stampG(nA, nB, 1 / r);
              break;
            }

            case 'potentiometer': {
              // Saved joysticks (joy_xy) are stored as 'potentiometer' with a deviceId: hand them to their model
              if (comp.props.deviceId === 'joy_xy') {
                stampParametricComponent(comp, stampEnv);
                break;
              }
              const nA = getPinNode(comp.id, 'a');
              const nB = getPinNode(comp.id, 'b');
              const nW = getPinNode(comp.id, 'w');
              const rTot = Math.max(1, Number(comp.props.resistance ?? 10000));
              const w = Math.max(0.005, Math.min(0.995, Number(comp.props.wiper ?? 0.5)));
              stampG(nA, nW, 1 / (w * rTot));
              stampG(nW, nB, 1 / ((1 - w) * rTot));
              break;
            }

            case 'switch_spst': {
              const nA = getPinNode(comp.id, 'a');
              const nB = getPinNode(comp.id, 'b');
              const closed = Boolean(comp.props.closed);
              stampG(nA, nB, closed ? 100 : 1e-8);
              break;
            }

            case 'pushbutton': {
              const nA = getPinNode(comp.id, 'a');
              const nB = getPinNode(comp.id, 'b');
              const pressed = Boolean(comp.props.pressed);
              stampG(nA, nB, pressed ? 100 : 1e-8);
              break;
            }

            case 'relay': {
              const nCoilA = getPinNode(comp.id, 'coil_a');
              const nCoilB = getPinNode(comp.id, 'coil_b');
              const nCom = getPinNode(comp.id, 'com');
              const nNo = getPinNode(comp.id, 'no');
              const nNc = getPinNode(comp.id, 'nc');
              const rCoil = Math.max(5, Number(comp.props.coilResistance ?? 120));
              stampG(nCoilA, nCoilB, 1 / rCoil);
              const energized = this.relayState.get(comp.id) ?? false;
              stampG(nCom, nNo, energized ? 50 : 1e-8);
              stampG(nCom, nNc, energized ? 1e-8 : 50);
              break;
            }

            case 'lcd_16x2': {
              const nVdd = getPinNode(comp.id, 'vdd');
              const nVss = getPinNode(comp.id, 'vss');
              // Typical ~1.5 mA backlight + logic rail load (3.3kOhm) + high-Z inputs
              stampG(nVdd, nVss, 1 / 3300);
              for (const pid of ['rs', 'e', 'd4', 'd5', 'd6', 'd7']) {
                const np = getPinNode(comp.id, pid);
                if (np > 0) this.sys.addMatrix(matIdx(np), matIdx(np), 1e-7);
              }
              break;
            }

            case 'diode':
            case 'led':
            case 'zener': {
              const nA = getPinNode(comp.id, 'a');
              const nK = getPinNode(comp.id, 'k');
              const rawVd = nodeV(nA) - nodeV(nK);
              const prevVd = iterDiodeVd.get(comp.id) ?? this.diodePrevVd.get(comp.id) ?? rawVd;
              const vf =
                comp.type === 'led'
                  ? getLedVf(String(comp.props.color ?? 'cyan'))
                  : comp.type === 'diode'
                    ? Number(comp.props.vf ?? 0.7)
                    : 0.7;
              const vCrit = Math.max(0.4, vf - 0.18);
              const vd =
                iter > 0
                  ? prevVd < vCrit - 0.25 && rawVd > vCrit
                    ? vCrit - 0.1
                    : pnjlim(rawVd, prevVd, 1.8 * 0.02585, vCrit)
                  : rawVd;
              if (Math.abs(vd - rawVd) > 1e-6) limitedThisIter = true;
              iterDiodeVd.set(comp.id, vd);

              const ev = evaluateDiode(vd, {
                vf,
                rs: comp.type === 'led' ? 4.0 : 1.5,
                n: 1.8,
                isZener: comp.type === 'zener',
                vz: Number(comp.props.vz ?? 3.3),
              });
              const iEq = ev.id - ev.gd * vd;
              stampG(nA, nK, ev.gd);
              stampI(nA, nK, iEq);
              break;
            }

            case 'seven_seg': {
              // 7 internal common-cathode LEDs from pins a..g to com
              const nCom = getPinNode(comp.id, 'com');
              const vf = getLedVf(String(comp.props.color ?? 'cyan'));
              const segPins = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
              for (const sp of segPins) {
                const nAnode = getPinNode(comp.id, sp);
                const key = `${comp.id}:${sp}`;
                const rawVd = nodeV(nAnode) - nodeV(nCom);
                const prevVd = iterDiodeVd.get(key) ?? this.diodePrevVd.get(key) ?? rawVd;
                const vCrit = Math.max(0.4, vf - 0.18);
                const vd =
                  iter > 0
                    ? prevVd < vCrit - 0.25 && rawVd > vCrit
                      ? vCrit - 0.1
                      : pnjlim(rawVd, prevVd, 1.8 * 0.02585, vCrit)
                    : rawVd;
                if (Math.abs(vd - rawVd) > 1e-6) limitedThisIter = true;
                iterDiodeVd.set(key, vd);

                const ev = evaluateDiode(vd, {
                  vf,
                  rs: 4.5,
                  n: 1.8,
                  isZener: false,
                  vz: 0,
                });
                const iEq = ev.id - ev.gd * vd;
                stampG(nAnode, nCom, ev.gd);
                stampI(nAnode, nCom, iEq);
              }
              break;
            }

            case 'npn_bjt':
            case 'pnp_bjt': {
              const isPnp = comp.type === 'pnp_bjt';
              const nB = getPinNode(comp.id, 'b');
              const nC = getPinNode(comp.id, 'c');
              const nE = getPinNode(comp.id, 'e');
              const beta = Math.max(5, Number(comp.props.beta ?? 150));

              const vb = nodeV(nB);
              const vc = nodeV(nC);
              const ve = nodeV(nE);
              const rawV1 = isPnp ? ve - vb : vb - ve; // veb for PNP, vbe for NPN
              const rawV2 = isPnp ? vc - vb : vb - vc; // vcb for PNP, vbc for NPN
              const prevV1 = iterBjtVbe.get(comp.id) ?? this.bjtPrevVbe.get(comp.id) ?? rawV1;
              const prevV2 = iterBjtVbc.get(comp.id) ?? this.bjtPrevVbc.get(comp.id) ?? rawV2;

              const stepLim = (raw: number, prev: number) =>
                prev < 0.45 && raw > 0.65 ? 0.58 : pnjlim(raw, prev, 0.02585, 0.65);
              const v1 = stepLim(rawV1, prevV1);
              const v2 = stepLim(rawV2, prevV2);
              if (iter > 0 && (Math.abs(v1 - rawV1) > 1e-6 || Math.abs(v2 - rawV2) > 1e-6)) {
                limitedThisIter = true;
              }
              iterBjtVbe.set(comp.id, v1);
              iterBjtVbc.set(comp.id, v2);

              const ev = isPnp ? evaluatePnpBjt(v1, v2, beta) : evaluateNpnBjt(v1, v2, beta);
              const iB = matIdx(nB);
              const iC = matIdx(nC);
              const iE = matIdx(nE);

              const addJ = (row: number, col: number, g: number) => {
                if (row >= 0 && col >= 0) this.sys.addMatrix(row, col, g);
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

              // Equivalent RHS currents evaluated at clamped (v1, v2)
              const ibLin = isPnp ? ev.gbe * v1 + ev.gbc * v2 : -ev.gbe * v1 - ev.gbc * v2;
              const icLin = isPnp ? ev.gce * v1 + ev.gcc * v2 : -ev.gce * v1 - ev.gcc * v2;
              const ieLin = isPnp ? ev.gee * v1 + ev.gec * v2 : -ev.gee * v1 - ev.gec * v2;
              if (iB >= 0) this.sys.addRhs(iB, ibLin - ev.ib);
              if (iC >= 0) this.sys.addRhs(iC, icLin - ev.ic);
              if (iE >= 0) this.sys.addRhs(iE, ieLin - ev.ie);
              break;
            }

            case 'nmos':
            case 'pmos': {
              const isPmos = comp.type === 'pmos';
              const nG = getPinNode(comp.id, 'g');
              const nD = getPinNode(comp.id, 'd');
              const nS = getPinNode(comp.id, 's');
              const vth = Math.abs(Number(comp.props.vth ?? 1.8));
              const kp = Math.max(1e-4, Number(comp.props.kp ?? 0.25));

              const vg = nodeV(nG);
              const vd = nodeV(nD);
              const vs = nodeV(nS);
              const ev = isPmos ? evaluatePmos(vg, vd, vs, vth, kp) : evaluateNmos(vg, vd, vs, vth, kp);

              // Gate oxide isolation (100 MOhm to ground)
              if (nG > 0) this.sys.addMatrix(matIdx(nG), matIdx(nG), 1e-8);

              const iG = matIdx(nG);
              const iD = matIdx(nD);
              const iS = matIdx(nS);

              const dId_dVg = ev.reversed ? -ev.gm : ev.gm;
              const dId_dVd = ev.reversed ? ev.gm + ev.gds : ev.gds;
              const dId_dVs = ev.reversed ? -ev.gds : -(ev.gm + ev.gds);

              const addJ = (row: number, col: number, g: number) => {
                if (row >= 0 && col >= 0) this.sys.addMatrix(row, col, g);
              };
              addJ(iD, iG, dId_dVg);
              addJ(iD, iD, dId_dVd);
              addJ(iD, iS, dId_dVs);

              addJ(iS, iG, -dId_dVg);
              addJ(iS, iD, -dId_dVd);
              addJ(iS, iS, -dId_dVs);

              const idLin = dId_dVg * vg + dId_dVd * vd + dId_dVs * vs;
              const rhsD = idLin - ev.id;
              if (iD >= 0) this.sys.addRhs(iD, rhsD);
              if (iS >= 0) this.sys.addRhs(iS, -rhsD);
              break;
            }

            case 'opamp': {
              const nP = getPinNode(comp.id, 'inp');
              const nN = getPinNode(comp.id, 'inn');
              const nOut = getPinNode(comp.id, 'out');
              const bIdx = branchIndex.get(comp.id)!;
              const gain = Math.max(10, Number(comp.props.gain ?? 100000));
              const rail = Math.max(1, Number(comp.props.railV ?? 12));

              // 10 MOhm differential input impedance
              stampG(nP, nN, 1e-7);

              const vp = nodeV(nP);
              const vn = nodeV(nN);
              const vdiff = vp - vn;
              const arg = Math.max(-20, Math.min(20, (gain * vdiff) / rail));
              const th = Math.tanh(arg);
              const vTarget = rail * th;
              const sech2 = 1 - th * th;
              const gm = gain * sech2;

              // Equation: V_out - gm*(Vp - Vn) + R_out * i_out = vTarget - gm*vdiff
              // KCL at out: +i_out leaves node out into opamp (i_out enters opamp output)
              const iOut = matIdx(nOut);
              const iP = matIdx(nP);
              const iN = matIdx(nN);
              if (iOut >= 0) {
                opampLimit.set(iOut, 2 * rail);
                this.sys.addMatrix(iOut, bIdx, 1);
                this.sys.addMatrix(bIdx, iOut, 1);
              }
              if (iP >= 0) this.sys.addMatrix(bIdx, iP, -gm);
              if (iN >= 0) this.sys.addMatrix(bIdx, iN, gm);
              this.sys.addMatrix(bIdx, bIdx, -1.0); // 1 ohm output impedance
              this.sys.addRhs(bIdx, vTarget - gm * vdiff);
              break;
            }

            default:
              // Delegate parametric passives, magnetics, protection, semiconductors, ICs, motors
              stampParametricComponent(comp, stampEnv);
              break;
          }
        }

        const ok = this.sys.solve();
        if (!ok) {
          return false;
        }

        const alpha = iter >= 6 ? 0.55 : 1.0;
        let maxDelta = 0;
        for (let i = 0; i < totalDim; i++) {
          let nextVal = this.sys.solution[i]!;
          // Large but finite values are legitimate (shorted or open sources): only reject numeric blow-ups
          if (!Number.isFinite(nextVal) || Math.abs(nextVal) > 1e12) return false;
          // Keep early Newton steps of a saturating op-amp output near its rails
          const lim = iter < 8 ? opampLimit.get(i) : undefined;
          if (lim !== undefined && Math.abs(nextVal) > lim) {
            nextVal = Math.sign(nextVal) * lim;
            limitedThisIter = true;
          }
          const diff = Math.abs(nextVal - xPrev[i]!);
          if (diff > maxDelta) maxDelta = diff;
          xPrev[i] = xPrev[i]! + alpha * (nextVal - xPrev[i]!);
        }

        if (maxDelta < 1e-6 && !limitedThisIter) {
          converged = true;
          break;
        }
      }

      return converged;
    };

    // Primary Newton-Raphson solve
    converged = buildAndSolve(0, 'keep');

    // SPICE Gmin-continuation homotopy ladder to cross fold bifurcations (e.g. relaxation oscillators)
    if (!converged) {
      const ladder = [0.1, 0.02, 0.005, 0.001, 0];
      let ladderOk = true;
      for (let i = 0; i < ladder.length; i++) {
        const ok = buildAndSolve(ladder[i]!, i === 0 ? 'zero' : 'keep');
        if (!ok) {
          ladderOk = false;
          break;
        }
      }
      converged = ladderOk;
    }

    // Fallback: try stepping from previous converged state with mild Gmin if zero-start failed
    if (!converged && dt > 1e-7 && _bisectDepth < 1) {
      const subDt = dt * 0.25;
      const tStart = t - dt;
      let subRes!: MnaSolveResult;
      for (let k = 1; k <= 4; k++) {
        subRes = this.step(components, netlist, tStart + k * subDt, subDt, mixedDrivers, _bisectDepth + 1, customIcs);
      }
      return subRes;
    }

    // Extract node voltages; only persist dynamic state when converged/finite
    const nodeVoltages = new Float64Array(nNodes);
    nodeVoltages[0] = 0;
    if (converged) {
      for (let n = 1; n < nNodes; n++) {
        nodeVoltages[n] = xPrev[n - 1]!;
      }
      this.prevVoltages.set(nodeVoltages);
    } else {
      nodeVoltages.set(this.prevVoltages);
    }

    // Compute exact pin currents (positive = entering component) and component power
    const pinCurrentsByComp: Record<string, number[]> = {};
    const powerByComp: Record<string, number> = {};
    const ledBrightnessByComp: Record<string, number> = {};
    const overloadedByComp: Record<string, boolean> = {};
    const burnedOutByComp: Record<string, boolean> = {};
    const failureReasonByComp: Record<string, string> = {};
    const motorRpmByComp: Record<string, number> = {};
    const socPctByComp: Record<string, number> = {};
    const latchStateByComp: Record<string, string> = {};
    const relayClosedByComp: Record<string, boolean> = {};
    const dmmByComp: Record<string, DmmTelemetry> = {};

    const telemetryEnv: TelemetryEnv = {
      dt,
      converged,
      nodeVoltages,
      xPrev,
      branchIndex,
      getPinNode,
      state: this.pState,
      ledBrightnessByComp,
      pinCurrentsByComp,
      powerByComp,
      overloadedByComp,
      burnedOutByComp,
      failureReasonByComp,
      motorRpmByComp,
      socPctByComp,
      latchStateByComp,
      dmmByComp,
    };

    const mixedDriverLookup = new Map<string, MixedSignalDriver>();
    for (const d of mixedDrivers) {
      mixedDriverLookup.set(`${d.compId}:${d.pinId}`, d);
    }

    for (const comp of components) {
      const nv = (pinId: string) => nodeVoltages[getPinNode(comp.id, pinId)]!;

      if (sourceDeviceTelemetry(comp, t, telemetryEnv)) continue;

      switch (comp.type) {
        case 'ground': {
          pinCurrentsByComp[comp.id] = [0];
          powerByComp[comp.id] = 0;
          break;
        }

        case 'dc_source':
        case 'func_gen': {
          const bIdx = branchIndex.get(comp.id)!;
          const iBranch = xPrev[bIdx]!; // current entering pos pin
          const vDiff = nv('pos') - nv('neg');
          pinCurrentsByComp[comp.id] = [iBranch, -iBranch];
          powerByComp[comp.id] = vDiff * iBranch;
          break;
        }

        case 'resistor': {
          const r = Math.max(0.01, Number(comp.props.resistance ?? 220));
          const maxP = Number(comp.props.maxPower ?? 0.5);
          const vDiff = nv('a') - nv('b');
          const i = vDiff / r;
          const p = vDiff * i;
          pinCurrentsByComp[comp.id] = [i, -i];
          powerByComp[comp.id] = p;
          overloadedByComp[comp.id] = p > maxP;
          break;
        }

        case 'potentiometer': {
          const rTot = Math.max(1, Number(comp.props.resistance ?? 10000));
          const maxP = Number(comp.props.maxPower ?? 0.5);
          const w = Math.max(0.005, Math.min(0.995, Number(comp.props.wiper ?? 0.5)));
          const va = nv('a');
          const vb = nv('b');
          const vw = nv('w');
          const ia = (va - vw) / (w * rTot);
          const ib = (vb - vw) / ((1 - w) * rTot);
          const iw = -(ia + ib);
          const p = ia * (va - vw) + ib * (vb - vw);
          pinCurrentsByComp[comp.id] = [ia, ib, iw];
          powerByComp[comp.id] = p;
          overloadedByComp[comp.id] = p > maxP;
          break;
        }

        case 'switch_spst': {
          const r = Boolean(comp.props.closed) ? 0.01 : 1e8;
          const vDiff = nv('a') - nv('b');
          const i = vDiff / r;
          pinCurrentsByComp[comp.id] = [i, -i];
          powerByComp[comp.id] = vDiff * i;
          break;
        }

        case 'pushbutton': {
          const r = Boolean(comp.props.pressed) ? 0.01 : 1e8;
          const vDiff = nv('a') - nv('b');
          const i = vDiff / r;
          pinCurrentsByComp[comp.id] = [i, -i];
          powerByComp[comp.id] = vDiff * i;
          break;
        }

        case 'relay': {
          const rCoil = Math.max(5, Number(comp.props.coilResistance ?? 120));
          const vPickup = Math.max(0.5, Number(comp.props.pickupVoltage ?? 3.0));
          const vCoil = nv('coil_a') - nv('coil_b');
          const iCoil = vCoil / rCoil;
          const prevEnergized = this.relayState.get(comp.id) ?? false;
          const energized = prevEnergized
            ? Math.abs(vCoil) >= vPickup * 0.6
            : Math.abs(vCoil) >= vPickup;
          if (converged) this.relayState.set(comp.id, energized);
          relayClosedByComp[comp.id] = energized;

          const vCom = nv('com');
          const iNo = (nv('no') - vCom) * (prevEnergized ? 50 : 1e-8);
          const iNc = (nv('nc') - vCom) * (prevEnergized ? 1e-8 : 50);
          const iCom = -(iNo + iNc);
          pinCurrentsByComp[comp.id] = [iCoil, -iCoil, iNo, iCom, iNc];
          powerByComp[comp.id] = Math.abs(vCoil * iCoil) + Math.abs((nv('no') - vCom) * iNo) + Math.abs((nv('nc') - vCom) * iNc);
          break;
        }

        case 'lcd_16x2': {
          const vdd = nv('vdd');
          const vss = nv('vss');
          const iVdd = (vdd - vss) / 3300;
          pinCurrentsByComp[comp.id] = [-iVdd, iVdd, 0, 0, 0, 0, 0, 0];
          powerByComp[comp.id] = Math.max(0, (vdd - vss) * iVdd);
          break;
        }

        case 'diode':
        case 'led':
        case 'zener': {
          const vd = nv('a') - nv('k');
          this.diodePrevVd.set(comp.id, vd);
          const vf =
            comp.type === 'led'
              ? getLedVf(String(comp.props.color ?? 'cyan'))
              : comp.type === 'diode'
                ? Number(comp.props.vf ?? 0.7)
                : 0.7;
          const ev = evaluateDiode(vd, {
            vf,
            rs: comp.type === 'led' ? 4.0 : 1.5,
            n: 1.8,
            isZener: comp.type === 'zener',
            vz: Number(comp.props.vz ?? 3.3),
          });
          pinCurrentsByComp[comp.id] = [ev.id, -ev.id];
          powerByComp[comp.id] = Math.max(0, vd * ev.id);

          if (comp.type === 'led') {
            const maxMa = Number(comp.props.maxCurrentMa ?? 35);
            const idMa = ev.id * 1000;
            // Realistic nonlinear perceptual brightness curve calibrated around 20mA nominal
            const bright = idMa <= 0.05 ? 0 : Math.min(1.5, Math.pow(idMa / 20, 0.75));
            ledBrightnessByComp[comp.id] = bright;
            overloadedByComp[comp.id] = idMa > maxMa;
          }
          break;
        }

        case 'seven_seg': {
          const vf = getLedVf(String(comp.props.color ?? 'cyan'));
          const segPins = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
          const currents: number[] = [];
          let sumCom = 0;
          let totP = 0;
          const vCom = nv('com');
          for (const sp of segPins) {
            const vd = nv(sp) - vCom;
            this.diodePrevVd.set(`${comp.id}:${sp}`, vd);
            const ev = evaluateDiode(vd, {
              vf,
              rs: 4.5,
              n: 1.8,
              isZener: false,
              vz: 0,
            });
            currents.push(ev.id);
            sumCom -= ev.id;
            totP += Math.max(0, vd * ev.id);
          }
          currents.push(sumCom);
          pinCurrentsByComp[comp.id] = currents;
          powerByComp[comp.id] = totP;
          break;
        }

        case 'npn_bjt':
        case 'pnp_bjt': {
          const isPnp = comp.type === 'pnp_bjt';
          const vb = nv('b');
          const vc = nv('c');
          const ve = nv('e');
          const v1 = isPnp ? ve - vb : vb - ve;
          const v2 = isPnp ? vc - vb : vb - vc;
          this.bjtPrevVbe.set(comp.id, v1);
          this.bjtPrevVbc.set(comp.id, v2);
          const beta = Math.max(5, Number(comp.props.beta ?? 150));
          const ev = isPnp ? evaluatePnpBjt(v1, v2, beta) : evaluateNpnBjt(v1, v2, beta);
          pinCurrentsByComp[comp.id] = isPnp ? [ev.ib, ev.ie, ev.ic] : [ev.ib, ev.ic, ev.ie];
          const p = Math.max(0, vb * ev.ib + vc * ev.ic + ve * ev.ie);
          powerByComp[comp.id] = p;
          overloadedByComp[comp.id] = p > Number(comp.props.maxPower ?? 0.625);
          break;
        }

        case 'nmos':
        case 'pmos': {
          const isPmos = comp.type === 'pmos';
          const vg = nv('g');
          const vd = nv('d');
          const vs = nv('s');
          const vth = Math.abs(Number(comp.props.vth ?? 1.8));
          const kp = Math.max(1e-4, Number(comp.props.kp ?? 0.25));
          const ev = isPmos ? evaluatePmos(vg, vd, vs, vth, kp) : evaluateNmos(vg, vd, vs, vth, kp);
          const ig = 1e-8 * vg;
          pinCurrentsByComp[comp.id] = isPmos ? [ig, ev.is, ev.id] : [ig, ev.id, ev.is];
          const p = Math.max(0, (vd - vs) * ev.id);
          powerByComp[comp.id] = p;
          overloadedByComp[comp.id] = p > Number(comp.props.maxPower ?? 1.0);
          break;
        }

        case 'opamp': {
          const bIdx = branchIndex.get(comp.id)!;
          const iOut = xPrev[bIdx]!;
          const vp = nv('inp');
          const vn = nv('inn');
          const iDiff = (vp - vn) * 1e-7;
          pinCurrentsByComp[comp.id] = [iDiff, -iDiff, iOut];
          powerByComp[comp.id] = Math.abs(nv('out') * iOut);
          break;
        }

        default: {
          const def = getComponentDef(comp, customIcs);
          if (extractParametricTelemetry(comp, telemetryEnv, def.pins.length)) {
            break;
          }
          // Digital / FPGA / MCU / Custom IC mixed-signal pins (preserve exact catalog pin order)
          const currents: number[] = [];
          let power = 0;
          const isBoard = comp.type === 'mcu_rv32' || comp.type === 'mcu_avr' || comp.type === 'mcu_rp2040';
          for (const pin of def.pins) {
            const node = getPinNode(comp.id, pin.id);
            const v = nodeVoltages[node]!;
            const railV = isBoard ? boardRailVoltage(pin.id) : null;
            if (railV !== null) {
              const i = (v - railV) * 20;
              currents.push(i);
              power += Math.abs(v * i);
            } else {
              const drv = mixedDriverLookup.get(`${comp.id}:${pin.id}`);
              if (drv) {
                let i = 0;
                if (drv.analogVoltage !== undefined) {
                  i = (v - drv.analogVoltage) / Math.max(1, drv.rOut);
                } else if (drv.state === '1') {
                  i = (v - drv.vdd) / Math.max(1, drv.rOut);
                } else if (drv.state === '0') {
                  i = v / Math.max(1, drv.rOut);
                } else if (drv.state === 'X') {
                  i = (v - 0.5 * drv.vdd) / 1000;
                } else if (drv.pullup) {
                  i = (v - drv.vdd) / 20_000;
                }
                currents.push(i);
                power += Math.abs(v * i);
              } else {
                currents.push(0);
              }
            }
          }
          pinCurrentsByComp[comp.id] = currents;
          powerByComp[comp.id] = power;
          break;
        }
      }
    }

    void mixedDriverLookup;

    return {
      converged,
      iterations,
      nodeVoltages,
      pinCurrentsByComp,
      powerByComp,
      ledBrightnessByComp,
      overloadedByComp,
      burnedOutByComp,
      failureReasonByComp,
      motorRpmByComp,
      socPctByComp,
      latchStateByComp,
      relayClosedByComp,
      dmmByComp,
    };
  }
}
