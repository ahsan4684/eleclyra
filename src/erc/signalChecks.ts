/** Signal rules: fighting outputs, LEDs, polarised capacitors, I2C buses and floating logic inputs. */
import { getLedVf } from '../engine/mna/devices.ts';
import { createProtocolDevice } from '../engine/protocol/registry.ts';
import type { ProtocolContext } from '../engine/protocol/types.ts';
import { WAVE3_PULLUPS } from '../engine/wave3Devices.ts';
import { isMcuType, isOpaque, isPrimitive, type ErcModel, type Part, type PinRef } from './model.ts';
import { isWired, type Report } from './powerChecks.ts';

/** Named logic chips whose outputs are always driven (no tri-state or open-drain outputs) */
const PUSH_PULL_DEVICES = new Set([
  'ic_74hc00', 'ic_74hc02', 'ic_74hc04', 'ic_74hc08', 'ic_74hc14', 'ic_74hc32', 'ic_74hc86', 'ic_cd4001',
  'ic_cd4011', 'ic_cd4069', 'ic_74hc74', 'ic_cd4013', 'ic_74hc161', 'ic_74hc163', 'ic_74hc193', 'ic_74hc393',
  'ic_cd4040', 'ic_74hc164', 'ic_74hc151', 'ic_74hc85', 'ic_74hc283', 'ic_cd4511', 'ic_74hc138', 'ic_cd4017',
  'ic_cd4026',
]);
const LOGIC_TYPES = ['gate_and', 'gate_nand', 'gate_or', 'gate_nor', 'gate_xor', 'gate_not', 'dff', 'jkff', 'counter4', 'mux4'] as const;

/** Chips whose pin numbers name separate gates: inputs of an unused gate do not matter */
const UNIT_CHIPS = new Set([
  'ic_74hc00', 'ic_74hc02', 'ic_74hc04', 'ic_74hc08', 'ic_74hc14', 'ic_74hc32', 'ic_74hc86', 'ic_cd4001',
  'ic_cd4011', 'ic_cd4069', 'ic_74hc74', 'ic_cd4013', 'ic_74hc125', 'ic_74hc393',
]);
/** On other chips only these control inputs are checked (unused data inputs are common) */
const CONTROL_PIN = /^(clk\d?|cp|shcp|stcp|srck|rck|ser|ds|oe|mr|rst|srclr|clr|str|le|inh|ce|dir|e\d)$/;

const PASS_TYPES = ['resistor', 'res_array', 'potentiometer', 'inductor', 'fuse', 'ptc_fuse'] as const;

/** Output voltage of a pin that can drive a wire high, or null */
function driveVolts(ref: PinRef): number | null {
  const { part, pin } = ref;
  if (isMcuType(part.comp.type)) return pin.domain === 'mixed' ? (part.comp.type === 'mcu_avr' ? 5 : 3.3) : null;
  if (part.comp.type === 'fpga') return pin.direction === 'out' ? 3.3 : null;
  if (pin.direction !== 'out') return null;
  if (isPrimitive(part, ...LOGIC_TYPES, 'logic_in', 'clock') || PUSH_PULL_DEVICES.has(part.deviceId)) {
    return Number(part.comp.props.vdd ?? 5);
  }
  return null;
}

/** Lowest and highest voltage a net can be pulled to; 'open' = nothing pulls it, null = cannot tell */
type Reach = { lo: number; hi: number } | 'open' | null;

/** Looks outwards from a net through resistors and switches only, ignoring `skip` */
function reach(m: ErcModel, start: number, skip: Part): Reach {
  const seen = new Set([start]);
  const queue = [start];
  let lo = Infinity;
  let hi = -Infinity;
  const add = (a: number, b = a) => {
    lo = Math.min(lo, a);
    hi = Math.max(hi, b);
  };
  while (queue.length > 0) {
    const node = queue.pop()!;
    const fixed = m.volts(node);
    if (fixed !== null) {
      add(fixed);
      continue;
    }
    for (const ref of m.nets.get(node) ?? []) {
      const { part, pin } = ref;
      if (part === skip) continue;
      if (isPrimitive(part, ...PASS_TYPES, 'switch_spst', 'pushbutton')) {
        for (const other of m.pinsOf(part)) {
          if (!seen.has(other.node)) {
            seen.add(other.node);
            queue.push(other.node);
          }
        }
        continue;
      }
      if (part.comp.type === 'dmm' || part.comp.type === 'capacitor' || part.comp.type === 'logic_probe') continue;
      const v = driveVolts(ref);
      if (v !== null) add(0, v);
      else if (isOpaque(part) || pin.direction !== 'in' || pin.domain === 'power') return null;
    }
  }
  return lo > hi ? 'open' : { lo, hi };
}

