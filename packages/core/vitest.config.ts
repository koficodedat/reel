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
    exclude: ['test/tier2/**', 'test/tier3/**', 'test/recording/**', 'node_modules/**'],
    setupFiles: ['test/setup/idb.ts'],
    fakeTimers: {
      // Exclude setImmediate so fake-indexeddb (which uses setImmediate for scheduling)
      // continues to work correctly when vi.useFakeTimers() is active in tests.
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
    },
  },
});
