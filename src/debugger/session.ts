import type { McuInstance } from '../engine/mcu/mcuInstance.ts';
import type { DebugCommand, DebugState, DebugVar } from './protocol.ts';
import type { DebugProgram, McuDebugHook } from './types.ts';

const SP = 2;
const S0 = 8;

interface Fn {
  name: string;
  start: number;
  body: number;
}

interface Analysis {
  /** Statement start address -> source line */
  stmts: Map<number, number>;
  /** User functions in address order (C only) */
  fns: Fn[];
  userEnd: number;
}

export function analyzeProgram(p: DebugProgram): Analysis {
  const stmts = new Map<number, number>();
  if (p.mode === 'asm') {
    for (const c of p.codeLines) stmts.set((c.addr + 3) & ~3, c.line);
    return { stmts, fns: [], userEnd: Infinity };
  }
  const fns: Fn[] = (p.c?.functions ?? [])
    .map((f) => ({ name: f.name, start: p.labels.get(`fn_${f.name}`) ?? 0, body: 0 }))
    .sort((a, b) => a.start - b.start);
  let next = 0;
  let fn: Fn | undefined;
  p.asm.split(/\r?\n/).forEach((text, i) => {
    if (text.startsWith('fn_')) fn = fns.find((f) => `fn_${f.name}:` === text.trim());
    if (!text.startsWith(';@')) return;
    while (next < p.codeLines.length && p.codeLines[next]!.line <= i + 1) next++;
    const addr = p.codeLines[next]?.addr;
    if (addr === undefined) return;
    if (text === ';@B') {
      if (fn) fn.body = addr;
    } else stmts.set(addr, Number(text.slice(4)));
  });
  return { stmts, fns, userEnd: p.labels.get('_rt_pinMode') ?? Infinity };
}

type StepMode = 'step' | 'over' | 'out';

/** Breakpoints and stepping for one microcontroller */
export class DebugSession implements McuDebugHook {
  lines: number[] = [];
  held = false;
  halted = false;
  reason: DebugState['reason'] = null;
  mcu: McuInstance | null = null;
  program: DebugProgram | null = null;
  /** The last sketch seen, kept across a failed compile */
  private source: string | null = null;
  private info: Analysis = { stmts: new Map(), fns: [], userEnd: Infinity };
  private bpAddrs = new Set<number>();
  private bound: DebugState['breakpoints'] = [];
  private mode: StepMode | null = null;
  private startLine: number | null = null;
  private startFrame = 0;
  private until: number | null = null;
  private visited = new Set<number>();
  private skip = false;
  private stopPending = false;

  readonly componentId: string;
  constructor(componentId: string) {
    this.componentId = componentId;
  }

  get stepping(): boolean {
    return this.mode !== null;
  }

  /** (Re)binds to the live CPU; the hook is only installed while there is something to watch */
  attach(mcu: McuInstance | null): void {
    if (this.mcu && this.mcu !== mcu) this.mcu.debugHook = null;
    const changed = mcu?.debugProgram !== this.program;
    this.mcu = mcu;
    if (changed) {
      this.program = mcu?.debugProgram ?? null;
      if (this.program) this.follow(this.program.source);
      this.info = this.program ? analyzeProgram(this.program) : { stmts: new Map(), fns: [], userEnd: Infinity };
      this.bind();
    }
    if (mcu) mcu.debugHook = this.program && (this.bpAddrs.size > 0 || this.mode || this.held) ? this : null;
  }

  /**
   * Another sketch was flashed: each breakpoint moves with its line of code, and goes away with it.
   * Otherwise a leftover one silently stops an unrelated sketch.
   */
  private follow(source: string): void {
    const old = this.source?.split('\n').map((l) => l.trim());
    this.source = source;
    if (!old) return;
    const next = source.split('\n').map((l) => l.trim());
    const moved = this.lines.flatMap((line) => {
      const same = next.flatMap((text, i) => (text === old[line - 1] ? [i + 1] : []));
      return same.sort((a, b) => Math.abs(a - line) - Math.abs(b - line)).slice(0, 1);
    });
    this.lines = [...new Set(moved)].sort((a, b) => a - b);
  }

  setBreakpoints(lines: number[]): void {
    this.lines = [...new Set(lines)].sort((a, b) => a - b);
    this.bind();
    this.attach(this.mcu);
  }

