import type { LedColor, WaveformType } from '../types.ts';

export const VT_THERMAL = 0.02585; // kT/q at 300K
export const G_MIN = 1e-10; // Minimum shunt conductance for numerical stability

export interface DiodeParams {
  vf: number;
  rs: number;
  n: number;
  isZener: boolean;
  vz: number;
}

export interface DiodeEval {
  id: number;
  gd: number;
  vj: number;
}

const LED_VF_MAP: Record<LedColor, number> = {
  red: 1.85,
  amber: 2.0,
  green: 2.15,
  cyan: 2.9,
  blue: 3.1,
  // Typical forward voltages @20mA: phosphor-white InGaN, AlGaInP yellow/orange, GaAs IR (940nm), UV-A InGaN
  white: 3.2,
  yellow: 2.1,
  orange: 2.05,
  ir: 1.25,
  uv: 3.4,
};

export function getLedVf(color: string | undefined): number {
  if (color && color in LED_VF_MAP) {
    return LED_VF_MAP[color as LedColor];
  }
  return 2.9;
}

/**
 * Evaluates Shockley diode with series resistance Rs using a bounded relative-exponent
 * Newton solve so forward voltages from 0.7V (Si) to 3.1V (Blue LED) never overflow IEEE-754.
 */
export function evaluateDiode(vd: number, params: DiodeParams): DiodeEval {
  const vth = params.n * VT_THERMAL;
  const rs = params.rs;
  const iRef = 0.02; // 20mA calibration point
  const vjRef = Math.max(0.15, params.vf - iRef * rs);
  const is = iRef * Math.exp(-vjRef / vth);

  // Forward branch helper: given terminal voltage v, compute I(v) and dI/dv
  const evalForward = (v: number): { i: number; g: number; vj: number } => {
    if (v <= 0) {
      // Reverse / zero region
      const expArg = Math.max(-40, (v - vjRef) / vth);
      const iExp = iRef * Math.exp(expArg) - is;
      const gExp = (iRef / vth) * Math.exp(expArg);
      return {
        i: iExp + G_MIN * v,
        g: gExp + G_MIN,
        vj: v,
      };
    }

    // Solve vj + rs * (iRef * exp((vj - vjRef)/vth) - is) = v
    // Linear continuation above expArg = 20 (i ~ 9.7e6 A) prevents overflow
    const maxExpArg = 20;
    const vjMax = vjRef + maxExpArg * vth;
    let vj = Math.min(v, vjRef + 4 * vth);

    for (let iter = 0; iter < 8; iter++) {
      let id: number;
      let gj: number;
      if (vj <= vjMax) {
        const e = Math.exp((vj - vjRef) / vth);
        id = iRef * e - is;
        gj = (iRef / vth) * e;
      } else {
        const eMax = Math.exp(maxExpArg);
        const idMax = iRef * eMax - is;
        const gMax = (iRef / vth) * eMax;
        id = idMax + gMax * (vj - vjMax);
        gj = gMax;
      }
      const f = vj + rs * id - v;
      const fp = 1 + rs * gj;
      const dv = f / fp;
      // Damp large steps to guarantee monotonic convergence
      const step = Math.abs(dv) > 4 * vth ? Math.sign(dv) * 4 * vth : dv;
      vj -= step;
      if (Math.abs(f) < 1e-11) break;
    }

    let id: number;
    let gj: number;
    if (vj <= vjMax) {
      const e = Math.exp((vj - vjRef) / vth);
      id = iRef * e - is;
      gj = (iRef / vth) * e;
    } else {
      const eMax = Math.exp(maxExpArg);
      const idMax = iRef * eMax - is;
      const gMax = (iRef / vth) * eMax;
      id = idMax + gMax * (vj - vjMax);
      gj = gMax;
    }

    const gd = gj / (1 + rs * gj) + G_MIN;
    return { i: id + G_MIN * v, g: gd, vj };
  };

  if (!params.isZener || vd >= -0.2) {
    const fwd = evalForward(vd);
    return { id: fwd.i, gd: fwd.g, vj: fwd.vj };
  }

  // Zener reverse breakdown branch at vd < -0.2
  const fwd = evalForward(vd);
  const vRev = -vd;
  const vRevRef = Math.max(0.5, params.vz - iRef * rs);
  const isRev = iRef * Math.exp(-vRevRef / vth);
  const revArg = Math.min(20, (vRev - vRevRef) / vth);

  let vjRev = Math.min(vRev, vRevRef + 4 * vth);
  const vjRevMax = vRevRef + 20 * vth;
  for (let iter = 0; iter < 8; iter++) {
    let iR: number;
    let gR: number;
    if (vjRev <= vjRevMax) {
      const e = Math.exp((vjRev - vRevRef) / vth);
      iR = iRef * e - isRev;
      gR = (iRef / vth) * e;
    } else {
      const eMax = Math.exp(20);
      const gMax = (iRef / vth) * eMax;
      iR = iRef * eMax - isRev + gMax * (vjRev - vjRevMax);
      gR = gMax;
    }
    const f = vjRev + rs * iR - vRev;
    const fp = 1 + rs * gR;
    const dv = f / fp;
    vjRev -= Math.abs(dv) > 4 * vth ? Math.sign(dv) * 4 * vth : dv;
    if (Math.abs(f) < 1e-11) break;
  }

  let iRev: number;
  let gjRev: number;
  if (vjRev <= vjRevMax) {
    const e = Math.exp((vjRev - vRevRef) / vth);
    iRev = iRef * e - isRev;
    gjRev = (iRef / vth) * e;
  } else {
    const eMax = Math.exp(20);
    gjRev = (iRef / vth) * eMax;
    iRev = iRef * eMax - isRev + gjRev * (vjRev - vjRevMax);
  }
  const gdRev = gjRev / (1 + rs * gjRev);
  void revArg;

  return {
    id: fwd.i - iRev,
    gd: fwd.g + gdRev,
    vj: fwd.vj,
  };
}

