/** Runs the compiled bench in its own instance of the sandboxed simulation Worker. */
import { useEffect, useRef, useState } from 'react';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import type { SerializedSimSnapshot, WorkerInMessage, WorkerOutMessage } from '../engine/worker/protocol.ts';
import { isValidWorkerOutMessage } from '../security/workerMessages.ts';
import type { CompiledBench } from './compile.ts';

export interface BenchSnapshot {
  voltages: Float64Array;
  data: SerializedSimSnapshot;
}

export function useBenchSim(
  compiled: CompiledBench,
  customIcs: Record<string, CustomIcDefinition>,
  running: boolean,
): BenchSnapshot | null {
  const workerRef = useRef<Worker | null>(null);
  const [snapshot, setSnapshot] = useState<BenchSnapshot | null>(null);

  useEffect(() => {
    const worker = new Worker(new URL('../engine/worker.ts', import.meta.url), { type: 'module' });
    let last = 0;
    worker.onmessage = (event: MessageEvent<WorkerOutMessage>) => {
      const msg = event.data;
      if (!isValidWorkerOutMessage(msg) || msg.type !== 'snapshot') return;
      // ~10 UI updates per second is plenty for readouts (and always show the paused state)
      const now = performance.now();
      if (msg.payload.running && now - last < 100) return;
      last = now;
      setSnapshot({ voltages: new Float64Array(msg.payload.nodeVoltages), data: msg.payload });
    };
    workerRef.current = worker;
    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const message: WorkerInMessage = {
      type: 'load_circuit',
      resetState: false,
      document: { version: 1, name: 'bench', components: compiled.components, wires: compiled.wires, probes: [], customIcs },
    };
    workerRef.current?.postMessage(message);
  }, [compiled, customIcs]);

  useEffect(() => {
    const message: WorkerInMessage = { type: 'set_running', running };
    workerRef.current?.postMessage(message);
  }, [running]);

  return snapshot;
}
