export const GRID_SIZE = 20;

export type LogicValue = '0' | '1' | 'X' | 'Z';

import type {
  FpgaBoardProfileId,
  FpgaPinBinding,
  VerilogPortDecl,
} from './fpga/boards.ts';
import type { CustomIcDefinition } from './customIc/types.ts';

export type PinDomain = 'analog' | 'digital' | 'power' | 'mixed';

export type PinDirection = 'in' | 'out' | 'bidir';

export type LedColor =
  | 'red'
  | 'green'
  | 'cyan'
  | 'amber'
  | 'blue'
  | 'white'
  | 'yellow'
  | 'orange'
  | 'ir'
  | 'uv';

export type WaveformType = 'sine' | 'square' | 'triangle' | 'sawtooth' | 'pulse';

export type ComponentCategory =
  | 'power'
  | 'protection'
  | 'passive'
  | 'magnetics'
  | 'semiconductor'
  | 'analog_ic'
  | 'digital'
  | 'interface'
  | 'motor'
  | 'programmable'
  | 'custom';

export type ComponentType =
  | 'ground'
  | 'dc_source'
  | 'current_source'
  | 'func_gen'
  | 'battery'
  | 'solar_cell'
  | 'fuse'
  | 'ptc_fuse'
  | 'breaker'
  | 'tvs_diode'
  | 'resistor'
  | 'potentiometer'
  | 'ldr'
  | 'thermistor'
  | 'varistor'
  | 'res_array'
  | 'capacitor'
  | 'inductor'
  | 'transformer'
  | 'transformer_ct'
  | 'coupled_inductor'
  | 'solenoid'
  | 'switch_spst'
  | 'pushbutton'
  | 'relay'
  | 'dip_switch4'
  | 'rotary_switch'
  | 'keypad_4x4'
  | 'diode'
  | 'led'
  | 'zener'
  | 'photodiode'
  | 'varactor'
  | 'tunnel_diode'
  | 'bridge_rectifier'
  | 'npn_bjt'
  | 'pnp_bjt'
  | 'darlington_npn'
  | 'nmos'
  | 'pmos'
  | 'nmos_depletion'
  | 'jfet_n'
  | 'igbt'
  | 'scr'
  | 'triac'
  | 'diac'
  | 'opamp'
  | 'comparator'
  | 'inamp'
  | 'timer_555'
  | 'ldo_reg'
  | 'buck_conv'
  | 'boost_conv'
  | 'charge_pump'
  | 'adc_ic'
  | 'dac_ic'
  | 'digipot'
  | 'xtal_osc'
  | 'pll'
  | 'clock'
  | 'logic_in'
  | 'logic_probe'
  | 'pull_bus'
  | 'level_shifter'
  | 'buffer_tristate'
  | 'optocoupler'
  | 'transceiver_bus'
  | 'usb_uart'
  | 'gate_and'
  | 'gate_nand'
  | 'gate_or'
  | 'gate_nor'
  | 'gate_xor'
  | 'gate_not'
  | 'dff'
  | 'jkff'
  | 'counter4'
  | 'mux4'
  | 'seven_seg'
  | 'lcd_16x2'
  | 'dc_motor'
  | 'stepper_motor'
  | 'servo_motor'
  | 'fpga'
  | 'mcu_rv32'
  | 'mcu_avr'
  | 'mcu_rp2040'
  | 'custom_ic'
  | 'dmm';

export interface PinDef {
  id: string;
  label: string;
  /** Local offset relative to component center at rotation 0 (multiple of GRID_SIZE) */
  dx: number;
  dy: number;
  domain: PinDomain;
  direction: PinDirection;
}

export type PropValue = number | string | boolean;

export interface PropSchema {
  key: string;
  label: string;
  kind: 'number' | 'select' | 'boolean' | 'range' | 'code';
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<{ label: string; value: string }>;
}

