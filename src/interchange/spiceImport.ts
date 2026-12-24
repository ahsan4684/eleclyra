/**
 * SPICE netlist import: R, C, L, V, I, D, Q, M, J (N-channel), K, E (partial), B (only the
 * op-amp, regulator and gate expressions our own export writes), X with .subckt and .model cards. The text is untrusted;
 * nothing is ever fetched or executed, and every line that is left out or approximated is reported.
 */
import { compileSpiceNetlist, parseSpiceNumber, type SpiceModelDecl } from '../engine/customIc/spiceParser.ts';
import type { ComponentType, PropValue } from '../engine/types.ts';
import { LIMITS } from '../security/limits.ts';
import { sanitizeId, sanitizeText } from '../security/safeJson.ts';
import {
  buildDocument,
  IMPORT_LIMITS,
  IssueList,
  type DesignNet,
  type ImportResult,
  type PartSpec,
  type PinRef,
} from './layout.ts';

interface Line {
  n: number;
  text: string;
}

/** .model type of a P-channel JFET: the simulator has no such part */
const isPjf = (t: string) => t === 'PJF';

interface Subckt {
  ports: string[];
  body: Line[];
}

const MAX_LINES = 5000;
const MAX_INSTANCES = 1000;
const MAX_DEPTH = 8;
const VT = 0.02585;
const IGNORED_CARDS = /^\.(tran|ac|dc|op|ic|nodeset|options?|print|plot|probe|save|meas|measure|temp|four|noise|tf|sens|width|title|backanno)$/i;

const lower = (s: string) => s.toLowerCase();
const nodeName = (raw: string) => (lower(raw) === 'gnd' ? '0' : lower(raw));

function readLines(source: string, issues: IssueList): Line[] {
  const raw = source.split(/\r\n|\r|\n/);
  if (raw.length > MAX_LINES) throw new Error(`Too many lines (${raw.length}); the limit is ${MAX_LINES}.`);
  const out: Line[] = [];
  raw.forEach((line, i) => {
    let text = sanitizeText(line, 4000).replace(/;.*$/, '').replace(/\s\$\s.*$/, '').trim();
    // a line of only commas has no tokens
    if (!/[^\s,]/.test(text) || text.startsWith('*') || text.startsWith('//')) return;
    if (text.startsWith('+')) {
      const last = out[out.length - 1];
      if (!last) issues.add('skipped', 'Continuation line with nothing to continue.', i + 1);
      else if (last.text.length < 8000) last.text += ` ${text.slice(1).trim()}`;
      return;
    }
    text = text.replace(/\s*=\s*/g, '=');
    out.push({ n: i + 1, text });
  });
  return out;
}

const tokens = (text: string) => text.split(/[\s,]+/).filter(Boolean);