export function checkOutputs(m: ErcModel, report: Report): void {
  const isOutput = (r: PinRef) =>
    r.pin.direction === 'out' && (isPrimitive(r.part, ...LOGIC_TYPES, 'logic_in', 'clock', 'opamp') || PUSH_PULL_DEVICES.has(r.part.deviceId));
  /** Gates of the same kind with the same input nets may be paralleled on purpose */
  const signature = (r: PinRef) =>
    `${r.part.comp.type}|${r.part.deviceId}|${m.pinsOf(r.part).filter((p) => p.pin.direction === 'in' && p.pin.domain !== 'power').map((p) => (m.connected(p) ? p.node : `?${r.part.comp.id}`)).join(',')}`;

  for (const [node, refs] of m.nets) {
    const outs = refs.filter(isOutput);
    if (outs.length === 0) continue;
    const ids = [...new Set(outs.map((r) => r.part.comp.id))];
    const names = outs.map((r) => `${r.part.comp.label} ${r.pin.label}`).join(' and ');
    if (outs.length > 1) {
      const paralleled = outs[0]!.part.comp.type.startsWith('gate_') || UNIT_CHIPS.has(outs[0]!.part.deviceId);
      if (!(paralleled && outs.every((r) => signature(r) === signature(outs[0]!)))) {
        report({
          rule: 'output-conflict',
          severity: 'error',
          key: String(node),
          message: `Outputs are driving each other: ${names} share one wire.`,
          fix: 'Keep only one output on that wire, or combine the signals with a gate.',
          componentIds: ids,
        });
        continue;
      }
    }
    const fixed = m.volts(node);
    if (fixed !== null) {
      report({
        rule: 'output-conflict',
        severity: 'error',
        key: String(node),
        message: `${names} is wired straight to ${Math.abs(fixed) < 0.1 ? 'ground' : 'a power supply'}, so the output is fighting it.`,
        fix: 'Connect the output to a load (for example a resistor and LED), not directly to power or ground.',
        componentIds: ids,
      });
    }
  }
}

interface Junction {
  part: Part;
  anode: PinRef;
  cathode: PinRef;
  vf: number;
  name: string;
}

function ledJunctions(m: ErcModel): Junction[] {
  const out: Junction[] = [];
  for (const part of m.parts) {
    const { comp } = part;
    if (isPrimitive(part, 'led')) {
      const anode = m.pin(part, 'a');
      const cathode = m.pin(part, 'k');
      if (anode && cathode) out.push({ part, anode, cathode, vf: getLedVf(String(comp.props.color ?? '')), name: comp.label });
    } else if (isPrimitive(part, 'seven_seg')) {
      const com = m.pin(part, 'com');
      if (!com) continue;
      for (const seg of m.pinsOf(part)) {
        if (seg.pin.id !== 'com') {
          out.push({ part, anode: seg, cathode: com, vf: getLedVf(String(comp.props.color ?? '')), name: `${comp.label} segment ${seg.pin.label}` });
        }
      }
    }
  }
  return out;
}

/** Nets joined to `start` by parts that add no resistance, with the voltage they drop on the way */
function stiffPath(m: ErcModel, start: number, up: boolean, skip: Part): Map<number, number> {
  const drops = new Map([[start, 0]]);
  const queue = [start];
  while (queue.length > 0) {
    const node = queue.shift()!;
    for (const ref of m.nets.get(node) ?? []) {
      const { part, pin } = ref;
      if (part === skip || part.deviceId) continue;
      const t = part.comp.type;
      let next: string | null = null;
      let drop = 0;
      if ((t === 'diode' || t === 'led') && pin.id === (up ? 'k' : 'a')) {
        next = up ? 'a' : 'k';
        drop = t === 'led' ? getLedVf(String(part.comp.props.color ?? '')) : Number(part.comp.props.vf ?? 0.7);
      } else if (t === 'nmos' && pin.id === (up ? 's' : 'd')) next = up ? 'd' : 's';
      else if (t === 'pmos' && pin.id === (up ? 'd' : 's')) next = up ? 's' : 'd';
      else if (t === 'switch_spst' && part.comp.props.closed) next = pin.id === 'a' ? 'b' : 'a';
      if (next === null) continue;
      const other = m.pin(part, next);
      if (!other || drops.has(other.node)) continue;
      drops.set(other.node, drops.get(node)! + drop);
      queue.push(other.node);
    }
  }
  return drops;
}