/**
 * SPICE pnjlim voltage step limiting for exponential junctions.
 */
export function pnjlim(vNew: number, vOld: number, vth = VT_THERMAL, vCrit = 0.65): number {
  if (vNew > vCrit && Math.abs(vNew - vOld) > 2 * vth) {
    if (vOld > 0) {
      const arg = 1 + (vNew - vOld) / vth;
      if (arg > 0) {
        return vOld + vth * Math.log(arg);
      }
      return vCrit;
    }
    return vth * Math.log(Math.max(1e-12, vNew / vth));
  }
  return vNew;
}

export interface BjtEval {
  ib: number;
  ic: number;
  ie: number;
  /** Partial derivatives wrt Vb, Vc, Ve for stamps */
  gbb: number;
  gbc: number;
  gbe: number;
  gcb: number;
  gcc: number;
  gce: number;
  geb: number;
  gec: number;
  gee: number;
}

/**
 * Ebers-Moll NPN BJT evaluation with Early effect and relative-exponent clamping.
 */
export function evaluateNpnBjt(vbe: number, vbc: number, betaF: number): BjtEval {
  const betaR = 2.0;
  const vth = VT_THERMAL;
  const vRef = 0.7;
  const iRef = 1e-3;
  const is = iRef * Math.exp(-vRef / vth);

  const evalExp = (v: number): { val: number; deriv: number } => {
    const arg = (v - vRef) / vth;
    const maxArg = 11; // ~60A linear continuation cap keeps matrix condition < 1e13
    if (arg <= maxArg) {
      const e = Math.exp(Math.max(-40, arg));
      return { val: iRef * e - is, deriv: (iRef / vth) * e };
    }
    const eMax = Math.exp(maxArg);
    const valMax = iRef * eMax - is;
    const gMax = (iRef / vth) * eMax;
    const vMax = vRef + maxArg * vth;
    return { val: valMax + gMax * (v - vMax), deriv: gMax };
  };

  const fwd = evalExp(vbe);
  const rev = evalExp(vbc);
  const vce = vbe - vbc;
  const early = Math.max(0.5, 1 + vce / 100);

  const gLeak = 1e-9;
  const ibe = fwd.val / betaF + gLeak * vbe;
  const gbeJ = fwd.deriv / betaF + gLeak;

  const ibc = rev.val / betaR + gLeak * vbc;
  const gbcJ = rev.deriv / betaR + gLeak;

  const ict = (fwd.val - rev.val) * early;
  const gmf = fwd.deriv * early + (fwd.val - rev.val) * 0.01;
  const gmr = rev.deriv * early + (fwd.val - rev.val) * 0.01;

  const ib = ibe + ibc;
  const ic = ict - ibc;
  const ie = -(ib + ic);

  // Derivatives wrt (Vb, Vc, Ve):
  // vbe = Vb - Ve, vbc = Vb - Vc
  const dIb_dVb = gbeJ + gbcJ;
  const dIb_dVc = -gbcJ;
  const dIb_dVe = -gbeJ;

  const dIc_dVb = gmf - gmr - gbcJ;
  const dIc_dVc = gmr + gbcJ;
  const dIc_dVe = -gmf;

  const dIe_dVb = -(dIb_dVb + dIc_dVb);
  const dIe_dVc = -(dIb_dVc + dIc_dVc);
  const dIe_dVe = -(dIb_dVe + dIc_dVe);

  return {
    ib,
    ic,
    ie,
    gbb: dIb_dVb,
    gbc: dIb_dVc,
    gbe: dIb_dVe,
    gcb: dIc_dVb,
    gcc: dIc_dVc,
    gce: dIc_dVe,
    geb: dIe_dVb,
    gec: dIe_dVc,
    gee: dIe_dVe,
  };
}

