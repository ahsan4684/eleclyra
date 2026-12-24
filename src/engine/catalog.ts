import { DEFAULT_FPGA_VERILOG } from './fpga/verilog.ts';
import type { CustomIcDefinition } from './customIc/types.ts';
import { BUILTIN_DEVICE_DEFS } from './builtinDevices.ts';
import './parts-extra/register.ts';
import { EXTENDED_COMPONENT_CATALOG } from './catalogExtended.ts';
import { SOURCE_DEVICE_DEFS, upgradeCurrentSource, upgradeFunctionGenerator } from './sources/defs.ts';
import type {
  ComponentDefinition,
  ComponentType,
  PlacedComponent,
  Point,
} from './types.ts';

export { DEFAULT_FPGA_VERILOG };

export const DEFAULT_MCU_C_CODE = `// EleclyraUno RV32 (RISC-V 32-bit WASM Core)
// Real C-to-RV32I compiled firmware!
#define LED_PIN 13
#define PWM_PIN 9

int tick = 0;

void setup() {
  pinMode(LED_PIN, OUTPUT);
  pinMode(PWM_PIN, OUTPUT);
  Serial.begin(115200);
  Serial.println("EleclyraUno RV32 Online");
}

void loop() {
  digitalWrite(LED_PIN, HIGH);
  analogWrite(PWM_PIN, 220);
  delay(250);

  digitalWrite(LED_PIN, LOW);
  analogWrite(PWM_PIN, 48);
  delay(250);

  tick = tick + 1;
  Serial.print("Tick: ");
  Serial.println(tick);
}
`;

export const DEFAULT_AVR_C_CODE = `// ATmega328P (Arduino Uno) — Emulated via avr8js in Web Worker
// Upload a compiled .hex/.elf OR click "Compile & Run" with a compiler backend!
#include <avr/io.h>
#include <util/delay.h>

int main(void) {
  DDRB |= (1 << PB5); // Arduino Pin D13 Output
  while (1) {
    PORTB ^= (1 << PB5);
    _delay_ms(250);
  }
}
`;

export const DEFAULT_RP2040_C_CODE = `// Raspberry Pi Pico (RP2040 Cortex-M0+) — Emulated via rp2040js in Web Worker
// Upload a compiled .hex/.elf/.bin OR click "Compile & Run" with arm-none-eabi-gcc!
#include <stdint.h>

#define LED_PIN 25
#define GPIO_OUT_XOR (*(volatile uint32_t *)0xd000001c)
#define GPIO_OE_SET  (*(volatile uint32_t *)0xd0000024)

int main(void) {
  GPIO_OE_SET = (1u << LED_PIN) | (1u << 15);
  while (1) {
    GPIO_OUT_XOR = (1u << LED_PIN) | (1u << 15);
    for (volatile int d = 0; d < 50000; d++) {}
  }
}
`;