export function checkLeds(m: ErcModel, report: Report): void {
  // coin cells and other high-resistance batteries limit the current by themselves
  const soft = m.parts.filter(
    (p) => isPrimitive(p, 'battery') && (p.comp.props.chemistry === 'li_primary' || Number(p.comp.props.rInternal ?? 0) >= 5),
  );
  const softNodes = soft.flatMap((p) => m.pinsOf(p).map((r) => r.node));
  const isSoft = (node: number) => softNodes.some((n) => m.diff(node, n) !== null);
  const pinDrive = (node: number): PinRef | undefined => (m.nets.get(node) ?? []).find((r) => driveVolts(r) !== null);
  const done = new Set<string>();

  for (const j of ledJunctions(m)) {
    const id = j.part.comp.id;
    if (done.has(id) || !m.connected(j.anode) || !m.connected(j.cathode)) continue;

    const a = reach(m, j.anode.node, j.part);
    const k = reach(m, j.cathode.node, j.part);
    if (a && k && a !== 'open' && k !== 'open' && a.hi <= k.lo + 0.01 && k.hi - a.lo > 1) {
      done.add(id);
      report({
        rule: 'led-reversed',
        severity: 'warn',
        message: `${j.name} is backwards: it can never light.`,
        fix: j.part.comp.type === 'seven_seg' ? 'Wire COM to GND and drive the segments through resistors.' : 'Turn it around so the anode (A) faces + and the cathode (K) faces ground.',
        componentIds: [id],
      });
      continue;
    }

    const up = stiffPath(m, j.anode.node, true, j.part);
    const down = stiffPath(m, j.cathode.node, false, j.part);
    let hard = false;
    let driver: PinRef | undefined;
    for (const [u, du] of up) {
      for (const [d, dd] of down) {
        const need = du + dd + j.vf + 0.5;
        const fixed = m.diff(u, d);
        if (fixed !== null) {
          if (fixed > need && !isSoft(u)) hard = true;
          continue;
        }
        const hiPin = pinDrive(u);
        const loPin = pinDrive(d);
        const hiV = hiPin ? driveVolts(hiPin)! : m.volts(u);
        const loV = loPin ? 0 : m.volts(d);
        if ((hiPin || loPin) && hiV !== null && loV !== null && hiV - loV > need && !isSoft(u) && !isSoft(d)) {
          driver = hiPin ?? loPin;
        }
      }
    }
    if (!hard && !driver) continue;
    done.add(id);
    report({
      rule: 'led-no-resistor',
      severity: hard ? 'error' : 'warn',
      message: hard
        ? `${j.name} is connected to the supply with nothing to limit the current; a real LED would burn out.`
        : `${j.name} is driven by ${driver!.part.comp.label} pin ${driver!.pin.label} with no resistor, which overloads the LED and the pin.`,
      fix: 'Add a resistor in series with the LED (220 Ω to 1 kΩ is a good start).',
      componentIds: driver ? [id, driver.part.comp.id] : [id],
    });
  }
}

