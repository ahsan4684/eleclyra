/**
 * SPICE netlist export (ngspice / LTspice style). Analog parts, sources and simple gates are written as elements;
 * anything without a SPICE equivalent (microcontrollers, displays, sensors…) is listed in a comment and left out.
 *
 * Names and labels come from untrusted circuits: a line break in one could smuggle in a directive such as `.control`
 * (which runs shell commands in ngspice), so every piece of text is reduced to a safe alphabet.
 */
import { clockHz } from '../engine/clockFreq.ts';
import { getComponentDef } from '../engine/catalog.ts';
import { expandCustomSubcircuits } from '../engine/customIc/expand.ts';
import { BUILTIN_DEVICE_DEFS } from '../engine/builtinDevices.ts';
import { computeLdrResistance, computeThermistorResistance } from '../engine/models/passives.ts';
import { isMcuComponentType } from '../engine/mcu/registry.ts';
import { compileNetlist } from '../engine/netlist.ts';
import type { CircuitDocument, PlacedComponent } from '../engine/types.ts';

export interface SpiceExport {
  text: string;
  /** Labels of parts that could not be written */
  skipped: string[];
}

/** Typical forward voltages, turned into a diode saturation current at about 10 mA. */
const LED_VF: Record<string, number> = {
  red: 1.9, green: 2.2, cyan: 2.9, amber: 2.0, blue: 3.0, white: 3.0, yellow: 2.1, orange: 2.0, ir: 1.3, uv: 3.4,
};

const comment = (text: string) => text.replace(/[^A-Za-z0-9 _.,:+\-()[\]]/g, ' ').slice(0, 120);
const token = (text: string) => text.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40);

