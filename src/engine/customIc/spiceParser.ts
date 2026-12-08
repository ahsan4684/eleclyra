import type { PlacedComponent, PropValue } from '../types.ts';

export interface SpiceModelDecl {
  name: string;
  kind: 'D' | 'NPN' | 'PNP' | 'NMOS' | 'PMOS';
  params: Record<string, number>;
}

export interface SpiceSubcktInstance {
  name: string;
  components: PlacedComponent[];
  /** For each synthetic component, maps pinId -> topological net name (or '0' for GND) */
  componentPinNets: Record<string, Record<string, string>>;
  ports: string[];
  models: SpiceModelDecl[];
  errors: Array<{ line: number; message: string }>;
}

export interface SpiceParsedSummary {
  name: string;
  ports: string[];
  models: SpiceModelDecl[];
  elementCount: number;
  errors: Array<{ line: number; message: string }>;
}

const SPICE_SUFFIXES: Array<[string, number]> = [
  ['meg', 1e6],
  ['t', 1e12],
  ['g', 1e9],
  ['k', 1e3],
  ['m', 1e-3],
  ['u', 1e-6],
  ['µ', 1e-6],
  ['n', 1e-9],
  ['p', 1e-12],
  ['f', 1e-15],
];

/** Parses SPICE engineering values like 4.7k, 100nF, 1.5MEG, 2.5e-12 */
export function parseSpiceNumber(raw: string): number {
  const s = raw.trim().toLowerCase();
  const m = s.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(.*)$/);
  if (!m) return Number.NaN;
  const num = Number.parseFloat(m[1]!);
  if (!Number.isFinite(num)) return Number.NaN;
  const tail = m[2] ?? '';
  if (!tail) return num;
  for (const [suf, mul] of SPICE_SUFFIXES) {
    if (tail.startsWith(suf)) {
      return num * mul;
    }
  }
  return num;
}

function preprocessSpiceLines(source: string): Array<{ lineNum: number; text: string }> {
  const rawLines = source.split(/\r?\n/);
  const joined: Array<{ lineNum: number; text: string }> = [];

  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i]!;
    // Strip inline semicolon comment
    const semiIdx = line.indexOf(';');
    if (semiIdx >= 0) line = line.slice(0, semiIdx);
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('*')) continue;

    if (trimmed.startsWith('+') && joined.length > 0) {
      joined[joined.length - 1]!.text += ' ' + trimmed.slice(1).trim();
    } else {
      joined.push({ lineNum: i + 1, text: trimmed });
    }
  }
  return joined;
}

function parseParamsList(tokens: string[]): Record<string, number> {
  const params: Record<string, number> = {};
  const joined = tokens.join(' ').replace(/[(),]/g, ' ');
  const parts = joined.trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const tok = parts[i]!;
    const eq = tok.indexOf('=');
    if (eq > 0) {
      const k = tok.slice(0, eq).toUpperCase();
      const vStr = tok.slice(eq + 1) || (parts[++i] ?? '');
      const v = parseSpiceNumber(vStr);
      if (Number.isFinite(v)) params[k] = v;
    }
  }
  return params;
}

/**
 * Compiles pasted SPICE `.model` or `.subckt` text into concrete MNA-compatible primitives
 * and topological net bindings.
 */