  private bind(): void {
    this.bpAddrs.clear();
    const all = [...this.info.stmts.values()];
    this.bound = this.lines.map((line) => {
      const after = all.filter((l) => l >= line);
      const target = after.length ? Math.min(...after) : null;
      for (const [addr, l] of this.info.stmts) if (l === target) this.bpAddrs.add(addr);
      return { line, bound: target };
    });
  }

  /** The CPU was reset or re-flashed */
  reset(): void {
    this.held = this.halted = this.skip = this.stopPending = false;
    this.mode = null;
    this.reason = null;
  }

  private frameId(): number {
    // C: frame pointer; assembly: stack pointer
    return this.mcu!.readReg(this.program!.mode === 'c' ? S0 : SP) >>> 0;
  }

  private stop(reason: DebugState['reason']): void {
    this.held = this.stopPending = true;
    this.mode = null;
    this.reason = reason;
  }

  takeStop(): boolean {
    const s = this.stopPending;
    this.stopPending = false;
    return s;
  }

  get hasStop(): boolean {
    return this.stopPending;
  }

  run(cycles: number): void {
    const mcu = this.mcu;
    if (!mcu || this.held) return;
    for (let n = 0; n < cycles; n++) {
      const pc = mcu.readPc();
      if (this.skip) this.skip = false;
      else if (this.bpAddrs.has(pc)) return this.stop('breakpoint');
      else if (this.mode && this.stepDone(pc)) return this.stop('step');
      if (!mcu.stepInstruction()) {
        const first = !this.halted;
        this.halted = true;
        if (first && (this.mode || this.bpAddrs.size)) this.stop('end');
        return;
      }
    }
  }

  private stepDone(pc: number): boolean {
    if (this.until !== null) return pc === this.until && this.frameId() >= this.startFrame;
    const line = this.info.stmts.get(pc);
    if (line === undefined) return false;
    const frame = this.frameId();
    // the stack grows downwards: a deeper call has a smaller frame pointer
    if (this.program!.mode === 'c') {
      if (this.mode === 'out') return frame > this.startFrame;
      if (this.mode === 'over' && frame < this.startFrame) return false;
    }
    if (line !== this.startLine || this.visited.has(pc)) return true;
    this.visited.add(pc);
    return false;
  }

  command(cmd: DebugCommand): void {
    const mcu = this.mcu;
    if (!mcu || !this.program) return;
    if (cmd === 'pause') {
      this.stop('pause');
      this.stopPending = false;
    } else {
      this.mode = cmd === 'continue' ? null : cmd;
      this.until = null;
      if (this.mode) {
        const pc = mcu.readPc();
        this.startLine = this.lineAt(pc);
        this.startFrame = this.program.mode === 'c' && pc >= this.info.userEnd ? this.userFrame().fp : this.frameId();
        this.visited = new Set([pc]);
        const here = this.program.codeLines.find((c) => c.addr === pc);
        const text = here ? (this.program.asm.split(/\r?\n/)[here.line - 1] ?? '') : '';
        if (this.program.mode === 'asm' && this.mode === 'over' && /(^|:)\s*(call|jal)\s/i.test(text)) {
          this.until = pc + here!.size;
        }
      }
      this.held = false;
      this.skip = true;
      this.reason = null;
    }
    this.attach(mcu);
  }

  private fnAt(pc: number): Fn | undefined {
    if (pc >= this.info.userEnd) return undefined;
    return [...this.info.fns].reverse().find((f) => f.start <= pc);
  }

  /**
   * Where the user's code is. Inside delay(), digitalWrite() ... that is the caller (runtime routines keep ra);
   * deeper in the built-in library (Serial input, Wire) it is found by following the frame pointers out.
   */
  private userFrame(): { pc: number; fp: number } {
    const mcu = this.mcu!;
    let pc = mcu.readPc();
    let fp = mcu.readReg(S0) >>> 0;
    if (pc >= this.info.userEnd) pc = (mcu.readReg(1) >>> 0) - 4;
    for (let i = 0; i < 16 && pc >= this.info.userEnd; i++) {
      pc = (mcu.readRam(fp - 4) >>> 0) - 4;
      fp = mcu.readRam(fp - 8) >>> 0;
    }
    return { pc, fp };
  }

  private lineAt(pc: number): number | null {
    const at = pc >= this.info.userEnd ? this.userFrame().pc : pc;
    const floor = this.fnAt(at)?.start ?? 0;
    let best = -1;
    let line: number | null = null;
    for (const [addr, l] of this.info.stmts) {
      if (addr <= at && addr >= floor && addr > best) {
        best = addr;
        line = l;
      }
    }
    return line;
  }

