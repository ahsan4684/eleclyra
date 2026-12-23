import type { ComponentDefinition, PinDef, PropSchema, PropValue } from '../types.ts';

/**
 * Extra lab sources. They are "device parts" (`props.deviceId`) on existing archetypes, so no new ComponentType is
 * needed: two-terminal voltage sources reuse `func_gen`, dependent sources reuse `comparator` (generic package).
 */
type SourceDef = ComponentDefinition & { deviceId: string };

const pin = (id: string, label: string, dx: number, dy: number, direction: PinDef['direction']): PinDef => ({
  id,
  label,
  dx,
  dy,
  domain: 'analog',
  direction,
});

const num = (key: string, label: string, unit: string, min: number, max: number, step: number): PropSchema => ({
  key,
  label,
  kind: 'number',
  unit,
  min,
  max,
  step,
});

function twoPin(id: string, shortName: string, name: string, description: string, labels: [string, string], props: Record<string, PropValue>, propSchemas: PropSchema[]): SourceDef {
  return {
    deviceId: id,
    type: 'func_gen',
    name,
    shortName,
    category: 'power',
    description,
    width: 80,
    height: 80,
    pins: [pin('pos', labels[0], 0, -40, 'out'), pin('neg', labels[1], 0, 40, 'out')],
    defaultProps: { deviceId: id, ...props },
    propSchemas,
  };
}

function fourPin(id: string, shortName: string, name: string, description: string, inputs: [PinDef['id'], string, PinDef['id'], string], props: Record<string, PropValue>, propSchemas: PropSchema[]): SourceDef {
  return {
    deviceId: id,
    type: 'comparator',
    name,
    shortName,
    category: 'power',
    description,
    width: 120,
    height: 80,
    pins: [
      pin(inputs[0], inputs[1], -60, -20, 'in'),
      pin(inputs[2], inputs[3], -60, 20, 'in'),
      pin('pos', 'OUT+', 60, -20, 'out'),
      pin('neg', 'OUT-', 60, 20, 'out'),
    ],
    defaultProps: { deviceId: id, ...props },
    propSchemas,
  };
}

const V_CTRL: [string, string, string, string] = ['cp', 'C+', 'cn', 'C-'];
const I_CTRL: [string, string, string, string] = ['cp', 'I in', 'cn', 'I out'];

export const SOURCE_DEVICE_DEFS: Record<string, SourceDef> = Object.fromEntries(
  [
    twoPin(
      'src_mains',
      'MAINS',
      'AC Mains Supply',
      'Sine supply set in volts RMS (230 V / 50 Hz or 120 V / 60 Hz) with a soft start and a small line resistance, ready to feed a transformer primary.',
      ['L', 'N'],
      { vrms: 230, frequency: 50, phase: 0, softStartMs: 40, rSource: 0.4 },
      [
        num('vrms', 'Voltage (RMS)', 'V', 1, 480, 1),
        num('frequency', 'Frequency', 'Hz', 16, 400, 1),
        num('phase', 'Start Phase', '°', -360, 360, 5),
        num('softStartMs', 'Soft Start', 'ms', 0, 1000, 10),
        num('rSource', 'Line Resistance', 'Ω', 0, 100, 0.1),
      ],
    ),
    twoPin(
      'src_noise',
      'NOISE',
      'Noise Source',
      'Repeatable band-limited white noise (Gaussian or uniform) set by RMS level, bandwidth and seed.',
      ['OUT', 'REF'],
      { rms: 0.1, bandwidth: 1000, offset: 0, seed: 1, distribution: 'gaussian' },
      [
        num('rms', 'Level (RMS)', 'V', 0, 50, 0.01),
        num('bandwidth', 'Bandwidth', 'Hz', 1, 5000, 10),
        num('offset', 'DC Offset', 'V', -50, 50, 0.1),
        num('seed', 'Seed', '', 0, 1000000, 1),
        {
          key: 'distribution',
          label: 'Distribution',
          kind: 'select',
          options: [
            { label: 'Gaussian', value: 'gaussian' },
            { label: 'Uniform', value: 'uniform' },
          ],
        },
      ],
    ),
    fourPin(
      'src_behavioral',
      'B-SRC',
      'Behavioural Source',
      'Output voltage or current from a formula of v1, v2 (inputs measured against OUT-) and time t, e.g. "v1*v2", "limit(10*v1,-5,5)" or "v1>2.5 ? 5 : 0".',
      ['in1', 'IN1', 'in2', 'IN2'],
      { expr: 'v1 * v2', output: 'voltage' },
      [
        { key: 'expr', label: 'Formula', kind: 'code' },
        {
          key: 'output',
          label: 'Output',
          kind: 'select',
          options: [
            { label: 'Voltage (V)', value: 'voltage' },
            { label: 'Current (A)', value: 'current' },
          ],
        },
      ],
    ),
    fourPin('src_vcvs', 'VCVS', 'Voltage-Controlled Voltage Source (E)', 'Output voltage = gain × (C+ − C-).', V_CTRL, { gain: 10 }, [
      num('gain', 'Voltage Gain', 'V/V', -100000, 100000, 0.1),
    ]),
    fourPin('src_vccs', 'VCCS', 'Voltage-Controlled Current Source (G)', 'Current out of OUT+ = gm × (C+ − C-).', V_CTRL, { gm: 0.001 }, [
      num('gm', 'Transconductance', 'S', -1000, 1000, 0.001),
    ]),
    fourPin('src_ccvs', 'CCVS', 'Current-Controlled Voltage Source (H)', 'Output voltage = r × the current flowing from "I in" to "I out".', I_CTRL, { r: 1000 }, [
      num('r', 'Transresistance', 'Ω', -1000000, 1000000, 1),
    ]),
    fourPin('src_cccs', 'CCCS', 'Current-Controlled Current Source (F)', 'Current out of OUT+ = gain × the current flowing from "I in" to "I out".', I_CTRL, { gain: 100 }, [
      num('gain', 'Current Gain', 'A/A', -100000, 100000, 1),
    ]),
  ].map((d) => [d.deviceId, d]),
);

