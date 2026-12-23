export type FpgaBoardProfileId =
  | 'ice40_hx8k'
  | 'ice40_hx8k_evb'
  | 'ice40_up5k'
  | 'icestick_hx1k'
  | 'tinyfpga_bx'
  | 'artix7_35t'
  | 'cyclone4_ep4ce6'
  | 'generic_fpga';
export type FpgaBankId = 'A' | 'B';
export type FpgaVccio = 1.8 | 2.5 | 3.3;

export interface FpgaBoardProfile {
  id: FpgaBoardProfileId;
  name: string;
  shortLabel: string;
  vendor: string;
  partNumber: string;
  maxLuts: number;
  maxDffs: number;
  bramKbits: number;
  defaultBankAVccio: FpgaVccio;
  defaultBankBVccio: FpgaVccio;
  supportedVccio: FpgaVccio[];
}

export const FPGA_BOARD_PROFILES: Record<FpgaBoardProfileId, FpgaBoardProfile> = {
  ice40_hx8k: {
    id: 'ice40_hx8k',
    name: 'Lattice iCE40-HX8K',
    shortLabel: 'ICE40-HX8K',
    vendor: 'Lattice Semiconductor',
    partNumber: 'ICE40HX8K-CT256',
    maxLuts: 7680,
    maxDffs: 7680,
    bramKbits: 128,
    defaultBankAVccio: 3.3,
    defaultBankBVccio: 3.3,
    supportedVccio: [1.8, 2.5, 3.3],
  },
  ice40_hx8k_evb: {
    id: 'ice40_hx8k_evb',
    name: 'Olimex iCE40HX8K-EVB',
    shortLabel: 'HX8K-EVB',
    vendor: 'Olimex',
    partNumber: 'ICE40HX8K-EVB',
    maxLuts: 7680,
    maxDffs: 7680,
    bramKbits: 128,
    defaultBankAVccio: 3.3,
    defaultBankBVccio: 3.3,
    supportedVccio: [3.3],
  },
  ice40_up5k: {
    id: 'ice40_up5k',
    name: 'Lattice iCE40UP5K',
    shortLabel: 'ICE40UP5K',
    vendor: 'Lattice Semiconductor',
    partNumber: 'ICE40UP5K-SG48I',
    maxLuts: 5280,
    maxDffs: 5280,
    bramKbits: 120,
    defaultBankAVccio: 3.3,
    defaultBankBVccio: 3.3,
    supportedVccio: [1.8, 2.5, 3.3],
  },
  icestick_hx1k: {
    id: 'icestick_hx1k',
    name: 'Lattice iCEstick Evaluation Kit',
    shortLabel: 'ICESTICK',
    vendor: 'Lattice Semiconductor',
    partNumber: 'ICE40HX1K-STICK-EVN',
    maxLuts: 1280,
    maxDffs: 1280,
    bramKbits: 64,
    defaultBankAVccio: 3.3,
    defaultBankBVccio: 3.3,
    supportedVccio: [3.3],
  },
  tinyfpga_bx: {
    id: 'tinyfpga_bx',
    name: 'TinyFPGA BX',
    shortLabel: 'TINYFPGA BX',
    vendor: 'TinyFPGA',
    partNumber: 'ICE40LP8K-CM81',
    maxLuts: 7680,
    maxDffs: 7680,
    bramKbits: 128,
    defaultBankAVccio: 3.3,
    defaultBankBVccio: 3.3,
    supportedVccio: [3.3],
  },
  artix7_35t: {
    id: 'artix7_35t',
    name: 'Xilinx Artix-7 XC7A35T (Basys3/Nexys)',
    shortLabel: 'ARTIX-7 35T',
    vendor: 'AMD Xilinx',
    partNumber: 'XC7A35T-1CPG236C',
    maxLuts: 20800,
    maxDffs: 41600,
    bramKbits: 1800,
    defaultBankAVccio: 3.3,
    defaultBankBVccio: 1.8,
    supportedVccio: [1.8, 2.5, 3.3],
  },
  cyclone4_ep4ce6: {
    id: 'cyclone4_ep4ce6',
    name: 'Altera Cyclone IV EP4CE6',
    shortLabel: 'CYCLONE IV',
    vendor: 'Intel / Altera',
    partNumber: 'EP4CE6E22C8N',
    maxLuts: 6272,
    maxDffs: 6272,
    bramKbits: 270,
    defaultBankAVccio: 3.3,
    defaultBankBVccio: 3.3,
    supportedVccio: [1.8, 2.5, 3.3],
  },
  generic_fpga: {
    id: 'generic_fpga',
    name: 'Generic Verilog FPGA',
    shortLabel: 'VERILOG FPGA',
    vendor: 'Eleclyra',
    partNumber: 'ELECLYRA-FPGA-STD',
    maxLuts: 16384,
    maxDffs: 16384,
    bramKbits: 512,
    defaultBankAVccio: 3.3,
    defaultBankBVccio: 3.3,
    supportedVccio: [1.8, 2.5, 3.3],
  },
};

