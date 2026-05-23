import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      // Makes @reel/player importable from test harness pages served by the Vite dev server.
      '@reel/player': new URL('../player/src/index.ts', import.meta.url).pathname,
      // Makes @reel/core importable from player worker code served via /@fs/ paths.
      '@reel/core': new URL('./src/index.ts', import.meta.url).pathname,
    },
  },
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
    fs: {
      // Allow Vite to serve files from the monorepo root so @reel/player source is accessible.
      allow: ['../..'],
    },
  },
  test: {
    environment: 'node',
    pool: 'forks',
    exclude: ['test/tier2/**', 'test/tier3/**', 'test/recording/**', 'node_modules/**'],
  },
});