/** SPICE treats the first line as a title, but people often paste netlists without one. */
function looksLikeElement(text: string): boolean {
  const t = tokens(text);
  const lead = t[0]![0]!.toUpperCase();
  const numberish = (s: string | undefined) => s !== undefined && (Number.isFinite(parseSpiceNumber(s)) || s.includes('{'));
  if ('RCL'.includes(lead)) return t.length >= 4 && numberish(t[3]!.replace(/^[rcl]=/i, ''));
  if (lead === 'V' || lead === 'I') return t.length >= 4 && /^(dc|ac|sin|pulse|pwl|exp|sffm|am)\b|^[-+.\d{]/i.test(t[3]!);
  if (lead === 'D') return t.length >= 4 && t[0]!.length <= 8 && (/\d/.test(t[0]!) || t[1] === '0' || t[2] === '0');
  if ('QMEFGHXJBKSW'.includes(lead)) return t.length >= 4 && /\d/.test(t[0]!);
  return false;
}

export function importSpiceNetlist(source: string, name = 'SPICE netlist'): ImportResult {
  if (source.length > LIMITS.maxSourceChars) {
    throw new Error(`The netlist is too large (the limit is ${Math.round(LIMITS.maxSourceChars / 1024)} KB).`);
  }
  const issues = new IssueList();
  const lines = readLines(source, issues);
  let title = name;
  const firstRaw = source.split(/\r\n|\r|\n/).findIndex((l) => l.trim() !== '');
  const first = lines[0];
  if (first && first.n === firstRaw + 1 && !first.text.startsWith('.') && !looksLikeElement(first.text)) {
    title = sanitizeText(first.text, 80, name);
    lines.shift();
  }

  const main: Line[] = [];
  const subckts = new Map<string, Subckt>();
  const models = new Map<string, SpiceModelDecl>();
  const globals = new Set<string>(['0']);
  const jfets = new Map<string, { type: string; params: Record<string, number> }>();
  const open: Subckt[] = [];
  let inControl = false;

  for (const line of lines) {
    const t = tokens(line.text);
    const head = lower(t[0]!);
    if (inControl) {
      if (head === '.endc') inControl = false;
      continue;
    }
    if (head === '.control') {
      inControl = true;
      issues.add('skipped', '.control script blocks are never run.', line.n);
    } else if (head === '.include' || head === '.inc' || head === '.lib') {
      issues.add('skipped', `${head} is not read: other files are never opened. Paste the needed .model or .subckt text instead.`, line.n);
    } else if (head === '.end') {
      break;
    } else if (head === '.subckt') {
      const ports = t.slice(2).filter((p) => !p.includes('=') && lower(p) !== 'params:').map(nodeName);
      const def: Subckt = { ports, body: [] };
      if (t[1]) subckts.set(lower(t[1]), def);
      else issues.add('skipped', '.subckt without a name.', line.n);
      if (ports.length + 2 < t.length) issues.add('approx', 'Subcircuit parameters are not supported.', line.n);
      open.push(def);
    } else if (head === '.ends') {
      open.pop();
    } else if (head === '.model') {
      // reuse the Custom IC parser for the card itself
      const modelType = (t[2] ?? '').replace(/\(.*/, '').toUpperCase();
      const card = compileSpiceNetlist(line.text.replace(/\(/g, ' ( '), 'model_');
      const model = card.models[0];
      if (modelType === 'NJF' || isPjf(modelType)) {
        const params: Record<string, number> = {};
        for (const [, k, v] of line.text.matchAll(/([A-Za-z]+)=([^\s,()]+)/g)) params[k!.toUpperCase()] = parseSpiceNumber(v!);
        if (t[1] && !jfets.has(t[1].toUpperCase())) jfets.set(t[1].toUpperCase().replace(/\(.*/, ''), { type: modelType, params });
      } else if (!model) {
        issues.add('skipped', card.errors[0]?.message ?? 'Unreadable .model card.', line.n);
      } else if (models.has(model.name)) {
        issues.add('note', `Model ${model.name} is defined twice; the first one is used.`, line.n);
      } else {
        models.set(model.name, model);
      }
    } else if (head === '.global') {
      for (const g of t.slice(1)) globals.add(nodeName(g));
    } else if (head.startsWith('.')) {
      if (IGNORED_CARDS.test(head)) issues.add('note', `Analysis and output commands (${head}) are ignored; the circuit runs live.`, line.n);
      else issues.add('skipped', `${head} is not supported.`, line.n);
    } else {
      (open[open.length - 1]?.body ?? main).push(line);
    }
  }

  const parts: PartSpec[] = [];
  const nets = new Map<string, PinRef[]>();
  const ids = new Set<string>();
  let instances = 0;
  const njf = (name: string) => jfets.get(name.toUpperCase());
  const inductors = new Map<string, string>(); // SPICE name (lower case, with path) to part id
  const couplings: Array<{ dev: string; n: number; a: string; b: string; k: number }> = [];

  const addPart = (
    type: ComponentType,
    label: string,
    props: Record<string, PropValue>,
    pins: Array<[pinId: string, net: string]>,
  ): string => {
    if (parts.length >= IMPORT_LIMITS.maxParts) {
      throw new Error(`Too many parts; the limit is ${IMPORT_LIMITS.maxParts}.`);
    }
    let id = sanitizeId(label, 'x').slice(0, 40);
    for (let k = 2; ids.has(id); k++) id = `${sanitizeId(label, 'x').slice(0, 36)}_${k}`;
    ids.add(id);
    parts.push({ id, type, label: sanitizeText(label, LIMITS.maxLabelChars, id), props });
    for (const [pinId, net] of pins) {
      const list = nets.get(net) ?? [];
      list.push([id, pinId]);
      nets.set(net, list);
    }
    return id;
  };

  /** The B sources our own export writes, turned back into the part that made them */
  const behavioural = (label: string, out: string, expr: string, map: (node: string) => string): boolean => {
    const num = '([-+]?[\\d.]+(?:e[-+]?\\d+)?)';
    const v = 'V\\(([^()]+)\\)';
    const at = (node: string) => map(nodeName(node));

    const amp = expr.match(new RegExp(`^max\\(${num},min\\(${num},${num}\\*\\(${v}-${v}\\)\\)\\)$`, 'i'));
    if (amp && Number(amp[1]) === -Number(amp[2])) {
      addPart('opamp', label, { gain: Number(amp[3]), railV: Number(amp[2]) }, [['inp', at(amp[4]!)], ['inn', at(amp[5]!)], ['out', out]]);
      return true;
    }
    const ldo = expr.match(new RegExp(`^max\\(0,min\\(${num},${v}-${num}\\)\\)$`, 'i'));
    if (ldo) {
      addPart('ldo_reg', label, { vOut: Number(ldo[1]), vDropout: Number(ldo[3]) }, [['in', at(ldo[2]!)], ['out', out]]);
      return true;
    }
    const gate = expr.match(new RegExp(`^${num}\\*\\((.+)\\)$`, 'i'));
    if (!gate) return false;
    const vdd = Number(gate[1]);
    const inputs: string[] = [];
    const logic = gate[2]!.replace(new RegExp(`u\\(${v}-${num}\\)`, 'gi'), (whole, node: string, half: string) => {
      if (Math.abs(Number(half) - vdd / 2) > 1e-9) return whole;
      if (!inputs.includes(node)) inputs.push(node);
      return 'ab'[inputs.indexOf(node)] ?? whole;
    });
    // both inputs on one net print the same node twice
    const same = inputs.length === 1 && /a.*a/.test(logic);
    const forms: Array<[ComponentType, string, string]> = [
      ['gate_and', 'a*b', 'a*a'],
      ['gate_nand', '1-a*b', '1-a*a'],
      ['gate_or', '1-(1-a)*(1-b)', '1-(1-a)*(1-a)'],
      ['gate_nor', '(1-a)*(1-b)', '(1-a)*(1-a)'],
      ['gate_xor', 'a+b-2*a*b', 'a+a-2*a*a'],
      ['gate_not', '1-a', '1-a'],
    ];
    const type = forms.find(([, two, one]) => logic === (same ? one : two))?.[0];
    if (!type) return false;
    const pins: Array<[string, string]> = [['a', at(inputs[0]!)], ['y', out]];
    if (type !== 'gate_not') pins.push(['b', at(inputs[1] ?? inputs[0]!)]);
    addPart(type, label, { vdd }, pins);
    return true;
  };

  const element = (line: Line, map: (node: string) => string, prefix: string, depth: number, stack: string[]) => {
    const t = tokens(line.text);
    const dev = t[0]!;
    const lead = dev[0]!.toUpperCase();
    const label = `${prefix}${dev}`;
    const skip = (why: string) => issues.add('skipped', `${dev}: ${why}`, line.n);
    const approx = (why: string) => issues.add('approx', `${dev}: ${why}`, line.n);
    const net = (i: number) => map(nodeName(t[i]!));

    if (lead === 'X') {
      const args = t.slice(1).filter((a) => !a.includes('=') && lower(a) !== 'params:');
      const subName = lower(args.pop() ?? '');
      const sub = subckts.get(subName);
      if (!sub) return skip(`subcircuit "${subName}" is not defined in this netlist.`);
      if (args.length !== sub.ports.length) return skip(`"${subName}" needs ${sub.ports.length} nodes, got ${args.length}.`);
      if (depth >= MAX_DEPTH || stack.includes(subName)) return skip('subcircuits are nested too deeply or call themselves.');
      if (++instances > MAX_INSTANCES) throw new Error('Too many subcircuit instances.');
      const outer = args.map((a) => map(nodeName(a)));
      const path = `${prefix}${dev}.`;
      const inner = (node: string): string => {
        if (globals.has(node)) return node;
        const port = sub.ports.indexOf(node);
        return port >= 0 ? outer[port]! : `${lower(path)}${node}`;
      };
      for (const child of sub.body) element(child, inner, path, depth + 1, [...stack, subName]);
      return;
    }

    if (lead === 'R' || lead === 'C' || lead === 'L') {
      if (t.length < 4) return skip('too few fields.');
      const raw = t[3]!.replace(/^[rcl]=/i, '');
      let value = parseSpiceNumber(raw);
      if (!Number.isFinite(value) || value < 0 || (lead !== 'R' && value === 0)) return skip(`value "${raw}" is not supported (no expressions, no negative values).`);
      if (t.slice(4).some((x) => /^ic=/i.test(x))) approx('initial condition ignored; the part starts discharged.');
      const pins: Array<[string, string]> = [['a', net(1)], ['b', net(2)]];
      if (lead === 'R') {
        if (value < 0.01) {
          approx('raised to 10 mΩ, the smallest resistance simulated.');
          value = 0.01;
        }
        addPart('resistor', label, { resistance: value, maxPower: 100 }, pins);
      } else if (lead === 'C') {
        if (value < 1e-12) approx('raised to 1 pF, the smallest capacitance simulated.');
        addPart('capacitor', label, { capacitance: value, ratedVoltage: 1000, esr: 1e-4 }, pins);
      } else {
        inductors.set(lower(label), addPart('inductor', label, { inductance: value, iSat: 1e6, dcr: 0.005 }, pins));
      }
      return;
    }

    if (lead === 'V' || lead === 'I') {
      if (t.length < 3) return skip('too few fields.');
      const spec = t.slice(3).join(' ');
      const fn = spec.match(/\b(sin|pulse|pwl|exp|sffm|am)\b\s*\(?\s*([^()]*)\)?/i);
      const rest = (fn ? spec.replace(fn[0], ' ') : spec).replace(/\bac\b(\s+[-+.\d]\S*){0,2}/gi, ' ');
      const dcText = rest.match(/\bdc\s+(\S+)/i)?.[1] ?? tokens(rest).find((x) => lower(x) !== 'dc');
      let dc = dcText === undefined ? 0 : parseSpiceNumber(dcText);
      if (!Number.isFinite(dc)) return skip(`value "${dcText}" is not supported.`);
      if (/\bac\b/i.test(spec)) issues.add('note', 'AC small-signal values are ignored.', line.n);
      const kind = fn ? lower(fn[1]!) : '';
      const a = fn ? tokens(fn[2]!).map(parseSpiceNumber) : [];
      if (a.some((v) => !Number.isFinite(v))) return skip('waveform values must be plain numbers.');

      let wave: Record<string, PropValue> | null = null;
      if (kind === 'sin') {
        const [off = 0, amp = 0, freq = 0, ...extra] = a;
        if (freq <= 0) return skip('SIN needs a frequency.');
        if (extra.some((v) => v !== 0)) approx('SIN delay, damping and phase are ignored.');
        if (freq < 0.01) approx('frequency raised to 10 mHz.');
        wave = { waveform: 'sine', offset: off, amplitude: amp, frequency: freq };
      } else if (kind === 'pulse') {
        const [v1 = 0, v2 = 0, td = 0, tr = 0, tf = 0, pw, per] = a;
        if (per === undefined || per <= 0 || pw === undefined) {
          approx('a single PULSE without a period is imported as a constant at its pulsed value.');
          dc = v2;
        } else {
          if (td !== 0) approx('PULSE start delay is ignored.');
          if (per > 100) approx('frequency raised to 10 mHz.');
          const mid = { offset: (v1 + v2) / 2, amplitude: (v2 - v1) / 2, frequency: 1 / per };
          if (tr + tf >= 0.9 * per && Math.abs(tr - tf) < 0.05 * per) wave = { waveform: 'triangle', ...mid };
          else if (tr >= 0.9 * per) wave = { waveform: 'sawtooth', ...mid };
          else {
            const duty = (pw + (tr + tf) / 2) / per;
            if (duty < 0.02 || duty > 0.98) approx('duty cycle limited to 2…98 %.');
            if (tr > 0.05 * per || tf > 0.05 * per) approx('slow PULSE edges become instant edges.');
            wave = { waveform: 'pulse', offset: v1, amplitude: v2 - v1, frequency: 1 / per, duty };
          }
        }
      } else if (kind) {
        approx(`${kind.toUpperCase()} waveforms are not supported; a constant value is used.`);
        if (dcText === undefined) dc = (kind === 'pwl' ? a[1] : a[0]) ?? 0;
      }

      if (lead === 'V') {
        const pins: Array<[string, string]> = [['pos', net(1)], ['neg', net(2)]];
        if (wave) addPart('func_gen', label, wave, pins);
        else addPart('dc_source', label, { voltage: dc }, pins);
      } else {
        if (wave) {
          approx('time-varying current sources are not supported; only the offset current is used.');
          dc = Number(kind === 'pulse' ? a[0] : wave.offset);
        }
        // SPICE current flows from n+ through the source to n-, so it is delivered out of n-
        addPart('current_source', label, { current: dc }, [['neg', net(1)], ['pos', net(2)]]);
      }
      return;
    }

    if (lead === 'D') {
      if (t.length < 4) return skip('too few fields.');
      const model = models.get(t[3]!.toUpperCase());
      if (!model) approx(`model "${t[3]}" is not defined here; a generic silicon diode is used.`);
      const p = model?.params ?? {};
      const is = p.IS && p.IS > 0 ? p.IS : 1e-14;
      const n = p.N && p.N > 0 ? p.N : 1;
      const vf = Math.min(4, Math.max(0.15, n * VT * Math.log(0.02 / is) + 0.02 * Math.max(0, p.RS ?? 0)));
      const bv = p.BV ?? p.VZ;
      const pins: Array<[string, string]> = [['a', net(1)], ['k', net(2)]];
      issues.add('approx', 'Diode curves are matched at 20 mA; the voltage at other currents differs a little.');
      if (bv && bv > 0 && bv <= 50) addPart('zener', label, { vz: bv }, pins);
      else if (vf >= 1.5 || /led/i.test(t[3]!)) {
        // our own export names the colour in the model (amber and green drop almost the same voltage)
        const named = t[3]!.match(/^DLED_(red|green|cyan|amber|blue|white|yellow|orange|ir|uv)$/i)?.[1];
        const color = named ? lower(named) : vf < 1.6 ? 'ir' : vf < 2.0 ? 'red' : vf < 2.5 ? 'green' : vf < 3.0 ? 'cyan' : 'blue';
        addPart('led', label, { color }, pins);
      } else {
        // our own export writes the exact forward voltage into the model name (DVF70 = 0.7 V)
        const own = Number(t[3]!.match(/^DVF(\d{2,3})$/i)?.[1] ?? Number.NaN) / 100;
        addPart('diode', label, { vf: Number.isFinite(own) ? own : Math.round(vf * 1000) / 1000 }, pins);
      }
      return;
    }

    if (lead === 'Q') {
      if (t.length < 5) return skip('too few fields.');
      const at = t.length > 5 && !models.has(t[4]!.toUpperCase()) && models.has(t[5]!.toUpperCase()) ? 5 : 4;
      const model = models.get(t[at]!.toUpperCase());
      if (model && model.kind !== 'NPN' && model.kind !== 'PNP') return skip(`model "${t[at]}" is not a bipolar transistor.`);
      if (!model) approx(`model "${t[at]}" is not defined here; a generic ${/pnp/i.test(t[at]!) ? 'PNP' : 'NPN'} is used.`);
      const pnp = model ? model.kind === 'PNP' : /pnp/i.test(t[at]!);
      const beta = model?.params.BF ?? 100;
      if (beta < 5) approx('current gain raised to 5.');
      addPart(pnp ? 'pnp_bjt' : 'npn_bjt', label, { beta, maxPower: 25 }, [['c', net(1)], ['b', net(2)], ['e', net(3)]]);
      return;
    }

    if (lead === 'M') {
      if (t.length < 5) return skip('too few fields.');
      const at = t.length > 5 && !t[5]!.includes('=') && !models.has(t[4]!.toUpperCase()) ? 5 : 4;
      const model = models.get(t[at]!.toUpperCase());
      if (model && model.kind !== 'NMOS' && model.kind !== 'PMOS') return skip(`model "${t[at]}" is not a MOSFET.`);
      const pmos = model ? model.kind === 'PMOS' : /pmos|pch/i.test(t[at]!);
      const inst: Record<string, number> = {};
      for (const tok of t.slice(at + 1)) {
        const [k, v] = tok.split('=');
        const num = v === undefined ? Number.NaN : parseSpiceNumber(v);
        if (Number.isFinite(num)) inst[k!.toUpperCase()] = num;
      }
      const ratio = ((inst.W ?? 1e-4) / (inst.L || 1e-4)) * (inst.M ?? 1);
      let vth = 1.8;
      let kp = 0.25;
      let depletion = false;
      if (model) {
        const vto = model.params.VTO ?? model.params.VTH ?? 0;
        depletion = pmos ? vto > 0 : vto < 0;
        if (depletion && pmos) return skip('depletion-mode P-channel MOSFETs are not supported.');
        vth = Math.abs(vto);
        kp = (model.params.KP ?? 2e-5) * ratio;
        if (kp < 1e-4) approx('transconductance raised to the smallest simulated value (0.1 mA/V²).');
        if ((model.params.LEVEL ?? 1) !== 1) approx('only the Level 1 MOSFET equations are simulated.');
      } else approx(`model "${t[at]}" is not defined here; a generic MOSFET is used.`);
      if (at === 5 && nodeName(t[4]!) !== nodeName(t[3]!)) approx('the body terminal is ignored (treated as tied to the source).');
      const type: ComponentType = pmos ? 'pmos' : depletion ? 'nmos_depletion' : 'nmos';
      addPart(type, label, { vth, kp, maxPower: 50 }, [['d', net(1)], ['g', net(2)], ['s', net(3)]]);
      return;
    }

    if (lead === 'J') {
      if (t.length < 5) return skip('too few fields.');
      const model = njf(t[4]!);
      if (model && isPjf(model.type)) return skip('P-channel JFETs (PJF) are not supported: the simulator has no such part.');
      if (!model && (models.has(t[4]!.toUpperCase()) || /pjf/i.test(t[4]!))) return skip(`model "${t[4]}" is not an N-channel JFET.`);
      if (!model) approx(`model "${t[4]}" is not defined here; a generic N-channel JFET is used.`);
      const p = model?.params ?? {};
      const vto = Number.isFinite(p.VTO) ? p.VTO! : -2;
      const area = t[5] !== undefined && parseSpiceNumber(t[5]) > 0 ? parseSpiceNumber(t[5]) : 1;
      const beta = (p.BETA! > 0 ? p.BETA! : 1e-4) * area;
      const vp = Math.min(-0.1, vto);
      if (vp !== vto) approx('pinch-off voltage limited to -0.1 V.');
      if (Object.keys(p).some((k) => k !== 'VTO' && k !== 'BETA' && p[k] !== 0)) approx('only Vto and Beta of the JFET model are simulated.');
      const idss = Number((beta * vp * vp).toPrecision(6));
      addPart('jfet_n', label, { vp, idss, maxPower: 25 }, [['d', net(1)], ['g', net(2)], ['s', net(3)]]);
      return;
    }

    if (lead === 'K') {
      if (t.length < 4) return skip('too few fields.');
      const k = parseSpiceNumber(t[3]!);
      if (!(k > 0 && k <= 1)) return skip(`coupling "${t[3]}" is not supported.`);
      couplings.push({ dev, n: line.n, a: lower(`${prefix}${t[1]}`), b: lower(`${prefix}${t[2]}`), k });
      return;
    }

    if (lead === 'B') {
      const m = line.text.match(/^\S+\s+(\S+)\s+(\S+)\s+V=(.+)$/i);
      const made = m && nodeName(m[2]!) === '0' && behavioural(label, map(nodeName(m[1]!)), m[3]!.replace(/\s+/g, ''), map);
      if (!made) return skip('this behavioural source expression is not supported (only op-amp, regulator and logic gate forms are).');
      return;
    }

    if (lead === 'E') {
      const gain = t.length === 6 ? parseSpiceNumber(t[5]!) : Number.NaN;
      if (!Number.isFinite(gain)) return skip('only the plain form "E n+ n- nc+ nc- gain" is supported.');
      if (net(2) !== '0') return skip('a voltage-controlled source is only supported with its negative output on node 0.');
      if (Math.abs(gain) < 10) return skip('gains below 10 are not supported.');
      const swap = gain < 0;
      const ideal = Math.abs(gain) >= 1000;
      approx(`simulated as an op-amp with output limited to ±${ideal ? 15 : 1000} V.`);
      addPart('opamp', label, { gain: Math.abs(gain), railV: ideal ? 15 : 1000 }, [
        ['inp', net(swap ? 4 : 3)],
        ['inn', net(swap ? 3 : 4)],
        ['out', net(1)],
      ]);
      return;
    }

    skip(`"${lead}" elements are not supported.`);
  };

  /** K cards: the coupled inductors become one transformer part (two windings, or three with a centre tap) */
  function joinCoupled() {
    const groups: Array<{ coils: Set<string>; cards: typeof couplings }> = [];
    for (const c of couplings) {
      const a = inductors.get(c.a);
      const b = inductors.get(c.b);
      if (!a || !b || a === b) {
        issues.add('skipped', `${c.dev}: needs two different inductors from this netlist.`, c.n);
        continue;
      }
      const hit = groups.filter((g) => g.coils.has(a) || g.coils.has(b));
      const merged = { coils: new Set([a, b, ...hit.flatMap((g) => [...g.coils])]), cards: [c, ...hit.flatMap((g) => g.cards)] };
      for (const g of hit) groups.splice(groups.indexOf(g), 1);
      groups.push(merged);
    }
    const netOf = (id: string, pin: string) => [...nets].find(([, pins]) => pins.some((p) => p[0] === id && p[1] === pin))![0];
    for (const g of groups) {
      const coils = parts.filter((p) => g.coils.has(p.id)).map((p) => ({ id: p.id, label: p.label, h: Number(p.props!.inductance), a: netOf(p.id, 'a'), b: netOf(p.id, 'b') }));
      const fail = () => issues.add('skipped', `${g.cards[0]!.dev}: this arrangement of coupled windings is not supported; the inductors are left uncoupled.`, g.cards[0]!.n);
      const [p, s, s2] = coils;
      const k = g.cards[0]!.k;
      let type: ComponentType = 'transformer';
      let secondary = s!.h;
      let pins: Array<[string, string]> = [['p1', p!.a], ['p2', p!.b], ['s1', s!.a], ['s2', s!.b]];
      if (coils.length === 3) {
        if (s!.b !== s2!.a || Math.abs(s!.h - s2!.h) > 1e-9 * s!.h) { fail(); continue; }
        type = 'transformer_ct';
        secondary = 4 * s!.h; // each half has half the turns
        pins = [['p1', p!.a], ['p2', p!.b], ['s1', s!.a], ['ct', s!.b], ['s2', s2!.b]];
      } else if (coils.length !== 2) { fail(); continue; }
      if (g.cards.some((c) => c.k !== k)) issues.add('approx', 'Windings with different couplings use the first coupling value.', g.cards[0]!.n);
      for (const c of coils) {
        parts.splice(parts.findIndex((x) => x.id === c.id), 1);
        for (const [key, list] of nets) {
          const kept = list.filter((pin) => pin[0] !== c.id);
          if (kept.length) nets.set(key, kept);
          else nets.delete(key);
        }
      }
      const turnsRatio = Number(Math.sqrt(secondary / p!.h).toPrecision(9));
      addPart(type, p!.label.replace(/_1$/, ''), { primaryInductance: p!.h, turnsRatio, couplingK: Math.min(k, 0.9999) }, pins);
    }
  }

  let top = main;
  let topMap = (node: string) => node;
  const only = subckts.entries().next().value;
  if (top.length === 0 && only) {
    issues.add('note', `The netlist only defines a subcircuit; the contents of "${only[0]}" were imported.`);
    top = only[1].body;
    topMap = (node) => node;
  }
  for (const line of top) element(line, topMap, '', 0, []);
  joinCoupled();

  if (parts.length === 0) issues.add('note', 'No supported parts were found.');
  else if (!nets.has('0')) issues.add('note', 'No ground (node 0) in this netlist; add a GND part before trusting voltages.');

  const designNets: DesignNet[] = [...nets].map(([key, pins]) => ({ pins, ground: key === '0' }));
  const probes = ['in', 'out']
    .map((label) => ({ label, pin: nets.get(label)?.[0] }))
    .filter((p): p is { label: string; pin: PinRef } => p.pin !== undefined);
  const document = buildDocument(title, parts, designNets, probes);
  // some cards (K) are resolved after the last line, so put the report back in file order
  return { document, issues: [...issues.list()].sort((x, y) => (x.line ?? 0) - (y.line ?? 0)), partCount: parts.length };
}
