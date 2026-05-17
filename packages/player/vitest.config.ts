import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    pool: 'forks',
    setupFiles: ['test/setup.ts'],
    environmentMatchGlobs: [
      ['test/integration/**', 'jsdom'],
      ['test/unit/**', 'node'],
    ],
  },
});
