import { describe, expect, it } from 'vitest';
import { compileArduinoCToRv32 } from '../../src/engine/mcu/compiler.ts';
import { FpgaInstance, compileVerilog } from '../../src/engine/fpga/verilog.ts';
import { resolveFpgaPinBindings } from '../../src/engine/fpga/boards.ts';
import { BUILTIN_DEVICE_DEFS } from '../../src/engine/builtinDevices.ts';
import { getComponentDef } from '../../src/engine/catalog.ts';
import { UartLog } from '../../src/engine/mcu/uartLog.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';
import { clockHz } from '../../src/engine/clockFreq.ts';
import { boardGpio } from '../../src/engine/boardPinouts.ts';
import { createProtocolDevice } from '../../src/engine/protocol/registry.ts';
import { Bench, SpiMaster } from '../helpers/busMaster.ts';
import { routeNets, stackComponents, type NetSpec } from '../../src/engine/autoWire.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
import type { PlacedComponent } from '../../src/engine/types.ts';
import type { SpiMemoryDevice } from '../../src/engine/protocol/devices/wave3Bus.ts';

function run(src: string, steps: Array<Record<string, '0' | '1'>>): FpgaInstance {
  const f = new FpgaInstance(src);
  expect(f.compiled.errors).toEqual([]);
  for (const s of steps) f.evaluate(s);
  return f;
}
const clock = (n: number): Array<Record<string, '0' | '1'>> =>
  Array.from({ length: n * 2 }, (_, i) => ({ clk: i % 2 === 0 ? '0' : '1' }) as Record<string, '0' | '1'>);

describe('Verilog: parameter slices, memories, functions, instances', () => {
  it('accepts a slice whose bounds use a parameter', () => {
    const f = run(
      `module m #(parameter ADDR_BITS = 8)(input [7:0] addr, input x, output [7:0] y);
         assign y = {addr[ADDR_BITS-2:0], x};
       endmodule`,
      [{ addr0: '1', addr1: '1', addr2: '0', addr3: '0', addr4: '0', addr5: '0', addr6: '0', addr7: '1', x: '1' }],
    );
    // {addr[6:0], x} = 0b1000011 << 1 | 1 -> low 8 bits of (0x03 << 1) | 1 = 0x07
    expect(f.state.get('y')).toBe(0x07);
  });

  it('keeps a 35-bit memory word exactly and reads it back by index', () => {
    const f = run(
      `module m(input clk, input [2:0] wa, input [2:0] ra, output [34:0] q);
         reg [34:0] queue [0:7];
         always @(posedge clk) queue[wa] <= 35'h7_FFFF_FFFF - 35'd5;
         assign q = queue[ra];
       endmodule`,
      [{ wa0: '1', wa1: '0', wa2: '0', ra0: '1', ra1: '0', ra2: '0', clk: '0' }, { clk: '1' }, { clk: '0' }],
    );
    expect(f.state.get('q')).toBe(0x7_ffff_fffa);
    expect(f.state.get('queue[1]')).toBe(0x7_ffff_fffa);
    expect(f.state.get('queue[0]')).toBe(0);
  });

  it('supports functions with local variables and for loops', () => {
    const f = run(
      `module m(input [7:0] a, output [3:0] ones);
         function [3:0] popcount;
           input [7:0] v;
           integer i;
           begin
             popcount = 0;
             for (i = 0; i < 8; i = i + 1) popcount = popcount + v[i];
           end
         endfunction
         assign ones = popcount(a);
       endmodule`,
      [{ a0: '1', a1: '0', a2: '1', a3: '1', a4: '0', a5: '0', a6: '0', a7: '1' }],
    );
    expect(f.state.get('ones')).toBe(4);
  });

  it('flattens module instances, with parameter overrides', () => {
    const f = run(
      `module counter #(parameter W = 4)(input clk, input rst, output reg [W-1:0] q);
         always @(posedge clk) begin
           if (rst) q <= 0; else q <= q + 1;
         end
       endmodule
       module top(input clk, input rst, output [7:0] count);
         counter #(.W(8)) u1 (.clk(clk), .rst(rst), .q(count));
       endmodule`,
      [{ rst: '0', clk: '0' }, ...clock(5).slice(1)],
    );
    expect(f.compiled.moduleName).toBe('top');
    expect(f.state.get('count')).toBe(5);
  });

  it('supports replication with a parameter count, character and string literals', () => {
    const f = run(
      `module m #(parameter N = 4)(input a, output [7:0] y, output [7:0] ch, output [7:0] nl, output [15:0] two);
         assign y = {N{a}};
         assign ch = "B";
         assign nl = "\\n";
         assign two = "OK";
       endmodule`,
      [{ a: '1' }],
    );
    expect(f.state.get('y')).toBe(0x0f);
    expect(f.state.get('ch')).toBe(0x42);
    expect(f.state.get('nl')).toBe(0x0a);
    expect(f.state.get('two')).toBe(0x4f4b);
  });

  it('runs initial blocks at power-up, including a loop that fills a memory', () => {
    const f = new FpgaInstance(
      `module m(input clk, output [7:0] y, output [7:0] z);
         reg [7:0] seed;
         reg [7:0] mem [0:3];
         integer i;
         initial begin
           seed = 8'd42;
           for (i = 0; i < 4; i = i + 1) mem[i] = i + 10;
         end
         assign y = seed;
         assign z = mem[2];
       endmodule`,
    );
    expect(f.compiled.errors).toEqual([]);
    f.evaluate({ clk: '0' });
    expect(f.state.get('y')).toBe(42);
    expect(f.state.get('z')).toBe(12);
    f.reset();
    f.evaluate({ clk: '0' });
    expect(f.state.get('y')).toBe(42);
  });

  it('rejects vectors wider than 53 bits with a clear message', () => {
    const c = compileVerilog('module m(output [63:0] y); assign y = 0; endmodule');
    expect(c.errors[0]?.message).toMatch(/wider than 53 bits/);
  });
});