export function spiceNetlist(doc: CircuitDocument): SpiceExport {
  const net = compileNetlist(doc.components, doc.wires, doc.customIcs);
  const parts = expandCustomSubcircuits(doc.components, doc.wires, doc.customIcs).flatComponents;
  const lines: string[] = [];
  const models = new Map<string, string>();
  const skipped: string[] = [];
  const used = new Set<string>();
  const railNodes = new Set<string>();
  let usedGround = false;

  const name = (letter: string, comp: PlacedComponent, suffix = ''): string => {
    const stem = token(comp.label || comp.id) || 'X';
    const base = `${stem.toUpperCase().startsWith(letter) ? stem : `${letter}_${stem}`}${suffix}`;
    let out = base;
    for (let n = 2; used.has(out.toUpperCase()); n++) out = `${base}_${n}`;
    used.add(out.toUpperCase());
    return out;
  };

  for (const comp of parts) {
    const node = (pin: string): string => {
      const n = net.pinToNode[`${comp.id}:${pin}`];
      if (n === 0) usedGround = true;
      return n === undefined ? `nc_${token(comp.id)}_${token(pin)}` : n === 0 ? '0' : `n${n}`;
    };
    const num = (key: string, fallback: number, min = -1e12, max = 1e12): number => {
      const v = Number(comp.props[key] ?? fallback);
      return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
    };
    const R = (a: string, b: string, ohms: number, suffix = '') => lines.push(`${name('R', comp, suffix)} ${a} ${b} ${ohms}`);
    const contact = (a: string, b: string, closed: boolean, suffix = '') => R(a, b, closed ? 0.01 : 1e8, suffix);
    const diode = (a: string, k: string, model: string, spec: string, suffix = '') => {
      models.set(model, `.model ${model} D(${spec})`);
      lines.push(`${name('D', comp, suffix)} ${a} ${k} ${model}`);
    };
    const vfDiode = (vf: number) => {
      const isat = 0.01 * Math.exp(-vf / (1.8 * 0.02585));
      return `Is=${isat.toExponential(3)} N=1.8 Rs=1.5`;
    };
    const coil = (a: string, b: string, henry: number, ohms: number, suffix = '') => {
      const mid = `x_${token(comp.id)}${suffix}`;
      R(a, mid, Math.max(1e-3, ohms), suffix);
      lines.push(`${name('L', comp, suffix)} ${mid} ${b} ${Math.max(1e-12, henry)}`);
    };
    const behavioural = (out: string, expression: string) => lines.push(`${name('B', comp)} ${out} 0 V=${expression}`);
    const skip = () => skipped.push(comment(`${comp.label || comp.id} (${getComponentDef(comp, doc.customIcs).name})`));

    if (comp.type === 'custom_ic') {
      // sub-circuit and SPICE chips stay in the list as empty shells: their contents are written out instead
      const brain = doc.customIcs?.[String(comp.props.customIcId ?? '')]?.brainMode;
      if (brain !== 'subcircuit' && brain !== 'spice') skip();
      continue;
    }

    // Named devices have their own pinout and behaviour: they are not the generic part their type suggests.
    const deviceId = typeof comp.props.deviceId === 'string' ? comp.props.deviceId : '';
    if (deviceId && BUILTIN_DEVICE_DEFS[deviceId] && !isMcuComponentType(comp.type)) {
      skip();
      continue;
    }

    if (isMcuComponentType(comp.type)) {
      // only the board's supply rails exist in SPICE
      for (const pin of getComponentDef(comp, doc.customIcs).pins) {
        const volts = /^3v3\d*$/.test(pin.id) ? 3.3 : /^5v\d*$/.test(pin.id) ? 5 : 0;
        const n = net.pinToNode[`${comp.id}:${pin.id}`];
        if (!volts || n === undefined || n === 0 || (net.nodePins[n]?.length ?? 0) + (hasWire(n) ? 1 : 0) < 2) continue;
        if (railNodes.has(node(pin.id))) continue;
        railNodes.add(node(pin.id));
        lines.push(`${name('V', comp, `_${token(pin.id)}`)} ${node(pin.id)} 0 DC ${volts}`);
      }
      skip();
      continue;
    }

    switch (comp.type) {
      case 'ground':
      case 'logic_probe':
      case 'dmm':
        break;
      case 'dc_source':
      case 'battery':
        lines.push(`${name('V', comp)} ${node('pos')} ${node('neg')} DC ${num('voltage', comp.type === 'battery' ? 3.7 : 5)}`);
        break;
      case 'current_source':
        lines.push(`${name('I', comp)} ${node('neg')} ${node('pos')} DC ${num('current', 0.02)}`);
        break;
      case 'func_gen': {
        const f = num('frequency', 120, 1e-3, 1e9);
        const a = num('amplitude', 5);
        const off = num('offset', 0);
        const wave = String(comp.props.waveform ?? 'sine');
        const period = 1 / f;
        let spec = `SIN(${off} ${a} ${f})`;
        if (wave === 'square' || wave === 'pulse') {
          // as simulated: a square swings offset±amplitude at 50 %, a pulse goes from offset to offset+amplitude
          const low = wave === 'pulse' ? off : off - a;
          const high = period * (wave === 'pulse' ? num('duty', 0.5, 0.001, 0.999) : 0.5);
          spec = `PULSE(${low} ${off + a} 0 ${period / 1000} ${period / 1000} ${high} ${period})`;
        } else if (wave === 'triangle') {
          spec = `PULSE(${off - a} ${off + a} 0 ${period / 2} ${period / 2} ${period / 1000} ${period})`;
        } else if (wave === 'sawtooth') {
          spec = `PULSE(${off - a} ${off + a} 0 ${period * 0.998} ${period / 1000} ${period / 1000} ${period})`;
        }
        lines.push(`${name('V', comp)} ${node('pos')} ${node('neg')} ${spec}`);
        break;
      }
      case 'clock': {
        const period = 1 / clockHz(comp.props);
        lines.push(`${name('V', comp)} ${node('out')} 0 PULSE(0 ${num('vdd', 5)} 0 ${period / 1000} ${period / 1000} ${period / 2} ${period})`);
        break;
      }
      case 'logic_in':
        lines.push(`${name('V', comp)} ${node('out')} 0 DC ${comp.props.state ? num('vdd', 5) : 0}`);
        break;
      case 'resistor':
        R(node('a'), node('b'), num('resistance', 220, 1e-3));
        break;
      case 'fuse':
      case 'ptc_fuse':
      case 'breaker':
        if (comp.props.tripped) R(node('a'), node('b'), 1e8);
        else R(node('a'), node('b'), num('resistance', 0.05, 1e-3));
        break;
      case 'ldr':
        R(node('a'), node('b'), computeLdrResistance(comp));
        break;
      case 'thermistor':
        R(node('a'), node('b'), computeThermistorResistance(comp));
        break;
      case 'res_array':
        for (let i = 1; i <= 4; i++) R(node(`a${i}`), node(`b${i}`), num('resistance', 10000, 0.1), `_${i}`);
        break;
      case 'potentiometer':
      case 'digipot': {
        const total = num('resistance', 10000, 1);
        const w = num('wiper', 0.5, 0.005, 0.995);
        R(node('a'), node('w'), w * total, '_a');
        R(node('w'), node('b'), (1 - w) * total, '_b');
        break;
      }
      case 'capacitor':
        lines.push(`${name('C', comp)} ${node('a')} ${node('b')} ${num('capacitance', 1e-5, 1e-15)}`);
        break;
      case 'inductor':
        lines.push(`${name('L', comp)} ${node('a')} ${node('b')} ${num('inductance', 0.01, 1e-12)}`);
        break;
      case 'solenoid':
        coil(node('a'), node('b'), num('inductance', 0.025), num('dcr', 12));
        break;
      case 'dc_motor':
        coil(node('pos'), node('neg'), num('inductance', 0.002), num('resistance', 4.5));
        break;
      case 'stepper_motor':
        coil(node('a_p'), node('a_n'), num('coilInductance', 0.008), num('coilResistance', 12), '_a');
        coil(node('b_p'), node('b_n'), num('coilInductance', 0.008), num('coilResistance', 12), '_b');
        break;
      case 'transformer':
      case 'coupled_inductor':
      case 'transformer_ct': {
        const lp = num('primaryInductance', 0.25, 1e-9);
        const ratio = num('turnsRatio', 1, 1e-4, 1e4);
        const k = num('couplingK', 0.99, 0.01, 0.9999);
        const windings: Array<[string, string, number]> =
          comp.type === 'transformer_ct'
            ? [['p1', 'p2', lp], ['s1', 'ct', lp * (ratio / 2) ** 2], ['ct', 's2', lp * (ratio / 2) ** 2]]
            : [['p1', 'p2', lp], ['s1', 's2', lp * ratio ** 2]];
        const coils = windings.map(([a, b, h], i) => {
          const id = name('L', comp, `_${i + 1}`);
          lines.push(`${id} ${node(a)} ${node(b)} ${h}`);
          return id;
        });
        for (let i = 0; i < coils.length; i++) {
          for (let j = i + 1; j < coils.length; j++) {
            lines.push(`${name('K', comp, `_${i + 1}${j + 1}`)} ${coils[i]} ${coils[j]} ${k}`);
          }
        }
        break;
      }
      case 'switch_spst':
        contact(node('a'), node('b'), Boolean(comp.props.closed));
        break;
      case 'pushbutton':
        contact(node('a'), node('b'), Boolean(comp.props.pressed));
        break;
      case 'dip_switch4':
        for (let i = 0; i < 4; i++) contact(node(`a${i}`), node(`b${i}`), Boolean(comp.props[`sw${i}`]), `_${i}`);
        break;
      case 'rotary_switch':
        for (let i = 0; i < 4; i++) contact(node('com'), node(`p${i}`), i === Math.round(num('position', 0, 0, 3)), `_${i}`);
        break;
      case 'relay':
        R(node('coil_a'), node('coil_b'), num('coilResistance', 120, 5), '_coil');
        contact(node('com'), node('nc'), true, '_nc');
        contact(node('com'), node('no'), false, '_no');
        break;
      case 'diode': {
        diode(node('a'), node('k'), `DVF${Math.round(num('vf', 0.7, 0.1, 5) * 100)}`, vfDiode(num('vf', 0.7, 0.1, 5)));
        break;
      }
      case 'photodiode':
        diode(node('a'), node('k'), 'DPHOTO', vfDiode(num('vf', 0.65, 0.1, 5)));
        break;
      case 'led': {
        const color = Object.prototype.hasOwnProperty.call(LED_VF, String(comp.props.color)) ? String(comp.props.color) : 'cyan';
        diode(node('a'), node('k'), `DLED_${color.toUpperCase()}`, vfDiode(LED_VF[color]!));
        break;
      }
      case 'zener': {
        const vz = num('vz', 3.3, 0.5, 1000);
        diode(node('a'), node('k'), `DZ${Math.round(vz * 10)}`, `Is=1e-14 Rs=1.5 BV=${vz} IBV=5m`);
        break;
      }
      case 'bridge_rectifier': {
        const spec = vfDiode(num('vf', 0.7, 0.1, 5));
        diode(node('ac1'), node('pos'), 'DBRIDGE', spec, '_1');
        diode(node('ac2'), node('pos'), 'DBRIDGE', spec, '_2');
        diode(node('neg'), node('ac1'), 'DBRIDGE', spec, '_3');
        diode(node('neg'), node('ac2'), 'DBRIDGE', spec, '_4');
        break;
      }
      case 'npn_bjt':
      case 'pnp_bjt':
      case 'darlington_npn': {
        const kind = comp.type === 'pnp_bjt' ? 'PNP' : 'NPN';
        const beta = Math.round(num('beta', 150, 5, 1e6));
        const model = `Q${kind}_${beta}`;
        models.set(model, `.model ${model} ${kind}(Is=1e-14 Bf=${beta})`);
        lines.push(`${name('Q', comp)} ${node('c')} ${node('b')} ${node('e')} ${model}`);
        break;
      }
      case 'nmos':
      case 'pmos':
      case 'nmos_depletion': {
        const kind = comp.type === 'pmos' ? 'PMOS' : 'NMOS';
        const raw = num('vth', 1.8);
        const vto = comp.type === 'pmos' ? -Math.abs(raw) : raw;
        const kp = num('kp', 0.25, 1e-6);
        const model = token(`M${kind}_${vto}_${kp}`);
        models.set(model, `.model ${model} ${kind}(Level=1 Vto=${vto} Kp=${kp})`);
        lines.push(`${name('M', comp)} ${node('d')} ${node('g')} ${node('s')} ${node('s')} ${model}`);
        break;
      }
      case 'jfet_n': {
        const vp = Math.min(-0.1, num('vp', -2.5));
        const beta = num('idss', 0.01, 1e-6) / (vp * vp);
        const model = token(`JN_${vp}_${beta}`);
        models.set(model, `.model ${model} NJF(Vto=${vp} Beta=${beta.toExponential(9)})`);
        lines.push(`${name('J', comp)} ${node('d')} ${node('g')} ${node('s')} ${model}`);
        break;
      }
      case 'opamp': {
        const rail = num('railV', 12, 0.1, 1000);
        behavioural(node('out'), `max(${-rail},min(${rail},${num('gain', 100000, 1, 1e9)}*(V(${node('inp')})-V(${node('inn')}))))`);
        break;
      }
      case 'ldo_reg':
        behavioural(node('out'), `max(0,min(${num('vOut', 3.3)},V(${node('in')})-${num('vDropout', 0.35, 0)}))`);
        lines.push(`${name('R', comp, '_en')} ${node('en')} 0 100000000`);
        break;
      case 'gate_and':
      case 'gate_nand':
      case 'gate_or':
      case 'gate_nor':
      case 'gate_xor':
      case 'gate_not': {
        const vdd = num('vdd', 5, 0.1, 100);
        const high = (pin: string) => `u(V(${node(pin)})-${vdd / 2})`;
        const a = high('a');
        const b = comp.type === 'gate_not' ? '' : high('b');
        const logic = {
          gate_and: `${a}*${b}`,
          gate_nand: `1-${a}*${b}`,
          gate_or: `1-(1-${a})*(1-${b})`,
          gate_nor: `(1-${a})*(1-${b})`,
          gate_xor: `${a}+${b}-2*${a}*${b}`,
          gate_not: `1-${a}`,
        }[comp.type];
        behavioural(node('y'), `${vdd}*(${logic})`);
        break;
      }
      default:
        skip();
    }
  }

  function hasWire(node: number): boolean {
    return Object.values(net.wireToNode).includes(node);
  }

  const head = [`* ${comment(doc.name) || 'circuit'}`, '* Exported from Eleclyra. Behavioural sources (B) use ngspice / LTspice syntax.'];
  if (!usedGround) head.push('* WARNING: no ground (node 0) in this circuit. Add a GND part before simulating.');
  const tail: string[] = [];
  if (skipped.length > 0) {
    tail.push('* Not included (no SPICE equivalent):', ...skipped.map((s) => `*   ${s}`));
  }
  const tran = ['.tran 10u 20m', '.end'];
  return { text: `${[...head, '', ...lines, '', ...models.values(), ...tail, ...tran].join('\n')}\n`, skipped };
}
