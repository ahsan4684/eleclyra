import { describe, expect, it } from 'vitest';
import { expandCustomSubcircuits } from '../../src/engine/customIc/expand.ts';
import { parseCustomIcFile } from '../../src/engine/customIc/packager.ts';
import type { CustomIcDefinition } from '../../src/engine/customIc/types.ts';
import { compileVerilog } from '../../src/engine/fpga/verilog.ts';
import type { PlacedComponent } from '../../src/engine/types.ts';
import { LIMITS } from '../../src/security/limits.ts';
import { sanitizeSvgMarkup } from '../../src/security/safeJson.ts';
import { isValidWorkerInMessage } from '../../src/security/workerMessages.ts';
import { parseCircuitFile } from '../../src/types/circuit.ts';

const circuit = (extra: Record<string, unknown>) => JSON.stringify({ components: [], wires: [], ...extra });
const ic = (extra: Record<string, unknown>) =>
  JSON.stringify({ name: 'X', pins: [{ id: 'a', label: 'A' }], ...extra });

describe('hostile .circuit.json / .ic.json', () => {
  it.each([
    '{"components":[],"wires":[],"__proto__":{"polluted":1}}',
    '{"components":[{"type":"resistor","props":{"\\u005f_proto__":{"polluted":1}}}],"wires":[]}',
    '{"components":[],"wires":[],"customIcs":{"constructor":{"prototype":{"polluted":1}}}}',
  ])('rejects prototype pollution: %s', (json) => {
    expect(() => parseCircuitFile(json)).toThrow(/forbidden key/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('drops inherited names used as lookup keys', () => {
    const { document } = parseCircuitFile(circuit({ components: [{ type: 'resistor', props: { deviceId: 'toString' } }] }));
    expect(document.components[0]!.props.deviceId).toBeUndefined();
  });

  it('rejects inherited names as component types', () => {
    expect(() => parseCircuitFile(circuit({ components: [{ type: 'toString' }] }))).toThrow(/Unsupported/);
  });

  it('rejects deeply nested and oversized documents', () => {
    const deep = '{"components":[],"wires":[],"x":' + '['.repeat(500) + ']'.repeat(500) + '}';
    expect(() => parseCircuitFile(deep)).toThrow(/nested too deeply/);
    expect(() => parseCustomIcFile(' '.repeat(LIMITS.maxIcFileChars + 1))).toThrow(/too large/);
    const many = Array.from({ length: LIMITS.maxWirePoints + 1 }, () => ({ x: 0, y: 0 }));
    expect(() => parseCircuitFile(circuit({ wires: [{ points: many }] }))).toThrow(/Too many/);
  });

  it('survives null entries and neutralises markup, colours, ids and non-finite numbers', () => {
    const { document } = parseCircuitFile(
      circuit({
        components: [null, { type: 'resistor', id: '"><img src=x>', x: 1e999, label: 'R‮1', props: { a: { b: 1 } } }],
        wires: [{ points: [null, { x: 0, y: 0 }, { x: 20, y: 0 }] }],
        probes: [null, { color: 'url(https://evil.test/)', vDiv: 'x' }],
      }),
    );
    const comp = document.components[0]!;
    expect(comp.id).not.toMatch(/[<>"]/);
    expect(Number.isFinite(comp.x)).toBe(true);
    expect(comp.label).toBe('R1');
    expect(comp.props.a).toBeUndefined();
    expect(document.probes[0]).toMatchObject({ color: '#00f0ff', vDiv: 2 });
  });

  it.each([
    '<svg onload="alert(1)"></svg>',
    '<svg><script>alert(1)</script></svg>',
    '<svg><a href="javascript:alert(1)"><text>x</text></a></svg>',
    '<svg><foreignObject><iframe src="https://evil.test"/></foreignObject></svg>',
    '<svg><rect fill="url(https://evil.test/p)"/></svg>',
  ])('replaces a malicious symbol: %s', (svg) => {
    expect(sanitizeSvgMarkup(svg)).toBeNull();
    const parsed = parseCustomIcFile(ic({ symbolSvg: svg, accentColor: '"/><script>x</script>' }));
    expect(parsed.symbolSvg).not.toMatch(/<script|javascript:|onload|iframe|evil/i);
  });

  it('rejects oversized scripts and unknown parts inside subcircuits', () => {
    const source = 'x'.repeat(LIMITS.maxScriptSourceChars + 1);
    expect(() => parseCustomIcFile(ic({ script: { source } }))).toThrow(/too large/);
    expect(() =>
      parseCustomIcFile(ic({ subcircuit: { components: [{ type: 'evil' }], wires: [], portBindings: [] } })),
    ).toThrow(/Unsupported/);
  });

  it('caps a nested-subcircuit expansion bomb', () => {
    const inst = (i: number, id: string): PlacedComponent => ({
      id: `c${i}`, type: 'custom_ic', label: 'U', x: 0, y: 0, rotation: 0, props: { customIcId: id },
    });
    const level = (id: string): CustomIcDefinition => ({
      ...parseCustomIcFile(ic({ brainMode: 'subcircuit' })),
      subcircuit: { components: Array.from({ length: 500 }, (_, i) => inst(i, id)), wires: [], portBindings: [] },
    });
    // 500^4 parts if unbounded
    const out = expandCustomSubcircuits([inst(0, 'bomb')], [], { bomb: level('bomb') });
    expect(out.flatComponents.length).toBeLessThanOrEqual(LIMITS.maxExpandedComponents);
  });

  it('rejects a billion-bit Verilog vector instead of looping over it', () => {
    const result = compileVerilog('module m(input [1000000000:0] a, output b); assign b = a; endmodule');
    expect(JSON.stringify(result)).toMatch(/out of bounds/);
  });

  it('drops malformed worker messages', () => {
    for (const bad of [null, 'x', { type: 'eval' }, { type: 'set_speed', speed: NaN }, { type: 'load_circuit' }]) {
      expect(isValidWorkerInMessage(bad)).toBe(false);
    }
  });
});
