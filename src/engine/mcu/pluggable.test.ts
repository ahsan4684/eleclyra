import { describe, expect, it } from 'vitest';
import { DEFAULT_FPGA_VERILOG } from '../catalog.ts';
import type { PlacedComponent, WireSegment } from '../types.ts';
import { SimulationKernel } from '../worker/simKernel.ts';
import { createEmptyProbes } from '../presets.ts';
import {
  buildIntelHex,
  encodeBytesToBase64,
  parseElf32,
  parseIntelHex,
} from './firmwareParsers.ts';
import {
  createVirtualMcu,
  getRegisteredMcuArchitectures,
} from './registry.ts';

void DEFAULT_FPGA_VERILOG;

describe('Phase 4 Pluggable MCU Engine (VirtualMCU, avr8js, rp2040js & Registry)', () => {
  it('parses and checksum-validates Intel HEX (.hex) with extended linear addresses', () => {
    const sample = new Uint8Array([0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc]);
    const hex = buildIntelHex(sample, 0x10000000);
    const decoded = parseIntelHex(hex);
    expect(decoded.baseAddress).toBe(0x10000000);
    expect(Array.from(decoded.bytes)).toEqual(Array.from(sample));

    expect(() => parseIntelHex(':020000001234FF\n:00000001FF')).toThrow(/checksum/i);
  });

  it('parses minimal valid 32-bit little-endian ELF32 binaries', () => {
    // 52-byte ELF32 header + 1x 32-byte PHDR + 4-byte payload at file offset 0x54
    const elf = new Uint8Array(88);
    const dv = new DataView(elf.buffer);
    elf.set([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1], 0); // ELF32 little-endian
    dv.setUint16(16, 2, true);        // ET_EXEC
    dv.setUint16(18, 0x53, true);     // EM_AVR
    dv.setUint32(24, 0x0000, true);   // e_entry
    dv.setUint32(28, 52, true);       // e_phoff
    dv.setUint16(42, 32, true);       // e_phentsize
    dv.setUint16(44, 1, true);        // e_phnum

    // Program header PT_LOAD
    dv.setUint32(52, 1, true);        // p_type = PT_LOAD
    dv.setUint32(56, 84, true);       // p_offset = 84
    dv.setUint32(60, 0x0000, true);   // p_vaddr
    dv.setUint32(64, 0x0000, true);   // p_paddr
    dv.setUint32(68, 4, true);        // p_filesz
    dv.setUint32(72, 4, true);        // p_memsz

    elf.set([0x25, 0x9a, 0x2d, 0x9a], 84); // AVR opcodes SBI DDRB,5 ; SBI PORTB,5
    const parsed = parseElf32(elf);
    expect(parsed.baseAddress).toBe(0);
    expect(Array.from(parsed.bytes)).toEqual([0x25, 0x9a, 0x2d, 0x9a]);
  });

  it('exposes active avr8js / rp2040js / rv32im drivers and extensible architecture templates in registry', () => {
    const archs = getRegisteredMcuArchitectures();
    const ids = archs.map((a) => a.id);
    expect(ids).toContain('rv32im');
    expect(ids).toContain('avr_atmega328p');
    expect(ids).toContain('arm_rp2040');
    expect(ids).toContain('stm32f103');
    expect(ids).toContain('esp32');
    expect(ids).toContain('pic16f877a');
    expect(ids).toContain('intel_8051');

    const avr = createVirtualMcu('mcu_avr');
    const pico = createVirtualMcu('mcu_rp2040');
    const rv32 = createVirtualMcu('mcu_rv32');
    expect(avr.defaultVdd).toBe(5.0);
    expect(pico.defaultVdd).toBe(3.3);
    expect(rv32.defaultVdd).toBe(5.0);
  });

  it('runs real avr8js ATmega328P instructions driving an MNA LED on D13, USART0 UART, and ADC', () => {
    // ATmega328P at (180, 220): d13=(260,340), a0=(100,200)
    const comps: PlacedComponent[] = [
      { id: 'avr1', type: 'mcu_avr', label: 'AVR1', x: 180, y: 220, rotation: 0, props: { clockHz: 16_000_000 } },
      { id: 'vpot', type: 'dc_source', label: 'V_A0', x: 40, y: 240, rotation: 0, props: { voltage: 2.5 } }, // pos=(40,200), neg=(40,280)
      { id: 'r1', type: 'resistor', label: 'R1', x: 320, y: 340, rotation: 0, props: { resistance: 220 } }, // a=(280,340), b=(360,340)
      { id: 'led1', type: 'led', label: 'D1', x: 400, y: 380, rotation: 90, props: { color: 'cyan', maxCurrentMa: 35 } }, // a=(400,340), k=(400,420)
      { id: 'gnd1', type: 'ground', label: 'GND', x: 400, y: 440, rotation: 0, props: {} }, // gnd=(400,420)
    ];
    const wires: WireSegment[] = [
      { id: 'w1', points: [{ x: 260, y: 340 }, { x: 280, y: 340 }] },
      { id: 'w2', points: [{ x: 360, y: 340 }, { x: 400, y: 340 }] },
      { id: 'w_a0', points: [{ x: 40, y: 200 }, { x: 100, y: 200 }] },
      { id: 'w_gnd', points: [{ x: 40, y: 280 }, { x: 40, y: 420 }, { x: 400, y: 420 }] },
    ];
    const kernel = new SimulationKernel({
      version: 1,
      name: 'AVR Test',
      components: comps,
      wires,
      probes: createEmptyProbes(),
    });

    const d13Voltages: number[] = [];
    for (let k = 0; k < 6; k++) {
      const snap = kernel.advance(0.0015, 25, 2000); // 1.5ms chunks
      expect(snap.converged).toBe(true);
      d13Voltages.push(snap.nodeVoltages[snap.netlist.pinToNode['avr1:d13']!]!);
    }

    const finalSnap = kernel.getSnapshot();
    const avrState = finalSnap.mcuStates['avr1']!;
    expect(avrState.compiled).toBe(true);
    expect(avrState.arch).toBe('avr_atmega328p');
    expect(avrState.cycles).toBeGreaterThan(100_000);
    expect(avrState.uartOutput).toContain('ATmega328P Ready');
    expect(avrState.adcValues[0]).toBeGreaterThan(450); // ~511 at 2.5V
    // Real SBI/CBI toggling produces both HIGH (>3.5V) and LOW (<1.0V) on D13
    expect(Math.max(...d13Voltages)).toBeGreaterThan(3.5);
    expect(Math.min(...d13Voltages)).toBeLessThan(1.0);
  });

  it('runs real rp2040js ARM Cortex-M0+ Thumb-1 machine code driving 3.3V GPIO & UART0', () => {
    // mcu_rp2040 at (180, 220): gp25=(100,280), gp15=(100,340)
    const comps: PlacedComponent[] = [
      { id: 'pico1', type: 'mcu_rp2040', label: 'PICO1', x: 180, y: 220, rotation: 0, props: { clockHz: 12_000_000 } },
      { id: 'r1', type: 'resistor', label: 'R1', x: 40, y: 280, rotation: 0, props: { resistance: 150 } }, // a=(0,280), b=(80,280)
      { id: 'led1', type: 'led', label: 'LED_PICO', x: -20, y: 320, rotation: 90, props: { color: 'green', maxCurrentMa: 35 } }, // a=(-20,280), k=(-20,360)
      { id: 'gnd1', type: 'ground', label: 'GND', x: -20, y: 380, rotation: 0, props: {} },
    ];
    const wires: WireSegment[] = [
      { id: 'wp1', points: [{ x: 100, y: 280 }, { x: 80, y: 280 }] },
      { id: 'wp2', points: [{ x: 0, y: 280 }, { x: -20, y: 280 }] },
    ];

    const kernel = new SimulationKernel({
      version: 1,
      name: 'RP2040 Test',
      components: comps,
      wires,
      probes: createEmptyProbes(),
    });

    const gp25Samples: number[] = [];
    for (let k = 0; k < 10; k++) {
      const snap = kernel.advance(0.0025, 30, 2000);
      expect(snap.converged).toBe(true);
      gp25Samples.push(snap.nodeVoltages[snap.netlist.pinToNode['pico1:gp25']!]!);
    }

    const finalSnap = kernel.getSnapshot();
    const picoState = finalSnap.mcuStates['pico1']!;
    expect(picoState.compiled).toBe(true);
    expect(picoState.arch).toBe('arm_rp2040');
    expect(picoState.cycles).toBeGreaterThan(50_000);
    expect(picoState.uartOutput).toContain('RP2040 Cortex-M0+ Online');
    expect(Math.max(...gp25Samples)).toBeGreaterThan(2.5);
    expect(Math.min(...gp25Samples)).toBeLessThan(0.5);

    // Also test loading raw .bin firmware payload into VirtualMCU directly
    const picoDirect = createVirtualMcu('mcu_rp2040');
    const customBin = new Uint8Array([0x00, 0x00, 0x04, 0x20, 0x09, 0x00, 0x00, 0x10, 0x70, 0x47]);
    const res = picoDirect.loadBinary(
      { format: 'bin', data: encodeBytesToBase64(customBin), fileName: 'test.bin' },
      12_000_000,
    );
    expect(res.ok).toBe(true);
    expect(picoDirect.getTelemetry().firmwareName).toBe('test.bin');
  });
});