describe('C firmware: strings passed to functions', () => {
  it('prints the text, not a number, for a const char* parameter, local and global', () => {
    const asm = compileArduinoCToRv32(`
      const char *greeting = "hi";
      void say(const char *s) { Serial.println(s); }
      void setup() { Serial.begin(9600); say("hello"); const char *l = "local"; Serial.println(l); Serial.println(greeting); }
      void loop() {}
    `);
    expect(asm.errors ?? []).toEqual([]);
    const text = JSON.stringify(asm);
    // Serial.println(s), (l) and (greeting) all call the string printer
    const calls = (text.match(/_rt_uart_print_str/g) ?? []).length;
    expect(calls).toBeGreaterThanOrEqual(3);
  });
});

describe('Serial console timestamps', () => {
  it('stamps each line with the simulated time its first character was printed', () => {
    const log = new UartLog();
    const print = (text: string) => [...text].forEach((c) => log.put(c.charCodeAt(0)));
    log.now = 0.012;
    print('hello\n');
    log.now = 0.05;
    print('par');
    log.now = 0.06;
    print('tial');
    expect(log.entries()).toEqual([
      { t: 0.012, text: 'hello' },
      { t: 0.05, text: 'partial' },
    ]);
    expect(log.text()).toBe('hello\npartial');
    log.clear();
    expect(log.entries()).toEqual([]);
  });
});

describe('C casts', () => {
  it('accepts (char)c, (uint8_t)x, (int8_t)x and pointer casts', () => {
    const asm = compileArduinoCToRv32(`
      int pick(int c) { return (char)c; }
      void setup() { int a = (uint8_t)300; int b = (int8_t)200; int d = (unsigned char)(a + 1); Serial.begin(9600); Serial.println(pick(65)); }
      void loop() {}
    `);
    expect(asm.errors).toEqual([]);
  });
});

