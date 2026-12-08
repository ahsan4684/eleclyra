import type {
  PinDirection,
  PinDomain,
  PlacedComponent,
  PropSchema,
  PropValue,
  WireSegment,
} from '../types.ts';

export type CustomIcPackageType = 'dip' | 'qfp' | 'bga' | 'custom';
export type CustomIcBrainMode = 'subcircuit' | 'script' | 'verilog' | 'spice';
export type CustomIcPinSide = 'left' | 'right' | 'top' | 'bottom';

export interface CustomIcPinDef {
  id: string;
  label: string;
  dx: number;
  dy: number;
  domain: PinDomain;
  direction: PinDirection;
  pinNumber: number;
  side: CustomIcPinSide;
}

export interface SubcircuitPortBinding {
  externalPinId: string;
  internalCompId: string;
  internalPinId: string;
}

export interface CustomIcSubcircuitBrain {
  components: PlacedComponent[];
  wires: WireSegment[];
  portBindings: SubcircuitPortBinding[];
}

export interface CustomIcScriptBrain {
  /** User TypeScript/JavaScript function body or `function onTick(pins, dt, state)` */
  source: string;
  defaultParams?: Record<string, PropValue>;
  paramSchemas?: PropSchema[];
}

export interface CustomIcVerilogBrain {
  source: string;
  vdd?: number;
}

export interface CustomIcSpiceBrain {
  source: string;
}

/**
 * Portable standalone Custom IC definition serialized into `.ic.json`
 * and bundled inside `.circuit.json` under `customIcs`.
 */
export interface CustomIcDefinition {
  schema: 'eleclyra.ic.v1';
  version: 1;
  id: string;
  name: string;
  shortName: string;
  description: string;
  packageType: CustomIcPackageType;
  width: number;
  height: number;
  pins: CustomIcPinDef[];
  brainMode: CustomIcBrainMode;
  accentColor?: string;
  symbolSvg: string;
  createdAt?: string;
  subcircuit?: CustomIcSubcircuitBrain;
  script?: CustomIcScriptBrain;
  verilog?: CustomIcVerilogBrain;
  spice?: CustomIcSpiceBrain;
}
