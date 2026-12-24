import { getComponentDef } from '../catalog.ts';
import { clockHz } from '../clockFreq.ts';
import { expandVerilogPorts } from '../fpga/boards.ts';
import { FpgaDevice } from '../fpga/fpgaDevice.ts';
import { FpgaInstance } from '../fpga/verilog.ts';
import type { CustomIcDefinition } from '../customIc/types.ts';
import type { MixedSignalDriver } from '../mna/mnaSolver.ts';
import { evaluateAdcSample, evaluateOscillatorHigh } from '../models/analogIcs.ts';
import {
  evaluateBuiltinDigitalDevice,
  isBuiltinDigitalDevice,
  type BuiltinDigitalState,
} from '../models/builtinDigitalDevices.ts';
import { createLogicState, evaluateWave3Logic, isWave3Logic, type LogicState } from '../models/wave3Digital.ts';
import { evaluateBusTransceiver, evaluateLevelShifterOutput } from '../models/sensorsActuators.ts';
import {
  createProtocolDevice,
  evaluateProtocolDevice,
  isProtocolDevice,
  supplyPinOf,
  collectDisplays,
} from '../protocol/registry.ts';
import type { DeviceDisplay } from '../protocol/display.ts';
import type { ProtocolDevice } from '../protocol/types.ts';
import type { CompiledNetlist, FpgaTelemetry, LogicValue, PlacedComponent } from '../types.ts';
import {
  DigitalEventQueue,
  logicAnd,
  logicNot,
  logicOr,
  logicXor,
} from './eventQueue.ts';

const GATE_DELAY_PS = 10_000; // 10 ns CMOS propagation delay
const DFF_DELAY_PS = 15_000; // 15 ns clock-to-Q delay
const FPGA_DELAY_PS = 5_000; // 5 ns LUT/FF fabric delay
/** Events one feedback loop may run per step without a change on an outside input (odd, so ring outputs keep moving) */
const LOOP_EVENT_BUDGET = 65;

interface FeedbackLoops {
  /** Net -> loop it belongs to */
  loopOf: Map<number, number>;
  /** Net outside a loop -> loops it is an input of */
  feeds: Map<number, number[]>;
}

/** Strongly connected components (Tarjan) of the net graph "gate input -> gate output" */
function findFeedbackLoops(edges: Map<number, Set<number>>): FeedbackLoops {
  const loopOf = new Map<number, number>();
  const index = new Map<number, number>();
  const low = new Map<number, number>();
  const stack: number[] = [];
  const onStack = new Set<number>();
  let loops = 0;
  const visit = (v: number) => {
    index.set(v, index.size);
    low.set(v, index.get(v)!);
    stack.push(v);
    onStack.add(v);
    for (const w of edges.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) !== index.get(v)) return;
    const members = stack.splice(stack.lastIndexOf(v));
    for (const m of members) onStack.delete(m);
    if (members.length > 1 || edges.get(v)?.has(v)) {
      for (const m of members) loopOf.set(m, loops);
      loops++;
    }
  };
  for (const v of edges.keys()) if (!index.has(v)) visit(v);
  const feeds = new Map<number, number[]>();
  for (const [from, tos] of edges) {
    for (const to of tos) {
      const loop = loopOf.get(to);
      if (loop !== undefined && loopOf.get(from) !== loop) feeds.set(from, [...(feeds.get(from) ?? []), loop]);
    }
  }
  return { loopOf, feeds };
}

interface GateRuntime {
  prevClk?: LogicValue;
  q?: LogicValue;
  qn?: LogicValue;
  count?: number;
}

interface LcdRuntime {
  prevE: LogicValue;
  highNibble: number | null;
  cursorAddr: number; // 0..31 (0..15 row 0, 16..31 row 1)
  ddram: number[];
}

function isDigitalLogicComp(type: PlacedComponent['type']): boolean {
  return (
    type === 'clock' ||
    type === 'logic_in' ||
    type === 'xtal_osc' ||
    type === 'pll' ||
    type === 'buffer_tristate' ||
    type === 'level_shifter' ||
    type === 'adc_ic' ||
    type === 'transceiver_bus' ||
    type === 'usb_uart' ||
    type.startsWith('gate_') ||
    type === 'dff' ||
    type === 'jkff' ||
    type === 'counter4' ||
    type === 'mux4' ||
    type === 'fpga'
  );
}

export class DigitalEngine {
  private queue = new DigitalEventQueue();
  private netLogic = new Map<number, LogicValue>();
  private pinOutState = new Map<string, LogicValue>();
  private dffState = new Map<string, GateRuntime>();
  private lcdState = new Map<string, LcdRuntime>();
  private fpgaDevices = new Map<string, FpgaDevice>();
  private customVerilogDevices = new Map<string, { source: string; inst: FpgaInstance }>();
  private builtinDigitalStates = new Map<string, BuiltinDigitalState>();
  private wave3States = new Map<string, LogicState>();
  /** Real bus-protocol slave state machines (I2C / SPI / 1-Wire parts), keyed by component id + part id */
  private protocolDevices = new Map<string, { key: string; dev: ProtocolDevice }>();
  private clockNextTogglePs = new Map<string, number>();
  private clockLevel = new Map<string, boolean>();
  private lastTopologySig = '';
  private loops: FeedbackLoops = { loopOf: new Map(), feeds: new Map() };
  /** Component -> pin -> node and `comp:pin` key, so the hot loop never rebuilds that string. Valid for one netlist. */
  private pinCache = new Map<string, Map<string, { key: string; node: number }>>();
  private pinCacheSource: CompiledNetlist['pinToNode'] | null = null;

  private pinRef(compId: string, pinId: string): { key: string; node: number } {
    let pins = this.pinCache.get(compId);
    if (!pins) this.pinCache.set(compId, (pins = new Map()));
    let ref = pins.get(pinId);
    if (!ref) {
      const key = `${compId}:${pinId}`;
      pins.set(pinId, (ref = { key, node: this.pinCacheSource![key] ?? 0 }));
    }
    return ref;
  }

