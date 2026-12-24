import { routeNets, stackComponents, type NetSpec } from '../engine/autoWire.ts';
import { BUILTIN_DEVICE_DEFS } from '../engine/builtinDevices.ts';
import { COMPONENT_CATALOG, getComponentDef } from '../engine/catalog.ts';
import { compileVerilog } from '../engine/fpga/verilog.ts';
import { componentTypeToArchId, createVirtualMcu, isMcuComponentType } from '../engine/mcu/registry.ts';
import { compileNetlist } from '../engine/netlist.ts';
import { parseSi } from '../engine/sources/waveforms.ts';
import { compilePython } from '../python/compile.ts';
import type { CircuitDocument, ComponentType, PlacedComponent, PropValue } from '../engine/types.ts';
import { LIMITS } from '../security/limits.ts';
import { parseJsonSafe } from '../security/safeJson.ts';
import { parseCircuitFile } from '../types/circuit.ts';

/**
 * What the AI sends back. The circuit is described by parts and nets (which pins are joined), never by coordinates:
 * the app places the parts and routes the wires itself, so every net really joins exactly the pins it lists.
 */
export interface AiPart {
  id: string;
  /** A named device from the part reference (e.g. `esp32_devkit`, `w25q64`) ... */
  device?: string;
  /** ... or a basic part type (e.g. `resistor`, `led`) */
  type?: string;
  label?: string;
  props?: Record<string, PropValue>;
}
export interface AiNet {
  name?: string;
  pins: Array<[string, string]>;
}
export interface AiCircuitSpec {
  name?: string;
  parts: AiPart[];
  nets: AiNet[];
}
export interface AiCodeEdit {
  /** Id of the microcontroller or FPGA part the code is for */
  target: string;
  language: 'c' | 'asm' | 'verilog' | 'python';
  source: string;
}
export interface AiReply {
  explanation: string;
  circuit?: AiCircuitSpec;
  code?: AiCodeEdit[];
}

