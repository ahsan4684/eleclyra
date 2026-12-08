import type { ComponentDefinition, ComponentType, PlacedComponent, Point } from '../engine/types.ts';
import { GRID_SIZE } from '../engine/types.ts';

/** One scene unit == one schematic grid cell, so 2D world coords map 1:1 (divided by GRID_SIZE). */
export const U = (worldUnits: number): number => worldUnits / GRID_SIZE;

export type ModelKind =
  | 'ground'
  | 'source_box'
  | 'battery'
  | 'func_gen'
  | 'resistor'
  | 'potentiometer'
  | 'capacitor'
  | 'inductor'
  | 'switch'
  | 'pushbutton'
  | 'relay'
  | 'diode'
  | 'led'
  | 'photodiode'
  | 'fuse'
  | 'ptc'
  | 'breaker'
  | 'disc'
  | 'solar'
  | 'to92'
  | 'to220'
  | 'ic'
  | 'xtal'
  | 'module'
  | 'transformer'
  | 'solenoid'
  | 'bridge'
  | 'sip'
  | 'dip_switch'
  | 'rotary'
  | 'keypad'
  | 'seven_seg'
  | 'lcd'
  | 'dc_motor'
  | 'stepper'
  | 'servo'
  | 'board_avr'
  | 'board_rp2040'
  | 'board_mcu'
  | 'board_fpga'
  | 'logic_io'
  | 'sensor_module'
  | 'speaker'
  | 'buzzer'
  | 'dmm'
  | 'generic';

/**
 * Every archetype in `COMPONENT_CATALOG` MUST have a 3D model kind. Declared as an exhaustive
 * `Record<ComponentType, ModelKind>` so the TypeScript compiler fails the build if a new
 * component type is added to the catalog without a 3D representation.
 */
export const MODEL_KIND: Record<ComponentType, ModelKind> = {
  ground: 'ground',
  dc_source: 'source_box',
  current_source: 'source_box',
  func_gen: 'func_gen',
  battery: 'battery',
  solar_cell: 'solar',
  fuse: 'fuse',
  ptc_fuse: 'ptc',
  breaker: 'breaker',
  tvs_diode: 'diode',
  resistor: 'resistor',
  potentiometer: 'potentiometer',
  ldr: 'disc',
  thermistor: 'disc',
  varistor: 'disc',
  res_array: 'sip',
  capacitor: 'capacitor',
  inductor: 'inductor',
  transformer: 'transformer',
  transformer_ct: 'transformer',
  coupled_inductor: 'transformer',
  solenoid: 'solenoid',
  switch_spst: 'switch',
  pushbutton: 'pushbutton',
  relay: 'relay',
  dip_switch4: 'dip_switch',
  rotary_switch: 'rotary',
  keypad_4x4: 'keypad',
  diode: 'diode',
  led: 'led',
  zener: 'diode',
  photodiode: 'photodiode',
  varactor: 'diode',
  tunnel_diode: 'diode',
  bridge_rectifier: 'bridge',
  npn_bjt: 'to92',
  pnp_bjt: 'to92',
  darlington_npn: 'to220',
  nmos: 'to92',
  pmos: 'to92',
  nmos_depletion: 'to92',
  jfet_n: 'to92',
  igbt: 'to220',
  scr: 'to220',
  triac: 'to220',
  diac: 'diode',
  opamp: 'ic',
  comparator: 'ic',
  inamp: 'ic',
  timer_555: 'ic',
  ldo_reg: 'to220',
  buck_conv: 'module',
  boost_conv: 'module',
  charge_pump: 'ic',
  adc_ic: 'ic',
  dac_ic: 'ic',
  digipot: 'ic',
  xtal_osc: 'xtal',
  pll: 'ic',
  clock: 'logic_io',
  logic_in: 'logic_io',
  logic_probe: 'logic_io',
  pull_bus: 'sip',
  level_shifter: 'ic',
  buffer_tristate: 'ic',
  optocoupler: 'ic',
  transceiver_bus: 'ic',
  usb_uart: 'module',
  gate_and: 'ic',
  gate_nand: 'ic',
  gate_or: 'ic',
  gate_nor: 'ic',
  gate_xor: 'ic',
  gate_not: 'ic',
  dff: 'ic',
  jkff: 'ic',
  counter4: 'ic',
  mux4: 'ic',
  seven_seg: 'seven_seg',
  lcd_16x2: 'lcd',
  dc_motor: 'dc_motor',
  stepper_motor: 'stepper',
  servo_motor: 'servo',
  fpga: 'board_fpga',
  mcu_rv32: 'board_mcu',
  mcu_avr: 'board_avr',
  mcu_rp2040: 'board_rp2040',
  custom_ic: 'ic',
  dmm: 'dmm',
};

