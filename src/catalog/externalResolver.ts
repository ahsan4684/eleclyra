import type { ComponentCategory, ComponentType, PropValue } from '../engine/types.ts';
import type { CatalogPart } from './parametricGenerator.ts';
import { getDefaultSubcategoryForType } from './taxonomy.ts';
import { COMPONENT_CATALOG } from '../engine/catalog.ts';
import { LIMITS } from '../security/limits.ts';
import { isPlainRecord, parseJsonSafe } from '../security/safeJson.ts';

export interface ExternalPartSpec {
  mpn: string;
  name?: string;
  reference?: string;
  value?: string;
  footprint?: string;
  manufacturer?: string;
  description?: string;
  datasheet?: string;
  pinCount?: number;
  categoryHint?: string;
}

const DEFAULT_EXTERNAL_SEED_DB: ExternalPartSpec[] = [
  { mpn: 'SN74LVC1G125DBVR', reference: 'U', value: 'Single Tri-State Buffer', footprint: 'SOT-23-5', manufacturer: 'TI', description: 'Single bus buffer gate with 3-state output 1.65V-5.5V' },
  { mpn: 'LM1117IMPX-3.3', reference: 'U', value: '3.3V', footprint: 'SOT-223', manufacturer: 'TI', description: '800mA Low-Dropout Linear Voltage Regulator 3.3V' },
  { mpn: 'LM7812CT', reference: 'U', value: '12V', footprint: 'TO-220', manufacturer: 'ON Semi', description: '12V 1.5A Three-Terminal Positive LDO Regulator' },
  { mpn: 'TPS5430DDAR', reference: 'U', value: '5.0V', footprint: 'SOIC-8', manufacturer: 'TI', description: '3A Wide-Input Step-Down Buck Converter 5V' },
  { mpn: 'XL6009E1', reference: 'U', value: '12V', footprint: 'TO-263-5', manufacturer: 'XLSEMI', description: '4A Switch Step-Up Boost DC-DC Regulator' },
  { mpn: 'BSS138', reference: 'Q', value: '50V 220mA', footprint: 'SOT-23', manufacturer: 'ON Semi', description: 'N-Channel Logic Level Enhancement Mode Field Effect Transistor' },
  { mpn: 'IRL540N', reference: 'Q', value: '100V 36A', footprint: 'TO-220', manufacturer: 'Infineon', description: 'Logic-Level Power N-MOSFET Vth=1.5V' },
  { mpn: 'IRF3205PBF', reference: 'Q', value: '55V 110A', footprint: 'TO-220', manufacturer: 'Infineon', description: 'Ultra-low Rdson HEXFET Power N-MOSFET' },
  { mpn: 'TIP31C', reference: 'Q', value: '100V 3A NPN', footprint: 'TO-220', manufacturer: 'STMicro', description: 'Medium Power NPN Bipolar Junction Transistor' },
  { mpn: 'TIP32C', reference: 'Q', value: '100V 3A PNP', footprint: 'TO-220', manufacturer: 'STMicro', description: 'Complementary PNP Power BJT Transistor' },
  { mpn: 'SS34', reference: 'D', value: '40V 3A', footprint: 'SMC', manufacturer: 'Vishay', description: '3A 40V Low-Vf Schottky Barrier Rectifier Diode Vf=0.45V' },
  { mpn: 'SMBJ15CA', reference: 'D', value: '15V TVS', footprint: 'SMB', manufacturer: 'Littelfuse', description: '600W Bidirectional TVS Surge Suppressor 15V' },
  { mpn: 'BTA16-600BW', reference: 'TR', value: '600V 16A', footprint: 'TO-220', manufacturer: 'STMicro', description: 'Snubberless 16A AC TRIAC Thyristor Switch' },
  { mpn: '2N5060', reference: 'SCR', value: '30V 0.8A', footprint: 'TO-92', manufacturer: 'Central', description: 'Sensitive Gate Silicon Controlled Rectifier SCR' },
  { mpn: 'EEU-FC1V471', reference: 'C', value: '470uF 35V', footprint: 'Radial-10mm', manufacturer: 'Panasonic', description: '470uF 35V Aluminum Electrolytic Capacitor Polarized' },
  { mpn: 'B32652A4104J', reference: 'C', value: '100nF 400V', footprint: 'Film-15mm', manufacturer: 'TDK', description: '100nF 400V Polypropylene Film Capacitor MKP' },
  { mpn: 'SRP1265A-100M', reference: 'L', value: '10uH 12A', footprint: 'SMD-1265', manufacturer: 'Bourns', description: '10uH Shielded Power Choke Inductor Isat=12A' },
  { mpn: 'MOC3021', reference: 'U', value: 'Optocoupler', footprint: 'DIP-6', manufacturer: 'ON Semi', description: 'Galvanically Isolated Optocoupler Phototransistor' },
  { mpn: 'SN65HVD230', reference: 'U', value: 'CAN', footprint: 'SOIC-8', manufacturer: 'TI', description: '3.3V CAN Differential Bus Transceiver' },
  { mpn: 'CH340G', reference: 'U', value: 'USB-UART', footprint: 'SOIC-16', manufacturer: 'WCH', description: 'USB 2.0 to Asynchronous UART Serial Bridge' },
  { mpn: 'ATMEGA328P-PU', reference: 'U', value: 'ATmega328P', footprint: 'DIP-28', manufacturer: 'Microchip', description: '8-bit AVR 20MHz 32KB Flash Microcontroller' },
  { mpn: 'RP2040', reference: 'U', value: 'Cortex-M0+', footprint: 'QFN-56', manufacturer: 'Raspberry Pi', description: 'Dual-Core ARM Cortex-M0+ Microcontroller' },
  { mpn: 'OP07CP', reference: 'U', value: 'Op-Amp', footprint: 'DIP-8', manufacturer: 'TI', description: 'Ultra-Low Offset Voltage Precision Operational Amplifier' },
  { mpn: 'TLV3501', reference: 'U', value: 'Comparator', footprint: 'SOT-23-6', manufacturer: 'TI', description: '4.5ns High-Speed Rail-to-Rail Analog Comparator' },
];

