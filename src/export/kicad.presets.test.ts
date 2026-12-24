import { describe, expect, it } from 'vitest';
import { PRESET_CIRCUITS } from '../engine/presets.ts';
import { exportKicadNetlist } from '../interchange/kicadExport.ts';

/** Checks S-expression structure: balanced parens outside quoted strings, and no raw control characters in strings. */
function checkSexpr(text: string): void {
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inStr) {
      if (ch === '\\') i++;
      else if (ch === '"') inStr = false;
      else if (ch.charCodeAt(0) < 0x20) throw new Error(`control character inside string at ${i}`);
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth < 0) throw new Error(`unbalanced ')' at ${i}`);
    }
  }
  expect(inStr).toBe(false);
  expect(depth).toBe(0);
}

describe('KiCad netlist export is well-formed for every preset', () => {
  PRESET_CIRCUITS.forEach((preset, i) => {
    it(`preset ${i} ${preset.document.name}`, () => {
      const { text } = exportKicadNetlist(preset.document, new Date(0));
      expect(text.startsWith('(export (version ')).toBe(true);
      checkSexpr(text);
      expect(text).toContain('(components');
      expect(text).toContain('(nets');
      const refs = [...text.matchAll(/\(comp \(ref "([^"]*)"\)/g)].map((m) => m[1]);
      expect(new Set(refs).size).toBe(refs.length);
      const codes = [...text.matchAll(/\(net \(code "(\d+)"\)/g)].map((m) => m[1]);
      expect(new Set(codes).size).toBe(codes.length);
    });
  });
});
