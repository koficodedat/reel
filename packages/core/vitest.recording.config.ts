import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['test/recording/**/*.test.ts'],
    setupFiles: ['test/recording/setup.ts'],
    passWithNoTests: true,
  },
});