export interface FpgaPhysicalPinSpec {
  pinId: string;
  label: string;
  bank: FpgaBankId;
  /** `io` pins take either direction (header pins) and are used after the dedicated in / out pins */
  preferredRole: 'clk' | 'rst' | 'in' | 'out' | 'io';
}

/**
 * Pins of the Olimex iCE40HX8K-EVB model: the board's clock, two buttons and two LEDs, then four 40-pin GPIO headers
 * (GPIO1..GPIO4) modelled with their first 8 positions each. Header pins are named by header position (`g1_1` is
 * GPIO1 position 1); they are not matched to the FPGA ball numbers.
 */
export const OLIMEX_HX8K_EVB_PINS: readonly FpgaPhysicalPinSpec[] = [
  { pinId: 'clk', label: 'CLK', bank: 'A', preferredRole: 'clk' },
  { pinId: 'rst', label: 'BUT1', bank: 'A', preferredRole: 'rst' },
  { pinId: 'but2', label: 'BUT2', bank: 'A', preferredRole: 'in' },
  { pinId: 'led1', label: 'LED1', bank: 'A', preferredRole: 'out' },
  { pinId: 'led2', label: 'LED2', bank: 'A', preferredRole: 'out' },
  ...[1, 2, 3, 4].flatMap((h) =>
    Array.from({ length: 40 }, (_, i): FpgaPhysicalPinSpec => ({
      pinId: `g${h}_${i + 1}`,
      label: `G${h}.${i + 1}`,
      bank: h <= 2 ? 'A' : 'B',
      preferredRole: 'io',
    })),
  ),
];

const io = (pinId: string, label: string): FpgaPhysicalPinSpec => ({ pinId, label, bank: 'A', preferredRole: 'io' });

/** iCEstick: 12 MHz clock, five LEDs, the PMOD socket J2 and the J1 / J3 header I/O, named by connector position */
export const ICESTICK_PINS: readonly FpgaPhysicalPinSpec[] = [
  { pinId: 'clk', label: 'CLK', bank: 'A', preferredRole: 'clk' },
  ...[1, 2, 3, 4, 5].map((i): FpgaPhysicalPinSpec => ({ pinId: `led${i}`, label: `D${i}`, bank: 'A', preferredRole: 'out' })),
  ...[3, 4, 5, 6, 7, 8, 9, 10].map((i) => io(`j1_${i}`, `J1.${i}`)),
  ...[1, 2, 3, 4, 7, 8, 9, 10].map((i) => io(`pmod${i}`, `PMOD${i}`)),
  ...[3, 4, 5, 6, 7, 8, 9, 10].map((i) => io(`j3_${i}`, `J3.${i}`)),
];

/** TinyFPGA BX: 16 MHz clock, one LED and the header pins PIN_1..PIN_24 */
export const TINYFPGA_BX_PINS: readonly FpgaPhysicalPinSpec[] = [
  { pinId: 'clk', label: 'CLK', bank: 'A', preferredRole: 'clk' },
  { pinId: 'led', label: 'LED', bank: 'A', preferredRole: 'out' },
  ...Array.from({ length: 24 }, (_, i) => io(`pin${i + 1}`, `PIN_${i + 1}`)),
];

export function fpgaPhysicalPins(profileId: string): readonly FpgaPhysicalPinSpec[] {
  if (profileId === 'ice40_hx8k_evb') return OLIMEX_HX8K_EVB_PINS;
  if (profileId === 'icestick_hx1k') return ICESTICK_PINS;
  if (profileId === 'tinyfpga_bx') return TINYFPGA_BX_PINS;
  return FPGA_PHYSICAL_PINS;
}

