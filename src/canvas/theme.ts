/**
 * Shared look of the 2D schematic: palette, fonts, level-of-detail thresholds and cached drawing
 * helpers (glow sprites, fitted text) so the per-frame path allocates as little as possible.
 */

export const BACKDROP = '#05080f';
export const LEAD = '#94a3b8';
export const BODY = '#0c1424';
export const TEXT = '#cbd5e1';
export const TEXT_DIM = '#8290a8';
export const ACCENT = '#22d3ee';

export const MONO = 'ui-monospace, "Cascadia Mono", Consolas, monospace';
export const SANS = 'system-ui, "Segoe UI", sans-serif';

/** Zoom levels below which detail is dropped (text would be unreadable anyway). */
export const LOD = {
  pinLabels: 0.55,
  values: 0.5,
  tags: 0.34,
  pins: 0.28,
  detail: 0.16,
} as const;

// ───────────────────────── net voltage colours ─────────────────────────

type Rgb = readonly [number, number, number];
const STOPS: ReadonlyArray<readonly [number, Rgb]> = [
  [-5, [168, 85, 247]], // negative rail violet
  [-0.15, [99, 110, 230]],
  [0, [59, 130, 246]], // 0 V blue
  [3.3, [34, 211, 238]], // 3.3 V cyan
  [5, [245, 158, 11]], // 5 V amber
  [9, [239, 68, 68]], // high rail red
];
const V_MIN = -5;
const V_MAX = 9;
const V_STEPS_PER_VOLT = 10;
const COLOR_COUNT = (V_MAX - V_MIN) * V_STEPS_PER_VOLT + 1;
export const UNPOWERED_INDEX = COLOR_COUNT;

function rgbAt(v: number): Rgb {
  for (let i = 1; i < STOPS.length; i++) {
    const [v1, c1] = STOPS[i]!;
    if (v > v1) continue;
    const [v0, c0] = STOPS[i - 1]!;
    const t = Math.max(0, Math.min(1, (v - v0) / (v1 - v0)));
    return [
      Math.round(c0[0] + (c1[0] - c0[0]) * t),
      Math.round(c0[1] + (c1[1] - c0[1]) * t),
      Math.round(c0[2] + (c1[2] - c0[2]) * t),
    ];
  }
  return STOPS[STOPS.length - 1]![1];
}

/** Precomputed colour strings, one per 0.1 V, plus a last entry for "no simulation". */
export const VOLTAGE_COLORS: readonly string[] = [
  ...Array.from({ length: COLOR_COUNT }, (_, i) => {
    const [r, g, b] = rgbAt(V_MIN + i / V_STEPS_PER_VOLT);
    return `rgb(${r}, ${g}, ${b})`;
  }),
  '#5b6b84',
];

export function voltageIndex(v: number): number {
  if (!Number.isFinite(v)) return UNPOWERED_INDEX;
  return Math.round((Math.max(V_MIN, Math.min(V_MAX, v)) - V_MIN) * V_STEPS_PER_VOLT);
}

export function voltageToColor(v: number): string {
  return VOLTAGE_COLORS[voltageIndex(v)]!;
}

// ───────────────────────── glow sprites ─────────────────────────

const SPRITE_SIZE = 128;
const sprites = new Map<string, HTMLCanvasElement | OffscreenCanvas | null>();

function makeCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas | null {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** `#rrggbb` → a soft radial halo, rendered once per colour (much cheaper than a gradient per part per frame). */
function glowSprite(hex: string): HTMLCanvasElement | OffscreenCanvas | null {
  let s = sprites.get(hex);
  if (s !== undefined) return s;
  s = makeCanvas(SPRITE_SIZE, SPRITE_SIZE);
  const g = s?.getContext('2d') as CanvasRenderingContext2D | null | undefined;
  if (s && g) {
    const h = SPRITE_SIZE / 2;
    const grad = g.createRadialGradient(h, h, 0, h, h, h);
    grad.addColorStop(0, `${hex}ff`);
    grad.addColorStop(0.3, `${hex}8c`);
    grad.addColorStop(0.65, `${hex}2e`);
    grad.addColorStop(1, `${hex}00`);
    g.fillStyle = grad;
    g.fillRect(0, 0, SPRITE_SIZE, SPRITE_SIZE);
  } else {
    s = null;
  }
  if (sprites.size > 64) sprites.clear();
  sprites.set(hex, s);
  return s;
}

export function isHexColor(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value);
}

export function drawGlow(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, hex: string, alpha: number): void {
  const s = glowSprite(isHexColor(hex) ? hex : ACCENT);
  if (!s || alpha <= 0) return;
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = prev * Math.min(1, alpha);
  ctx.drawImage(s, x - radius, y - radius, radius * 2, radius * 2);
  ctx.globalAlpha = prev;
}

// ───────────────────────── text ─────────────────────────

const widths = new Map<string, number>();
const fitted = new Map<string, string>();

export function textWidth(ctx: CanvasRenderingContext2D, font: string, text: string): number {
  const key = `${font}|${text}`;
  let w = widths.get(key);
  if (w === undefined) {
    ctx.font = font;
    w = ctx.measureText(text).width;
    if (widths.size > 6000) widths.clear();
    widths.set(key, w);
  }
  return w;
}

/** `text`, shortened with an ellipsis until it is at most `max` world units wide. */
export function fitText(ctx: CanvasRenderingContext2D, font: string, text: string, max: number): string {
  if (textWidth(ctx, font, text) <= max) return text;
  const key = `${font}|${Math.round(max)}|${text}`;
  let out = fitted.get(key);
  if (out === undefined) {
    let n = text.length - 1;
    while (n > 0 && textWidth(ctx, font, `${text.slice(0, n)}…`) > max) n--;
    out = n > 0 ? `${text.slice(0, n)}…` : '';
    if (fitted.size > 3000) fitted.clear();
    fitted.set(key, out);
  }
  return out;
}

/** Text that stays readable inside a rotated symbol: counter-rotated about its own anchor point. */
export function uprightText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, rotationDeg: number): void {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (rotationDeg === 0) {
    ctx.fillText(text, x, y);
    return;
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((-rotationDeg * Math.PI) / 180);
  ctx.fillText(text, 0, 0);
  ctx.restore();
}
