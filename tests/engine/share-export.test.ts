import { deflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import type { CustomIcDefinition } from '../../src/engine/customIc/types.ts';
import { PRESET_CIRCUITS } from '../../src/engine/presets.ts';
import type { CircuitDocument, PlacedComponent } from '../../src/engine/types.ts';
import { bomCsv, bomRows, csvCell } from '../../src/export/bom.ts';
import { pngScale, schematicBounds, schematicSvg } from '../../src/export/schematicImage.ts';
import { spiceNetlist } from '../../src/export/spice.ts';
import {
  SHARE_LIMITS,
  buildShareUrl,
  decodeSharePayload,
  encodeSharePayload,
  readSharePayload,
} from '../../src/share/shareLink.ts';
import { disableScripts, protectLocalIcs, summarizeShared } from '../../src/share/sharedSafety.ts';

const part = (id: string, type: PlacedComponent['type'], props: PlacedComponent['props'] = {}, label = id, x = 0): PlacedComponent => ({
  id,
  type,
  label,
  x,
  y: 0,
  rotation: 0,
  props,
});

const doc = (components: PlacedComponent[], extra: Partial<CircuitDocument> = {}): CircuitDocument => ({
  version: 1,
  name: 'test',
  components,
  wires: [],
  probes: [],
  ...extra,
});

const scriptIc = (id: string, source: string): CustomIcDefinition => ({
  schema: 'eleclyra.ic.v1',
  version: 1,
  id,
  name: 'Chip',
  shortName: 'CH',
  description: '',
  packageType: 'dip',
  width: 80,
  height: 60,
  pins: [{ id: 'p1', label: 'P1', dx: -40, dy: 0, domain: 'digital', direction: 'out', pinNumber: 1, side: 'left' }],
  brainMode: 'script',
  symbolSvg: '',
  script: { source },
});

const payloadOf = (text: string) => `1.${deflateRawSync(Buffer.from(text)).toString('base64url')}`;

describe('share link', () => {
  it('round-trips every demo circuit', async () => {
    for (const preset of PRESET_CIRCUITS) {
      const payload = await encodeSharePayload(preset.document);
      expect(payload.length, preset.id).toBeLessThan(SHARE_LIMITS.warnEncodedChars);
      const back = await decodeSharePayload(payload);
      expect(back.components.map((c) => c.id)).toEqual(preset.document.components.map((c) => c.id));
      expect(back.wires).toEqual(preset.document.wires);
      for (const [i, c] of back.components.entries()) expect(c.props).toMatchObject(preset.document.components[i]!.props);
    }
  });

  it('reads the payload from a hash or a whole link', () => {
    const url = buildShareUrl('1.abc', { origin: 'http://localhost:5173', pathname: '/' });
    expect(url).toBe('http://localhost:5173/#c=1.abc');
    expect(readSharePayload(url)).toBe('1.abc');
    expect(readSharePayload('#c=1.abc')).toBe('1.abc');
    expect(readSharePayload('#other')).toBeNull();
    expect(readSharePayload('')).toBeNull();
  });

  it('stops a decompression bomb', async () => {
    const bomb = payloadOf(' '.repeat(SHARE_LIMITS.maxDecodedBytes * 4));
    expect(bomb.length).toBeLessThan(SHARE_LIMITS.maxEncodedChars);
    await expect(decodeSharePayload(bomb)).rejects.toThrow('too large');
  });

  it('refuses damaged, foreign, over-long and hostile links', async () => {
    await expect(decodeSharePayload('1.!!!!')).rejects.toThrow('damaged');
    await expect(decodeSharePayload('1.AAAAAAAA')).rejects.toThrow();
    await expect(decodeSharePayload('9.abcd')).rejects.toThrow('different version');
    await expect(decodeSharePayload(`1.${'A'.repeat(SHARE_LIMITS.maxEncodedChars)}`)).rejects.toThrow('too long');
    await expect(decodeSharePayload(payloadOf('not json'))).rejects.toThrow('valid circuit');
    await expect(decodeSharePayload(payloadOf('{"components":[],"wires":[],"__proto__":{"a":1}}'))).rejects.toThrow('forbidden');
    await expect(decodeSharePayload(payloadOf('{"components":[{"type":"toString"}],"wires":[]}'))).rejects.toThrow('valid circuit');
    const many = JSON.stringify({
      components: Array.from({ length: SHARE_LIMITS.maxComponents + 1 }, (_, i) => ({ id: `r${i}`, type: 'resistor' })),
      wires: [],
    });
    await expect(decodeSharePayload(payloadOf(many))).rejects.toThrow('too many parts');
  });

  it('refuses to make a link that does not fit', async () => {
    let seed = 1;
    const noise = Array.from({ length: 200_000 }, () => String.fromCharCode(33 + ((seed = (seed * 48271) % 0x7fffffff) % 90))).join('');
    await expect(encodeSharePayload(doc([part('mcu1', 'mcu_rv32', { code: noise })]))).rejects.toThrow('too big');
  });
});

describe('shared circuit safety', () => {
  const evil = 'function onTick(pins) { pins.p1 = 5; /* marker */ }';
  const inner: CustomIcDefinition = {
    ...scriptIc('outer', ''),
    brainMode: 'subcircuit',
    script: undefined,
    subcircuit: { components: [part('u', 'custom_ic', { customIcId: 'chip', script: evil })], wires: [], portBindings: [] },
  };
  const hostile = doc([part('u1', 'custom_ic', { customIcId: 'chip', script: evil }), part('u2', 'custom_ic', { customIcId: 'outer' })], {
    customIcs: { chip: scriptIc('chip', evil), outer: inner },
  });

  it('counts and removes every script, also inside sub-circuits', () => {
    expect(summarizeShared(hostile).scripts).toBe(3);
    const safe = disableScripts(hostile);
    expect(JSON.stringify(safe)).not.toContain('marker');
    expect(hostile.customIcs!.chip!.script!.source).toBe(evil);
  });

  it('keeps the whole definition through a link', async () => {
    const back = await decodeSharePayload(await encodeSharePayload(hostile));
    expect(Object.keys(back.customIcs!).sort()).toEqual(['chip', 'outer']);
  });

  it('never replaces a different local chip with the same id', () => {
    const mine = scriptIc('chip', 'function onTick() {}');
    const out = protectLocalIcs(hostile, [mine]);
    expect(Object.keys(out.customIcs!).sort()).toEqual(['chip_shared', 'outer']);
    expect(out.customIcs!.chip_shared!.id).toBe('chip_shared');
    expect(out.components[0]!.props.customIcId).toBe('chip_shared');
    expect(out.customIcs!.outer!.subcircuit!.components[0]!.props.customIcId).toBe('chip_shared');
  });

  it('checks the entry key too, not only the id written inside the chip', () => {
    const spoof = doc([], { customIcs: { mine: scriptIc('other', evil) } });
    const out = protectLocalIcs(spoof, [scriptIc('mine', 'function onTick() {}')]);
    expect(Object.keys(out.customIcs!)).toEqual(['mine_shared']);
    expect(out.customIcs!.mine_shared!.id).toBe('mine_shared');
  });

  it('reuses the local chip id when it is the same chip', () => {
    const out = protectLocalIcs(hostile, [{ ...scriptIc('chip', evil), createdAt: '2020-01-01' }]);
    expect(Object.keys(out.customIcs!).sort()).toEqual(['chip', 'outer']);
  });
});

describe('parts list', () => {
  it('blocks spreadsheet formulas', () => {
    for (const bad of ['=1+1', '+A1', '-2', '@SUM(A1)', '  =cmd', '\t=1', '＝1']) {
      expect(csvCell(bad).startsWith(`"'`), bad).toBe(true);
    }
    expect(csvCell('R1')).toBe('"R1"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell(3)).toBe('3');
  });

  it('groups equal parts and leaves ground out', () => {
    const d = doc([
      part('a', 'resistor', { resistance: 220 }, 'R10'),
      part('b', 'resistor', { resistance: 220 }, 'R2'),
      part('c', 'resistor', { resistance: 1000 }, '=HYPERLINK("x")'),
      part('g', 'ground'),
    ]);
    const rows = bomRows(d);
    expect(rows.map((r) => r.quantity)).toEqual([1, 2]);
    expect(rows[1]!.references).toEqual(['R2', 'R10']);
    expect(rows[1]!.value).toBe('220Ω');
    expect(bomCsv(d)).toContain(`"'=HYPERLINK(""x"")"`);
    expect(bomCsv(d).charCodeAt(0)).toBe(0xfeff);
  });
});

describe('SPICE netlist', () => {
  it('exports a divider with a source and ground', () => {
    const d = doc([part('v1', 'dc_source', { voltage: 5 }, 'V1'), part('r1', 'resistor', { resistance: 220 }, 'R1', 0), part('g', 'ground')], {
      wires: [
        { id: 'w1', points: [{ x: 0, y: -40 }, { x: -40, y: 0 }] },
        { id: 'w2', points: [{ x: 40, y: 0 }, { x: 0, y: 40 }] },
        { id: 'w3', points: [{ x: 0, y: 40 }, { x: 0, y: -20 }] },
      ],
    });
    const { text, skipped } = spiceNetlist(d);
    expect(skipped).toEqual([]);
    expect(text).toMatch(/^V1 n\d+ 0 DC 5$/m);
    expect(text).toMatch(/^R1 n\d+ 0 220$/m);
    expect(text.trimEnd().endsWith('.end')).toBe(true);
  });

  it('cannot be made to carry a directive through a name or label', () => {
    const d = doc([part('r1', 'resistor', {}, 'R1\n.control\nshell calc\n.endc'), part('x', 'lcd_16x2', {}, 'L\r\n.include /etc/passwd')], {
      name: 'n\n.control\r\nshell rm\n.endc',
    });
    const { text } = spiceNetlist(d);
    expect(text).not.toMatch(/^\s*(\.control|\.include|shell|\.endc)/m);
  });

  it('writes every demo circuit with unique element names', () => {
    for (const preset of PRESET_CIRCUITS) {
      const { text } = spiceNetlist(preset.document);
      const names = text.split('\n').filter((l) => /^[A-Za-z]/.test(l)).map((l) => l.split(' ')[0]!.toUpperCase());
      expect(new Set(names).size, preset.id).toBe(names.length);
      expect(text, preset.id).not.toContain('NaN');
      expect(text, preset.id).not.toContain('undefined');
    }
  });
});

describe('schematic picture', () => {
  it('draws every demo circuit as balanced SVG', () => {
    for (const preset of PRESET_CIRCUITS) {
      const svg = schematicSvg(preset.document);
      expect(svg, preset.id).not.toMatch(/NaN|undefined|Infinity/);
      expect(svg.match(/<text /g)?.length ?? 0, preset.id).toBeGreaterThan(0);
      expect(svg.match(/<text /g)!.length).toBe(svg.match(/<\/text>/g)!.length);
      expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
    }
  });

  it('works in a browser, where the screen grid is a bitmap tile', () => {
    const tile = new Proxy({}, { get: () => () => undefined, set: () => true });
    vi.stubGlobal('OffscreenCanvas', class { getContext() { return tile; } });
    try {
      expect(schematicSvg(PRESET_CIRCUITS[0]!.document)).toContain('</svg>');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('escapes labels', () => {
    const svg = schematicSvg(doc([part('r1', 'resistor', { resistance: 1 }, '<script>x</script>&"')]));
    expect(svg).not.toContain('<script');
    expect(svg).toContain('&lt;script&gt;');
  });

  it('bounds the size', () => {
    expect(() => schematicBounds(doc([part('a', 'resistor'), part('b', 'resistor', {}, 'b', 900_000)]))).toThrow('too far apart');
    const wide = schematicBounds(doc([part('a', 'resistor'), part('b', 'resistor', {}, 'b', 30_000)]));
    expect(wide.width * pngScale(wide)).toBeLessThanOrEqual(8192);
  });
});