export const FPGA_PHYSICAL_PINS: readonly FpgaPhysicalPinSpec[] = [
  { pinId: 'clk', label: 'CLK', bank: 'A', preferredRole: 'clk' },
  { pinId: 'rst', label: 'RST', bank: 'A', preferredRole: 'rst' },
  { pinId: 'sw0', label: 'SW0', bank: 'A', preferredRole: 'in' },
  { pinId: 'sw1', label: 'SW1', bank: 'A', preferredRole: 'in' },
  { pinId: 'blink', label: 'BLINK', bank: 'A', preferredRole: 'out' },
  { pinId: 'count0', label: 'Q0', bank: 'A', preferredRole: 'out' },
  { pinId: 'count1', label: 'Q1', bank: 'A', preferredRole: 'out' },
  { pinId: 'count2', label: 'Q2', bank: 'A', preferredRole: 'out' },
  { pinId: 'count3', label: 'Q3', bank: 'A', preferredRole: 'out' },
  { pinId: 'seg0', label: 'S0', bank: 'B', preferredRole: 'out' },
  { pinId: 'seg1', label: 'S1', bank: 'B', preferredRole: 'out' },
  { pinId: 'seg2', label: 'S2', bank: 'B', preferredRole: 'out' },
  { pinId: 'seg3', label: 'S3', bank: 'B', preferredRole: 'out' },
  { pinId: 'seg4', label: 'S4', bank: 'B', preferredRole: 'out' },
  { pinId: 'seg5', label: 'S5', bank: 'B', preferredRole: 'out' },
  { pinId: 'seg6', label: 'S6', bank: 'B', preferredRole: 'out' },
] as const;

export interface VerilogPortDecl {
  name: string;
  direction: 'input' | 'output' | 'inout';
  msb: number;
  lsb: number;
  width: number;
}

export interface ExpandedPortBit {
  portName: string;
  bitIndex: number;
  bitSignal: string; // e.g. 'count[0]' or 'clk'
  flatName: string;  // e.g. 'count0' or 'clk'
  direction: 'input' | 'output' | 'inout';
}

export interface FpgaPinBinding {
  pinId: string;
  label: string;
  bank: FpgaBankId;
  vccio: number;
  portBit: string | null; // Verilog bit signal e.g. 'count[0]', 'mosi', 'clk'
  flatPort: string | null; // Flattened Verilog signal name e.g. 'count0', 'mosi', 'clk'
  direction: 'in' | 'out' | 'inout' | 'unused';
}

export interface FpgaBoardConfig {
  profile: FpgaBoardProfile;
  bankAVccio: FpgaVccio;
  bankBVccio: FpgaVccio;
  swMask: number;
  userPortMap: Record<string, string>;
}

export function normalizeVccio(raw: unknown, fallback: FpgaVccio = 3.3): FpgaVccio {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  if (n <= 2.1) return 1.8;
  if (n <= 2.9) return 2.5;
  return 3.3;
}

export function parseFpgaBoardConfig(props: Record<string, unknown>): FpgaBoardConfig {
  const profileId = String(props.boardProfile ?? 'ice40_hx8k') as FpgaBoardProfileId;
  const profile = FPGA_BOARD_PROFILES[profileId] ?? FPGA_BOARD_PROFILES.ice40_hx8k;

  const fallbackVdd = props.vdd !== undefined ? normalizeVccio(props.vdd, profile.defaultBankAVccio) : profile.defaultBankAVccio;
  const bankAVccio = props.bankAVccio !== undefined ? normalizeVccio(props.bankAVccio, fallbackVdd) : fallbackVdd;
  const bankBVccio =
    props.bankBVccio !== undefined
      ? normalizeVccio(props.bankBVccio, profile.defaultBankBVccio)
      : props.boardProfile === 'artix7_35t'
        ? profile.defaultBankBVccio
        : bankAVccio;

  const swMask = Number.isFinite(Number(props.swMask)) ? Number(props.swMask) & 0x0f : 0;

  let userPortMap: Record<string, string> = {};
  if (typeof props.portMapJson === 'string' && props.portMapJson.trim().length > 0) {
    try {
      const parsed = JSON.parse(props.portMapJson) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string' && v.trim().length > 0) {
            userPortMap[k] = v.trim();
          }
        }
      }
    } catch {
      // Ignore malformed JSON overrides cleanly
    }
  }

  return { profile, bankAVccio, bankBVccio, swMask, userPortMap };
}

export function expandVerilogPorts(ports: readonly VerilogPortDecl[]): ExpandedPortBit[] {
  const bits: ExpandedPortBit[] = [];
  for (const p of ports) {
    if (p.width === 1 && p.lsb === 0 && p.msb === 0) {
      bits.push({
        portName: p.name,
        bitIndex: 0,
        bitSignal: p.name,
        flatName: p.name,
        direction: p.direction,
      });
    } else {
      for (let b = p.lsb; b <= p.msb; b++) {
        bits.push({
          portName: p.name,
          bitIndex: b,
          bitSignal: `${p.name}[${b}]`,
          flatName: `${p.name}${b}`,
          direction: p.direction,
        });
      }
    }
  }
  return bits;
}

const CLK_ALIASES = ['clk', 'sys_clk', 'clk_in', 'sck', 'sclk', 'scl'];
const RST_ALIASES = ['rst', 'reset', 'rst_n', 'reset_n', 'cs_n', 'ss_n'];

