import { describe, expect, it } from 'vitest';
import { buildDocumentFromSpec, parseAiReply, type AiCircuitSpec } from '../../src/ai/aiSpec.ts';

const board = (type: string): AiCircuitSpec => ({ parts: [{ id: 'u1', type }], nets: [] });

describe('AI reply validation (mocked replies)', () => {
  it('finds the JSON after an earlier code block', () => {
    const r = parseAiReply('The sketch:\n```c\nvoid setup(){}\n```\nAnd the reply:\n```json\n{"code":[{"target":"u1","source":"x"}]}\n```');
    expect('reply' in r && r.reply.code?.[0]?.target).toBe('u1');
  });

  it.each(['mcu_rv32', 'mcu_avr', 'mcu_rp2040'])('accepts good code and explains bad code on %s', (type) => {
    const build = (source: string) => buildDocumentFromSpec(board(type), [{ target: 'u1', language: 'c', source }]);
    expect(build('void setup(){ pinMode(13, OUTPUT); }\nvoid loop(){}').errors).toEqual([]);
    const bad = build('void setup(){}\nvoid loop(){ undeclared = 1; }');
    expect(bad.document).toBeUndefined();
    expect(bad.errors[0]).toMatch(/^Code for u1, line \d+: /);
  });

  it('rejects broken Verilog', () => {
    const r = buildDocumentFromSpec(board('fpga'), [{ target: 'u1', language: 'verilog', source: 'module m(; endmodule' }]);
    expect(r.errors[0]).toMatch(/^Code for u1, line/);
  });

  it('reads "4.7k" as a number and names a setting it cannot read', () => {
    const r = (resistance: string) => buildDocumentFromSpec({ parts: [{ id: 'r1', type: 'resistor', props: { resistance } }], nets: [] });
    expect(r('4.7k').document!.components[0]!.props.resistance).toBe(4700);
    expect(r('lots').errors[0]).toMatch(/"resistance" must be a plain number/);
    expect(r('1M').errors).toHaveLength(1);
  });
});
