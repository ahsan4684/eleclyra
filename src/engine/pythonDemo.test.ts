import { expect, it } from 'vitest';
import { compilePython } from '../python/compile.ts';
import { PYTHON_BLINK_DEMO_C, PYTHON_BLINK_DEMO_PY } from './protocolPresets.ts';

it('stored Python demo code matches the compiler', () => {
  expect(PYTHON_BLINK_DEMO_C).toBe(compilePython(PYTHON_BLINK_DEMO_PY, 'rv32im').code);
});
