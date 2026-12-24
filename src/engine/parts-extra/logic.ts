import type { LogicValue } from '../types.ts';
import { ProtocolDeviceBase, type ProtocolContext } from '../protocol/types.ts';

/** Extra 74HC / CD4000 packages and the IR remote receiver. Edge and timer based, using absolute time. */
type Out = Record<string, LogicValue>;
interface Io {
  ctx: ProtocolContext;
  r: Record<string, number>;
  h(pin: string): boolean;
  rise(pin: string): boolean;
  fall(pin: string): boolean;
}
interface Model {
  outs: string[];
  run(io: Io): Out;
}

const bit = (v: unknown): LogicValue => (v ? '1' : '0');
const seq = (n: number, p: string, from = 0) => Array.from({ length: n }, (_, i) => `${p}${i + from}`);
const word = (io: Io, pins: string[]) => pins.reduce((v, p, i) => v | (io.h(p) ? 1 << i : 0), 0);
const spread = (pins: string[], value: number, on = true): Out =>
  Object.fromEntries(pins.map((p, i) => [p, on ? bit((value >> i) & 1) : 'Z']));

function gates(count: number, inputs: string[], fn: (v: boolean[]) => boolean): Model {
  const ids = seq(count, '', 1);
  return {
    outs: ids.map((n) => `y${n}`),
    run: (io) => Object.fromEntries(ids.map((n) => [`y${n}`, bit(fn(inputs.map((i) => io.h(`${i}${n}`))))])),
  };
}
const all = (v: boolean[]) => v.every(Boolean);
const any = (v: boolean[]) => v.some(Boolean);

function ripple(stages: number, pins: number[]): Model {
  return {
    outs: pins.map((s) => `q${s}`),
    run: (io) => {
      const edge = io.fall('clk');
      if (io.h('rst')) io.r.q = 0;
      else if (edge) io.r.q = ((io.r.q ?? 0) + 1) & ((1 << stages) - 1);
      return Object.fromEntries(pins.map((s) => [`q${s}`, bit(((io.r.q ?? 0) >> (s - 1)) & 1)]));
    },
  };
}

/**
 * CD4060: RTC = NOR(RS, RST) and CTC = NOT RTC, so an external R/C network oscillates in the circuit solver.
 * The counter advances on falling edges of RS. A crystal cannot be resolved by the logic engine, so
 * `crystalHz` > 0 counts that frequency from absolute time instead.
 */
function oscillatorCounter(pins: number[]): Model {
  const counter = ripple(14, pins);
  return {
    outs: [...counter.outs, 'rtc', 'ctc'],
    run: (io) => {
      const rst = io.h('rst');
      const hz = Number(io.ctx.props.crystalHz) || 0;
      let osc: boolean;
      let fall: boolean;
      if (hz > 0) {
        if (rst || io.r.t0 === undefined) io.r.t0 = io.ctx.t;
        const cycles = (io.ctx.t - io.r.t0) * hz;
        osc = !rst && cycles % 1 < 0.5;
        io.r.q = Math.floor(cycles) % (1 << 14);
        fall = false;
      } else {
        fall = io.fall('rs');
        osc = io.h('rs');
      }
      const out = counter.run({ ...io, h: (p) => p === 'rst' && rst, fall: () => fall });
      return { ...out, rtc: bit(!rst && !osc), ctc: bit(rst || osc) };
    },
  };
}

/** NEC command codes of the common 21-key "car MP3" infrared remote (device address 0x00) */
export const IR_REMOTE_KEYS: Array<[label: string, code: number]> = [
  ['CH-', 0x45], ['CH', 0x46], ['CH+', 0x47], ['PREV', 0x44], ['NEXT', 0x40], ['PLAY', 0x43], ['VOL-', 0x07],
  ['VOL+', 0x15], ['EQ', 0x09], ['0', 0x16], ['100+', 0x19], ['200+', 0x0d], ['1', 0x0c], ['2', 0x18], ['3', 0x5e],
  ['4', 0x08], ['5', 0x1c], ['6', 0x5a], ['7', 0x42], ['8', 0x52], ['9', 0x4a],
];