function parseVoltageToken(text: string): number | null {
  const m = text.match(/(\d+(?:\.\d+)?)\s*v|(\d+)v(\d+)/i);
  if (!m) return null;
  if (m[2] && m[3]) return Number(`${m[2]}.${m[3]}`);
  return m[1] ? Number(m[1]) : null;
}

/**
 * Automatically maps any external KiCad / LCSC / SnapMagic part record to Eleclyra's
 * native real-time MNA / Mixed-Signal physics engine (`ComponentType` + parameterized `props`).
 */
export function bindExternalMpnToPhysics(spec: ExternalPartSpec): CatalogPart {
  const txt = `${spec.mpn} ${spec.name ?? ''} ${spec.value ?? ''} ${spec.description ?? ''} ${spec.categoryHint ?? ''}`.toLowerCase();
  const ref = (spec.reference ?? '').trim().toUpperCase();

  let archetype: ComponentType = 'opamp';
  const props: Record<string, PropValue> = {};

  if (txt.includes('atmega') || txt.includes('avr')) {
    archetype = 'mcu_avr';
  } else if (txt.includes('rp2040') || txt.includes('pico')) {
    archetype = 'mcu_rp2040';
  } else if (txt.includes('rv32') || txt.includes('risc-v')) {
    archetype = 'mcu_rv32';
  } else if (txt.includes('ice40') || txt.includes('artix') || txt.includes('fpga')) {
    archetype = 'fpga';
  } else if (txt.includes('555') || txt.includes('timer ic')) {
    archetype = 'timer_555';
  } else if (txt.includes('buck') || txt.includes('step-down') || txt.includes('tps54') || txt.includes('lm2596') || txt.includes('mp1584')) {
    archetype = 'buck_conv';
    props.vOut = parseVoltageToken(`${spec.value ?? ''} ${spec.mpn}`) ?? 5.0;
    props.efficiency = 0.91;
  } else if (txt.includes('boost') || txt.includes('step-up') || txt.includes('mt3608') || txt.includes('xl6009')) {
    archetype = 'boost_conv';
    props.vOut = parseVoltageToken(`${spec.value ?? ''} ${spec.mpn}`) ?? 12.0;
    props.efficiency = 0.89;
  } else if (txt.includes('charge pump') || txt.includes('icl7660') || txt.includes('max1044')) {
    archetype = 'charge_pump';
    props.vOut = -5.0;
  } else if (txt.includes('ldo') || txt.includes('1117') || txt.includes('780') || txt.includes('781') || txt.includes('regulator')) {
    archetype = 'ldo_reg';
    props.vOut = parseVoltageToken(`${spec.value ?? ''} ${spec.mpn}`) ?? 3.3;
    props.vDropout = txt.includes('78') ? 1.8 : 0.9;
  } else if (txt.includes('comparator') || txt.includes('lm393') || txt.includes('lm339') || txt.includes('tlv350')) {
    archetype = 'comparator';
    props.hysteresisMv = 10;
  } else if (txt.includes('instrumentation') || txt.includes('ina1') || txt.includes('ad620')) {
    archetype = 'inamp';
    props.gain = 100;
  } else if (txt.includes('op-amp') || txt.includes('operational amp') || txt.includes('opamp') || txt.includes('lm358') || txt.includes('tl07') || txt.includes('op07')) {
    archetype = 'opamp';
    props.gain = 100000;
    props.railV = 12;
  } else if (txt.includes('optocoupler') || txt.includes('photocoupler') || txt.includes('pc817') || txt.includes('moc30') || txt.includes('4n25')) {
    archetype = 'optocoupler';
    props.ctr = 150;
  } else if (txt.includes('can ') || txt.includes('sn65hvd') || txt.includes('mcp2551') || txt.includes('tja105')) {
    archetype = 'transceiver_bus';
    props.protocol = 'can';
  } else if (txt.includes('rs-485') || txt.includes('rs485') || txt.includes('max485')) {
    archetype = 'transceiver_bus';
    props.protocol = 'rs485';
  } else if (txt.includes('rs-232') || txt.includes('rs232') || txt.includes('max232') || txt.includes('max3232')) {
    archetype = 'transceiver_bus';
    props.protocol = 'rs232';
  } else if (txt.includes('usb') || txt.includes('ch340') || txt.includes('ft232') || txt.includes('cp2102')) {
    archetype = 'usb_uart';
  } else if (txt.includes('tri-state') || txt.includes('3-state') || txt.includes('125') || txt.includes('lvc1g')) {
    archetype = 'buffer_tristate';
  } else if (txt.includes('level shifter') || txt.includes('txs010') || txt.includes('txb010')) {
    archetype = 'level_shifter';
  } else if (txt.includes('triac') || txt.includes('bta16') || txt.includes('bt136')) {
    archetype = 'triac';
  } else if (txt.includes('scr') || txt.includes('thyristor') || txt.includes('bt151') || txt.includes('2n5060')) {
    archetype = 'scr';
  } else if (txt.includes('diac') || txt.includes('db3')) {
    archetype = 'diac';
  } else if (txt.includes('igbt')) {
    archetype = 'igbt';
  } else if (txt.includes('darlington') || txt.includes('tip12')) {
    archetype = 'darlington_npn';
    props.beta = 2500;
  } else if (txt.includes('depletion') || txt.includes('dn2540')) {
    archetype = 'nmos_depletion';
  } else if (txt.includes('jfet') || txt.includes('j113') || txt.includes('2n545')) {
    archetype = 'jfet_n';
  } else if (txt.includes('p-mosfet') || txt.includes('p-channel') || txt.includes('pmos') || txt.includes('irf95')) {
    archetype = 'pmos';
    props.vth = 2.8;
  } else if (txt.includes('mosfet') || txt.includes('hexfet') || txt.includes('fet') || txt.includes('bss138') || txt.includes('irf') || txt.includes('irl') || txt.includes('2n7000')) {
    archetype = 'nmos';
    props.vth = txt.includes('logic') || txt.includes('irl') || txt.includes('bss') ? 1.5 : 3.0;
    props.kp = 1.2;
  } else if (txt.includes('pnp') || txt.includes('tip32') || txt.includes('2n3906')) {
    archetype = 'pnp_bjt';
    props.beta = 160;
  } else if (txt.includes('npn') || ref === 'Q' || txt.includes('tip31') || txt.includes('2n2222') || txt.includes('bc54')) {
    archetype = 'npn_bjt';
    props.beta = 180;
  } else if (txt.includes('tvs') || txt.includes('surge') || txt.includes('smbj') || txt.includes('smaj')) {
    archetype = 'tvs_diode';
    props.vBreakdown = parseVoltageToken(`${spec.value ?? ''} ${spec.mpn}`) ?? 15;
    props.bidirectional = !txt.includes('unidir');
  } else if (txt.includes('zener') || txt.includes('bzx')) {
    archetype = 'zener';
    props.vz = parseVoltageToken(`${spec.value ?? ''} ${spec.mpn}`) ?? 5.1;
  } else if (txt.includes('bridge rectifier')) {
    archetype = 'bridge_rectifier';
  } else if (txt.includes('photodiode')) {
    archetype = 'photodiode';
  } else if (txt.includes('varactor')) {
    archetype = 'varactor';
  } else if (txt.includes('led')) {
    archetype = 'led';
  } else if (ref === 'D' || txt.includes('schottky') || txt.includes('diode') || txt.includes('1n4') || txt.includes('1n5') || txt.includes('ss34')) {
    archetype = 'diode';
    props.vf = txt.includes('schottky') || txt.includes('ss34') || txt.includes('1n58') ? 0.38 : 0.72;
  } else if (ref === 'C' || txt.includes('capacitor') || txt.includes('uf') || txt.includes('pf') || txt.includes('nf')) {
    archetype = 'capacitor';
    const isElec = txt.includes('electrolytic') || txt.includes('polarized');
    const isTant = txt.includes('tantalum');
    const isFilm = txt.includes('film') || txt.includes('mkp');
    const isSuper = txt.includes('supercap') || txt.includes('edlc');
    props.capType = isElec ? 'electrolytic' : isTant ? 'tantalum' : isSuper ? 'supercap' : isFilm ? 'film' : 'ceramic';
    props.polarized = isElec || isTant || isSuper;
    props.ratedVoltage = parseVoltageToken(txt) ?? 25;
    const cm = txt.match(/(\d+(?:\.\d+)?)\s*(pf|nf|uf|µf|mf|f)\b/i);
    if (cm) {
      const mMap: Record<string, number> = { pf: 1e-12, nf: 1e-9, uf: 1e-6, 'µf': 1e-6, mf: 1e-3, f: 1 };
      props.capacitance = Number(cm[1]) * (mMap[cm[2]!.toLowerCase()] ?? 1e-6);
    }
  } else if (ref === 'L' || txt.includes('inductor') || txt.includes('choke')) {
    archetype = 'inductor';
    props.coreType = txt.includes('toroid') ? 'toroid' : txt.includes('air') ? 'air' : txt.includes('choke') ? 'choke' : 'ferrite';
    const lm = txt.match(/(\d+(?:\.\d+)?)\s*(nh|uh|µh|mh|h)\b/i);
    if (lm) {
      const mMap: Record<string, number> = { nh: 1e-9, uh: 1e-6, 'µh': 1e-6, mh: 1e-3, h: 1 };
      props.inductance = Number(lm[1]) * (mMap[lm[2]!.toLowerCase()] ?? 1e-3);
    }
  } else if (ref === 'F' || txt.includes('fuse')) {
    archetype = txt.includes('ptc') || txt.includes('poly') ? 'ptc_fuse' : 'fuse';
  } else if (ref === 'R' || txt.includes('resistor') || txt.includes('ohm')) {
    archetype = 'resistor';
    const rm = txt.match(/(\d+(?:\.\d+)?)\s*(k|m|r|ohm|Ω)?\b/i);
    if (rm) {
      const mul = rm[2]?.toLowerCase() === 'k' ? 1e3 : rm[2]?.toLowerCase() === 'm' ? 1e6 : 1;
      props.resistance = Math.max(0.1, Number(rm[1]) * mul);
    }
  } else if (txt.includes('servo')) {
    archetype = 'servo_motor';
  } else if (txt.includes('stepper')) {
    archetype = 'stepper_motor';
  } else if (txt.includes('motor')) {
    archetype = 'dc_motor';
  } else if (txt.includes('transformer')) {
    archetype = 'transformer';
  }

  const baseDef = COMPONENT_CATALOG[archetype];
  const mergedProps = { ...baseDef.defaultProps, ...props };
  const category: ComponentCategory = baseDef.category;
  return {
    id: `ext_${spec.mpn.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
    mpn: spec.mpn,
    name: spec.name ?? `${spec.mpn} (${spec.value ?? baseDef.shortName})`,
    archetype,
    category,
    subcategoryId: getDefaultSubcategoryForType(archetype),
    valueDisplay: spec.value ?? baseDef.shortName,
    packageName: spec.footprint ?? 'External',
    manufacturer: spec.manufacturer ?? 'Community/LCSC',
    description: spec.description ?? `${baseDef.name} bound automatically from external catalog`,
    props: mergedProps,
    source: 'external',
  };
}

/**
 * Parses a KiCad `.kicad_sym` S-expression library text into catalog parts bound to real physics models.
 */
export function parseKicadSymToCatalogParts(kicadContent: string): CatalogPart[] {
  const parts: CatalogPart[] = [];
  const symHeaderRe = /\(symbol\s+"([^":\s]+)"/g;
  let match: RegExpExecArray | null;
  const spans: Array<{ name: string; start: number }> = [];

  while ((match = symHeaderRe.exec(kicadContent)) !== null) {
    const symName = match[1]!;
    // Skip KiCad internal unit sub-symbols like "R_0_1" or "R_1_1"
    if (/_\d+_\d+$/.test(symName)) continue;
    spans.push({ name: symName, start: match.index });
  }

  for (let i = 0; i < spans.length; i++) {
    const cur = spans[i]!;
    const end = i + 1 < spans.length ? spans[i + 1]!.start : kicadContent.length;
    const block = kicadContent.slice(cur.start, end);

    const readProp = (propName: string): string | undefined => {
      const rx = new RegExp(`\\(property\\s+"${propName}"\\s+"([^"]*)"`);
      return block.match(rx)?.[1];
    };

    const ref = readProp('Reference') ?? 'U';
    const val = readProp('Value') ?? cur.name;
    const fp = readProp('Footprint')?.split(':').pop() ?? 'KiCad-Sym';
    const desc = readProp('Description') ?? readProp('ki_description') ?? val;
    const pinCount = (block.match(/\(pin\s+/g) ?? []).length;

    parts.push(
      bindExternalMpnToPhysics({
        mpn: cur.name,
        name: `${cur.name} — ${desc}`,
        reference: ref,
        value: val,
        footprint: fp,
        manufacturer: 'KiCad Lib',
        description: `${desc}${pinCount > 0 ? ` (${pinCount} pins)` : ''}`,
        pinCount,
      }),
    );
  }

  return parts;
}