export interface ComponentDefinition {
  type: ComponentType;
  name: string;
  shortName: string;
  category: ComponentCategory;
  description: string;
  width: number;
  height: number;
  pins: PinDef[];
  defaultProps: Record<string, PropValue>;
  propSchemas: PropSchema[];
}

export interface PlacedComponent {
  id: string;
  type: ComponentType;
  label: string;
  /** World X snapped to GRID_SIZE */
  x: number;
  /** World Y snapped to GRID_SIZE */
  y: number;
  /** Rotation in degrees: 0 | 90 | 180 | 270 */
  rotation: 0 | 90 | 180 | 270;
  props: Record<string, PropValue>;
}

export interface Point {
  x: number;
  y: number;
}

export interface WireSegment {
  id: string;
  /** Orthogonal polyline vertices in world coordinates (snapped to GRID_SIZE) */
  points: Point[];
}

export interface ProbeChannel {
  id: string;
  label: string;
  color: string;
  /** Target net identifier ("componentId:pinId" or "wire:wireId") */
  targetKey: string | null;
  enabled: boolean;
  vDiv: number;
  offset: number;
}

export interface CircuitDocument {
  version: 1;
  name: string;
  components: PlacedComponent[];
  wires: WireSegment[];
  probes: ProbeChannel[];
  /** Bundled Custom IC definitions so shared `.circuit.json` files are self-contained */
  customIcs?: Record<string, CustomIcDefinition>;
}

export interface NetDiagnostic {
  severity: 'info' | 'warn' | 'error';
  message: string;
  componentId?: string;
}

export interface CompiledNetlist {
  nodeCount: number;
  hasGround: boolean;
  /** Maps "componentId:pinId" -> MNA/digital node index (0 is ground) */
  pinToNode: Record<string, number>;
  /** Maps wireId -> node index */
  wireToNode: Record<string, number>;
  /** Maps node index -> list of connected "componentId:pinId" */
  nodePins: string[][];
  /** Junction coordinates (world grid points where 3+ wire branches or pins meet) */
  junctions: Point[];
  diagnostics: NetDiagnostic[];
}

/** Live digital multimeter display state (see `src/engine/models/dmm.ts`). */
export interface DmmTelemetry {
  mode: string;
  /** Short annunciator for the mode, e.g. "DC V", "Ω", "CAP" */
  label: string;
  /** Displayed value in SI base units of `baseUnit` (after REL / HOLD / MIN-MAX); 0 when overloaded */
  value: number;
  baseUnit: string;
  /** LCD digits only, e.g. "5.002", "OL" */
  text: string;
  /** Scaled unit string shown beside the digits, e.g. "mV", "kΩ", "µA" */
  unit: string;
  /** Selected range full-scale label, e.g. "6 V" */
  range: string;
  rangeIdx: number;
  auto: boolean;
  overload: boolean;
  beeping: boolean;
  fuseBlown: boolean;
  hold: boolean;
  rel: boolean;
  minMax: 'off' | 'max' | 'min';
  /** Secondary display line (frequency / DC component / min-max / burden …) */
  secondary: string;
  /** Un-modified (pre REL/HOLD) measurement in base units */
  raw: number;
  /** Detected frequency of the vp-com signal (Hz, 0 if none) */
  frequency: number;
  duty: number;
}

export interface ComponentTelemetry {
  pinCurrents: number[];
  dmm?: DmmTelemetry;
  powerWatts: number;
  brightness?: number;
  overloaded?: boolean;
  burnedOut?: boolean;
  failureReason?: string;
  motorRpm?: number;
  socPct?: number;
  latchState?: string;
  relayClosed?: boolean;
  /** Colour an addressable LED is showing (#rrggbb), once a sketch has sent it data */
  rgb?: string;
  lcdLines?: [string, string];
  /** Picture on an OLED, character LCD or LED matrix */
  display?: import('./protocol/display.ts').DeviceDisplay;
  logicStates?: Record<string, LogicValue>;
  scriptError?: string;
}

