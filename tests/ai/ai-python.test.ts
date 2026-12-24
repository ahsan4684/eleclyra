import { describe, expect, it } from 'vitest';
import { buildSystemPrompt } from '../../src/ai/aiContext.ts';
import { buildDocumentFromSpec, documentToSpec, parseAiReply, type AiCircuitSpec } from '../../src/ai/aiSpec.ts';

const board = (type: string): AiCircuitSpec => ({ parts: [{ id: 'u1', type }], nets: [] });
const BLINK = 'from machine import Pin\nimport time\nled = Pin(13, Pin.OUT)\nwhile True:\n    led.toggle()\n    time.sleep(0.5)\n';

describe('MicroPython in AI replies', () => {
  it.each(['python', 'MicroPython'])('reads language "%s"', (language) => {
    const r = parseAiReply(JSON.stringify({ code: [{ target: 'u1', language, source: BLINK }] }));
    expect('reply' in r && r.reply.code?.[0]?.language).toBe('python');
  });

  it.each(['mcu_rv32', 'mcu_avr', 'mcu_rp2040'])('loads the program on %s and reads it back', (type) => {
    const built = buildDocumentFromSpec(board(type), [{ target: 'u1', language: 'python', source: BLINK }]);
    expect(built.errors).toEqual([]);
    const props = built.document!.components[0]!.props;
    expect(props.python).toBe(BLINK);
    expect(props.mode).toBe('c');
    expect(props.code).toContain('void ');
    expect(documentToSpec(built.document!).code).toEqual([{ target: 'u1', language: 'python', source: BLINK }]);
  });

  it('rejects bad Python and Python for an FPGA', () => {
    const build = (type: string, source: string) => buildDocumentFromSpec(board(type), [{ target: 'u1', language: 'python', source }]);
    const bad = build('mcu_avr', 'while True\n    pass\n');
    expect(bad.document).toBeUndefined();
    expect(bad.errors[0]).toMatch(/^Code for u1, line \d+: /);
    expect(build('fpga', BLINK).errors[0]).toMatch(/not MicroPython/);
  });

  it('tells the AI about MicroPython', () => {
    expect(buildSystemPrompt()).toContain('language "python"');
  });
});