describe('Clock part: nominal frequency with a slow-down', () => {
  it('allows 100 MHz nominal and runs it at frequency / slow-down', () => {
    const def = getComponentDef({ id: 'c', type: 'clock', label: 'C', x: 0, y: 0, rotation: 0, props: {} });
    const f = def.propSchemas.find((s) => s.key === 'frequency')!;
    expect(f.max).toBeGreaterThanOrEqual(100_000_000);
    expect(def.propSchemas.some((s) => s.key === 'slowdown')).toBe(true);
    expect(clockHz({ frequency: 100_000_000, slowdown: 20_000 })).toBe(5000);
    expect(clockHz({ frequency: 50 })).toBe(50);
  });
});

describe('High simulation speed never coarsens the step', () => {
  const makeKernel = () =>
    new SimulationKernel({
      version: 1,
      name: 't',
      components: [{ id: 'c1', type: 'clock', label: 'C', x: 0, y: 0, rotation: 0, props: { frequency: 100_000, slowdown: 1, vdd: 5 } }],
      wires: [],
      probes: [],
    });

  it('simulates less time, at the designed step, when the frame cannot hold the steps', () => {
    const k = makeKernel();
    const subDt = k.chooseSubStep(0.1);
    k.advance(0.1, 280, 1000); // would need 10,000 steps
    expect(k.simTime).toBeCloseTo(280 * subDt, 9);
    expect(k.simTime).toBeLessThan(0.01);
  });

  it('still covers the whole requested time when the steps fit', () => {
    const k = makeKernel();
    k.advance(0.002, 280, 1000);
    expect(k.simTime).toBeCloseTo(0.002, 6);
  });
});

describe('W25Q flash: WP, HOLD, preload at an address, block protect', () => {
  const makeFlash = (props: Record<string, string>) => {
    const bench = new Bench(10);
    const dev = createProtocolDevice('w25q64', 'f') as SpiMemoryDevice;
    const att = bench.attach(dev, { cs: 'cs', sck: 'sck', si: 'si', so: 'so' } as never);
    Object.assign(att.props, { preloadAddress: '7F0000', ...props });
    const spi = new SpiMaster(bench, 30, { cs: 'cs', sck: 'sck', mosi: 'si', miso: 'so' });
    bench.wait(100);
    return { bench, spi };
  };

  it('has WP and HOLD pins and a preload address', () => {
    const def = BUILTIN_DEVICE_DEFS.w25q64!;
    expect(def.pins.map((p) => p.id)).toEqual(expect.arrayContaining(['vcc', 'gnd', 'wp', 'hold', 'cs', 'sck', 'si', 'so']));
    expect(def.pins).toHaveLength(8);
    expect(def.defaultProps.preloadAddress).toBe('0');
  });

  it('picks up a preload typed into the inspector after the simulation has started', () => {
    const bench = new Bench(10);
    const dev = createProtocolDevice('w25q64', 'f') as SpiMemoryDevice;
    const att = bench.attach(dev, { cs: 'cs', sck: 'sck', si: 'si', so: 'so' });
    const spi = new SpiMaster(bench, 30, { cs: 'cs', sck: 'sck', mosi: 'si', miso: 'so' });
    bench.wait(100);
    att.props.preloadAddress = '0x7F0000';
    att.props.preloadText = 'OK';
    bench.wait(100);
    expect(spi.transfer(0x037f0000 * 256, 40) & 0xff).toBe('O'.charCodeAt(0));
    expect(dev.peek(0x7f0001)).toBe('K'.charCodeAt(0));
  });

  it('preloads data at 0x7F0000 and protects it with BP bits', () => {
    const { bench, spi } = makeFlash({ preloadHex: 'DE AD BE EF' });
    const read = () => spi.transfer(0x037f0000 * 256, 40) & 0xff;
    expect(read()).toBe(0xde);
    // BP2..BP0 = 001 protects the top 128 KiB (0x7E0000..0x7FFFFF)
    spi.transfer(0x06, 8);
    spi.transfer(0x010400 >> 0, 24);
    bench.idle(0.02);
    spi.transfer(0x06, 8);
    spi.transfer(0x207f0000, 32); // sector erase inside the protected area
    bench.idle(0.06);
    expect(read()).toBe(0xde);
  });
});

