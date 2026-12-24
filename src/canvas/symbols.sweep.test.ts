import { describe, expect, it } from 'vitest';
import { COMPONENT_CATALOG } from '../engine/catalog.ts';
import { BUILTIN_DEVICE_DEFS } from '../engine/builtinDevices.ts';
import { EXTRA_DEVICE_IDS } from '../engine/parts-extra/defs.ts';
import type { ComponentDefinition, PlacedComponent } from '../engine/types.ts';
import { componentGeometry, drawComponent } from './symbols.ts';

interface Box { text: string; x0: number; x1: number; y0: number; y1: number }

/** A 2D context that only tracks transforms and where text lands */
function recorder() {
  const texts: Box[] = [];
  let s = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, font: '10px x', textAlign: 'start', textBaseline: 'alphabetic' };
  const stack: (typeof s)[] = [];
  const width = (t: string) => t.length * parseFloat(/([\d.]+)px/.exec(s.font)![1]!) * 0.6;
  const own: Record<string, unknown> = {
    save: () => stack.push({ ...s }),
    restore: () => { s = stack.pop() ?? s; },
    translate: (x: number, y: number) => { s.e += s.a * x + s.c * y; s.f += s.b * x + s.d * y; },
    rotate: (r: number) => {
      const cos = Math.cos(r), sin = Math.sin(r), { a, b, c, d } = s;
      Object.assign(s, { a: a * cos + c * sin, b: b * cos + d * sin, c: c * cos - a * sin, d: d * cos - b * sin });
    },
    scale: (x: number, y: number) => { s.a *= x; s.b *= x; s.c *= y; s.d *= y; },
    measureText: (t: string) => ({ width: width(t) }),
    fillText: (t: string, x: number, y: number) => {
      const w = width(t);
      const h = parseFloat(/([\d.]+)px/.exec(s.font)![1]!);
      const left = s.textAlign === 'center' ? x - w / 2 : s.textAlign === 'right' ? x - w : x;
      const top = s.textBaseline === 'middle' ? y - h / 2 : y - h * 0.8;
      const xs: number[] = [], ys: number[] = [];
      for (const [px, py] of [[left, top], [left + w, top + h]] as const) {
        xs.push(s.a * px + s.c * py + s.e);
        ys.push(s.b * px + s.d * py + s.f);
      }
      texts.push({ text: String(t), x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) });
    },
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    getTransform: () => ({ ...s }),
    getLineDash: () => [],
  };
  const ctx = new Proxy(own, {
    get: (t, k: string) => (k in t ? t[k] : k in s ? s[k as keyof typeof s] : () => {}),
    set: (_t, k: string, v) => { (s as Record<string, unknown>)[k] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, texts };
}

const PARTS: [string, ComponentDefinition][] = [
  ...Object.entries(COMPONENT_CATALOG),
  ...Object.entries(BUILTIN_DEVICE_DEFS),
];

function draw(id: string, def: ComponentDefinition, rotation: number) {
  const deviceId = id in BUILTIN_DEVICE_DEFS ? id : undefined;
  const comp = {
    id: 'u1', type: def.type, name: 'U1', x: 0, y: 0, rotation,
    props: { ...def.defaultProps, ...(deviceId ? { deviceId } : {}) },
  } as unknown as PlacedComponent;
  const { ctx, texts } = recorder();
  drawComponent({ ctx, comp, selected: false, hovered: false, zoom: 1 } as Parameters<typeof drawComponent>[0]);
  return { texts, geo: componentGeometry(comp) };
}

describe('every library part draws in the 2D schematic', () => {
  it('draws at every rotation without errors, text outside the part or overlapping', () => {
    const problems: string[] = [];
    for (const [id, def] of PARTS) {
      for (const rotation of [0, 90, 180, 270]) {
        const { texts, geo } = draw(id, def, rotation);
        // the name / value tag sits below the part by design
        const inside = texts.filter((t) => t.y0 < geo.bottom);
        const bad = inside.filter((t) => // long names on the older dense chips are shortened on purpose; the extra parts must fit
          (EXTRA_DEVICE_IDS.has(id) && t.text.includes('…')) || t.x0 < geo.left - 6 || t.x1 > geo.right + 6 || t.y0 < geo.top - 14);
        const clash = inside.flatMap((a, i) => inside.slice(i + 1)
          .filter((b) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 2 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 3)
          .map((b) => `${a.text}|${b.text}`));
        if (bad.length || clash.length) problems.push(`${id}@${rotation} ${bad.map((t) => t.text).join(',')} ${clash.join(' ')}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