export interface McuRegisterEntry {
  /** Peripheral / bank grouping shown in the Register Inspector (e.g. "Timer/Counter 1") */
  group: string;
  name: string;
  /** Memory-mapped address, or -1 for core-internal registers with no address */
  addr: number;
  width: 8 | 16 | 32;
  value: number;
}

export interface McuTelemetry {
  pc: number;
  cycles: number;
  registers: number[];
  /** Full architectural + peripheral register file (side-effect-free snapshot) */
  regMap?: McuRegisterEntry[];
  gpioDir: number;
  gpioOut: number;
  gpioIn: number;
  pwmDuty: number[];
  adcValues: number[];
  uartOutput: string;
  /** The same lines as `uartOutput`, each with the simulated time its first character was sent */
  uartLog?: Array<{ t: number; text: string }>;
  compiled: boolean;
  compileErrors: Array<{ line: number; col: number; message: string }>;
  instructionCount: number;
  disassembly: string[];
  mode: 'c' | 'asm' | 'hex' | 'elf' | 'bin';
  arch?: string;
  firmwareName?: string;
}

export interface FpgaTelemetry {
  compiled: boolean;
  compileErrors: Array<{ line: number; col: number; message: string }>;
  /** Ignored or suspicious constructs and ports left unconnected */
  compileWarnings?: Array<{ line: number; col: number; message: string }>;
  moduleName: string;
  boardProfile: FpgaBoardProfileId;
  bankAVccio: number;
  bankBVccio: number;
  lutCount: number;
  ffCount: number;
  netCount: number;
  regValues: Record<string, number>;
  pinStates: Record<string, LogicValue>;
  ports: VerilogPortDecl[];
  pinBindings: FpgaPinBinding[];
  onboardSwitches: number;
  onboardLeds: number;
  /** Lines printed by $display / $write / $monitor */
  displayLog?: string[];
}

export interface ProbeSampleFrame {
  t: number;
  /** Voltage per probe channel (4 channels, NaN if disconnected) */
  voltages: [number, number, number, number];
}

export interface LogicChannelMeta {
  /** Net target identifier ("componentId:pinId") */
  key: string;
  /** Human-readable net signal name e.g. "U1.D2" */
  label: string;
  /** Pin ID hint for bus auto-detection (e.g. "d2", "clk", "sda") */
  pinId: string;
  /** Compiled MNA netlist node index */
  node: number;
}

export interface LogicSampleEvent {
  t: number;
  /** Bitmask over LogicChannelMeta indices (bit i = digital 0/1 level of channel i) */
  bits: number;
}

export interface DecodedProtocolPacket {
  id: string;
  protocol: 'UART' | 'I2C' | 'SPI';
  tStart: number;
  tEnd: number;
  summary: string;
  details: string;
  channelLabel: string;
  severity: 'ok' | 'warn';
  bytes?: number[];
}

export interface LogicChannelMapping {
  uartTx: string | null;
  uartRx: string | null;
  uartBaud: number;
  i2cScl: string | null;
  i2cSda: string | null;
  spiClk: string | null;
  spiMosi: string | null;
  spiMiso: string | null;
  spiCs: string | null;
  spiCpol: 0 | 1;
  spiCpha: 0 | 1;
}

export interface SimSnapshot {
  simTime: number;
  stepCount: number;
  converged: boolean;
  nrIterations: number;
  /** Voltages indexed by node index (length = nodeCount) */
  nodeVoltages: Float64Array;
  /** Signed current per wire segment (length = wires.length) */
  wireCurrents: Float64Array;
  componentTelemetry: Record<string, ComponentTelemetry>;
  mcuStates: Record<string, McuTelemetry>;
  fpgaStates: Record<string, FpgaTelemetry>;
  probeFrames: ProbeSampleFrame[];
  diagnostics: NetDiagnostic[];
}
