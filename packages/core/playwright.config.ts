import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './test',
  testMatch: /test\/(tier2|tier3)\/.*\.spec\.ts/,
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    viewport: { width: 1280, height: 800 },
  },
  webServer: {
    command: 'pnpm dev',
    url: 'http://localhost:5173/test/harness/index.html',
    reuseExistingServer: !process.env['CI'],
    timeout: 30_000,
  },
});
