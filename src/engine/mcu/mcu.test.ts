import { describe, expect, it } from 'vitest';
import { MnaSolver } from '../mna/mnaSolver.ts';
import { compileNetlist } from '../netlist.ts';
import type { PlacedComponent, WireSegment } from '../types.ts';
import { assembleRv32im } from './assembler.ts';
import { compileArduinoCToRv32 } from './compiler.ts';
import { McuInstance } from './mcuInstance.ts';

describe('WASM RISC-V RV32IM MCU Core & Compiler', () => {
  it('assembles and executes bare-metal RV32IM assembly inside WebAssembly', () => {
    const asm = `
      li t0, 10
      li t1, 32
      add a0, t0, t1
      mul a1, t0, t1
      ebreak
    `;
    const mcu = new McuInstance(1_000_000);
    const ok = mcu.compileAndLoad(asm, 'asm', 1_000_000);
    expect(ok).toBe(true);

    mcu.step(0.001);
    const tel = mcu.getTelemetry();
    expect(mcu.readHalted()).toBe(1);
    expect(tel.registers[10]).toBe(42); // a0 = x10 = 10 + 32
    expect(tel.registers[11]).toBe(320); // a1 = x11 = 10 * 32
    expect(tel.cycles).toBeGreaterThanOrEqual(4);
  });

  it('compiles Arduino-C firmware to RV32IM, prints via UART MMIO, and drives a real LED in MNA', () => {
    const firmware = `
      #define LED_PIN 13
      int counter = 0;

      void setup() {
        pinMode(LED_PIN, OUTPUT);
        digitalWrite(LED_PIN, HIGH);
        Serial.println("BOOT OK");
      }

      void loop() {
        counter += 1;
        if (counter == 1) {
          Serial.print("CNT=");
          Serial.println(counter);
        }
        delay(5);
        digitalWrite(LED_PIN, LOW);
        delay(5);
        digitalWrite(LED_PIN, HIGH);
      }
    `;
    const compRes = compileArduinoCToRv32(firmware);
    expect(compRes.ok).toBe(true);
    const asmRes = assembleRv32im(compRes.assembly);
    expect(asmRes.ok).toBe(true);

    // Wire MCU D13 -> R(220) -> Red LED -> GND
    // mcu_rv32 at (0, 120): d13=(80, 200), gnd=(-80, 40)
    const components: PlacedComponent[] = [
      { id: 'mcu', type: 'mcu_rv32', label: 'U1', x: 0, y: 120, rotation: 0, props: { code: firmware, mode: 'c', clockHz: 1_000_000 } },
      { id: 'r1', type: 'resistor', label: 'R1', x: 160, y: 200, rotation: 0, props: { resistance: 220 } }, // a=(120,200), b=(200,200)
      { id: 'led1', type: 'led', label: 'D1', x: 240, y: 240, rotation: 90, props: { color: 'red', maxCurrentMa: 35 } }, // a=(240,200), k=(240,280)
      { id: 'gnd', type: 'ground', label: 'GND', x: 240, y: 300, rotation: 0, props: {} }, // gnd=(240,280)
    ];
    const wires: WireSegment[] = [
      { id: 'w1', points: [{ x: 80, y: 200 }, { x: 120, y: 200 }] },
      { id: 'w2', points: [{ x: 200, y: 200 }, { x: 240, y: 200 }] },
    ];

    const netlist = compileNetlist(components, wires);
    const mcu = new McuInstance(1_000_000);
    expect(mcu.compileAndLoad(firmware, 'c', 1_000_000)).toBe(true);

    const mna = new MnaSolver();
    let nodeV: Float64Array = new Float64Array(netlist.nodeCount);

    // Step 1ms: setup() finishes, UART outputs BOOT OK + CNT=1, LED is ON (~13mA)
    for (let k = 0; k < 10; k++) {
      mcu.syncInputsFromMna(components[0]!, netlist, nodeV);
      mcu.step(0.0001);
      const drivers = mcu.getMnaDrivers(components[0]!, netlist);
      const res = mna.step(components, netlist, (k + 1) * 0.0001, 0.0001, drivers);
      nodeV = res.nodeVoltages;
      if (k === 9) {
        expect(res.pinCurrentsByComp['led1']![0]!).toBeGreaterThan(0.01);
        expect(res.ledBrightnessByComp['led1']!).toBeGreaterThan(0.5);
      }
    }

    const tel = mcu.getTelemetry();
    expect(tel.uartOutput).toContain('BOOT OK');
    expect(tel.uartOutput).toContain('CNT=1');

    // Step another 6ms into delay(5) LOW phase -> LED turns OFF!
    let ledOffCurrent = 1;
    for (let k = 10; k < 70; k++) {
      mcu.syncInputsFromMna(components[0]!, netlist, nodeV);
      mcu.step(0.0001);
      const drivers = mcu.getMnaDrivers(components[0]!, netlist);
      const res = mna.step(components, netlist, (k + 1) * 0.0001, 0.0001, drivers);
      nodeV = res.nodeVoltages;
      if (k === 69) ledOffCurrent = res.pinCurrentsByComp['led1']![0]!;
    }
    expect(ledOffCurrent).toBeLessThan(1e-5);
  });

  it('reads analog voltage via analogRead(A0) and adjusts hardware PWM duty cycle in WASM', () => {
    const firmware = `
      void setup() {
        pinMode(9, OUTPUT);
      }
      void loop() {
        int raw = analogRead(A0);
        int duty = raw / 4;
        analogWrite(9, duty);
        delayMicroseconds(100);
      }
    `;
    const components: PlacedComponent[] = [
      { id: 'mcu', type: 'mcu_rv32', label: 'U1', x: 0, y: 120, rotation: 0, props: { code: firmware, mode: 'c', clockHz: 1_000_000 } },
      { id: 'v_pot', type: 'dc_source', label: 'VPOT', x: -160, y: 120, rotation: 0, props: { voltage: 2.5 } }, // pos=(-160,80), neg=(-160,160)
      { id: 'gnd', type: 'ground', label: 'GND', x: -160, y: 180, rotation: 0, props: {} },
    ];
    // mcu.a0 = (-80, 80)
    const wires: WireSegment[] = [
      { id: 'w1', points: [{ x: -160, y: 80 }, { x: -80, y: 80 }] },
    ];
    const netlist = compileNetlist(components, wires);
    const mcu = new McuInstance(1_000_000);
    expect(mcu.compileAndLoad(firmware, 'c', 1_000_000)).toBe(true);

    const mna = new MnaSolver();
    let nodeV: Float64Array = new Float64Array(netlist.nodeCount);
    let highCount = 0;
    const steps = 40; // 4ms (~4 PWM periods at 976 Hz)
    for (let k = 0; k < steps; k++) {
      mcu.syncInputsFromMna(components[0]!, netlist, nodeV);
      mcu.step(0.0001);
      const drivers = mcu.getMnaDrivers(components[0]!, netlist);
      const res = mna.step(components, netlist, (k + 1) * 0.0001, 0.0001, drivers);
      nodeV = res.nodeVoltages;
      if (nodeV[netlist.pinToNode['mcu:d9']!]! > 2.5) highCount++;
    }

    const tel = mcu.getTelemetry();
    // 2.5V / 5.0V -> ADC ~ 512 -> duty ~ 128 (~50% PWM duty cycle!)
    expect(tel.adcValues[0]).toBeGreaterThan(500);
    expect(tel.adcValues[0]).toBeLessThan(525);
    expect(tel.pwmDuty[9]).toBeGreaterThan(120);
    expect(tel.pwmDuty[9]).toBeLessThan(135);
    expect(highCount).toBeGreaterThan(12);
    expect(highCount).toBeLessThan(28);
  });
});
