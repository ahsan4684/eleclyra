import { describe, expect, it } from 'vitest';
import { DEFAULT_FPGA_VERILOG } from '../catalog.ts';
import { MnaSolver } from '../mna/mnaSolver.ts';
import { compileNetlist } from '../netlist.ts';
import type { PlacedComponent, WireSegment } from '../types.ts';
import { DigitalEngine } from './digitalEngine.ts';
import { compileVerilog, FpgaInstance } from './verilog.ts';

describe('Event-Driven Digital Logic & Verilog FPGA Engine', () => {
  it('compiles behavioral Verilog RTL with LUT/FF resource reporting and catches syntax errors', () => {
    const ok = compileVerilog(DEFAULT_FPGA_VERILOG);
    expect(ok.errors).toHaveLength(0);
    expect(ok.moduleName).toBe('top');
    expect(ok.ffCount).toBe(4); // reg [3:0] count
    expect(ok.lutCount).toBeGreaterThan(10);

    const bad = compileVerilog('module bad(input a, output b); assign b = unknown_sig; endmodule');
    expect(bad.errors.length).toBeGreaterThan(0);
    expect(bad.errors[0]!.message).toContain("Undeclared signal 'unknown_sig'");
  });

  it('executes FPGA 4-bit counter + 7-segment decoder across real posedge clock transitions', () => {
    const fpga = new FpgaInstance(DEFAULT_FPGA_VERILOG);
    expect(fpga.compiled.errors).toHaveLength(0);

    // Cycle 0 (clk low -> high): count increments 0 -> 1, seg = 7'b0000110 (B, C)
    fpga.evaluate({ clk: '0', rst: '0', sw0: '0', sw1: '0' });
    let out = fpga.evaluate({ clk: '1', rst: '0', sw0: '0', sw1: '0' });
    expect(out.count0).toBe('1');
    expect(out.count1).toBe('0');
    expect(out.seg0).toBe('0'); // A off
    expect(out.seg1).toBe('1'); // B on
    expect(out.seg2).toBe('1'); // C on
    expect(out.blink).toBe('1'); // count[0] ^ sw0 = 1 ^ 0

    // Cycle 1: count -> 2 (seg = 7'b1011011 -> A,B,D,E,G)
    fpga.evaluate({ clk: '0', rst: '0', sw0: '0', sw1: '0' });
    out = fpga.evaluate({ clk: '1', rst: '0', sw0: '0', sw1: '0' });
    expect(out.count0).toBe('0');
    expect(out.count1).toBe('1');
    expect(out.seg0).toBe('1');
    expect(out.seg1).toBe('1');
    expect(out.seg2).toBe('0');
    expect(out.seg3).toBe('1');

    // Test reset
    fpga.evaluate({ clk: '0', rst: '1', sw0: '0', sw1: '0' });
    out = fpga.evaluate({ clk: '1', rst: '1', sw0: '0', sw1: '0' });
    expect(out.count0).toBe('0');
    expect(out.count1).toBe('0');
  });

  it('drives a real Shockley LED in MNA from a mixed-signal XOR gate through 220 ohm resistor', () => {
    // logic_in A (1), logic_in B (0) -> XOR -> R(220) -> Cyan LED -> GND
    const components: PlacedComponent[] = [
      { id: 'gnd', type: 'ground', label: 'GND', x: 360, y: 200, rotation: 0, props: {} },
      { id: 'inA', type: 'logic_in', label: 'A', x: 0, y: 80, rotation: 0, props: { state: true, vdd: 5 } },
      { id: 'inB', type: 'logic_in', label: 'B', x: 0, y: 120, rotation: 0, props: { state: false, vdd: 5 } },
      { id: 'xor1', type: 'gate_xor', label: 'U1', x: 120, y: 100, rotation: 0, props: { vdd: 5 } },
      { id: 'r1', type: 'resistor', label: 'R1', x: 240, y: 100, rotation: 0, props: { resistance: 220 } },
      { id: 'led1', type: 'led', label: 'D1', x: 360, y: 140, rotation: 90, props: { color: 'cyan', maxCurrentMa: 35 } },
    ];
    // inA.out=(40,80); inB.out=(40,120); xor1: a=(80,80), b=(80,120), y=(160,100)
    // r1: a=(200,100), b=(280,100); led1(rot=90): a=(360,100), k=(360,180); gnd=(360,180)
    const wires: WireSegment[] = [
      { id: 'w1', points: [{ x: 40, y: 80 }, { x: 80, y: 80 }] },
      { id: 'w2', points: [{ x: 40, y: 120 }, { x: 80, y: 120 }] },
      { id: 'w3', points: [{ x: 160, y: 100 }, { x: 200, y: 100 }] },
      { id: 'w4', points: [{ x: 280, y: 100 }, { x: 360, y: 100 }] },
    ];

    const netlist = compileNetlist(components, wires);
    const digital = new DigitalEngine();
    const mna = new MnaSolver();
    let nodeV: Float64Array = new Float64Array(netlist.nodeCount);

    // Step digital + MNA together
    for (let k = 0; k < 4; k++) {
      const t0 = k * 0.001;
      const t1 = (k + 1) * 0.001;
      const digRes = digital.step(components, netlist, nodeV, t0, t1);
      const mnaRes = mna.step(components, netlist, t1, 0.001, digRes.drivers);
      nodeV = mnaRes.nodeVoltages;
      if (k === 3) {
        expect(mnaRes.converged).toBe(true);
        // 5V CMOS (40 ohm) -> 220 ohm -> Cyan LED (~2.9V) => I ~ (5 - 2.9)/(40 + 220) ~ 8mA
        const iLed = mnaRes.pinCurrentsByComp['led1']![0]!;
        expect(iLed).toBeGreaterThan(0.006);
        expect(iLed).toBeLessThan(0.011);
        expect(mnaRes.ledBrightnessByComp['led1']!).toBeGreaterThan(0.3);
      }
    }

    // Now set both inputs HIGH -> XOR = 0 -> LED turns OFF!
    components[2]!.props.state = true;
    for (let k = 4; k < 7; k++) {
      const t0 = k * 0.001;
      const t1 = (k + 1) * 0.001;
      const digRes = digital.step(components, netlist, nodeV, t0, t1);
      const mnaRes = mna.step(components, netlist, t1, 0.001, digRes.drivers);
      nodeV = mnaRes.nodeVoltages;
      if (k === 6) {
        expect(mnaRes.pinCurrentsByComp['led1']![0]!).toBeLessThan(1e-5);
        expect(mnaRes.ledBrightnessByComp['led1']!).toBe(0);
      }
    }
  });

  it('toggles D Flip-Flop divide-by-2 frequency divider on rising clock edges', () => {
    // DFF with !Q wired back to D, driven by 100Hz clock -> Q runs at 50Hz
    const components: PlacedComponent[] = [
      { id: 'clk', type: 'clock', label: 'CLK', x: 0, y: 120, rotation: 0, props: { frequency: 100, vdd: 5 } },
      { id: 'dff1', type: 'dff', label: 'FF1', x: 120, y: 100, rotation: 0, props: { vdd: 5 } },
    ];
    // clk.out=(40,120), dff1: d=(80,80), clk=(80,120), q=(160,80), qn=(160,120)
    const wires: WireSegment[] = [
      { id: 'w_clk', points: [{ x: 40, y: 120 }, { x: 80, y: 120 }] },
      { id: 'w_fb', points: [{ x: 160, y: 120 }, { x: 180, y: 120 }, { x: 180, y: 40 }, { x: 80, y: 40 }, { x: 80, y: 80 }] },
    ];
    const netlist = compileNetlist(components, wires);
    const digital = new DigitalEngine();
    const mna = new MnaSolver();
    let nodeV: Float64Array = new Float64Array(netlist.nodeCount);
    const qSamples: number[] = [];

    // 100Hz clock has 5ms half-period. Step at 1ms increments for 25ms (2.5 clock cycles)
    for (let k = 0; k < 25; k++) {
      const t0 = k * 0.001;
      const t1 = (k + 1) * 0.001;
      const digRes = digital.step(components, netlist, nodeV, t0, t1);
      const mnaRes = mna.step(components, netlist, t1, 0.001, digRes.drivers);
      nodeV = mnaRes.nodeVoltages;
      qSamples.push(nodeV[netlist.pinToNode['dff1:q']!]! > 2.5 ? 1 : 0);
    }

    // Q should toggle at least once (from 0->1 and 1->0)
    const transitions = qSamples.reduce((acc, v, i) => (i > 0 && v !== qSamples[i - 1] ? acc + 1 : acc), 0);
    expect(transitions).toBeGreaterThanOrEqual(2);
  });

  it('evaluates JK Flip-Flop, 4-bit Binary Counter with RCO, and 4:1 Multiplexer', () => {
    // 1. JK Flip-Flop in toggle mode (J=1, K=1) + CLK(100Hz)
    const jkComps: PlacedComponent[] = [
      { id: 'clk', type: 'clock', label: 'CLK', x: 0, y: 100, rotation: 0, props: { frequency: 100, vdd: 5 } },
      { id: 'inJ', type: 'logic_in', label: 'J', x: 0, y: 80, rotation: 0, props: { state: true, vdd: 5 } },
      { id: 'inK', type: 'logic_in', label: 'K', x: 0, y: 120, rotation: 0, props: { state: true, vdd: 5 } },
      { id: 'jk1', type: 'jkff', label: 'JK1', x: 120, y: 100, rotation: 0, props: { vdd: 5 } },
    ];
    // jk1: j=(80,80), clk=(80,100), k=(80,120)
    const jkWires: WireSegment[] = [
      { id: 'w_j', points: [{ x: 40, y: 80 }, { x: 80, y: 80 }] },
      { id: 'w_c', points: [{ x: 40, y: 100 }, { x: 80, y: 100 }] },
      { id: 'w_k', points: [{ x: 40, y: 120 }, { x: 80, y: 120 }] },
    ];
    const jkNet = compileNetlist(jkComps, jkWires);
    const jkDig = new DigitalEngine();
    const jkMna = new MnaSolver();
    let vJk: Float64Array = new Float64Array(jkNet.nodeCount);
    const jkHist: number[] = [];
    for (let k = 0; k < 25; k++) {
      const t0 = k * 0.001;
      const t1 = (k + 1) * 0.001;
      const d = jkDig.step(jkComps, jkNet, vJk, t0, t1);
      const m = jkMna.step(jkComps, jkNet, t1, 0.001, d.drivers);
      vJk = m.nodeVoltages;
      jkHist.push(vJk[jkNet.pinToNode['jk1:q']!]! > 2.5 ? 1 : 0);
    }
    const jkTransitions = jkHist.reduce((a, v, i) => (i > 0 && v !== jkHist[i - 1] ? a + 1 : a), 0);
    expect(jkTransitions).toBeGreaterThanOrEqual(2);

    // 2. 4-bit synchronous counter driven by manual clock + reset + enable
    const cntComps: PlacedComponent[] = [
      { id: 'clk', type: 'logic_in', label: 'CLK', x: 0, y: 60, rotation: 0, props: { state: false, vdd: 5 } },
      { id: 'en', type: 'logic_in', label: 'EN', x: 0, y: 100, rotation: 0, props: { state: true, vdd: 5 } },
      { id: 'rst', type: 'logic_in', label: 'RST', x: 0, y: 140, rotation: 0, props: { state: false, vdd: 5 } },
      { id: 'cnt', type: 'counter4', label: 'CNT1', x: 120, y: 100, rotation: 0, props: { vdd: 5 } },
    ];
    // cnt: clk=(80,60), en=(80,100), rst=(80,140)
    const cntWires: WireSegment[] = [
      { id: 'c1', points: [{ x: 40, y: 60 }, { x: 80, y: 60 }] },
      { id: 'c2', points: [{ x: 40, y: 100 }, { x: 80, y: 100 }] },
      { id: 'c3', points: [{ x: 40, y: 140 }, { x: 80, y: 140 }] },
    ];
    const cntNet = compileNetlist(cntComps, cntWires);
    const cntDig = new DigitalEngine();
    const cntMna = new MnaSolver();
    let vCnt: Float64Array = new Float64Array(cntNet.nodeCount);
    let t = 0;
    const stepCnt = () => {
      const d = cntDig.step(cntComps, cntNet, vCnt, t, t + 0.001);
      const m = cntMna.step(cntComps, cntNet, t + 0.001, 0.001, d.drivers);
      vCnt = m.nodeVoltages;
      t += 0.001;
      return d.logicByComp['cnt']!;
    };

    stepCnt();
    for (let pulse = 0; pulse < 15; pulse++) {
      cntComps[0]!.props.state = true;
      stepCnt();
      cntComps[0]!.props.state = false;
      stepCnt();
    }
    const at15 = stepCnt();
    expect(`${at15.q3}${at15.q2}${at15.q1}${at15.q0}`).toBe('1111');
    expect(at15.rco).toBe('1');

    // Pulse async reset
    cntComps[2]!.props.state = true;
    const afterRst = stepCnt();
    expect(`${afterRst.q3}${afterRst.q2}${afterRst.q1}${afterRst.q0}`).toBe('0000');

    // 3. 4:1 Multiplexer selection (D0=0, D1=1, D2=0, D3=1)
    // mux4 at (160, 100): d0=(120,60), d1=(120,80), d2=(120,100), d3=(120,120), s0=(140,160), s1=(180,160)
    const muxComps: PlacedComponent[] = [
      { id: 'd0', type: 'logic_in', label: 'D0', x: 0, y: 60, rotation: 0, props: { state: false, vdd: 5 } },
      { id: 'd1', type: 'logic_in', label: 'D1', x: 0, y: 80, rotation: 0, props: { state: true, vdd: 5 } },
      { id: 'd2', type: 'logic_in', label: 'D2', x: 0, y: 100, rotation: 0, props: { state: false, vdd: 5 } },
      { id: 'd3', type: 'logic_in', label: 'D3', x: 0, y: 120, rotation: 0, props: { state: true, vdd: 5 } },
      { id: 's0', type: 'logic_in', label: 'S0', x: 140, y: 200, rotation: 270, props: { state: false, vdd: 5 } },
      { id: 's1', type: 'logic_in', label: 'S1', x: 180, y: 200, rotation: 270, props: { state: false, vdd: 5 } },
      { id: 'mux', type: 'mux4', label: 'MUX1', x: 160, y: 100, rotation: 0, props: { vdd: 5 } },
    ];
    const muxWires: WireSegment[] = [
      { id: 'm0', points: [{ x: 40, y: 60 }, { x: 120, y: 60 }] },
      { id: 'm1', points: [{ x: 40, y: 80 }, { x: 120, y: 80 }] },
      { id: 'm2', points: [{ x: 40, y: 100 }, { x: 120, y: 100 }] },
      { id: 'm3', points: [{ x: 40, y: 120 }, { x: 120, y: 120 }] },
    ];
    const muxNet = compileNetlist(muxComps, muxWires);
    const muxDig = new DigitalEngine();
    const muxMna = new MnaSolver();
    let vMux: Float64Array = new Float64Array(muxNet.nodeCount);
    const expectedMux = ['0', '1', '0', '1'];
    let tm = 0;
    for (let sel = 0; sel < 4; sel++) {
      muxComps[4]!.props.state = (sel & 1) !== 0;
      muxComps[5]!.props.state = (sel & 2) !== 0;
      let outVal = 'X';
      for (let k = 0; k < 2; k++) {
        const d = muxDig.step(muxComps, muxNet, vMux, tm, tm + 0.001);
        const m = muxMna.step(muxComps, muxNet, tm + 0.001, 0.001, d.drivers);
        vMux = m.nodeVoltages;
        tm += 0.001;
        outVal = d.logicByComp['mux']!.y!;
      }
      expect(outVal).toBe(expectedMux[sel]);
    }
  });

  it('decodes HD44780 4-bit nibble protocol into 16x2 LCD DDRAM lines', () => {
    // lcd_16x2 at (200, 100): vss=(100,160), vdd=(120,160), rs=(160,160), e=(180,160), d4..d7=(220..280,160)
    const lcdComps: PlacedComponent[] = [
      { id: 'gnd', type: 'ground', label: 'GND', x: 100, y: 200, rotation: 0, props: {} }, // pin (100, 180)
      { id: 'vdd', type: 'dc_source', label: 'VDD', x: 120, y: 200, rotation: 0, props: { voltage: 5 } }, // pos=(120,160), neg=(120,240)
      { id: 'rs', type: 'logic_in', label: 'RS', x: 160, y: 200, rotation: 270, props: { state: false, vdd: 5 } },
      { id: 'e', type: 'logic_in', label: 'E', x: 180, y: 200, rotation: 270, props: { state: false, vdd: 5 } },
      { id: 'd4', type: 'logic_in', label: 'D4', x: 220, y: 200, rotation: 270, props: { state: false, vdd: 5 } },
      { id: 'd5', type: 'logic_in', label: 'D5', x: 240, y: 200, rotation: 270, props: { state: false, vdd: 5 } },
      { id: 'd6', type: 'logic_in', label: 'D6', x: 260, y: 200, rotation: 270, props: { state: false, vdd: 5 } },
      { id: 'd7', type: 'logic_in', label: 'D7', x: 280, y: 200, rotation: 270, props: { state: false, vdd: 5 } },
      { id: 'lcd1', type: 'lcd_16x2', label: 'LCD1', x: 200, y: 100, rotation: 0, props: { backlight: 'cyan' } },
    ];
    const lcdWires: WireSegment[] = [
      { id: 'lw1', points: [{ x: 100, y: 160 }, { x: 100, y: 180 }, { x: 100, y: 240 }, { x: 120, y: 240 }] },
    ];
    const lcdNet = compileNetlist(lcdComps, lcdWires);
    const lcdDig = new DigitalEngine();
    const lcdMna = new MnaSolver();
    let vLcd: Float64Array = new Float64Array(lcdNet.nodeCount);
    let t = 0;

    const tick = () => {
      const d = lcdDig.step(lcdComps, lcdNet, vLcd, t, t + 0.001);
      const m = lcdMna.step(lcdComps, lcdNet, t + 0.001, 0.001, d.drivers);
      vLcd = m.nodeVoltages;
      t += 0.001;
      return d.lcdLinesByComp['lcd1'];
    };

    const sendNibble = (nib: number, rsHigh: boolean) => {
      lcdComps[2]!.props.state = rsHigh;
      lcdComps[4]!.props.state = (nib & 1) !== 0;
      lcdComps[5]!.props.state = (nib & 2) !== 0;
      lcdComps[6]!.props.state = (nib & 4) !== 0;
      lcdComps[7]!.props.state = (nib & 8) !== 0;
      lcdComps[3]!.props.state = true;
      tick();
      lcdComps[3]!.props.state = false; // Falling edge latches nibble
      return tick();
    };

    const sendByte = (byte: number, rsHigh: boolean) => {
      sendNibble((byte >> 4) & 0x0f, rsHigh);
      return sendNibble(byte & 0x0f, rsHigh);
    };

    tick(); // Initial power-up (VDD = 5V)
    sendByte(0x48, true); // 'H'
    sendByte(0x69, true); // 'i'
    sendByte(0xc0, false); // Row 2 col 0
    const lines = sendByte(0x21, true)!; // '!'
    expect(lines[0].startsWith('Hi')).toBe(true);
    expect(lines[1].startsWith('!')).toBe(true);
  });
});