const IDB_NAME = 'eleclyra_catalog_cache_v1';
const IDB_STORE = 'parts';

async function cacheWriteParts(parts: CatalogPart[]): Promise<void> {
  if (typeof indexedDB === 'undefined' || parts.length === 0) return;
  try {
    await new Promise<void>((resolve) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        for (const p of parts) store.put(p);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          resolve();
        };
      };
      req.onerror = () => resolve();
    });
  } catch {
    // Ignore IndexedDB unavailability in restricted environments
  }
}

export async function cacheSearchParts(query: string): Promise<CatalogPart[]> {
  if (typeof indexedDB === 'undefined') return [];
  const q = query.trim().toLowerCase();
  if (!q) return [];
  try {
    return await new Promise<CatalogPart[]>((resolve) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(IDB_STORE, 'readonly');
        const store = tx.objectStore(IDB_STORE);
        const allReq = store.getAll();
        allReq.onsuccess = () => {
          const all = (allReq.result as CatalogPart[]) ?? [];
          db.close();
          resolve(
            all.filter(
              (p) =>
                p.mpn.toLowerCase().includes(q) ||
                p.name.toLowerCase().includes(q) ||
                p.description.toLowerCase().includes(q),
            ),
          );
        };
        allReq.onerror = () => {
          db.close();
          resolve([]);
        };
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

/**
 * Resolves external parts matching `query`:
 * 1) Checks IndexedDB offline cache
 * 2) Queries `/api/resolve?q=...` external Catalog Proxy (KiCad / LCSC / SnapMagic bridge)
 * 3) Falls back cleanly to built-in MPN physics binder when proxy isn't running
 */
export async function resolveExternalParts(
  query: string,
  proxyEndpoint = 'http://localhost:4101',
): Promise<{ parts: CatalogPart[]; origin: 'proxy' | 'cache' | 'offline-db' }> {
  const q = query.trim();
  if (!q) return { parts: [], origin: 'offline-db' };

  const cached = await cacheSearchParts(q);

  try {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 2200) : null;
    const url = `${proxyEndpoint.replace(/\/+$/, '')}/api/resolve?q=${encodeURIComponent(q)}`;
    const resp = await fetch(url, { signal: ctrl?.signal, credentials: 'omit' });
    // the abort timer stays armed until the whole body has arrived
    const body = resp.ok ? await resp.text() : '';
    if (timer) clearTimeout(timer);

    if (resp.ok && body.length <= LIMITS.maxRemoteJsonBytes) {
      const json = parseJsonSafe(body) as { parts?: unknown };
      // a remote part is only accepted when every field it carries is a short string (or finite number)
      const specs = (Array.isArray(json.parts) ? json.parts.slice(0, 200) : []).filter(
        (p): p is ExternalPartSpec =>
          isPlainRecord(p) &&
          typeof p.mpn === 'string' &&
          Object.values(p).every((v) =>
            typeof v === 'string' ? v.length <= 2000 : typeof v !== 'number' || Number.isFinite(v),
          ),
      );
      const bound = specs.map(bindExternalMpnToPhysics);
      if (bound.length > 0) {
        await cacheWriteParts(bound);
        return { parts: bound, origin: 'proxy' };
      }
    }
  } catch {
    // Expected when external proxy daemon isn't running locally — fall back smoothly
  }

  if (cached.length > 0) {
    return { parts: cached, origin: 'cache' };
  }

  const qLower = q.toLowerCase();
  const matches = DEFAULT_EXTERNAL_SEED_DB.filter(
    (s) =>
      s.mpn.toLowerCase().includes(qLower) ||
      (s.value ?? '').toLowerCase().includes(qLower) ||
      (s.description ?? '').toLowerCase().includes(qLower) ||
      (s.manufacturer ?? '').toLowerCase().includes(qLower),
  ).map(bindExternalMpnToPhysics);

  if (matches.length > 0) {
    await cacheWriteParts(matches);
  }
  return { parts: matches, origin: 'offline-db' };
}
