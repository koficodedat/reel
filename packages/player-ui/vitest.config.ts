import { defineConfig } from 'vitest/config';
import path from 'path';
export default defineConfig({
  resolve: {
    alias: {
      '@reel/player': path.resolve(__dirname, '../player/src/index.ts'),
    },
  },
  test: {
    pool: 'forks',
    environment: 'jsdom',
    setupFiles: ['test/setup.ts'],
  },
});