export const COMPONENT_CATALOG: Record<ComponentType, ComponentDefinition> = {
  ground: {
    type: 'ground',
    name: 'Ground Reference',
    shortName: 'GND',
    category: 'power',
    description: '0V ideal reference node for MNA matrix conditioning.',
    width: 40,
    height: 40,
    pins: [
      { id: 'gnd', label: 'GND', dx: 0, dy: -20, domain: 'power', direction: 'bidir' },
    ],
    defaultProps: {},
    propSchemas: [],
  },

  dc_source: {
    type: 'dc_source',
    name: 'DC Voltage Source',
    shortName: 'VCC',
    category: 'power',
    description: 'Ideal regulated DC voltage rail with branch-current measurement.',
    width: 60,
    height: 80,
    pins: [
      { id: 'pos', label: '+', dx: 0, dy: -40, domain: 'power', direction: 'out' },
      { id: 'neg', label: '-', dx: 0, dy: 40, domain: 'power', direction: 'out' },
    ],
    defaultProps: { voltage: 5.0 },
    propSchemas: [
      { key: 'voltage', label: 'Voltage', kind: 'number', unit: 'V', min: -50, max: 50, step: 0.1 },
    ],
  },

  func_gen: {
    type: 'func_gen',
    name: 'Function Generator',
    shortName: 'AC GEN',
    category: 'power',
    description: 'Time-varying waveform generator (Sine, Square, Triangle, Sawtooth, Pulse).',
    width: 80,
    height: 80,
    pins: [
      { id: 'pos', label: 'OUT', dx: 0, dy: -40, domain: 'analog', direction: 'out' },
      { id: 'neg', label: 'REF', dx: 0, dy: 40, domain: 'analog', direction: 'out' },
    ],
    defaultProps: {
      waveform: 'sine',
      amplitude: 5.0,
      frequency: 120,
      offset: 0.0,
      duty: 0.5,
    },
    propSchemas: [
      {
        key: 'waveform',
        label: 'Waveform',
        kind: 'select',
        options: [
          { label: 'Sine', value: 'sine' },
          { label: 'Square', value: 'square' },
          { label: 'Triangle', value: 'triangle' },
          { label: 'Sawtooth', value: 'sawtooth' },
          { label: 'Pulse', value: 'pulse' },
        ],
      },
      { key: 'amplitude', label: 'Amplitude (Peak)', kind: 'number', unit: 'V', min: 0.1, max: 30, step: 0.1 },
      { key: 'frequency', label: 'Frequency', kind: 'number', unit: 'Hz', min: 0.5, max: 20000, step: 1 },
      { key: 'offset', label: 'DC Offset', kind: 'number', unit: 'V', min: -20, max: 20, step: 0.1 },
      { key: 'duty', label: 'Duty Cycle', kind: 'range', min: 0.05, max: 0.95, step: 0.05 },
    ],
  },

  resistor: {
    type: 'resistor',
    name: 'Resistor',
    shortName: 'RES',
    category: 'passive',
    description: 'Linear ohmic element (Carbon/Metal Film/Power/Fusible) with IEC color bands.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: '1', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'b', label: '2', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { resistance: 220, maxPower: 0.5 },
    propSchemas: [
      {
        key: 'resType',
        label: 'Construction',
        kind: 'select',
        options: [
          { label: 'Metal Film (1%)', value: 'metal_film' },
          { label: 'Carbon Film (5%)', value: 'carbon' },
          { label: 'Power Wirewound', value: 'power' },
          { label: 'Fusible Flameproof', value: 'fusible' },
        ],
      },
      { key: 'resistance', label: 'Resistance', kind: 'number', unit: 'Ω', min: 0.1, max: 10_000_000, step: 10 },
      { key: 'maxPower', label: 'Power Rating', kind: 'number', unit: 'W', min: 0.125, max: 100, step: 0.125 },
    ],
  },

  potentiometer: {
    type: 'potentiometer',
    name: 'Potentiometer',
    shortName: 'POT',
    category: 'passive',
    description: 'Interactive 3-terminal variable resistive divider.',
    width: 80,
    height: 80,
    pins: [
      { id: 'a', label: '1', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'b', label: '3', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'w', label: 'W', dx: 0, dy: 40, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { resistance: 10000, wiper: 0.5 },
    propSchemas: [
      { key: 'resistance', label: 'Total R', kind: 'number', unit: 'Ω', min: 100, max: 1_000_000, step: 100 },
      { key: 'wiper', label: 'Wiper Position', kind: 'range', min: 0.01, max: 0.99, step: 0.01 },
    ],
  },

  capacitor: {
    type: 'capacitor',
    name: 'Capacitor',
    shortName: 'CAP',
    category: 'passive',
    description: 'MLCC, Electrolytic (polarized fail/pop), Tantalum, Film, Mica, Supercap, or Trimmer.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: '+', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'b', label: '-', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { capacitance: 10e-6 },
    propSchemas: [
      {
        key: 'capType',
        label: 'Dielectric Family',
        kind: 'select',
        options: [
          { label: 'Ceramic (MLCC)', value: 'ceramic' },
          { label: 'Electrolytic (Polarized)', value: 'electrolytic' },
          { label: 'Tantalum (Polarized)', value: 'tantalum' },
          { label: 'Polypropylene Film', value: 'film' },
          { label: 'Silver Mica', value: 'mica' },
          { label: 'Supercapacitor (EDLC)', value: 'supercap' },
          { label: 'Variable Trimmer', value: 'trimmer' },
        ],
      },
      { key: 'capacitance', label: 'Capacitance', kind: 'number', unit: 'F', min: 1e-12, max: 100, step: 1e-6 },
      { key: 'ratedVoltage', label: 'Rated Voltage', kind: 'number', unit: 'V', min: 2.5, max: 1000, step: 5 },
      { key: 'polarized', label: 'Enforce Polarity', kind: 'boolean' },
    ],
  },

  inductor: {
    type: 'inductor',
    name: 'Inductor',
    shortName: 'IND',
    category: 'magnetics',
    description: 'Air/Ferrite/Toroid/Choke magnetic inductor with core saturation & winding DCR.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: '1', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'b', label: '2', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { inductance: 10e-3 },
    propSchemas: [
      {
        key: 'coreType',
        label: 'Core Material',
        kind: 'select',
        options: [
          { label: 'Air Core', value: 'air' },
          { label: 'Ferrite Core', value: 'ferrite' },
          { label: 'Toroidal Iron Powder', value: 'toroid' },
          { label: 'Power Choke', value: 'choke' },
        ],
      },
      { key: 'inductance', label: 'Inductance', kind: 'number', unit: 'H', min: 1e-9, max: 100, step: 1e-3 },
      { key: 'iSat', label: 'Saturation Isat', kind: 'number', unit: 'A', min: 0.05, max: 100, step: 0.5 },
      { key: 'dcr', label: 'Winding DCR', kind: 'number', unit: 'Ω', min: 0.005, max: 100, step: 0.05 },
    ],
  },

  switch_spst: {
    type: 'switch_spst',
    name: 'Toggle Switch',
    shortName: 'SW',
    category: 'passive',
    description: 'Click on canvas to toggle latched conductive path (10mΩ / 100MΩ).',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: '1', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'b', label: '2', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { closed: true },
    propSchemas: [
      { key: 'closed', label: 'Closed', kind: 'boolean' },
    ],
  },

  pushbutton: {
    type: 'pushbutton',
    name: 'Tactile Pushbutton',
    shortName: 'BTN',
    category: 'passive',
    description: 'Momentary normally-open switch; hold on canvas to close.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: '1', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'b', label: '2', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { pressed: false },
    propSchemas: [
      { key: 'pressed', label: 'Pressed', kind: 'boolean' },
    ],
  },

  relay: {
    type: 'relay',
    name: 'SPDT Relay',
    shortName: 'RLY',
    category: 'passive',
    description: 'Electromechanical SPDT relay driven by real MNA coil current with hysteresis.',
    width: 100,
    height: 80,
    pins: [
      { id: 'coil_a', label: 'C+', dx: -40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'coil_b', label: 'C-', dx: -40, dy: 20, domain: 'analog', direction: 'bidir' },
      { id: 'no', label: 'NO', dx: 40, dy: -20, domain: 'analog', direction: 'bidir' },
      { id: 'com', label: 'COM', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'nc', label: 'NC', dx: 40, dy: 20, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { coilResistance: 120, pickupVoltage: 3.0 },
    propSchemas: [
      { key: 'coilResistance', label: 'Coil Resistance', kind: 'number', unit: 'Ω', min: 10, max: 5000, step: 10 },
      { key: 'pickupVoltage', label: 'Pickup Voltage', kind: 'number', unit: 'V', min: 1.0, max: 24, step: 0.2 },
    ],
  },

  diode: {
    type: 'diode',
    name: 'Silicon Diode',
    shortName: '1N4148',
    category: 'semiconductor',
    description: 'Exponential Shockley P-N junction diode solved by Newton-Raphson.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'k', label: 'K', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { vf: 0.7 },
    propSchemas: [
      { key: 'vf', label: 'Nominal Vf', kind: 'number', unit: 'V', min: 0.2, max: 2.0, step: 0.05 },
    ],
  },

  led: {
    type: 'led',
    name: 'Light Emitting Diode',
    shortName: 'LED',
    category: 'semiconductor',
    description: 'Quantum junction LED whose luminosity scales directly with forward current.',
    width: 80,
    height: 60,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'k', label: 'K', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { color: 'cyan', maxCurrentMa: 35 },
    propSchemas: [
      {
        key: 'color',
        label: 'Emission Color',
        kind: 'select',
        options: [
          { label: 'Cyan (3.0V)', value: 'cyan' },
          { label: 'Red (1.85V)', value: 'red' },
          { label: 'Green (2.15V)', value: 'green' },
          { label: 'Amber (2.0V)', value: 'amber' },
          { label: 'Blue (3.1V)', value: 'blue' },
          { label: 'White (3.2V)', value: 'white' },
          { label: 'Yellow (2.1V)', value: 'yellow' },
          { label: 'Orange (2.05V)', value: 'orange' },
          { label: 'Infrared 940nm (1.25V)', value: 'ir' },
          { label: 'Ultraviolet 395nm (3.4V)', value: 'uv' },
        ],
      },
      { key: 'maxCurrentMa', label: 'Max Current', kind: 'number', unit: 'mA', min: 5, max: 1500, step: 5 },
    ],
  },

  zener: {
    type: 'zener',
    name: 'Zener Diode',
    shortName: 'ZENER',
    category: 'semiconductor',
    description: 'Reverse avalanche voltage regulator diode.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'k', label: 'K', dx: 40, dy: 0, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { vz: 3.3 },
    propSchemas: [
      { key: 'vz', label: 'Breakdown Vz', kind: 'number', unit: 'V', min: 1.8, max: 24, step: 0.1 },
    ],
  },

  npn_bjt: {
    type: 'npn_bjt',
    name: 'NPN Transistor',
    shortName: '2N2222',
    category: 'semiconductor',
    description: 'Ebers-Moll nonlinear NPN bipolar junction transistor.',
    width: 80,
    height: 80,
    pins: [
      { id: 'b', label: 'B', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'c', label: 'C', dx: 20, dy: -40, domain: 'analog', direction: 'bidir' },
      { id: 'e', label: 'E', dx: 20, dy: 40, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { beta: 150, maxPower: 0.625 },
    propSchemas: [
      { key: 'beta', label: 'Current Gain (β)', kind: 'number', min: 20, max: 500, step: 10 },
      { key: 'maxPower', label: 'Max Power', kind: 'number', unit: 'W', min: 0.1, max: 25, step: 0.1 },
    ],
  },

  pnp_bjt: {
    type: 'pnp_bjt',
    name: 'PNP Transistor',
    shortName: '2N3906',
    category: 'semiconductor',
    description: 'Ebers-Moll nonlinear PNP bipolar junction transistor.',
    width: 80,
    height: 80,
    pins: [
      { id: 'b', label: 'B', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'e', label: 'E', dx: 20, dy: -40, domain: 'analog', direction: 'bidir' },
      { id: 'c', label: 'C', dx: 20, dy: 40, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { beta: 150, maxPower: 0.625 },
    propSchemas: [
      { key: 'beta', label: 'Current Gain (β)', kind: 'number', min: 20, max: 500, step: 10 },
      { key: 'maxPower', label: 'Max Power', kind: 'number', unit: 'W', min: 0.1, max: 25, step: 0.1 },
    ],
  },

  nmos: {
    type: 'nmos',
    name: 'N-Channel MOSFET',
    shortName: '2N7000',
    category: 'semiconductor',
    description: 'Shichman-Hodges nonlinear power NMOSFET with gate oxide isolation.',
    width: 80,
    height: 80,
    pins: [
      { id: 'g', label: 'G', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 'd', label: 'D', dx: 20, dy: -40, domain: 'analog', direction: 'bidir' },
      { id: 's', label: 'S', dx: 20, dy: 40, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { vth: 1.8, kp: 0.25, maxPower: 1.0 },
    propSchemas: [
      { key: 'vth', label: 'Threshold Vth', kind: 'number', unit: 'V', min: 0.5, max: 5, step: 0.1 },
      { key: 'kp', label: 'Transconductance Kp', kind: 'number', unit: 'A/V²', min: 0.01, max: 5, step: 0.05 },
      { key: 'maxPower', label: 'Max Power', kind: 'number', unit: 'W', min: 0.1, max: 50, step: 0.25 },
    ],
  },

  pmos: {
    type: 'pmos',
    name: 'P-Channel MOSFET',
    shortName: 'BS250',
    category: 'semiconductor',
    description: 'Shichman-Hodges nonlinear PMOSFET (conducts when Vg < Vs - |Vth|).',
    width: 80,
    height: 80,
    pins: [
      { id: 'g', label: 'G', dx: -40, dy: 0, domain: 'analog', direction: 'bidir' },
      { id: 's', label: 'S', dx: 20, dy: -40, domain: 'analog', direction: 'bidir' },
      { id: 'd', label: 'D', dx: 20, dy: 40, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { vth: 1.8, kp: 0.25, maxPower: 1.0 },
    propSchemas: [
      { key: 'vth', label: '|Threshold Vth|', kind: 'number', unit: 'V', min: 0.5, max: 5, step: 0.1 },
      { key: 'kp', label: 'Transconductance Kp', kind: 'number', unit: 'A/V²', min: 0.01, max: 5, step: 0.05 },
      { key: 'maxPower', label: 'Max Power', kind: 'number', unit: 'W', min: 0.1, max: 50, step: 0.25 },
    ],
  },

  opamp: {
    type: 'opamp',
    name: 'Operational Amplifier',
    shortName: 'OPAMP',
    category: 'semiconductor',
    description: 'Saturating differential Op-Amp macromodel (±12V rail clamp).',
    width: 80,
    height: 80,
    pins: [
      { id: 'inp', label: '+', dx: -40, dy: -20, domain: 'analog', direction: 'in' },
      { id: 'inn', label: '-', dx: -40, dy: 20, domain: 'analog', direction: 'in' },
      { id: 'out', label: 'OUT', dx: 40, dy: 0, domain: 'analog', direction: 'out' },
    ],
    defaultProps: { gain: 100000, railV: 12 },
    propSchemas: [
      { key: 'gain', label: 'Open-Loop Gain', kind: 'number', min: 100, max: 1000000, step: 1000 },
      { key: 'railV', label: 'Rail Voltage (±V)', kind: 'number', unit: 'V', min: 3.3, max: 24, step: 0.5 },
    ],
  },

  clock: {
    type: 'clock',
    name: 'Digital Clock',
    shortName: 'CLK',
    category: 'digital',
    description: 'Event-driven 50% duty CMOS square-wave oscillator (5V/3.3V).',
    width: 60,
    height: 40,
    pins: [
      { id: 'out', label: 'CLK', dx: 40, dy: 0, domain: 'mixed', direction: 'out' },
    ],
    defaultProps: { frequency: 2, slowdown: 1, vdd: 5.0 },
    propSchemas: [
      { key: 'frequency', label: 'Frequency (nominal)', kind: 'number', unit: 'Hz', min: 0.25, max: 100_000_000, step: 0.5 },
      {
        key: 'slowdown',
        label: 'Slow-down (runs at frequency ÷ N, N = 1 for real speed)',
        kind: 'number',
        unit: '×',
        min: 1,
        max: 1_000_000,
        step: 1,
      },
      { key: 'vdd', label: 'Logic High', kind: 'number', unit: 'V', min: 1.8, max: 5.0, step: 0.1 },
    ],
  },

  logic_in: {
    type: 'logic_in',
    name: 'Logic Switch',
    shortName: 'BIT',
    category: 'digital',
    description: 'Interactive CMOS logic level source (click on canvas to toggle 0/1).',
    width: 60,
    height: 40,
    pins: [
      { id: 'out', label: 'Q', dx: 40, dy: 0, domain: 'mixed', direction: 'out' },
    ],
    defaultProps: { state: false, vdd: 5.0 },
    propSchemas: [
      { key: 'state', label: 'Logic High', kind: 'boolean' },
      { key: 'vdd', label: 'Logic High Vdd', kind: 'number', unit: 'V', min: 1.8, max: 5.0, step: 0.1 },
    ],
  },

  logic_probe: {
    type: 'logic_probe',
    name: 'Logic Probe',
    shortName: 'PROBE',
    category: 'digital',
    description: 'CMOS Schmitt-trigger voltage threshold analyzer (0 / X / 1).',
    width: 60,
    height: 40,
    pins: [
      { id: 'in', label: 'IN', dx: -40, dy: 0, domain: 'mixed', direction: 'in' },
    ],
    defaultProps: { vdd: 5.0 },
    propSchemas: [
      { key: 'vdd', label: 'Ref Vdd', kind: 'number', unit: 'V', min: 1.8, max: 5.0, step: 0.1 },
    ],
  },

  gate_and: {
    type: 'gate_and',
    name: 'AND Gate',
    shortName: 'AND',
    category: 'digital',
    description: '2-input event-driven CMOS AND gate with 10ns propagation delay.',
    width: 80,
    height: 60,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: -20, domain: 'mixed', direction: 'in' },
      { id: 'b', label: 'B', dx: -40, dy: 20, domain: 'mixed', direction: 'in' },
      { id: 'y', label: 'Y', dx: 40, dy: 0, domain: 'mixed', direction: 'out' },
    ],
    defaultProps: { vdd: 5.0 },
    propSchemas: [
      { key: 'vdd', label: 'Logic Vdd', kind: 'number', unit: 'V', min: 1.8, max: 5.0, step: 0.1 },
    ],
  },

  gate_nand: {
    type: 'gate_nand',
    name: 'NAND Gate',
    shortName: 'NAND',
    category: 'digital',
    description: '2-input event-driven CMOS NAND gate.',
    width: 80,
    height: 60,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: -20, domain: 'mixed', direction: 'in' },
      { id: 'b', label: 'B', dx: -40, dy: 20, domain: 'mixed', direction: 'in' },
      { id: 'y', label: 'Y', dx: 40, dy: 0, domain: 'mixed', direction: 'out' },
    ],
    defaultProps: { vdd: 5.0 },
    propSchemas: [
      { key: 'vdd', label: 'Logic Vdd', kind: 'number', unit: 'V', min: 1.8, max: 5.0, step: 0.1 },
    ],
  },

  gate_or: {
    type: 'gate_or',
    name: 'OR Gate',
    shortName: 'OR',
    category: 'digital',
    description: '2-input event-driven CMOS OR gate.',
    width: 80,
    height: 60,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: -20, domain: 'mixed', direction: 'in' },
      { id: 'b', label: 'B', dx: -40, dy: 20, domain: 'mixed', direction: 'in' },
      { id: 'y', label: 'Y', dx: 40, dy: 0, domain: 'mixed', direction: 'out' },
    ],
    defaultProps: { vdd: 5.0 },
    propSchemas: [
      { key: 'vdd', label: 'Logic Vdd', kind: 'number', unit: 'V', min: 1.8, max: 5.0, step: 0.1 },
    ],
  },

  gate_nor: {
    type: 'gate_nor',
    name: 'NOR Gate',
    shortName: 'NOR',
    category: 'digital',
    description: '2-input event-driven CMOS NOR gate.',
    width: 80,
    height: 60,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: -20, domain: 'mixed', direction: 'in' },
      { id: 'b', label: 'B', dx: -40, dy: 20, domain: 'mixed', direction: 'in' },
      { id: 'y', label: 'Y', dx: 40, dy: 0, domain: 'mixed', direction: 'out' },
    ],
    defaultProps: { vdd: 5.0 },
    propSchemas: [
      { key: 'vdd', label: 'Logic Vdd', kind: 'number', unit: 'V', min: 1.8, max: 5.0, step: 0.1 },
    ],
  },

  gate_xor: {
    type: 'gate_xor',
    name: 'XOR Gate',
    shortName: 'XOR',
    category: 'digital',
    description: '2-input event-driven CMOS XOR gate.',
    width: 80,
    height: 60,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: -20, domain: 'mixed', direction: 'in' },
      { id: 'b', label: 'B', dx: -40, dy: 20, domain: 'mixed', direction: 'in' },
      { id: 'y', label: 'Y', dx: 40, dy: 0, domain: 'mixed', direction: 'out' },
    ],
    defaultProps: { vdd: 5.0 },
    propSchemas: [
      { key: 'vdd', label: 'Logic Vdd', kind: 'number', unit: 'V', min: 1.8, max: 5.0, step: 0.1 },
    ],
  },

  gate_not: {
    type: 'gate_not',
    name: 'Inverter (NOT)',
    shortName: 'NOT',
    category: 'digital',
    description: 'Event-driven CMOS logic inverter.',
    width: 80,
    height: 40,
    pins: [
      { id: 'a', label: 'A', dx: -40, dy: 0, domain: 'mixed', direction: 'in' },
      { id: 'y', label: 'Y', dx: 40, dy: 0, domain: 'mixed', direction: 'out' },
    ],
    defaultProps: { vdd: 5.0 },
    propSchemas: [
      { key: 'vdd', label: 'Logic Vdd', kind: 'number', unit: 'V', min: 1.8, max: 5.0, step: 0.1 },
    ],
  },

  dff: {
    type: 'dff',
    name: 'D Flip-Flop',
    shortName: 'DFF',
    category: 'digital',
    description: 'Positive-edge-triggered D Flip-Flop with complementary Q/!Q outputs.',
    width: 80,
    height: 80,
    pins: [
      { id: 'd', label: 'D', dx: -40, dy: -20, domain: 'mixed', direction: 'in' },
      { id: 'clk', label: 'CLK', dx: -40, dy: 20, domain: 'mixed', direction: 'in' },
      { id: 'q', label: 'Q', dx: 40, dy: -20, domain: 'mixed', direction: 'out' },
      { id: 'qn', label: '!Q', dx: 40, dy: 20, domain: 'mixed', direction: 'out' },
    ],
    defaultProps: { vdd: 5.0 },
    propSchemas: [
      { key: 'vdd', label: 'Logic Vdd', kind: 'number', unit: 'V', min: 1.8, max: 5.0, step: 0.1 },
    ],
  },

  jkff: {
    type: 'jkff',
    name: 'JK Flip-Flop',
    shortName: 'JKFF',
    category: 'digital',
    description: 'Positive-edge-triggered JK Flip-Flop (Hold, Set, Reset, Toggle).',
    width: 80,
    height: 80,
    pins: [
      { id: 'j', label: 'J', dx: -40, dy: -20, domain: 'mixed', direction: 'in' },
      { id: 'clk', label: 'CLK', dx: -40, dy: 0, domain: 'mixed', direction: 'in' },
      { id: 'k', label: 'K', dx: -40, dy: 20, domain: 'mixed', direction: 'in' },
      { id: 'q', label: 'Q', dx: 40, dy: -20, domain: 'mixed', direction: 'out' },
      { id: 'qn', label: '!Q', dx: 40, dy: 20, domain: 'mixed', direction: 'out' },
    ],
    defaultProps: { vdd: 5.0 },
    propSchemas: [
      { key: 'vdd', label: 'Logic Vdd', kind: 'number', unit: 'V', min: 1.8, max: 5.0, step: 0.1 },
    ],
  },

  counter4: {
    type: 'counter4',
    name: '4-Bit Binary Counter',
    shortName: 'CNT4',
    category: 'digital',
    description: 'Synchronous 4-bit binary up-counter with Enable, async Reset, and RCO.',
    width: 100,
    height: 120,
    pins: [
      { id: 'clk', label: 'CLK', dx: -40, dy: -40, domain: 'mixed', direction: 'in' },
      { id: 'en', label: 'EN', dx: -40, dy: 0, domain: 'mixed', direction: 'in' },
      { id: 'rst', label: 'RST', dx: -40, dy: 40, domain: 'mixed', direction: 'in' },
      { id: 'q0', label: 'Q0', dx: 40, dy: -40, domain: 'mixed', direction: 'out' },
      { id: 'q1', label: 'Q1', dx: 40, dy: -20, domain: 'mixed', direction: 'out' },
      { id: 'q2', label: 'Q2', dx: 40, dy: 0, domain: 'mixed', direction: 'out' },
      { id: 'q3', label: 'Q3', dx: 40, dy: 20, domain: 'mixed', direction: 'out' },
      { id: 'rco', label: 'RCO', dx: 40, dy: 40, domain: 'mixed', direction: 'out' },
    ],
    defaultProps: { vdd: 5.0 },
    propSchemas: [
      { key: 'vdd', label: 'Logic Vdd', kind: 'number', unit: 'V', min: 1.8, max: 5.0, step: 0.1 },
    ],
  },

  mux4: {
    type: 'mux4',
    name: '4:1 Multiplexer',
    shortName: 'MUX4',
    category: 'digital',
    description: '4-to-1 digital data selector controlled by S1:S0.',
    width: 80,
    height: 140,
    pins: [
      { id: 'd0', label: 'D0', dx: -40, dy: -40, domain: 'mixed', direction: 'in' },
      { id: 'd1', label: 'D1', dx: -40, dy: -20, domain: 'mixed', direction: 'in' },
      { id: 'd2', label: 'D2', dx: -40, dy: 0, domain: 'mixed', direction: 'in' },
      { id: 'd3', label: 'D3', dx: -40, dy: 20, domain: 'mixed', direction: 'in' },
      { id: 's0', label: 'S0', dx: -20, dy: 60, domain: 'mixed', direction: 'in' },
      { id: 's1', label: 'S1', dx: 20, dy: 60, domain: 'mixed', direction: 'in' },
      { id: 'y', label: 'Y', dx: 40, dy: 0, domain: 'mixed', direction: 'out' },
    ],
    defaultProps: { vdd: 5.0 },
    propSchemas: [
      { key: 'vdd', label: 'Logic Vdd', kind: 'number', unit: 'V', min: 1.8, max: 5.0, step: 0.1 },
    ],
  },

  seven_seg: {
    type: 'seven_seg',
    name: '7-Segment Display',
    shortName: '7-SEG',
    category: 'digital',
    description: 'Common-cathode 7-segment LED matrix (A–G + GND) solved in MNA.',
    width: 120,
    height: 160,
    pins: [
      { id: 'a', label: 'A', dx: -60, dy: -60, domain: 'analog', direction: 'in' },
      { id: 'b', label: 'B', dx: -60, dy: -40, domain: 'analog', direction: 'in' },
      { id: 'c', label: 'C', dx: -60, dy: -20, domain: 'analog', direction: 'in' },
      { id: 'd', label: 'D', dx: -60, dy: 0, domain: 'analog', direction: 'in' },
      { id: 'e', label: 'E', dx: -60, dy: 20, domain: 'analog', direction: 'in' },
      { id: 'f', label: 'F', dx: -60, dy: 40, domain: 'analog', direction: 'in' },
      { id: 'g', label: 'G', dx: -60, dy: 60, domain: 'analog', direction: 'in' },
      { id: 'com', label: 'COM', dx: 0, dy: 80, domain: 'analog', direction: 'bidir' },
    ],
    defaultProps: { color: 'cyan' },
    propSchemas: [
      {
        key: 'color',
        label: 'Segment Color',
        kind: 'select',
        options: [
          { label: 'Cyan', value: 'cyan' },
          { label: 'Red', value: 'red' },
          { label: 'Green', value: 'green' },
          { label: 'Amber', value: 'amber' },
        ],
      },
    ],
  },

  lcd_16x2: {
    type: 'lcd_16x2',
    name: '16×2 Character LCD',
    shortName: 'LCD16x2',
    category: 'digital',
    description: 'HD44780 4-bit parallel dot-matrix LCD (VSS, VDD, RS, E, D4–D7).',
    width: 240,
    height: 120,
    pins: [
      { id: 'vss', label: 'VSS', dx: -100, dy: 60, domain: 'power', direction: 'bidir' },
      { id: 'vdd', label: 'VDD', dx: -80, dy: 60, domain: 'power', direction: 'in' },
      { id: 'rs', label: 'RS', dx: -40, dy: 60, domain: 'mixed', direction: 'in' },
      { id: 'e', label: 'E', dx: -20, dy: 60, domain: 'mixed', direction: 'in' },
      { id: 'd4', label: 'D4', dx: 20, dy: 60, domain: 'mixed', direction: 'in' },
      { id: 'd5', label: 'D5', dx: 40, dy: 60, domain: 'mixed', direction: 'in' },
      { id: 'd6', label: 'D6', dx: 60, dy: 60, domain: 'mixed', direction: 'in' },
      { id: 'd7', label: 'D7', dx: 80, dy: 60, domain: 'mixed', direction: 'in' },
    ],
    defaultProps: { backlight: 'cyan' },
    propSchemas: [
      {
        key: 'backlight',
        label: 'Backlight',
        kind: 'select',
        options: [
          { label: 'Cyan OLED', value: 'cyan' },
          { label: 'Emerald Backlit', value: 'green' },
          { label: 'Amber Backlit', value: 'amber' },
        ],
      },
    ],
  },

  fpga: {
    type: 'fpga',
    name: 'EleclyraFPGA ICE-64',
    shortName: 'FPGA',
    category: 'programmable',
    description: 'Behavioral Verilog RTL synthesized to real LUTs & DFFs with mixed-signal I/O.',
    width: 160,
    height: 200,
    pins: [
      { id: 'clk', label: 'CLK', dx: -80, dy: -80, domain: 'mixed', direction: 'in' },
      { id: 'rst', label: 'RST', dx: -80, dy: -60, domain: 'mixed', direction: 'in' },
      { id: 'sw0', label: 'SW0', dx: -80, dy: -20, domain: 'mixed', direction: 'in' },
      { id: 'sw1', label: 'SW1', dx: -80, dy: 0, domain: 'mixed', direction: 'in' },
      { id: 'blink', label: 'BLINK', dx: -80, dy: 60, domain: 'mixed', direction: 'out' },
      { id: 'count0', label: 'Q0', dx: 80, dy: -80, domain: 'mixed', direction: 'out' },
      { id: 'count1', label: 'Q1', dx: 80, dy: -60, domain: 'mixed', direction: 'out' },
      { id: 'count2', label: 'Q2', dx: 80, dy: -40, domain: 'mixed', direction: 'out' },
      { id: 'count3', label: 'Q3', dx: 80, dy: -20, domain: 'mixed', direction: 'out' },
      { id: 'seg0', label: 'S0', dx: 80, dy: 0, domain: 'mixed', direction: 'out' },
      { id: 'seg1', label: 'S1', dx: 80, dy: 20, domain: 'mixed', direction: 'out' },
      { id: 'seg2', label: 'S2', dx: 80, dy: 40, domain: 'mixed', direction: 'out' },
      { id: 'seg3', label: 'S3', dx: 80, dy: 60, domain: 'mixed', direction: 'out' },
      { id: 'seg4', label: 'S4', dx: 80, dy: 80, domain: 'mixed', direction: 'out' },
      { id: 'seg5', label: 'S5', dx: 0, dy: 100, domain: 'mixed', direction: 'out' },
      { id: 'seg6', label: 'S6', dx: 40, dy: 100, domain: 'mixed', direction: 'out' },
    ],
    defaultProps: {
      verilog: DEFAULT_FPGA_VERILOG,
      boardProfile: 'ice40_hx8k',
      bankAVccio: 3.3,
      bankBVccio: 3.3,
      vdd: 3.3,
      swMask: 0,
      portMapJson: '',
    },
    propSchemas: [
      {
        key: 'boardProfile',
        label: 'FPGA Silicon',
        kind: 'select',
        options: [
          { label: 'Lattice iCE40-HX8K', value: 'ice40_hx8k' },
          { label: 'Olimex iCE40HX8K-EVB (5V IN, GND, LEDs, buttons, 4 headers)', value: 'ice40_hx8k_evb' },
          { label: 'Lattice iCE40UP5K', value: 'ice40_up5k' },
          { label: 'Xilinx Artix-7 35T (Basys3/Nexys)', value: 'artix7_35t' },
          { label: 'Altera Cyclone IV (EP4CE6)', value: 'cyclone4_ep4ce6' },
          { label: 'Generic Verilog FPGA', value: 'generic_fpga' },
        ],
      },
      {
        key: 'bankAVccio',
        label: 'Bank A Vccio (CLK..Q3)',
        kind: 'select',
        unit: 'V',
        options: [
          { label: '3.3V LVCMOS', value: '3.3' },
          { label: '2.5V LVCMOS', value: '2.5' },
          { label: '1.8V LVCMOS', value: '1.8' },
        ],
      },
      {
        key: 'bankBVccio',
        label: 'Bank B Vccio (S0..S6)',
        kind: 'select',
        unit: 'V',
        options: [
          { label: '3.3V LVCMOS', value: '3.3' },
          { label: '2.5V LVCMOS', value: '2.5' },
          { label: '1.8V LVCMOS', value: '1.8' },
        ],
      },
    ],
  },

  mcu_rv32: {
    type: 'mcu_rv32',
    name: 'EleclyraUno RV32 (WASM)',
    shortName: 'RV32 MCU',
    category: 'programmable',
    description: '32-bit RISC-V RV32I WebAssembly microcontroller with GPIO, Hardware PWM, 10-bit ADC & UART.',
    width: 160,
    height: 280,
    pins: [
      { id: '5v', label: '5V', dx: -80, dy: -100, domain: 'power', direction: 'out' },
      { id: 'gnd', label: 'GND', dx: -80, dy: -80, domain: 'power', direction: 'bidir' },
      { id: 'a0', label: 'A0', dx: -80, dy: -40, domain: 'mixed', direction: 'bidir' },
      { id: 'a1', label: 'A1', dx: -80, dy: -20, domain: 'mixed', direction: 'bidir' },
      { id: 'a2', label: 'A2', dx: -80, dy: 0, domain: 'mixed', direction: 'bidir' },
      { id: 'd2', label: 'D2', dx: 80, dy: -100, domain: 'mixed', direction: 'bidir' },
      { id: 'd3', label: 'D3~', dx: 80, dy: -80, domain: 'mixed', direction: 'bidir' },
      { id: 'd4', label: 'D4', dx: 80, dy: -60, domain: 'mixed', direction: 'bidir' },
      { id: 'd5', label: 'D5~', dx: 80, dy: -40, domain: 'mixed', direction: 'bidir' },
      { id: 'd6', label: 'D6~', dx: 80, dy: -20, domain: 'mixed', direction: 'bidir' },
      { id: 'd9', label: 'D9~', dx: 80, dy: 0, domain: 'mixed', direction: 'bidir' },
      { id: 'd10', label: 'D10~', dx: 80, dy: 20, domain: 'mixed', direction: 'bidir' },
      { id: 'd11', label: 'D11~', dx: 80, dy: 40, domain: 'mixed', direction: 'bidir' },
      { id: 'd12', label: 'D12', dx: 80, dy: 60, domain: 'mixed', direction: 'bidir' },
      { id: 'd13', label: 'D13', dx: 80, dy: 80, domain: 'mixed', direction: 'bidir' },
      { id: 'd7', label: 'D7', dx: -80, dy: -60, domain: 'mixed', direction: 'bidir' },
      { id: 'a3', label: 'A3', dx: -80, dy: 20, domain: 'mixed', direction: 'bidir' },
      { id: 'a4', label: 'A4', dx: -80, dy: 40, domain: 'mixed', direction: 'bidir' },
      { id: 'a5', label: 'A5', dx: -80, dy: 60, domain: 'mixed', direction: 'bidir' },
      { id: '3v3', label: '3V3', dx: -80, dy: 80, domain: 'power', direction: 'out' },
      { id: 'gnd2', label: 'GND', dx: -80, dy: 100, domain: 'power', direction: 'bidir' },
      { id: 'd8', label: 'D8', dx: 80, dy: -120, domain: 'mixed', direction: 'bidir' },
      { id: 'd0', label: 'D0', dx: 80, dy: 100, domain: 'mixed', direction: 'bidir' },
      { id: 'd1', label: 'D1', dx: 80, dy: 120, domain: 'mixed', direction: 'bidir' },
    ],
    defaultProps: {
      code: DEFAULT_MCU_C_CODE,
      mode: 'c',
      clockHz: 1_000_000,
    },
    propSchemas: [
      { key: 'clockHz', label: 'Core Clock', kind: 'number', unit: 'Hz', min: 10000, max: 16_000_000, step: 100000 },
    ],
  },

  mcu_avr: {
    type: 'mcu_avr',
    name: 'ATmega328P (AVR8)',
    shortName: 'AVR UNO',
    category: 'programmable',
    description: 'Real 8-bit ATmega328P Arduino Uno emulator (avr8js) running compiled .hex / .elf binaries.',
    width: 160,
    height: 340,
    pins: [
      { id: '5v', label: '5V', dx: -80, dy: -120, domain: 'power', direction: 'out' },
      { id: 'gnd', label: 'GND', dx: -80, dy: -100, domain: 'power', direction: 'bidir' },
      { id: 'd0', label: 'D0/RX', dx: -80, dy: -60, domain: 'mixed', direction: 'bidir' },
      { id: 'a0', label: 'A0', dx: -80, dy: -20, domain: 'mixed', direction: 'bidir' },
      { id: 'a1', label: 'A1', dx: -80, dy: 0, domain: 'mixed', direction: 'bidir' },
      { id: 'a2', label: 'A2', dx: -80, dy: 20, domain: 'mixed', direction: 'bidir' },
      { id: 'a3', label: 'A3', dx: -80, dy: 40, domain: 'mixed', direction: 'bidir' },
      { id: 'a4', label: 'A4', dx: -80, dy: 60, domain: 'mixed', direction: 'bidir' },
      { id: 'a5', label: 'A5', dx: -80, dy: 80, domain: 'mixed', direction: 'bidir' },
      { id: 'd1', label: 'D1/TX', dx: 80, dy: -120, domain: 'mixed', direction: 'bidir' },
      { id: 'd2', label: 'D2', dx: 80, dy: -100, domain: 'mixed', direction: 'bidir' },
      { id: 'd3', label: 'D3~', dx: 80, dy: -80, domain: 'mixed', direction: 'bidir' },
      { id: 'd4', label: 'D4', dx: 80, dy: -60, domain: 'mixed', direction: 'bidir' },
      { id: 'd5', label: 'D5~', dx: 80, dy: -40, domain: 'mixed', direction: 'bidir' },
      { id: 'd6', label: 'D6~', dx: 80, dy: -20, domain: 'mixed', direction: 'bidir' },
      { id: 'd7', label: 'D7', dx: 80, dy: 0, domain: 'mixed', direction: 'bidir' },
      { id: 'd8', label: 'D8', dx: 80, dy: 20, domain: 'mixed', direction: 'bidir' },
      { id: 'd9', label: 'D9~', dx: 80, dy: 40, domain: 'mixed', direction: 'bidir' },
      { id: 'd10', label: 'D10~', dx: 80, dy: 60, domain: 'mixed', direction: 'bidir' },
      { id: 'd11', label: 'D11~', dx: 80, dy: 80, domain: 'mixed', direction: 'bidir' },
      { id: 'd12', label: 'D12', dx: 80, dy: 100, domain: 'mixed', direction: 'bidir' },
      { id: 'd13', label: 'D13', dx: 80, dy: 120, domain: 'mixed', direction: 'bidir' },
      { id: '3v3', label: '3V3', dx: -80, dy: -80, domain: 'power', direction: 'out' },
      { id: 'rst', label: 'RESET', dx: -80, dy: -40, domain: 'analog', direction: 'bidir' },
      { id: 'vin', label: 'VIN', dx: -80, dy: 100, domain: 'analog', direction: 'bidir' },
      { id: 'gnd2', label: 'GND', dx: -80, dy: 120, domain: 'power', direction: 'bidir' },
      { id: 'aref', label: 'AREF', dx: -80, dy: 140, domain: 'analog', direction: 'bidir' },
      { id: 'gnd3', label: 'GND', dx: 80, dy: 140, domain: 'power', direction: 'bidir' },
    ],
    defaultProps: {
      code: DEFAULT_AVR_C_CODE,
      mode: 'c',
      clockHz: 16_000_000,
    },
    propSchemas: [
      { key: 'clockHz', label: 'XTAL Clock', kind: 'number', unit: 'Hz', min: 1_000_000, max: 20_000_000, step: 1_000_000 },
    ],
  },

  mcu_rp2040: {
    type: 'mcu_rp2040',
    name: 'RP2040 Pico (ARM M0+)',
    shortName: 'RP2040',
    category: 'programmable',
    description: 'Real 32-bit ARM Cortex-M0+ Raspberry Pi Pico emulator (rp2040js) running .bin / .hex / .elf.',
    width: 160,
    height: 480,
    pins: [
      { id: '3v3', label: '3V3', dx: -80, dy: -120, domain: 'power', direction: 'out' },
      { id: 'gnd', label: 'GND', dx: -80, dy: -100, domain: 'power', direction: 'bidir' },
      { id: 'adc0', label: 'ADC0', dx: -80, dy: -40, domain: 'mixed', direction: 'bidir' },
      { id: 'adc1', label: 'ADC1', dx: -80, dy: -20, domain: 'mixed', direction: 'bidir' },
      { id: 'adc2', label: 'ADC2', dx: -80, dy: 0, domain: 'mixed', direction: 'bidir' },
      { id: 'gp25', label: 'GP25', dx: -80, dy: 60, domain: 'mixed', direction: 'bidir' },
      { id: 'gp14', label: 'GP14', dx: -80, dy: 100, domain: 'mixed', direction: 'bidir' },
      { id: 'gp15', label: 'GP15', dx: -80, dy: 120, domain: 'mixed', direction: 'bidir' },
      { id: 'gp0', label: 'GP0/TX', dx: 80, dy: -120, domain: 'mixed', direction: 'bidir' },
      { id: 'gp1', label: 'GP1/RX', dx: 80, dy: -100, domain: 'mixed', direction: 'bidir' },
      { id: 'gp2', label: 'GP2', dx: 80, dy: -80, domain: 'mixed', direction: 'bidir' },
      { id: 'gp3', label: 'GP3', dx: 80, dy: -60, domain: 'mixed', direction: 'bidir' },
      { id: 'gp4', label: 'GP4/SDA', dx: 80, dy: -40, domain: 'mixed', direction: 'bidir' },
      { id: 'gp5', label: 'GP5/SCL', dx: 80, dy: -20, domain: 'mixed', direction: 'bidir' },
      { id: 'gp6', label: 'GP6', dx: 80, dy: 0, domain: 'mixed', direction: 'bidir' },
      { id: 'gp7', label: 'GP7', dx: 80, dy: 20, domain: 'mixed', direction: 'bidir' },
      { id: 'gp8', label: 'GP8', dx: 80, dy: 40, domain: 'mixed', direction: 'bidir' },
      { id: 'gp9', label: 'GP9', dx: 80, dy: 60, domain: 'mixed', direction: 'bidir' },
      { id: 'gp10', label: 'GP10', dx: 80, dy: 80, domain: 'mixed', direction: 'bidir' },
      { id: 'gp11', label: 'GP11', dx: 80, dy: 100, domain: 'mixed', direction: 'bidir' },
      { id: 'gp12', label: 'GP12', dx: 80, dy: 120, domain: 'mixed', direction: 'bidir' },
      { id: '5v', label: 'VBUS', dx: -80, dy: -80, domain: 'power', direction: 'out' },
      { id: 'vsys', label: 'VSYS', dx: -80, dy: -60, domain: 'analog', direction: 'bidir' },
      { id: 'en', label: '3V3_EN', dx: -80, dy: 20, domain: 'analog', direction: 'bidir' },
      { id: 'run', label: 'RUN', dx: -80, dy: 40, domain: 'analog', direction: 'bidir' },
      { id: 'vref', label: 'ADC_VREF', dx: -80, dy: 80, domain: 'analog', direction: 'bidir' },
      { id: 'gnd2', label: 'GND', dx: -80, dy: 140, domain: 'power', direction: 'bidir' },
      { id: 'gnd3', label: 'AGND', dx: -80, dy: 160, domain: 'power', direction: 'bidir' },
      { id: 'gp13', label: 'GP13', dx: -80, dy: 180, domain: 'mixed', direction: 'bidir' },
      { id: 'gp16', label: 'GP16', dx: -80, dy: 200, domain: 'mixed', direction: 'bidir' },
      { id: 'gp17', label: 'GP17', dx: -80, dy: 220, domain: 'mixed', direction: 'bidir' },
      { id: 'gp18', label: 'GP18', dx: 80, dy: 140, domain: 'mixed', direction: 'bidir' },
      { id: 'gp19', label: 'GP19', dx: 80, dy: 160, domain: 'mixed', direction: 'bidir' },
      { id: 'gp20', label: 'GP20', dx: 80, dy: 180, domain: 'mixed', direction: 'bidir' },
      { id: 'gp21', label: 'GP21', dx: 80, dy: 200, domain: 'mixed', direction: 'bidir' },
      { id: 'gp22', label: 'GP22', dx: 80, dy: 220, domain: 'mixed', direction: 'bidir' },
      // the rest of the board's ground pins; appended so older saved circuits keep their pin order
      { id: 'gnd4', label: 'GND', dx: -80, dy: -160, domain: 'power', direction: 'bidir' },
      { id: 'gnd5', label: 'GND', dx: -80, dy: -140, domain: 'power', direction: 'bidir' },
      { id: 'gnd6', label: 'GND', dx: 80, dy: -180, domain: 'power', direction: 'bidir' },
      { id: 'gnd7', label: 'GND', dx: 80, dy: -160, domain: 'power', direction: 'bidir' },
      { id: 'gnd8', label: 'GND', dx: 80, dy: -140, domain: 'power', direction: 'bidir' },
    ],
    defaultProps: {
      code: DEFAULT_RP2040_C_CODE,
      mode: 'c',
      clockHz: 12_000_000,
    },
    propSchemas: [
      { key: 'clockHz', label: 'Sys Clock', kind: 'number', unit: 'Hz', min: 1_000_000, max: 125_000_000, step: 1_000_000 },
    ],
  },

  custom_ic: {
    type: 'custom_ic',
    name: 'Custom IC',
    shortName: 'IC',
    category: 'custom',
    description: 'User-defined DIP/QFP/BGA chip (Sub-Circuit, Script, Verilog HDL, or SPICE model).',
    width: 120,
    height: 80,
    pins: [
      { id: 'in', label: 'IN', dx: -60, dy: 0, domain: 'mixed', direction: 'in' },
      { id: 'out', label: 'OUT', dx: 60, dy: 0, domain: 'mixed', direction: 'out' },
    ],
    defaultProps: {
      customIcId: '',
      vdd: 5.0,
    },
    propSchemas: [
      { key: 'vdd', label: 'Logic VDD', kind: 'number', unit: 'V', min: 1.8, max: 12, step: 0.1 },
    ],
  },

  ...EXTENDED_COMPONENT_CATALOG,
  current_source: upgradeCurrentSource(EXTENDED_COMPONENT_CATALOG.current_source),
};

COMPONENT_CATALOG.func_gen = upgradeFunctionGenerator(COMPONENT_CATALOG.func_gen);

/** Resolves a component's effective definition, hydrating Custom ICs & Builtin Devices dynamically */
export function getComponentDef(
  comp: PlacedComponent,
  customIcs?: Record<string, CustomIcDefinition>,
): ComponentDefinition {
  const devId = typeof comp.props.deviceId === 'string' ? comp.props.deviceId : '';
  if (devId && BUILTIN_DEVICE_DEFS[devId]) {
    return BUILTIN_DEVICE_DEFS[devId]!;
  }
  if (devId && Object.hasOwn(SOURCE_DEVICE_DEFS, devId)) {
    return SOURCE_DEVICE_DEFS[devId]!;
  }
  // Choosing the Olimex iCE40HX8K-EVB silicon on any FPGA part gives it that board's pins (supply, buttons, LEDs, headers)
  if (comp.type === 'fpga' && comp.props.boardProfile === 'ice40_hx8k_evb' && BUILTIN_DEVICE_DEFS.fpga_olimex_hx8k_evb) {
    return BUILTIN_DEVICE_DEFS.fpga_olimex_hx8k_evb;
  }
  if (comp.type === 'custom_ic') {
    const ic = customIcs?.[String(comp.props.customIcId ?? '')];
    if (ic) {
      return {
        type: 'custom_ic',
        name: ic.name,
        shortName: ic.shortName,
        category: 'custom',
        description: ic.description,
        width: ic.width,
        height: ic.height,
        pins: ic.pins.map((p) => ({
          id: p.id,
          label: p.label,
          dx: p.dx,
          dy: p.dy,
          domain: p.domain,
          direction: p.direction,
        })),
        defaultProps: {
          customIcId: ic.id,
          vdd: 5.0,
          ...(ic.script?.defaultParams ?? {}),
        },
        propSchemas: [
          { key: 'vdd', label: 'Logic VDD', kind: 'number', unit: 'V', min: 1.8, max: 12, step: 0.1 },
          ...(ic.script?.paramSchemas ?? []),
        ],
      };
    }
  }
  return COMPONENT_CATALOG[comp.type];
}

export function getWorldPinPosition(
  comp: PlacedComponent,
  pinId: string,
  customIcs?: Record<string, CustomIcDefinition>,
): Point | null {
  const def = getComponentDef(comp, customIcs);
  const pin = def.pins.find((p) => p.id === pinId);
  if (!pin) return null;
  return rotateOffset(comp.x, comp.y, pin.dx, pin.dy, comp.rotation);
}

export function getAllWorldPins(
  comp: PlacedComponent,
  customIcs?: Record<string, CustomIcDefinition>,
): Array<{ pinId: string; label: string; x: number; y: number }> {
  const def = getComponentDef(comp, customIcs);
  return def.pins.map((pin) => {
    const pt = rotateOffset(comp.x, comp.y, pin.dx, pin.dy, comp.rotation);
    return { pinId: pin.id, label: pin.label, x: pt.x, y: pt.y };
  });
}

export function rotateOffset(cx: number, cy: number, dx: number, dy: number, rotation: 0 | 90 | 180 | 270): Point {
  switch (rotation) {
    case 0:
      return { x: cx + dx, y: cy + dy };
    case 90:
      return { x: cx - dy, y: cy + dx };
    case 180:
      return { x: cx - dx, y: cy - dy };
    case 270:
      return { x: cx + dy, y: cy - dx };
  }
}
