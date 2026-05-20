import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    pool: 'forks',
    environment: 'jsdom',
    setupFiles: ['test/setup.ts'],
  },
});