  private getProtocolDevice(comp: PlacedComponent, deviceId: string): ProtocolDevice | null {
    const key = `${comp.id}|${deviceId}`;
    const cur = this.protocolDevices.get(comp.id);
    if (cur && cur.key === key) return cur.dev;
    const dev = createProtocolDevice(deviceId, comp.id);
    if (!dev) return null;
    this.protocolDevices.set(comp.id, { key, dev });
    return dev;
  }

  reset(): void {
    this.queue.clear();
    this.netLogic.clear();
    this.pinOutState.clear();
    this.dffState.clear();
    this.lcdState.clear();
    this.builtinDigitalStates.clear();
    this.wave3States.clear();
    this.protocolDevices.clear();
    this.clockNextTogglePs.clear();
    this.clockLevel.clear();
    for (const dev of this.fpgaDevices.values()) {
      dev.reset();
    }
    for (const cv of this.customVerilogDevices.values()) {
      cv.inst.reset();
    }
    this.lastTopologySig = '';
  }

  /** Ensure FPGA Verilog sources & board/port bindings are compiled even when simulation is paused */
  syncFpgaCode(components: PlacedComponent[]): Record<string, FpgaTelemetry> {
    this.syncFpgaDevices(components);
    return this.fpgaSnapshot(components);
  }

  private syncFpgaDevices(components: PlacedComponent[]): void {
    const activeIds = new Set<string>();

    for (const comp of components) {
      if (comp.type !== 'fpga') continue;
      activeIds.add(comp.id);
      let dev = this.fpgaDevices.get(comp.id);
      if (!dev) {
        dev = new FpgaDevice(comp);
        this.fpgaDevices.set(comp.id, dev);
      } else {
        dev.sync(comp);
      }
    }

    for (const id of this.fpgaDevices.keys()) {
      if (!activeIds.has(id)) {
        this.fpgaDevices.delete(id);
      }
    }
  }

  private fpgaSnapshot(components: PlacedComponent[]): Record<string, FpgaTelemetry> {
    const telemetry: Record<string, FpgaTelemetry> = {};
    for (const comp of components) {
      const dev = comp.type === 'fpga' ? this.fpgaDevices.get(comp.id) : undefined;
      if (!dev) continue;
      const pinStates: Record<string, LogicValue> = {};
      for (const b of dev.bindings) {
        pinStates[b.pinId] =
          this.pinOutState.get(`${comp.id}:${b.pinId}`) ?? (b.direction === 'unused' ? 'Z' : '0');
      }
      telemetry[comp.id] = dev.buildTelemetry(comp, pinStates);
    }
    return telemetry;
  }

  private sampleSchmitt(voltage: number, vdd: number, prev: LogicValue): LogicValue {
    const vHigh = 0.65 * vdd;
    const vLow = 0.35 * vdd;
    if (voltage >= vHigh) return '1';
    if (voltage <= vLow) return '0';
    return prev === '0' || prev === '1' ? prev : 'X';
  }