const MAX_PARTS = 150;
const MAX_NETS = 300;
const MAX_NET_PINS = 120;
const ID = /^[A-Za-z][A-Za-z0-9_]{0,30}$/;
const PIN = /^[A-Za-z0-9_]{1,32}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Pulls the JSON object out of a reply that may have prose or a ``` fence around it */
export function extractJsonText(text: string): string | null {
  // Every fenced block in order, so a code sample before the JSON does not hide it
  for (const fence of text.matchAll(/```([\w+-]*)[^\S\n]*\n([\s\S]*?)```/g)) {
    const body = fence[2]!.trim();
    if (/^(json|eleclyra)?$/i.test(fence[1]!) && body.startsWith('{')) return body;
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return start >= 0 && end > start ? text.slice(start, end + 1) : null;
}

export function parseAiReply(text: string): { reply: AiReply } | { error: string } {
  if (text.length > 2_000_000) return { error: 'The reply is too large.' };
  const jsonText = extractJsonText(text);
  if (!jsonText) return { error: 'The reply has no JSON object in it. Ask the AI to answer in the Eleclyra JSON format.' };
  let raw: unknown;
  try {
    raw = parseJsonSafe(jsonText, { label: 'AI reply' });
  } catch (e) {
    return { error: `The reply is not valid JSON: ${e instanceof Error ? e.message : 'parse error'}` };
  }
  if (!isRecord(raw)) return { error: 'The reply must be a JSON object.' };

  const reply: AiReply = { explanation: typeof raw.explanation === 'string' ? raw.explanation.slice(0, 4000) : '' };

  if (raw.circuit !== undefined && raw.circuit !== null) {
    const c = raw.circuit;
    if (!isRecord(c) || !Array.isArray(c.parts) || !Array.isArray(c.nets)) {
      return { error: '"circuit" needs a "parts" list and a "nets" list.' };
    }
    if (c.parts.length > MAX_PARTS) return { error: `A circuit can have at most ${MAX_PARTS} parts.` };
    if (c.nets.length > MAX_NETS) return { error: `A circuit can have at most ${MAX_NETS} nets.` };
    const parts: AiPart[] = [];
    for (const p of c.parts) {
      if (!isRecord(p) || typeof p.id !== 'string') return { error: 'Every part needs a text "id".' };
      const part: AiPart = { id: p.id };
      if (typeof p.device === 'string') part.device = p.device;
      if (typeof p.type === 'string') part.type = p.type;
      if (typeof p.label === 'string') part.label = p.label.slice(0, LIMITS.maxLabelChars);
      if (isRecord(p.props)) {
        const props: Record<string, PropValue> = {};
        for (const [k, v] of Object.entries(p.props)) {
          if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k) || k === '__proto__') continue;
          if (typeof v === 'number' && Number.isFinite(v)) props[k] = v;
          else if (typeof v === 'boolean') props[k] = v;
          else if (typeof v === 'string' && v.length <= LIMITS.maxSourceChars) props[k] = v;
        }
        part.props = props;
      }
      parts.push(part);
    }
    const nets: AiNet[] = [];
    for (const n of c.nets) {
      if (!isRecord(n) || !Array.isArray(n.pins) || n.pins.length > MAX_NET_PINS) {
        return { error: 'Every net needs a "pins" list of [part, pin] pairs.' };
      }
      const pins: Array<[string, string]> = [];
      for (const pr of n.pins) {
        if (!Array.isArray(pr) || pr.length !== 2 || typeof pr[0] !== 'string' || typeof pr[1] !== 'string' || !PIN.test(pr[1])) {
          return { error: 'A net pin must look like ["u1", "d13"].' };
        }
        pins.push([pr[0], pr[1]]);
      }
      nets.push({ ...(typeof n.name === 'string' ? { name: n.name.slice(0, 40) } : {}), pins });
    }
    reply.circuit = { ...(typeof c.name === 'string' ? { name: c.name.slice(0, 80) } : {}), parts, nets };
  }

  if (Array.isArray(raw.code)) {
    const code: AiCodeEdit[] = [];
    for (const e of raw.code.slice(0, 20)) {
      if (!isRecord(e) || typeof e.target !== 'string' || typeof e.source !== 'string') {
        return { error: 'Every code entry needs a "target" part id and a "source" text.' };
      }
      if (e.source.length > LIMITS.maxSourceChars) return { error: 'The code is too long.' };
      const named = typeof e.language === 'string' ? e.language.toLowerCase() : '';
      const language = named === 'asm' || named === 'verilog' ? named : named === 'python' || named === 'micropython' ? 'python' : 'c';
      code.push({ target: e.target, language, source: e.source });
    }
    reply.code = code;
  }

  if (!reply.circuit && !reply.code) return { error: 'The reply has neither a "circuit" nor "code".' };
  return { reply };
}

export interface BuildResult {
  document?: CircuitDocument;
  errors: string[];
  warnings: string[];
}

/** What a microcontroller is flashed with for an edit: MicroPython is translated into a sketch first */
export function mcuProgram(comp: PlacedComponent, edit: AiCodeEdit): { code: string; mode: 'c' | 'asm' } | { errors: Array<{ line: number; message: string }> } {
  if (edit.language !== 'python' || !isMcuComponentType(comp.type)) return { code: edit.source, mode: edit.language === 'asm' ? 'asm' : 'c' };
  const py = compilePython(edit.source, componentTypeToArchId(comp.type, comp.props));
  return py.ok ? { code: py.code, mode: 'c' } : { errors: py.errors };
}

/** Compiles an AI program exactly as loading it would, and returns readable problems (empty when it is fine) */
export function validateAiCode(comp: PlacedComponent, edit: AiCodeEdit): string[] {
  let problems: Array<{ line: number; message: string }>;
  if (comp.type === 'fpga') {
    if (edit.language === 'python') return [`Code for ${comp.id}: an FPGA runs Verilog, not MicroPython.`];
    problems = compileVerilog(edit.source).errors;
  } else if (isMcuComponentType(comp.type)) {
    if (edit.language === 'verilog') return [`Code for ${comp.id}: a microcontroller cannot run Verilog.`];
    const clockHz = Number(comp.props.clockHz ?? 1_000_000);
    const program = mcuProgram(comp, edit);
    if ('errors' in program) {
      problems = program.errors;
    } else {
      const result = createVirtualMcu(comp.type, clockHz, comp.props).loadSource(program.code, program.mode, clockHz);
      problems = result.ok ? [] : result.errors;
    }
  } else {
    return [`Code is for "${comp.id}", which is not a microcontroller or FPGA.`];
  }
  return problems.slice(0, 5).map((p) => `Code for ${comp.id}, line ${p.line}: ${p.message}`);
}

/** Fits an AI setting to the type of the part's default ("4.7k" for a number); undefined when it cannot */
function fitProp(value: PropValue, fallback: PropValue | undefined): PropValue | undefined {
  if (typeof fallback === 'number' && typeof value !== 'number') {
    if (typeof value !== 'string') return undefined;
    const text = value.trim();
    // "1M" is mega to most people but milli in SPICE: refuse to guess
    const n = text === '' || /\dM$/.test(text) ? NaN : Number.isFinite(Number(text)) ? Number(text) : parseSi(text);
    return Number.isFinite(n) ? n : undefined;
  }
  if (typeof fallback === 'boolean' && typeof value !== 'boolean') {
    return value === 'true' ? true : value === 'false' ? false : undefined;
  }
  return typeof fallback === 'string' ? String(value) : value;
}

/** Turns the AI's parts-and-nets description into a document with placed parts and routed wires */
export function buildDocumentFromSpec(spec: AiCircuitSpec, code: AiCodeEdit[] = []): BuildResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const components: PlacedComponent[] = [];
  const seen = new Set<string>();

  for (const part of spec.parts) {
    if (!ID.test(part.id)) {
      errors.push(`Part id "${part.id}" is not allowed (letters, digits and _ only, starting with a letter).`);
      continue;
    }
    if (seen.has(part.id)) {
      errors.push(`Part id "${part.id}" is used twice.`);
      continue;
    }
    seen.add(part.id);
    let type: ComponentType;
    let props: Record<string, PropValue>;
    let shortName: string;
    let known: Set<string>;
    if (part.device) {
      const def = Object.hasOwn(BUILTIN_DEVICE_DEFS, part.device) ? BUILTIN_DEVICE_DEFS[part.device] : undefined;
      if (!def) {
        errors.push(`Part ${part.id}: there is no device "${part.device}".`);
        continue;
      }
      type = def.type;
      props = { ...def.defaultProps };
      shortName = def.shortName;
      known = new Set([...Object.keys(def.defaultProps), ...def.propSchemas.map((s) => s.key)]);
    } else if (part.type && Object.hasOwn(COMPONENT_CATALOG, part.type) && part.type !== 'custom_ic') {
      const def = COMPONENT_CATALOG[part.type as ComponentType];
      type = part.type as ComponentType;
      props = { ...def.defaultProps };
      shortName = def.shortName;
      known = new Set([...Object.keys(def.defaultProps), ...def.propSchemas.map((s) => s.key)]);
    } else {
      errors.push(`Part ${part.id}: give a known "device" or "type" (got "${part.device ?? part.type ?? ''}").`);
      continue;
    }
    for (const [k, v] of Object.entries(part.props ?? {})) {
      if (known.has(k)) {
        const fitted = fitProp(v, props[k]);
        if (fitted === undefined) errors.push(`Part ${part.id}: "${k}" must be a ${typeof props[k] === 'number' ? 'plain number' : 'true or false'}, not "${String(v).slice(0, 40)}".`);
        else props[k] = fitted;
      } else warnings.push(`Part ${part.id}: "${k}" is not a setting of this part and was ignored.`);
    }
    components.push({ id: part.id, type, label: part.label ?? shortName, x: 0, y: 0, rotation: 0, props });
  }

  const byId = new Map(components.map((c) => [c.id, c]));
  for (const edit of code) {
    const comp = byId.get(edit.target);
    if (!comp) {
      errors.push(`Code is for "${edit.target}", which is not a part of the circuit.`);
      continue;
    }
    const problems = validateAiCode(comp, edit);
    if (problems.length > 0) {
      errors.push(...problems);
    } else if (comp.type === 'fpga') {
      comp.props.verilog = edit.source;
    } else {
      const program = mcuProgram(comp, edit);
      if ('errors' in program) continue; // already reported by validateAiCode
      comp.props.code = program.code;
      comp.props.mode = program.mode;
      // the editor shows the Python source while the flashed sketch is still the one made from it
      if (edit.language === 'python') comp.props.python = edit.source;
    }
  }

  // every pin may sit in one net only: two nets on the same pin would be wired together at that point
  const owner = new Map<string, number>();
  const nets: NetSpec[] = [];
  spec.nets.forEach((n, i) => {
    const pins: Array<readonly [string, string]> = [];
    for (const [cid, pid] of n.pins) {
      const comp = byId.get(cid);
      if (!comp) {
        errors.push(`Net ${n.name ?? i + 1}: there is no part "${cid}".`);
        continue;
      }
      if (!getComponentDef(comp).pins.some((p) => p.id === pid)) {
        errors.push(`Net ${n.name ?? i + 1}: part ${cid} has no pin "${pid}".`);
        continue;
      }
      const key = `${cid}:${pid}`;
      if (owner.has(key)) {
        errors.push(`Pin ${cid}.${pid} is in two nets (${n.name ?? i + 1} and net ${owner.get(key)! + 1}); put it in one net.`);
        continue;
      }
      owner.set(key, i);
      pins.push([cid, pid]);
    }
    if (pins.length >= 2) nets.push({ name: n.name ?? `n${i + 1}`, pins });
    else if (n.pins.length > 0) warnings.push(`Net ${n.name ?? i + 1} joins fewer than two pins and was skipped.`);
  });
  if (errors.length > 0) return { errors, warnings };
  if (components.length === 0) return { errors: ['The circuit has no parts.'], warnings };

  let wires;
  try {
    stackComponents(components, 400, 60, 120, undefined, nets.length);
    wires = routeNets(components, nets);
  } catch (e) {
    return { errors: [`Could not route the wires: ${e instanceof Error ? e.message : 'unknown error'}`], warnings };
  }

  // the hardened importer has the final say on what ends up in the document
  let document: CircuitDocument;
  try {
    document = parseCircuitFile(JSON.stringify({ components, wires })).document;
  } catch (e) {
    return { errors: [`The circuit was rejected: ${e instanceof Error ? e.message : 'invalid'}`], warnings };
  }
  document = { ...document, name: spec.name?.trim() || 'AI circuit' };

  const net = compileNetlist(document.components, document.wires, document.customIcs);
  for (const d of net.diagnostics) {
    if (d.severity === 'error') warnings.push(`Netlist: ${d.message}`);
  }
  return { document, errors, warnings };
}

/** The current circuit as parts and nets, so the AI can change what is already there */
export function documentToSpec(doc: CircuitDocument): { spec: AiCircuitSpec; code: AiCodeEdit[] } {
  const parts: AiPart[] = [];
  const code: AiCodeEdit[] = [];
  const BIG = new Set(['code', 'verilog', 'firmwareData', 'firmwareFormat', 'firmwareName', 'script', 'portMapJson', 'python']);
  for (const c of doc.components) {
    const deviceId = typeof c.props.deviceId === 'string' ? c.props.deviceId : undefined;
    const base = deviceId && Object.hasOwn(BUILTIN_DEVICE_DEFS, deviceId) ? BUILTIN_DEVICE_DEFS[deviceId]!.defaultProps : COMPONENT_CATALOG[c.type]?.defaultProps ?? {};
    const props: Record<string, PropValue> = {};
    for (const [k, v] of Object.entries(c.props)) {
      if (BIG.has(k) || k === 'deviceId') continue;
      if (base[k] !== v) props[k] = v;
    }
    parts.push({
      id: c.id,
      ...(deviceId ? { device: deviceId } : { type: c.type }),
      label: c.label,
      ...(Object.keys(props).length > 0 ? { props } : {}),
    });
    if (c.type === 'fpga' && typeof c.props.verilog === 'string') code.push({ target: c.id, language: 'verilog', source: c.props.verilog });
    else if (isMcuComponentType(c.type) && typeof c.props.code === 'string') {
      const py = typeof c.props.python === 'string' ? c.props.python : '';
      const fromPython = py !== '' && compilePython(py, componentTypeToArchId(c.type, c.props)).code === c.props.code;
      code.push(fromPython ? { target: c.id, language: 'python', source: py } : { target: c.id, language: c.props.mode === 'asm' ? 'asm' : 'c', source: c.props.code });
    }
  }
  const net = compileNetlist(doc.components, doc.wires, doc.customIcs);
  const nets: AiNet[] = [];
  net.nodePins.forEach((pins, node) => {
    if (node === 0 && pins.length === 0) return;
    const list = pins
      .map((k): [string, string] | null => {
        const i = k.indexOf(':');
        return i > 0 ? [k.slice(0, i), k.slice(i + 1)] : null;
      })
      .filter((p): p is [string, string] => p !== null && doc.components.some((c) => c.id === p[0]));
    if (list.length >= 2) nets.push({ name: node === 0 ? 'gnd' : `n${node}`, pins: list });
  });
  return { spec: { name: doc.name, parts, nets }, code };
}
