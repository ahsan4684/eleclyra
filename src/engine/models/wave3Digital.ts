import type { LogicValue, PropValue } from '../types.ts';

/**
 * Behaviour of the wave-3 logic parts. Evaluated by the digital engine every sub-step and on input events, so
 * everything is edge/level based and timers use the absolute simulation time `t` (never an accumulated dt).
 */
export interface LogicCtx {
  t: number;
  props: Record<string, PropValue>;
  high(pin: string): boolean;
  volts(pin: string): number;
  supply: number;
}

export interface LogicState {
  prev: Record<string, boolean>;
  regs: Record<string, number>;
}

export const createLogicState = (): LogicState => ({ prev: {}, regs: {} });

type Out = Record<string, LogicValue>;
interface Io {
  ctx: LogicCtx;
  r: Record<string, number>;
  h(pin: string): boolean;
  rise(pin: string): boolean;
  fall(pin: string): boolean;
}

const bit = (v: unknown): LogicValue => (v ? '1' : '0');
const word = (io: Io, ids: string[]) => ids.reduce((v, id, i) => v | (io.h(id) ? 1 << i : 0), 0);
const bus = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
const spread = (ids: string[], value: number, enabled = true): Out =>
  Object.fromEntries(ids.map((id, i) => [id, enabled ? bit((value >> i) & 1) : 'Z']));

const D4 = bus('d', 4);
const D8 = bus('d', 8);
const Q4 = bus('q', 4);
const Q8 = bus('q', 8);
const SEG = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
// bit0 = segment a … bit6 = segment g; 6 and 9 are drawn without tails, as on the CD4511 / 7447
const SEG_BCD = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7c, 0x07, 0x7f, 0x67];
const SEG_7447_EXTRA = [0x58, 0x4c, 0x62, 0x69, 0x78, 0x00];

/** Dual D flip-flop, shared by 74HC74 (active-low preset/clear) and CD4013 (active-high set/reset) */
function dualDff(io: Io, activeLow: boolean): Out {
  const out: Out = {};
  for (const n of ['1', '2']) {
    const set = activeLow ? !io.h(`pre${n}`) : io.h(`s${n}`);
    const clr = activeLow ? !io.h(`clr${n}`) : io.h(`r${n}`);
    const edge = io.rise(`clk${n}`);
    const key = `q${n}`;
    if (set && !clr) io.r[key] = 1;
    else if (clr && !set) io.r[key] = 0;
    else if (!set && !clr && edge) io.r[key] = io.h(`d${n}`) ? 1 : 0;
    const q = io.r[key] ?? 0;
    // both asserted: Q and Q/ both high (the stored bit is whichever input is released last)
    out[`q${n}`] = bit(set && clr ? 1 : q);
    out[`qn${n}`] = bit(set && clr ? 1 : !q);
  }
  return out;
}

function counter161(io: Io, syncClear: boolean): Out {
  const edge = io.rise('clk');
  let q = io.r.q ?? 0;
  if (!syncClear && !io.h('clr')) q = 0;
  else if (edge) {
    if (!io.h('clr')) q = 0;
    else if (!io.h('load')) q = word(io, D4);
    else if (io.h('enp') && io.h('ent')) q = (q + 1) & 15;
  }
  io.r.q = q;
  return { ...spread(Q4, q), rco: bit(q === 15 && io.h('ent')) };
}

function shift(io: Io, n: number, serial: boolean): void {
  io.r.sr = (((io.r.sr ?? 0) << 1) | (serial ? 1 : 0)) & ((1 << n) - 1);
}

function monostable(io: Io): Out {
  const out: Out = {};
  const width = Math.max(0, Number(io.ctx.props.rExt ?? 1e5) * Number(io.ctx.props.cExt ?? 1e-5));
  for (const n of ['1', '2']) {
    const upA = io.rise(`a${n}`);
    const downB = io.fall(`b${n}`);
    const key = `until${n}`;
    if (!io.h(`cd${n}`)) io.r[key] = 0;
    else if ((upA && io.h(`b${n}`)) || (downB && !io.h(`a${n}`))) io.r[key] = io.ctx.t + width; // retriggerable
    const active = io.ctx.t < (io.r[key] ?? 0);
    out[`q${n}`] = bit(active);
    out[`qn${n}`] = bit(!active);
  }
  return out;
}

/** True while the supply is too low or MR/ is held low; stays true for `delayMs` afterwards */
function inReset(io: Io): boolean {
  const vth = Number(io.ctx.props.vth ?? 4.63);
  const delay = Number(io.ctx.props.delayMs ?? 200) / 1000;
  const bad = io.ctx.supply < vth || !io.h('mr');
  if (bad || io.r.releaseAt === undefined) io.r.releaseAt = io.ctx.t + delay;
  return bad || io.ctx.t < io.r.releaseAt;
}

