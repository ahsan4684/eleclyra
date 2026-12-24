import {
  evaluateDiode,
  evaluateNmos,
  evaluateNpnBjt,
  type BjtEval,
  type MosfetEval,
} from '../mna/devices.ts';
import type { PlacedComponent } from '../types.ts';

/**
 * Evaluates Tunnel (Esaki) Diode N-shaped negative differential resistance I-V curve.
 */
export function evaluateTunnelDiode(v: number, iPeak = 0.01, vPeak = 0.07): {
  id: number;
  gd: number;
} {
  const vp = Math.max(0.03, vPeak);
  const ratio = v / vp;
  // Tunnel current: iPeak * (V/Vp) * exp(1 - V/Vp)
  let iTun = 0;
  let gTun = 0;
  if (v > -0.5) {
    const expArg = Math.max(-25, Math.min(12, 1 - ratio));
    const e = Math.exp(expArg);
    iTun = iPeak * ratio * e;
    gTun = (iPeak / vp) * (1 - ratio) * e;
  }
  const diff = evaluateDiode(v, {
    vf: 0.65,
    rs: 1.0,
    n: 1.5,
    isZener: false,
    vz: 0,
  });
  return {
    id: iTun + diff.id,
    gd: Math.max(1e-7, gTun + diff.gd),
  };
}

/**
 * Evaluates Varactor capacitance C(Vr) = Cj0 / (1 + max(0, -vd)/Vj)^gamma.
 */
export function evaluateVaractorCapacitance(comp: PlacedComponent, vdPrev: number): number {
  const cj0 = Math.max(1e-12, Number(comp.props.cj0 ?? 47e-12));
  const gamma = Math.max(0.2, Math.min(1.5, Number(comp.props.gamma ?? 0.5)));
  const vr = Math.max(0, -vdPrev);
  return cj0 / Math.pow(1 + vr / 0.7, gamma);
}

/**
 * Varactor DC conduction: the junction conducts forward like a silicon diode
 * (about 20 mA at 0.7 V). Reverse behaviour is the capacitance model above.
 */
export function evaluateVaractorConduction(
  comp: PlacedComponent,
  vd: number,
): { id: number; gd: number } {
  void comp;
  const ev = evaluateDiode(vd, { vf: 0.7, rs: 1.0, n: 1.0, isZener: false, vz: 0 });
  return { id: ev.id, gd: ev.gd };
}

/**
 * Evaluates Photodiode (Shockley junction - illuminance photocurrent).
 */
export function evaluatePhotodiode(comp: PlacedComponent, vd: number): { id: number; gd: number } {
  const lux = Math.max(0, Number(comp.props.lux ?? comp.props.irradiance ?? 500));
  const resp = Math.max(1e-6, Number(comp.props.responsivity ?? 2e-6)); // A/lux
  const iPhoto = lux * resp;
  const ev = evaluateDiode(vd, { vf: 0.7, rs: 2.0, n: 1.6, isZener: false, vz: 0 });
  return {
    id: ev.id - iPhoto,
    gd: ev.gd,
  };
}

/**
 * Evaluates Darlington NPN pair (composite Vbe_on ≈ 1.35V, high beta = beta1*beta2).
 */
export function evaluateDarlingtonNpn(vbe: number, vbc: number, betaTotal: number): BjtEval {
  // Model composite turn-on ~1.35V via halved thermal voltage shift
  const shiftedVbe = vbe - 0.62;
  return evaluateNpnBjt(shiftedVbe, vbc, Math.max(100, betaTotal));
}

/**
 * Evaluates N-Channel JFET or Depletion-mode MOSFET (pinch-off/threshold Vp < 0).
 */
export function evaluateDepletionOrJfet(
  type: 'nmos_depletion' | 'jfet_n',
  vg: number,
  vd: number,
  vs: number,
  comp: PlacedComponent,
): MosfetEval & { ig: number; gig: number } {
  const vp = -Math.abs(Number(comp.props.vth ?? comp.props.vp ?? 2.2)); // Negative Vth/Vp!
  const kp = Math.max(1e-4, Number(comp.props.kp ?? 0.08));
  const ch = evaluateNmos(vg, vd, vs, vp, kp);

  // JFET includes gate-source & gate-drain forward P-N clamp if Vg > Vs/Vd + 0.6V
  let ig = 1e-8 * vg;
  let gig = 1e-8;
  if (type === 'jfet_n') {
    const gs = evaluateDiode(vg - vs, { vf: 0.7, rs: 10, n: 1.8, isZener: false, vz: 0 });
    const gdJ = evaluateDiode(vg - vd, { vf: 0.7, rs: 10, n: 1.8, isZener: false, vz: 0 });
    ig += gs.id + gdJ.id;
    gig += gs.gd + gdJ.gd;
  }

  return { ...ch, ig, gig };
}

/**
 * Evaluates Insulated-Gate Bipolar Transistor (IGBT) with Vce_sat (~1.2V) & MOS gate threshold.
 */
