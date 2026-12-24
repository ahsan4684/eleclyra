import { SimulationKernel, type KernelSnapshot } from '../engine/worker/simKernel.ts';
import type { CircuitDocument, PropValue } from '../engine/types.ts';

export interface CheckItem {
  label: string;
  ok: boolean;
  detail: string;
}

/** A private, headless copy of the circuit that a lesson check can poke without touching the live simulation. */
export class Bench {
  readonly items: CheckItem[] = [];
  private kernel: SimulationKernel;
  private doc: CircuitDocument;
  private snap: KernelSnapshot;

  constructor(doc: CircuitDocument) {
    this.doc = structuredClone(doc);
    this.kernel = new SimulationKernel(this.doc);
    this.snap = this.kernel.getSnapshot();
  }

  *run(seconds: number): Generator<void, void, void> {
    const chunks = Math.max(1, Math.ceil(seconds / 0.01));
    for (let i = 0; i < chunks; i++) {
      this.snap = this.kernel.advance(seconds / chunks, 100_000, 1e9);
      yield;
    }
  }

  /** Runs for `seconds`, reading a value `samples` times along the way. */
  *sample<T>(seconds: number, samples: number, read: () => T): Generator<void, T[], void> {
    const out: T[] = [];
    for (let i = 0; i < samples; i++) {
      yield* this.run(seconds / samples);
      out.push(read());
    }
    return out;
  }

  set(id: string, prop: string, value: PropValue): void {
    const comp = this.doc.components.find((c) => c.id === id);
    if (!comp) return;
    comp.props[prop] = value;
    this.kernel.loadDocument(this.doc, false);
  }

  /** Types `text` into the serial monitor of a microcontroller. */
  send(id: string, text: string): void {
    this.kernel.serialWrite(id, text);
  }

  /** Voltage (relative to ground) at "componentId:pinId"; NaN when the pin does not exist. */
  v(pin: string): number {
    const node = this.snap.netlist.pinToNode[pin];
    return node === undefined ? NaN : (this.snap.nodeVoltages[node] ?? 0);
  }

  /** Current through a two-terminal part, in mA (magnitude). */
  mA(id: string, pinIndex = 0): number {
    const i = this.snap.componentTelemetry[id]?.pinCurrents[pinIndex];
    return i === undefined ? NaN : Math.abs(i) * 1000;
  }

  lit(id: string): boolean {
    return (this.snap.componentTelemetry[id]?.brightness ?? 0) > 0.1;
  }

  healthy(id: string): boolean {
    const t = this.snap.componentTelemetry[id];
    return t !== undefined && !t.burnedOut && !t.overloaded;
  }

  telemetry(id: string) {
    return this.snap.componentTelemetry[id];
  }

  uart(id: string): string {
    return this.snap.mcuStates[id]?.uartOutput ?? '';
  }

  mcu(id: string) {
    return this.snap.mcuStates[id];
  }

  fpga(id: string) {
    return this.snap.fpgaStates[id];
  }

  expect(label: string, ok: boolean, detail = ''): void {
    this.items.push({ label, ok, detail });
  }
}
