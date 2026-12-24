import { getComponentDef } from '../catalog.ts';
import { clockHz } from '../clockFreq.ts';
import { expandCustomSubcircuits, type ExpandedCircuit } from '../customIc/expand.ts';
import { CustomScriptEngine } from '../customIc/scriptEngine.ts';
import { DigitalEngine } from '../digital/digitalEngine.ts';
import { createVirtualMcu, isMcuComponentType, type McuComponentType } from '../mcu/registry.ts';
import type { FirmwareBinaryPayload, VirtualMCU } from '../mcu/virtualMcu.ts';
import { MnaSolver, type MixedSignalDriver } from '../mna/mnaSolver.ts';
import { computeWireCurrents } from '../mna/wireCurrents.ts';
import { compileNetlist } from '../netlist.ts';
import type {
  CircuitDocument,
  CompiledNetlist,
  ComponentTelemetry,
  DmmTelemetry,
  FpgaTelemetry,
  LogicChannelMeta,
  LogicSampleEvent,
  McuTelemetry,
  PlacedComponent,
  ProbeChannel,
  ProbeSampleFrame,
} from '../types.ts';

export interface KernelSnapshot {
  simTime: number;
  stepCount: number;
  converged: boolean;
  nrIterations: number;
  nodeVoltages: Float64Array;
  wireCurrents: Float64Array;
  netlist: CompiledNetlist;
  componentTelemetry: Record<string, ComponentTelemetry>;
  mcuStates: Record<string, McuTelemetry>;
  fpgaStates: Record<string, FpgaTelemetry>;
  probeFrames: ProbeSampleFrame[];
  logicChannels: LogicChannelMeta[];
  logicSamples: LogicSampleEvent[];
}

/**
 * Unified Mixed-Signal Simulation Kernel (MNA + Event-Driven Digital/FPGA + WASM RV32IM MCU).
 * Pure TypeScript/WASM with zero DOM/React/Worker dependencies so it runs identically
 * in Web Workers and Vitest integration suites.
 */
/**
 * WS2812 data path: each strip a sketch showed starts at its MCU pin (series resistors allowed), gives its first
 * pixel to the LED on that wire and the rest to whatever hangs on that LED's DOUT.
 */
function addressableColours(
  mcus: ReadonlyMap<string, VirtualMCU>,
  components: CircuitDocument['components'],
  netlist: CompiledNetlist,
  volts: Float64Array,
): Record<string, string> {
  const out: Record<string, string> = {};
  const node = (id: string, pin: string): number => netlist.pinToNode[`${id}:${pin}`] ?? 0;
  const leds = components.filter((c) => c.props.deviceId === 'ws2812b');
  if (!leds.length) return out;
  for (const [mcuId, mcu] of mcus) {
    for (const strip of mcu.ledStrips()) {
      const wired = new Set([node(mcuId, strip.pinId)]);
      wired.delete(0);
      for (const n of wired) {
        for (const r of components) {
          if (r.type !== 'resistor') continue;
          const a = node(r.id, 'a');
          const b = node(r.id, 'b');
          if (a === n && b > 0) wired.add(b);
          if (b === n && a > 0) wired.add(a);
        }
      }
      const seen = new Set<string>();
      let layer = leds.filter((c) => wired.has(node(c.id, 'din')));
      for (let i = 0; layer.length > 0; i++) {
        const next: typeof leds = [];
        for (const led of layer) {
          seen.add(led.id);
          const powered = (volts[node(led.id, 'vdd')] ?? 0) - (volts[node(led.id, 'gnd')] ?? 0) > 3;
          // an LED the data does not reach keeps showing nothing
          out[led.id] = `#${(powered && i < strip.pixels.length ? strip.pixels[i]! & 0xffffff : 0).toString(16).padStart(6, '0')}`;
          const dout = node(led.id, 'dout');
          if (dout > 0) next.push(...leds.filter((c) => !seen.has(c.id) && node(c.id, 'din') === dout));
        }
        layer = next;
      }
    }
  }
  return out;
}

