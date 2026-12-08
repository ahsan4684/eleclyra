import { describe, expect, it } from 'vitest';
import { BUILTIN_DEVICE_DEFS } from '../engine/builtinDevices.ts';
import { COMPONENT_CATALOG, getComponentDef } from '../engine/catalog.ts';
import type { PlacedComponent } from '../engine/types.ts';
import {
  BAND_COLORS,
  MODEL_KIND,
  bodyExtents,
  documentBounds,
  formatEngineering,
  pointAlong,
  polylineMetrics,
  resistorBands,
  resolveModelKind,
  selectionBox,
  voltageRgb,
} from './helpers.ts';

const placed = (type: PlacedComponent['type'], props: PlacedComponent['props'] = {}): PlacedComponent => ({
  id: 'x',
  type,
  label: 'X',
  x: 0,
  y: 0,
  rotation: 0,
  props,
});

describe('3D model coverage', () => {
  it('every catalog archetype has a 3D model kind', () => {
    for (const type of Object.keys(COMPONENT_CATALOG)) {
      expect(MODEL_KIND[type as keyof typeof MODEL_KIND], type).toBeTruthy();
    }
    expect(Object.keys(MODEL_KIND).sort()).toEqual(Object.keys(COMPONENT_CATALOG).sort());
  });

  it('every named catalog part resolves to a model, and breakout boards/displays get purpose-built ones', () => {
    for (const [id, def] of Object.entries(BUILTIN_DEVICE_DEFS)) {
      const comp = placed(def.type, { deviceId: id });
      expect(resolveModelKind(comp, getComponentDef(comp)), id).toBeTruthy();
    }
    const kind = (id: string) => {
      const d = BUILTIN_DEVICE_DEFS[id]!;
      const comp = placed(d.type, { deviceId: id });
      return resolveModelKind(comp, getComponentDef(comp));
    };
    expect(kind('hc_sr04')).toBe('sensor_module');
    expect(kind('dht11')).toBe('sensor_module');
    expect(kind('cytron_md10c')).toBe('sensor_module');
    expect(kind('ssd1306_oled')).toBe('lcd');
    expect(kind('ws2812b')).toBe('led');
    expect(kind('arduino_nano')).toBe('board_avr');
    expect(kind('esp32_devkit')).toBe('board_mcu');
    // plain logic ICs stay chips
    expect(kind('ic_74hc595')).toBe('ic');
    expect(kind('ic_74hc245')).toBe('ic');
    expect(kind('lm317')).toBe('to220');
    // protocol parts: breakout boards vs bare chips vs TO-92 probe
    expect(kind('bmp280')).toBe('sensor_module');
    expect(kind('bme280')).toBe('sensor_module');
    expect(kind('ds18b20')).toBe('to92');
    expect(kind('at24c256')).toBe('ic');
    expect(kind('pcf8574')).toBe('ic');
    expect(kind('max6675')).toBe('ic');
  });
});

describe('resistor colour code', () => {
  const name = (c: string) => BAND_COLORS.indexOf(c);
  it('encodes common E12 values', () => {
    // 220Ω = red red brown
    let b = resistorBands(220);
    expect([name(b[0]), name(b[1]), name(b[2])]).toEqual([2, 2, 1]);
    // 4.7kΩ = yellow violet red
    b = resistorBands(4700);
    expect([name(b[0]), name(b[1]), name(b[2])]).toEqual([4, 7, 2]);
    // 10kΩ = brown black orange
    b = resistorBands(10_000);
    expect([name(b[0]), name(b[1]), name(b[2])]).toEqual([1, 0, 3]);
    // 1MΩ = brown black green
    b = resistorBands(1_000_000);
    expect([name(b[0]), name(b[1]), name(b[2])]).toEqual([1, 0, 5]);
    // 330Ω = orange orange brown
    b = resistorBands(330);
    expect([name(b[0]), name(b[1]), name(b[2])]).toEqual([3, 3, 1]);
  });
  it('never throws on degenerate values', () => {
    for (const v of [0, -5, NaN, Infinity, 1e-3, 1e12]) expect(resistorBands(v)).toHaveLength(4);
  });
});

describe('voltage colour ramp', () => {
  it('is cool at 0V, warm at the rail, distinct for negative voltages and always in range', () => {
    const [r0, , b0] = voltageRgb(0, 5);
    const [r1, , b1] = voltageRgb(5, 5);
    expect(b0).toBeGreaterThan(r0);
    expect(r1).toBeGreaterThan(b1);
    const neg = voltageRgb(-4, 5);
    expect(neg[2]).toBeGreaterThan(neg[1]);
    for (const v of [-100, -1, 0, 2.5, 5, 1e9, NaN]) {
      for (const c of voltageRgb(v, 5)) {
        expect(c).toBeGreaterThanOrEqual(0);
        expect(c).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('geometry helpers', () => {
  const pts = [
    { x: 0, y: 0 },
    { x: 40, y: 0 },
    { x: 40, y: 60 },
  ];
  it('measures polylines in grid units and interpolates along them', () => {
    const m = polylineMetrics(pts);
    expect(m.total).toBeCloseTo(5, 6); // 2 + 3 cells
    expect(pointAlong(pts, m, 0)).toEqual({ x: 0, y: 0 });
    expect(pointAlong(pts, m, 1)).toEqual({ x: 20, y: 0 });
    expect(pointAlong(pts, m, 2)).toEqual({ x: 40, y: 0 });
    expect(pointAlong(pts, m, 3.5)).toEqual({ x: 40, y: 30 });
    expect(pointAlong(pts, m, 99)).toEqual({ x: 40, y: 60 });
    expect(pointAlong(pts, m, -3)).toEqual({ x: 0, y: 0 });
  });
  it('insets chip bodies from their pin edge and bounds the whole document', () => {
    const def = COMPONENT_CATALOG.timer_555;
    const { hx, hz } = bodyExtents(def);
    expect(hx).toBeLessThan(def.width / 40 + 0.001);
    expect(hx).toBeGreaterThan(0.5);
    expect(hz).toBeGreaterThan(0.5);
    const box = selectionBox(def);
    expect(box.hx).toBeGreaterThanOrEqual(hx);

    const b = documentBounds([{ x: 100, y: 100, def }], [{ points: [{ x: 600, y: 400 }] }]);
    expect(b.maxX).toBeGreaterThan(30);
    expect(b.minX).toBeLessThan(5);
    expect(documentBounds([], [])).toEqual({ minX: -10, maxX: 10, minZ: -8, maxZ: 8 });
  });
  it('formats engineering units', () => {
    expect(formatEngineering(0, 'A')).toBe('0 A');
    expect(formatEngineering(0.0123, 'A')).toBe('12.30 mA');
    expect(formatEngineering(4700, 'Ω')).toBe('4.70 kΩ');
    expect(formatEngineering(2.5e-6, 'F')).toBe('2.50 µF');
    expect(formatEngineering(NaN, 'V')).toBe('-- V');
  });
});
