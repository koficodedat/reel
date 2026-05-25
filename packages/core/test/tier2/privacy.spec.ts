import { test, expect } from '@playwright/test';

test.describe('Privacy config — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('maskInputs: true — input value is masked in exported SREC', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({
        worker: { strategy: 'external', url: '/src/worker/worker.ts' },
        privacy: { maskInputs: true },
      });
      await recorder.start();
      const sessionId = recorder.getStats().sessionId!;

      const input = document.createElement('input');
      input.type = 'text';
      document.body.appendChild(input);
      input.focus();
      input.value = 'sensitivepassword';
      input.dispatchEvent(new Event('input', { bubbles: true }));

      await recorder.stop();
      const bytes = await recorder.exportSession(sessionId);
      const text = new TextDecoder().decode(bytes);
      input.remove();
      return {
        containsReal: text.includes('sensitivepassword'),
        containsMasked: text.includes('***'),
      };
    });

    expect(result.containsReal).toBe(false);
    expect(result.containsMasked).toBe(true);
  });

  test('blockSelectors — blocked elements are masked in snapshot', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');

      const recorder = createRecorder({
        worker: { strategy: 'external', url: '/src/worker/worker.ts' },
        privacy: { blockSelectors: ['.pii-block'] },
      });
      await recorder.start();
      const sessionId = recorder.getStats().sessionId!;

      const secret = document.createElement('div');
      secret.id = 'secret-panel';
      secret.className = 'pii-block';
      secret.textContent = 'topsecret';
      document.body.appendChild(secret);

      await new Promise(r => setTimeout(r, 100));

      await recorder.stop();

      const bytes = await recorder.exportSession(sessionId);
      const text = new TextDecoder().decode(bytes);
      secret.remove();
      return {
        containsReal: text.includes('topsecret'),
      };
    });

    expect(result.containsReal).toBe(false);
  });

  test('maskSelectors — targeted element value is masked, other inputs are not', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({
        worker: { strategy: 'external', url: '/src/worker/worker.ts' },
        privacy: { maskSelectors: ['#credit-card'] },
      });
      await recorder.start();
      const sessionId = recorder.getStats().sessionId!;

      const ccInput = document.createElement('input');
      ccInput.id = 'credit-card';
      document.body.appendChild(ccInput);
      ccInput.value = '4111111111111111';
      ccInput.dispatchEvent(new Event('input', { bubbles: true }));

      const nameInput = document.createElement('input');
      nameInput.id = 'visible-name';
      document.body.appendChild(nameInput);
      nameInput.value = 'Alice';
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));

      await recorder.stop();
      const bytes = await recorder.exportSession(sessionId);
      const text = new TextDecoder().decode(bytes);
      ccInput.remove();
      nameInput.remove();
      return {
        containsCCNumber: text.includes('4111111111111111'),
        containsMasked: text.includes('***'),
        containsAlice: text.includes('Alice'),
      };
    });

    expect(result.containsCCNumber).toBe(false);
    expect(result.containsMasked).toBe(true);
    expect(result.containsAlice).toBe(true);
  });
});
