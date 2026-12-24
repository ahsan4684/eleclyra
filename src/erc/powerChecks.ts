/** Wiring and power rules: open pins, ground, supplies, shorted or fighting sources. */
import { isMcuType, isOpaque, isPrimitive, isSourceType, type ErcModel, type Part, type PinRef } from './model.ts';
import { SUPPLY_RATINGS, TYPE_SUPPLY_RATINGS } from './ratings.ts';
import type { ErcProblem } from './types.ts';

export type Report = (p: Omit<ErcProblem, 'id'> & { key?: string }) => void;

const SUPPLY_PIN = /^(vcc\d?|vcca|vccb|vdd|vs|vin|vm|vmot)$/;
const GROUND_PIN = /^(gnd\d*|vss\d*|com)$/;

const THREE_TERMINAL = ['npn_bjt', 'pnp_bjt', 'darlington_npn', 'nmos', 'pmos', 'nmos_depletion', 'jfet_n', 'igbt', 'scr', 'triac'] as const;

export const isWired = (m: ErcModel, part: Part): boolean => m.pinsOf(part).some((ref) => m.connected(ref));

const pinName = (ref: PinRef): string => ref.pin.label || ref.pin.id;

/** Parts that are not wired at all, and pins that must be wired for the part to do anything */
export function checkOpenPins(m: ErcModel, report: Report): void {
  for (const part of m.parts) {
    const { comp, def } = part;
    if (comp.type === 'dmm' || isOpaque(part)) continue;
    const label = comp.label;
    const pins = m.pinsOf(part);
    if (pins.length === 0) continue;
    if (!isWired(m, part)) {
      report({
        rule: 'not-wired',
        severity: 'info',
        message: `${label} is not wired to anything yet.`,
        fix: 'Pick the Wire tool (W) and click a pin of this part, then a pin of another part.',
        componentIds: [comp.id],
      });
      continue;
    }
    const open = (ids: readonly string[]) => pins.filter((r) => ids.includes(r.pin.id) && !m.connected(r));
    const warnOpen = (refs: PinRef[], message: string, fix: string) => {
      if (refs.length === 0) return;
      report({ rule: 'open-pin', severity: 'warn', key: refs.map((r) => r.pin.id).join(','), message, fix, componentIds: [comp.id] });
    };
    const list = (refs: PinRef[]) => `${refs.map(pinName).join(', ')} pin${refs.length > 1 ? 's' : ''}`;

    if (part.deviceId) {
      if (pins.some((r) => r.pin.id === 'scl') && pins.some((r) => r.pin.id === 'sda')) {
        const refs = open(['scl', 'sda']);
        warnOpen(refs, `${label}: the ${list(refs)} of this I2C part are not connected.`, 'Wire SCL and SDA to the SCL and SDA lines of your controller.');
      }
      continue;
    }

    if (def.pins.length === 2 && def.category !== 'digital') {
      const refs = pins.filter((r) => !m.connected(r));
      if (refs.length === 1) {
        warnOpen(
          refs,
          `One end of ${label} is not connected (pin ${pinName(refs[0]!)}), so no current can flow through it.`,
          'Wire the loose end, or delete the part if you do not need it.',
        );
      }
    } else if (comp.type === 'potentiometer') {
      const refs = pins.filter((r) => !m.connected(r));
      if (refs.length >= 2) warnOpen(refs, `${label} has only one pin connected.`, 'Wire the two ends across your supply and take the signal from the wiper (W).');
    } else if (THREE_TERMINAL.some((t) => t === comp.type)) {
      const refs = pins.filter((r) => !m.connected(r));
      warnOpen(refs, `${label}: the ${list(refs)} ${refs.length > 1 ? 'are' : 'is'} not connected.`, 'A transistor needs all three pins wired to switch or amplify.');
    } else if (comp.type === 'opamp' || comp.type === 'comparator' || comp.type === 'inamp') {
      const refs = open(['inp', 'inn']);
      warnOpen(refs, `${label}: the ${list(refs)} ${refs.length > 1 ? 'are' : 'is'} not connected, so the output is meaningless.`, 'Connect both inputs.');
    } else if (comp.type === 'timer_555') {
      const refs = open(['trig', 'thres']);
      warnOpen(refs, `${label}: the ${list(refs)} ${refs.length > 1 ? 'are' : 'is'} not connected, so the timer cannot work.`, 'Wire TRIG and THRES to your timing resistor and capacitor or to your trigger signal.');
    } else if (comp.type === 'relay') {
      const refs = open(['coil_a', 'coil_b']);
      if (refs.length === 1) warnOpen(refs, `${label}: one side of the relay coil is not connected, so it never switches.`, 'Wire both coil pins.');
    } else if (comp.type === 'seven_seg') {
      const refs = open(['com']);
      warnOpen(refs, `${label}: the common pin is not connected, so no segment can light.`, 'Wire COM to GND.');
    }
  }
}