const MODELS: Record<string, (io: Io) => Out> = {
  ic_74hc74: (io) => dualDff(io, true),
  ic_cd4013: (io) => dualDff(io, false),
  ic_74hc161: (io) => counter161(io, false),
  ic_74hc163: (io) => counter161(io, true),
  ic_74hc193: (io) => {
    const up = io.rise('up');
    const down = io.rise('down');
    let q = io.r.q ?? 0;
    if (io.h('clr')) q = 0;
    else if (!io.h('load')) q = word(io, D4);
    else if (up && io.h('down')) q = (q + 1) & 15;
    else if (down && io.h('up')) q = (q + 15) & 15;
    io.r.q = q;
    return { ...spread(Q4, q), co: bit(!(q === 15 && !io.h('up'))), bo: bit(!(q === 0 && !io.h('down'))) };
  },
  ic_74hc393: (io) => {
    const out: Out = {};
    for (const n of ['1', '2']) {
      const edge = io.fall(`clk${n}`);
      if (io.h(`clr${n}`)) io.r[`c${n}`] = 0;
      else if (edge) io.r[`c${n}`] = ((io.r[`c${n}`] ?? 0) + 1) & 15;
      Object.assign(out, spread([`qa${n}`, `qb${n}`, `qc${n}`, `qd${n}`], io.r[`c${n}`] ?? 0));
    }
    return out;
  },
  ic_cd4040: (io) => {
    const edge = io.fall('clk');
    if (io.h('rst')) io.r.q = 0;
    else if (edge) io.r.q = ((io.r.q ?? 0) + 1) & 0xfff;
    return spread(bus('q', 12), io.r.q ?? 0);
  },
  ic_74hc164: (io) => {
    const edge = io.rise('clk');
    if (!io.h('mr')) io.r.sr = 0;
    else if (edge) shift(io, 8, io.h('a') && io.h('b'));
    return spread(Q8, io.r.sr ?? 0);
  },
  ic_cd4094: (io) => {
    const up = io.rise('clk');
    const down = io.fall('clk');
    if (up) shift(io, 8, io.h('d'));
    const sr = io.r.sr ?? 0;
    if (io.h('str')) io.r.latch = sr;
    if (down) io.r.qs2 = (sr >> 7) & 1;
    return { ...spread(Q8, io.r.latch ?? 0, io.h('oe')), qs: bit((sr >> 7) & 1), qs2: bit(io.r.qs2) };
  },
  ic_74hc573: (io) => {
    if (io.h('le')) io.r.q = word(io, D8);
    return spread(Q8, io.r.q ?? 0, !io.h('oe'));
  },
  ic_74hc574: (io) => {
    if (io.rise('clk')) io.r.q = word(io, D8);
    return spread(Q8, io.r.q ?? 0, !io.h('oe'));
  },
  ic_74hc151: (io) => {
    const y = !io.h('e') && io.h(`d${word(io, ['s0', 's1', 's2'])}`);
    return { y: bit(y), yn: bit(!y) };
  },
  ic_74hc85: (io) => {
    const a = word(io, bus('a', 4));
    const b = word(io, bus('b', 4));
    let gt = a > b;
    let lt = a < b;
    let eq = false;
    if (a === b) {
      const ig = io.h('igt');
      const il = io.h('ilt');
      if (io.h('ieq')) eq = true;
      else {
        gt = !il;
        lt = !ig;
      }
    }
    return { ogt: bit(gt), olt: bit(lt), oeq: bit(eq) };
  },
  ic_74hc283: (io) => {
    const sum = word(io, bus('a', 4)) + word(io, bus('b', 4)) + (io.h('cin') ? 1 : 0);
    return { ...spread(bus('s', 4), sum & 15), cout: bit(sum > 15) };
  },
  ic_cd4511: (io) => {
    if (!io.h('le')) io.r.code = word(io, D4);
    const code = io.r.code ?? 0;
    const mask = !io.h('lt') ? 0x7f : !io.h('bi') ? 0 : (SEG_BCD[code] ?? 0);
    return spread(SEG, mask);
  },
  ic_74ls47: (io) => {
    const code = word(io, D4);
    let mask = SEG_BCD[code] ?? SEG_7447_EXTRA[code - 10]!;
    if (!io.h('bi') || (io.h('lt') && !io.h('rbi') && code === 0)) mask = 0;
    else if (!io.h('lt')) mask = 0x7f;
    return Object.fromEntries(SEG.map((s, i) => [s, (mask >> i) & 1 ? '0' : 'Z']));
  },
  ic_74hc125: (io) =>
    Object.fromEntries(['1', '2', '3', '4'].map((n) => [`y${n}`, io.h(`oe${n}`) ? 'Z' : bit(io.h(`a${n}`))])),
  ic_tpic6b595: (io) => {
    const sck = io.rise('srck');
    const rck = io.rise('rck');
    // the storage register captures the value present *before* a simultaneous shift edge
    if (rck) io.r.latch = io.r.sr ?? 0;
    if (!io.h('srclr')) io.r.sr = 0;
    else if (sck) shift(io, 8, io.h('ser'));
    const on = io.h('g') ? 0 : (io.r.latch ?? 0);
    const out: Out = { serout: bit(((io.r.sr ?? 0) >> 7) & 1) };
    for (let i = 0; i < 8; i++) out[`q${i}`] = (on >> i) & 1 ? '0' : 'Z';
    return out;
  },
  ic_cd4538: monostable,
  ic_supervisor: (io) => {
    const asserted = inReset(io);
    const activeHigh = Boolean(io.ctx.props.activeHigh);
    const level = asserted === activeHigh;
    return { rst: level && io.ctx.props.openDrain ? 'Z' : bit(level) };
  },
  ic_watchdog: (io) => {
    const kicked = [io.rise('wdi'), io.fall('wdi')].some(Boolean);
    let asserted = inReset(io);
    const timeout = Number(io.ctx.props.timeoutMs ?? 1600) / 1000;
    const delay = Number(io.ctx.props.delayMs ?? 200) / 1000;
    if (asserted || kicked || io.r.deadline === undefined) io.r.deadline = io.ctx.t + timeout;
    else if (io.ctx.t >= io.r.deadline) {
      io.r.releaseAt = io.ctx.t + delay;
      io.r.deadline = io.ctx.t + delay + timeout;
      asserted = true;
    }
    return { rst: bit(!asserted) };
  },
};

