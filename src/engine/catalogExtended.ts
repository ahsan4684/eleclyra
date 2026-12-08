import { DMM_COMPONENT_DEF } from './catalogDmm.ts';
import type { ComponentDefinition, ComponentType } from './types.ts';

type ExtendedComponentTypes = Exclude<
  ComponentType,
  | 'ground'
  | 'dc_source'
  | 'func_gen'
  | 'resistor'
  | 'potentiometer'
  | 'capacitor'
  | 'inductor'
  | 'switch_spst'
  | 'pushbutton'
  | 'relay'
  | 'diode'
  | 'led'
  | 'zener'
  | 'npn_bjt'
  | 'pnp_bjt'
  | 'nmos'
  | 'pmos'
  | 'opamp'
  | 'clock'
  | 'logic_in'
  | 'logic_probe'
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
  | 'fpga'
  | 'mcu_rv32'
  | 'mcu_avr'
  | 'mcu_rp2040'
  | 'custom_ic'
>;

export const EXTENDED_COMPONENT_CATALOG: Record<ExtendedComponentTypes, ComponentDefinition> = {
  dmm: DMM_COMPONENT_DEF,

  current_source: {
    type: 'current_source',
    name: 'DC Current Source',
    shortName: 'ISRC',
    category: 'power',
    description: 'Constant current generator forcing regulated mA/A through load branches.',
    width: 60,
    height: 80,
    pins: [
      { id: 'pos', label: '+', dx: 0, dy: -40, domain: 'power', direction: 'out' },
      { id: 'neg', label: '-', dx: 0, dy: 40, domain: 'power', direction: 'in' },
    ],
    defaultProps: { current: 0.02 },
    propSchemas: [
      { key: 'current', label: 'Current', kind: 'number', unit: 'A', min: -20, max: 20, step: 0.005 },
    ],
  },

  battery: {
    type: 'battery',
    name: 'Battery Cell (Rechargeable)',
    shortName: 'BAT',
    category: 'power',
    description: 'Electrochemical cell (Alkaline/Li-Ion/LiPo/Pb) with live SoC% curve & internal ESR.',
    width: 60,
    height: 80,
    pins: [
      { id: 'pos', label: '+', dx: 0, dy: -40, domain: 'power', direction: 'out' },
      { id: 'neg', label: '-', dx: 0, dy: 40, domain: 'power', direction: 'in' },
    ],
    defaultProps: { chemistry: 'li_ion', voltage: 3.7, capacityMah: 2200, socPct: 95 },
    propSchemas: [
      {
        key: 'chemistry',
        label: 'Chemistry',
        kind: 'select',
        options: [
          { label: 'Li-Ion 18650 (3.7V)', value: 'li_ion' },
          { label: 'LiPo 1S (3.7V)', value: 'lipo' },
          { label: 'Alkaline AA (1.5V)', value: 'alkaline' },
          { label: 'Lead-Acid (12V)', value: 'lead_acid' },
          { label: 'Primary Lithium Coin / CR123 (3.0V)', value: 'li_primary' },
          { label: 'NiMH (1.2V/cell)', value: 'nimh' },
          { label: 'LiFePO4 (3.2V/cell)', value: 'lifepo4' },
        ],
      },
      { key: 'nominalV', label: 'Nominal Voltage', kind: 'number', unit: 'V', min: 0.5, max: 60, step: 0.1 },
      { key: 'rInternal', label: 'Internal Resistance', kind: 'number', unit: 'Ω', min: 0.005, max: 100, step: 0.005 },
      { key: 'capacityMah', label: 'Capacity', kind: 'number', unit: 'mAh', min: 10, max: 100000, step: 50 },
      { key: 'socPct', label: 'Initial SoC', kind: 'range', unit: '%', min: 1, max: 100, step: 1 },
    ],
  },

  solar_cell: {
    type: 'solar_cell',
    name: 'Photovoltaic Solar Cell',
    shortName: 'PV',
    category: 'power',
    description: 'Shockley diode + irradiance-proportional photocurrent panel.',
    width: 80,
    height: 80,
    pins: [
      { id: 'pos', label: '+', dx: -40, dy: 0, domain: 'power', direction: 'out' },
      { id: 'neg', label: '-', dx: 40, dy: 0, domain: 'power', direction: 'in' },
    ],
    defaultProps: { irradiance: 800, voc: 6.0, isc: 0.45 },
    propSchemas: [
      { key: 'irradiance', label: 'Irradiance', kind: 'range', unit: 'W/m²', min: 0, max: 1200, step: 25 },
      { key: 'voc', label: 'Open-Circuit Voc', kind: 'number', unit: 'V', min: 0.5, max: 48, step: 0.5 },
      { key: 'isc', label: 'Short-Circuit Isc', kind: 'number', unit: 'A', min: 0.01, max: 15, step: 0.05 },
    ],
  },

  fuse: {
    type: 'fuse',
    name: 'Cartridge Fuse (I²t)',
    shortName: 'FUSE',
    category: 'protection',
    description: 'Thermal I²t fast-blow overcurrent protection element.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: '1', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'b', label: '2', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { ratingAmps: 1.0, i2tLimit: 0.05, resistance: 0.04 },
    propSchemas: [
      { key: 'ratingAmps', label: 'Rated Current', kind: 'number', unit: 'A', min: 0.05, max: 50, step: 0.1 },
      { key: 'i2tLimit', label: 'Melt I²t', kind: 'number', unit: 'A²s', min: 0.001, max: 20, step: 0.01 },
    ],
  },

  ptc_fuse: {
    type: 'ptc_fuse',
    name: 'PTC Resettable Polyfuse',
    shortName: 'PTC',
    category: 'protection',
    description: 'Polymer positive-temperature self-resetting overcurrent protector.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: '1', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'b', label: '2', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { holdAmps: 0.5, tripAmps: 1.0, resistance: 0.12 },
    propSchemas: [
      { key: 'holdAmps', label: 'Hold Current', kind: 'number', unit: 'A', min: 0.05, max: 20, step: 0.05 },
      { key: 'tripAmps', label: 'Trip Current', kind: 'number', unit: 'A', min: 0.1, max: 40, step: 0.1 },
    ],
  },

  breaker: {
    type: 'breaker',
    name: 'Circuit Breaker (Resettable)',
    shortName: 'CB',
    category: 'protection',
    description: 'Latching magnetic/thermal breaker; click on canvas to reset after trip.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: 'LINE', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'b', label: 'LOAD', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { tripAmps: 2.0, tripped: false, resistance: 0.03 },
    propSchemas: [
      { key: 'tripAmps', label: 'Trip Threshold', kind: 'number', unit: 'A', min: 0.25, max: 100, step: 0.25 },
      { key: 'tripped', label: 'Tripped State', kind: 'boolean' },
    ],
  },

  tvs_diode: {
    type: 'tvs_diode',
    name: 'TVS Surge Suppressor',
    shortName: 'TVS',
    category: 'protection',
    description: 'Fast clamping transient voltage suppressor for ESD & inductive kicks.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'k', label: 'K', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { vBreakdown: 15, bidirectional: true },
    propSchemas: [
      { key: 'vBreakdown', label: 'Clamp Voltage', kind: 'number', unit: 'V', min: 3.3, max: 600, step: 0.5 },
      { key: 'bidirectional', label: 'Bidirectional', kind: 'boolean' },
    ],
  },

  ldr: {
    type: 'ldr',
    name: 'Photoresistor (LDR)',
    shortName: 'LDR',
    category: 'passive',
    description: 'CdS light-dependent resistor whose resistance falls inversely with ambient lux.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: '1', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'b', label: '2', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { lux: 250, rDark: 1000000, gamma: 0.7 },
    propSchemas: [
      { key: 'lux', label: 'Illuminance', kind: 'range', unit: 'lx', min: 1, max: 5000, step: 10 },
      { key: 'rDark', label: 'Dark R (10 lx ref)', kind: 'number', unit: 'Ω', min: 1000, max: 5000000, step: 1000 },
    ],
  },

  thermistor: {
    type: 'thermistor',
    name: 'Thermistor (NTC/PTC)',
    shortName: 'THERM',
    category: 'passive',
    description: 'Steinhart-Hart Beta-curve temperature sensor with self-heating feedback.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: '1', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'b', label: '2', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { thermType: 'ntc', r25: 10000, beta: 3950, temperatureC: 25 },
    propSchemas: [
      {
        key: 'thermType',
        label: 'Type',
        kind: 'select',
        options: [
          { label: 'NTC (Neg Temp Coeff)', value: 'ntc' },
          { label: 'PTC (Pos Temp Coeff)', value: 'ptc' },
        ],
      },
      { key: 'temperatureC', label: 'Ambient Temp', kind: 'range', unit: '°C', min: -40, max: 150, step: 1 },
      { key: 'r25', label: 'R @ 25°C', kind: 'number', unit: 'Ω', min: 10, max: 1000000, step: 100 },
      { key: 'beta', label: 'Beta (B)', kind: 'number', unit: 'K', min: 1500, max: 6000, step: 50 },
    ],
  },

  varistor: {
    type: 'varistor',
    name: 'Metal Oxide Varistor (MOV)',
    shortName: 'MOV',
    category: 'passive',
    description: 'Non-linear I-V surge absorber protecting AC/DC rails above clamp threshold.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: '1', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'b', label: '2', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { vClamp: 18, alpha: 18 },
    propSchemas: [
      { key: 'vClamp', label: 'Varistor Voltage', kind: 'number', unit: 'V', min: 5, max: 1000, step: 1 },
      { key: 'alpha', label: 'Exponent α', kind: 'number', min: 4, max: 40, step: 1 },
    ],
  },

  res_array: {
    type: 'res_array',
    name: '4x Resistor Network',
    shortName: 'RN4',
    category: 'passive',
    description: '8-pin DIP quad matched isolated resistor array.',
    width: 80,
    height: 120,
    pins: [
      { id: 'a1', label: '1A', dx: -40, dy: -40, domain: 'analog', direction: 'bidir' },
      { id: 'a2', label: '2A', dx: -40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'a3', label: '3A', dx: -40, dy: 20, domain: 'analog', direction: 'bidir' },
      { id: 'a4', label: '4A', dx: -40, dy: 40, domain: 'analog', direction: 'bidir' },
      { id: 'b1', label: '1B', dx: 40, dy: -40, domain: 'analog', direction: 'bidir' },
      { id: 'b2', label: '2B', dx: 40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'b3', label: '3B', dx: 40, dy: 20, domain: 'analog', direction: 'bidir' },
      { id: 'b4', label: '4B', dx: 40, dy: 40, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { resistance: 10000 },
    propSchemas: [
      { key: 'resistance', label: 'Per-Element R', kind: 'number', unit: 'Ω', min: 10, max: 1000000, step: 100 },
    ],
  },

  transformer: {
    type: 'transformer',
    name: 'Step-Up/Down Transformer',
    shortName: 'XFMR',
    category: 'magnetics',
    description: '2-winding mutually coupled iron/ferrite transformer with programmable turns ratio.',
    width: 80,
    height: 80,
    pins: [
      { id: 'p1', label: 'P1', dx: -40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'p2', label: 'P2', dx: -40, dy: 20, domain: 'analog', direction: 'bidir' },
      { id: 's1', label: 'S1', dx: 40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 's2', label: 'S2', dx: 40, dy: 20, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { primaryInductance: 0.25, turnsRatio: 0.5, couplingK: 0.995 },
    propSchemas: [
      { key: 'turnsRatio', label: 'Turns Ratio (Ns/Np)', kind: 'number', min: 0.05, max: 20, step: 0.05 },
      { key: 'primaryInductance', label: 'Primary L1', kind: 'number', unit: 'H', min: 1e-4, max: 10, step: 0.05 },
      { key: 'couplingK', label: 'Coupling k', kind: 'range', min: 0.5, max: 0.999, step: 0.005 },
    ],
  },

  transformer_ct: {
    type: 'transformer_ct',
    name: 'Center-Tap Transformer',
    shortName: 'CT-XF',
    category: 'magnetics',
    description: 'Split-secondary center-tapped transformer for bipolar & full-wave rectifiers.',
    width: 80,
    height: 120,
    pins: [
      { id: 'p1', label: 'P1', dx: -40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'p2', label: 'P2', dx: -40, dy: 20, domain: 'analog', direction: 'bidir' },
      { id: 's1', label: 'S1', dx: 40, dy: -40, domain: 'analog', direction: 'bidir' },
      { id: 'ct', label: 'CT', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 's2', label: 'S2', dx: 40, dy: 40, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { primaryInductance: 0.25, turnsRatio: 0.5, couplingK: 0.995 },
    propSchemas: [
      { key: 'turnsRatio', label: 'Total Ratio (Ns/Np)', kind: 'number', min: 0.05, max: 20, step: 0.05 },
      { key: 'primaryInductance', label: 'Primary L1', kind: 'number', unit: 'H', min: 1e-4, max: 10, step: 0.05 },
    ],
  },

  coupled_inductor: {
    type: 'coupled_inductor',
    name: 'Coupled Inductor / Choke',
    shortName: 'CM-CH',
    category: 'magnetics',
    description: 'Dual coupled windings (SEPIC, Flyback, or Common-Mode Choke).',
    width: 80,
    height: 80,
    pins: [
      { id: 'p1', label: '1A', dx: -40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'p2', label: '1B', dx: -40, dy: 20, domain: 'analog', direction: 'bidir' },
      { id: 's1', label: '2A', dx: 40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 's2', label: '2B', dx: 40, dy: 20, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { primaryInductance: 100e-6, turnsRatio: 1.0, couplingK: 0.98 },
    propSchemas: [
      { key: 'primaryInductance', label: 'Inductance', kind: 'number', unit: 'H', min: 1e-7, max: 1, step: 10e-6 },
      { key: 'couplingK', label: 'Coupling k', kind: 'range', min: 0.1, max: 0.999, step: 0.01 },
    ],
  },

  solenoid: {
    type: 'solenoid',
    name: 'Electromagnetic Solenoid',
    shortName: 'SOL',
    category: 'magnetics',
    description: 'Inductive linear plunger actuator with winding DCR & inductive flyback.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: '+', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'b', label: '-', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { inductance: 25e-3, dcr: 12, coreType: 'ferrite', iSat: 2.0 },
    propSchemas: [
      { key: 'inductance', label: 'Coil L', kind: 'number', unit: 'H', min: 1e-4, max: 1, step: 1e-3 },
      { key: 'dcr', label: 'Coil DCR', kind: 'number', unit: 'Ω', min: 1, max: 500, step: 1 },
    ],
  },

  photodiode: {
    type: 'photodiode',
    name: 'Photodiode',
    shortName: 'PD',
    category: 'semiconductor',
    description: 'Optical-to-current PN photodiode sensitive to incident lux.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'k', label: 'K', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { irradiance: 500, vf: 0.65 },
    propSchemas: [
      { key: 'irradiance', label: 'Light Level', kind: 'range', unit: 'W/m²', min: 0, max: 1200, step: 25 },
    ],
  },

  varactor: {
    type: 'varactor',
    name: 'Varactor Tuning Diode',
    shortName: 'VCAP',
    category: 'semiconductor',
    description: 'Voltage-variable depletion capacitance diode C(Vr) for RF VCOs & PLLs.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'k', label: 'K', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { cZeroPf: 47, vj: 0.7, m: 0.5 },
    propSchemas: [
      { key: 'cZeroPf', label: 'C0 (0V)', kind: 'number', unit: 'pF', min: 1, max: 2000, step: 1 },
      { key: 'm', label: 'Grading m', kind: 'number', min: 0.2, max: 2.0, step: 0.05 },
    ],
  },

  tunnel_diode: {
    type: 'tunnel_diode',
    name: 'Tunnel (Esaki) Diode',
    shortName: 'TD',
    category: 'semiconductor',
    description: 'Quantum-tunneling NDR negative-differential-resistance diode.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'k', label: 'K', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { iPeak: 0.01, vPeak: 0.065 },
    propSchemas: [
      { key: 'iPeak', label: 'Peak Current Ip', kind: 'number', unit: 'A', min: 0.001, max: 0.1, step: 0.001 },
      { key: 'vPeak', label: 'Peak Voltage Vp', kind: 'number', unit: 'V', min: 0.03, max: 0.15, step: 0.005 },
    ],
  },

  bridge_rectifier: {
    type: 'bridge_rectifier',
    name: 'Full-Wave Bridge Rectifier',
    shortName: 'BRG',
    category: 'semiconductor',
    description: '4-diode Shockley full-wave bridge module (AC1/AC2 -> +/- DC).',
    width: 80,
    height: 80,
    pins: [
      { id: 'ac1', label: '~1', dx: -40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'ac2', label: '~2', dx: -40, dy: 20, domain: 'analog', direction: 'bidir' },
      { id: 'pos', label: '+', dx: 40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'neg', label: '-', dx: 40, dy: 20, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { vf: 0.7 },
    propSchemas: [
      { key: 'vf', label: 'Diode Vf', kind: 'number', unit: 'V', min: 0.2, max: 1.2, step: 0.05 },
    ],
  },

  darlington_npn: {
    type: 'darlington_npn',
    name: 'Darlington NPN (TIP122)',
    shortName: 'DARL',
    category: 'semiconductor',
    description: 'Dual cascaded high-gain BJT pair (β > 1000, Vbe_on ≈ 1.3V).',
    width: 80,
    height: 80,
    pins: [
      { id: 'b', label: 'B', dx: -40, dy: 0, domain: 'analog', direction: 'in' },
      { id: 'c', label: 'C', dx: 20, dy: -40, domain: 'analog', direction: 'bidir' },
      { id: 'e', label: 'E', dx: 20, dy: 40, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { beta: 2500, maxPower: 2.0 },
    propSchemas: [
      { key: 'beta', label: 'Combined Beta', kind: 'number', min: 200, max: 20000, step: 100 },
      { key: 'maxPower', label: 'Power Rating', kind: 'number', unit: 'W', min: 0.5, max: 100, step: 0.5 },
    ],
  },

  nmos_depletion: {
    type: 'nmos_depletion',
    name: 'Depletion-Mode NMOS',
    shortName: 'DNMOS',
    category: 'semiconductor',
    description: 'Normally-ON depletion N-MOSFET conducting at Vgs=0V (Vth < 0).',
    width: 80,
    height: 80,
    pins: [
      { id: 'g', label: 'G', dx: -40, dy: 0, domain: 'analog', direction: 'in' },
      { id: 'd', label: 'D', dx: 20, dy: -40, domain: 'analog', direction: 'bidir' },
      { id: 's', label: 'S', dx: 20, dy: 40, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { vth: -2.0, kp: 0.1, maxPower: 1.0 },
    propSchemas: [
      { key: 'vth', label: 'Pinch-off Vth', kind: 'number', unit: 'V', min: -8, max: -0.2, step: 0.2 },
      { key: 'kp', label: 'Gain Kp', kind: 'number', unit: 'A/V²', min: 0.005, max: 2, step: 0.01 },
    ],
  },

  jfet_n: {
    type: 'jfet_n',
    name: 'N-Channel JFET',
    shortName: 'JFET',
    category: 'semiconductor',
    description: 'Low-noise junction FET with diode-protected gate junction & square-law channel.',
    width: 80,
    height: 80,
    pins: [
      { id: 'g', label: 'G', dx: -40, dy: 0, domain: 'analog', direction: 'in' },
      { id: 'd', label: 'D', dx: 20, dy: -40, domain: 'analog', direction: 'bidir' },
      { id: 's', label: 'S', dx: 20, dy: 40, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { vp: -2.5, idss: 0.01, maxPower: 0.625 },
    propSchemas: [
      { key: 'vp', label: 'Pinch-off Vp', kind: 'number', unit: 'V', min: -10, max: -0.4, step: 0.2 },
      { key: 'idss', label: 'Idss', kind: 'number', unit: 'A', min: 0.001, max: 0.2, step: 0.001 },
    ],
  },

  igbt: {
    type: 'igbt',
    name: 'Insulated Gate Bipolar (IGBT)',
    shortName: 'IGBT',
    category: 'semiconductor',
    description: 'High-power insulated-gate switch combining MOS gate drive & BJT Vce_sat.',
    width: 80,
    height: 80,
    pins: [
      { id: 'g', label: 'G', dx: -40, dy: 0, domain: 'analog', direction: 'in' },
      { id: 'c', label: 'C', dx: 20, dy: -40, domain: 'analog', direction: 'bidir' },
      { id: 'e', label: 'E', dx: 20, dy: 40, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { vth: 4.5, kp: 1.5, vceSat: 1.4, maxPower: 40 },
    propSchemas: [
      { key: 'vth', label: 'Gate Vth', kind: 'number', unit: 'V', min: 2, max: 8, step: 0.2 },
      { key: 'vceSat', label: 'Vce(sat)', kind: 'number', unit: 'V', min: 0.8, max: 3.5, step: 0.1 },
    ],
  },

  scr: {
    type: 'scr',
    name: 'Silicon Controlled Rectifier',
    shortName: 'SCR',
    category: 'semiconductor',
    description: 'Latching 4-layer PNPN thyristor triggered by gate pulse; holds until I < Ih.',
    width: 80,
    height: 80,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'k', label: 'K', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'g', label: 'G', dx: 0, dy: 40, domain: 'analog', direction: 'in' },
    ],
    defaultProps: { iGt: 0.002, iHold: 0.005, rGate: 220 },
    propSchemas: [
      { key: 'iGt', label: 'Gate Trigger Igt', kind: 'number', unit: 'A', min: 0.0002, max: 0.1, step: 0.0005 },
      { key: 'iHold', label: 'Holding Ih', kind: 'number', unit: 'A', min: 0.0005, max: 0.2, step: 0.001 },
    ],
  },

  triac: {
    type: 'triac',
    name: 'TRIAC AC Switch',
    shortName: 'TRIAC',
    category: 'semiconductor',
    description: 'Bidirectional AC thyristor triggering in positive or negative quadrants; zero-cross commutating.',
    width: 80,
    height: 80,
    pins: [
      { id: 'mt1', label: 'MT1', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'mt2', label: 'MT2', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'g', label: 'G', dx: 0, dy: 40, domain: 'analog', direction: 'in' },
    ],
    defaultProps: { iGt: 0.005, iHold: 0.01, rGate: 180 },
    propSchemas: [
      { key: 'iGt', label: 'Gate Trigger Igt', kind: 'number', unit: 'A', min: 0.0005, max: 0.1, step: 0.001 },
      { key: 'iHold', label: 'Holding Ih', kind: 'number', unit: 'A', min: 0.001, max: 0.2, step: 0.002 },
    ],
  },

  diac: {
    type: 'diac',
    name: 'DIAC Bidirectional Trigger',
    shortName: 'DIAC',
    category: 'semiconductor',
    description: 'Symmetrical breakover diode triggering TRIAC phase-control dimmer gates.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: '1', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'b', label: '2', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { vBreakover: 32, iHold: 0.002 },
    propSchemas: [
      { key: 'vBreakover', label: 'Breakover Vbo', kind: 'number', unit: 'V', min: 10, max: 100, step: 2 },
    ],
  },

  comparator: {
    type: 'comparator',
    name: 'Analog Comparator (Hysteresis)',
    shortName: 'COMP',
    category: 'analog_ic',
    description: 'Schmitt-hysteresis analog comparator driving rail-to-rail output stage.',
    width: 80,
    height: 100,
    pins: [
      { id: 'inp', label: '+', dx: -40, dy: -20, domain: 'analog', direction: 'in' },
      { id: 'inn', label: '-', dx: -40, dy: 20, domain: 'analog', direction: 'in' },
      { id: 'vcc', label: 'V+', dx: 0, dy: -50, domain: 'power', direction: 'in' },
      { id: 'vee', label: 'V-', dx: 0, dy: 50, domain: 'power', direction: 'in' },
      { id: 'out', label: 'OUT', dx: 40, dy: 0, domain: 'mixed', direction: 'out' },
    ],
    defaultProps: { hysteresisMv: 20 },
    propSchemas: [
      { key: 'hysteresisMv', label: 'Hysteresis', kind: 'number', unit: 'mV', min: 0, max: 500, step: 5 },
    ],
  },

  inamp: {
    type: 'inamp',
    name: 'Instrumentation Amplifier',
    shortName: 'INA',
    category: 'analog_ic',
    description: 'High-CMRR precision differential amplifier: Vout = G*(V+ - V-) + Vref.',
    width: 80,
    height: 100,
    pins: [
      { id: 'inp', label: '+', dx: -40, dy: -20, domain: 'analog', direction: 'in' },
      { id: 'inn', label: '-', dx: -40, dy: 20, domain: 'analog', direction: 'in' },
      { id: 'ref', label: 'REF', dx: 0, dy: 50, domain: 'analog', direction: 'in' },
      { id: 'out', label: 'OUT', dx: 40, dy: 0, domain: 'analog', direction: 'out' },
    ],
    defaultProps: { gain: 10, railV: 12 },
    propSchemas: [
      { key: 'gain', label: 'Gain', kind: 'number', min: 1, max: 1000, step: 1 },
      { key: 'railV', label: 'Supply ±V', kind: 'number', unit: 'V', min: 2, max: 24, step: 0.5 },
    ],
  },

  timer_555: {
    type: 'timer_555',
    name: 'NE555 Precision Timer IC',
    shortName: '555',
    category: 'analog_ic',
    description: 'Authentic internal 3x5kΩ divider, SR flip-flop, open-drain DISCH & push-pull OUT.',
    width: 100,
    height: 120,
    pins: [
      { id: 'gnd', label: 'GND', dx: -50, dy: 40, domain: 'power', direction: 'bidir' },
      { id: 'trig', label: 'TRIG', dx: -50, dy: -20, domain: 'analog', direction: 'in' },
      { id: 'thres', label: 'THRES', dx: -50, dy: 0, domain: 'analog', direction: 'in' },
      { id: 'ctrl', label: 'CTRL', dx: -50, dy: 20, domain: 'analog', direction: 'bidir' },
      { id: 'vcc', label: 'VCC', dx: 50, dy: -40, domain: 'power', direction: 'in' },
      { id: 'reset', label: 'RST', dx: 50, dy: -20, domain: 'digital', direction: 'in' },
      { id: 'disch', label: 'DISCH', dx: 50, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'out', label: 'OUT', dx: 50, dy: 40, domain: 'mixed', direction: 'out' },
    ],
    defaultProps: {},
    propSchemas: [],
  },

  ldo_reg: {
    type: 'ldo_reg',
    name: 'LDO Linear Voltage Regulator',
    shortName: 'LDO',
    category: 'analog_ic',
    description: 'Fixed/adjustable low-dropout linear regulator with dropout & thermal dissipation.',
    width: 80,
    height: 80,
    pins: [
      { id: 'in', label: 'VIN', dx: -40, dy: -20, domain: 'power', direction: 'in' },
      { id: 'en', label: 'EN', dx: -40, dy: 20, domain: 'digital', direction: 'in' },
      { id: 'out', label: 'VOUT', dx: 40, dy: 0, domain: 'power', direction: 'out' },
      { id: 'gnd', label: 'GND', dx: 0, dy: 40, domain: 'power', direction: 'bidir' },
    ],
    defaultProps: { vOut: 3.3, vDropout: 0.35 },
    propSchemas: [
      { key: 'vOut', label: 'Output Vout', kind: 'number', unit: 'V', min: 0.8, max: 24, step: 0.1 },
      { key: 'vDropout', label: 'Dropout Vdo', kind: 'number', unit: 'V', min: 0.05, max: 2.5, step: 0.05 },
    ],
  },

  buck_conv: {
    type: 'buck_conv',
    name: 'Step-Down Buck Converter',
    shortName: 'BUCK',
    category: 'analog_ic',
    description: 'High-efficiency DC-DC step-down converter module preserving Vin*Iin*η power balance.',
    width: 80,
    height: 80,
    pins: [
      { id: 'vin', label: 'VIN', dx: -40, dy: -20, domain: 'power', direction: 'in' },
      { id: 'en', label: 'EN', dx: -40, dy: 20, domain: 'digital', direction: 'in' },
      { id: 'vout', label: 'VOUT', dx: 40, dy: 0, domain: 'power', direction: 'out' },
      { id: 'gnd', label: 'GND', dx: 0, dy: 40, domain: 'power', direction: 'bidir' },
    ],
    defaultProps: { vOut: 3.3, efficiency: 0.92 },
    propSchemas: [
      { key: 'vOut', label: 'Target Vout', kind: 'number', unit: 'V', min: 0.8, max: 36, step: 0.1 },
      { key: 'efficiency', label: 'Efficiency', kind: 'range', min: 0.6, max: 0.98, step: 0.02 },
    ],
  },

  boost_conv: {
    type: 'boost_conv',
    name: 'Step-Up Boost Converter',
    shortName: 'BOOST',
    category: 'analog_ic',
    description: 'Switching DC-DC step-up converter stepping low battery rails up to 5V..24V.',
    width: 80,
    height: 80,
    pins: [
      { id: 'vin', label: 'VIN', dx: -40, dy: -20, domain: 'power', direction: 'in' },
      { id: 'en', label: 'EN', dx: -40, dy: 20, domain: 'digital', direction: 'in' },
      { id: 'vout', label: 'VOUT', dx: 40, dy: 0, domain: 'power', direction: 'out' },
      { id: 'gnd', label: 'GND', dx: 0, dy: 40, domain: 'power', direction: 'bidir' },
    ],
    defaultProps: { vOut: 12, efficiency: 0.89 },
    propSchemas: [
      { key: 'vOut', label: 'Target Vout', kind: 'number', unit: 'V', min: 3.3, max: 48, step: 0.5 },
      { key: 'efficiency', label: 'Efficiency', kind: 'range', min: 0.6, max: 0.96, step: 0.02 },
    ],
  },

  charge_pump: {
    type: 'charge_pump',
    name: 'Charge Pump Doubler/Inverter',
    shortName: 'CPUMP',
    category: 'analog_ic',
    description: 'Switched-capacitor voltage doubler (+2Vin) or negative rail inverter (-Vin).',
    width: 80,
    height: 80,
    pins: [
      { id: 'vin', label: 'VIN', dx: -40, dy: 0, domain: 'power', direction: 'in' },
      { id: 'vout', label: 'VOUT', dx: 40, dy: 0, domain: 'power', direction: 'out' },
      { id: 'gnd', label: 'GND', dx: 0, dy: 40, domain: 'power', direction: 'bidir' },
    ],
    defaultProps: { vOut: 10 },
    propSchemas: [
      { key: 'vOut', label: 'Target Rail (+2V / -V)', kind: 'number', unit: 'V', min: -24, max: 24, step: 1 },
    ],
  },

  adc_ic: {
    type: 'adc_ic',
    name: '4-Bit Flash/SAR ADC IC',
    shortName: 'ADC',
    category: 'analog_ic',
    description: 'Quantizes Ain relative to Vref into binary outputs D3..D0.',
    width: 80,
    height: 120,
    pins: [
      { id: 'ain', label: 'AIN', dx: -40, dy: -40, domain: 'analog', direction: 'in' },
      { id: 'vref', label: 'VREF', dx: -40, dy: 0, domain: 'analog', direction: 'in' },
      { id: 'gnd', label: 'GND', dx: -40, dy: 40, domain: 'power', direction: 'bidir' },
      { id: 'd0', label: 'D0', dx: 40, dy: -40, domain: 'digital', direction: 'out' },
      { id: 'd1', label: 'D1', dx: 40, dy: -20, domain: 'digital', direction: 'out' },
      { id: 'd2', label: 'D2', dx: 40, dy: 20, domain: 'digital', direction: 'out' },
      { id: 'd3', label: 'D3', dx: 40, dy: 40, domain: 'digital', direction: 'out' },
    ],
    defaultProps: { vdd: 5.0 },
    propSchemas: [
      { key: 'vdd', label: 'Digital VDD', kind: 'number', unit: 'V', min: 1.8, max: 5.5, step: 0.1 },
    ],
  },

  dac_ic: {
    type: 'dac_ic',
    name: '4-Bit R-2R Buffered DAC',
    shortName: 'DAC',
    category: 'analog_ic',
    description: 'Converts 4-bit digital word D3..D0 into buffered analog voltage out.',
    width: 80,
    height: 120,
    pins: [
      { id: 'd0', label: 'D0', dx: -40, dy: -40, domain: 'digital', direction: 'in' },
      { id: 'd1', label: 'D1', dx: -40, dy: -20, domain: 'digital', direction: 'in' },
      { id: 'd2', label: 'D2', dx: -40, dy: 20, domain: 'digital', direction: 'in' },
      { id: 'd3', label: 'D3', dx: -40, dy: 40, domain: 'digital', direction: 'in' },
      { id: 'vref', label: 'VREF', dx: 40, dy: -40, domain: 'analog', direction: 'in' },
      { id: 'out', label: 'OUT', dx: 40, dy: 0, domain: 'analog', direction: 'out' },
      { id: 'gnd', label: 'GND', dx: 40, dy: 40, domain: 'power', direction: 'bidir' },
    ],
    defaultProps: {},
    propSchemas: [],
  },

  digipot: {
    type: 'digipot',
    name: 'Digital Potentiometer',
    shortName: 'DPOT',
    category: 'analog_ic',
    description: 'Programmable stepped resistor divider (128-tap wiper + 50Ω wiper resistance).',
    width: 80,
    height: 80,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'b', label: 'B', dx: -40, dy: 20, domain: 'analog', direction: 'bidir' },
      { id: 'w', label: 'W', dx: 40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'inc', label: 'INC', dx: 40, dy: 20, domain: 'digital', direction: 'in' },
    ],
    defaultProps: { resistance: 10000, wiper: 0.5, steps: 128 },
    propSchemas: [
      { key: 'resistance', label: 'End-to-End R', kind: 'number', unit: 'Ω', min: 1000, max: 100000, step: 1000 },
      { key: 'wiper', label: 'Tap Ratio', kind: 'range', min: 0.01, max: 0.99, step: 0.01 },
    ],
  },

  xtal_osc: {
    type: 'xtal_osc',
    name: 'Crystal Oscillator Module',
    shortName: 'XTAL',
    category: 'analog_ic',
    description: 'Quartz crystal clock generator driving rail-to-rail square wave at MHz/kHz precision.',
    width: 80,
    height: 80,
    pins: [
      { id: 'vcc', label: 'VCC', dx: -40, dy: -20, domain: 'power', direction: 'in' },
      { id: 'gnd', label: 'GND', dx: -40, dy: 20, domain: 'power', direction: 'bidir' },
      { id: 'out', label: 'CLK', dx: 40, dy: 0, domain: 'digital', direction: 'out' },
    ],
    defaultProps: { frequencyHz: 1000, vdd: 5.0 },
    propSchemas: [
      { key: 'frequencyHz', label: 'Frequency', kind: 'number', unit: 'Hz', min: 1, max: 50000000, step: 100 },
    ],
  },

  pll: {
    type: 'pll',
    name: 'PLL Frequency Multiplier',
    shortName: 'PLL',
    category: 'analog_ic',
    description: 'Phase-locked clock multiplier generating N × Fin phase-locked output.',
    width: 80,
    height: 80,
    pins: [
      { id: 'vcc', label: 'VCC', dx: -40, dy: -20, domain: 'power', direction: 'in' },
      { id: 'fin', label: 'FIN', dx: -40, dy: 0, domain: 'digital', direction: 'in' },
      { id: 'gnd', label: 'GND', dx: -40, dy: 20, domain: 'power', direction: 'bidir' },
      { id: 'fout', label: 'FOUT', dx: 40, dy: 0, domain: 'digital', direction: 'out' },
    ],
    defaultProps: { inFreqHz: 100, multiplier: 4, vdd: 5.0 },
    propSchemas: [
      { key: 'multiplier', label: 'Multiplier ×N', kind: 'number', min: 1, max: 64, step: 1 },
      { key: 'inFreqHz', label: 'Ref Frequency', kind: 'number', unit: 'Hz', min: 1, max: 10000000, step: 10 },
    ],
  },

  dip_switch4: {
    type: 'dip_switch4',
    name: '4-Channel DIP Switch',
    shortName: 'DIP4',
    category: 'interface',
    description: 'Four independent slide switches; click channels in inspector to toggle.',
    width: 80,
    height: 120,
    pins: [
      { id: 'a0', label: '1A', dx: -40, dy: -40, domain: 'analog', direction: 'bidir' },
      { id: 'a1', label: '2A', dx: -40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'a2', label: '3A', dx: -40, dy: 20, domain: 'analog', direction: 'bidir' },
      { id: 'a3', label: '4A', dx: -40, dy: 40, domain: 'analog', direction: 'bidir' },
      { id: 'b0', label: '1B', dx: 40, dy: -40, domain: 'analog', direction: 'bidir' },
      { id: 'b1', label: '2B', dx: 40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'b2', label: '3B', dx: 40, dy: 20, domain: 'analog', direction: 'bidir' },
      { id: 'b3', label: '4B', dx: 40, dy: 40, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { sw0: true, sw1: false, sw2: false, sw3: false },
    propSchemas: [
      { key: 'sw0', label: 'Switch 1', kind: 'boolean' },
      { key: 'sw1', label: 'Switch 2', kind: 'boolean' },
      { key: 'sw2', label: 'Switch 3', kind: 'boolean' },
      { key: 'sw3', label: 'Switch 4', kind: 'boolean' },
    ],
  },

  rotary_switch: {
    type: 'rotary_switch',
    name: '4-Position Rotary Selector',
    shortName: 'ROT',
    category: 'interface',
    description: 'Single-pole 4-throw selector switch routing COM to P0..P3.',
    width: 80,
    height: 120,
    pins: [
      { id: 'com', label: 'COM', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'p0', label: 'P0', dx: 40, dy: -40, domain: 'analog', direction: 'bidir' },
      { id: 'p1', label: 'P1', dx: 40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'p2', label: 'P2', dx: 40, dy: 20, domain: 'analog', direction: 'bidir' },
      { id: 'p3', label: 'P3', dx: 40, dy: 40, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { position: 0 },
    propSchemas: [
      { key: 'position', label: 'Position (0..3)', kind: 'range', min: 0, max: 3, step: 1 },
    ],
  },

  keypad_4x4: {
    type: 'keypad_4x4',
    name: '4x4 Matrix Keypad',
    shortName: 'KEY16',
    category: 'interface',
    description: '16-key multiplexed row/column matrix bridging active key Row rN <-> Col cM.',
    width: 100,
    height: 120,
    pins: [
      { id: 'r0', label: 'R0', dx: -50, dy: -40, domain: 'digital', direction: 'bidir' },
      { id: 'r1', label: 'R1', dx: -50, dy: -20, domain: 'digital', direction: 'bidir' },
      { id: 'r2', label: 'R2', dx: -50, dy: 20, domain: 'digital', direction: 'bidir' },
      { id: 'r3', label: 'R3', dx: -50, dy: 40, domain: 'digital', direction: 'bidir' },
      { id: 'c0', label: 'C0', dx: 50, dy: -40, domain: 'digital', direction: 'bidir' },
      { id: 'c1', label: 'C1', dx: 50, dy: -20, domain: 'digital', direction: 'bidir' },
      { id: 'c2', label: 'C2', dx: 50, dy: 20, domain: 'digital', direction: 'bidir' },
      { id: 'c3', label: 'C3', dx: 50, dy: 40, domain: 'digital', direction: 'bidir' },
    ],
    defaultProps: { pressedKey: -1 },
    propSchemas: [
      { key: 'pressedKey', label: 'Held Key (-1=None, 0..15)', kind: 'range', min: -1, max: 15, step: 1 },
    ],
  },

  pull_bus: {
    type: 'pull_bus',
    name: '4-Line Pull-Up/Down Array',
    shortName: 'PULL4',
    category: 'interface',
    description: 'Common-rail 10kΩ I2C/SPI pull-up or pull-down termination bus.',
    width: 80,
    height: 120,
    pins: [
      { id: 'vdd', label: 'COM', dx: -40, dy: 0, domain: 'power', direction: 'bidir' },
      { id: 'd0', label: 'D0', dx: 40, dy: -40, domain: 'digital', direction: 'bidir' },
      { id: 'd1', label: 'D1', dx: 40, dy: -20, domain: 'digital', direction: 'bidir' },
      { id: 'd2', label: 'D2', dx: 40, dy: 20, domain: 'digital', direction: 'bidir' },
      { id: 'd3', label: 'D3', dx: 40, dy: 40, domain: 'digital', direction: 'bidir' },
    ],
    defaultProps: { resistance: 10000 },
    propSchemas: [
      { key: 'resistance', label: 'Pull Resistance', kind: 'number', unit: 'Ω', min: 330, max: 100000, step: 500 },
    ],
  },

  level_shifter: {
    type: 'level_shifter',
    name: 'Bidirectional Level Shifter',
    shortName: 'LVL',
    category: 'interface',
    description: 'Dual-supply 1.8V/3.3V <-> 5V bidirectional logic translator with OE control.',
    width: 80,
    height: 100,
    pins: [
      { id: 'vcca', label: 'VCCA', dx: -40, dy: -20, domain: 'power', direction: 'in' },
      { id: 'a0', label: 'A0', dx: -40, dy: 0, domain: 'digital', direction: 'bidir' },
      { id: 'oe', label: 'OE', dx: -40, dy: 20, domain: 'digital', direction: 'in' },
      { id: 'vccb', label: 'VCCB', dx: 40, dy: -20, domain: 'power', direction: 'in' },
      { id: 'b0', label: 'B0', dx: 40, dy: 0, domain: 'digital', direction: 'bidir' },
      { id: 'gnd', label: 'GND', dx: 0, dy: 50, domain: 'power', direction: 'bidir' },
    ],
    defaultProps: { direction: 'A2B' },
    propSchemas: [
      {
        key: 'direction',
        label: 'Direction',
        kind: 'select',
        options: [
          { label: 'A -> B (3.3V to 5V)', value: 'A2B' },
          { label: 'B -> A (5V to 3.3V)', value: 'B2A' },
        ],
      },
    ],
  },

  buffer_tristate: {
    type: 'buffer_tristate',
    name: 'Tri-State Bus Buffer',
    shortName: 'TRIBUF',
    category: 'interface',
    description: 'Non-inverting CMOS driver with active-high Output Enable (Z when disabled).',
    width: 80,
    height: 80,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: 0, domain: 'digital', direction: 'in' },
      { id: 'oe', label: 'OE', dx: 0, dy: -40, domain: 'digital', direction: 'in' },
      { id: 'y', label: 'Y', dx: 40, dy: 0, domain: 'digital', direction: 'out' },
    ],
    defaultProps: { vdd: 5.0 },
    propSchemas: [
      { key: 'vdd', label: 'Logic VDD', kind: 'number', unit: 'V', min: 1.8, max: 12, step: 0.1 },
    ],
  },

  optocoupler: {
    type: 'optocoupler',
    name: 'Phototransistor Optocoupler',
    shortName: 'OPTO',
    category: 'interface',
    description: 'Galvanically isolated IR LED input coupled via CTR% to NPN phototransistor.',
    width: 80,
    height: 80,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'k', label: 'K', dx: -40, dy: 20, domain: 'analog', direction: 'bidir' },
      { id: 'c', label: 'C', dx: 40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'e', label: 'E', dx: 40, dy: 20, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { ctr: 120, vf: 1.2 },
    propSchemas: [
      { key: 'ctr', label: 'CTR Ratio', kind: 'number', unit: '%', min: 20, max: 600, step: 10 },
      { key: 'vf', label: 'IR LED Vf', kind: 'number', unit: 'V', min: 0.9, max: 1.8, step: 0.05 },
    ],
  },

  transceiver_bus: {
    type: 'transceiver_bus',
    name: 'RS-485 / CAN / RS-232 Transceiver',
    shortName: 'XCVR',
    category: 'interface',
    description: 'Differential industrial fieldbus transceiver driving CAN/RS-485/RS-232 signals.',
    width: 100,
    height: 100,
    pins: [
      { id: 'vcc', label: 'VCC', dx: 0, dy: -50, domain: 'power', direction: 'in' },
      { id: 'tx', label: 'TX', dx: -50, dy: -20, domain: 'digital', direction: 'in' },
      { id: 'en', label: 'EN', dx: -50, dy: 0, domain: 'digital', direction: 'in' },
      { id: 'rx', label: 'RX', dx: -50, dy: 20, domain: 'digital', direction: 'out' },
      { id: 'bp', label: 'A/+', dx: 50, dy: -20, domain: 'mixed', direction: 'bidir' },
      { id: 'bm', label: 'B/-', dx: 50, dy: 20, domain: 'mixed', direction: 'bidir' },
    ],
    defaultProps: { protocol: 'rs485', vdd: 5.0 },
    propSchemas: [
      {
        key: 'protocol',
        label: 'Bus Standard',
        kind: 'select',
        options: [
          { label: 'RS-485 Differential', value: 'rs485' },
          { label: 'CAN Bus (CANH/CANL)', value: 'can' },
          { label: 'RS-232 (±9V Bipolar)', value: 'rs232' },
        ],
      },
    ],
  },

  usb_uart: {
    type: 'usb_uart',
    name: 'USB-to-UART Bridge',
    shortName: 'USB',
    category: 'interface',
    description: 'Full-speed USB D+/D- host bridge providing UART TX/RX interface.',
    width: 100,
    height: 100,
    pins: [
      { id: 'vbus', label: 'VBUS', dx: -50, dy: -20, domain: 'power', direction: 'in' },
      { id: 'dp', label: 'D+', dx: -50, dy: 0, domain: 'mixed', direction: 'bidir' },
      { id: 'dm', label: 'D-', dx: -50, dy: 20, domain: 'mixed', direction: 'bidir' },
      { id: 'tx', label: 'TX', dx: 50, dy: -20, domain: 'digital', direction: 'out' },
      { id: 'rx', label: 'RX', dx: 50, dy: 20, domain: 'digital', direction: 'in' },
    ],
    defaultProps: { vdd: 5.0 },
    propSchemas: [],
  },

  dc_motor: {
    type: 'dc_motor',
    name: 'Brushed DC Motor',
    shortName: 'M-DC',
    category: 'motor',
    description: 'Electro-mechanical motor with armature R/L, inertia, load torque, back-EMF & live RPM.',
    width: 80,
    height: 80,
    pins: [
      { id: 'pos', label: '+', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'neg', label: '-', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { resistance: 4.5, inductance: 0.002, ke: 0.025, inertia: 2e-5, maxPower: 25 },
    propSchemas: [
      { key: 'resistance', label: 'Armature R', kind: 'number', unit: 'Ω', min: 0.5, max: 100, step: 0.5 },
      { key: 'ke', label: 'Back-EMF Ke', kind: 'number', unit: 'V/rad·s', min: 0.005, max: 0.2, step: 0.005 },
      { key: 'maxPower', label: 'Max Stall Power', kind: 'number', unit: 'W', min: 2, max: 200, step: 2 },
    ],
  },

  stepper_motor: {
    type: 'stepper_motor',
    name: 'Bipolar Stepper Motor',
    shortName: 'STEP',
    category: 'motor',
    description: '2-phase bipolar NEMA stepper motor tracking orthogonal coil A/B magnetic vectors.',
    width: 80,
    height: 100,
    pins: [
      { id: 'a_p', label: 'A+', dx: -40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'a_n', label: 'A-', dx: -40, dy: 20, domain: 'analog', direction: 'bidir' },
      { id: 'b_p', label: 'B+', dx: 40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'b_n', label: 'B-', dx: 40, dy: 20, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { coilResistance: 12, coilInductance: 0.008, stepAngle: 1.8 },
    propSchemas: [
      { key: 'coilResistance', label: 'Coil Resistance', kind: 'number', unit: 'Ω', min: 1, max: 100, step: 1 },
      { key: 'stepAngle', label: 'Step Angle', kind: 'number', unit: '°', min: 0.45, max: 7.5, step: 0.45 },
    ],
  },

  servo_motor: {
    type: 'servo_motor',
    name: 'PWM Servo Actuator',
    shortName: 'SERVO',
    category: 'motor',
    description: 'Closed-loop hobby/industrial servo positioning rotor shaft 0°..180° from PWM.',
    width: 80,
    height: 80,
    pins: [
      { id: 'vcc', label: 'VCC', dx: -40, dy: -20, domain: 'power', direction: 'in' },
      { id: 'gnd', label: 'GND', dx: -40, dy: 20, domain: 'power', direction: 'bidir' },
      { id: 'pwm', label: 'PWM', dx: 40, dy: 0, domain: 'digital', direction: 'in' },
    ],
    defaultProps: { targetDuty: 0.5 },
    propSchemas: [
      { key: 'targetDuty', label: 'PWM Position Duty', kind: 'range', min: 0, max: 1, step: 0.05 },
    ],
  },
};
