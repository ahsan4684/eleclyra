import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'src/**/*.test.ts',
      'tests/engine/**/*.test.ts',
      'tests/workbench/**/*.test.ts',
      'tests/security/**/*.test.ts',
      'tests/ai/**/*.test.ts',
    ],
    exclude: ['tests/e2e/**', 'node_modules/**', 'dist/**'],
    testTimeout: 5000,
    hookTimeout: 5000,
  },
});
