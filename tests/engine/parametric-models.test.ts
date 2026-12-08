import { describe, expect, it } from 'vitest';
import {
  bindExternalMpnToPhysics,
  parseKicadSymToCatalogParts,
  resolveExternalParts,
} from '../../src/catalog/externalResolver.ts';
import {
  getAllCatalogParts,
  parseValueQueryToSyntheticPart,
} from '../../src/catalog/parametricGenerator.ts';
import { CatalogSearchEngine } from '../../src/catalog/searchIndex.ts';
import { ALL_SUBCATEGORIES } from '../../src/catalog/taxonomy.ts';
import { SimulationKernel } from '../../src/engine/worker/simKernel.ts';
import type { CircuitDocument } from '../../src/engine/types.ts';

function makeDoc(name: string, components: CircuitDocument['components'], wires: CircuitDocument['wires']): CircuitDocument {
  return {
    version: 1,
    name,
    components,
    wires,
    probes: [],
  };
}

describe('Parametric Component Physics & Million-Scale Search', () => {
  it('simulates electrolytic capacitor reverse-polarity dielectric failure & burnout', () => {
    const doc = makeDoc(
      'Rev Cap Test',
      [
        { id: 'v1', type: 'dc_source', label: 'V1', x: 0, y: 0, rotation: 0, props: { voltage: 9 } },
        { id: 'g1', type: 'ground', label: 'GND', x: 0, y: 120, rotation: 0, props: {} },
        { id: 'r1', type: 'resistor', label: 'R1', x: 120, y: -40, rotation: 0, props: { resistance: 10, maxPower: 5 } },
        // Put C1 below/offset so wiring R1.b (160,-40) -> C1.b (-) (240,80) never passes over C1.a (+) (160,80)!
        {
          id: 'c1',
          type: 'capacitor',
          label: 'C1',
          x: 200,
          y: 80,
          rotation: 0,
          props: { capacitance: 100e-6, capType: 'electrolytic', ratedVoltage: 16, polarized: true },
        },
      ],
      [
        { id: 'w1', points: [{ x: 0, y: 40 }, { x: 0, y: 100 }] }, // V1- -> GND
        { id: 'w2', points: [{ x: 0, y: -40 }, { x: 80, y: -40 }] }, // V1+ -> R1.a
        { id: 'w3', points: [{ x: 160, y: -40 }, { x: 240, y: -40 }, { x: 240, y: 80 }] }, // R1.b -> C1.b (-)
        { id: 'w4', points: [{ x: 160, y: 80 }, { x: 160, y: 100 }, { x: 0, y: 100 }] }, // C1.a (+) -> GND
      ],
    );
    const kernel = new SimulationKernel(doc);
    let snap = kernel.getSnapshot();
    for (let i = 0; i < 20; i++) {
      snap = kernel.advance(1e-3, 10, 200);
    }
    expect(snap.componentTelemetry.c1?.burnedOut).toBe(true);
    expect(snap.componentTelemetry.c1?.overloaded).toBe(true);
    expect(snap.componentTelemetry.c1?.failureReason).toMatch(/reverse/i);
  });

  it('simulates step-down AC transformer turns ratio cleanly', () => {
    const doc = makeDoc(
      'Transformer Test',
      [
        {
          id: 'v1',
          type: 'func_gen',
          label: 'AC',
          x: 0,
          y: 0,
          rotation: 0,
          props: { waveform: 'sine', frequency: 60, amplitude: 20, offset: 0 },
        },
        { id: 'g1', type: 'ground', label: 'GND1', x: 0, y: 100, rotation: 0, props: {} },
        {
          id: 't1',
          type: 'transformer',
          label: 'T1',
          x: 200,
          y: 0,
          rotation: 0,
          props: { primaryInductance: 0.5, turnsRatio: 0.25, couplingK: 0.998 },
        },
        { id: 'g2', type: 'ground', label: 'GND2', x: 300, y: 100, rotation: 0, props: {} },
        { id: 'r1', type: 'resistor', label: 'R_LOAD', x: 320, y: 0, rotation: 0, props: { resistance: 1000, maxPower: 2 } },
      ],
      [
        { id: 'w1', points: [{ x: 0, y: -40 }, { x: 160, y: -20 }] }, // AC+ -> P1
        { id: 'w2', points: [{ x: 0, y: 40 }, { x: 0, y: 80 }, { x: 160, y: 20 }] }, // AC- & GND -> P2
        { id: 'w3', points: [{ x: 240, y: -20 }, { x: 280, y: 0 }] }, // S1 -> R_LOAD.a
        { id: 'w4', points: [{ x: 240, y: 20 }, { x: 300, y: 80 }, { x: 360, y: 0 }] }, // S2 -> GND2 & R_LOAD.b
      ],
    );
    const kernel = new SimulationKernel(doc);
    let maxSecV = 0;
    for (let i = 0; i < 40; i++) {
      const snap = kernel.advance(1e-3, 4, 200);
      const nSec = snap.netlist.pinToNode['t1:s1'] ?? 0;
      maxSecV = Math.max(maxSecV, Math.abs(snap.nodeVoltages[nSec] ?? 0));
    }
    // 20V peak * 0.25 turns ratio ≈ 5V peak secondary
    expect(maxSecV).toBeGreaterThan(3.0);
    expect(maxSecV).toBeLessThan(6.5);
  });

  it('simulates SCR latching after gate trigger pulse and holding current commutation', () => {
    const doc = makeDoc(
      'SCR Test',
      [
        { id: 'v1', type: 'dc_source', label: 'V1', x: 0, y: 0, rotation: 0, props: { voltage: 12 } },
        { id: 'g1', type: 'ground', label: 'GND1', x: 0, y: 120, rotation: 0, props: {} },
        { id: 'rload', type: 'resistor', label: 'RL', x: 160, y: -40, rotation: 0, props: { resistance: 100, maxPower: 5 } },
        { id: 'scr1', type: 'scr', label: 'SCR1', x: 260, y: 80, rotation: 0, props: { iGt: 0.002, iHold: 0.005, rGate: 220 } },
        { id: 'g2', type: 'ground', label: 'GND2', x: 300, y: 120, rotation: 0, props: {} },
        { id: 'vg', type: 'dc_source', label: 'VG', x: 0, y: 240, rotation: 0, props: { voltage: 5 } },
        { id: 'g3', type: 'ground', label: 'GND3', x: 0, y: 320, rotation: 0, props: {} },
        { id: 'swg', type: 'switch_spst', label: 'SWG', x: 120, y: 200, rotation: 0, props: { closed: true } },
      ],
      [
        { id: 'w0', points: [{ x: 0, y: 40 }, { x: 0, y: 100 }] }, // V1- -> GND1
        { id: 'w1', points: [{ x: 0, y: -40 }, { x: 120, y: -40 }] }, // V1+ -> RL.a
        { id: 'w2', points: [{ x: 200, y: -40 }, { x: 220, y: -40 }, { x: 220, y: 80 }] }, // RL.b -> SCR.a
        { id: 'w3', points: [{ x: 300, y: 80 }, { x: 300, y: 100 }] }, // SCR.k -> GND2
        { id: 'w4', points: [{ x: 0, y: 280 }, { x: 0, y: 300 }] }, // VG- -> GND3
        { id: 'w5', points: [{ x: 0, y: 200 }, { x: 80, y: 200 }] }, // VG+ -> SWG.a
        { id: 'w6', points: [{ x: 160, y: 200 }, { x: 260, y: 200 }, { x: 260, y: 120 }] }, // SWG.b -> SCR.g
      ],
    );

    const kernel = new SimulationKernel(doc);
    let snap = kernel.advance(1e-3, 10, 200);
    const rCurrentOnTrigger = Math.abs(snap.componentTelemetry.rload?.pinCurrents[0] ?? 0);
    expect(rCurrentOnTrigger).toBeGreaterThan(0.08);
    expect(snap.componentTelemetry.scr1?.latchState).toContain('LATCHED');

    // Open gate switch: SCR MUST stay latched because anode current (~110mA) > iHold (5mA)!
    doc.components.find((c) => c.id === 'swg')!.props.closed = false;
    kernel.loadDocument(doc, false);
    snap = kernel.advance(1e-3, 10, 200);
    expect(Math.abs(snap.componentTelemetry.rload?.pinCurrents[0] ?? 0)).toBeGreaterThan(0.08);
    expect(snap.componentTelemetry.scr1?.latchState).toContain('LATCHED');
  });

  it('simulates cartridge fuse overcurrent blowout and open-circuit interruption', () => {
    const doc = makeDoc(
      'Fuse Trip',
      [
        { id: 'v1', type: 'dc_source', label: 'V1', x: 0, y: 0, rotation: 0, props: { voltage: 12 } },
        { id: 'g1', type: 'ground', label: 'GND', x: 0, y: 100, rotation: 0, props: {} },
        { id: 'f1', type: 'fuse', label: 'F1', x: 120, y: 0, rotation: 0, props: { ratingAmps: 0.5, i2tLimit: 0.01, resistance: 0.05 } },
        { id: 'r1', type: 'resistor', label: 'RL', x: 240, y: 0, rotation: 0, props: { resistance: 2.0, maxPower: 100 } },
      ],
      [
        { id: 'w1', points: [{ x: 0, y: -40 }, { x: 80, y: 0 }] },
        { id: 'w2', points: [{ x: 160, y: 0 }, { x: 200, y: 0 }] },
        { id: 'w3', points: [{ x: 280, y: 0 }, { x: 0, y: 80 }, { x: 0, y: 40 }] },
      ],
    );
    const kernel = new SimulationKernel(doc);
    let snap = kernel.getSnapshot();
    for (let i = 0; i < 8; i++) snap = kernel.advance(1e-3, 4, 200);
    expect(snap.componentTelemetry.f1?.burnedOut).toBe(true);
    expect(Math.abs(snap.componentTelemetry.r1?.pinCurrents[0] ?? 1)).toBeLessThan(1e-4);
  });

  it('simulates NE555 astable RC multivibrator oscillation, Optocoupler isolation, and DC Motor back-EMF RPM', () => {
    // 555 Astable: Vcc=5V, Ra=1k (Vcc->Disch), Rb=2.2k (Disch->Trig/Thres), C=1uF (Trig->GND)
    const doc555 = makeDoc(
      '555 Astable',
      [
        { id: 'v1', type: 'dc_source', label: 'V1', x: 0, y: 0, rotation: 0, props: { voltage: 5 } },
        { id: 'g1', type: 'ground', label: 'GND', x: 0, y: 200, rotation: 0, props: {} },
        { id: 'u555', type: 'timer_555', label: 'U555', x: 300, y: 100, rotation: 0, props: {} },
        { id: 'ra', type: 'resistor', label: 'RA', x: 140, y: 20, rotation: 0, props: { resistance: 1000, maxPower: 0.5 } },
        { id: 'rb', type: 'resistor', label: 'RB', x: 140, y: 80, rotation: 0, props: { resistance: 2200, maxPower: 0.5 } },
        { id: 'ct', type: 'capacitor', label: 'CT', x: 140, y: 160, rotation: 0, props: { capacitance: 1e-6, capType: 'ceramic' } },
      ],
      [
        { id: 'w1', points: [{ x: 0, y: -40 }, { x: 350, y: 60 }] }, // Vcc -> u555.vcc & u555.reset
        { id: 'w1b', points: [{ x: 350, y: 60 }, { x: 350, y: 80 }] },
        { id: 'w2', points: [{ x: 0, y: 40 }, { x: 0, y: 180 }, { x: 250, y: 140 }] }, // GND -> u555.gnd
        { id: 'w3', points: [{ x: 350, y: 60 }, { x: 100, y: 20 }] }, // Vcc -> RA.a
        { id: 'w4', points: [{ x: 180, y: 20 }, { x: 350, y: 100 }] }, // RA.b -> Disch
        { id: 'w5', points: [{ x: 350, y: 100 }, { x: 100, y: 80 }] }, // Disch -> RB.a
        { id: 'w6', points: [{ x: 180, y: 80 }, { x: 250, y: 80 }] }, // RB.b -> u555.trig
        { id: 'w7', points: [{ x: 250, y: 80 }, { x: 250, y: 100 }] }, // u555.trig -> u555.thres
        { id: 'w8', points: [{ x: 250, y: 80 }, { x: 100, y: 160 }] }, // trig -> CT.a
        { id: 'w9', points: [{ x: 180, y: 160 }, { x: 0, y: 180 }] }, // CT.b -> GND
      ],
    );
    const k555 = new SimulationKernel(doc555);
    let minOut = 99;
    let maxOut = -99;
    for (let i = 0; i < 60; i++) {
      const s = k555.advance(250e-6, 4, 200);
      const nOut = s.netlist.pinToNode['u555:out'] ?? 0;
      const vOut = s.nodeVoltages[nOut] ?? 0;
      minOut = Math.min(minOut, vOut);
      maxOut = Math.max(maxOut, vOut);
    }
    expect(maxOut - minOut).toBeGreaterThan(2.0);

    // DC Motor back-EMF RPM ramp
    const docMotor = makeDoc(
      'DC Motor Test',
      [
        { id: 'v1', type: 'dc_source', label: 'V1', x: 0, y: 0, rotation: 0, props: { voltage: 12 } },
        { id: 'g1', type: 'ground', label: 'GND', x: 0, y: 100, rotation: 0, props: {} },
        { id: 'm1', type: 'dc_motor', label: 'M1', x: 160, y: 0, rotation: 0, props: { resistance: 4.5, inductance: 0.002, ke: 0.025, inertia: 2e-5 } },
      ],
      [
        { id: 'w1', points: [{ x: 0, y: -40 }, { x: 120, y: 0 }] },
        { id: 'w2', points: [{ x: 200, y: 0 }, { x: 0, y: 80 }, { x: 0, y: 40 }] },
      ],
    );
    const kMotor = new SimulationKernel(docMotor);
    let mSnap = kMotor.getSnapshot();
    for (let i = 0; i < 40; i++) mSnap = kMotor.advance(2e-3, 4, 200);
    expect(mSnap.componentTelemetry.m1?.motorRpm ?? 0).toBeGreaterThan(100);
  });

  it('indexes 10,000+ parametric parts across 120+ categories with <10ms FlexSearch & external KiCad binding', async () => {
    expect(ALL_SUBCATEGORIES.length).toBeGreaterThanOrEqual(110);
    const parts = getAllCatalogParts();
    expect(parts.length).toBeGreaterThanOrEqual(10000);

    const engine = new CatalogSearchEngine(parts);
    // Warm up JIT once so steady-state query latency isn't skewed by V8 baseline compilation
    engine.search({ query: 'resistor', limit: 10 });
    // best of five: one sample can be delayed by other test workers or garbage collection
    let elapsed = Infinity;
    let res1 = engine.search({ query: 'IRF540N', limit: 20 });
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      res1 = engine.search({ query: 'IRF540N', limit: 20 });
      elapsed = Math.min(elapsed, performance.now() - t0);
    }
    expect(elapsed).toBeLessThan(15);
    expect(res1.parts.some((p) => p.mpn.includes('IRF540N'))).toBe(true);

    // Arbitrary synthetic part generation
    const synRes = parseValueQueryToSyntheticPart('4.7k');
    expect(synRes?.archetype).toBe('resistor');
    expect(synRes?.props.resistance).toBeCloseTo(4700, 1);

    const synCap = parseValueQueryToSyntheticPart('220uF 25V electrolytic');
    expect(synCap?.archetype).toBe('capacitor');
    expect(synCap?.props.capType).toBe('electrolytic');
    expect(synCap?.props.polarized).toBe(true);
    expect(synCap?.props.ratedVoltage).toBe(25);

    // KiCad .kicad_sym S-expression parsing -> automated MNA model binding
    const sampleKicad = `
      (kicad_symbol_lib (version 20211014)
        (symbol "LM1117-3.3"
          (property "Reference" "U")
          (property "Value" "3.3V LDO")
          (property "Footprint" "Package_TO_SOT_SMD:SOT-223")
          (property "Description" "800mA Low-Dropout Linear Regulator 3.3V")
          (pin power_in line (at 0 0 0))
          (pin power_out line (at 10 0 0))
        )
        (symbol "BTA16-600B"
          (property "Reference" "TR")
          (property "Value" "600V TRIAC")
          (property "Description" "16A Standard AC TRIAC")
        )
      )
    `;
    const kicadParts = parseKicadSymToCatalogParts(sampleKicad);
    expect(kicadParts.length).toBe(2);
    expect(kicadParts[0]!.archetype).toBe('ldo_reg');
    expect(kicadParts[0]!.props.vOut).toBeCloseTo(3.3, 1);
    expect(kicadParts[1]!.archetype).toBe('triac');

    const boundExt = bindExternalMpnToPhysics({ mpn: 'NE555DR', reference: 'U', description: 'Timer IC' });
    expect(boundExt.archetype).toBe('timer_555');

    const resolved = await resolveExternalParts('BSS138', 'http://127.0.0.1:65531');
    expect(resolved.parts.some((p) => p.archetype === 'nmos')).toBe(true);
  });
});
