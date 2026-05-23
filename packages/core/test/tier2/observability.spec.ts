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

  test('URL redaction: token param is removed from captured network-request URLs', async ({ page }) => {
    // We inject a spy dispatcher into globalDispatchers (the fan-out set that emit() iterates)
    // to capture the actual network-request event payload produced by the recorder's fetch wrapper.
    // The recorder calls redactUrl() on the URL before emitting the event, so the spy sees
    // the already-redacted URL — giving us a direct, synchronous verification path.
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      // Import globalDispatchers from the dispatcher module via Vite's dev server
      const { globalDispatchers } = await import('/src/dispatcher.ts') as {
        globalDispatchers: Set<{ active: boolean; record(e: Record<string, unknown>): void }>;
      };

      const capturedNetworkEvents: Array<{ url?: string }> = [];
      const spyDispatcher = {
        active: true,
        record(event: Record<string, unknown>): void {
          if (event.type === 'network-request') {
            capturedNetworkEvents.push({ url: event.url as string | undefined });
          }
        },
      };
      globalDispatchers.add(spyDispatcher);

      const recorder = createRecorder({
        privacy: { redactUrlParams: ['token'] },
      });
      await recorder.start();
      await fetch('/test/harness/index.html?token=supersecret&page=1').catch(() => {});
      await recorder.stop();

      globalDispatchers.delete(spyDispatcher);

      return {
        events: capturedNetworkEvents,
        eventCount: capturedNetworkEvents.length,
      };
    });

    expect(result.eventCount).toBeGreaterThanOrEqual(1);
    // Every captured network-request URL must NOT contain the raw token value
    for (const event of result.events) {
      expect(event.url ?? '').not.toContain('supersecret');
    }
    // The non-secret param should still be present (redaction is param-specific)
    const hasPage = result.events.some(e => (e.url ?? '').includes('page=1'));
    expect(hasPage).toBe(true);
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
