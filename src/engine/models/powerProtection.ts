import { evaluateDiode } from '../mna/devices.ts';
import type { PlacedComponent } from '../types.ts';

export type BatteryChemistry =
  | 'alkaline'
  | 'li_ion'
  | 'lipo'
  | 'lead_acid'
  | 'li_primary'
  | 'nimh'
  | 'lifepo4';

const BATTERY_DEFAULTS: Record<BatteryChemistry, { vNom: number; rInt: number; capAh: number }> = {
  alkaline: { vNom: 1.5, rInt: 0.25, capAh: 2.4 },
  li_ion: { vNom: 3.7, rInt: 0.08, capAh: 2.6 },
  lipo: { vNom: 3.7, rInt: 0.03, capAh: 1.5 },
  lead_acid: { vNom: 12.0, rInt: 0.02, capAh: 7.0 },
  // Primary lithium coin/CR123 cells: very flat 3.0V plateau, high internal resistance, sharp end-of-life cliff
  li_primary: { vNom: 3.0, rInt: 15, capAh: 0.225 },
  // NiMH: flat 1.2V plateau, low ESR
  nimh: { vNom: 1.2, rInt: 0.05, capAh: 2.0 },
  // LiFePO4: extremely flat 3.2V plateau, very low ESR
  lifepo4: { vNom: 3.2, rInt: 0.02, capAh: 3.0 },
};

/**
 * Evaluates Battery Thevenin equivalent voltage (resting OCV vs SoC) + internal ESR.
 */
export function evaluateBatteryModel(comp: PlacedComponent, socFrac: number): {
  voc: number;
  rInt: number;
  capacityAh: number;
  soc: number;
} {
  const chem = (String(comp.props.chemistry ?? 'li_ion') as BatteryChemistry) || 'li_ion';
  const def = BATTERY_DEFAULTS[chem] ?? BATTERY_DEFAULTS.li_ion;
  const soc = Math.max(0.0, Math.min(1.0, socFrac));
  const vNom = Math.max(0.5, Number(comp.props.nominalV ?? def.vNom));
  const rInt = Math.max(0.005, Number(comp.props.rInternal ?? def.rInt));
  const capacityAh = Math.max(0.05, Number(comp.props.capacityAh ?? def.capAh));

  // Realistic nonlinear discharge plateau curve around nominal voltage
  let curveScale = 1.0;
  if (chem === 'li_ion' || chem === 'lipo') {
    curveScale = soc < 0.08 ? 0.78 + soc * 2.0 : 0.92 + 0.21 * soc;
  } else if (chem === 'alkaline') {
    curveScale = 0.72 + 0.34 * soc;
  } else if (chem === 'li_primary') {
    curveScale = soc < 0.08 ? 0.6 + 5 * soc : 0.97 + 0.04 * soc;
  } else if (chem === 'nimh') {
    curveScale = soc < 0.1 ? 0.78 + 2.2 * soc : 0.98 + 0.1 * soc;
  } else if (chem === 'lifepo4') {
    curveScale = soc < 0.06 ? 0.7 + 5 * soc : 0.97 + 0.06 * soc;
  } else {
    curveScale = 0.88 + 0.18 * soc;
  }

  return {
    voc: soc <= 0.001 ? 0.05 : vNom * curveScale,
    rInt: soc <= 0.05 ? rInt * 4.0 : rInt,
    capacityAh,
    soc,
  };
}

/**
 * Evaluates Photovoltaic Solar Cell using single-diode equivalent circuit:
 * I_net(pos -> neg out) = I_d(V) - I_ph(irradiance) => real Voc (~5.5V) & Isc knee.
 */
export function evaluateSolarCell(comp: PlacedComponent, vCell: number): {
  iNetIntoPos: number;
  gEq: number;
} {
  const irradiance = Math.max(0, Math.min(1500, Number(comp.props.irradiance ?? 850)));
  const voc = Math.max(0.4, Number(comp.props.voc ?? 5.5));
  const isc = Math.max(0.005, Number(comp.props.isc ?? 0.25));
  const iPh = isc * (irradiance / 1000);

  // Calibrate dark shunt P-N diode to clamp open-circuit voltage at Voc when I_d(Voc) ≈ I_ph
  const ev = evaluateDiode(vCell, {
    vf: voc,
    rs: 0.4,
    n: Math.max(1.5, voc / 0.65),
    isZener: false,
    vz: 0,
  });
  const scale = isc / 0.02;
  const iD = ev.id * scale;
  const gD = ev.gd * scale + 1e-6;

  return {
    iNetIntoPos: iD - iPh,
    gEq: gD,
  };
}

export interface ProtectionTripState {
  tripped: boolean;
  thermalEnergy: number;
}

/**
 * Evaluates Fuse, PTC Resettable Fuse, and Circuit Breaker trip physics.
 */
export function updateProtectionDevice(
  comp: PlacedComponent,
  prev: ProtectionTripState,
  currentAmps: number,
  dt: number,
): { nextState: ProtectionTripState; resistance: number } {
  const absI = Math.abs(currentAmps);

  if (comp.type === 'fuse') {
    const rated = Math.max(0.01, Number(comp.props.ratingAmps ?? comp.props.ratedAmps ?? 0.5));
    const i2tLimit = Math.max(1e-4, Number(comp.props.i2tLimit ?? comp.props.i2t ?? rated * rated * 0.04));
    if (prev.tripped) {
      return { nextState: prev, resistance: 1e8 };
    }
    const over = absI > rated * 1.15 ? (absI * absI - rated * rated) * Math.max(dt, 1e-4) : 0;
    const eNext = Math.max(0, prev.thermalEnergy + over - prev.thermalEnergy * 0.01);
    const blown = eNext >= i2tLimit || absI > rated * 2.5;
    return {
      nextState: { tripped: blown, thermalEnergy: eNext },
      resistance: blown ? 1e8 : 0.02,
    };
  }

  if (comp.type === 'ptc_fuse') {
    const holdI = Math.max(0.02, Number(comp.props.holdAmps ?? 0.25));
    const tripI = Math.max(holdI * 1.5, Number(comp.props.tripAmps ?? holdI * 2.0));
    const nextE = Math.max(
      0,
      Math.min(
        2.0,
        prev.thermalEnergy + ((absI / tripI) ** 2 - 0.35) * Math.max(dt, 1e-4) * 35,
      ),
    );
    const tripped = prev.tripped ? nextE > 0.25 : nextE >= 1.0 || absI > tripI * 1.6;
    return {
      nextState: { tripped, thermalEnergy: nextE },
      resistance: tripped ? 5000 : 0.06,
    };
  }

  // Circuit breaker: trips & stays open until user closes `comp.props.closed`
  const manualClosed = comp.props.closed !== false;
  if (!manualClosed) {
    return { nextState: { tripped: true, thermalEnergy: 0 }, resistance: 1e8 };
  }
  const tripAmps = Math.max(0.05, Number(comp.props.tripAmps ?? 2.0));
  const tripped = prev.tripped || absI > tripAmps;
  return {
    nextState: { tripped, thermalEnergy: 0 },
    resistance: tripped ? 1e8 : 0.015,
  };
}
