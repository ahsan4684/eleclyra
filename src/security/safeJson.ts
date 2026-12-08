import { LIMITS } from './limits.ts';

/** Raised when untrusted input violates a security policy (size, depth, forbidden key, ...). */
export class SecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecurityError';
  }
}

/** Property names that enable prototype pollution / constructor walking when merged into objects. */
export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export interface SafeJsonOptions {
  maxChars?: number;
  maxDepth?: number;
  maxNodes?: number;
  label?: string;
}

/**
 * Prototype-pollution-safe, size/depth/node-bounded JSON.parse.
 *
 * `JSON.parse` itself never pollutes prototypes (it creates own `__proto__` properties), but the
 * *consumers* (spread, Object.assign, `obj[key] = v`, recursive merge) do. We therefore reject
 * documents that contain the keys `__proto__`, `constructor` or `prototype` at any depth,
 * including keys spelled with JSON unicode escapes (they are decoded before we look at them).
 */
export function parseJsonSafe(text: string, opts: SafeJsonOptions = {}): unknown {
  const label = opts.label ?? 'JSON document';
  const maxChars = opts.maxChars ?? LIMITS.maxCircuitFileChars;
  if (typeof text !== 'string') throw new SecurityError(`${label} must be text.`);
  if (text.length > maxChars) {
    throw new SecurityError(`${label} is too large (${text.length} > ${maxChars} characters).`);
  }
  const value = JSON.parse(text) as unknown;
  assertJsonShape(value, {
    maxDepth: opts.maxDepth ?? LIMITS.maxJsonDepth,
    maxNodes: opts.maxNodes ?? LIMITS.maxJsonNodes,
    label,
  });
  return value;
}

/** Iterative (stack-safe) validation of an already parsed JSON value. */
export function assertJsonShape(
  value: unknown,
  opts: { maxDepth: number; maxNodes: number; label?: string },
): void {
  const label = opts.label ?? 'JSON document';
  let nodes = 0;
  const stack: Array<{ v: unknown; d: number }> = [{ v: value, d: 0 }];
  while (stack.length > 0) {
    const { v, d } = stack.pop()!;
    if (++nodes > opts.maxNodes) throw new SecurityError(`${label} has too many values.`);
    if (v === null || typeof v !== 'object') continue;
    if (d >= opts.maxDepth) throw new SecurityError(`${label} is nested too deeply.`);
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) stack.push({ v: v[i], d: d + 1 });
    } else {
      for (const key of Object.keys(v as Record<string, unknown>)) {
        if (FORBIDDEN_KEYS.has(key)) {
          throw new SecurityError(`${label} contains the forbidden key '${key}'.`);
        }
        stack.push({ v: (v as Record<string, unknown>)[key], d: d + 1 });
      }
    }
  }
}

export function isPlainRecord(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}

export function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

// ---------------------------------------------------------------------------------------------
// Scalar sanitizers
// ---------------------------------------------------------------------------------------------

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0080-\u009f]/g;
/** Bidi override / isolate controls (Trojan-Source style label spoofing) and zero-width joiners. */
const BIDI_CHARS = /[‪-‮⁦-⁩‎‏؜]/g;

/** Bounded display text: strips control + bidi-override characters, truncates. */
export function sanitizeText(raw: unknown, maxChars: number, fallback = ''): string {
  if (raw === undefined || raw === null) return fallback;
  const s = (typeof raw === 'string' ? raw : String(raw)).replace(CONTROL_CHARS, '').replace(BIDI_CHARS, '');
  return s.length > maxChars ? s.slice(0, maxChars) : s;
}

/**
 * Identifier used as a record key / netlist key. Restricted to a conservative alphabet so it can
 * never be `__proto__`-like, contain the ':' pin separator, or inject markup into SVG/labels.
 */
export function sanitizeId(raw: unknown, fallback: string): string {
  let s = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';
  s = s.replace(/[^A-Za-z0-9_.\-]/g, '_').slice(0, LIMITS.maxIdChars);
  if (!s) s = fallback;
  if (FORBIDDEN_KEYS.has(s)) s = `x_${s}`;
  return s;
}

