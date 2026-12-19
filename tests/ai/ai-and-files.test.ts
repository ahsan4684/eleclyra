import { describe, expect, it } from 'vitest';
import { askClaude } from '../../src/ai/anthropicClient.ts';
import { buildPartReference, buildSystemPrompt } from '../../src/ai/aiContext.ts';
import { buildDocumentFromSpec, documentToSpec, parseAiReply, type AiCircuitSpec } from '../../src/ai/aiSpec.ts';
import { COMPONENT_CATALOG } from '../../src/engine/catalog.ts';
import { compileNetlist } from '../../src/engine/netlist.ts';
import { deleteFile, listFiles, renameFile, saveFile } from '../../src/files/fileLibrary.ts';
import type { ComponentType } from '../../src/engine/types.ts';

const pin = (type: ComponentType, i: number) => COMPONENT_CATALOG[type].pins[i]!.id;

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

const BLINK: AiCircuitSpec = {
  name: 'LED blink',
  parts: [
    { id: 'u1', type: 'mcu_rv32', label: 'U1' },
    { id: 'r1', type: 'resistor', props: { resistance: 330 } },
    { id: 'd1', type: 'led' },
    { id: 'g1', type: 'ground' },
  ],
  nets: [
    { name: 'sig', pins: [['u1', 'd13'], ['r1', pin('resistor', 0)]] },
    { name: 'led', pins: [['r1', pin('resistor', 1)], ['d1', pin('led', 0)]] },
    { name: 'gnd', pins: [['d1', pin('led', 1)], ['u1', 'gnd'], ['g1', pin('ground', 0)]] },
  ],
};

describe('AI reply parsing', () => {
  const circuitJson = JSON.stringify({ explanation: 'ok', circuit: BLINK, code: [{ target: 'u1', language: 'c', source: 'void setup(){}\nvoid loop(){}' }] });

  it('reads a reply wrapped in prose and a code fence', () => {
    const r = parseAiReply(`Sure! Here you go:\n\`\`\`json\n${circuitJson}\n\`\`\`\nHope that helps.`);
    expect('reply' in r && r.reply.circuit?.parts).toHaveLength(4);
    expect('reply' in r && r.reply.code?.[0]?.target).toBe('u1');
  });

  it('reads bare JSON and rejects nonsense with a readable message', () => {
    expect('reply' in parseAiReply(circuitJson)).toBe(true);
    expect(parseAiReply('I cannot do that.')).toHaveProperty('error');
    expect(parseAiReply('{"explanation":"x"}')).toHaveProperty('error');
    expect(parseAiReply('{"circuit":{"parts":[{"id":"a"}],"nets":[{"pins":[["a","b c"]]}]}}')).toHaveProperty('error');
  });

  it('refuses a reply that carries prototype-pollution keys and ignores odd setting names', () => {
    expect(parseAiReply('{"circuit":{"parts":[{"id":"r1","type":"resistor","props":{"__proto__":{"x":1}}}],"nets":[]}}')).toHaveProperty('error');
    const r = parseAiReply('{"circuit":{"parts":[{"id":"r1","type":"resistor","props":{"bad key":1,"resistance":5}}],"nets":[]}}');
    expect('reply' in r && Object.keys(r.reply.circuit!.parts[0]!.props!)).toEqual(['resistance']);
  });
});

