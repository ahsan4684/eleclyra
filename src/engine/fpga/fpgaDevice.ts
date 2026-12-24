import type { FpgaTelemetry, LogicValue, PlacedComponent } from '../types.ts';
import {
  expandVerilogPorts,
  parseFpgaBoardConfig,
  resolveFpgaPinBindings,
  type FpgaBoardConfig,
  type FpgaPinBinding,
} from './boards.ts';
import { FpgaInstance, type VerilogError } from './verilog.ts';

/**
 * stateful virtual FPGA device controller wrapping a synthesized FpgaInstance,
 * board silicon profile (iCE40-HX8K / Artix-7 XC7A35T), dual I/O bank Vccio rails,
 * top-level port-to-pin mapping, and onboard switches/LEDs.
 */
export class FpgaDevice {
  public source = '';
  private configSig = '';
  public inst: FpgaInstance;
  public boardConfig: FpgaBoardConfig;
  public bindings: FpgaPinBinding[] = [];
  private bindingByPin = new Map<string, FpgaPinBinding>();
  /** Port bits that no board pin could take */
  private unboundPorts: string[] = [];

  constructor(comp: PlacedComponent) {
    this.source = String(comp.props.verilog ?? '');
    this.inst = new FpgaInstance(this.source);
    this.boardConfig = parseFpgaBoardConfig(comp.props);
    this.configSig = this.computeConfigSig(comp.props);
    this.refreshBindings();
  }

  private computeConfigSig(props: Record<string, unknown>): string {
    return [
      String(props.boardProfile ?? 'ice40_hx8k'),
      String(props.bankAVccio ?? props.vdd ?? ''),
      String(props.bankBVccio ?? ''),
      String(props.portMapJson ?? ''),
    ].join('|');
  }

  private refreshBindings(): void {
    this.bindings = resolveFpgaPinBindings(this.inst.compiled.ports, {
      boardProfile: this.boardConfig.profile.id,
      bankAVccio: this.boardConfig.bankAVccio,
      bankBVccio: this.boardConfig.bankBVccio,
      portMapJson: JSON.stringify(this.boardConfig.userPortMap),
    });
    this.bindingByPin.clear();
    for (const b of this.bindings) {
      this.bindingByPin.set(b.pinId, b);
    }
    const bound = new Set(this.bindings.map((b) => b.portBit));
    this.unboundPorts = expandVerilogPorts(this.inst.compiled.ports)
      .map((b) => b.bitSignal)
      .filter((name) => !bound.has(name));
  }

  /** Compiler warnings, plus one for ports that are left unconnected on this board */
  warnings(): VerilogError[] {
    const list = [...this.inst.compiled.warnings];
    const n = this.unboundPorts.length;
    if (n > 0) {
      const names = this.unboundPorts.slice(0, 8).join(', ') + (n > 8 ? ', ...' : '');
      const message = `${n} port bit(s) have no pin on this board and are not connected: ${names}`;
      list.push({ line: 1, col: 1, message });
    }
    return list;
  }

  reset(): void {
    this.inst.reset();
  }

  /**
   * Synchronizes RTL source compilation and board/port bindings when component props change.
   * Returns true if port bindings changed (topology may need re-evaluation).
   */
  sync(comp: PlacedComponent): boolean {
    const nextSrc = String(comp.props.verilog ?? '');
    const nextCfgSig = this.computeConfigSig(comp.props);
    let changed = false;

    if (nextSrc !== this.source) {
      this.source = nextSrc;
      this.inst = new FpgaInstance(nextSrc);
      changed = true;
    }
    if (nextCfgSig !== this.configSig || changed) {
      this.configSig = nextCfgSig;
      this.boardConfig = parseFpgaBoardConfig(comp.props);
      this.refreshBindings();
      changed = true;
    } else {
      // Update lightweight switch mask without rebuilding bindings
      this.boardConfig = parseFpgaBoardConfig(comp.props);
    }

    return changed;
  }

  getBinding(pinId: string): FpgaPinBinding | undefined {
    return this.bindingByPin.get(pinId);
  }

