import { describe, expect, it } from 'vitest';
import { BUILTIN_DEVICE_DEFS } from '../../src/engine/builtinDevices.ts';
import '../../src/engine/catalog.ts';
import { createProtocolDevice } from '../../src/engine/protocol/registry.ts';
import type { ProtocolContext, ProtocolDevice } from '../../src/engine/protocol/types.ts';

function bench(id: string, props: Record<string, string | number> = {}) {
  const dev: ProtocolDevice = createProtocolDevice(id, 'x')!;
  const pins: Record<string, boolean> = { rst: true, nss: true, rxd: true };
  const ctx: ProtocolContext = { t: 0, props, supply: 5, volts: () => 0, high: (p) => pins[p] ?? false };
  return {
    pins,
    dev,
    step(dt = 1e-6) {
      ctx.t += dt;
      return dev.evaluate(ctx);
    },
  };
}

describe('radio modules', () => {
  // a protocol model never sees an 'analog' pin in the running circuit
  it('wires its signal pins to the digital side', () => {
    for (const [id, pins] of Object.entries({
      rf_lora: ['rst', 'dio0', 'nss', 'mosi', 'miso', 'sck'],
      rf_sim800: ['rst', 'rxd', 'txd', 'ring'],
      rf_433tx: ['data'],
      rf_433rx: ['data'],
    })) {
      for (const pin of pins) expect(BUILTIN_DEVICE_DEFS[id]!.pins.find((p) => p.id === pin)?.domain, `${id}.${pin}`).toBe('digital');
    }
  });

  it('SIM800L answers AT with OK', () => {
    const b = bench('rf_sim800', { baud: 9600 });
    const T = 1 / 9600;
    b.step();
    for (const ch of 'AT\r') {
      const c = ch.charCodeAt(0);
      for (const level of [false, ...Array.from({ length: 8 }, (_, i) => Boolean((c >> i) & 1)), true]) {
        b.pins.rxd = level;
        for (let k = 0; k < 10; k++) b.step(T / 10);
      }
    }
    let got = '';
    for (let n = 0, prev = true; n < 2000 && got.length < 6; n++) {
      const tx = b.step(T / 10).txd === '1';
      if (prev && !tx) {
        let byte = 0;
        for (let k = 0; k < 15; k++) b.step(T / 10);
        for (let i = 0; i < 8; i++) {
          byte |= (b.step(0).txd === '1' ? 1 : 0) << i;
          for (let k = 0; k < 10; k++) b.step(T / 10);
        }
        got += String.fromCharCode(byte);
        prev = true;
      } else prev = tx;
    }
    expect(got).toContain('OK');
  });

  it('LoRa reports its version and finishes a transmission', () => {
    const b = bench('rf_lora');
    b.step();
    const transfer = (bytes: number[]) => {
      b.pins.nss = false;
      b.step();
      const out = bytes.map((v) => {
        let got = 0;
        for (let i = 7; i >= 0; i--) {
          b.pins.mosi = Boolean((v >> i) & 1);
          b.pins.sck = false;
          b.step();
          b.pins.sck = true;
          got = (got << 1) | (b.step().miso === '1' ? 1 : 0);
          b.pins.sck = false;
          b.step();
        }
        return got;
      });
      b.pins.nss = true;
      b.step();
      return out;
    };
    expect(transfer([0x42, 0])[1]).toBe(0x12);
    transfer([0x81, 0x83]);
    b.step(3e-3);
    expect(transfer([0x12, 0])[1]! & 0x08).toBe(0x08);
  });

  it('433 MHz receiver keys out the remote text', () => {
    const b = bench('rf_433rx', { remoteSends: 'A', baud: 2400 });
    const levels = new Set<string>();
    for (let n = 0; n < 200; n++) levels.add(b.step(4e-5).data!);
    expect([...levels].sort()).toEqual(['0', '1']);
  });
});