export function checkGround(m: ErcModel, report: Report): void {
  if (m.hasGround) return;
  const sources = m.parts.filter((p) => !p.deviceId && isSourceType(p.comp.type) && isWired(m, p));
  if (sources.length === 0) return;
  report({
    rule: 'no-ground',
    severity: 'warn',
    message: 'There is no ground (GND) in this circuit, so voltages have no reference point.',
    fix: 'Add a Ground part and wire it to the negative (-) side of your power source.',
    componentIds: sources.map((p) => p.comp.id),
  });
}

export function checkSourceConflicts(m: ErcModel, report: Report): void {
  const label = (id: string) => m.byId.get(id)?.comp.label ?? id;
  const isSwitch = (id: string) => m.byId.get(id)?.comp.type === 'switch_spst';
  for (const { edge, pathIds } of m.conflicts) {
    const ids = [...new Set([edge.compId, ...pathIds])];
    const others = ids.filter((id) => !isSwitch(id));
    const switches = ids.filter(isSwitch);
    const key = `${edge.compId}>${edge.from}:${edge.to}`;
    if (others.length <= 1 && (edge.from === edge.to || switches.length > 0)) {
      const who = label(others[0] ?? edge.compId);
      const via = switches.length > 0 ? ` through ${switches.map(label).join(', ')}` : '';
      report({
        rule: 'source-short',
        severity: 'error',
        key,
        message:
          edge.kind === 'rail'
            ? `A power pin of ${who} is connected straight to ground${via}.`
            : `${who} is short-circuited: its + and - sides are joined${via}.`,
        fix: switches.length > 0 ? 'Open the switch, or put a load such as a resistor in that path.' : 'Remove the wire that joins them and put your load in between.',
        componentIds: ids,
      });
    } else {
      report({
        rule: 'source-conflict',
        severity: 'error',
        key,
        message:
          others.length > 1
            ? `${others.map(label).join(' and ')} are wired together but give different voltages, so they fight each other.`
            : `Two power pins of ${label(others[0] ?? edge.compId)} with different voltages are wired together.`,
        fix: 'Power a wire from one source only. Keep the grounds joined but the positive sides apart.',
        componentIds: ids,
      });
    }
  }

  for (const part of m.parts) {
    if (!isPrimitive(part, 'func_gen')) continue;
    const pos = m.pin(part, 'pos');
    const neg = m.pin(part, 'neg');
    if (!pos || !neg) continue;
    const d = m.diff(pos.node, neg.node);
    if (d === null) continue;
    const shorted = Math.abs(d) < 0.01;
    report({
      rule: shorted ? 'source-short' : 'source-conflict',
      severity: 'error',
      message: shorted
        ? `${part.comp.label} is short-circuited: OUT and REF are joined.`
        : `${part.comp.label} is wired across a fixed DC supply, so the two fight each other.`,
      fix: 'Connect OUT only to your circuit input, not to a power rail or ground.',
      componentIds: [part.comp.id],
    });
  }
}

