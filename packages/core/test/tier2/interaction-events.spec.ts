import { test, expect } from '@playwright/test';

test.describe('Interaction event capture — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('scroll event is captured and increments eventCountByType["scroll"]', async ({ page }) => {
    const stats = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({});
      await recorder.start();
      // Dispatch a scroll event on the window
      window.dispatchEvent(new Event('scroll'));
      // Small wait to let the event propagate through the synchronous listener
      await new Promise(r => setTimeout(r, 50));
      const s = recorder.getStats();
      await recorder.stop();
      return s;
    });

    expect(stats.eventCountByType['scroll']).toBeGreaterThanOrEqual(1);
  });

  test('pointer events are captured and increment eventCountByType["pointer"]', async ({ page }) => {
    // Add a real DOM element to dispatch pointer events on, since the pointer handler
    // checks composedPath()[0] instanceof Element and ignores window-target events.
    await page.evaluate(() => {
      const btn = document.createElement('button');
      btn.id = 'pointer-target';
      btn.style.cssText = 'position:fixed;top:0;left:0;width:200px;height:200px;';
      document.body.appendChild(btn);
    });

    const stats = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({});
      await recorder.start();

      const target = document.getElementById('pointer-target')!;
      // Dispatch pointer events on the DOM element so composedPath()[0] is an Element
      target.dispatchEvent(new PointerEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true, composed: true }));
      target.dispatchEvent(new PointerEvent('pointerup',   { clientX: 100, clientY: 100, bubbles: true, composed: true }));

      await new Promise(r => setTimeout(r, 50));
      const s = recorder.getStats();
      await recorder.stop();
      return s;
    });

    expect(stats.eventCountByType['pointer']).toBeGreaterThanOrEqual(1);
  });
});