/** Named catalog parts (deviceId) that are physically small breakout modules rather than bare chips. */
const SENSOR_MODULE_IDS =
  /^(hc_sr04|dht\d+|pir_|tcrt|joy_|ssd1306|matrix_|lcd_16x2_i2c|mpu|bmp|ds18|ds3231|hx711|acs712|mq\d|l298|l293|drv8825|a4988|md10c|ws2812|ads1115|mcp4725|mcp3008|ir_|ldr_mod|sound|relay_mod|keypad|tp4056)/i;

/** Protocol parts that are normally used as a bare DIP/SOIC chip on the breadboard */
const BARE_CHIP_IDS = /^(at24c\d+|fm24c64|w25q\d+|eep25lc\d+|sram23lc1024|fram25cl64|mcp23017|pcf8574a?|max6675|max31855|lm75|ina219)$/i;

export function resolveModelKind(comp: PlacedComponent, def: ComponentDefinition): ModelKind {
  const devId = typeof comp.props.deviceId === 'string' ? comp.props.deviceId : '';
  // Purely visual hint set by catalog parts that share an archetype (a speaker coil is electrically a solenoid)
  const style = typeof comp.props.partStyle === 'string' ? comp.props.partStyle : '';
  if (style === 'speaker') return 'speaker';
  if (style === 'buzzer') return 'buzzer';
  if (devId === 'lm35' || devId === 'tmp36' || devId === 'ds18b20' || devId === 'ic_tl431' || devId === 'ic_ad590') return 'to92';
  // Bare bus chips (DIP/SOIC) rather than breakout boards
  if (BARE_CHIP_IDS.test(devId)) return 'ic';
  if (/^reg_/.test(devId)) return 'to220';
  if (devId === 'motor_bldc') return 'dc_motor';
  if (/^psu_/.test(devId)) return 'source_box';
  if (devId) {
    const isBreakout =
      SENSOR_MODULE_IDS.test(devId) ||
      ((def.category === 'interface' || def.category === 'motor') && !/^ic_/i.test(devId));
    if (isBreakout) {
      // OLEDs/LCDs keep their display look, everything else is a breakout PCB
      if (/^(ssd1306|lcd_16x2_i2c)/i.test(devId)) return 'lcd';
      if (/^ws2812/i.test(devId)) return 'led';
      return 'sensor_module';
    }
    if (def.category === 'programmable') {
      return comp.type === 'mcu_avr' ? 'board_avr' : comp.type === 'mcu_rp2040' ? 'board_rp2040' : 'board_mcu';
    }
  }
  return MODEL_KIND[comp.type] ?? 'generic';
}

// ---------------------------------------------------------------------------------------------
// Colour helpers
// ---------------------------------------------------------------------------------------------

export const BAND_COLORS = [
  '#111111', // 0 black
  '#7c3f00', // 1 brown
  '#dc2626', // 2 red
  '#f97316', // 3 orange
  '#facc15', // 4 yellow
  '#16a34a', // 5 green
  '#2563eb', // 6 blue
  '#9333ea', // 7 violet
  '#9ca3af', // 8 grey
  '#f8fafc', // 9 white
];
const GOLD = '#c9a227';
const SILVER = '#cbd5e1';