  private stack(): Array<{ name: string; line: number | null; fp: number | null; pc: number }> {
    const mcu = this.mcu!;
    const out: Array<{ name: string; line: number | null; fp: number | null; pc: number }> = [];
    let { pc, fp } = this.userFrame();
    while (out.length < 16) {
      const fn = this.fnAt(pc);
      if (!fn) break;
      const inPrologue = pc < fn.body;
      out.push({ name: fn.name, line: this.lineAt(pc), fp: inPrologue ? null : fp, pc });
      if (inPrologue) pc = (mcu.readReg(1) >>> 0) - 4;
      else {
        pc = (mcu.readRam(fp - 4) >>> 0) - 4;
        fp = mcu.readRam(fp - 8) >>> 0;
      }
    }
    return out;
  }

  private readString(addr: number): string {
    let s = '';
    for (let i = 0; i < 48; i++) {
      const c = this.mcu!.readRam((addr >>> 0) + i, 1);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    return s;
  }

  /** Only plain `char` arrays are byte-packed (every other type takes one word per element) */
  private packed(name: string, addr: number, words: number): Pick<DebugVar, 'values' | 'text'> | null {
    const type = new RegExp(`(?<!unsigned\\s|signed\\s)\\bchar\\b[^;(){}=]*?\\b${name}\\s*\\[\\s*(\\d*)`).exec(this.program!.source);
    if (!type) return null;
    const count = Math.min(Number(type[1]) || words * 4, 64);
    return { values: Array.from({ length: count }, (_, i) => this.mcu!.readRam(addr + i, 1)), text: this.readString(addr) };
  }

  private variable(name: string, addr: number, size: number, isArray: boolean, isString: boolean, set: boolean, kind: { isFloat?: boolean; isStringObject?: boolean } = {}): DebugVar {
    const values = Array.from({ length: Math.min(size, 32) }, (_, i) => this.mcu!.readRam(addr + i * 4));
    let text = !set || !isString ? undefined : values.map((v) => this.readString(v)).join(isArray ? ' | ' : '');
    if (set && kind.isStringObject) text = this.readString(addr);
    if (set && kind.isFloat) text = values.map((v) => String(Number(new Float32Array(new Int32Array([v]).buffer)[0]!.toPrecision(7)))).join(', ');
    const narrow = set && isArray && !isString && !kind.isFloat && !kind.isStringObject ? this.packed(name, addr, size) : null;
    return { name, values, isArray, text, set, ...narrow, ...(kind.isFloat ? { numeric: true } : {}) };
  }

  snapshot(): DebugState {
    const mcu = this.mcu;
    const ok = mcu && this.program;
    const stack = ok ? this.stack() : [];
    const top = stack[0];
    const fn = this.program?.c?.functions.find((f) => f.name === top?.name);
    const bodyPc = top?.pc ?? 0;
    const declared = (line: number) => {
      let first = Infinity;
      for (const [addr, l] of this.info.stmts) if (l === line && addr >= (this.fnAt(bodyPc)?.start ?? 0)) first = Math.min(first, addr);
      return bodyPc > first;
    };
    return {
      componentId: this.componentId,
      status: this.halted ? 'halted' : this.held ? 'paused' : 'running',
      reason: this.reason,
      line: ok ? (top ? top.line : this.lineAt(mcu.readPc())) : null,
      pc: ok ? mcu.readPc() : 0,
      breakpoints: this.bound,
      stack: stack.map(({ name, line }) => ({ name, line })),
      locals:
        fn && top && top.fp !== null
          ? fn.locals.map((l) =>
              this.variable(l.name, top.fp! + l.offset, l.size, l.isArray, l.isString, l.declLine === 0 || declared(l.declLine), l),
            )
          : [],
      globals: ok
        ? (this.program!.c?.globals ?? []).filter((g) => !g.name.startsWith('__')).map((g) =>
            this.variable(g.name, this.program!.labels.get(`_g_${g.name}`) ?? 0, g.size, g.isArray, g.isString, true, g),
          )
        : [],
      registers: ok ? Array.from({ length: 32 }, (_, i) => mcu.readReg(i)) : [],
      pins: ok ? mcu.readPins() : [],
    };
  }
}