export function checkCapacitors(m: ErcModel, report: Report): void {
  for (const part of m.parts) {
    const { comp } = part;
    if (!isPrimitive(part, 'capacitor')) continue;
    const plus = m.pin(part, 'a');
    const minus = m.pin(part, 'b');
    if (!plus || !minus || !m.connected(plus) || !m.connected(minus)) continue;
    const type = String(comp.props.capType ?? 'ceramic');
    const polarised = type === 'electrolytic' || type === 'tantalum' || comp.props.polarized === true;
    const d = m.diff(plus.node, minus.node);
    let reversed = false;
    if (polarised) {
      if (d !== null) reversed = d < -0.8;
      else {
        const p = reach(m, plus.node, part);
        const n = reach(m, minus.node, part);
        reversed = Boolean(p && n && p !== 'open' && n !== 'open' && p.hi < n.lo - 0.8);
      }
    }
    if (reversed) {
      report({
        rule: 'cap-reversed',
        severity: 'error',
        message: `${comp.label} is a polarised capacitor wired backwards; a real one can burst.`,
        fix: 'Turn it around so the + pin is on the higher voltage.',
        componentIds: [comp.id],
      });
      continue;
    }
    const rated = Number(comp.props.ratedVoltage ?? (type === 'supercap' ? 2.7 : 25));
    if (d !== null && Math.abs(d) > rated + 0.05) {
      report({
        rule: 'cap-voltage',
        severity: 'warn',
        message: `${comp.label} has ${Number(Math.abs(d).toFixed(1))} V across it but is rated for ${rated} V.`,
        fix: 'Pick a capacitor with a higher voltage rating (at least 1.5 times the supply).',
        componentIds: [comp.id],
      });
    }
  }
}

interface I2cPart {
  part: Part;
  scl: PinRef;
  sda: PinRef;
}

function i2cParts(m: ErcModel): I2cPart[] {
  const out: I2cPart[] = [];
  for (const part of m.parts) {
    if (!part.deviceId) continue;
    const scl = m.pin(part, 'scl');
    const sda = m.pin(part, 'sda');
    if (scl && sda && m.connected(scl) && m.connected(sda)) out.push({ part, scl, sda });
  }
  return out;
}

function hasPullupResistor(m: ErcModel, node: number): boolean {
  const supplies = (n: number) =>
    (m.volts(n) ?? 0) > 1 || (m.volts(n) === null && (m.nets.get(n) ?? []).some((r) => r.pin.direction === 'out' && r.pin.domain === 'power'));
  return (m.nets.get(node) ?? []).some((ref) => {
    if (isPrimitive(ref.part, 'pull_bus')) {
      const com = m.pin(ref.part, 'vdd');
      return com !== undefined && com !== ref && supplies(com.node);
    }
    if (!isPrimitive(ref.part, 'resistor', 'res_array', 'potentiometer')) return false;
    return m.pinsOf(ref.part).some((o) => o !== ref && o.node !== node && supplies(o.node));
  });
}

export function checkI2cPullups(m: ErcModel, report: Report): void {
  const devices = i2cParts(m);
  const buses = new Map<string, { sda: number; scl: number; parts: I2cPart[] }>();
  for (const d of devices) {
    const key = `${d.sda.node}:${d.scl.node}`;
    let bus = buses.get(key);
    if (!bus) buses.set(key, (bus = { sda: d.sda.node, scl: d.scl.node, parts: [] }));
    bus.parts.push(d);
  }
  for (const [key, bus] of buses) {
    const nodes = [bus.sda, bus.scl];
    const refs = nodes.flatMap((n) => m.nets.get(n) ?? []);
    const master = refs.some((r) => isMcuType(r.part.comp.type) || r.part.comp.type === 'fpga');
    if (!master || refs.some((r) => r.part.comp.type === 'custom_ic')) continue;
    const onBoard = bus.parts.some((p) => p.part.comp.props.onboardPullup !== false);
    const missing = [
      { line: 'SDA', node: bus.sda },
      { line: 'SCL', node: bus.scl },
    ].filter((l) => !hasPullupResistor(m, l.node) && !(onBoard && l.line === 'SDA'));
    if (missing.length === 0) continue;
    const lines = missing.map((l) => l.line).join(' and ');
    report({
      rule: 'i2c-pullup',
      severity: onBoard ? 'info' : 'warn',
      key,
      message: onBoard
        ? `The I2C ${lines} line has no pull-up resistor. The simulator's module pull-ups only hold SDA.`
        : `The I2C ${lines} line${missing.length > 1 ? 's have' : ' has'} no pull-up resistor, so the bus cannot go high.`,
      fix: `Add a 4.7 kΩ resistor from ${lines} to the supply (3V3 or 5V).`,
      componentIds: bus.parts.map((p) => p.part.comp.id),
    });
  }
}