const PWL_PROPS: PropSchema[] = [
  { key: 'pwl', label: 'PWL points (time value, …)', kind: 'code' },
  { key: 'pwlRepeat', label: 'Repeat PWL', kind: 'boolean' },
];
const PWL_DEFAULT = '0 0, 1m 5, 2m 5, 3m 0';

/** Adds phase and PWL to the built-in function generator definition. */
export function upgradeFunctionGenerator(def: ComponentDefinition): ComponentDefinition {
  return {
    ...def,
    description: 'Time-varying waveform generator (Sine, Square, Triangle, Sawtooth, Pulse, PWL) with offset and phase.',
    defaultProps: { ...def.defaultProps, phase: 0, pwl: PWL_DEFAULT, pwlRepeat: true },
    propSchemas: [
      ...def.propSchemas.map((s) =>
        s.key === 'waveform' ? { ...s, options: [...(s.options ?? []), { label: 'Piecewise linear (PWL)', value: 'pwl' }] } : s,
      ),
      num('phase', 'Phase', '°', -360, 360, 5),
      ...PWL_PROPS,
    ],
  };
}

/** Lets the current source follow a waveform; "DC" (the default) behaves exactly as before. */
export function upgradeCurrentSource(def: ComponentDefinition): ComponentDefinition {
  return {
    ...def,
    name: 'Current Source (DC / Waveform)',
    description: 'Forces a set current: constant, or a sine / square / triangle / sawtooth / pulse / PWL waveform on top of it.',
    defaultProps: { ...def.defaultProps, waveform: 'dc', amplitude: 0.01, frequency: 1000, phase: 0, duty: 0.5, pwl: '0 0, 1m 10m, 2m 0', pwlRepeat: true },
    propSchemas: [
      {
        key: 'waveform',
        label: 'Waveform',
        kind: 'select',
        options: [
          { label: 'DC', value: 'dc' },
          { label: 'Sine', value: 'sine' },
          { label: 'Square', value: 'square' },
          { label: 'Triangle', value: 'triangle' },
          { label: 'Sawtooth', value: 'sawtooth' },
          { label: 'Pulse', value: 'pulse' },
          { label: 'Piecewise linear (PWL)', value: 'pwl' },
        ],
      },
      ...def.propSchemas.map((s) => (s.key === 'current' ? { ...s, label: 'Current (DC / offset)' } : s)),
      num('amplitude', 'Amplitude (Peak)', 'A', 0, 20, 0.001),
      num('frequency', 'Frequency', 'Hz', 0.5, 20000, 1),
      num('phase', 'Phase', '°', -360, 360, 5),
      { key: 'duty', label: 'Duty Cycle', kind: 'range', min: 0.05, max: 0.95, step: 0.05 },
      ...PWL_PROPS,
    ],
  };
}
