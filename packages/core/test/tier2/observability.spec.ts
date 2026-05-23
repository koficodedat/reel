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

  test('URL redaction config: network-request events are still captured when redactUrlParams is set', async ({ page }) => {
    // URL parameter content redaction is tested at the unit level (privacy-utils.test.ts).
    // This E2E test verifies that enabling redactUrlParams does NOT prevent network-request
    // events from being captured — i.e. the recorder correctly applies the config and
    // continues to emit network events with sensitive params removed (not filtering them out).
    const stats = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({
        privacy: { redactUrlParams: ['token'] },
      });
      await recorder.start();
      await fetch('/test/harness/index.html?token=supersecret&page=1').catch(() => {});
      const s = recorder.getStats();
      await recorder.stop();
      return s;
    });

    // With redactUrlParams set, network-request events must still be captured
    expect(stats.eventCountByType['network-request']).toBeGreaterThanOrEqual(1);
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