export class SimulationKernel {
  private doc: CircuitDocument;
  private expanded: ExpandedCircuit;
  private netlist: CompiledNetlist;
  private mna = new MnaSolver();
  private digital = new DigitalEngine();
  private scriptEngine = new CustomScriptEngine();
  private mcus = new Map<string, VirtualMCU>();
  private mcuSignatures = new Map<string, string>();

  public simTime = 0;
  public stepCount = 0;
  private lastConverged = true;
  private lastNrIters = 1;
  private lastNodeVoltages: Float64Array;
  private lastWireCurrents: Float64Array;
  private lastCompTelemetry: Record<string, ComponentTelemetry> = {};
  private lastMcuStates: Record<string, McuTelemetry> = {};
  private lastFpgaStates: Record<string, FpgaTelemetry> = {};
  private logicChannels: LogicChannelMeta[] = [];
  private lastLogicMask = 0;
  private hasEmittedInitialLogic = false;
  /** Source-level debugger (src/debugger); null unless the worker attaches one */
  public debug: { beforeAdvance(mcus: ReadonlyMap<string, VirtualMCU>): void; shouldStop(): boolean } | null = null;

  constructor(initialDoc: CircuitDocument) {
    this.doc = initialDoc;
    this.expanded = expandCustomSubcircuits(
      initialDoc.components,
      initialDoc.wires,
      initialDoc.customIcs,
    );
    this.netlist = compileNetlist(
      initialDoc.components,
      initialDoc.wires,
      initialDoc.customIcs,
    );
    this.lastNodeVoltages = new Float64Array(this.netlist.nodeCount);
    this.lastWireCurrents = new Float64Array(initialDoc.wires.length);
    this.logicChannels = this.buildLogicChannels();
    this.syncProgrammableDevices();
  }

  private buildLogicChannels(): LogicChannelMeta[] {
    const candidates: Array<{ meta: LogicChannelMeta; priority: number }> = [];
    const seenNodes = new Set<number>();

    const isDigitalComp = (comp: CircuitDocument['components'][number]) =>
      comp.type === 'mcu_rv32' ||
      comp.type === 'mcu_avr' ||
      comp.type === 'mcu_rp2040' ||
      comp.type === 'fpga' ||
      comp.type === 'clock' ||
      comp.type === 'xtal_osc' ||
      comp.type === 'pll' ||
      comp.type === 'buffer_tristate' ||
      comp.type === 'level_shifter' ||
      comp.type === 'adc_ic' ||
      comp.type === 'transceiver_bus' ||
      comp.type === 'usb_uart' ||
      comp.type === 'logic_in' ||
      comp.type === 'logic_probe' ||
      comp.type === 'dff' ||
      comp.type === 'jkff' ||
      comp.type === 'counter4' ||
      comp.type === 'mux4' ||
      comp.type === 'lcd_16x2' ||
      comp.type.startsWith('gate_') ||
      Boolean(comp.props.deviceId);

    for (const comp of this.doc.components) {
      if (!isDigitalComp(comp) && comp.type !== 'custom_ic') continue;
      const def = getComponentDef(comp, this.doc.customIcs);
      for (const pin of def.pins) {
        if (pin.domain === 'power') continue;
        const key = `${comp.id}:${pin.id}`;
        const node = this.netlist.pinToNode[key];
        if (node === undefined || node <= 0) continue;
        const netMemberCount = this.netlist.nodePins[node]?.length ?? 0;
        const wired = netMemberCount >= 2;
        const isDPort = !isMcuComponentType(comp.type) || pin.id.startsWith('d') || pin.id.startsWith('gp');
        const prio =
          (wired ? 100 : 0) +
          (comp.type === 'clock' || isMcuComponentType(comp.type) || comp.type === 'fpga' ? 50 : 20) +
          (isDPort ? 10 : 0);
        if (!wired && !isDPort) continue;
        candidates.push({
          meta: {
            key,
            label: `${comp.label}.${pin.label}`,
            pinId: pin.id,
            node,
          },
          priority: prio,
        });
      }
    }

    candidates.sort((a, b) => b.priority - a.priority);
    const out: LogicChannelMeta[] = [];
    for (const item of candidates) {
      if (seenNodes.has(item.meta.node)) continue;
      seenNodes.add(item.meta.node);
      out.push(item.meta);
      if (out.length >= 20) break;
    }
    return out;
  }

