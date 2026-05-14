import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './test/tier2',
  use: {
    baseURL: 'http://localhost:5173',
  },
  webServer: {
    command: 'pnpm dev',
    url: 'http://localhost:5173/test/harness/index.html',
    reuseExistingServer: !process.env['CI'],
    timeout: 30_000,
  },
});
