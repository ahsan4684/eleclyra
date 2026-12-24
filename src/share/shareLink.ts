/**
 * Share a circuit as a link, with no server: the circuit is compact JSON, deflated and base64url encoded into the
 * URL #fragment (browsers never send the fragment to the web server). Format: `#c=1.<payload>`, `1` = raw deflate.
 *
 * Everything read from a link is hostile: the encoded text is length limited, decompression stops at a byte limit
 * (decompression bombs), and the JSON goes through the same hardened importer as a file from disk.
 */
import { expandCustomSubcircuits } from '../engine/customIc/expand.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import type { CircuitDocument, PlacedComponent } from '../engine/types.ts';
import { parseCircuitFile } from '../types/circuit.ts';

export const SHARE_LIMITS = {
  /** Characters after `#c=`. Longer links are refused both when making and when opening them. */
  maxEncodedChars: 64_000,
  /** Links longer than this often get cut by chat and mail programs. */
  warnEncodedChars: 8_000,
  maxDecodedBytes: 2 * 1024 * 1024,
  maxComponents: 2_000,
  maxWires: 6_000,
  maxWirePointsTotal: 30_000,
  /** Parts after custom IC sub-circuits are unpacked. */
  maxExpandedComponents: 4_000,
  maxExpandedWires: 12_000,
} as const;

const FRAGMENT_KEY = 'c';
const FORMAT = '1';

/** Custom IC definitions actually used by the circuit, including ICs used inside other ICs. */
export function referencedCustomIcs(
  components: PlacedComponent[],
  customIcs: Record<string, CustomIcDefinition> = {},
): Record<string, CustomIcDefinition> {
  const out: Record<string, CustomIcDefinition> = {};
  const queue = [...components];
  while (queue.length > 0) {
    const comp = queue.pop()!;
    if (comp.type !== 'custom_ic') continue;
    const id = String(comp.props.customIcId ?? '');
    if (!Object.prototype.hasOwnProperty.call(customIcs, id) || out[id]) continue;
    const ic = customIcs[id]!;
    out[id] = ic;
    if (ic.subcircuit) queue.push(...ic.subcircuit.components);
  }
  return out;
}

/** The smallest JSON the circuit importer accepts: no derived pins, nets or nodes. */
export function compactCircuitJson(doc: CircuitDocument): string {
  const ics = referencedCustomIcs(doc.components, doc.customIcs);
  return JSON.stringify({
    schema: 'eleclyra.circuit.v1',
    version: 1,
    name: doc.name,
    components: doc.components,
    wires: doc.wires,
    probes: doc.probes,
    ...(Object.keys(ics).length > 0 ? { customIcs: ics } : {}),
  });
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) throw new Error('The link is damaged or was cut off.');
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Runs bytes through a (de)compression stream, stopping as soon as the output passes `maxBytes`. */
async function pump(input: Uint8Array, transform: CompressionStream | DecompressionStream, maxBytes: number): Promise<Uint8Array> {
  const stream = new Blob([input as BlobPart]).stream().pipeThrough(transform as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error('The shared circuit is too large.');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

export function shareSupported(): boolean {
  return typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
}

/** Returns the fragment payload (`1.<base64url>`). Throws a readable error when the circuit does not fit in a link. */
export async function encodeSharePayload(doc: CircuitDocument): Promise<string> {
  if (!shareSupported()) throw new Error('This browser cannot make share links. Use Export to send the circuit as a file.');
  checkShareSize(doc);
  const json = new TextEncoder().encode(compactCircuitJson(doc));
  const tooBig = 'This circuit is too big for a link (firmware images and custom ICs add a lot). Export it as a file instead.';
  if (json.byteLength > SHARE_LIMITS.maxDecodedBytes) throw new Error(tooBig);
  const packed = await pump(json, new CompressionStream('deflate-raw'), SHARE_LIMITS.maxDecodedBytes + 1024);
  const payload = `${FORMAT}.${toBase64Url(packed)}`;
  if (payload.length > SHARE_LIMITS.maxEncodedChars) throw new Error(tooBig);
  return payload;
}

export function buildShareUrl(payload: string, base: { origin: string; pathname: string }): string {
  return `${base.origin}${base.pathname}#${FRAGMENT_KEY}=${payload}`;
}

/** Takes `location.hash`, a whole pasted link or `#c=…`; returns the payload, or null when there is none. */
export function readSharePayload(hashOrUrl: string): string | null {
  const at = hashOrUrl.indexOf('#');
  const fragment = at >= 0 ? hashOrUrl.slice(at + 1) : hashOrUrl;
  return fragment.startsWith(`${FRAGMENT_KEY}=`) ? fragment.slice(FRAGMENT_KEY.length + 1).trim() : null;
}

function checkShareSize(doc: CircuitDocument): void {
  const fail = () => {
    throw new Error('This circuit has too many parts for a link. Use a circuit file instead.');
  };
  if (doc.components.length > SHARE_LIMITS.maxComponents || doc.wires.length > SHARE_LIMITS.maxWires) fail();
  let points = 0;
  for (const w of doc.wires) points += w.points.length;
  if (points > SHARE_LIMITS.maxWirePointsTotal) fail();
  const flat = expandCustomSubcircuits(doc.components, doc.wires, doc.customIcs);
  if (
    flat.flatComponents.length > SHARE_LIMITS.maxExpandedComponents ||
    flat.flatWires.length > SHARE_LIMITS.maxExpandedWires
  ) {
    fail();
  }
}

export async function decodeSharePayload(payload: string): Promise<CircuitDocument> {
  if (!shareSupported()) throw new Error('This browser cannot open share links.');
  if (payload.length > SHARE_LIMITS.maxEncodedChars) throw new Error('The link is too long to be a shared circuit.');
  if (!payload.startsWith(`${FORMAT}.`)) throw new Error('This link was made by a different version of Eleclyra.');
  const packed = fromBase64Url(payload.slice(FORMAT.length + 1));
  let text: string;
  try {
    const raw = await pump(packed, new DecompressionStream('deflate-raw'), SHARE_LIMITS.maxDecodedBytes);
    text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch (e) {
    if (e instanceof Error && e.message.includes('too large')) throw e;
    throw new Error('The link is damaged or was cut off.');
  }
  let doc: CircuitDocument;
  try {
    doc = parseCircuitFile(text).document;
  } catch (e) {
    throw new Error(`The link does not hold a valid circuit: ${e instanceof Error ? e.message : 'unknown error'}`);
  }
  checkShareSize(doc);
  return doc;
}