  loadDocument(doc: CircuitDocument, resetState: boolean): void {
    // another circuit reuses ids such as mcu1: it must not inherit this one's EEPROM
    if (resetState && doc.name !== this.doc?.name) for (const mcu of this.mcus.values()) mcu.eraseEeprom();
    this.doc = doc;
    this.expanded = expandCustomSubcircuits(doc.components, doc.wires, doc.customIcs);
    this.netlist = compileNetlist(doc.components, doc.wires, doc.customIcs);
    this.logicChannels = this.buildLogicChannels();
    this.lastLogicMask = 0;
    this.hasEmittedInitialLogic = false;
    if (resetState) {
      this.reset();
    } else {
      const nextV = new Float64Array(this.netlist.nodeCount);
      nextV.set(
        this.lastNodeVoltages.subarray(0, Math.min(this.lastNodeVoltages.length, nextV.length)),
      );
      this.lastNodeVoltages = nextV;
      this.lastWireCurrents = new Float64Array(doc.wires.length);
      this.syncProgrammableDevices();
    }
  }

  reset(): void {
    this.simTime = 0;
    this.stepCount = 0;
    this.lastConverged = true;
    this.lastNrIters = 1;
    this.lastLogicMask = 0;
    this.hasEmittedInitialLogic = false;
    this.mna.resetState();
    this.digital.reset();
    this.scriptEngine.reset();
    this.lastNodeVoltages = new Float64Array(this.netlist.nodeCount);
    this.lastWireCurrents = new Float64Array(this.doc.wires.length);
    for (const mcu of this.mcus.values()) {
      mcu.reset();
    }
    this.syncProgrammableDevices();
    // Run 1 zero-time inspection pass to refresh telemetry & FPGA compile metrics
    this.lastFpgaStates = this.digital.syncFpgaCode(this.doc.components);
    this.refreshMcuTelemetry();
  }

  serialWrite(componentId: string, text: string): void {
    this.mcus.get(componentId)?.serialWrite(text);
  }

  flashMcu(componentId: string, code: string, mode: 'c' | 'asm', clockHz: number): void {
    const comp = this.doc.components.find((c) => c.id === componentId);
    if (!comp || !isMcuComponentType(comp.type)) return;
    comp.props.code = code;
    comp.props.mode = mode;
    comp.props.clockHz = clockHz;
    delete comp.props.firmwareData;
    delete comp.props.firmwareFormat;
    delete comp.props.firmwareName;

    const mcu = this.getOrCreateMcu(comp, comp.type, clockHz);
    mcu.loadSource(code, mode, clockHz);
    mcu.reset();
    this.refreshMcuTelemetry();
  }

  flashMcuBinary(componentId: string, firmware: FirmwareBinaryPayload, clockHz: number): void {
    const comp = this.doc.components.find((c) => c.id === componentId);
    if (!comp || !isMcuComponentType(comp.type)) return;
    comp.props.mode = firmware.format;
    comp.props.clockHz = clockHz;
    comp.props.firmwareData = firmware.data;
    comp.props.firmwareFormat = firmware.format;
    if (firmware.fileName) comp.props.firmwareName = firmware.fileName;

    const mcu = this.getOrCreateMcu(comp, comp.type, clockHz);
    mcu.loadBinary(firmware, clockHz);
    this.refreshMcuTelemetry();
  }

  compileFpga(componentId: string, verilog: string): void {
    const comp = this.doc.components.find((c) => c.id === componentId);
    if (comp) {
      comp.props.verilog = verilog;
    }
    this.lastFpgaStates = this.digital.syncFpgaCode(this.doc.components);
  }

  /**
   * MCU instances are cached per component id, but ids are reused across circuits (every preset has an
   * `mcu1`). The cache entry is only valid while the component is still the same kind of chip, otherwise
   * firmware for one architecture would be loaded into another architecture's CPU core.
   */
  private getOrCreateMcu(comp: PlacedComponent, type: McuComponentType, clockHz: number): VirtualMCU {
    const sig = `${comp.type}|${typeof comp.props.deviceId === 'string' ? comp.props.deviceId : ''}`;
    let mcu = this.mcus.get(comp.id);
    if (mcu && this.mcuSignatures.get(comp.id) !== sig) {
      mcu = undefined;
    }
    if (!mcu) {
      mcu = createVirtualMcu(type, clockHz, comp.props);
      this.mcus.set(comp.id, mcu);
      this.mcuSignatures.set(comp.id, sig);
    }
    return mcu;
  }

