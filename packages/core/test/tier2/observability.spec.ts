import { test, expect } from '@playwright/test';

test.describe('Observability capture — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('fetch() during recording increments network-request eventCount', async ({ page }) => {
    const stats = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({});
      await recorder.start();
      // Fire a fetch — the interceptor wraps the global fetch
      // Use a relative URL so we don't depend on external network access
      await fetch('/test/harness/index.html').catch(() => {});
      const s = recorder.getStats();
      await recorder.stop();
      return s;
    });

    expect(stats.eventCountByType['network-request']).toBeGreaterThanOrEqual(1);
  });

  test('console.warn() during recording increments console eventCount', async ({ page }) => {
    const stats = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({});
      await recorder.start();
      console.warn('[reel-test] observability check');
      const s = recorder.getStats();
      await recorder.stop();
      return s;
    });

    expect(stats.eventCountByType['console']).toBeGreaterThanOrEqual(1);
  });

  test('window error event during recording increments error eventCount', async ({ page }) => {
    const stats = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({});
      await recorder.start();
      window.dispatchEvent(new ErrorEvent('error', {
        message: 'reel-test synthetic error',
        error: new Error('reel-test synthetic error'),
      }));
      const s = recorder.getStats();
      await recorder.stop();
      return s;
    });

    expect(stats.eventCountByType['error']).toBeGreaterThanOrEqual(1);
  });

  test('redactUrlParams: token value is absent from the recorded SREC payload', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({
        worker: { strategy: 'external', url: '/src/worker/worker.ts' },
        privacy: { redactUrlParams: ['token'] },
      });
      await recorder.start();
      const sessionId = recorder.getStats().sessionId!;
      // Fire a fetch with a sensitive token in the URL
      await fetch('/test/harness/index.html?token=supersecret&page=1').catch(() => {});
      // Add a small delay to ensure the worker has time to process
      await new Promise((r) => setTimeout(r, 100));
      await recorder.stop();

      // Export SREC and scan raw bytes for the sensitive string
      const bytes = await recorder.exportSession(sessionId);
      const text = new TextDecoder().decode(bytes);

      const eventCount = recorder.getStats().eventCountByType['network-request'] ?? 0;
      const containsToken = text.includes('supersecret');
      // The URL.toString() encodes special characters, so [REDACTED] becomes %5BREDACTED%5D
      const containsRedacted = text.includes('[REDACTED]') || text.includes('%5BREDACTED%5D');

      return {
        eventCount,
        containsToken,
        containsRedacted,
      };
    });

    // Network-request events must still fire
    expect(result.eventCount).toBeGreaterThanOrEqual(1);
    // Sensitive value must NOT appear in the exported bytes
    expect(result.containsToken).toBe(false);
    // The redacted placeholder must appear instead (either literal or URL-encoded)
    expect(result.containsRedacted).toBe(true);
  });

  test('ignoreConsolePatterns suppresses matching console events', async ({ page }) => {
    const stats = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({
        observability: { ignoreConsolePatterns: [/\[analytics\]/] },
      });
      await recorder.start();
      console.log('[analytics] track page');      // matches → suppressed
      console.log('[reel-test] visible message'); // does NOT match → captured
      const s = recorder.getStats();
      await recorder.stop();
      return s;
    });

    expect(stats.eventCountByType['console']).toBe(1);
  });
});