/** The bus address a part answers on with its present address-pin wiring, or null when it cannot be told */
function i2cAddress(m: ErcModel, d: I2cPart): number | null {
  const dev = createProtocolDevice(d.part.deviceId, d.part.comp.id) as unknown as {
    address?: (ctx: ProtocolContext) => number;
  } | null;
  if (!dev || typeof dev.address !== 'function') return null;
  let unknown = false;
  const volts = (pinId: string): number => {
    const ref = m.pin(d.part, pinId);
    if (!ref || !m.connected(ref)) return 0;
    const r = reach(m, ref.node, d.part);
    if (r === 'open') return 0;
    if (r === null || r.hi - r.lo > 0.1) {
      unknown = true;
      return 0;
    }
    return r.lo;
  };
  const supplyPin = ['vcc', 'vdd', 'vs', 'vin'].find((id) => m.pin(d.part, id));
  const supply = (supplyPin ? volts(supplyPin) : 0) || Number(d.part.comp.props.vdd ?? 3.3);
  unknown = false;
  const address = dev.address({ t: 0, props: d.part.comp.props, high: (pin) => volts(pin) > 1, volts, supply });
  return unknown ? null : address;
}

export function checkI2cAddresses(m: ErcModel, report: Report): void {
  const taken = new Map<string, { address: number; parts: Part[] }>();
  for (const d of i2cParts(m)) {
    const address = i2cAddress(m, d);
    if (address === null) continue;
    const key = `${d.sda.node}:${d.scl.node}:${address}`;
    let slot = taken.get(key);
    if (!slot) taken.set(key, (slot = { address, parts: [] }));
    slot.parts.push(d.part);
  }
  for (const [key, { address, parts }] of taken) {
    if (parts.length < 2) continue;
    report({
      rule: 'i2c-address',
      severity: 'error',
      key,
      message: `${parts.map((p) => p.comp.label).join(' and ')} use the same I2C address 0x${address.toString(16).toUpperCase().padStart(2, '0')}, so they answer at once.`,
      fix: 'Change an address pin (A0, A1, A2, AD0 ...) on one of them, or put them on separate buses.',
      componentIds: parts.map((p) => p.comp.id),
    });
  }
}

/** What decides the level of an input net: something drives it, only an open switch could, or nothing */
function inputSource(m: ErcModel, input: PinRef): 'driven' | 'switch' | 'floating' {
  const seen = new Set([input.node]);
  const queue = [input.node];
  let openSwitch = false;
  while (queue.length > 0) {
    const node = queue.pop()!;
    if (m.volts(node) !== null) return 'driven';
    for (const ref of m.nets.get(node) ?? []) {
      const { part, pin } = ref;
      if (ref === input || part.comp.type === 'dmm' || part.comp.type === 'logic_probe' || part.comp.type === 'capacitor') continue;
      const isSwitch = isPrimitive(part, 'switch_spst', 'pushbutton');
      const closed = isSwitch && Boolean(part.comp.type === 'pushbutton' ? part.comp.props.pressed : part.comp.props.closed);
      if (isSwitch && !closed) openSwitch = true;
      else if (closed || isPrimitive(part, ...PASS_TYPES)) {
        for (const other of m.pinsOf(part)) {
          if (!seen.has(other.node)) {
            seen.add(other.node);
            queue.push(other.node);
          }
        }
      } else if (isOpaque(part) || pin.direction !== 'in' || pin.domain === 'power') return 'driven';
    }
  }
  return openSwitch ? 'switch' : 'floating';
}

/** The logic inputs of a part that have to be at a defined level */
function neededInputs(m: ErcModel, part: Part): PinRef[] {
  const pins = m.pinsOf(part);
  const inputs = pins.filter((r) => r.pin.direction === 'in' && r.pin.domain !== 'power' && r.pin.domain !== 'analog');
  if (isPrimitive(part, ...LOGIC_TYPES)) {
    return part.comp.type === 'mux4' ? inputs.filter((r) => r.pin.id.startsWith('s')) : inputs;
  }
  if (!PUSH_PULL_DEVICES.has(part.deviceId) && !['ic_74hc125', 'ic_74hc595', 'ic_74hc165', 'ic_74hc244', 'ic_74hc245', 'ic_74hc573', 'ic_74hc574', 'ic_cd4094'].includes(part.deviceId)) {
    return [];
  }
  const pulled = WAVE3_PULLUPS[part.deviceId] ?? [];
  const loose = inputs.filter((r) => !pulled.includes(r.pin.id));
  if (!UNIT_CHIPS.has(part.deviceId)) return loose.filter((r) => CONTROL_PIN.test(r.pin.id));
  const unit = (id: string) => /\d+$/.exec(id)?.[0];
  const used = new Set(pins.filter((r) => r.pin.direction === 'out' && m.connected(r)).map((r) => unit(r.pin.id)));
  return loose.filter((r) => used.has(unit(r.pin.id)));
}