describe('building a circuit from parts and nets', () => {
  it('places, routes and connects exactly the nets that were asked for', () => {
    const built = buildDocumentFromSpec(BLINK, [{ target: 'u1', language: 'c', source: 'void setup(){}\nvoid loop(){}' }]);
    expect(built.errors).toEqual([]);
    const doc = built.document!;
    expect(doc.components).toHaveLength(4);
    expect(String(doc.components.find((c) => c.id === 'u1')!.props.code)).toContain('void loop');
    const net = compileNetlist(doc.components, doc.wires);
    for (const n of BLINK.nets) {
      expect(new Set(n.pins.map(([c, p]) => net.pinToNode[`${c}:${p}`])).size, n.name).toBe(1);
    }
    expect(new Set(BLINK.nets.map((n) => net.pinToNode[`${n.pins[0]![0]}:${n.pins[0]![1]}`])).size).toBe(3);
  });

  it('explains every mistake instead of building half a circuit', () => {
    const bad = buildDocumentFromSpec({
      parts: [{ id: 'a', device: 'no_such_chip' }, { id: 'r1', type: 'resistor' }, { id: 'r1', type: 'resistor' }, { id: 'b', type: 'resistor' }],
      nets: [{ pins: [['b', 'zz'], ['ghost', 'a']] }, { pins: [['b', 'a'], ['b', 'b']] }, { pins: [['b', 'a'], ['b', 'b']] }],
    });
    expect(bad.document).toBeUndefined();
    const text = bad.errors.join('\n');
    expect(text).toMatch(/no device "no_such_chip"/);
    expect(text).toMatch(/used twice/);
    expect(text).toMatch(/no pin "zz"/);
    expect(text).toMatch(/no part "ghost"/);
    expect(text).toMatch(/in two nets/);
  });

  it('round-trips: the current circuit described as parts and nets builds back to the same connections', () => {
    const doc = buildDocumentFromSpec(BLINK).document!;
    const { spec } = documentToSpec(doc);
    expect(spec.parts.map((p) => p.id).sort()).toEqual(['d1', 'g1', 'r1', 'u1']);
    const again = buildDocumentFromSpec(spec);
    expect(again.errors).toEqual([]);
    const net = compileNetlist(again.document!.components, again.document!.wires);
    expect(net.pinToNode['u1:d13']).toBe(net.pinToNode[`r1:${pin('resistor', 0)}`]);
    expect(net.pinToNode['u1:d13']).not.toBe(net.pinToNode['u1:gnd']);
  });

  it('knows the real parts: the reference lists boards, devices and basic parts', () => {
    const ref = buildPartReference();
    expect(ref).toContain('esp32_wroom32');
    expect(ref).toContain('w25q64');
    expect(ref).toMatch(/^resistor \|/m);
    expect(buildSystemPrompt().length).toBeLessThan(160_000);
  });
});

describe('Claude API call', () => {
  const ok = (text: string) => async () => new Response(JSON.stringify({ content: [{ type: 'text', text }], stop_reason: 'end_turn' }), { status: 200 });
  const base = { apiKey: 'sk-ant-' + 'x'.repeat(30), model: 'claude-sonnet-5-5', system: 's', user: 'u' };

  it('sends the key only in the header and returns the text', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const text = await askClaude({
      ...base,
      fetchImpl: (async (url: string, init: RequestInit) => {
        seen = { url, init };
        return ok('hello')();
      }) as unknown as typeof fetch,
    });
    expect(text).toBe('hello');
    expect(seen!.url).toBe('https://api.anthropic.com/v1/messages');
    expect((seen!.init.headers as Record<string, string>)['x-api-key']).toBe(base.apiKey);
    expect(String(seen!.init.body)).not.toContain(base.apiKey);
    expect(seen!.init.credentials).toBe('omit');
  });

  it('turns failures into readable messages', async () => {
    const status = (code: number) => (async () => new Response('{"error":{"message":"nope"}}', { status: code })) as unknown as typeof fetch;
    await expect(askClaude({ ...base, fetchImpl: status(401) })).rejects.toThrow(/key was refused/);
    await expect(askClaude({ ...base, fetchImpl: status(429) })).rejects.toThrow(/credit|many requests/);
    await expect(askClaude({ ...base, apiKey: 'short' })).rejects.toThrow(/API key/);
    await expect(askClaude({ ...base, fetchImpl: (async () => { throw new TypeError('x'); }) as unknown as typeof fetch })).rejects.toThrow(/internet/);
  });
});

describe('saved circuits (Files)', () => {
  it('saves, replaces by name, renames and deletes', () => {
    const s = memoryStorage();
    const a = saveFile(s, 'Blinker', '{"a":1}');
    expect(a.ok).toBe(true);
    saveFile(s, 'Other', '{"b":1}');
    saveFile(s, 'blinker', '{"a":2}'); // same name (any case) replaces
    const files = listFiles(s);
    expect(files.map((f) => f.name).sort()).toEqual(['Other', 'blinker']);
    expect(files.find((f) => f.name === 'blinker')!.json).toBe('{"a":2}');
    const id = files.find((f) => f.name === 'Other')!.id;
    expect(renameFile(s, id, 'Renamed')).toBe(true);
    expect(renameFile(s, id, 'BLINKER')).toBe(false); // name taken
    expect(deleteFile(s, id)).toBe(true);
    expect(deleteFile(s, id)).toBe(false);
    expect(listFiles(s).map((f) => f.name)).toEqual(['blinker']);
  });

  it('refuses to overflow the browser storage and survives junk data', () => {
    const s = memoryStorage();
    const big = saveFile(s, 'Huge', 'x'.repeat(4_000_000));
    expect(big.ok).toBe(false);
    s.setItem('eleclyra.files.v1', '{"not":"a list"}');
    expect(listFiles(s)).toEqual([]);
    s.setItem('eleclyra.files.v1', '[{"id":1},{"id":"a","name":"n","savedAt":"t","json":"{}"}]');
    expect(listFiles(s)).toHaveLength(1);
  });
});