describe('auto-router: tall designs use several columns', () => {
  it('splits a long stack into columns and still connects exactly the nets asked for', () => {
    const ids = ['esp32_devkit', 'stm32f103', 'w25q64', 'arduino_mega', 'fpga_olimex_hx8k_evb', 'esp32_wroom32'];
    const comps: PlacedComponent[] = ids.map((deviceId, i) => ({
      id: `u${i}`,
      type: BUILTIN_DEVICE_DEFS[deviceId]!.type,
      label: `U${i}`,
      x: 0,
      y: 0,
      rotation: 0,
      props: { ...BUILTIN_DEVICE_DEFS[deviceId]!.defaultProps },
    }));
    const nets: NetSpec[] = [
      { name: 'gnd', pins: [['u0', 'gnd'], ['u1', 'gnd'], ['u3', 'gnd'], ['u5', 'gnd']] },
      { name: 'a', pins: [['u0', 'io23'], ['u1', 'pa7'], ['u5', 'io23']] },
      { name: 'b', pins: [['u0', 'io19'], ['u2', 'so'], ['u3', 'd12']] },
      { name: 'c', pins: [['u4', 'g1_1'], ['u1', 'pa0']] },
    ];
    stackComponents(comps, 400, 60, 120, undefined, nets.length);
    const columns = new Set(comps.map((c) => c.x)).size;
    expect(columns).toBeGreaterThan(1);
    const tallest = Math.max(...comps.map((c) => c.y + BUILTIN_DEVICE_DEFS[String(c.props.deviceId)]!.height / 2)) - 120;
    expect(tallest).toBeLessThan(2400);

    const net = compileNetlist(comps, routeNets(comps, nets));
    const nodeOf = (c: string, p: string) => net.pinToNode[`${c}:${p}`];
    for (const n of nets) {
      const nodes = new Set(n.pins.map(([c, p]) => nodeOf(c, p)));
      expect(nodes.size, n.name).toBe(1);
    }
    const distinct = new Set(nets.map((n) => nodeOf(n.pins[0]![0], n.pins[0]![1])));
    expect(distinct.size).toBe(nets.length);
  });
});

