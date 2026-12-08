import type { PlacedComponent } from '../types.ts';

export type InductorCoreType = 'air' | 'ferrite' | 'toroid' | 'choke';

/**
 * Evaluates inductor effective inductance (with soft core saturation droop) and winding DCR.
 */
export function evaluateInductorParams(comp: PlacedComponent, iPrev: number): {
  lEff: number;
  rDcr: number;
} {
  const coreType = (String(comp.props.coreType ?? 'ferrite') as InductorCoreType) || 'ferrite';
  const baseL = Math.max(1e-9, Number(comp.props.inductance ?? 10e-3));
  const defaultDcr = coreType === 'air' ? 0.08 : coreType === 'toroid' ? 0.04 : 0.05;
  // The inspector / catalog parts publish `dcr` and `iSat`; `rDcr` / `satCurrent` are the legacy names.
  const rDcr = Math.max(0.005, Number(comp.props.dcr ?? comp.props.rDcr ?? defaultDcr));
  const iSat = Math.max(0.1, Number(comp.props.iSat ?? comp.props.satCurrent ?? 5.0));

  if (coreType === 'air') {
    return { lEff: baseL, rDcr };
  }
  const satRatio = Math.abs(iPrev) / iSat;
  const lEff = baseL / (1 + 0.5 * satRatio * satRatio);
  return { lEff, rDcr };
}

export interface CoupledWinding {
  nA: number;
  nB: number;
  branchIdx: number;
  lSelf: number;
  rWinding: number;
  iPrev: number;
}

/**
 * Computes self and mutual inductances for 2-winding Transformer / Coupled Inductor
 * or 3-winding Center-Tap Transformer.
 */
export function buildTransformerWindings(
  comp: PlacedComponent,
  getPinNode: (id: string, pin: string) => number,
  baseBranchIdx: number,
  prevCurrents: number[],
): {
  windings: CoupledWinding[];
  mutualMatrix: number[][];
} {
  if (comp.type === 'coupled_inductor') {
    const l1 = Math.max(1e-7, Number(comp.props.l1 ?? 10e-3));
    const l2 = Math.max(1e-7, Number(comp.props.l2 ?? 10e-3));
    const k = Math.max(0, Math.min(0.998, Number(comp.props.couplingK ?? 0.95)));
    const r = Math.max(0.01, Number(comp.props.rDcr ?? 0.1));
    const m = k * Math.sqrt(l1 * l2);
    return {
      windings: [
        {
          nA: getPinNode(comp.id, 'p1'),
          nB: getPinNode(comp.id, 'p2'),
          branchIdx: baseBranchIdx,
          lSelf: l1,
          rWinding: r,
          iPrev: prevCurrents[0] ?? 0,
        },
        {
          nA: getPinNode(comp.id, 's1'),
          nB: getPinNode(comp.id, 's2'),
          branchIdx: baseBranchIdx + 1,
          lSelf: l2,
          rWinding: r,
          iPrev: prevCurrents[1] ?? 0,
        },
      ],
      mutualMatrix: [
        [l1, m],
        [m, l2],
      ],
    };
  }

  const lp = Math.max(1e-4, Number(comp.props.primaryInductance ?? 0.5));
  const turnsRatio = Math.max(0.02, Math.min(50, Number(comp.props.turnsRatio ?? 0.5)));
  const k = Math.max(0.5, Math.min(0.999, Number(comp.props.couplingK ?? 0.995)));
  const rPrim = Math.max(0.02, Number(comp.props.rPrim ?? 0.25));
  const rSec = Math.max(0.02, Number(comp.props.rSec ?? 0.25));

  if (comp.type === 'transformer_ct') {
    // Secondary split into two series halves (s1->ct, ct->s2), each turning ratio turnsRatio/2 vs primary
    const nHalf = turnsRatio * 0.5;
    const lsHalf = lp * nHalf * nHalf;
    const mPs = k * Math.sqrt(lp * lsHalf);
    const mSs = k * lsHalf;
    return {
      windings: [
        {
          nA: getPinNode(comp.id, 'p1'),
          nB: getPinNode(comp.id, 'p2'),
          branchIdx: baseBranchIdx,
          lSelf: lp,
          rWinding: rPrim,
          iPrev: prevCurrents[0] ?? 0,
        },
        {
          nA: getPinNode(comp.id, 's1'),
          nB: getPinNode(comp.id, 'ct'),
          branchIdx: baseBranchIdx + 1,
          lSelf: lsHalf,
          rWinding: rSec * 0.5,
          iPrev: prevCurrents[1] ?? 0,
        },
        {
          nA: getPinNode(comp.id, 'ct'),
          nB: getPinNode(comp.id, 's2'),
          branchIdx: baseBranchIdx + 2,
          lSelf: lsHalf,
          rWinding: rSec * 0.5,
          iPrev: prevCurrents[2] ?? 0,
        },
      ],
      mutualMatrix: [
        [lp, mPs, mPs],
        [mPs, lsHalf, mSs],
        [mPs, mSs, lsHalf],
      ],
    };
  }

  const ls = lp * turnsRatio * turnsRatio;
  const m = k * Math.sqrt(lp * ls);
  return {
    windings: [
      {
        nA: getPinNode(comp.id, 'p1'),
        nB: getPinNode(comp.id, 'p2'),
        branchIdx: baseBranchIdx,
        lSelf: lp,
        rWinding: rPrim,
        iPrev: prevCurrents[0] ?? 0,
      },
      {
        nA: getPinNode(comp.id, 's1'),
        nB: getPinNode(comp.id, 's2'),
        branchIdx: baseBranchIdx + 1,
        lSelf: ls,
        rWinding: rSec,
        iPrev: prevCurrents[1] ?? 0,
      },
    ],
    mutualMatrix: [
      [lp, m],
      [m, ls],
    ],
  };
}