  /**
   * Evaluates one delta/clock step of the FPGA module.
   * Translates between physical schematic pins (+ onboard SW0..SW3 slide switches)
   * and Verilog top-level port signals.
   */
  evaluateStep(
    comp: PlacedComponent,
    samplePin: (pinId: string, vccio: number) => { logic: LogicValue; wired: boolean },
  ): Record<string, LogicValue> {
    if (this.inst.compiled.errors.length > 0) {
      return {};
    }

    const swMask = Number(comp.props.swMask ?? 0) & 0x0f;
    const verilogInputs: Record<string, LogicValue> = {};

    // First sample all schematic pins bound to Verilog inputs / inouts
    for (const b of this.bindings) {
      if (!b.flatPort || (b.direction !== 'in' && b.direction !== 'inout')) continue;
      const sampled = samplePin(b.pinId, b.vccio);
      let val = sampled.logic;

      // Apply onboard SW0..SW3 slide switch state if pin matches sw0..sw3 (unwired overrides or OR'd when active)
      if (b.pinId === 'sw0' && (!sampled.wired || (swMask & 1) !== 0)) {
        if ((swMask & 1) !== 0) val = '1';
      } else if (b.pinId === 'sw1' && (!sampled.wired || (swMask & 2) !== 0)) {
        if ((swMask & 2) !== 0) val = '1';
      }

      verilogInputs[b.flatPort] = val;
      if (b.portBit) verilogInputs[b.portBit] = val;
    }

    // Also mirror onboard SW0..SW3 directly to Verilog signals named sw[0..3] or btn[0..3] if unwired
    for (let i = 0; i < 4; i++) {
      const bitOn: LogicValue = ((swMask >> i) & 1) === 1 ? '1' : '0';
      if (bitOn === '1') {
        if (verilogInputs[`sw${i}`] !== '1') verilogInputs[`sw${i}`] = '1';
        if (verilogInputs[`sw[${i}]`] !== '1') verilogInputs[`sw[${i}]`] = '1';
        if (verilogInputs[`btn${i}`] !== '1') verilogInputs[`btn${i}`] = '1';
        if (verilogInputs[`btn[${i}]`] !== '1') verilogInputs[`btn[${i}]`] = '1';
      }
    }

    const outPorts = this.inst.evaluate(verilogInputs);
    const outByPin: Record<string, LogicValue> = {};

    for (const b of this.bindings) {
      if (b.direction !== 'out' && b.direction !== 'inout') continue;
      if (!b.flatPort) continue;
      const v = outPorts[b.flatPort] ?? (b.portBit ? outPorts[b.portBit] : undefined);
      if (v !== undefined) {
        outByPin[b.pinId] = v;
      }
    }

    return outByPin;
  }

  /** Computes 4-bit onboard status LED bitmask from synthesized registers/signals. */
  computeOnboardLeds(): number {
    const ledSig = this.inst.state.get('led') ?? this.inst.state.get('leds');
    if (ledSig !== undefined && this.inst.compiled.signals.has('led')) {
      return ledSig & 0x0f;
    }
    if (this.inst.compiled.signals.has('leds')) {
      return (this.inst.state.get('leds') ?? 0) & 0x0f;
    }
    if (this.inst.compiled.signals.has('count')) {
      return (this.inst.state.get('count') ?? 0) & 0x0f;
    }
    let mask = 0;
    for (let i = 0; i < 4; i++) {
      const bit = this.inst.state.get(`led${i}`) ?? this.inst.state.get(`count${i}`) ?? 0;
      if ((bit & 1) === 1) mask |= 1 << i;
    }
    if ((this.inst.state.get('blink') ?? 0) & 1) mask |= 1;
    return mask & 0x0f;
  }

  buildTelemetry(
    comp: PlacedComponent,
    pinStates: Record<string, LogicValue>,
  ): FpgaTelemetry {
    const regValues: Record<string, number> = {};
    for (const [name, decl] of this.inst.compiled.signals) {
      if (decl.kind === 'reg' || decl.direction === 'output' || decl.direction === 'inout') {
        regValues[name] = this.inst.state.get(name) ?? 0;
      }
    }

    return {
      compiled: this.inst.compiled.errors.length === 0,
      compileErrors: this.inst.compiled.errors,
      compileWarnings: this.warnings(),
      moduleName: this.inst.compiled.moduleName,
      boardProfile: this.boardConfig.profile.id,
      bankAVccio: this.boardConfig.bankAVccio,
      bankBVccio: this.boardConfig.bankBVccio,
      lutCount: this.inst.compiled.lutCount,
      ffCount: this.inst.compiled.ffCount,
      netCount: this.inst.compiled.netCount,
      regValues,
      pinStates,
      ports: this.inst.compiled.ports,
      pinBindings: this.bindings,
      onboardSwitches: Number(comp.props.swMask ?? 0) & 0x0f,
      onboardLeds: this.computeOnboardLeds(),
      displayLog: [...this.inst.displayLog],
    };
  }
}