describe('auto-router: balanced columns', () => {
  it('spreads equal parts evenly instead of leaving one part alone in the last column', () => {
    const def = BUILTIN_DEVICE_DEFS.w25q64!;
    const comps: PlacedComponent[] = Array.from({ length: 13 }, (_, i) => ({
      id: `u${i}`, type: def.type, label: `U${i}`, x: 0, y: 0, rotation: 0, props: { ...def.defaultProps },
    }));
    stackComponents(comps, 400, 60, 120, 4, 4);
    const perColumn = new Map<number, number>();
    for (const c of comps) perColumn.set(c.x, (perColumn.get(c.x) ?? 0) + 1);
    expect(perColumn.size).toBe(4);
    expect(Math.max(...perColumn.values()) - Math.min(...perColumn.values())).toBeLessThanOrEqual(1);
  });

  it('keeps the part order and fills every requested column', () => {
    const def = BUILTIN_DEVICE_DEFS.w25q64!;
    const comps: PlacedComponent[] = Array.from({ length: 7 }, (_, i) => ({
      id: `u${i}`, type: def.type, label: `U${i}`, x: 0, y: 0, rotation: 0, props: { ...def.defaultProps },
    }));
    stackComponents(comps, 400, 60, 120, 3, 3);
    const xs = comps.map((c) => c.x);
    expect([...xs].sort((p, q) => p - q)).toEqual(xs); // columns left to right in part order
    expect(new Set(xs).size).toBe(3);
  });
});
describe('auto-router regression: pins at the same height in neighbouring columns', () => {
  it('keeps nets apart when a left pin and a right pin facing the same gap share a row', () => {
    const def = BUILTIN_DEVICE_DEFS.w25q64!;
    const comps: PlacedComponent[] = [0, 1, 2, 3].map((i) => ({
      id: `u${i}`,
      type: def.type,
      label: `U${i}`,
      x: 0,
      y: 0,
      rotation: 0,
      props: { ...def.defaultProps },
    }));
    // u0 and u2 are the first parts of their columns, so u0's right pins and u2's left pins sit at the same heights
    const nets: NetSpec[] = [
      { name: 'B', pins: [['u2', 'vcc'], ['u1', 'vcc']] },
      { name: 'A', pins: [['u0', 'cs'], ['u3', 'cs']] },
      { name: 'C', pins: [['u0', 'sck'], ['u2', 'gnd'], ['u3', 'sck']] },
    ];
    stackComponents(comps, 400, 60, 120, 2, nets.length);
    expect(new Set(comps.map((c) => c.x)).size).toBe(2);
    const net = compileNetlist(comps, routeNets(comps, nets));
    const nodeOf = (c: string, p: string) => net.pinToNode[`${c}:${p}`];
    for (const n of nets) expect(new Set(n.pins.map(([c, p]) => nodeOf(c, p))).size, n.name).toBe(1);
    expect(new Set(nets.map((n) => nodeOf(n.pins[0]![0], n.pins[0]![1]))).size).toBe(nets.length);
  });
});

describe('ESP32-WROOM-32 module and Olimex FPGA board', () => {
  it('is a bare module with 3V3 as a supply input and 38+1 datasheet pins', () => {
    const def = BUILTIN_DEVICE_DEFS.esp32_wroom32!;
    const vdd = def.pins.find((p) => p.id === 'vdd')!;
    expect(vdd.domain).toBe('power');
    expect(vdd.direction).toBe('in');
    expect(def.pins.some((p) => p.id === 'vin' || /^(3v3|5v)/.test(p.id))).toBe(false);
    expect(def.pins).toHaveLength(39);
    // same GPIO routing as the DevKit
    expect(boardGpio('esp32').some((p) => p.pinId === 'io23')).toBe(true);
  });

  it('any FPGA part switches to the Olimex pins when that silicon is chosen', () => {
    const generic = getComponentDef({ id: 'f', type: 'fpga', label: 'F', x: 0, y: 0, rotation: 0, props: { boardProfile: 'ice40_hx8k' } });
    expect(generic.pins).toHaveLength(16);
    const evb = getComponentDef({ id: 'f', type: 'fpga', label: 'F', x: 0, y: 0, rotation: 0, props: { boardProfile: 'ice40_hx8k_evb' } });
    expect(evb.pins.length).toBe(168);
    expect(evb.pins.some((p) => p.id === 'g3_8')).toBe(true);
  });

  it('Olimex board has supply pins, button/LED pins and four GPIO headers', () => {
    const def = BUILTIN_DEVICE_DEFS.fpga_olimex_hx8k_evb!;
    expect(def.type).toBe('fpga');
    const ids = def.pins.map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining(['vin', 'gnd', 'clk', 'rst', 'but2', 'led1', 'led2', 'g1_5', 'g1_7', 'g1_9', 'g4_40']));
    expect(def.pins.filter((p) => /^g\d_\d+$/.test(p.id))).toHaveLength(160);
    expect(ids).not.toContain('vcc');
    const f = new FpgaInstance(String(def.defaultProps.verilog));
    expect(f.compiled.errors).toEqual([]);
    const b = resolveFpgaPinBindings(f.compiled.ports, { boardProfile: 'ice40_hx8k_evb' });
    expect(b.find((x) => x.pinId === 'led1')?.flatPort).toBe('led1');
    expect(b.find((x) => x.pinId === 'clk')?.direction).toBe('in');
  });
});