export function checkFloatingInputs(m: ErcModel, report: Report): void {
  for (const part of m.parts) {
    if (!isWired(m, part)) continue;
    const floating: PinRef[] = [];
    const switched: PinRef[] = [];
    for (const ref of neededInputs(m, part)) {
      const state = inputSource(m, ref);
      if (state === 'floating') floating.push(ref);
      else if (state === 'switch') switched.push(ref);
    }
    const names = (refs: PinRef[]) => `${refs.map((r) => r.pin.label).join(', ')}`;
    if (floating.length > 0) {
      report({
        rule: 'floating-input',
        severity: 'warn',
        key: 'open',
        message: `${part.comp.label}: input ${names(floating)} is floating (nothing sets it to 0 or 1).`,
        fix: 'Wire it to a signal, a Logic Switch, the supply or ground.',
        componentIds: [part.comp.id],
      });
    }
    if (switched.length > 0) {
      report({
        rule: 'floating-input',
        severity: 'warn',
        key: 'switch',
        message: `${part.comp.label}: input ${names(switched)} floats while the switch or button is open.`,
        fix: 'Add a 10 kΩ pull-down resistor to ground (or a pull-up to the supply).',
        componentIds: [part.comp.id],
      });
    }
  }
}

/** Coil-like parts: their two pins and the property (with a fallback) that holds the winding resistance */
const COILS = {
  relay: { a: 'coil_a', b: 'coil_b', ohms: 'coilResistance', noun: 'relay coil' },
  solenoid: { a: 'a', b: 'b', ohms: 'dcr', noun: 'solenoid' },
  dc_motor: { a: 'pos', b: 'neg', ohms: 'resistance', noun: 'motor' },
} as const;

const coilOf = (part: Part) => (part.deviceId ? undefined : COILS[part.comp.type as keyof typeof COILS]);

const prop = (part: Part, key: string): number => Number(part.comp.props[key] ?? part.def.defaultProps?.[key]);

/** A pin of a development board that firmware can drive */
const isBoardIo = (ref: PinRef): boolean => isMcuType(ref.part.comp.type) && ref.pin.domain === 'mixed';

/** A coil switched by a transistor or a board pin needs a diode to take the voltage spike at switch-off */
export function checkFlyback(m: ErcModel, report: Report): void {
  const clamps = m.parts.filter((p) => isPrimitive(p, 'diode', 'zener', 'tvs_diode', 'varistor', 'capacitor'));
  for (const part of m.parts) {
    const coil = coilOf(part);
    if (!coil) continue;
    const a = m.pin(part, coil.a);
    const b = m.pin(part, coil.b);
    if (!a || !b || !m.connected(a) || !m.connected(b)) continue;
    const switchOn = (node: number) =>
      (m.nets.get(node) ?? []).find(
        (r) => isBoardIo(r) || (!r.part.deviceId && /bjt|darlington|mos|jfet|igbt/.test(r.part.comp.type) && (r.pin.id === 'c' || r.pin.id === 'd')),
      );
    for (const [end, other] of [[a, b], [b, a]] as const) {
      const sw = m.volts(end.node) === null ? switchOn(end.node) : undefined;
      if (!sw) continue;
      // anything that can clamp the switched end counts (across the coil, across the transistor, or to a rail)
      const near = clamps.filter((c) => {
        const nodes = m.pinsOf(c).map((r) => r.node);
        return nodes.includes(end.node) && nodes.some((n) => n !== end.node && (n === other.node || m.volts(n) !== null));
      });
      const supply = m.volts(other.node);
      const backwards = near.find(
        (c) => c.comp.type === 'diode' && m.pin(c, 'a')?.node === other.node && m.pin(c, 'k')?.node === end.node,
      );
      if (backwards && supply !== null && supply > 1 && !isBoardIo(sw)) {
        report({
          rule: 'flyback-reversed',
          severity: 'error',
          message: `${backwards.comp.label} across ${part.comp.label} is backwards: it shorts the supply when the transistor turns on.`,
          fix: 'Turn the diode around: its cathode (K, the striped end) goes to the + supply.',
          componentIds: [backwards.comp.id, part.comp.id],
        });
      } else if (near.length === 0) {
        report({
          rule: 'flyback-missing',
          severity: 'warn',
          message: `${part.comp.label} is switched by ${sw.part.comp.label} with no flyback diode; the voltage spike at switch-off can destroy it.`,
          fix: `Add a diode (1N4007) across the ${coil.noun}, cathode (K) towards the + supply.`,
          componentIds: [part.comp.id, sw.part.comp.id],
        });
      }
      break;
    }
  }
}

