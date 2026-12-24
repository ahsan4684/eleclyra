/**
 * Wokwi `diagram.json` import for common parts. Wokwi's screen positions are not kept: parts are laid out again.
 * Sketch files are not part of diagram.json. The file is untrusted: size, depth and counts are limited.
 */
import { BUILTIN_DEVICE_DEFS } from '../engine/builtinDevices.ts';
import { getComponentDef } from '../engine/catalog.ts';
import type { ComponentType, PropValue } from '../engine/types.ts';
import { hasOwn, isPlainRecord, parseJsonSafe, sanitizeId, sanitizeText } from '../security/safeJson.ts';
import { buildDocument, IssueList, type DesignNet, type ImportResult, type PartSpec } from './layout.ts';

type Attrs = Record<string, unknown>;

interface Mapping {
  type: ComponentType;
  deviceId?: string;
  props?: (attrs: Attrs) => Record<string, PropValue>;
  /** Wokwi pin name → our pin id. Returning null means the pin does not exist here. */
  pin: (name: string) => string | null;
}

const num = (v: unknown, fallback: number, min: number, max: number) => {
  const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

const table = (map: Record<string, string>) => (name: string) => (hasOwn(map, name) ? map[name]! : null);
const lowerName = (name: string) => name.toLowerCase();

/** "GND.2" → gnd2, "5V" → 5v, "3.3V" → 3v3 */
function supplyPin(name: string): string | null {
  const gnd = name.match(/^GND(?:\.(\d+))?$/i);
  if (gnd) return !gnd[1] || gnd[1] === '1' ? 'gnd' : `gnd${Math.min(3, Number(gnd[1]))}`;
  if (/^5V(\.\d)?$/i.test(name)) return '5v';
  if (/^(3\.3V|3V3)(\.\d)?$/i.test(name)) return '3v3';
  return null;
}

function arduinoPin(name: string): string | null {
  const supply = supplyPin(name);
  if (supply) return supply;
  if (/^\d+$/.test(name)) return `d${name}`;
  if (name === 'RESET') return 'rst';
  return /^(A\d+|VIN|AREF|SDA|SCL)$/i.test(name) ? name.toLowerCase() : null;
}

function picoPin(name: string): string | null {
  if (/^GND/i.test(name)) return 'gnd';
  if (name === '3V3') return '3v3';
  if (name === 'VBUS') return '5v';
  if (name === 'VSYS') return 'vsys';
  if (name === 'RUN') return 'run';
  const gp = name.match(/^GP(\d+)$/);
  if (!gp) return null;
  const n = Number(gp[1]);
  return n >= 26 && n <= 28 ? `adc${n - 26}` : `gp${n}`;
}

function esp32Pin(name: string): string | null {
  if (/^GND/i.test(name)) return name.endsWith('.2') || name.endsWith('.3') ? 'gnd2' : 'gnd';
  if (name === '3V3') return '3v3';
  if (name === '5V' || name === 'VIN') return 'vin';
  if (name === 'EN') return 'rst';
  if (name === 'VP') return 'io36';
  if (name === 'VN') return 'io39';
  if (/^(TX|TX0)$/.test(name)) return 'tx0';
  if (/^(RX|RX0)$/.test(name)) return 'rx0';
  if (/^(TX2)$/.test(name)) return 'io17';
  if (/^(RX2)$/.test(name)) return 'io16';
  const io = name.match(/^D?(\d+)$/);
  return io ? `io${io[1]}` : null;
}

const ledColor = (v: unknown) => {
  const c = typeof v === 'string' ? v.toLowerCase() : 'red';
  return ['red', 'green', 'cyan', 'amber', 'blue', 'white', 'yellow', 'orange'].includes(c) ? c : 'red';
};

const gate = (type: ComponentType): Mapping => ({ type, pin: table({ A: 'a', B: 'b', IN: 'a', OUT: 'y' }) });
const button: Mapping = { type: 'pushbutton', pin: table({ '1.l': 'a', '1.r': 'a', '2.l': 'b', '2.r': 'b' }) };
const device = (deviceId: string, pin: Mapping['pin'] = lowerName): Mapping => ({
  type: BUILTIN_DEVICE_DEFS[deviceId]?.type ?? 'custom_ic',
  deviceId,
  pin,
});
const pot = (pins: Record<string, string>): Mapping => ({
  type: 'potentiometer',
  props: (a) => ({ wiper: num(a.value, 512, 0, 1023) / 1023 }),
  pin: table(pins),
});

const PARTS: Record<string, Mapping> = {
  'wokwi-arduino-uno': { type: 'mcu_avr', pin: arduinoPin },
  'wokwi-arduino-nano': device('arduino_nano', arduinoPin),
  'wokwi-arduino-mega': device('arduino_mega', arduinoPin),
  'wokwi-pi-pico': { type: 'mcu_rp2040', pin: picoPin },
  'board-pi-pico-w': { type: 'mcu_rp2040', pin: picoPin },
  'wokwi-esp32-devkit-v1': device('esp32_devkit', esp32Pin),
  'board-esp32-devkit-c-v4': device('esp32_devkit', esp32Pin),
  'wokwi-attiny85': device('attiny85', (n) => (n === 'VCC' ? '5v' : n === 'GND' ? 'gnd' : lowerName(n))),
  'wokwi-resistor': {
    type: 'resistor',
    props: (a) => ({ resistance: num(a.value, 1000, 0.01, 1e9) }),
    pin: table({ '1': 'a', '2': 'b' }),
  },
  'wokwi-led': { type: 'led', props: (a) => ({ color: ledColor(a.color) }), pin: table({ A: 'a', C: 'k' }) },
  'wokwi-pushbutton': button,
  'wokwi-pushbutton-6mm': button,
  'wokwi-potentiometer': pot({ VCC: 'b', SIG: 'w', GND: 'a' }),
  'wokwi-slide-potentiometer': pot({ VCC: 'b', SIG: 'w', GND: 'a' }),
  // a changeover switch: pin 2 is the common contact
  'wokwi-slide-switch': { type: 'rotary_switch', props: () => ({ position: 0 }), pin: table({ '1': 'p0', '2': 'com', '3': 'p1' }) },
  'wokwi-7segment': {
    type: 'seven_seg',
    props: (a) => ({ color: ledColor(a.color) }),
    pin: table({ A: 'a', B: 'b', C: 'c', D: 'd', E: 'e', F: 'f', G: 'g', 'COM.1': 'com', 'COM.2': 'com', COM: 'com' }),
  },
  'wokwi-lcd1602': { type: 'lcd_16x2', pin: table({ VSS: 'vss', VDD: 'vdd', RS: 'rs', E: 'e', D4: 'd4', D5: 'd5', D6: 'd6', D7: 'd7' }) },
  'wokwi-servo': { type: 'servo_motor', pin: table({ GND: 'gnd', 'V+': 'vcc', PWM: 'pwm' }) },
  'wokwi-stepper-motor': { type: 'stepper_motor', pin: table({ 'A+': 'a_p', 'A-': 'a_n', 'B+': 'b_p', 'B-': 'b_n' }) },
  'wokwi-gate-and-2': gate('gate_and'),
  'wokwi-gate-or-2': gate('gate_or'),
  'wokwi-gate-nand-2': gate('gate_nand'),
  'wokwi-gate-nor-2': gate('gate_nor'),
  'wokwi-gate-xor-2': gate('gate_xor'),
  'wokwi-gate-not': gate('gate_not'),
  'wokwi-flip-flop-d': { type: 'dff', pin: table({ D: 'd', CLK: 'clk', Q: 'q', NOTQ: 'qn' }) },
  'wokwi-clock-generator': { type: 'clock', props: (a) => ({ frequency: num(a.frequency, 10000, 0.25, 1e8) }), pin: table({ CLK: 'out' }) },
  'wokwi-dht22': device('dht22', table({ VCC: 'vcc', GND: 'gnd', SDA: 'data' })),
  'wokwi-hc-sr04': device('hc_sr04'),
  'wokwi-ds18b20': device('ds18b20', table({ VCC: 'vdd', GND: 'gnd', DQ: 'dq' })),
  'wokwi-mpu6050': device('mpu6050'),
  'wokwi-pir-motion-sensor': device('pir_motion', table({ VCC: 'vcc', GND: 'gnd', OUT: 'out' })),
  'board-ssd1306': device('ssd1306_oled', table({ VCC: 'vcc', VIN: 'vcc', GND: 'gnd', SCL: 'scl', CLK: 'scl', SDA: 'sda', DATA: 'sda' })),
  'wokwi-74hc595': device('ic_74hc595', (n) => (/^Q[0-7]$/.test(n) ? n.toLowerCase() : table({ DS: 'ds', SHCP: 'shcp', STCP: 'stcp', OE: 'oe', MR: 'mr', VCC: 'vcc', GND: 'gnd' })(n))),
};

/** Power symbols that are only a connection, not a part */
const GROUND_PART = 'wokwi-gnd';
const VCC_PART = 'wokwi-vcc';
const JUNCTION_PART = 'wokwi-junction';
const MAX_CHARS = 1024 * 1024;
const MAX_PARTS = 200;
const MAX_CONNECTIONS = 1000;

export function importWokwiDiagram(text: string, name = 'Wokwi diagram'): ImportResult {
  const root = parseJsonSafe(text, { maxChars: MAX_CHARS, maxDepth: 12, maxNodes: 50_000, label: 'Wokwi diagram' });
  if (!isPlainRecord(root) || !Array.isArray(root.parts) || !Array.isArray(root.connections)) {
    throw new Error('This is not a Wokwi diagram.json (it needs "parts" and "connections").');
  }
  if (root.parts.length > MAX_PARTS) throw new Error(`Too many parts; the limit is ${MAX_PARTS}.`);
  if (root.connections.length > MAX_CONNECTIONS) throw new Error(`Too many connections; the limit is ${MAX_CONNECTIONS}.`);

  const issues = new IssueList();
  const parts: PartSpec[] = [];
  const known = new Map<string, { mapping: Mapping | null; id: string; wokwiType: string }>();
  const ids = new Set<string>();

  // union-find over "part:pin" keys
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let r = k;
    while (parent.has(r)) r = parent.get(r)!;
    if (r !== k) parent.set(k, r);
    return r;
  };
  const join = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  const GROUND = 'ground';
  const pinsUsed = new Map<string, [string, string]>();
  let vccCount = 0;

  for (const raw of root.parts) {
    if (!isPlainRecord(raw) || typeof raw.id !== 'string' || typeof raw.type !== 'string') {
      issues.add('skipped', 'A part without an id and a type.');
      continue;
    }
    const wokwiType = sanitizeText(raw.type, 64);
    const label = sanitizeText(raw.id, 64);
    const attrs = isPlainRecord(raw.attrs) ? raw.attrs : {};
    let id = sanitizeId(raw.id, 'part').slice(0, 40);
    for (let k = 2; ids.has(id); k++) id = `${sanitizeId(raw.id, 'part').slice(0, 36)}_${k}`;
    ids.add(id);

    if (wokwiType === GROUND_PART || wokwiType === JUNCTION_PART) {
      known.set(raw.id, { mapping: null, id, wokwiType });
      continue;
    }
    if (wokwiType === VCC_PART) {
      known.set(raw.id, { mapping: null, id, wokwiType });
      parts.push({ id, type: 'dc_source', label: `VCC${++vccCount}`, props: { voltage: num(attrs.voltage, 5, 0, 48) } });
      pinsUsed.set(`${id}:pos`, [id, 'pos']);
      pinsUsed.set(`${id}:neg`, [id, 'neg']);
      join(`${id}:neg`, GROUND);
      continue;
    }
    const mapping = hasOwn(PARTS, wokwiType) ? PARTS[wokwiType]! : null;
    if (!mapping || (mapping.deviceId && !hasOwn(BUILTIN_DEVICE_DEFS, mapping.deviceId))) {
      issues.add('skipped', `${label}: part type "${wokwiType}" is not supported.`);
      continue;
    }
    if (mapping.deviceId === 'esp32_devkit' || mapping.type === 'mcu_rp2040' || mapping.type === 'mcu_avr') {
      issues.add('note', 'Sketch files are not part of diagram.json: open the Code panel and paste your sketch.');
    }
    if (wokwiType === 'wokwi-lcd1602' && attrs.pins === 'i2c') {
      issues.add('skipped', `${label}: the I2C LCD backpack is not imported.`);
      continue;
    }
    const props: Record<string, PropValue> = { ...mapping.props?.(attrs) };
    if (mapping.deviceId) props.deviceId = mapping.deviceId;
    known.set(raw.id, { mapping, id, wokwiType });
    parts.push({ id, type: mapping.type, label, props });
  }

  const byId = new Map(parts.map((p) => [p.id, p]));
  const pinIds = new Map<string, Set<string>>();
  const hasPin = (partId: string, pinId: string) => {
    let set = pinIds.get(partId);
    if (!set) {
      const part = byId.get(partId)!;
      set = new Set(getComponentDef({ ...part, x: 0, y: 0, rotation: 0 }).pins.map((p) => p.id));
      pinIds.set(partId, set);
    }
    return set.has(pinId);
  };

  const endpoint = (raw: unknown): string | null => {
    if (typeof raw !== 'string') return null;
    const cut = raw.indexOf(':');
    const partName = raw.slice(0, cut);
    const pinName = raw.slice(cut + 1);
    if (cut < 0 || partName.startsWith('$')) return null;
    const entry = known.get(partName);
    if (!entry) return null;
    if (entry.wokwiType === GROUND_PART) return GROUND;
    if (entry.wokwiType === JUNCTION_PART) return `j:${entry.id}`;
    const pinId = entry.wokwiType === VCC_PART ? 'pos' : entry.mapping!.pin(pinName);
    if (!pinId || !hasPin(entry.id, pinId)) {
      issues.add('skipped', `Connection to ${sanitizeText(raw, 80)}: that pin is not available here.`);
      return null;
    }
    const key = `${entry.id}:${pinId}`;
    pinsUsed.set(key, [entry.id, pinId]);
    return key;
  };

  for (const connection of root.connections) {
    if (!Array.isArray(connection)) continue;
    const a = endpoint(connection[0]);
    const b = endpoint(connection[1]);
    if (a && b) join(a, b);
  }

  const groups = new Map<string, DesignNet>();
  const groundRoot = find(GROUND);
  for (const [key, pin] of pinsUsed) {
    const rootKey = find(key);
    const net = groups.get(rootKey) ?? { pins: [], ground: rootKey === groundRoot };
    net.pins.push(pin);
    groups.set(rootKey, net);
  }
  // a board's ground pins are one copper in the simulator, so their nets are the ground net
  const isBoardGnd = ([partId, pinId]: readonly [string, string]) =>
    byId.get(partId)!.type.startsWith('mcu_') && /^gnd\d*$/.test(pinId);
  const nets: DesignNet[] = [];
  const ground: DesignNet = { pins: [], ground: true };
  for (const net of groups.values()) {
    if (net.ground || net.pins.some(isBoardGnd)) ground.pins.push(...net.pins);
    else nets.push(net);
  }
  if (ground.pins.length > 0) nets.push(ground);

  if (parts.length === 0) issues.add('note', 'No supported parts were found.');
  const document = buildDocument(name, parts, nets);
  return { document, issues: issues.list(), partCount: parts.length };
}
