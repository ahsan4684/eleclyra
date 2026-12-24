import { describe, expect, it } from 'vitest';
import { compileNetlist } from '../../src/engine/netlist.ts';
import { MnaSolver } from '../../src/engine/mna/mnaSolver.ts';
import { exportKicadNetlist } from '../../src/interchange/kicadExport.ts';
import type { ImportResult } from '../../src/interchange/layout.ts';
import { importSpiceNetlist } from '../../src/interchange/spiceImport.ts';
import { importWokwiDiagram } from '../../src/interchange/wokwiImport.ts';

/** Runs the imported circuit and returns a lookup of pin voltages ("R1:b"). */
function simulate(result: ImportResult, time = 0, dt = 0) {
  const { components, wires } = result.document;
  const netlist = compileNetlist(components, wires);
  const solver = new MnaSolver();
  let res = solver.step(components, netlist, 0, 0);
  for (let t = dt; dt > 0 && t <= time + dt / 2; t += dt) res = solver.step(components, netlist, t, dt);
  expect(res.converged).toBe(true);
  return (pin: string) => res.nodeVoltages[netlist.pinToNode[pin]!]!;
}

const skipped = (r: ImportResult) => r.issues.filter((i) => i.severity === 'skipped');

describe('SPICE import', () => {
  it('solves a divider and a current source', () => {
    const r = importSpiceNetlist('Divider test\nV1 in 0 DC 10\nR1 in out 1k\nR2 out 0 3k\nI1 0 x 2m\nR3 x 0 1k\n.op\n.end');
    expect(r.document.name).toBe('Divider test');
    expect(r.partCount).toBe(5);
    expect(skipped(r)).toEqual([]);
    const v = simulate(r);
    expect(v('R2:a')).toBeCloseTo(7.5, 3);
    expect(v('R3:a')).toBeCloseTo(2, 3);
    expect(r.document.probes[1]!.targetKey).not.toBeNull();
  });

  it('keeps a first line that is an element, and charges an RC like the formula', () => {
    const r = importSpiceNetlist('V1 in 0 5\nR1 in out 1k\nC1 out 0 100u');
    expect(r.partCount).toBe(3);
    const v = simulate(r, 0.1, 0.0005);
    expect(Math.abs(v('C1:a') - 5 * (1 - Math.exp(-1)))).toBeLessThan(0.02);
  });

  it('flattens subcircuits and reads models', () => {
    const r = importSpiceNetlist(`sub test
.subckt half a b
R1 a b 1k
R2 b 0 1k
.ends
V1 in 0 8
X1 in mid half
X2 mid out half
.model QN NPN(BF=200)
Vcc vcc 0 5
Rb vcc base 430k
Q1 col base 0 QN
Rc vcc col 1k`);
    expect(skipped(r)).toEqual([]);
    const v = simulate(r);
    // 8 V -> 1k -> mid; mid has 1k to ground parallel to 2k (1k + 1k): 8 * (2/3) / (1 + 2/3)
    expect(v('X1.R2:a')).toBeCloseTo(3.2, 3);
    expect(v('X2.R2:a')).toBeCloseTo(1.6, 3);
    // Ib = (5 - ~0.7) / 430k = 10 uA, Ic = 200 Ib = 2 mA
    expect(v('Rc:b')).toBeGreaterThan(2.5);
    expect(v('Rc:b')).toBeLessThan(3.4);
  });

  it('biases a level 1 MOSFET and a diode', () => {
    const r = importSpiceNetlist(`fet
.model NM NMOS(VTO=2 KP=1m)
Vdd d 0 10
Vg g 0 4
Rd d out 1k
M1 out g 0 0 NM W=100u L=100u
.model DM D(IS=1e-14)
R9 d a 430
D1 a 0 DM`);
    const v = simulate(r);
    // saturation: 0.5 * 1m * 2^2 = 2 mA (channel length modulation adds up to 16 %)
    expect(v('Rd:b')).toBeGreaterThan(7.6);
    expect(v('Rd:b')).toBeLessThan(8.05);
    expect(Math.abs(v('D1:a') - 0.73)).toBeLessThan(0.05);
  });

  it('turns waveforms into a function generator', () => {
    const r = importSpiceNetlist('V1 a 0 SIN(1 2 50)\nV2 b 0 PULSE(0 5 0 1n 1n 2m 8m)\nR1 a 0 1k\nR2 b 0 1k');
    const [sine, pulse] = ['V1', 'V2'].map((l) => r.document.components.find((c) => c.label === l)!);
    expect(sine!.props).toMatchObject({ waveform: 'sine', offset: 1, amplitude: 2, frequency: 50 });
    expect(pulse!.props).toMatchObject({ waveform: 'pulse', offset: 0, amplitude: 5, frequency: 125 });
    expect(Number(pulse!.props.duty)).toBeCloseTo(0.25, 4);
    const v = simulate(r, 0.005, 0.0001);
    expect(v('R1:a')).toBeCloseTo(3, 1);
    expect(v('R2:a')).toBeCloseTo(0, 3);
  });

  it('reports what it leaves out and never follows includes', () => {
    const r = importSpiceNetlist(
      'x\n.include /etc/passwd\n.control\nshell rm -rf /\n.endc\nV1 a 0 1\nR1 a 0 {rval}\nK1 L1 L2 0.9\nX1 a b nothing\n__proto__ a 0 1\nR2 a 0 1k',
    );
    expect(r.partCount).toBe(2);
    expect(skipped(r).map((i) => i.line)).toEqual([2, 3, 7, 8, 9, 10]);
  });

  it('refuses oversized and self-referencing input', () => {
    expect(() => importSpiceNetlist('R1 a 0 1\n'.repeat(6000))).toThrow(/Too many lines/);
    expect(() => importSpiceNetlist('* \n' + 'x'.repeat(300 * 1024))).toThrow(/too large/);
    const loop = importSpiceNetlist('t\n.subckt s a\nX1 a s\n.ends\nX1 n s');
    expect(loop.partCount).toBe(0);
    expect(skipped(loop)[0]!.message).toMatch(/call themselves/);
  });

  it('wires a larger ladder without joining nets', () => {
    const lines = ['V1 n0 0 10'];
    for (let i = 0; i < 40; i++) lines.push(`R${i + 1} n${i} n${i + 1} 100`, `C${i + 1} n${i + 1} 0 1n`);
    expect(importSpiceNetlist(lines.join('\n')).partCount).toBe(81);
  });
});