  private syncProgrammableDevices(): void {
    const activeMcuIds = new Set<string>();
    for (const comp of this.doc.components) {
      if (isMcuComponentType(comp.type)) {
        activeMcuIds.add(comp.id);
        const defaultHz =
          comp.type === 'mcu_avr' ? 16_000_000 : comp.type === 'mcu_rp2040' ? 12_000_000 : 1_000_000;
        const clockHz = Number(comp.props.clockHz ?? defaultHz);
        const mcu = this.getOrCreateMcu(comp, comp.type, clockHz);

        const fwData = comp.props.firmwareData;
        const fwFmt = comp.props.firmwareFormat;
        if (
          typeof fwData === 'string' &&
          fwData.length > 0 &&
          (fwFmt === 'hex' || fwFmt === 'elf' || fwFmt === 'bin')
        ) {
          mcu.loadBinary(
            {
              format: fwFmt,
              data: fwData,
              fileName:
                typeof comp.props.firmwareName === 'string' ? comp.props.firmwareName : undefined,
            },
            clockHz,
          );
        } else {
          const code = String(comp.props.code ?? '');
          const mode = comp.props.mode === 'asm' ? 'asm' : 'c';
          mcu.loadSource(code, mode, clockHz);
        }
      }
    }
    for (const id of this.mcus.keys()) {
      if (!activeMcuIds.has(id)) {
        this.mcus.delete(id);
        this.mcuSignatures.delete(id);
      }
    }
    this.lastFpgaStates = this.digital.syncFpgaCode(this.doc.components);
    this.refreshMcuTelemetry();
  }

  /**
   * True for boards that make their own rails. A bare module (it has a `vdd` supply input) needs 2.7-3.9 V between
   * `vdd` and ground: below that it stays in reset, above it the part is treated as damaged and stays off.
   */
  private moduleSupplyOk(comp: PlacedComponent): boolean {
    const def = getComponentDef(comp, this.doc.customIcs);
    if (!def.pins.some((p) => p.id === 'vdd')) return true;
    const nV = this.netlist.pinToNode[`${comp.id}:vdd`];
    if (nV === undefined || nV <= 0) return false;
    const vcc = (this.lastNodeVoltages[nV] ?? 0) - (this.lastNodeVoltages[this.netlist.pinToNode[`${comp.id}:gnd`] ?? 0] ?? 0);
    return vcc >= 2.7 && vcc <= 3.9;
  }

  private refreshMcuTelemetry(): void {
    const map: Record<string, McuTelemetry> = {};
    for (const [id, mcu] of this.mcus) {
      map[id] = mcu.getTelemetry();
    }
    this.lastMcuStates = map;
  }

  /** 1/50 of the fastest RC half-period seen at a 555 threshold pin. */
  private timer555Step(id: string): number {
    const pins = this.netlist.pinToNode;
    const node = pins[`${id}:thres`];
    if (node === undefined || node <= 0) return Infinity;
    let r = Infinity;
    let c = 0;
    for (const p of this.doc.components) {
      if (pins[`${p.id}:a`] !== node && pins[`${p.id}:b`] !== node) continue;
      if (p.type === 'resistor') r = Math.min(r, Math.max(1, Number(p.props.resistance ?? 1000)));
      else if (p.type === 'capacitor') c += Number(p.props.capacitance ?? 1e-6);
    }
    return c > 0 && Number.isFinite(r) ? (0.693 * r * c) / 50 : Infinity;
  }