/** Unpowered parts, missing ground pins, reversed or out-of-rating supply voltage */
export function checkSupplies(m: ErcModel, report: Report): void {
  for (const part of m.parts) {
    const { comp } = part;
    if (comp.type === 'dmm' || comp.type === 'fpga' || comp.type === 'custom_ic' || comp.type === 'usb_uart') continue;
    if (!isWired(m, part)) continue;
    const label = comp.label;
    const pins = m.pinsOf(part);
    const board = isMcuType(comp.type);
    // a board makes its own rails; only a bare module (with a `vdd` supply input) has to be fed
    const supplies = pins.filter(
      (r) => r.pin.domain === 'power' && r.pin.direction === 'in' && (board ? r.pin.id === 'vdd' : SUPPLY_PIN.test(r.pin.id)),
    );
    const grounds = board ? [] : pins.filter((r) => r.pin.domain === 'power' && r.pin.direction !== 'out' && GROUND_PIN.test(r.pin.id));
    const ground = grounds.find((r) => m.connected(r));
    if (grounds.length > 0 && !ground) {
      report({
        rule: 'unpowered',
        severity: 'error',
        key: 'gnd',
        message: `The ground (GND) pin of ${label} is not connected, so the part cannot work.`,
        fix: 'Wire its GND pin to the circuit ground.',
        componentIds: [comp.id],
      });
    }

    const ratings = SUPPLY_RATINGS[part.deviceId] ?? (part.deviceId ? undefined : TYPE_SUPPLY_RATINGS[comp.type]);
    for (const ref of supplies) {
      const name = pinName(ref);
      const unpowered = (message: string, fix: string) =>
        report({
          rule: 'unpowered',
          severity: part.deviceId ? 'error' : 'warn',
          key: ref.pin.id,
          message,
          fix,
          componentIds: [comp.id],
        });
      if (!m.connected(ref)) {
        unpowered(`${label} has no power: its ${name} pin is not connected.`, `Wire ${name} to a supply of the right voltage.`);
        continue;
      }
      const d = m.diff(ref.node, ground?.node ?? 0);
      if (d === null) {
        if (!m.fed(ref.node)) {
          unpowered(`${label} has no power: nothing feeds its ${name} pin.`, `Connect that wire to a power source or a board 3V3 / 5V pin.`);
        }
        continue;
      }
      if (Math.abs(d) < 0.2) {
        // a DS18B20 with VDD tied to GND is the documented "parasite power" connection
        if (part.deviceId === 'ds18b20') continue;
        unpowered(`${label} has no power: there is 0 V between its ${name} and GND pins.`, `Wire ${name} to the positive supply, not to ground.`);
        continue;
      }
      if (d < 0) {
        report({
          rule: 'supply-voltage',
          severity: 'error',
          key: ref.pin.id,
          message: `${label} is powered backwards (${name} is ${d.toFixed(1)} V).`,
          fix: `Swap the wires so ${name} gets the positive side and GND the negative side.`,
          componentIds: [comp.id],
        });
        continue;
      }
      const rating = ratings?.[ref.pin.id];
      if (!rating) continue;
      const volts = `${Number(d.toFixed(2))} V`;
      const range = `${rating.min} V to ${rating.max} V`;
      if (d > rating.abs + 0.05 || d > rating.max + 0.05) {
        const damage = d > rating.abs + 0.05;
        report({
          rule: 'supply-voltage',
          severity: damage ? 'error' : 'warn',
          key: ref.pin.id,
          message: `${label} gets ${volts} on ${name}, but it is made for ${range}.${damage ? ' A real part would be damaged.' : ''}`,
          fix: `Use a supply between ${range}, or add a voltage regulator or level shifter.`,
          componentIds: [comp.id],
        });
      } else if (d < rating.min - 0.05) {
        report({
          rule: 'supply-voltage',
          severity: 'warn',
          key: ref.pin.id,
          message: `${label} gets only ${volts} on ${name}; it needs at least ${rating.min} V.`,
          fix: `Use a supply between ${range}.`,
          componentIds: [comp.id],
        });
      }
    }
  }
}
