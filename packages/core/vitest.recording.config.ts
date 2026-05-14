import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['test/recording/**/*.test.ts'],
    passWithNoTests: true,
  },
});
