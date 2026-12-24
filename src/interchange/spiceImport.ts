/**
 * SPICE netlist import: R, C, L, V, I, D, Q, M, E (partial), X with .subckt and .model cards. The text is untrusted;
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
      const card = compileSpiceNetlist(line.text.replace(/\(/g, ' ( '), 'model_');
      const model = card.models[0];
      if (!model) {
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

  const addPart = (
    type: ComponentType,
    label: string,
    props: Record<string, PropValue>,
    pins: Array<[pinId: string, net: string]>,
  ) => {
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
        addPart('inductor', label, { inductance: value, iSat: 1e6, dcr: 0.005 }, pins);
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
        const color = vf < 1.6 ? 'ir' : vf < 2.0 ? 'red' : vf < 2.5 ? 'green' : vf < 3.0 ? 'cyan' : 'blue';
        addPart('led', label, { color }, pins);
      } else addPart('diode', label, { vf: Math.round(vf * 1000) / 1000 }, pins);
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

  let top = main;
  let topMap = (node: string) => node;
  const only = subckts.entries().next().value;
  if (top.length === 0 && only) {
    issues.add('note', `The netlist only defines a subcircuit; the contents of "${only[0]}" were imported.`);
    top = only[1].body;
    topMap = (node) => node;
  }
  for (const line of top) element(line, topMap, '', 0, []);

  if (parts.length === 0) issues.add('note', 'No supported parts were found.');
  else if (!nets.has('0')) issues.add('note', 'No ground (node 0) in this netlist; add a GND part before trusting voltages.');

  const designNets: DesignNet[] = [...nets].map(([key, pins]) => ({ pins, ground: key === '0' }));
  const probes = ['in', 'out']
    .map((label) => ({ label, pin: nets.get(label)?.[0] }))
    .filter((p): p is { label: string; pin: PinRef } => p.pin !== undefined);
  const document = buildDocument(title, parts, designNets, probes);
  return { document, issues: issues.list(), partCount: parts.length };
}
