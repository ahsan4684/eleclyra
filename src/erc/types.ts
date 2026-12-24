export type ErcSeverity = 'error' | 'warn' | 'info';

export type ErcRule =
  | 'not-wired'
  | 'open-pin'
  | 'no-ground'
  | 'unpowered'
  | 'supply-voltage'
  | 'source-short'
  | 'source-conflict'
  | 'output-conflict'
  | 'led-no-resistor'
  | 'led-reversed'
  | 'cap-reversed'
  | 'cap-voltage'
  | 'i2c-pullup'
  | 'i2c-address'
  | 'floating-input'
  | 'flyback-missing'
  | 'flyback-reversed'
  | 'pin-current'
  | 'pin-voltage';

export interface ErcProblem {
  /** Stable while the problem exists (usable as a React key) */
  id: string;
  rule: ErcRule;
  severity: ErcSeverity;
  /** What is wrong, in plain words */
  message: string;
  /** What to do about it */
  fix: string;
  /** Parts involved; clicking the problem selects them */
  componentIds: string[];
}