// whole logic packages: every gate of the chip on its real pins
const GATES4 = ['1', '2', '3', '4'];
const quad = (fn: (a: boolean, b: boolean) => boolean) => (io: Io): Out =>
  Object.fromEntries(GATES4.map((n) => [`y${n}`, bit(fn(io.h(`a${n}`), io.h(`b${n}`)))]));
const hexInverter = (io: Io): Out =>
  Object.fromEntries(['1', '2', '3', '4', '5', '6'].map((n) => [`y${n}`, bit(!io.h(`a${n}`))]));
MODELS.ic_74hc00 = MODELS.ic_cd4011 = quad((a, b) => !(a && b));
MODELS.ic_74hc02 = MODELS.ic_cd4001 = quad((a, b) => !(a || b));
MODELS.ic_74hc08 = quad((a, b) => a && b);
MODELS.ic_74hc32 = quad((a, b) => a || b);
MODELS.ic_74hc86 = quad((a, b) => a !== b);
MODELS.ic_74hc04 = MODELS.ic_74hc14 = MODELS.ic_cd4069 = hexInverter;

/** NMEA 0183 GGA sentence for a fixed position, with its XOR checksum */
export function nmeaGga(seconds: number, latitude: number, longitude: number): string {
  const dm = (v: number, width: number) => {
    const a = Math.abs(v);
    const deg = Math.floor(a);
    return String(deg).padStart(width, '0') + ((a - deg) * 60).toFixed(4).padStart(7, '0');
  };
  const two = (n: number) => String(n).padStart(2, '0');
  const time = two(Math.floor(seconds / 3600) % 24) + two(Math.floor(seconds / 60) % 60) + two(seconds % 60);
  const body = `GPGGA,${time},${dm(latitude, 2)},${latitude < 0 ? 'S' : 'N'},${dm(longitude, 3)},${longitude < 0 ? 'W' : 'E'},1,08,0.9,217.0,M,0.0,M,,`;
  let sum = 0;
  for (const ch of body) sum ^= ch.charCodeAt(0);
  return `$${body}*${sum.toString(16).toUpperCase().padStart(2, '0')}\r\n`;
}
MODELS.gps_neo6m = (io) => {
  const second = Math.floor(io.ctx.t);
  const index = Math.floor((io.ctx.t - second) * 9600);
  const text = nmeaGga(second, Number(io.ctx.props.latitude ?? 31.5204), Number(io.ctx.props.longitude ?? 74.3587));
  const code = text.charCodeAt(Math.floor(index / 10));
  const slot = index % 10; // start, 8 data bits LSB first, stop
  const level = Number.isNaN(code) || slot === 9 ? 1 : slot === 0 ? 0 : (code >> (slot - 1)) & 1;
  return { tx: bit(level) };
};

export const isWave3Logic = (deviceId: string | undefined): boolean => Boolean(deviceId && Object.hasOwn(MODELS, deviceId));
export const WAVE3_LOGIC_IDS: readonly string[] = Object.keys(MODELS);

/** Reset ICs keep driving their output well below the logic supply range */
const MIN_SUPPLY: Record<string, number> = { ic_supervisor: 0.9, ic_watchdog: 0.9 };

export function evaluateWave3Logic(
  deviceId: string,
  outputPins: readonly string[],
  ctx: LogicCtx,
  st: LogicState,
): Record<string, LogicValue> {
  const model = MODELS[deviceId];
  if (!model) return {};
  if (ctx.supply < (MIN_SUPPLY[deviceId] ?? 1.5)) {
    st.prev = {};
    st.regs = {};
    return Object.fromEntries(outputPins.map((p) => [p, 'Z' as LogicValue]));
  }
  const now: Record<string, boolean> = {};
  const h = (pin: string) => (now[pin] ??= ctx.high(pin));
  const edge = (pin: string, to: boolean) => {
    const level = h(pin);
    const was = st.prev[pin];
    return was !== undefined && was !== to && level === to;
  };
  const out = model({ ctx, r: st.regs, h, rise: (p) => edge(p, true), fall: (p) => edge(p, false) });
  Object.assign(st.prev, now);
  return out;
}
