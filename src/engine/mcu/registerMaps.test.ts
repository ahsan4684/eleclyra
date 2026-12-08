import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyProbes } from '../presets.ts';
import type { McuRegisterEntry, PlacedComponent } from '../types.ts';
import { SimulationKernel } from '../worker/simKernel.ts';
import { AVR_REGISTER_COUNT, REGISTER_BIT_NAMES, RV32_ABI_NAMES } from './registerMaps.ts';

function runMcu(type: 'mcu_avr' | 'mcu_rp2040' | 'mcu_rv32', id: string, ms: number) {
  const comps: PlacedComponent[] = [
    { id, type, label: id, x: 180, y: 220, rotation: 0, props: {} },
    { id: 'g', type: 'ground', label: 'GND', x: 0, y: 0, rotation: 0, props: {} },
  ];
  const kernel = new SimulationKernel({
    version: 1,
    name: 'reg test',
    components: comps,
    wires: [],
    probes: createEmptyProbes(),
  });
  for (let k = 0; k < 4; k++) kernel.advance(ms / 4 / 1000, 25, 2000);
  return kernel.getSnapshot().mcuStates[id]!;
}

const byName = (map: McuRegisterEntry[] | undefined, name: string) => map?.find((r) => r.name === name);

describe('MCU register maps (Register Inspector data)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('ATmega328P exposes the complete SFR map with live values from real avr8js execution', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const tel = runMcu('mcu_avr', 'avr1', 6);
    const map = tel.regMap!;
    expect(map).toBeDefined();

    // 32 GPRs + PC + CYCLES + every SFR in the datasheet table
    expect(map.length).toBe(34 + AVR_REGISTER_COUNT);
    expect(AVR_REGISTER_COUNT).toBe(87); // every documented ATmega328P I/O + extended I/O register

    // Unique names/addresses inside the SFR space
    const sfr = map.filter((r) => r.addr >= 0x23);
    expect(new Set(sfr.map((r) => r.addr)).size).toBe(sfr.length);

    // Firmware does `SBI DDRB,5` and enables USART0 TX: the registers must show it.
    expect(byName(map, 'DDRB')!.value & (1 << 5)).toBeTruthy();
    expect(byName(map, 'UCSR0B')!.value & (1 << 3)).toBeTruthy(); // TXEN0
    expect(byName(map, 'UBRR0L')!.value).toBe(8);
    expect(byName(map, 'DDRB')!.addr).toBe(0x24);
    expect(byName(map, 'UDR0')!.addr).toBe(0xc6);
    expect(byName(map, 'SREG')!.addr).toBe(0x5f);

    // Bit decoder tables line up with 8 bits
    for (const [name, bits] of Object.entries(REGISTER_BIT_NAMES)) {
      expect(bits.length, name).toBe(8);
    }
    expect(REGISTER_BIT_NAMES.DDRB![5]).toBe('DDB5');
    expect(REGISTER_BIT_NAMES.UCSR0B![3]).toBe('TXEN0');
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not reuse a cached CPU core when another circuit reuses the same component id (preset switch)', () => {
    const doc = (type: PlacedComponent['type']) => ({
      version: 1 as const,
      name: 'switch test',
      components: [{ id: 'mcu1', type, label: 'U1', x: 180, y: 220, rotation: 0 as const, props: {} }],
      wires: [],
      probes: createEmptyProbes(),
    });
    const kernel = new SimulationKernel(doc('mcu_rv32'));
    kernel.advance(0.002, 25, 2000);
    expect(kernel.getSnapshot().mcuStates.mcu1!.arch).toBe('rv32im');

    // Same id, different silicon: AVR firmware must run on the AVR core, not the stale RV32 core
    kernel.loadDocument(doc('mcu_avr'), true);
    for (let k = 0; k < 4; k++) kernel.advance(0.0015, 25, 2000);
    const tel = kernel.getSnapshot().mcuStates.mcu1!;
    expect(tel.arch).toBe('avr_atmega328p');
    expect(tel.regMap?.some((r) => r.name === 'DDRB')).toBe(true);
    expect(tel.cycles).toBeGreaterThan(1000);

    kernel.loadDocument(doc('mcu_rp2040'), true);
    for (let k = 0; k < 3; k++) kernel.advance(0.002, 25, 2000);
    expect(kernel.getSnapshot().mcuStates.mcu1!.arch).toBe('arm_rp2040');
  });

  it('RV32 core exposes x0..x31 with ABI names, PC and MMIO block', () => {
    const tel = runMcu('mcu_rv32', 'rv1', 6);
    const map = tel.regMap!;
    expect(RV32_ABI_NAMES).toHaveLength(32);
    expect(map.filter((r) => r.group === 'Core (x0–x31)')).toHaveLength(32);
    expect(byName(map, 'PC')!.value).toBe(tel.pc >>> 0);
    expect(byName(map, 'x0 zero')!.value).toBe(0);
    expect(byName(map, 'GPIO_DIR')!.addr).toBe(0x40000000);
    expect(byName(map, 'GPIO_DIR')!.value).toBe(tel.gpioDir >>> 0);
    expect(map.filter((r) => r.name.startsWith('PWM_DUTY'))).toHaveLength(16);
    expect(map.filter((r) => r.name.startsWith('ADC_CH'))).toHaveLength(6);
  });

  it('RP2040 exposes Cortex-M0+ core + safe peripheral registers without console noise', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const tel = runMcu('mcu_rp2040', 'pico1', 8);
    const map = tel.regMap!;
    expect(map.filter((r) => r.group === 'Core (R0–R12)')).toHaveLength(13);
    expect(byName(map, 'PC (R15)')!.value).toBe(tel.pc >>> 0);
    expect(byName(map, 'GPIO_OE')!.value).toBe(tel.gpioDir >>> 0);
    expect(byName(map, 'GPIO_OUT')!.value).toBe(tel.gpioOut >>> 0);
    expect(map.every((r) => Number.isFinite(r.value) && r.value >= 0)).toBe(true);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });
});