/**
 * Ebers-Moll PNP BJT via exact complementary duality with evaluateNpnBjt.
 * Inputs: veb = Ve - Vb, vcb = Vc - Vb. Returns terminal currents entering (B, C, E) and Jacobian wrt (Vb, Vc, Ve).
 */
export function evaluatePnpBjt(veb: number, vcb: number, betaF: number): BjtEval {
  const n = evaluateNpnBjt(veb, vcb, betaF);
  return {
    ib: -n.ib,
    ic: -n.ic,
    ie: -n.ie,
    gbb: n.gbb,
    gbc: n.gbc,
    gbe: n.gbe,
    gcb: n.gcb,
    gcc: n.gcc,
    gce: n.gce,
    geb: n.geb,
    gec: n.gec,
    gee: n.gee,
  };
}

export interface MosfetEval {
  id: number; // Current into Drain
  is: number; // Current into Source (-id)
  gm: number; // dId/dVgs (or signed wrt reversed mode)
  gds: number; // dId/dVds
  reversed: boolean;
}

/**
 * Shichman-Hodges N-Channel MOSFET model supporting bidirectional Drain/Source.
 */
export function evaluateNmos(
  vg: number,
  vd: number,
  vs: number,
  vth: number,
  kp: number,
): MosfetEval {
  const reversed = vd < vs;
  const vds = Math.abs(vd - vs);
  const vgs = reversed ? vg - vd : vg - vs;
  const lambda = 0.02;
  const gOff = 1e-10;

  let ids = gOff * vds;
  let gm = 0;
  let gds = gOff;

  const vov = vgs - vth;
  if (vov > 0) {
    if (vds < vov) {
      // Triode / Linear region
      const mod = 1 + lambda * vds;
      const base = kp * (vov * vds - 0.5 * vds * vds);
      ids = base * mod + gOff * vds;
      gm = kp * vds * mod;
      gds = kp * (vov - vds) * mod + base * lambda + gOff;
    } else {
      // Saturation region
      const mod = 1 + lambda * vds;
      const base = 0.5 * kp * vov * vov;
      ids = base * mod + gOff * vds;
      gm = kp * vov * mod;
      gds = base * lambda + gOff;
    }
  }

  return {
    id: reversed ? -ids : ids,
    is: reversed ? ids : -ids,
    gm,
    gds,
    reversed,
  };
}

/**
 * Shichman-Hodges P-Channel MOSFET via exact polarity duality with evaluateNmos.
 */
export function evaluatePmos(
  vg: number,
  vd: number,
  vs: number,
  vthAbs: number,
  kp: number,
): MosfetEval {
  const n = evaluateNmos(-vg, -vd, -vs, vthAbs, kp);
  return {
    id: -n.id,
    is: -n.is,
    gm: n.gm,
    gds: n.gds,
    reversed: n.reversed,
  };
}

export function evalWaveform(
  waveform: WaveformType,
  t: number,
  frequency: number,
  amplitude: number,
  offset: number,
  duty: number,
): number {
  const f = Math.max(0.01, frequency);
  const phase = (t * f) % 1;
  const p = phase < 0 ? phase + 1 : phase;
  const d = Math.max(0.02, Math.min(0.98, duty));

  switch (waveform) {
    case 'sine':
      return offset + amplitude * Math.sin(2 * Math.PI * f * t);
    case 'square':
      return offset + (p < 0.5 ? amplitude : -amplitude);
    case 'pulse':
      return offset + (p < d ? amplitude : 0);
    case 'triangle':
      return offset + amplitude * (p < 0.5 ? 4 * p - 1 : 3 - 4 * p);
    case 'sawtooth':
      return offset + amplitude * (2 * p - 1);
  }
}
