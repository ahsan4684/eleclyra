import type { ComponentDefinition } from './types.ts';

/**
 * Handheld digital multimeter archetype. Three jacks like a real bench meter:
 *   vp  = red lead in the V/Ω/Hz/diode/capacitance ("VΩ") jack
 *   com = black lead in COM
 *   ma  = red lead in the mA/A jack (series ammeter through an internal shunt + fuse)
 * Electrical behaviour lives in `models/dmm.ts` and is stamped by `mna/parametricStamp.ts`.
 */
export const DMM_COMPONENT_DEF: ComponentDefinition = {
  type: 'dmm',
  name: 'Digital Multimeter (True-RMS)',
  shortName: 'DMM',
  category: 'interface',
  description:
    'Bench DMM: DC/AC V (10 MΩ), DC/AC A (shunt burden + fuse), Ω, continuity, diode, capacitance, frequency. Red lead in VΩ (vp) or mA/A (ma) jack, black in COM.',
  width: 80,
  height: 120,
  pins: [
    { id: 'ma', label: 'A', dx: -20, dy: 60, domain: 'analog', direction: 'bidir' },
    { id: 'com', label: 'COM', dx: 0, dy: 60, domain: 'analog', direction: 'bidir' },
    { id: 'vp', label: 'VΩ', dx: 20, dy: 60, domain: 'analog', direction: 'bidir' },
  ],
  defaultProps: {
    mode: 'dcv',
    range: 'auto',
    hold: false,
    rel: false,
    minMax: 'off',
    sound: false,
    fuseBlown: false,
    fuseReset: 0,
  },
  propSchemas: [
    {
      key: 'mode',
      label: 'Function',
      kind: 'select',
      options: [
        { label: 'DC Voltage (V⎓)', value: 'dcv' },
        { label: 'AC Voltage (V~, True-RMS)', value: 'acv' },
        { label: 'DC Current (A⎓) — red lead in A jack', value: 'dca' },
        { label: 'AC Current (A~) — red lead in A jack', value: 'aca' },
        { label: 'Resistance (Ω)', value: 'ohms' },
        { label: 'Continuity (beep < 30 Ω)', value: 'continuity' },
        { label: 'Diode Test (1 mA)', value: 'diode' },
        { label: 'Capacitance (F)', value: 'capacitance' },
        { label: 'Frequency / Duty (Hz)', value: 'frequency' },
      ],
    },
    {
      key: 'range',
      label: 'Range',
      kind: 'select',
      options: [
        { label: 'Auto', value: 'auto' },
        { label: 'Manual 1 (lowest)', value: '1' },
        { label: 'Manual 2', value: '2' },
        { label: 'Manual 3', value: '3' },
        { label: 'Manual 4', value: '4' },
        { label: 'Manual 5', value: '5' },
        { label: 'Manual 6 (highest)', value: '6' },
      ],
    },
    {
      key: 'minMax',
      label: 'MIN / MAX',
      kind: 'select',
      options: [
        { label: 'Off', value: 'off' },
        { label: 'MAX', value: 'max' },
        { label: 'MIN', value: 'min' },
      ],
    },
    { key: 'hold', label: 'Data Hold', kind: 'boolean' },
    { key: 'rel', label: 'Relative (zero)', kind: 'boolean' },
    { key: 'sound', label: 'Continuity Beeper Sound', kind: 'boolean' },
    { key: 'fuseBlown', label: 'Internal Fuse Blown', kind: 'boolean' },
  ],
};
