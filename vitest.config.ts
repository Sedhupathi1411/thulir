import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Starting PGlite, workerd or a CLI workspace takes seconds on a busy machine
    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: [
      'packages/**/src/**/*.test.ts',
      'packages/**/tests/**/*.test.ts',
      'examples/**/src/**/*.test.ts',
      'examples/*.test.ts',
    ],
    // Needs its own database: examples/tutorials.test.ts creates one and runs it
    exclude: ['**/node_modules/**', 'examples/shop/**'],
  },
});