/**
 * Resolves Verilog module top-level ports onto the 16 physical schematic pins.
 * Preserves 1:1 exact bindings for standard names (clk, rst, sw0, sw1, blink, count[3:0], seg[6:0])
 * while automatically binding arbitrary Verilog ports (e.g. sck/mosi/miso/tx/rx/led) or explicit overrides.
 */
export function resolveFpgaPinBindings(
  ports: readonly VerilogPortDecl[],
  props: Record<string, unknown>,
): FpgaPinBinding[] {
  const cfg = parseFpgaBoardConfig(props);
  const PINS = fpgaPhysicalPins(cfg.profile.id);
  const allBits = expandVerilogPorts(ports);

  const bitByKey = new Map<string, ExpandedPortBit>();
  for (const b of allBits) {
    bitByKey.set(b.bitSignal.toLowerCase(), b);
    bitByKey.set(b.flatName.toLowerCase(), b);
  }

  const assignedByPin = new Map<string, ExpandedPortBit>();
  const usedSignals = new Set<string>();

  const claim = (pinId: string, bit: ExpandedPortBit | undefined): boolean => {
    // a pin the board does not have must never swallow a signal
    if (!bit || !PINS.some((p) => p.pinId === pinId) || assignedByPin.has(pinId) || usedSignals.has(bit.bitSignal)) return false;
    assignedByPin.set(pinId, bit);
    usedSignals.add(bit.bitSignal);
    return true;
  };

  // Pass 1: Explicit user portMapJson overrides
  for (const pin of PINS) {
    const requested = cfg.userPortMap[pin.pinId];
    if (requested) {
      const hit = bitByKey.get(requested.toLowerCase());
      claim(pin.pinId, hit);
    }
  }

  // Pass 2: Exact flatName / bitSignal match (preserves Preset 2 100%)
  for (const pin of PINS) {
    if (assignedByPin.has(pin.pinId)) continue;
    const exact = bitByKey.get(pin.pinId.toLowerCase());
    if (exact) {
      claim(pin.pinId, exact);
    }
  }

  // Pass 3: Semantic aliases for clock, reset, switches, LEDs
  if (!assignedByPin.has('clk')) {
    for (const alias of CLK_ALIASES) {
      const hit = allBits.find((b) => !usedSignals.has(b.bitSignal) && b.flatName.toLowerCase() === alias && b.direction === 'input');
      if (claim('clk', hit)) break;
    }
  }
  if (!assignedByPin.has('rst')) {
    for (const alias of RST_ALIASES) {
      const hit = allBits.find((b) => !usedSignals.has(b.bitSignal) && b.flatName.toLowerCase() === alias && b.direction === 'input');
      if (claim('rst', hit)) break;
    }
  }

  // Map led0..3 to count0..3 if count* wasn't defined
  for (let i = 0; i < 4; i++) {
    const pinId = `count${i}`;
    if (!assignedByPin.has(pinId)) {
      const hit = bitByKey.get(`led${i}`) ?? bitByKey.get(`q${i}`);
      if (hit && hit.direction !== 'input') claim(pinId, hit);
    }
  }

  // Pass 4: Assign remaining unbound Verilog ports to free physical pins matching direction preference
  const remainingBits = allBits.filter((b) => !usedSignals.has(b.bitSignal));
  for (const bit of remainingBits) {
    if (bit.direction === 'input') {
      const freeIn = PINS.find(
        (p) => !assignedByPin.has(p.pinId) && (p.preferredRole === 'in' || p.preferredRole === 'clk' || p.preferredRole === 'rst'),
      ) ??
        PINS.find((p) => !assignedByPin.has(p.pinId) && p.preferredRole === 'io') ?? PINS.find((p) => !assignedByPin.has(p.pinId));
      if (freeIn) claim(freeIn.pinId, bit);
    } else {
      const freeOut =
        PINS.find((p) => !assignedByPin.has(p.pinId) && p.preferredRole === 'out') ??
        PINS.find((p) => !assignedByPin.has(p.pinId) && p.preferredRole === 'io') ??
        PINS.find((p) => !assignedByPin.has(p.pinId));
      if (freeOut) claim(freeOut.pinId, bit);
    }
  }

  return PINS.map((pin) => {
    const bound = assignedByPin.get(pin.pinId);
    const vccio = pin.bank === 'A' ? cfg.bankAVccio : cfg.bankBVccio;
    let direction: FpgaPinBinding['direction'] = 'unused';
    if (bound) {
      direction = bound.direction === 'input' ? 'in' : bound.direction === 'output' ? 'out' : 'inout';
    }
    return {
      pinId: pin.pinId,
      label: pin.label,
      bank: pin.bank,
      vccio,
      portBit: bound ? bound.bitSignal : null,
      flatPort: bound ? bound.flatName : null,
      direction,
    };
  });
}