const DIAGRAM = {
  version: 1,
  parts: [
    { type: 'wokwi-arduino-uno', id: 'uno', attrs: {} },
    { type: 'wokwi-led', id: 'led1', attrs: { color: 'green' } },
    { type: 'wokwi-resistor', id: 'r1', attrs: { value: '330' } },
    { type: 'wokwi-pushbutton', id: 'btn1' },
    { type: 'wokwi-lcd1602', id: 'lcd' },
    { type: 'wokwi-hc-sr04', id: 'sonar' },
    { type: 'wokwi-unicorn', id: 'u' },
  ],
  connections: [
    ['uno:13', 'r1:1', 'green', []],
    ['r1:2', 'led1:A', 'green', []],
    ['led1:C', 'uno:GND.1', 'black', []],
    ['btn1:1.l', 'uno:2', 'blue', []],
    ['btn1:2.r', 'uno:GND.2', 'black', []],
    ['lcd:RS', 'uno:12', 'blue', []],
    ['lcd:E', 'uno:11', 'blue', []],
    ['lcd:VSS', 'uno:GND.1', 'black', []],
    ['lcd:VDD', 'uno:5V', 'red', []],
    ['sonar:TRIG', 'uno:A0', 'red', []],
    ['uno:1', '$serialMonitor:RX', '', []],
  ],
};

describe('Wokwi import', () => {
  it('maps common parts and wires them', () => {
    const r = importWokwiDiagram(JSON.stringify(DIAGRAM));
    expect(r.partCount).toBe(6);
    expect(skipped(r)).toHaveLength(1);
    const net = compileNetlist(r.document.components, r.document.wires);
    expect(net.pinToNode['uno:d13']).toBe(net.pinToNode['r1:a']);
    expect(net.pinToNode['r1:b']).toBe(net.pinToNode['led1:a']);
    expect(net.pinToNode['led1:k']).toBe(0);
    expect(net.pinToNode['btn1:a']).toBe(net.pinToNode['uno:d2']);
    expect(net.pinToNode['lcd:rs']).toBe(net.pinToNode['uno:d12']);
    expect(net.pinToNode['lcd:e']).not.toBe(net.pinToNode['lcd:rs']);
    expect(net.pinToNode['sonar:trig']).toBe(net.pinToNode['uno:a0']);
  });

  it('rejects other JSON and prototype keys', () => {
    expect(() => importWokwiDiagram('{"components":[]}')).toThrow(/diagram\.json/);
    expect(() => importWokwiDiagram('{"parts":[],"connections":[],"__proto__":{}}')).toThrow(/forbidden/);
  });
});

describe('KiCad export', () => {
  it('lists parts and shared nets', () => {
    const r = importSpiceNetlist('V1 in 0 5\nR1 in out 4.7k\nD1 out 0 DX');
    const { text, skipped: left } = exportKicadNetlist(r.document);
    expect(left).toEqual([]);
    expect(text).toContain('(comp (ref "R1")\n      (value "4.7k")');
    expect(text).toContain('(name "GND")');
    expect(text).toMatch(/\(node \(ref "D1"\) \(pin "1"\) \(pinfunction "K"\)\)/);
    let depth = 0;
    for (const ch of text.replace(/"(\\.|[^"\\])*"/g, '""')) depth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
    expect(depth).toBe(0);
  });
});
