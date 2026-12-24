import type { StampEnv } from '../mna/parametricStamp.ts';
import type { PlacedComponent } from '../types.ts';

/** Supply load and analog outputs of the extra parts */
export function stampExtraDevice(comp: PlacedComponent, deviceId: string, env: StampEnv): void {
  const { sys, getPinNode, nodeV, matIdx, stampG } = env;
  const n = (pin: string) => getPinNode(comp.id, pin);
  const gnd = nodeV(n('gnd'));
  const rel = (pin: string) => nodeV(n(pin)) - gnd;
  const vcc = Math.max(0, rel('vcc'));
  const num = (key: string, fallback: number) => {
    const x = Number(comp.props[key] ?? fallback);
    return Number.isFinite(x) ? x : fallback;
  };
  const drive = (pin: string, volts: number, ohms = 50) => {
    const idx = matIdx(n(pin));
    if (idx < 0) return;
    sys.addMatrix(idx, idx, 1 / ohms);
    sys.addRhs(idx, (gnd + volts) / ohms);
  };
  const on = vcc >= 2.5;
  const logic = (pin: string, high: boolean) => drive(pin, on && high ? vcc : 0);
  const frac = Math.max(0, Math.min(1, num('levelPct', 0) / 100));
  const over = num('levelPct', 0) > num('threshold', 50);
  if (n('vcc') > 0) stampG(n('vcc'), n('gnd'), 1 / 1500);

  switch (deviceId) {
    case 'sound_sensor':
      drive('ao', on ? frac * vcc : 0, 1000);
      logic('do', over);
      break;
    case 'flame_sensor':
    case 'rain_sensor':
      drive('ao', on ? (1 - 0.95 * frac) * vcc : 0, 1000);
      logic('do', !over);
      break;
    case 'mq135_gas':
    case 'mq7_co':
    case 'mq3_alcohol':
    case 'mq4_methane':
    case 'mq5_lpg':
    case 'mq8_h2':
    case 'mq9_co_gas':
      // Analog output rises with the gas level from a clean-air baseline; DO is active low
      drive('ao', on ? (0.1 + 0.85 * frac) * vcc : 0, 1000);
      logic('do', !over);
      break;
    case 'water_tds': {
      // DFRobot curve: ppm = (133.42 v^3 - 255.86 v^2 + 857.39 v) / 2, inverted by bisection
      const ppm = Math.max(0, Math.min(1000, num('ppm', 0)));
      let lo = 0;
      let hi = 2.5;
      for (let i = 0; i < 30; i++) {
        const v = (lo + hi) / 2;
        if ((133.42 * v ** 3 - 255.86 * v ** 2 + 857.39 * v) / 2 > ppm) hi = v;
        else lo = v;
      }
      drive('ao', on ? Math.min(lo, vcc) : 0, 1000);
      break;
    }
    case 'water_turbidity':
      drive('ao', on ? vcc * (0.82 - 0.6 * Math.max(0, Math.min(1, num('ntu', 0) / 3000))) : 0, 1000);
      break;
    case 'temt_guva_uv':
      drive('out', on ? Math.max(0, Math.min(11, num('uvIndex', 0))) * 0.1 : 0, 1000);
      break;
    case 'vibration_sw520':
      logic('out', Boolean(comp.props.tilted));
      break;
    case 'water_level':
      drive('s', on ? 0.85 * frac * vcc : 0, 1000);
      break;
    case 'obstacle_ir':
      logic('out', num('distanceCm', 30) > num('rangeCm', 10));
      break;
    case 'touch_ttp223':
      logic('out', Boolean(comp.props.touched));
      break;
    case 'vibration_sw420':
      logic('out', Boolean(comp.props.vibration));
      break;
    case 'reed_module':
      logic('out', !comp.props.magnet);
      break;
    case 'laser_ky008':
      // Laser diode and its driver resistor draw about 25 mA from the supply while S is high
      if (on && rel('s') > 1.5 && n('vcc') > 0) stampG(n('vcc'), n('gnd'), 1 / 200);
      break;
    case 'vibration_motor':
      // Coin motor draws about 70 mA through the transistor while IN is high
      if (on && rel('in') > 1.5 && n('vcc') > 0) stampG(n('vcc'), n('gnd'), 1 / 60);
      break;
    case 'l9110s':
      for (const [ia, ib, o1, o2] of [['aia', 'aib', 'oa1', 'oa2'], ['bia', 'bib', 'ob1', 'ob2']] as const) {
        stampG(n(ia), n('gnd'), 1 / 100_000);
        stampG(n(ib), n('gnd'), 1 / 100_000);
        const a = rel(ia) > 1.5;
        const b = rel(ib) > 1.5;
        if (on && a !== b) {
          drive(o1, a ? Math.max(0, vcc - 0.6) : 0, 0.8);
          drive(o2, b ? Math.max(0, vcc - 0.6) : 0, 0.8);
        } else stampG(n(o1), n(o2), 1e-6);
      }
      break;
  }
}
