import type { StampEnv, TelemetryEnv } from '../mna/parametricStamp.ts';
import type { PlacedComponent } from '../types.ts';
import { WAVE3_PULLUPS } from '../wave3Devices.ts';

/** MNA behaviour of the wave-3 parts: supply loads, switches, drivers, linear ICs and analog sensors. */
interface Io {
  comp: PlacedComponent;
  env: StampEnv;
  n(pin: string): number;
  v(pin: string): number;
  /** voltage of `pin` relative to `ref` (default ground pin) */
  rel(pin: string, ref?: string): number;
  num(key: string, fallback: number): number;
  res(a: string, b: string, ohms: number): void;
  /** Thevenin source from the reference node */
  drive(pin: string, volts: number, ohms: number): void;
  /** negative regulator output: the current it sinks leaves through `input` */
  regulate(pin: string, input: string, volts: number, ohms: number): void;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const range = (n: number, from = 0) => Array.from({ length: n }, (_, i) => i + from);

type HalfState = 'H' | 'L' | 'Z';
function half(io: Io, out: string, state: HalfState, vm = 'vm', gnd = 'gnd'): void {
  io.res(out, state === 'H' ? vm : gnd, state === 'Z' ? 1e6 : 0.25);
}

/** Constant sink into the output pin, resistive below 1 V so Newton stays continuous */
function sink(io: Io, pin: string, amps: number): void {
  if (io.rel(pin) > 1) io.env.stampI(io.n(pin), io.n('gnd'), amps);
  else io.res(pin, 'gnd', 1 / amps);
}

function darlington(io: Io, channels: number): void {
  const { stampI } = io.env;
  for (const i of range(channels, 1)) {
    const out = `out${i}`;
    io.res(`in${i}`, 'gnd', 10_000);
    if (io.rel(`in${i}`) > 2 && io.rel(out) > 0.6) {
      io.res(out, 'gnd', 3); // Vce(sat) ≈ 0.6 V + 3 Ω → 0.9 V at 100 mA
      stampI(io.n('gnd'), io.n(out), 0.2);
    } else {
      io.res(out, 'gnd', io.rel(`in${i}`) > 2 ? 1000 : 1e7);
    }
    if (io.v(out) - io.v('com') > 0.65) {
      io.res(out, 'com', 0.5);
      stampI(io.n('com'), io.n(out), 1.3);
    }
  }
}

function hBridge(io: Io, p: 'a' | 'b', forwardOn: boolean, a: boolean, b: boolean): void {
  let s: [HalfState, HalfState] = ['Z', 'Z'];
  if (forwardOn && a && b) s = ['L', 'L'];
  else if (forwardOn && (a || b)) s = [a ? 'H' : 'L', b ? 'H' : 'L'];
  half(io, `${p}o1`, s[0]);
  half(io, `${p}o2`, s[1]);
}

function ledBar(io: Io, log: boolean): void {
  io.res('vcc', 'gnd', 2000);
  io.res('rhi', 'rlo', 10_000);
  io.drive('refout', 1.25, 20);
  const span = io.v('rhi') - io.v('rlo');
  const sig = io.v('sig') - io.v('rlo');
  const level = span > 0.1 && io.rel('vcc') > 3 ? range(10, 1).filter((k) => sig >= span * (log ? 10 ** ((-3 * (10 - k)) / 20) : k / 10)).length : 0;
  const bar = io.comp.props.barMode !== false;
  const amps = io.num('ledMa', 10) / 1000;
  for (const k of range(10, 1)) {
    if (bar ? k <= level : k === level) sink(io, `l${k}`, amps);
    else io.res(`l${k}`, 'gnd', 1e7);
  }
}

function analogMux(io: Io, common: string, channels: string[], selected: number, enabled: boolean): void {
  const ron = Math.max(0.05, io.num('ron', 125));
  channels.forEach((ch, i) => io.res(common, ch, enabled && i === selected ? ron : 1e9));
}

const logicHigh = (io: Io, pin: string) => io.rel(pin) > Math.max(1, io.rel('vcc') / 2);
const select = (io: Io, pins: string[]) => pins.reduce((v, p, i) => v | (logicHigh(io, p) ? 1 << i : 0), 0);

function gateOutputs(io: Io, hoOn: boolean, loOn: boolean): void {
  io.res('vcc', 'com', 80_000);
  const uvlo = io.num('uvlo', 8);
  const vccOk = io.rel('vcc', 'com') >= uvlo;
  const bootOk = io.v('vb') - io.v('vs') >= uvlo - 0.5;
  io.res('ho', hoOn && vccOk && bootOk ? 'vb' : 'vs', 10);
  io.res('lo', loOn && vccOk ? 'vcc' : 'com', 10);
  io.res('vs', 'com', 1e7);
}

function currentSource(io: Io, amps: number, vMin: number): void {
  if (io.v('p') - io.v('n') < vMin) io.res('p', 'n', vMin / amps);
  else io.env.stampI(io.n('p'), io.n('n'), amps);
}

const MODELS: Record<string, (io: Io) => void> = {
  ic_cd4066: (io) => {
    io.res('vcc', 'gnd', 1e6);
    for (const i of range(4, 1)) io.res(`x${i}`, `y${i}`, logicHigh(io, `ctl${i}`) ? Math.max(0.05, io.num('ron', 125)) : 1e9);
  },
  ic_cd4051: (io) => analogMux(io, 'com', range(8).map((i) => `y${i}`), select(io, ['a', 'b', 'c']), !logicHigh(io, 'inh')),
  ic_cd4052: (io) => {
    const sel = select(io, ['a', 'b']);
    const en = !logicHigh(io, 'inh');
    analogMux(io, 'xcom', range(4).map((i) => `x${i}`), sel, en);
    analogMux(io, 'ycom', range(4).map((i) => `y${i}`), sel, en);
  },
  ic_cd4053: (io) => {
    const en = !logicHigh(io, 'inh');
    for (const [p, s] of [['x', 'a'], ['y', 'b'], ['z', 'c']] as const) analogMux(io, `${p}c`, [`${p}0`, `${p}1`], logicHigh(io, s) ? 1 : 0, en);
  },
  ic_74hc4067: (io) => analogMux(io, 'sig', range(16).map((i) => `c${i}`), select(io, ['s0', 's1', 's2', 's3']), !logicHigh(io, 'en')),

  ic_uln2003: (io) => darlington(io, 7),
  ic_uln2803: (io) => darlington(io, 8),

  ic_ir2104: (io) => {
    const run = io.rel('sd', 'com') > 1.5;
    const inHigh = io.rel('in', 'com') > 2.5;
    gateOutputs(io, run && inHigh, run && !inHigh);
  },
  ic_ir2110: (io) => {
    const run = io.rel('sd', 'com') < 2.5;
    gateOutputs(io, run && io.rel('hin', 'com') > 2.5, run && io.rel('lin', 'com') > 2.5);
  },
  ic_tc4427: (io) => {
    io.res('vcc', 'gnd', 20_000);
    const powered = io.rel('vcc') >= 4;
    for (const ch of ['a', 'b']) {
      const high = (io.rel(`in${ch}`) > 1.6) !== Boolean(io.comp.props.inverting);
      if (!powered) io.res(`out${ch}`, 'gnd', 1000);
      else io.res(`out${ch}`, high ? 'vcc' : 'gnd', 7);
    }
  },
  ic_load_switch: (io) => {
    if (io.rel('on') > 1 && io.rel('vin') > 1) {
      io.res('vin', 'vout', Math.max(0.001, io.num('ron', 0.052)));
    } else {
      io.res('vin', 'vout', 1e8);
      io.res('vout', 'gnd', 230);
    }
  },

  ic_tl431: (io) => {
    const { sys, matIdx } = io.env;
    const gm = 2;
    const soft = 5e-4;
    const x = io.v('ref') - io.v('a') - io.num('vref', 2.495);
    // linearise no higher than 5 mV into conduction: the law is exactly linear there, so Newton cannot overshoot
    const x0 = Math.min(x, 5e-3);
    const sig = 1 / (1 + Math.exp(-x0 / soft));
    const i0 = gm * soft * Math.log1p(Math.exp(x0 / soft));
    const vka = io.v('k') - io.v('a');
    const s = clamp((vka - 1.5) / 0.4, 0, 1); // the output transistor saturates below ~1.9 V
    const gx = gm * sig * s;
    const gk = s > 0 && s < 1 ? i0 / 0.4 : 0;
    const base = i0 * s - gx * (x0 + io.num('vref', 2.495)) - gk * vka;
    const k = matIdx(io.n('k'));
    const r = matIdx(io.n('ref'));
    const a = matIdx(io.n('a'));
    for (const [row, sign] of [[k, 1], [a, -1]] as const) {
      if (row < 0) continue;
      if (r >= 0) sys.addMatrix(row, r, sign * gx);
      if (a >= 0) sys.addMatrix(row, a, -sign * (gx + gk));
      if (k >= 0) sys.addMatrix(row, k, sign * gk);
      sys.addRhs(row, -sign * base);
    }
    io.res('k', 'a', 1e7);
    io.res('ref', 'a', 1e7);
  },
  ic_csa: (io) => {
    io.res('vs', 'gnd', 20_000);
    io.res('inp', 'gnd', 1e7);
    io.res('inn', 'gnd', 1e7);
    io.res('ref', 'gnd', 1e7);
    const vs = io.rel('vs');
    const target = io.rel('ref') + io.num('gain', 50) * (io.v('inp') - io.v('inn'));
    io.drive('out', vs >= 2.5 ? clamp(target, 0.02, vs - 0.02) : 0, 2);
  },
  ic_lm3914: (io) => ledBar(io, false),
  ic_lm3915: (io) => ledBar(io, true),

  tp4056: (io) => {
    const { sys, matIdx, iterDiodeVd, stampI } = io.env;
    const iChg = Math.max(0.01, io.num('chargeA', 1));
    const vf = io.num('vFloat', 4.2);
    const vbat = io.rel('bat');
    const powered = io.rel('vcc') >= 4;
    // The first powered Newton iteration assumes the CV region so a light load never sees the full CC current
    const first = !iterDiodeVd.has(io.comp.id);
    if (powered) iterDiodeVd.set(io.comp.id, vbat);
    const g = iChg / 0.05;
    if (powered && !first && vbat < vf - 0.05) stampI(io.n('vcc'), io.n('bat'), iChg);
    else if (powered && (first || vbat <= vf + 1e-6)) {
      const [vcc, bat, gnd] = [matIdx(io.n('vcc')), matIdx(io.n('bat')), matIdx(io.n('gnd'))];
      for (const [row, sign] of [[vcc, 1], [bat, -1]] as const) {
        if (row < 0) continue;
        if (bat >= 0) sys.addMatrix(row, bat, -sign * g);
        if (gnd >= 0) sys.addMatrix(row, gnd, sign * g);
        sys.addRhs(row, -sign * g * vf);
      }
    }
    io.res('bat', 'gnd', 1e6);
    const charging = powered && g * (vf - vbat) > iChg / 10;
    io.res('chrg', 'gnd', charging ? 100 : 1e8);
    io.res('stdby', 'gnd', powered && !charging ? 100 : 1e8);
  },

  tb6612: (io) => {
    io.res('vcc', 'gnd', 3000);
    const run = io.rel('stby') > 1.5 && io.rel('vcc') > 2 && io.rel('vm') > 2;
    for (const p of ['a', 'b'] as const) {
      const a = io.rel(`${p}in1`) > 1.5;
      const b = io.rel(`${p}in2`) > 1.5;
      const brake = (a || b) && io.rel(`pwm${p}`) <= 1.5;
      hBridge(io, p, run, brake || a, brake || b);
    }
  },
  drv8833: (io) => {
    io.res('vm', 'gnd', 8000);
    const run = io.rel('sleep') > 1.5 && io.rel('vm') > 2.5;
    for (const p of ['a', 'b'] as const) hBridge(io, p, run, io.rel(`${p}in1`) > 1.5, io.rel(`${p}in2`) > 1.5);
  },
  bts7960: (io) => {
    io.res('vcc', 'gnd', 1000);
    const powered = io.rel('vcc') > 3 && io.rel('vm') > 5;
    for (const [out, en, pwm] of [['mp', 'ren', 'rpwm'], ['mm', 'len', 'lpwm']] as const) {
      io.res(en, 'gnd', 10_000);
      io.res(pwm, 'gnd', 10_000);
      half(io, out, powered && io.rel(en) > 1.5 ? (io.rel(pwm) > 1.5 ? 'H' : 'L') : 'Z');
    }
  },

  relay_mod: (io) => {
    const activeLow = io.comp.props.activeLow !== false;
    io.res('in', activeLow ? 'vcc' : 'gnd', 10_000);
    const on = io.rel('vcc') >= 3 && (activeLow ? io.rel('in') < 1.5 : io.rel('in') > 2.5);
    io.res('vcc', 'gnd', on ? 70 : 5000);
    io.res('com', 'no', on ? 0.05 : 1e9);
    io.res('com', 'nc', on ? 1e9 : 0.05);
  },
  ssr_module: (io) => {
    io.res('inp', 'inn', 1000);
    const driven = io.v('inp') - io.v('inn') > 3;
    const zeroCross = io.comp.props.zeroCross !== false;
    const on = driven && (!zeroCross || Boolean(io.env.state.compOutHigh.get(io.comp.id)));
    io.res('out1', 'out2', on ? 0.05 : 1e8);
  },

  load_cell: (io) => {
    const cap = Math.max(0.001, io.num('capacityKg', 5));
    const x = io.num('sensitivity', 2) * 1e-3 * clamp(io.num('loadKg', 0) / cap, -1.5, 1.5);
    io.res('ep', 'ap', 1000 * (1 - x));
    io.res('ap', 'en', 1000 * (1 + x));
    io.res('ep', 'an', 1000 * (1 + x));
    io.res('an', 'en', 1000 * (1 - x));
  },
  mpx_pressure: (io) => {
    io.res('vs', 'gnd', 700);
    const vs = io.rel('vs');
    const ratio = io.num('k', 0.009) * io.num('pressureKpa', 50) + io.num('offset', -0.095);
    io.drive('vout', vs > 4 ? clamp(vs * ratio, 0.05, vs - 0.05) : 0, 50);
  },
  ic_ad590: (io) => currentSource(io, (273.15 + io.num('temperatureC', 25)) * 1e-6, 3),
  loop_tx: (io) => currentSource(io, 0.004 + 0.016 * clamp(io.num('percent', 50) / 100, 0, 1), 7),

  hx711: (io) => {
    io.res('vcc', 'gnd', 3300);
    io.drive('ep', Math.max(0, io.rel('vcc') - 0.1), 10);
    for (const p of ['inp', 'inn', 'binp', 'binn']) io.res(p, 'gnd', 1e8);
  },
  mcp4921: (io) => {
    io.res('vdd', 'gnd', 20_000);
    io.res('vref', 'gnd', 165_000);
    const gain = io.num('_dacGain', 1);
    const target = clamp((io.rel('vref') * io.num('_dacCode', 0) * gain) / 4096, 0, Math.max(0, io.rel('vdd')));
    // power-on and shutdown leave VOUT as ~500 kΩ to ground
    if (io.num('_dacPd', 1) === 0 && io.rel('vdd') > 2) io.drive('vout', target, 20);
    else io.res('vout', 'gnd', 500_000);
  },
  pcf8591: (io) => {
    io.res('vcc', 'gnd', 20_000);
    for (const p of ['ain0', 'ain1', 'ain2', 'ain3', 'vref']) io.res(p, 'gnd', 1e8);
    const vref = io.rel('vref') > 0.5 ? io.rel('vref') : io.rel('vcc');
    if (io.num('_dacPd', 1) === 0 && io.rel('vcc') > 2) io.drive('aout', (vref * io.num('_dacCode', 0)) / 256, 50);
    else io.res('aout', 'gnd', 1e7);
  },
};

for (const id of ['conn_term2', 'conn_term3', 'conn_term4', 'conn_hdr4', 'conn_hdr6', 'conn_hdr8']) {
  const ways = Number(id.slice(-1));
  MODELS[id] = (io) => {
    for (const i of range(ways, 1)) io.res(`a${i}`, `b${i}`, 0.005);
  };
}

// connectors: separate contacts, nothing happens until they are wired
for (const id of ['conn_pin2', 'conn_pin3', 'conn_pin5', 'conn_pin10', 'conn_pin20', 'conn_pin40', 'conn_idc10', 'conn_jst2', 'conn_jst4', 'conn_db9', 'conn_rj45', 'conn_usbc', 'conn_microusb', 'conn_audio', 'conn_sma']) {
  MODELS[id] = () => {};
}
MODELS.psu_usb = (io) => io.drive('out', 5, 0.2);
MODELS.psu_adapter = (io) => io.drive('out', clamp(io.num('volts', 12), 3, 24), 0.2);
for (const [id, volts] of [['reg_7905', 5], ['reg_7912', 12], ['reg_7915', 15]] as const) {
  MODELS[id] = (io) => {
    io.res('in', 'gnd', 5000);
    // follows IN + 2 V until there is enough headroom to hold the rated negative voltage
    io.regulate('out', 'in', clamp(io.rel('in') + 2, -volts, 0), 0.1);
  };
}
MODELS.reg_lm337 = (io) => {
  const input = io.v('in');
  io.res('in', 'adj', 100_000);
  io.regulate('out', 'in', Math.min(0, Math.max(io.v('adj') - 1.25, input + 2)), 0.1);
};
MODELS.motor_bldc = (io) => {
  const half = Math.max(0.1, io.num('phaseOhms', 2));
  for (const [a, b] of [['u', 'v'], ['v', 'w'], ['u', 'w']] as const) io.res(a, b, half * 1.5);
};
MODELS.drv8313 = (io) => {
  io.res('vm', 'gnd', 10_000);
  const vm = Math.max(0, io.rel('vm'));
  for (const i of [1, 2, 3]) {
    io.res(`in${i}`, 'gnd', 100_000);
    io.res(`en${i}`, 'gnd', 100_000);
    if (vm > 4 && io.rel(`en${i}`) > 1.5) io.drive(`out${i}`, io.rel(`in${i}`) > 1.5 ? vm : 0, 0.5);
    else io.res(`out${i}`, 'gnd', 1e6);
  }
};
for (const [id, ohms] of [['rf_hc05', 110], ['rf_nrf24', 240], ['rf_lora', 330], ['rf_rc522', 220], ['rf_sim800', 40], ['rf_433tx', 500], ['rf_433rx', 1200]] as const) {
  MODELS[id] = (io) => io.res('vcc', 'gnd', ohms);
}

/** Parts with an analog transfer function of their own (the rest are logic or bus parts) */
export const WAVE3_ANALOG_IDS: readonly string[] = Object.keys(MODELS);

export function stampWave3Device(comp: PlacedComponent, deviceId: string, env: StampEnv): void {
  const { sys, getPinNode, nodeV, matIdx, stampG } = env;
  const n = (pin: string) => getPinNode(comp.id, pin);
  const v = (pin: string) => nodeV(n(pin));
  const io: Io = {
    comp,
    env,
    n,
    v,
    rel: (pin, ref = 'gnd') => v(pin) - v(ref),
    num: (key, fallback) => {
      const x = Number(comp.props[key] ?? fallback);
      return Number.isFinite(x) ? x : fallback;
    },
    res: (a, b, ohms) => stampG(n(a), n(b), 1 / ohms),
    drive: (pin, volts, ohms) => {
      const idx = matIdx(n(pin));
      if (idx < 0) return;
      sys.addMatrix(idx, idx, 1 / ohms);
      sys.addRhs(idx, (v('gnd') + volts) / ohms);
    },
    regulate: (pin, input, volts, ohms) => {
      const src = v('gnd') + volts;
      const o = n(pin) > 0 ? matIdx(n(pin)) : -1;
      const i = n(input) > 0 ? matIdx(n(input)) : -1;
      if (o >= 0) {
        sys.addMatrix(o, o, 1 / ohms);
        sys.addRhs(o, src / ohms);
      }
      // Always mirrored into the input: deciding from the last iterate's voltages made the
      // solver flip between two states in dropout and never settle.
      if (i >= 0) {
        if (o >= 0) sys.addMatrix(i, o, -1 / ohms);
        sys.addRhs(i, -src / ohms);
      }
    },
  };
  const supply = n('vcc') > 0 ? 'vcc' : 'vdd';
  for (const pin of WAVE3_PULLUPS[deviceId] ?? []) io.res(supply, pin, 1e6);
  const model = MODELS[deviceId];
  if (model) model(io);
  else if (n(supply) > 0) io.res(supply, 'gnd', 100_000); // logic and bus parts: quiescent load
}

/** Latches that must only advance on converged solutions */
export function updateWave3State(comp: PlacedComponent, deviceId: string, env: TelemetryEnv): void {
  if (deviceId !== 'ssr_module' || !env.converged) return;
  const v = (pin: string) => env.nodeVoltages[env.getPinNode(comp.id, pin)] ?? 0;
  const driven = v('inp') - v('inn') > 3;
  const was = Boolean(env.state.compOutHigh.get(comp.id));
  env.state.compOutHigh.set(comp.id, driven && (was || Math.abs(v('out1') - v('out2')) < 40));
}