/** 4-band resistor colour code (digit, digit, multiplier, tolerance). */
export function resistorBands(ohms: number): [string, string, string, string] {
  if (!Number.isFinite(ohms) || ohms <= 0) return [BAND_COLORS[0]!, BAND_COLORS[0]!, BAND_COLORS[0]!, GOLD];
  let exp = Math.floor(Math.log10(ohms)) - 1;
  let scaled = Math.round(ohms / Math.pow(10, exp));
  if (scaled >= 100) {
    scaled = Math.round(scaled / 10);
    exp += 1;
  }
  const d1 = Math.floor(scaled / 10) % 10;
  const d2 = scaled % 10;
  let mult: string;
  if (exp >= 0 && exp <= 9) mult = BAND_COLORS[exp]!;
  else if (exp === -1) mult = GOLD;
  else if (exp === -2) mult = SILVER;
  else mult = BAND_COLORS[0]!;
  return [BAND_COLORS[d1]!, BAND_COLORS[d2]!, mult, GOLD];
}

export const LED_COLORS: Record<string, string> = {
  red: '#ef4444',
  green: '#22c55e',
  cyan: '#22d3ee',
  amber: '#f59e0b',
  blue: '#3b82f6',
  white: '#f8fafc',
  yellow: '#facc15',
  orange: '#fb923c',
  ir: '#7f1d3a',
  uv: '#a855f7',
};

export function ledColor(name: unknown): string {
  return LED_COLORS[String(name ?? 'cyan')] ?? LED_COLORS.cyan!;
}

/**
 * Voltage → colour ramp (cool blue = 0V, cyan, green, amber, red = max rail). Returns `[r,g,b]` 0..1.
 * Negative voltages ramp towards magenta so AC / bipolar nets are visually distinct.
 */
export function voltageRgb(v: number, vmax: number): [number, number, number] {
  const max = Math.max(vmax, 1e-6);
  if (!Number.isFinite(v)) return [0.4, 0.4, 0.4];
  if (v < -0.05) {
    const t = Math.min(1, -v / max);
    return [0.3 + 0.6 * t, 0.2, 0.7 + 0.2 * t];
  }
  const t = Math.max(0, Math.min(1, v / max));
  const stops: Array<[number, [number, number, number]]> = [
    [0, [0.2, 0.35, 0.75]],
    [0.33, [0.1, 0.8, 0.85]],
    [0.66, [0.95, 0.8, 0.2]],
    [1, [0.95, 0.25, 0.2]],
  ];
  for (let i = 1; i < stops.length; i++) {
    const [t1, c1] = stops[i]!;
    const [t0, c0] = stops[i - 1]!;
    if (t <= t1) {
      const f = (t - t0) / (t1 - t0);
      return [c0[0] + (c1[0] - c0[0]) * f, c0[1] + (c1[1] - c0[1]) * f, c0[2] + (c1[2] - c0[2]) * f];
    }
  }
  return stops[stops.length - 1]![1];
}

// ---------------------------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------------------------

export interface PolylineMetrics {
  /** cumulative arc length at each vertex (scene units), first value 0 */
  cum: number[];
  total: number;
}

export function polylineMetrics(points: Point[]): PolylineMetrics {
  const cum = [0];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y) / GRID_SIZE;
    cum.push(total);
  }
  return { cum, total };
}

/** Position (world coords) at arc-length `s` (scene units) along the polyline; clamps to ends. */
export function pointAlong(points: Point[], m: PolylineMetrics, s: number): Point {
  if (points.length === 0) return { x: 0, y: 0 };
  if (s <= 0 || points.length === 1) return points[0]!;
  if (s >= m.total) return points[points.length - 1]!;
  let i = 1;
  while (i < m.cum.length - 1 && m.cum[i]! < s) i++;
  const s0 = m.cum[i - 1]!;
  const s1 = m.cum[i]!;
  const f = s1 > s0 ? (s - s0) / (s1 - s0) : 0;
  const a = points[i - 1]!;
  const b = points[i]!;
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
}