/** Most a single board pin can safely source or sink, in amps (the ATmega absolute maximum) */
const PIN_LIMIT = 0.04;

/** Board pins asked for too much current, or wired to a voltage no board pin survives */
export function checkPinLimits(m: ErcModel, report: Report): void {
  for (const [node, refs] of m.nets) {
    const io = refs.find(isBoardIo);
    if (!io) continue;
    const high = driveVolts(io)!;
    const name = `${io.part.comp.label} pin ${io.pin.label || io.pin.id}`;
    const fixed = m.volts(node);
    if (fixed !== null) {
      if (fixed > 5.5 || fixed < -0.5) {
        report({
          rule: 'pin-voltage',
          severity: 'error',
          key: String(node),
          message: `${name} is wired to ${Number(fixed.toFixed(1))} V, which would damage the board.`,
          fix: 'Bring the signal down with a voltage divider or level shifter.',
          componentIds: [io.part.comp.id],
        });
      }
      continue;
    }

    /** Worst current into a net held at `v`, `drop` volts being lost on the way */
    const amps = (v: number, ohms: number, drop = 0) => Math.max(v - drop, high - v - drop) / Math.max(ohms, 0.1);
    for (const ref of refs) {
      const { part, pin } = ref;
      const far = (id: string) => m.pin(part, id);
      let current = 0;
      const coil = coilOf(part);
      if (coil && (pin.id === coil.a || pin.id === coil.b)) {
        const other = far(pin.id === coil.a ? coil.b : coil.a);
        const v = other && m.connected(other) ? m.volts(other.node) : null;
        if (v !== null) current = amps(v, prop(part, coil.ohms));
      } else if (isPrimitive(part, 'resistor')) {
        const other = far(pin.id === 'a' ? 'b' : 'a');
        if (!other || !m.connected(other)) continue;
        const ohms = prop(part, 'resistance');
        const v = m.volts(other.node);
        if (v !== null) current = amps(v, ohms);
        else {
          for (const next of m.nets.get(other.node) ?? []) {
            if (!isPrimitive(next.part, 'led') || next.pin.id !== 'a') continue;
            const k = m.pin(next.part, 'k');
            if (k && m.volts(k.node) === 0) current = (high - getLedVf(String(next.part.comp.props.color ?? ''))) / Math.max(ohms, 0.1);
          }
        }
      } else if (isPrimitive(part, 'npn_bjt', 'darlington_npn') && pin.id === 'b') {
        const e = far('e');
        if (e && m.volts(e.node) === 0) current = Infinity;
      }
      if (!(current > PIN_LIMIT)) continue;
      report({
        rule: 'pin-current',
        severity: 'warn',
        key: String(node),
        message:
          current === Infinity
            ? `${name} drives the base of ${part.comp.label} with no resistor, so far too much current flows.`
            : `${name} would have to carry about ${Math.round(current * 1000)} mA through ${part.comp.label}; a pin is good for about ${PIN_LIMIT * 1000} mA.`,
        fix: coil
          ? `Switch the ${coil.noun} with a transistor or driver, not straight from the pin.`
          : 'Use a larger resistor (220 Ω to 10 kΩ), or switch the load with a transistor.',
        componentIds: [io.part.comp.id, part.comp.id],
      });
      break;
    }
  }
}