  /**
   * Advances event-driven digital logic and FPGA fabrics from tStartSec to tEndSec,
   * returning MNA CMOS pin drivers and per-component logic/FPGA telemetry.
   */
  step(
    components: PlacedComponent[],
    netlist: CompiledNetlist,
    nodeVoltages: Float64Array,
    tStartSec: number,
    tEndSec: number,
    customIcs: Record<string, CustomIcDefinition> = {},
  ): {
    drivers: MixedSignalDriver[];
    logicByComp: Record<string, Record<string, LogicValue>>;
    fpgaTelemetry: Record<string, FpgaTelemetry>;
    lcdLinesByComp: Record<string, [string, string]>;
    displays: Record<string, DeviceDisplay>;
  } {
    this.syncFpgaDevices(components);
    if (this.pinCacheSource !== netlist.pinToNode) {
      this.pinCacheSource = netlist.pinToNode;
      this.pinCache.clear();
    }
    const tStartPs = Math.round(tStartSec * 1e12);
    const tEndPs = Math.max(tStartPs, Math.round(tEndSec * 1e12));

    // Sync any Verilog-mode Custom ICs
    const customVerilogBindings = new Map<
      string,
      Array<{ pinId: string; verilogPort: string; direction: 'in' | 'out' | 'inout' }>
    >();
    for (const comp of components) {
      if (comp.type !== 'custom_ic') continue;
      const ic = customIcs[String(comp.props.customIcId ?? '')];
      if (ic?.brainMode !== 'verilog') continue;
      const src = String(comp.props.verilog ?? ic.verilog?.source ?? '');
      let entry = this.customVerilogDevices.get(comp.id);
      if (!entry || entry.source !== src) {
        entry = { source: src, inst: new FpgaInstance(src) };
        this.customVerilogDevices.set(comp.id, entry);
      }
      const expandedPorts = expandVerilogPorts(entry.inst.compiled.ports);
      const portByName = new Map<string, (typeof expandedPorts)[number]>();
      for (const ep of expandedPorts) {
        portByName.set(ep.flatName.toLowerCase(), ep);
        portByName.set(ep.bitSignal.toLowerCase(), ep);
      }
      const list = ic.pins.map((p) => {
        const hit = portByName.get(p.id.toLowerCase()) ?? portByName.get(p.label.toLowerCase());
        const dir: 'in' | 'out' | 'inout' = hit
          ? hit.direction === 'input'
            ? 'in'
            : hit.direction === 'output'
              ? 'out'
              : 'inout'
          : p.direction === 'bidir'
            ? 'inout'
            : p.direction;
        return {
          pinId: p.id,
          verilogPort: hit ? hit.flatName : p.id,
          direction: dir,
        };
      });
      customVerilogBindings.set(comp.id, list);
    }

    // Check if netlist/component/FPGA-binding topology changed; if so seed initial values cleanly
    const fpgaSig = components
      .filter((c) => c.type === 'fpga' || customVerilogBindings.has(c.id))
      .map((c) => {
        const dev = this.fpgaDevices.get(c.id);
        if (dev) return `${c.id}:${dev.bindings.map((b) => `${b.pinId}=${b.direction}@${b.vccio}`).join(',')}`;
        const cb = customVerilogBindings.get(c.id);
        return cb ? `${c.id}:${cb.map((b) => `${b.pinId}=${b.direction}`).join(',')}` : c.id;
      })
      .join(';');
    const topoSig = `${components.map((c) => `${c.id}:${c.type}`).join('|')}#${netlist.nodeCount}#${fpgaSig}`;
    const topoChanged = topoSig !== this.lastTopologySig;
    if (topoChanged) {
      this.lastTopologySig = topoSig;
      this.queue.clear();
    }

    if (topoChanged) {
      const edges = new Map<number, Set<number>>();
      for (const comp of components) {
        const pins = getComponentDef(comp, customIcs).pins;
        const nodesOf = (direction: 'in' | 'out') =>
          pins
            .filter((p) => p.direction === direction && p.domain !== 'power' && p.domain !== 'analog')
            .map((p) => netlist.pinToNode[`${comp.id}:${p.id}`] ?? 0)
            .filter((node) => node > 0);
        const outs = nodesOf('out');
        for (const from of nodesOf('in')) {
          let tos = edges.get(from);
          if (!tos) edges.set(from, (tos = new Set()));
          for (const to of outs) tos.add(to);
        }
      }
      this.loops = findFeedbackLoops(edges);
    }

    // Identify which nodes are driven by digital/FPGA outputs vs analog/MCU nets
    const digitalDrivenNodes = new Set<number>();
    const nodeToConsumers = new Map<number, PlacedComponent[]>();
    const nodeThresholdVdd = new Map<number, number>();

    const addConsumer = (node: number, comp: PlacedComponent, vccio?: number) => {
      if (node <= 0) return;
      if (vccio !== undefined) {
        const prevTh = nodeThresholdVdd.get(node);
        nodeThresholdVdd.set(node, prevTh === undefined ? vccio : Math.min(prevTh, vccio));
      }
      let list = nodeToConsumers.get(node);
      if (!list) {
        list = [];
        nodeToConsumers.set(node, list);
      }
      // All of one component's pins are added together, so a repeat can only be the last entry
      if (list[list.length - 1] !== comp) list.push(comp);
    };

    const getPinNode = (compId: string, pinId: string): number => this.pinRef(compId, pinId).node;

    for (const comp of components) {
      const def = getComponentDef(comp, customIcs);
      if (comp.type === 'fpga') {
        const dev = this.fpgaDevices.get(comp.id);
        if (!dev) continue;
        for (const b of dev.bindings) {
          const node = getPinNode(comp.id, b.pinId);
          if (b.direction === 'out') {
            const curState = this.pinOutState.get(`${comp.id}:${b.pinId}`) ?? '0';
            if (curState !== 'Z') digitalDrivenNodes.add(node);
          } else if (b.direction === 'in') {
            addConsumer(node, comp, b.vccio);
          } else if (b.direction === 'inout') {
            const curState = this.pinOutState.get(`${comp.id}:${b.pinId}`) ?? 'Z';
            if (curState !== 'Z') digitalDrivenNodes.add(node);
            else addConsumer(node, comp, b.vccio);
          }
        }
      } else if (customVerilogBindings.has(comp.id)) {
        const ic = customIcs[String(comp.props.customIcId ?? '')];
        const vdd = Number(comp.props.vdd ?? ic?.verilog?.vdd ?? 5.0);
        for (const b of customVerilogBindings.get(comp.id)!) {
          const node = getPinNode(comp.id, b.pinId);
          if (b.direction === 'out') {
            digitalDrivenNodes.add(node);
          } else if (b.direction === 'in') {
            addConsumer(node, comp, vdd);
          } else {
            const curState = this.pinOutState.get(`${comp.id}:${b.pinId}`) ?? 'Z';
            if (curState !== 'Z') digitalDrivenNodes.add(node);
            else addConsumer(node, comp, vdd);
          }
        }
      } else if (isDigitalLogicComp(comp.type) || isBuiltinDigitalDevice(String(comp.props.deviceId ?? ''))) {
        // Protocol parts read bus lines against *their own* supply (a 3.3V sensor on a 3.3V bus), not a
        // hard-coded 5V threshold; other builtin parts keep their historic thresholds.
        let protoVccio: number | undefined;
        if (isProtocolDevice(String(comp.props.deviceId ?? '')) || isWave3Logic(String(comp.props.deviceId ?? ''))) {
          const sp = supplyPinOf(def);
          const vs = sp
            ? (nodeVoltages[getPinNode(comp.id, sp)] ?? 0) - (nodeVoltages[getPinNode(comp.id, 'gnd')] ?? 0)
            : 0;
          protoVccio = vs > 1.2 ? vs : Math.max(1.2, Number(comp.props.vdd ?? 3.3));
        }
        for (const pin of def.pins) {
          if (pin.domain === 'power' || pin.domain === 'analog') continue;
          const node = getPinNode(comp.id, pin.id);
          if (pin.direction === 'out') {
            digitalDrivenNodes.add(node);
          } else if (pin.direction === 'in') {
            addConsumer(node, comp, protoVccio);
          } else if (pin.direction === 'bidir') {
            const cur = this.pinOutState.get(this.pinRef(comp.id, pin.id).key) ?? 'Z';
            if (cur !== 'Z') digitalDrivenNodes.add(node);
            else addConsumer(node, comp, protoVccio);
          }
        }
      } else if (comp.type === 'logic_probe') {
        addConsumer(getPinNode(comp.id, 'in'), comp);
      } else if (comp.type === 'lcd_16x2') {
        for (const pid of ['rs', 'e', 'd4', 'd5', 'd6', 'd7']) {
          addConsumer(getPinNode(comp.id, pid), comp);
        }
      }
    }

    // Update analog-sampled nodes into netLogic (and push change events)
    const analogUpdatedNodes = new Set<number>();
    for (let node = 0; node < netlist.nodeCount; node++) {
      if (node === 0) {
        this.netLogic.set(0, '0');
        continue;
      }
      if (!digitalDrivenNodes.has(node) || topoChanged) {
        const v = nodeVoltages[node] ?? 0;
        const prev = this.netLogic.get(node) ?? '0';
        const sampleVdd = nodeThresholdVdd.get(node) ?? 5.0;
        const sampled = this.sampleSchmitt(v, sampleVdd, prev);
        if (sampled !== prev || !this.netLogic.has(node)) {
          this.netLogic.set(node, sampled);
          analogUpdatedNodes.add(node);
          this.queue.push(tStartPs, `net:${node}`, sampled);
        }
      }
    }

    // Schedule clock edge events inside [tStartPs, tEndPs]
    for (const comp of components) {
      if (comp.type === 'clock') {
        const freq = clockHz(comp.props);
        const halfPeriodPs = Math.max(1000, Math.round(0.5e12 / freq));
        let nextT = this.clockNextTogglePs.get(comp.id);
        let level = this.clockLevel.get(comp.id) ?? false;
        const node = getPinNode(comp.id, 'out');
        if (nextT === undefined || nextT < tStartPs - halfPeriodPs * 4) {
          // Initialize clock at '0' at tStartPs, first rising edge at halfPeriodPs
          level = false;
          this.clockLevel.set(comp.id, level);
          this.pinOutState.set(`${comp.id}:out`, '0');
          if (node > 0) this.queue.push(tStartPs, `net:${node}`, '0');
          nextT = tStartPs + halfPeriodPs;
        }
        // A very fast clock over a long step would queue millions of edges: skip all but the last 20000 toggles
        const overflow = Math.floor((tEndPs - nextT) / halfPeriodPs) - 20000;
        if (overflow > 0) {
          nextT += overflow * halfPeriodPs;
          if (overflow % 2 === 1) level = !level;
        }
        while (nextT <= tEndPs) {
          level = !level;
          this.clockLevel.set(comp.id, level);
          const val: LogicValue = level ? '1' : '0';
          this.pinOutState.set(`${comp.id}:out`, val);
          if (node > 0) this.queue.push(nextT, `net:${node}`, val);
          nextT += halfPeriodPs;
        }
        this.clockNextTogglePs.set(comp.id, nextT);
      } else if (comp.type === 'logic_in') {
        const val: LogicValue = Boolean(comp.props.state) ? '1' : '0';
        const key = `${comp.id}:out`;
        if (this.pinOutState.get(key) !== val || topoChanged) {
          this.pinOutState.set(key, val);
          const node = getPinNode(comp.id, 'out');
          this.queue.push(tStartPs, `net:${node}`, val);
        }
      } else if (comp.type === 'xtal_osc' || comp.type === 'pll') {
        const freq =
          comp.type === 'xtal_osc'
            ? Number(comp.props.frequencyHz ?? 1e6)
            : Number(comp.props.inFreqHz ?? 1e6) * Number(comp.props.multiplier ?? 4);
        const en = true;
        const val: LogicValue = evaluateOscillatorHigh(tEndPs * 1e-12, freq, en) ? '1' : '0';
        const outPin = comp.type === 'pll' ? 'fout' : 'out';
        const key = `${comp.id}:${outPin}`;
        if (this.pinOutState.get(key) !== val || topoChanged) {
          this.pinOutState.set(key, val);
          const node = getPinNode(comp.id, outPin);
          if (node > 0) this.queue.push(tEndPs, `net:${node}`, val);
        }
      } else if (comp.type === 'adc_ic') {
        const vAin = nodeVoltages[getPinNode(comp.id, 'ain')] ?? 0;
        const vRef = nodeVoltages[getPinNode(comp.id, 'vref')] ?? 5;
        const vGnd = nodeVoltages[getPinNode(comp.id, 'gnd')] ?? 0;
        const effRef = vRef - vGnd > 0.2 ? vRef : vGnd + 5;
        const { code } = evaluateAdcSample(vAin, effRef, vGnd, 4);
        for (let b = 0; b < 4; b++) {
          const val: LogicValue = (code & (1 << b)) !== 0 ? '1' : '0';
          const key = `${comp.id}:d${b}`;
          if (this.pinOutState.get(key) !== val || topoChanged) {
            this.pinOutState.set(key, val);
            const node = getPinNode(comp.id, `d${b}`);
            if (node > 0) this.queue.push(tEndPs, `net:${node}`, val);
          }
        }
      }
    }

    // Output keys per node, in pinOutState order. Built only when a released (high-Z) edge needs it.
    let outputsByNode: Map<number, string[]> | null = null;
    const addOutput = (key: string) => {
      const node = netlist.pinToNode[key] ?? 0;
      const list = outputsByNode!.get(node);
      if (list) list.push(key);
      else outputsByNode!.set(node, [key]);
    };

    // Helper to evaluate a digital/FPGA component at eventTimePs
    const evaluateComponent = (comp: PlacedComponent, evalTimePs: number) => {
      const readPin = (pinId: string): LogicValue => {
        const node = getPinNode(comp.id, pinId);
        return this.netLogic.get(node) ?? '0';
      };

      const scheduleOutput = (pinId: string, val: LogicValue, delayPs: number) => {
        const { key, node } = this.pinRef(comp.id, pinId);
        const prev = this.pinOutState.get(key);
        if (prev !== val || topoChanged) {
          this.pinOutState.set(key, val);
          if (prev === undefined && outputsByNode) addOutput(key);
          if (node > 0) {
            this.queue.push(evalTimePs + delayPs, `net:${node}`, val);
          }
        }
      };

      const devId = typeof comp.props.deviceId === 'string' ? comp.props.deviceId : undefined;
      if (isProtocolDevice(devId)) {
        // Real bus-protocol slave (I2C / SPI / 1-Wire). Uses absolute simulation time, never an accumulated dt.
        const dev = this.getProtocolDevice(comp, devId!);
        if (dev) {
          const def = getComponentDef(comp, customIcs);
          const out = evaluateProtocolDevice(
            dev,
            comp,
            def,
            evalTimePs * 1e-12,
            readPin,
            (pinId) => nodeVoltages[getPinNode(comp.id, pinId)] ?? 0,
          );
          for (const [pinId, val] of Object.entries(out)) scheduleOutput(pinId, val, GATE_DELAY_PS);
        }
        return;
      }
      if (isWave3Logic(devId)) {
        const def = getComponentDef(comp, customIcs);
        const supplyPin = supplyPinOf(def) ?? 'vcc';
        let st = this.wave3States.get(comp.id);
        if (!st) this.wave3States.set(comp.id, (st = createLogicState()));
        const volts = (pinId: string) => nodeVoltages[getPinNode(comp.id, pinId)] ?? 0;
        const out = evaluateWave3Logic(
          devId!,
          def.pins.filter((p) => p.domain === 'digital' && p.direction !== 'in').map((p) => p.id),
          {
            t: evalTimePs * 1e-12,
            props: comp.props,
            supply: volts(supplyPin) - volts('gnd'),
            volts,
            high: (pinId) => readPin(pinId) === '1',
          },
          st,
        );
        for (const [pinId, val] of Object.entries(out)) scheduleOutput(pinId, val, GATE_DELAY_PS);
        return;
      }
      if (isBuiltinDigitalDevice(devId)) {
        evaluateBuiltinDigitalDevice(
          comp,
          devId!,
          (tEndPs - tStartPs) * 1e-12,
          readPin,
          (pinId, val) => scheduleOutput(pinId, val, GATE_DELAY_PS),
          this.builtinDigitalStates,
        );
        return;
      }

      switch (comp.type) {
        case 'gate_and':
          scheduleOutput('y', logicAnd(readPin('a'), readPin('b')), GATE_DELAY_PS);
          break;
        case 'gate_nand':
          scheduleOutput('y', logicNot(logicAnd(readPin('a'), readPin('b'))), GATE_DELAY_PS);
          break;
        case 'gate_or':
          scheduleOutput('y', logicOr(readPin('a'), readPin('b')), GATE_DELAY_PS);
          break;
        case 'gate_nor':
          scheduleOutput('y', logicNot(logicOr(readPin('a'), readPin('b'))), GATE_DELAY_PS);
          break;
        case 'gate_xor':
          scheduleOutput('y', logicXor(readPin('a'), readPin('b')), GATE_DELAY_PS);
          break;
        case 'gate_not':
          scheduleOutput('y', logicNot(readPin('a')), GATE_DELAY_PS);
          break;
        case 'dff': {
          let st = this.dffState.get(comp.id);
          if (!st) {
            st = { prevClk: '0', q: '0', qn: '1' };
            this.dffState.set(comp.id, st);
          }
          const clk = readPin('clk');
          if (st.prevClk === '0' && clk === '1') {
            const d = readPin('d');
            st.q = d === '1' ? '1' : '0';
            st.qn = st.q === '1' ? '0' : '1';
          }
          st.prevClk = clk;
          scheduleOutput('q', st.q ?? '0', DFF_DELAY_PS);
          scheduleOutput('qn', st.qn ?? '1', DFF_DELAY_PS);
          break;
        }
        case 'jkff': {
          let st = this.dffState.get(comp.id);
          if (!st) {
            st = { prevClk: '0', q: '0', qn: '1' };
            this.dffState.set(comp.id, st);
          }
          const clk = readPin('clk');
          if (st.prevClk === '0' && clk === '1') {
            const j = readPin('j') === '1';
            const k = readPin('k') === '1';
            if (j && !k) st.q = '1';
            else if (!j && k) st.q = '0';
            else if (j && k) st.q = st.q === '1' ? '0' : '1';
            st.qn = st.q === '1' ? '0' : '1';
          }
          st.prevClk = clk;
          scheduleOutput('q', st.q ?? '0', DFF_DELAY_PS);
          scheduleOutput('qn', st.qn ?? '1', DFF_DELAY_PS);
          break;
        }
        case 'counter4': {
          let st = this.dffState.get(comp.id);
          if (!st) {
            st = { prevClk: '0', count: 0 };
            this.dffState.set(comp.id, st);
          }
          const rst = readPin('rst') === '1';
          const en = readPin('en') !== '0'; // defaults enabled if left floating/high
          const clk = readPin('clk');
          let cnt = st.count ?? 0;
          if (rst) {
            cnt = 0;
          } else if (st.prevClk === '0' && clk === '1' && en) {
            cnt = (cnt + 1) & 0x0f;
          }
          st.prevClk = clk;
          st.count = cnt;
          scheduleOutput('q0', (cnt & 1) !== 0 ? '1' : '0', DFF_DELAY_PS);
          scheduleOutput('q1', (cnt & 2) !== 0 ? '1' : '0', DFF_DELAY_PS);
          scheduleOutput('q2', (cnt & 4) !== 0 ? '1' : '0', DFF_DELAY_PS);
          scheduleOutput('q3', (cnt & 8) !== 0 ? '1' : '0', DFF_DELAY_PS);
          scheduleOutput('rco', cnt === 15 && en ? '1' : '0', DFF_DELAY_PS);
          break;
        }
        case 'mux4': {
          const s0 = readPin('s0') === '1' ? 1 : 0;
          const s1 = readPin('s1') === '1' ? 2 : 0;
          const sel = s0 | s1;
          const val = readPin(`d${sel}`);
          scheduleOutput('y', val, GATE_DELAY_PS);
          break;
        }
        case 'buffer_tristate': {
          const oe = readPin('oe') === '1';
          const val: LogicValue = oe ? readPin('a') : 'Z';
          scheduleOutput('y', val, GATE_DELAY_PS);
          break;
        }
        case 'level_shifter': {
          const oe = readPin('oe') !== '0';
          const dirAtoB = String(comp.props.direction ?? 'A2B') !== 'B2A';
          const srcPin = dirAtoB ? 'a0' : 'b0';
          const dstPin = dirAtoB ? 'b0' : 'a0';
          const inHigh = readPin(srcPin) === '1';
          const res = evaluateLevelShifterOutput(3.3, 5.0, 0, inHigh, dirAtoB, oe);
          scheduleOutput(dstPin, res.driven ? (inHigh ? '1' : '0') : 'Z', GATE_DELAY_PS);
          scheduleOutput(srcPin, 'Z', GATE_DELAY_PS);
          break;
        }
        case 'transceiver_bus': {
          const proto = String(comp.props.protocol ?? 'rs485');
          const tx = readPin('tx') !== '0';
          const en = readPin('en') !== '0';
          const bpV = nodeVoltages[getPinNode(comp.id, 'bp')] ?? 2.5;
          const bmV = nodeVoltages[getPinNode(comp.id, 'bm')] ?? 2.5;
          const vcc = nodeVoltages[getPinNode(comp.id, 'vcc')] ?? 5;
          const busRes = evaluateBusTransceiver(proto, tx, en, bpV, bmV, vcc > 1 ? vcc : 5, 0);
          scheduleOutput('rx', busRes.rxOutHigh ? '1' : '0', GATE_DELAY_PS);
          break;
        }
        case 'usb_uart': {
          const txOut = readPin('dp') === '0' ? '0' : '1';
          scheduleOutput('tx', txOut, GATE_DELAY_PS);
          break;
        }
        case 'lcd_16x2': {
          const vdd = nodeVoltages[getPinNode(comp.id, 'vdd')] ?? 0;
          const vss = nodeVoltages[getPinNode(comp.id, 'vss')] ?? 0;
          if (vdd - vss < 2.8) break;
          let lcd = this.lcdState.get(comp.id);
          if (!lcd) {
            lcd = {
              prevE: '0',
              highNibble: null,
              cursorAddr: 0,
              ddram: new Array<number>(32).fill(32),
            };
            this.lcdState.set(comp.id, lcd);
          }
          const e = readPin('e');
          // HD44780 latches 4-bit nibble on falling edge of Enable (E: 1 -> 0)
          if (lcd.prevE === '1' && e === '0') {
            const nibble =
              ((readPin('d7') === '1' ? 1 : 0) << 3) |
              ((readPin('d6') === '1' ? 1 : 0) << 2) |
              ((readPin('d5') === '1' ? 1 : 0) << 1) |
              (readPin('d4') === '1' ? 1 : 0);
            if (lcd.highNibble === null) {
              lcd.highNibble = nibble;
            } else {
              const byte = (lcd.highNibble << 4) | nibble;
              lcd.highNibble = null;
              const rs = readPin('rs') === '1';
              if (!rs) {
                if (byte === 0x01) {
                  lcd.ddram.fill(32);
                  lcd.cursorAddr = 0;
                } else if (byte === 0x02) {
                  lcd.cursorAddr = 0;
                } else if ((byte & 0x80) !== 0) {
                  const addr = byte & 0x7f;
                  lcd.cursorAddr = addr >= 0x40 ? 16 + ((addr - 0x40) & 0x0f) : addr & 0x0f;
                }
              } else {
                const ch = byte >= 32 && byte <= 126 ? byte : 32;
                lcd.ddram[lcd.cursorAddr % 32] = ch;
                lcd.cursorAddr = (lcd.cursorAddr + 1) % 32;
              }
            }
          }
          lcd.prevE = e;
          break;
        }
        case 'fpga': {
          const dev = this.fpgaDevices.get(comp.id);
          if (!dev) break;
          const outPins = dev.evaluateStep(comp, (pinId, vccio) => {
            const node = getPinNode(comp.id, pinId);
            if (node <= 0) return { logic: '0', wired: false };
            const netLv = this.netLogic.get(node);
            if (netLv !== undefined) {
              return { logic: netLv, wired: true };
            }
            const v = nodeVoltages[node] ?? 0;
            return { logic: this.sampleSchmitt(v, vccio, '0'), wired: true };
          });
          for (const [pinId, val] of Object.entries(outPins)) {
            scheduleOutput(pinId, val, FPGA_DELAY_PS);
          }
          break;
        }
        case 'custom_ic': {
          const bindings = customVerilogBindings.get(comp.id);
          const cv = this.customVerilogDevices.get(comp.id);
          if (!bindings || !cv) break;
          const inputs: Record<string, LogicValue> = {};
          for (const b of bindings) {
            if (b.direction === 'in' || b.direction === 'inout') {
              inputs[b.verilogPort] = readPin(b.pinId);
            }
          }
          const outPorts = cv.inst.evaluate(inputs);
          for (const b of bindings) {
            if (b.direction === 'out' || b.direction === 'inout') {
              const v = outPorts[b.verilogPort];
              if (v !== undefined) scheduleOutput(b.pinId, v, FPGA_DELAY_PS);
            }
          }
          break;
        }
      }
    };

    // Initial combinational pass & continuous timer sensors when active
    for (const comp of components) {
      const devId = typeof comp.props.deviceId === 'string' ? comp.props.deviceId : undefined;
      if (isBuiltinDigitalDevice(devId)) {
        evaluateComponent(comp, tStartPs);
      } else if (
        topoChanged &&
        (comp.type.startsWith('gate_') ||
          comp.type === 'dff' ||
          comp.type === 'jkff' ||
          comp.type === 'counter4' ||
          comp.type === 'mux4' ||
          comp.type === 'fpga' ||
          customVerilogBindings.has(comp.id))
      ) {
        evaluateComponent(comp, tStartPs);
      }
    }
    if (!topoChanged) {
      // Check if an FPGA's onboard SW0..SW3 toggle mask changed between steps even without schematic wire edges
      for (const comp of components) {
        if (comp.type !== 'fpga') continue;
        const dev = this.fpgaDevices.get(comp.id);
        if (!dev) continue;
        const mask = Number(comp.props.swMask ?? 0) & 0x0f;
        const prevSw = Number((dev as unknown as { _lastSwMask?: number })._lastSwMask ?? -1);
        if (mask !== prevSw) {
          (dev as unknown as { _lastSwMask?: number })._lastSwMask = mask;
          evaluateComponent(comp, tStartPs);
        }
      }
    }

    // Drain event queue up to tEndPs with safety cycle limit to prevent infinite zero-delay oscillation hangs
    let processedEvents = 0;
    const maxEvents = 4096;
    // Gate output pin per node, for inertial delay
    const gateOutByNode = new Map<number, string>();
    for (const comp of components) {
      if (comp.type.startsWith('gate_')) gateOutByNode.set(getPinNode(comp.id, 'y'), `${comp.id}:y`);
    }
    // A free-running loop (ring oscillator) gets a budget per step so the rest of the logic still runs
    const loopEvents = new Map<number, number>();
    const deferred: Array<{ netId: string; value: LogicValue }> = [];
    while (this.queue.size > 0 && this.queue.peekTime() <= tEndPs && processedEvents < maxEvents) {
      const evt = this.queue.pop()!;
      if (!evt.netId.startsWith('net:')) continue;
      const node = Number.parseInt(evt.netId.slice(4), 10);
      // A gate that changed its mind before this edge arrived swallows the pulse (lets cross-coupled latches settle)
      const gateKey = gateOutByNode.get(node);
      if (gateKey !== undefined && evt.value !== 'Z' && this.pinOutState.get(gateKey) !== evt.value) continue;
      // A released (high-Z) output must not override another driver still on the same net
      let value = evt.value;
      if (value === 'Z') {
        if (!outputsByNode) {
          outputsByNode = new Map();
          for (const key of this.pinOutState.keys()) addOutput(key);
        }
        for (const key of outputsByNode.get(node) ?? []) {
          const state = this.pinOutState.get(key)!;
          if (state !== 'Z') {
            value = state;
            break;
          }
        }
      }
      const prev = this.netLogic.get(node);
      const isAnalogEdge = analogUpdatedNodes.delete(node);
      if (prev === value && !topoChanged && !isAnalogEdge) continue;
      const loop = this.loops.loopOf.get(node);
      if (loop !== undefined) {
        const used = (loopEvents.get(loop) ?? 0) + 1;
        loopEvents.set(loop, used);
        if (used > LOOP_EVENT_BUDGET) {
          deferred.push({ netId: evt.netId, value: evt.value });
          continue;
        }
      }
      processedEvents++;
      for (const fed of this.loops.feeds.get(node) ?? []) loopEvents.set(fed, 0);
      this.netLogic.set(node, value);

      const consumers = nodeToConsumers.get(node);
      if (consumers) {
        for (const comp of consumers) {
          evaluateComponent(comp, evt.timePs);
        }
      }
    }

    deferred.forEach((e, i) => this.queue.push(tEndPs + GATE_DELAY_PS + i, e.netId, e.value));

    // Refresh FPGA telemetry snapshot after evaluations
    const refreshedFpga = this.fpgaSnapshot(components);

    // Build MNA CMOS mixed-signal drivers + component logic states
    const drivers: MixedSignalDriver[] = [];
    const logicByComp: Record<string, Record<string, LogicValue>> = {};
    const lcdLinesByComp: Record<string, [string, string]> = {};

    for (const comp of components) {
      const def = getComponentDef(comp, customIcs);
      if (comp.type === 'fpga') {
        const dev = this.fpgaDevices.get(comp.id);
        const pinMap: Record<string, LogicValue> = {};
        if (dev) {
          for (const b of dev.bindings) {
            const node = getPinNode(comp.id, b.pinId);
            if (b.direction === 'out' || b.direction === 'inout') {
              const state =
                this.pinOutState.get(`${comp.id}:${b.pinId}`) ??
                (b.direction === 'inout' ? 'Z' : '0');
              pinMap[b.pinId] = state;
              drivers.push({
                compId: comp.id,
                pinId: b.pinId,
                node,
                state,
                vdd: b.vccio,
                rOut: state === 'Z' ? 1e7 : 40,
              });
            } else if (b.direction === 'in') {
              const v = nodeVoltages[node] ?? 0;
              const prev = this.netLogic.get(node) ?? '0';
              pinMap[b.pinId] = this.sampleSchmitt(v, b.vccio, prev);
            } else {
              pinMap[b.pinId] = 'Z';
            }
          }
        }
        logicByComp[comp.id] = pinMap;
      } else if (customVerilogBindings.has(comp.id)) {
        const ic = customIcs[String(comp.props.customIcId ?? '')];
        const vdd = Number(comp.props.vdd ?? ic?.verilog?.vdd ?? 5.0);
        const pinMap: Record<string, LogicValue> = {};
        for (const b of customVerilogBindings.get(comp.id)!) {
          const node = getPinNode(comp.id, b.pinId);
          if (b.direction === 'out' || b.direction === 'inout') {
            const state =
              this.pinOutState.get(`${comp.id}:${b.pinId}`) ??
              (b.direction === 'inout' ? 'Z' : '0');
            pinMap[b.pinId] = state;
            drivers.push({
              compId: comp.id,
              pinId: b.pinId,
              node,
              state,
              vdd,
              rOut: state === 'Z' ? 1e7 : 40,
            });
          } else {
            const v = nodeVoltages[node] ?? 0;
            const prev = this.netLogic.get(node) ?? '0';
            pinMap[b.pinId] = this.sampleSchmitt(v, vdd, prev);
          }
        }
        logicByComp[comp.id] = pinMap;
      } else if (isDigitalLogicComp(comp.type) || isBuiltinDigitalDevice(String(comp.props.deviceId ?? ''))) {
        const vdd = Number(comp.props.vdd ?? 5.0);
        const pinMap: Record<string, LogicValue> = {};
        if (comp.type === 'transceiver_bus') {
          const proto = String(comp.props.protocol ?? 'rs485');
          const tx = (this.netLogic.get(getPinNode(comp.id, 'tx')) ?? '1') !== '0';
          const en = (this.netLogic.get(getPinNode(comp.id, 'en')) ?? '1') !== '0';
          const vcc = nodeVoltages[getPinNode(comp.id, 'vcc')] ?? 5;
          const effVcc = vcc > 1.5 ? vcc : 5;
          const busRes = evaluateBusTransceiver(
            proto,
            tx,
            en,
            nodeVoltages[getPinNode(comp.id, 'bp')] ?? 2.5,
            nodeVoltages[getPinNode(comp.id, 'bm')] ?? 2.5,
            effVcc,
            0,
          );
          const rxState: LogicValue = busRes.rxOutHigh ? '1' : '0';
          drivers.push({
            compId: comp.id,
            pinId: 'rx',
            node: getPinNode(comp.id, 'rx'),
            state: rxState,
            vdd: effVcc,
            rOut: 40,
          });
          if (en) {
            drivers.push(
              {
                compId: comp.id,
                pinId: 'bp',
                node: getPinNode(comp.id, 'bp'),
                state: busRes.busPlusV > 1 ? '1' : '0',
                vdd: effVcc,
                rOut: 45,
                analogVoltage: busRes.busPlusV,
              },
              {
                compId: comp.id,
                pinId: 'bm',
                node: getPinNode(comp.id, 'bm'),
                state: busRes.busMinusV > 1 ? '1' : '0',
                vdd: effVcc,
                rOut: 45,
                analogVoltage: busRes.busMinusV,
              },
            );
          }
          pinMap.rx = rxState;
          pinMap.tx = tx ? '1' : '0';
          logicByComp[comp.id] = pinMap;
          continue;
        }
        for (const pin of def.pins) {
          if (pin.domain === 'power' || pin.domain === 'analog') continue;
          const node = getPinNode(comp.id, pin.id);
          let targetVdd = vdd;
          if (comp.type === 'level_shifter') {
            if (pin.id === 'a0') {
              const va = nodeVoltages[getPinNode(comp.id, 'vcca')] ?? 3.3;
              targetVdd = va > 0.8 ? va : 3.3;
            } else if (pin.id === 'b0') {
              const vb = nodeVoltages[getPinNode(comp.id, 'vccb')] ?? 5.0;
              targetVdd = vb > 0.8 ? vb : 5.0;
            }
          } else if ((comp.type === 'xtal_osc' || comp.type === 'pll') && (pin.id === 'out' || pin.id === 'fout')) {
            const vc = nodeVoltages[getPinNode(comp.id, 'vcc')] ?? 5.0;
            targetVdd = vc > 1.2 ? vc : 5.0;
          }
          if (pin.direction === 'out' || pin.direction === 'bidir') {
            const state = this.pinOutState.get(this.pinRef(comp.id, pin.id).key) ?? (pin.direction === 'bidir' ? 'Z' : '0');
            pinMap[pin.id] = state;
            let pullup: boolean | undefined;
            const protoDev = this.protocolDevices.get(comp.id)?.dev;
            if (isWave3Logic(String(comp.props.deviceId ?? ''))) {
              // logic parts swing to their real supply rail
              const sp = supplyPinOf(def);
              const vs = sp ? (nodeVoltages[getPinNode(comp.id, sp)] ?? 0) - (nodeVoltages[getPinNode(comp.id, 'gnd')] ?? 0) : 0;
              if (vs > 0.5) targetVdd = vs;
            }
            if (protoDev) {
              // drive/pull-up level follows the part's real supply rail
              const sp = supplyPinOf(def);
              const vs = sp ? (nodeVoltages[getPinNode(comp.id, sp)] ?? 0) - (nodeVoltages[getPinNode(comp.id, 'gnd')] ?? 0) : 0;
              if (vs > 1) targetVdd = vs;
              // weak pull-up on released bus lines: on-board (breakout modules; switchable) or intrinsic (PCF8574 I/O)
              const board = comp.props.onboardPullup !== false && protoDev.pullupPins.includes(pin.id);
              const intrinsic = protoDev.intrinsicPullupPins.includes(pin.id);
              if (state === 'Z' && (board || intrinsic)) pullup = true;
            }
            drivers.push({
              compId: comp.id,
              pinId: pin.id,
              node,
              state,
              vdd: targetVdd,
              rOut: state === 'Z' ? 1e7 : 40,
              ...(pullup ? { pullup } : {}),
            });
          } else {
            const v = nodeVoltages[node] ?? 0;
            const prev = this.netLogic.get(node) ?? '0';
            pinMap[pin.id] = this.sampleSchmitt(v, targetVdd, prev);
          }
        }
        logicByComp[comp.id] = pinMap;
      } else if (comp.type === 'logic_probe') {
        const vdd = Number(comp.props.vdd ?? 5.0);
        const node = getPinNode(comp.id, 'in');
        const v = nodeVoltages[node] ?? 0;
        const val = this.sampleSchmitt(v, vdd, 'X');
        logicByComp[comp.id] = { in: val };
      } else if (comp.type === 'lcd_16x2') {
        const vdd = nodeVoltages[getPinNode(comp.id, 'vdd')] ?? 0;
        const vss = nodeVoltages[getPinNode(comp.id, 'vss')] ?? 0;
        if (vdd - vss < 2.8) {
          lcdLinesByComp[comp.id] = ['                ', '                '];
        } else {
          const lcd = this.lcdState.get(comp.id);
          if (lcd) {
            const row0 = String.fromCharCode(...lcd.ddram.slice(0, 16));
            const row1 = String.fromCharCode(...lcd.ddram.slice(16, 32));
            lcdLinesByComp[comp.id] = [row0, row1];
          } else {
            lcdLinesByComp[comp.id] = ['ELECLYRA 16x2   ', 'READY 4-BIT BUS '];
          }
        }
      }
    }

    const displays = collectDisplays(this.protocolDevices);
    for (const [id, d] of Object.entries(displays)) if (d.kind === 'charlcd') lcdLinesByComp[id] = d.lines as [string, string];

    return { drivers, logicByComp, fpgaTelemetry: refreshedFpga, lcdLinesByComp, displays };
  }
}