export interface BodyExtents {
  /** half sizes in scene units */
  hx: number;
  hz: number;
}

/** Body footprint for chips/boards: pins sit on the box edge, so inset by half a grid cell. */
export function bodyExtents(def: ComponentDefinition): BodyExtents {
  const maxX = Math.max(0, ...def.pins.map((p) => Math.abs(p.dx)));
  const maxY = Math.max(0, ...def.pins.map((p) => Math.abs(p.dy)));
  const halfW = def.width / 2;
  const halfH = def.height / 2;
  const hxWorld = Math.max(10, Math.min(halfW, maxX > 0 ? Math.max(maxX, halfW * 0.5) : halfW) - 10);
  const hzWorld = Math.max(10, halfH - 5);
  void maxY;
  return { hx: U(hxWorld), hz: U(hzWorld) };
}

/** Bounding half-extents (scene units) used for selection outlines and drag hit-boxes. */
export function selectionBox(def: ComponentDefinition): { cx: number; cz: number; hx: number; hz: number } {
  const xs = def.pins.map((p) => p.dx);
  const ys = def.pins.map((p) => p.dy);
  const minX = Math.min(-def.width / 2, ...xs);
  const maxX = Math.max(def.width / 2, ...xs);
  const minY = Math.min(-def.height / 2, ...ys);
  const maxY = Math.max(def.height / 2, ...ys);
  return {
    cx: U((minX + maxX) / 2),
    cz: U((minY + maxY) / 2),
    hx: U((maxX - minX) / 2) + 0.4,
    hz: U((maxY - minY) / 2) + 0.4,
  };
}

/** World-space bounds of the entire document (components + wires) with a margin, for the PCB substrate. */
export function documentBounds(
  comps: Array<{ x: number; y: number; def: ComponentDefinition }>,
  wires: Array<{ points: Point[] }>,
  marginUnits = 3,
): { minX: number; maxX: number; minZ: number; maxZ: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const grow = (x: number, z: number, r = 0) => {
    minX = Math.min(minX, x - r);
    maxX = Math.max(maxX, x + r);
    minZ = Math.min(minZ, z - r);
    maxZ = Math.max(maxZ, z + r);
  };
  for (const c of comps) {
    const r = U(Math.max(c.def.width, c.def.height) / 2 + 20);
    grow(U(c.x), U(c.y), r);
  }
  for (const w of wires) for (const p of w.points) grow(U(p.x), U(p.y));
  if (!Number.isFinite(minX)) return { minX: -10, maxX: 10, minZ: -8, maxZ: 8 };
  return {
    minX: Math.floor(minX - marginUnits),
    maxX: Math.ceil(maxX + marginUnits),
    minZ: Math.floor(minZ - marginUnits),
    maxZ: Math.ceil(maxZ + marginUnits),
  };
}

export function formatEngineering(val: number, unit: string): string {
  const a = Math.abs(val);
  if (!Number.isFinite(val)) return `-- ${unit}`;
  if (a === 0) return `0 ${unit}`;
  if (a >= 1e6) return `${(val / 1e6).toFixed(2)} M${unit}`;
  if (a >= 1e3) return `${(val / 1e3).toFixed(2)} k${unit}`;
  if (a >= 1) return `${val.toFixed(2)} ${unit}`;
  if (a >= 1e-3) return `${(val * 1e3).toFixed(2)} m${unit}`;
  if (a >= 1e-6) return `${(val * 1e6).toFixed(2)} µ${unit}`;
  return `${(val * 1e9).toFixed(2)} n${unit}`;
}
