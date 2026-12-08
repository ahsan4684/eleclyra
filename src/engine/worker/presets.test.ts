import { describe, expect, it } from 'vitest';
import { autoDetectChannelMapping, decodeAllProtocols } from '../analyzer/protocolDecoder.ts';
import { exportLogicCaptureToVcd } from '../analyzer/vcd.ts';
import { PRESET_CIRCUITS } from '../presets.ts';
import type { LogicSampleEvent } from '../types.ts';
import { SimulationKernel } from './simKernel.ts';

describe('SimulationKernel Integration across all Built-in Presets', () => {
  it('Preset 1 (MCU Blink & Hardware PWM) compiles WASM C firmware, outputs UART, lights LEDs, and filters PWM', () => {
    const preset = PRESET_CIRCUITS[0]!;
    const kernel = new SimulationKernel(structuredClone(preset.document));
    const snap = kernel.advance(0.015, 250, 2000); // 15ms sim time

    expect(snap.converged).toBe(true);
    expect(snap.mcuStates['mcu1']?.compiled).toBe(true);
    expect(snap.mcuStates['mcu1']?.uartOutput).toContain('EleclyraUno RV32 Online');
    expect(snap.componentTelemetry['led_blink']?.brightness).toBeGreaterThan(0.4);
    expect(snap.componentTelemetry['led_blink']?.overloaded).toBe(false);
    // RC filtered node c_filt:a should charge smoothly above 1V from 220/255 (~86%) PWM!
    const cNode = snap.netlist.pinToNode['c_filt:a']!;
    expect(snap.nodeVoltages[cNode]!).toBeGreaterThan(1.5);
    expect(snap.probeFrames.length).toBeGreaterThan(10);
  });

  it('Preset 2 (Verilog FPGA 7-Seg Counter) counts on 2Hz clock edges and drives real 7-seg LED currents', () => {
    const preset = PRESET_CIRCUITS[1]!;
    const kernel = new SimulationKernel(structuredClone(preset.document));
    // Advance 600ms (past first rising clock edge at 250ms -> count = 1 -> seg = B, C)
    let snap = kernel.advance(0.2, 2000, 2000);
    snap = kernel.advance(0.2, 2000, 2000);
    snap = kernel.advance(0.2, 2000, 2000);

    expect(snap.converged).toBe(true);
    expect(snap.fpgaStates['fpga1']?.compiled).toBe(true);
    expect(snap.fpgaStates['fpga1']?.regValues['count']).toBeGreaterThanOrEqual(1);
    const segCurrents = snap.componentTelemetry['seg1']?.pinCurrents ?? [];
    // Segments B (idx 1) and C (idx 2) should conduct > 1mA
    expect(segCurrents[1]!).toBeGreaterThan(0.001);
    expect(segCurrents[2]!).toBeGreaterThan(0.001);
  });

  it('Preset 3 (Mixed-Signal ADC -> PWM -> MOSFET) responds to Potentiometer wiper changes', () => {
    const preset = PRESET_CIRCUITS[2]!;
    const doc = structuredClone(preset.document);
    const kernel = new SimulationKernel(doc);
    let snap = kernel.advance(0.01, 200, 2000);

    expect(snap.converged).toBe(true);
    expect(snap.mcuStates['mcu1']?.adcValues[0]).toBeGreaterThan(600); // 0.65 * 1023 ~ 665
    expect(snap.mcuStates['mcu1']?.pwmDuty[9]).toBeGreaterThan(150);

    // Move potentiometer down to 0.1 -> ADC drops -> PWM duty drops
    const pot = doc.components.find((c) => c.id === 'pot1')!;
    pot.props.wiper = 0.1;
    kernel.loadDocument(doc, false);
    snap = kernel.advance(0.025, 400, 2000);
    expect(snap.mcuStates['mcu1']?.adcValues[0]).toBeLessThan(150);
    expect(snap.mcuStates['mcu1']?.pwmDuty[9]).toBeLessThan(40);
  });

  it('Preset 4 (AC Rectifier & RC Filter) rectifies positive peaks and holds DC capacitor voltage', () => {
    const preset = PRESET_CIRCUITS[3]!;
    const kernel = new SimulationKernel(structuredClone(preset.document));
    const snap = kernel.advance(0.015, 300, 2000); // ~1.8 cycles at 120Hz

    expect(snap.converged).toBe(true);
    const vOut = snap.nodeVoltages[snap.netlist.pinToNode['d1:k']!]!;
    expect(vOut).toBeGreaterThan(3.5);
    expect(vOut).toBeLessThan(5.6);
  });

  it('Preset 5 (BJT Astable Multivibrator) self-oscillates and toggles LEDs via MNA physics', () => {
    const preset = PRESET_CIRCUITS[4]!;
    const kernel = new SimulationKernel(structuredClone(preset.document));
    const q1Samples: number[] = [];
    let allConverged = true;

    for (let k = 0; k < 40; k++) {
      const snap = kernel.advance(0.02, 200, 2000); // 40 * 20ms = 800ms
      if (!snap.converged) allConverged = false;
      q1Samples.push(snap.nodeVoltages[snap.netlist.pinToNode['q1:c']!]!);
    }

    expect(allConverged).toBe(true);
    const minV = Math.min(...q1Samples);
    const maxV = Math.max(...q1Samples);
    // Real oscillation: collector swings between saturation (<1.5V) and cutoff (>3.5V)
    expect(maxV - minV).toBeGreaterThan(2.0);
  });

  it('Preset 6 (Protocol Bus Lab) transmits real UART, open-drain I2C, and SPI pins through MNA and decodes them', () => {
    const preset = PRESET_CIRCUITS[5]!;
    const kernel = new SimulationKernel(structuredClone(preset.document));
    const samples: LogicSampleEvent[] = [];
    let channels = kernel.getSnapshot().logicChannels;

    // 45ms sim time at 50us sub-steps = 900 sub-steps across multiple chunks
    let converged = true;
    for (let k = 0; k < 5; k++) {
      const snap = kernel.advance(0.009, 250, 2000);
      if (!snap.converged) converged = false;
      channels = snap.logicChannels;
      samples.push(...snap.logicSamples);
    }

    expect(converged).toBe(true);
    expect(kernel.getSnapshot().mcuStates['mcu1']?.compiled).toBe(true);
    expect(samples.length).toBeGreaterThan(40);

    const mapping = autoDetectChannelMapping(channels, samples);
    const decoded = decodeAllProtocols(channels, samples, mapping);

    const uartPkts = decoded.filter((p) => p.protocol === 'UART');
    const i2cPkts = decoded.filter((p) => p.protocol === 'I2C');
    const spiPkts = decoded.filter((p) => p.protocol === 'SPI');

    expect(uartPkts.some((p) => p.bytes?.[0] === 0x4f)).toBe(true); // 'O'
    expect(uartPkts.some((p) => p.bytes?.[0] === 0x4b)).toBe(true); // 'K'
    expect(i2cPkts.length).toBeGreaterThanOrEqual(1);
    expect(i2cPkts[0]!.summary).toContain('0x3C W · ACK');
    expect(spiPkts.length).toBeGreaterThanOrEqual(1);
    expect(spiPkts[0]!.summary).toContain('0x9F');
    expect(spiPkts[0]!.summary).toContain('0x55');

    const vcd = exportLogicCaptureToVcd(channels, samples, preset.document.name);
    expect(vcd).toContain('$var wire 1');
    expect(vcd).toContain('$enddefinitions $end');
  });

  it('Preset 7 (AVR Blink & PWM Motor) executes ATmega328P machine code and drives D9/D13 through MNA', () => {
    const preset = PRESET_CIRCUITS[6]!;
    expect(preset.id).toBe('avr-led-pwm-demo');
    const kernel = new SimulationKernel(structuredClone(preset.document));
    const d9Samples: number[] = [];
    const d13Samples: number[] = [];
    const envSamples: number[] = [];
    let allConverged = true;

    for (let k = 0; k < 20; k++) {
      const snap = kernel.advance(0.0005, 160, 2000); // 10 ms total at 16 MHz AVR clock
      if (!snap.converged) allConverged = false;
      d9Samples.push(snap.nodeVoltages[snap.netlist.pinToNode['mcu1:d9']!]!);
      d13Samples.push(snap.nodeVoltages[snap.netlist.pinToNode['mcu1:d13']!]!);
      envSamples.push(snap.nodeVoltages[snap.netlist.pinToNode['c_rc:a']!]!);
      for (const f of snap.probeFrames) {
        if (!Number.isNaN(f.voltages[0]!)) d13Samples.push(f.voltages[0]!);
        if (!Number.isNaN(f.voltages[1]!)) d9Samples.push(f.voltages[1]!);
      }
    }

    const snapFinal = kernel.getSnapshot();
    expect(allConverged).toBe(true);
    expect(snapFinal.netlist.diagnostics.some((d) => d.severity === 'error')).toBe(false);
    expect(snapFinal.mcuStates['mcu1']?.compiled).toBe(true);
    expect(snapFinal.mcuStates['mcu1']?.uartOutput).toContain('ATmega328P PWM');
    expect(Math.max(...d9Samples) - Math.min(...d9Samples)).toBeGreaterThan(2.5);
    expect(Math.max(...d13Samples) - Math.min(...d13Samples)).toBeGreaterThan(2.5);
    expect(Math.max(...envSamples)).toBeGreaterThan(0.5);
  });

  it('Preset 8 (MCU-to-FPGA SPI & Analyzer) exchanges SPI bytes and decodes live SPI packets', () => {
    const preset = PRESET_CIRCUITS[7]!;
    expect(preset.id).toBe('mcu-fpga-spi-demo');
    const kernel = new SimulationKernel(structuredClone(preset.document));
    const samples: LogicSampleEvent[] = [];
    let channels = kernel.getSnapshot().logicChannels;
    let converged = true;

    for (let k = 0; k < 16; k++) {
      const snap = kernel.advance(0.0005, 240, 2000); // 8 ms sim
      if (!snap.converged) converged = false;
      channels = snap.logicChannels;
      samples.push(...snap.logicSamples);
    }

    const finalSnap = kernel.getSnapshot();
    expect(converged).toBe(true);
    expect(finalSnap.netlist.diagnostics.some((d) => d.severity === 'error')).toBe(false);
    expect(finalSnap.mcuStates['mcu1']?.uartOutput).toContain('SPI TX=55 RX=165');

    const mapping = autoDetectChannelMapping(channels, samples);
    const decoded = decodeAllProtocols(channels, samples, mapping);
    const spiPkts = decoded.filter((p) => p.protocol === 'SPI');
    expect(spiPkts.length).toBeGreaterThanOrEqual(1);
    expect(spiPkts[0]!.summary).toContain('0x37');
    expect(spiPkts[0]!.summary).toContain('0xA5');
  });

  it('Preset 9 (Analog RC & Op-Amp Sine Amp) amplifies sinusoidal waves with zero MNA stall', () => {
    const preset = PRESET_CIRCUITS[8]!;
    expect(preset.id).toBe('opamp-oscillator-demo');
    const kernel = new SimulationKernel(structuredClone(preset.document));
    const inSamples: number[] = [];
    const outSamples: number[] = [];
    let allConverged = true;

    for (let k = 0; k < 25; k++) {
      const snap = kernel.advance(0.001, 120, 2000); // 25 ms (~1.5 cycles @ 60Hz)
      if (!snap.converged) allConverged = false;
      for (const f of snap.probeFrames) {
        if (!Number.isNaN(f.voltages[0]!)) inSamples.push(f.voltages[0]!);
        if (!Number.isNaN(f.voltages[3]!)) outSamples.push(f.voltages[3]!);
      }
    }

    expect(allConverged).toBe(true);
    expect(kernel.getSnapshot().netlist.diagnostics.some((d) => d.severity === 'error')).toBe(false);
    const inVpp = Math.max(...inSamples) - Math.min(...inSamples);
    const outVpp = Math.max(...outSamples) - Math.min(...outSamples);
    expect(inVpp).toBeGreaterThan(3.5);
    expect(outVpp).toBeGreaterThan(6.5);
  });

  it('detects direct short circuits and parallel ideal source conflicts in compileNetlist', async () => {
    const { compileNetlist } = await import('../netlist.ts');
    const net = compileNetlist(
      [
        { id: 'v1', type: 'dc_source', label: 'V1', x: 0, y: 0, rotation: 0, props: { voltage: 5 } },
        { id: 'v2', type: 'dc_source', label: 'V2', x: 100, y: 0, rotation: 0, props: { voltage: 9 } },
      ],
      [
        { id: 'w1', points: [{ x: 0, y: -40 }, { x: 100, y: -40 }] },
        { id: 'w2', points: [{ x: 0, y: 40 }, { x: 100, y: 40 }] },
      ],
    );
    expect(net.diagnostics.some((d) => d.severity === 'error' && d.message.includes('Short-circuit'))).toBe(true);
  });
});