  /**
   * Computes optimal sub-step dt based on fastest AC/Clock/PWM source and target sim span.
   */
  public chooseSubStep(totalDtSec: number): number {
    let dt = 100e-6; // 100us nominal (10 kHz)
    for (const comp of this.doc.components) {
      const waveCurrent =
        comp.type === 'current_source' && !comp.props.deviceId && !['dc', 'pwl'].includes(String(comp.props.waveform ?? 'dc'));
      if (comp.type === 'func_gen' || waveCurrent) {
        const freq = Math.max(0.5, Number(comp.props.frequency ?? 120));
        dt = Math.min(dt, 1 / (freq * 24));
      } else if (comp.type === 'clock') {
        const freq = Math.max(0.5, clockHz(comp.props));
        dt = Math.min(dt, 1 / (freq * 16));
      } else if (comp.props.simStepUs !== undefined) {
        dt = Math.min(dt, Math.max(10, Number(comp.props.simStepUs)) * 1e-6);
      } else if (comp.type === 'custom_ic') {
        const ic = this.doc.customIcs?.[String(comp.props.customIcId ?? '')];
        if (ic?.brainMode === 'script') {
          dt = Math.min(dt, 10e-6);
        }
      }
    }
    for (const comp of this.doc.components) {
      if (comp.type === 'servo_motor') {
        dt = Math.min(dt, 25e-6); // resolve 0.5..2.5 ms control pulses
      } else if (comp.type === 'timer_555') {
        dt = Math.min(dt, this.timer555Step(comp.id));
      }
    }
    // Only analog wave sources may go below 10 us (needed above ~4 kHz); digital clocks keep the floor
    const fastWave = this.doc.components.some((c) => c.type === 'func_gen' && Number(c.props.frequency ?? 120) > 10_000);
    dt = Math.max(fastWave ? 0.2e-6 : 10e-6, Math.min(250e-6, dt));
    if (totalDtSec < dt) {
      dt = Math.min(dt, Math.max(1e-6, totalDtSec));
    }
    return dt;
  }

  private sampleProbes(t: number, nodeVoltages: Float64Array, probes: ProbeChannel[]): ProbeSampleFrame {
    const values: [number, number, number, number] = [NaN, NaN, NaN, NaN];
    for (let i = 0; i < 4; i++) {
      const ch = probes[i];
      if (!ch || !ch.enabled || !ch.targetKey) continue;
      let node: number | undefined;
      if (ch.targetKey.startsWith('wire:')) {
        node = this.netlist.wireToNode[ch.targetKey.slice(5)];
      } else {
        node = this.netlist.pinToNode[ch.targetKey];
      }
      if (node !== undefined) {
        values[i] = nodeVoltages[node] ?? 0;
      }
    }
    return { t, voltages: values };
  }