export function compileSpiceNetlist(
  source: string,
  instancePrefix = 'sp_',
): SpiceSubcktInstance {
  const lines = preprocessSpiceLines(source);
  const models = new Map<string, SpiceModelDecl>();
  const errors: Array<{ line: number; message: string }> = [];
  const components: PlacedComponent[] = [];
  const componentPinNets: Record<string, Record<string, string>> = {};

  let subcktPorts: string[] = [];
  let inSubckt = false;
  let seenElements = 0;

  // First pass: collect `.model` cards (allowing forward references)
  for (const { lineNum, text } of lines) {
    if (text.toLowerCase().startsWith('.model')) {
      const norm = text.replace(/\(/g, ' ( ').replace(/\)/g, ' ) ');
      const toks = norm.split(/\s+/).filter(Boolean);
      if (toks.length < 3) {
        errors.push({ line: lineNum, message: 'Invalid .model syntax; expected .model NAME TYPE(...)' });
        continue;
      }
      const mName = toks[1]!.toUpperCase();
      const rawType = toks[2]!.replace(/\(.*/, '').toUpperCase();
      const kind: SpiceModelDecl['kind'] | null =
        rawType === 'D' || rawType === 'DIODE'
          ? 'D'
          : rawType === 'NPN' || rawType === 'PNP' || rawType === 'NMOS' || rawType === 'PMOS'
            ? rawType
            : null;
      if (!kind) {
        errors.push({ line: lineNum, message: `Unsupported .model type '${rawType}'` });
        continue;
      }
      models.set(mName, {
        name: mName,
        kind,
        params: parseParamsList(toks.slice(2)),
      });
    }
  }

  for (const { lineNum, text } of lines) {
    const lower = text.toLowerCase();
    if (lower.startsWith('.subckt')) {
      const toks = text.split(/\s+/).filter(Boolean);
      if (toks.length < 3) {
        errors.push({ line: lineNum, message: 'Expected .subckt NAME PORT1 PORT2 ...' });
        continue;
      }
      subcktPorts = toks.slice(2);
      inSubckt = true;
      continue;
    }
    if (lower.startsWith('.ends')) {
      inSubckt = false;
      continue;
    }
    if (lower.startsWith('.model') || lower.startsWith('.end') || lower.startsWith('.param') || lower.startsWith('.tran') || lower.startsWith('.op')) {
      continue;
    }

    const toks = text.split(/\s+/).filter(Boolean);
    const dev = toks[0]!;
    const lead = dev[0]!.toUpperCase();
    const cid = `${instancePrefix}${dev}_${seenElements}`;
    seenElements++;

    const addComp = (
      type: PlacedComponent['type'],
      props: Record<string, PropValue>,
      pinNets: Record<string, string>,
    ) => {
      components.push({
        id: cid,
        type,
        label: dev,
        x: 0,
        y: 0,
        rotation: 0,
        props,
      });
      componentPinNets[cid] = pinNets;
    };

    if (lead === 'R' && toks.length >= 4) {
      const val = parseSpiceNumber(toks[3]!);
      if (!Number.isFinite(val)) {
        errors.push({ line: lineNum, message: `Invalid resistance '${toks[3]}'` });
        continue;
      }
      addComp('resistor', { resistance: val }, { a: toks[1]!, b: toks[2]! });
    } else if (lead === 'C' && toks.length >= 4) {
      const val = parseSpiceNumber(toks[3]!);
      if (!Number.isFinite(val)) {
        errors.push({ line: lineNum, message: `Invalid capacitance '${toks[3]}'` });
        continue;
      }
      addComp('capacitor', { capacitance: val }, { a: toks[1]!, b: toks[2]! });
    } else if (lead === 'L' && toks.length >= 4) {
      const val = parseSpiceNumber(toks[3]!);
      if (!Number.isFinite(val)) {
        errors.push({ line: lineNum, message: `Invalid inductance '${toks[3]}'` });
        continue;
      }
      addComp('inductor', { inductance: val }, { a: toks[1]!, b: toks[2]! });
    } else if (lead === 'V' && toks.length >= 4) {
      const vTok = toks[3]!.toUpperCase() === 'DC' && toks[4] ? toks[4] : toks[3]!;
      const val = parseSpiceNumber(vTok);
      if (!Number.isFinite(val)) {
        errors.push({ line: lineNum, message: `Invalid voltage source '${vTok}'` });
        continue;
      }
      addComp('dc_source', { voltage: val }, { pos: toks[1]!, neg: toks[2]! });
    } else if (lead === 'E' && toks.length >= 6) {
      // VCVS: E1 nOutP nOutN nCtrlP nCtrlN gain
      const gain = parseSpiceNumber(toks[5]!);
      if (!Number.isFinite(gain)) {
        errors.push({ line: lineNum, message: `Invalid VCVS gain '${toks[5]}'` });
        continue;
      }
      addComp('opamp', { gain: Math.max(10, gain), railV: 15 }, { inp: toks[3]!, inn: toks[4]!, out: toks[1]! });
    } else if (lead === 'D' && toks.length >= 4) {
      const model = models.get(toks[3]!.toUpperCase());
      const bv = model?.params.BV ?? model?.params.VZ;
      if (bv && bv > 0 && bv < 80) {
        addComp('zener', { vz: bv }, { a: toks[1]!, k: toks[2]! });
      } else {
        const vf = model?.params.VJ ?? (model?.params.N && model.params.N > 2 ? 1.9 : 0.7);
        addComp('diode', { vf }, { a: toks[1]!, k: toks[2]! });
      }
    } else if (lead === 'Q' && toks.length >= 5) {
      const model = models.get(toks[4]!.toUpperCase());
      const isPnp = model?.kind === 'PNP';
      const beta = model?.params.BF ?? 150;
      addComp(isPnp ? 'pnp_bjt' : 'npn_bjt', { beta }, { c: toks[1]!, b: toks[2]!, e: toks[3]! });
    } else if (lead === 'M' && toks.length >= 5) {
      // MOSFET M1 nd ng ns [nb] modelName [W=... L=...]
      const maybeModelTok = toks.length >= 6 && models.has(toks[5]!.toUpperCase())
        ? 5
        : models.has(toks[4]!.toUpperCase())
          ? 4
          : toks.length >= 6 && !toks[5]!.includes('=')
            ? 5
            : 4;
      const modelName = toks[maybeModelTok]!.toUpperCase();
      const model = models.get(modelName);
      const instParams = parseParamsList(toks.slice(maybeModelTok + 1));
      const isPmos = model?.kind === 'PMOS' || modelName.includes('PMOS') || modelName.includes('P');
      const vth = Math.abs(model?.params.VTO ?? model?.params.VTH ?? 1.8);
      const baseKp = model?.params.KP ?? 0.25;
      const wRatio = instParams.W && instParams.L && instParams.L > 0 ? instParams.W / instParams.L : 1;
      addComp(
        isPmos ? 'pmos' : 'nmos',
        { vth, kp: Math.max(1e-4, baseKp * wRatio) },
        { d: toks[1]!, g: toks[2]!, s: toks[3]! },
      );
    } else {
      errors.push({ line: lineNum, message: `Unsupported SPICE element '${text}'` });
    }
  }

  // Standalone `.model` card without an element instance: synthesize a single matched semiconductor component
  if (components.length === 0 && !inSubckt && models.size > 0 && errors.length === 0) {
    const firstModel = models.values().next().value!;
    if (firstModel.kind === 'D') {
      subcktPorts = ['A', 'K'];
      const bv = firstModel.params.BV ?? firstModel.params.VZ;
      components.push({
        id: `${instancePrefix}${firstModel.name}`,
        type: bv && bv > 0 && bv < 80 ? 'zener' : 'diode',
        label: firstModel.name,
        x: 0,
        y: 0,
        rotation: 0,
        props: bv && bv > 0 && bv < 80 ? { vz: bv } : { vf: firstModel.params.VJ ?? 0.7 },
      });
      componentPinNets[`${instancePrefix}${firstModel.name}`] = { a: 'A', k: 'K' };
    } else if (firstModel.kind === 'NPN' || firstModel.kind === 'PNP') {
      subcktPorts = ['C', 'B', 'E'];
      components.push({
        id: `${instancePrefix}${firstModel.name}`,
        type: firstModel.kind === 'PNP' ? 'pnp_bjt' : 'npn_bjt',
        label: firstModel.name,
        x: 0,
        y: 0,
        rotation: 0,
        props: { beta: firstModel.params.BF ?? 150 },
      });
      componentPinNets[`${instancePrefix}${firstModel.name}`] = { c: 'C', b: 'B', e: 'E' };
    } else {
      subcktPorts = ['D', 'G', 'S'];
      components.push({
        id: `${instancePrefix}${firstModel.name}`,
        type: firstModel.kind === 'PMOS' ? 'pmos' : 'nmos',
        label: firstModel.name,
        x: 0,
        y: 0,
        rotation: 0,
        props: {
          vth: Math.abs(firstModel.params.VTO ?? firstModel.params.VTH ?? 1.8),
          kp: Math.max(1e-4, firstModel.params.KP ?? 0.25),
        },
      });
      componentPinNets[`${instancePrefix}${firstModel.name}`] = { d: 'D', g: 'G', s: 'S' };
    }
  }

  return {
    name: models.values().next().value?.name ?? 'SPICE_IC',
    ports: subcktPorts,
    models: Array.from(models.values()),
    componentPinNets,
    components,
    errors,
  };
}

/** Lightweight metadata inspector for UI live preview of `.model` / `.subckt` cards */
export function inspectSpiceSource(source: string): SpiceParsedSummary {
  const lines = preprocessSpiceLines(source);
  const compiled = compileSpiceNetlist(source, 'prev_');
  const subcktLine = lines.find((l) => l.text.toLowerCase().startsWith('.subckt'));
  const subName = subcktLine ? subcktLine.text.split(/\s+/)[1] ?? compiled.name : compiled.name;
  const models: SpiceModelDecl[] = [];
  for (const { text } of lines) {
    if (text.toLowerCase().startsWith('.model')) {
      const toks = text.replace(/\(/g, ' ( ').replace(/\)/g, ' ) ').split(/\s+/).filter(Boolean);
      const rawType = (toks[2] ?? '').replace(/\(.*/, '').toUpperCase();
      if (rawType === 'D' || rawType === 'DIODE' || rawType === 'NPN' || rawType === 'PNP' || rawType === 'NMOS' || rawType === 'PMOS') {
        models.push({
          name: (toks[1] ?? 'M1').toUpperCase(),
          kind: rawType === 'DIODE' ? 'D' : rawType,
          params: parseParamsList(toks.slice(2)),
        });
      }
    }
  }
  return {
    name: subName,
    ports: compiled.ports,
    models,
    elementCount: compiled.components.length,
    errors: compiled.errors,
  };
}
