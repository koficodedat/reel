import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  test: {
    environment: 'node',
    pool: 'forks',
    exclude: ['test/tier2/**', 'test/recording/**', 'node_modules/**'],
    setupFiles: ['test/setup/idb.ts'],
  },
});