/** Level of the (active-low) receiver output `us` microseconds into one NEC frame */
export function necLevel(us: number, address: number, command: number): 0 | 1 {
  if (us < 0) return 1;
  if (us < 9000) return 0;
  let t = us - 13_500;
  if (t < 0) return 1;
  const word32 = (address & 0xff) | ((~address & 0xff) << 8) | ((command & 0xff) << 16) | ((~command & 0xff) << 24);
  for (let i = 0; i < 32; i++) {
    const len = (word32 >>> i) & 1 ? 2250 : 1125;
    if (t < len) return t < 562.5 ? 0 : 1;
    t -= len;
  }
  return t < 562.5 ? 0 : 1; // stop mark
}

const INV = ['1', '2', '3', '4', '5', '6'];
const hexBuffer = (invert: boolean): Model => ({
  outs: INV.map((n) => `y${n}`),
  run: (io) => Object.fromEntries(INV.map((n) => [`y${n}`, bit(io.h(`a${n}`) !== invert)])),
});

export const LOGIC_MODELS: Record<string, Model> = {
  ic_74hc10: gates(3, ['a', 'b', 'c'], (v) => !all(v)),
  ic_74hc11: gates(3, ['a', 'b', 'c'], all),
  ic_74hc27: gates(3, ['a', 'b', 'c'], (v) => !any(v)),
  ic_74hc20: gates(2, ['a', 'b', 'c', 'd'], (v) => !all(v)),
  ic_74hc21: gates(2, ['a', 'b', 'c', 'd'], all),
  ic_74hc132: gates(4, ['a', 'b'], (v) => !all(v)),
  ic_cd4093: gates(4, ['a', 'b'], (v) => !all(v)),
  ic_cd4081: gates(4, ['a', 'b'], all),
  ic_cd4071: gates(4, ['a', 'b'], any),
  ic_cd4070: gates(4, ['a', 'b'], (v) => v[0] !== v[1]),
  ic_cd4049: hexBuffer(true),
  ic_cd4050: hexBuffer(false),
  ic_74hc157: {
    outs: seq(4, 'y', 1),
    run: (io) => {
      const on = !io.h('e');
      const src = io.h('s') ? 'b' : 'a';
      return Object.fromEntries(seq(4, '', 1).map((n) => [`y${n}`, bit(on && io.h(`${src}${n}`))]));
    },
  },
  ic_74hc153: {
    outs: ['y1', 'y2'],
    run: (io) => {
      const sel = word(io, ['s0', 's1']);
      return { y1: bit(!io.h('e1') && io.h(`a${sel}`)), y2: bit(!io.h('e2') && io.h(`b${sel}`)) };
    },
  },
  ic_74hc139: {
    outs: [...seq(4, 'ya'), ...seq(4, 'yb')],
    run: (io) => {
      const out: Out = {};
      for (const [g, p] of [['1', 'ya'], ['2', 'yb']] as const) {
        const sel = io.h(`e${g}`) ? -1 : word(io, [`a0_${g}`, `a1_${g}`]);
        for (let i = 0; i < 4; i++) out[`${p}${i}`] = bit(sel !== i);
      }
      return out;
    },
  },
  ic_74hc148: {
    outs: ['a0', 'a1', 'a2', 'gs', 'eo'],
    run: (io) => {
      // every input and output is active low; input 7 has the highest priority
      const off = io.h('ei');
      let code = -1;
      for (let i = 7; i >= 0 && code < 0; i--) if (!io.h(`i${i}`)) code = i;
      const active = !off && code >= 0;
      return {
        ...spread(['a0', 'a1', 'a2'], active ? ~code & 7 : 7),
        gs: bit(!active),
        eo: bit(off || code >= 0),
      };
    },
  },
  ic_74hc42: {
    outs: seq(10, 'y'),
    run: (io) => {
      const n = word(io, seq(4, 'a'));
      return Object.fromEntries(seq(10, 'y').map((p, i) => [p, bit(i !== n)]));
    },
  },
  ic_74hc541: {
    outs: seq(8, 'y'),
    run: (io) => spread(seq(8, 'y'), word(io, seq(8, 'a')), !io.h('oe1') && !io.h('oe2')),
  },
  ic_74hc240: {
    outs: [...seq(4, 'ya'), ...seq(4, 'yb')],
    run: (io) => ({
      ...spread(seq(4, 'ya'), ~word(io, seq(4, 'aa')) & 15, !io.h('oe1')),
      ...spread(seq(4, 'yb'), ~word(io, seq(4, 'ab')) & 15, !io.h('oe2')),
    }),
  },
  ic_74hc194: {
    outs: seq(4, 'q'),
    run: (io) => {
      const edge = io.rise('clk');
      let q = io.r.q ?? 0;
      if (!io.h('mr')) q = 0;
      else if (edge) {
        const mode = word(io, ['s0', 's1']);
        if (mode === 3) q = word(io, seq(4, 'd'));
        else if (mode === 1) q = ((q << 1) | (io.h('dsr') ? 1 : 0)) & 15;
        else if (mode === 2) q = (q >> 1) | (io.h('dsl') ? 8 : 0);
      }
      io.r.q = q;
      return spread(seq(4, 'q'), q);
    },
  },
  ic_cd4020: ripple(14, [1, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]),
  ic_cd4024: ripple(7, [1, 2, 3, 4, 5, 6, 7]),
  ic_cd4060: oscillatorCounter([4, 5, 6, 7, 8, 9, 10, 12, 13, 14]),
  water_flow: {
    outs: ['out'],
    run: (io) => {
      // Phase is accumulated so that changing the flow does not jump the waveform
      const hz = 7.5 * Math.max(0, Number(io.ctx.props.flowLpm) || 0);
      io.r.phase = ((io.r.phase ?? 0) + (io.ctx.t - (io.r.last ?? io.ctx.t)) * hz) % 1;
      io.r.last = io.ctx.t;
      return { out: bit(hz > 0 && io.r.phase >= 0.5) };
    },
  },
  ir_remote_rx: {
    outs: ['out'],
    run: (io) => {
      const pressed = Boolean(io.ctx.props.pressed);
      if (pressed && !io.r.was) io.r.start = io.ctx.t;
      io.r.was = pressed ? 1 : 0;
      const code = IR_REMOTE_KEYS.find(([k]) => k === String(io.ctx.props.button ?? '1'))?.[1] ?? 0x0c;
      const us = io.r.start === undefined ? -1 : (io.ctx.t - io.r.start) * 1e6;
      return { out: bit(necLevel(us, 0, code)) };
    },
  },
};

export class ExtraLogicDevice extends ProtocolDeviceBase {
  readonly busPins: readonly string[];
  private prev: Record<string, boolean> = {};
  private regs: Record<string, number> = {};

  constructor(private readonly model: Model) {
    super();
    this.busPins = model.outs;
  }

  protected powerOn(): void {
    this.prev = {};
    this.regs = {};
  }

  protected run(ctx: ProtocolContext): Out {
    const now: Record<string, boolean> = {};
    const h = (pin: string) => (now[pin] ??= ctx.high(pin));
    const edge = (pin: string, to: boolean) => {
      const level = h(pin);
      const was = this.prev[pin];
      return was !== undefined && was !== to && level === to;
    };
    const out = this.model.run({ ctx, r: this.regs, h, rise: (p) => edge(p, true), fall: (p) => edge(p, false) });
    Object.assign(this.prev, now);
    return out;
  }
}