export function evaluateIgbt(
  vg: number,
  vc: number,
  ve: number,
  comp: PlacedComponent,
): MosfetEval {
  const vth = Math.max(1.0, Number(comp.props.vth ?? 3.5));
  const kp = Math.max(0.05, Number(comp.props.kp ?? 1.2));
  // Effective forward knee Vce_sat shifts collector onset cleanly when conducting
  const vceSat = Number(comp.props.vceSat ?? 0.9);
  const vEff = vc > ve + vceSat ? vc - vceSat : ve;
  const ev = evaluateNmos(vg, Math.max(ve, vEff), ve, vth, kp);
  if (vc < ve) {
    // Reverse blocking / weak body diode leakage
    return { id: 1e-8 * (vc - ve), is: -1e-8 * (vc - ve), gm: 0, gds: 1e-8, reversed: false };
  }
  return ev;
}

/**
 * Evaluates SCR (Thyristor), TRIAC, and DIAC latching state transitions and MNA conduction.
 */
export function evaluateThyristorConduction(
  type: 'scr' | 'triac' | 'diac',
  vMain: number, // V(a)-V(k) for SCR, V(mt2)-V(mt1) for TRIAC, V(a1)-V(a2) for DIAC
  vGate: number, // V(g)-V(k) or V(g)-V(mt1)
  latchedDir: -1 | 0 | 1,
): {
  iMain: number;
  gMain: number;
  iGate: number;
  gGate: number;
} {
  // Gate junction
  let iGate = 0;
  let gGate = 1e-8;
  if (type === 'scr') {
    const gev = evaluateDiode(vGate, { vf: 0.7, rs: 15, n: 1.8, isZener: false, vz: 0 });
    iGate = gev.id;
    gGate = gev.gd;
  } else if (type === 'triac') {
    // Bidirectional gate junction
    const gPos = evaluateDiode(vGate, { vf: 0.75, rs: 15, n: 1.8, isZener: false, vz: 0 });
    const gNeg = evaluateDiode(-vGate, { vf: 0.75, rs: 15, n: 1.8, isZener: false, vz: 0 });
    iGate = gPos.id - gNeg.id;
    gGate = gPos.gd + gNeg.gd;
  }

  // Main conduction path
  if (type === 'scr') {
    if (latchedDir === 1) {
      const fwd = evaluateDiode(vMain, { vf: 0.85, rs: 0.18, n: 1.6, isZener: false, vz: 0 });
      return { iMain: fwd.id, gMain: fwd.gd, iGate, gGate };
    }
    return { iMain: 1e-7 * vMain, gMain: 1e-7, iGate, gGate };
  }

  // TRIAC / DIAC bidirectional latch
  if (latchedDir === 1) {
    const fwd = evaluateDiode(vMain, { vf: 0.9, rs: 0.2, n: 1.6, isZener: false, vz: 0 });
    return { iMain: fwd.id, gMain: fwd.gd, iGate, gGate };
  }
  if (latchedDir === -1) {
    const rev = evaluateDiode(-vMain, { vf: 0.9, rs: 0.2, n: 1.6, isZener: false, vz: 0 });
    return { iMain: -rev.id, gMain: rev.gd, iGate, gGate };
  }
  return { iMain: 1e-7 * vMain, gMain: 1e-7, iGate, gGate };
}

export function nextThyristorLatchState(
  type: 'scr' | 'triac' | 'diac',
  prevDir: -1 | 0 | 1,
  vMain: number,
  iMain: number,
  vGate: number,
  iGate: number,
  comp: PlacedComponent,
): -1 | 0 | 1 {
  const iHold = Math.max(1e-4, Number(comp.props.iHold ?? 0.005));
  const iGt = Math.max(5e-5, Number(comp.props.iGate ?? 0.001));
  const vBo = Math.max(5, Number(comp.props.vbo ?? (type === 'diac' ? 32 : 400)));

  if (type === 'scr') {
    const triggered = (vMain > 0.7 && (iGate >= iGt || vGate > 0.72)) || vMain >= vBo;
    if (prevDir === 1) {
      // Below holding current the SCR still conducts for as long as the gate is driven
      return iMain >= iHold || (iGate >= iGt && iMain > 0) ? 1 : 0;
    }
    return triggered ? 1 : 0;
  }

  if (type === 'triac') {
    const gateActive = Math.abs(iGate) >= iGt || Math.abs(vGate) > 0.75;
    if (prevDir === 1) return iMain >= iHold || (gateActive && iMain > 0) ? 1 : 0;
    if (prevDir === -1) return -iMain >= iHold || (gateActive && iMain < 0) ? -1 : 0;
    if ((vMain > 0.7 && gateActive) || vMain >= vBo) return 1;
    if ((vMain < -0.7 && gateActive) || vMain <= -vBo) return -1;
    return 0;
  }

  // DIAC bidirectional breakover switch
  if (prevDir === 1) return iMain >= iHold ? 1 : 0;
  if (prevDir === -1) return -iMain >= iHold ? -1 : 0;
  if (vMain >= vBo) return 1;
  if (vMain <= -vBo) return -1;
  return 0;
}