export function finiteNumber(raw: unknown, min: number, max: number, fallback: number): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function sanitizeCoordinate(raw: unknown, fallback = 0): number {
  return finiteNumber(raw, -LIMITS.maxCoordinate, LIMITS.maxCoordinate, fallback);
}

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FUNC_COLOR = /^(?:rgb|rgba|hsl|hsla)\(\s*[0-9.]+%?\s*(?:[,\s]\s*[0-9.]+%?\s*){2,3}(?:\/\s*[0-9.]+%?\s*)?\)$/i;
const NAMED_COLOR = /^[a-zA-Z]{3,24}$/;

/** Only literal CSS colors; blocks `url(...)`, `var(...)`, quotes and attribute breakouts. */
export function sanitizeColor(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const s = raw.trim();
  if (s.length > 64) return fallback;
  if (HEX_COLOR.test(s) || FUNC_COLOR.test(s) || NAMED_COLOR.test(s)) return s;
  return fallback;
}

/** Component/IC property bag: scalar values only, bounded keys/strings, forbidden keys dropped. */
export function sanitizeProps(raw: unknown): Record<string, number | string | boolean> {
  const out: Record<string, number | string | boolean> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= LIMITS.maxPropsPerComponent) break;
    if (FORBIDDEN_KEYS.has(k) || k.length === 0 || k.length > LIMITS.maxPropKeyChars) continue;
    if (!/^[A-Za-z0-9_.\-]+$/.test(k)) continue;
    if (typeof v === 'number') {
      if (Number.isFinite(v)) {
        out[k] = v;
        count++;
      }
    } else if (typeof v === 'boolean') {
      out[k] = v;
      count++;
    } else if (typeof v === 'string') {
      if (v.length <= (k === 'firmwareData' ? LIMITS.maxFirmwareBase64Chars : LIMITS.maxPropStringChars)) {
        out[k] = v;
        count++;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// SVG
// ---------------------------------------------------------------------------------------------

const SVG_DENY_ELEMENTS =
  /<\s*\/?\s*(?:script|foreignObject|iframe|object|embed|image|use|a|style|link|meta|base|animate|animateTransform|animateMotion|set|handler|audio|video|canvas|html|body|form|input|textarea|button|template|math)\b/i;
const SVG_DENY_ATTRS = /[\s"'/]on[a-z]+\s*=/i;
const SVG_DENY_URLS = /(?:java|vb)script\s*:|data\s*:|\bhref\s*=|\bsrc\s*=|xlink\s*:|@import|expression\s*\(/i;
const SVG_DENY_DECLS = /<!\s*(?:ENTITY|DOCTYPE|\[CDATA\[)|<\?/i;
const SVG_EXTERNAL_URL_FN = /url\s*\(\s*(?!['"]?#)/i;

/**
 * Returns the SVG if it is a plain vector drawing, else `null`.
 * (The app only ever shows symbols through <img>/data-URI or React JSX, never innerHTML;
 * this is defence in depth so a poisoned `symbolSvg` can't become an XSS vector if a future
 * component inlines it.)
 */
export function sanitizeSvgMarkup(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (s.length === 0 || s.length > LIMITS.maxSvgChars) return null;
  if (!/^<svg[\s>]/i.test(s) || !/<\/svg>\s*$/i.test(s)) return null;
  if (SVG_DENY_ELEMENTS.test(s)) return null;
  if (SVG_DENY_ATTRS.test(s)) return null;
  if (SVG_DENY_URLS.test(s)) return null;
  if (SVG_DENY_DECLS.test(s)) return null;
  if (SVG_EXTERNAL_URL_FN.test(s)) return null;
  return s;
}

/** Escapes text for use inside XML/HTML text nodes and double-quoted attributes. */
export function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Safe download filename stem: no path separators, no reserved chars, bounded length. */
export function sanitizeFileStem(raw: unknown, fallback = 'download'): string {
  const s = String(raw ?? '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .replace(/\.{2,}/g, '.')
    .slice(0, 48);
  return s || fallback;
}