  /**
   * Advances the entire mixed-signal simulation by `totalDtSec` in fixed/adaptive sub-steps,
   * bounded by `maxWallMs` to guarantee responsive 60fps Worker operation.
   */
  advance(totalDtSec: number, maxSubSteps = 240, maxWallMs = 30): KernelSnapshot {
    const startWall = performance.now();
    this.debug?.beforeAdvance(this.mcus);
    const subDt = this.chooseSubStep(totalDtSec);
    const wanted = Math.max(1, Math.round(totalDtSec / subDt));
    const stepsNeeded = Math.min(maxSubSteps, wanted);
    // When the frame cannot hold all the steps the requested time needs, simulate less time (the simulation then runs
    // slower than requested) instead of stretching the step: coarse steps skip fast clocks and give wrong results.
    const actualSubDt = wanted > maxSubSteps ? subDt : totalDtSec / stepsNeeded;

    const probeFrames: ProbeSampleFrame[] = [];
    const logicSamples: LogicSampleEvent[] = [];
    let logicByComp: Record<string, Record<string, '0' | '1' | 'X' | 'Z'>> = {};
    let lastPinCurrents: Record<string, number[]> = {};
    let lastPower: Record<string, number> = {};
    let lastBrightness: Record<string, number> = {};
    let lastOverload: Record<string, boolean> = {};
    let lastBurnedOut: Record<string, boolean> = {};
    let lastFailureReason: Record<string, string> = {};
    let lastMotorRpm: Record<string, number> = {};
    let lastSocPct: Record<string, number> = {};
    let lastLatchState: Record<string, string> = {};
    let lastRelayClosed: Record<string, boolean> = {};
    let lastDmm: Record<string, DmmTelemetry> = {};
    let lastLcdLines: Record<string, [string, string]> = {};
    let lastDisplays: Record<string, import('../protocol/display.ts').DeviceDisplay> = {};
    const lastScriptErrors: Record<string, string> = {};

    for (let s = 0; s < stepsNeeded; s++) {
      const t0 = this.simTime;
      const t1 = t0 + actualSubDt;

      // 1. Step all WASM Microcontrollers & Behavioral Script Custom ICs
      const allDrivers: MixedSignalDriver[] = [];
      for (const comp of this.doc.components) {
        if (isMcuComponentType(comp.type)) {
          const mcu = this.mcus.get(comp.id);
          if (!mcu) continue;
          // Bare modules (no on-board regulator) run only while their own supply pin is in range
          if (!this.moduleSupplyOk(comp)) continue;
          mcu.syncInputsFromMna(comp, this.netlist, this.lastNodeVoltages);
          mcu.step(actualSubDt);
          const drv = mcu.getMnaDrivers(comp, this.netlist);
          for (const d of drv) allDrivers.push(d);
        } else if (comp.type === 'custom_ic') {
          const ic = this.doc.customIcs?.[String(comp.props.customIcId ?? '')];
          if (ic?.brainMode === 'script') {
            const res = this.scriptEngine.stepComponent(
              comp,
              ic,
              this.netlist,
              this.lastNodeVoltages,
              actualSubDt,
              t1,
            );
            for (const d of res.drivers) allDrivers.push(d);
            logicByComp[comp.id] = res.logicStates;
            if (res.error) lastScriptErrors[comp.id] = res.error;
            else delete lastScriptErrors[comp.id];
          }
        }
      }

      // 2. Step Event-Driven Digital, Verilog FPGA & Verilog Custom IC Engine
      const digRes = this.digital.step(
        this.expanded.flatComponents,
        this.netlist,
        this.lastNodeVoltages,
        t0,
        t1,
        this.doc.customIcs,
      );
      for (const d of digRes.drivers) allDrivers.push(d);
      for (const [k, v] of Object.entries(digRes.logicByComp)) {
        logicByComp[k] = v;
      }
      lastLcdLines = digRes.lcdLinesByComp;
      lastDisplays = digRes.displays;
      this.lastFpgaStates = digRes.fpgaTelemetry;

      // 3. Solve MNA Analog + Mixed-Signal Matrix
      const mnaRes = this.mna.step(
        this.expanded.flatComponents,
        this.netlist,
        t1,
        actualSubDt,
        allDrivers,
        0,
        this.doc.customIcs,
      );
      this.lastNodeVoltages = mnaRes.nodeVoltages;
      this.lastConverged = mnaRes.converged;
      this.lastNrIters = mnaRes.iterations;
      lastPinCurrents = mnaRes.pinCurrentsByComp;
      lastPower = mnaRes.powerByComp;
      lastBrightness = mnaRes.ledBrightnessByComp;
      lastOverload = mnaRes.overloadedByComp;
      lastBurnedOut = mnaRes.burnedOutByComp;
      lastFailureReason = mnaRes.failureReasonByComp;
      lastMotorRpm = mnaRes.motorRpmByComp;
      lastSocPct = mnaRes.socPctByComp;
      lastLatchState = mnaRes.latchStateByComp;
      lastRelayClosed = mnaRes.relayClosedByComp;
      lastDmm = mnaRes.dmmByComp;

      this.simTime = t1;
      this.stepCount++;

      // Record probe sample frame for oscilloscope
      probeFrames.push(this.sampleProbes(t1, this.lastNodeVoltages, this.doc.probes));

      // Record compressed edge-only digital logic samples with Schmitt hysteresis
      if (this.logicChannels.length > 0) {
        let bits = 0;
        for (let c = 0; c < this.logicChannels.length; c++) {
          const ch = this.logicChannels[c]!;
          const v = this.lastNodeVoltages[ch.node] ?? 0;
          const prevBit = (this.lastLogicMask >>> c) & 1;
          const bit = prevBit === 1 ? (v <= 1.2 ? 0 : 1) : v >= 2.0 ? 1 : 0;
          if (bit === 1) bits |= 1 << c;
        }
        if (!this.hasEmittedInitialLogic || bits !== this.lastLogicMask) {
          logicSamples.push({ t: t1, bits });
          this.lastLogicMask = bits;
          this.hasEmittedInitialLogic = true;
        }
      }

      if (this.debug?.shouldStop()) break; // breakpoint hit: the whole circuit stops here

      if (s >= 4 && performance.now() - startWall > maxWallMs) {
        break;
      }
    }

    // Aggregate boundary pin currents and total power for encapsulated Subcircuit / SPICE Custom ICs
    for (const [parentId, childIds] of Object.entries(this.expanded.parentToChildren)) {
      const parentComp = this.doc.components.find((c) => c.id === parentId);
      if (!parentComp) continue;
      const parentDef = getComponentDef(parentComp, this.doc.customIcs);
      const pinLinks = this.expanded.parentPinLinks[parentId] ?? {};
      const childDefById = new Map(this.expanded.flatComponents.map((c) => [c.id, getComponentDef(c, this.doc.customIcs)]));

      const aggCurrents = parentDef.pins.map((extPin) => {
        const linked = pinLinks[extPin.id] ?? [];
        let sum = 0;
        for (const link of linked) {
          const cDef = childDefById.get(link.compId);
          if (!cDef) continue;
          const pinIdx = cDef.pins.findIndex((p) => p.id === link.pinId);
          if (pinIdx >= 0) {
            sum += lastPinCurrents[link.compId]?.[pinIdx] ?? 0;
          }
        }
        return sum;
      });
      lastPinCurrents[parentId] = aggCurrents;

      let totPower = 0;
      let anyOverload = false;
      for (const cid of childIds) {
        totPower += lastPower[cid] ?? 0;
        if (lastOverload[cid]) anyOverload = true;
      }
      lastPower[parentId] = totPower;
      if (anyOverload) lastOverload[parentId] = true;
    }

    // Compute exact wire currents once per rendered snapshot frame
    this.lastWireCurrents = computeWireCurrents(
      this.doc.components,
      this.doc.wires,
      this.netlist,
      lastPinCurrents,
      this.doc.customIcs,
    );

    const rgb = addressableColours(this.mcus, this.doc.components, this.netlist, this.lastNodeVoltages);
    const compTel: Record<string, ComponentTelemetry> = {};
    for (const comp of this.doc.components) {
      compTel[comp.id] = {
        pinCurrents: lastPinCurrents[comp.id] ?? [],
        powerWatts: lastPower[comp.id] ?? 0,
        brightness: lastBrightness[comp.id],
        overloaded: lastOverload[comp.id],
        burnedOut: lastBurnedOut[comp.id],
        failureReason: lastFailureReason[comp.id],
        motorRpm: lastMotorRpm[comp.id],
        socPct: lastSocPct[comp.id],
        latchState: lastLatchState[comp.id],
        logicStates: logicByComp[comp.id],
        relayClosed: lastRelayClosed[comp.id],
        rgb: rgb[comp.id],
        lcdLines: lastLcdLines[comp.id],
        display: lastDisplays[comp.id],
        scriptError: lastScriptErrors[comp.id],
        dmm: lastDmm[comp.id],
      };
    }
    this.lastCompTelemetry = compTel;
    this.refreshMcuTelemetry();

    return {
      simTime: this.simTime,
      stepCount: this.stepCount,
      converged: this.lastConverged,
      nrIterations: this.lastNrIters,
      nodeVoltages: this.lastNodeVoltages,
      wireCurrents: this.lastWireCurrents,
      netlist: this.netlist,
      componentTelemetry: this.lastCompTelemetry,
      mcuStates: this.lastMcuStates,
      fpgaStates: this.lastFpgaStates,
      probeFrames,
      logicChannels: this.logicChannels,
      logicSamples,
    };
  }

  getSnapshot(): KernelSnapshot {
    return {
      simTime: this.simTime,
      stepCount: this.stepCount,
      converged: this.lastConverged,
      nrIterations: this.lastNrIters,
      nodeVoltages: this.lastNodeVoltages,
      wireCurrents: this.lastWireCurrents,
      netlist: this.netlist,
      componentTelemetry: this.lastCompTelemetry,
      mcuStates: this.lastMcuStates,
      fpgaStates: this.lastFpgaStates,
      probeFrames: [],
      logicChannels: this.logicChannels,
      logicSamples: [],
    };
  }
}
