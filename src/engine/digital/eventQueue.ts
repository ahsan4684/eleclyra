import type { LogicValue } from '../types.ts';

export interface LogicEvent {
  timePs: number;
  seq: number;
  netId: string;
  value: LogicValue;
}

/**
 * Binary min-heap priority queue for causal event-driven digital/FPGA simulation.
 * Orders strictly by (timePs, seq) for deterministic delta-cycle and ns-delay evaluation.
 */
export class DigitalEventQueue {
  private heap: LogicEvent[] = [];
  private nextSeq = 0;

  clear(): void {
    this.heap.length = 0;
    this.nextSeq = 0;
  }

  get size(): number {
    return this.heap.length;
  }

  peekTime(): number {
    return this.heap.length > 0 ? this.heap[0]!.timePs : Infinity;
  }

  push(timePs: number, netId: string, value: LogicValue): void {
    const evt: LogicEvent = {
      timePs,
      seq: this.nextSeq++,
      netId,
      value,
    };
    this.heap.push(evt);
    this.siftUp(this.heap.length - 1);
  }

  pop(): LogicEvent | undefined {
    const n = this.heap.length;
    if (n === 0) return undefined;
    const top = this.heap[0]!;
    const last = this.heap.pop()!;
    if (n > 1) {
      this.heap[0] = last;
      this.siftDown(0);
    }
    return top;
  }

  private less(a: LogicEvent, b: LogicEvent): boolean {
    if (a.timePs !== b.timePs) return a.timePs < b.timePs;
    return a.seq < b.seq;
  }

  private siftUp(idx: number): void {
    let i = idx;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.less(this.heap[i]!, this.heap[parent]!)) {
        const tmp = this.heap[i]!;
        this.heap[i] = this.heap[parent]!;
        this.heap[parent] = tmp;
        i = parent;
      } else {
        break;
      }
    }
  }

  private siftDown(idx: number): void {
    let i = idx;
    const n = this.heap.length;
    while (true) {
      const left = (i << 1) + 1;
      const right = left + 1;
      let smallest = i;
      if (left < n && this.less(this.heap[left]!, this.heap[smallest]!)) {
        smallest = left;
      }
      if (right < n && this.less(this.heap[right]!, this.heap[smallest]!)) {
        smallest = right;
      }
      if (smallest === i) break;
      const tmp = this.heap[i]!;
      this.heap[i] = this.heap[smallest]!;
      this.heap[smallest] = tmp;
      i = smallest;
    }
  }
}

export function logicNot(v: LogicValue): LogicValue {
  if (v === '0') return '1';
  if (v === '1') return '0';
  return 'X';
}

export function logicAnd(a: LogicValue, b: LogicValue): LogicValue {
  if (a === '0' || b === '0') return '0';
  if (a === '1' && b === '1') return '1';
  return 'X';
}

export function logicOr(a: LogicValue, b: LogicValue): LogicValue {
  if (a === '1' || b === '1') return '1';
  if (a === '0' && b === '0') return '0';
  return 'X';
}

export function logicXor(a: LogicValue, b: LogicValue): LogicValue {
  if ((a !== '0' && a !== '1') || (b !== '0' && b !== '1')) return 'X';
  return a !== b ? '1' : '0';
}
