import { test, expect } from '@playwright/test';

test.describe('Recorder DX APIs — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  // -------------------------------------------------------------------------
  // on('start')
  // -------------------------------------------------------------------------

  test("on('start') fires with { id, startTs, startAt } when recording begins", async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      return new Promise<{ id: string; startTs: number; startAt: number }>((resolve) => {
        const recorder = createRecorder({});
        recorder.on('start', (e) => resolve(e));
        recorder.start();
      });
    });

    expect(typeof result.id).toBe('string');
    expect(result.id).toHaveLength(36); // UUID v4
    expect(typeof result.startTs).toBe('number');
    expect(result.startTs).toBeGreaterThan(0);
    expect(typeof result.startAt).toBe('number');
    expect(result.startAt).toBeGreaterThan(0);
  });

  test("on('start') id matches getStats().sessionId", async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      let startId = '';
      const recorder = createRecorder({});
      recorder.on('start', (e) => { startId = e.id; });
      await recorder.start();
      return { startId, statsId: recorder.getStats().sessionId };
    });

    expect(result.startId).toBe(result.statsId);
  });

  // -------------------------------------------------------------------------
  // setLogLevel + on('log')
  // -------------------------------------------------------------------------

  test("setLogLevel('debug') causes on('log') to emit warn entries from stop-timeout", async ({ page }) => {
    // The recorder only emits log events for exceptional situations.
    // A stop-timeout (worker never sends worker-stopped) reliably produces a
    // 'warn' level 'worker-stop-timeout' log entry. With setLogLevel('debug'),
    // warn-and-above entries pass through.
    const logs = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      // Worker that stays alive (heartbeating) but never acknowledges stop,
      // so the stop timeout fires and the recorder emits a warn log.
      const src = `
        postMessage({ type: 'ready' });
        self.onmessage = function(e) {
          if (!e.data || e.data.type !== 'init') return;
          const header = new Int32Array(e.data.sab, 0, 16);
          Atomics.store(header, 3, Math.floor(performance.now()));
          setInterval(function() {
            Atomics.store(header, 3, Math.floor(performance.now()));
          }, 50);
        };
      `;
      const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
      const captured: Array<{ level: string; type: string }> = [];
      const recorder = createRecorder({
        worker: {
          strategy: 'provided',
          factory: () => new Worker(url),
          stopTimeoutMs: 200,
          heartbeatIntervalMs: 50,
          heartbeatTimeoutMs: 500,
        },
      });
      recorder.setLogLevel('debug');
      recorder.on('log', (entry) => captured.push({ level: entry.level, type: entry.type }));
      await recorder.start();
      // stop() will wait up to 200ms then fire a 'warn' log
      await new Promise<void>((resolve) => {
        recorder.on('stop', () => resolve());
        recorder.stop();
      });
      URL.revokeObjectURL(url);
      return captured;
    });

    // At least the worker-stop-timeout warn should have been captured
    expect(logs.length).toBeGreaterThan(0);
    const levels = logs.map((l) => l.level);
    expect(levels.some((l) => l === 'warn' || l === 'error')).toBe(true);
  });

  test("setLogLevel('error') suppresses debug and info entries", async ({ page }) => {
    const logs = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({});
      const captured: Array<{ level: string }> = [];
      recorder.setLogLevel('error');
      recorder.on('log', (entry) => captured.push({ level: entry.level }));
      await recorder.start();
      await recorder.stop();
      return captured;
    });

    // With level='error', only 'error' entries should fire
    const nonError = logs.filter((l) => l.level !== 'error');
    expect(nonError).toHaveLength(0);
  });

  test("setLogLevel('error') suppresses warn entries that fire at setLogLevel('debug')", async ({ page }) => {
    // Run two sessions: one at 'debug' level and one at 'error' level.
    // Both trigger a stop-timeout to produce a 'warn' log. The debug run should
    // capture the warn log, while the error run should suppress it,
    // proving filtering is real.
    const counts = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');

      async function countLogs(level: 'debug' | 'error'): Promise<number> {
        // Worker that stays alive but never acknowledges stop, causing timeout
        const src = `
          postMessage({ type: 'ready' });
          self.onmessage = function(e) {
            if (!e.data || e.data.type !== 'init') return;
            const header = new Int32Array(e.data.sab, 0, 16);
            Atomics.store(header, 3, Math.floor(performance.now()));
            setInterval(function() {
              Atomics.store(header, 3, Math.floor(performance.now()));
            }, 50);
          };
        `;
        const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
        const recorder = createRecorder({
          worker: {
            strategy: 'provided',
            factory: () => new Worker(url),
            stopTimeoutMs: 200,
            heartbeatIntervalMs: 50,
            heartbeatTimeoutMs: 500,
          },
        });
        let n = 0;
        recorder.setLogLevel(level);
        recorder.on('log', () => { n++; });
        await recorder.start();
        await new Promise<void>((resolve) => {
          recorder.on('stop', () => resolve());
          recorder.stop();
        });
        URL.revokeObjectURL(url);
        return n;
      }

      const debugCount = await countLogs('debug');
      const errorCount = await countLogs('error');
      return { debugCount, errorCount };
    });

    // With debug level, the 'warn' log from timeout is captured.
    expect(counts.debugCount).toBeGreaterThan(0);
    // With error level, 'warn' logs are suppressed, so no logs fire.
    expect(counts.errorCount).toBeLessThan(counts.debugCount);
  });

  // -------------------------------------------------------------------------
  // on('stats')
  // -------------------------------------------------------------------------

  test("on('stats') fires periodically with correct state and eventCount", async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({ statsIntervalMs: 150 });
      const snapshots: Array<{ state: string; eventCount: number }> = [];
      recorder.on('stats', (s) => snapshots.push({ state: s.state, eventCount: s.eventCount }));
      await recorder.start();
      recorder.track('ping');
      recorder.track('pong');
      await new Promise((r) => setTimeout(r, 400));
      await recorder.stop();
      return snapshots;
    });

    // At least 2 stats snapshots in 400ms with 150ms interval
    expect(result.length).toBeGreaterThanOrEqual(2);
    // All snapshots while recording should report state='recording'
    result.forEach((s) => expect(s.state).toBe('recording'));
    // Last snapshot before stop should have eventCount >= 2 (the two track() calls)
    const last = result[result.length - 1];
    expect(last.eventCount).toBeGreaterThanOrEqual(2);
  });

  // -------------------------------------------------------------------------
  // off()
  // -------------------------------------------------------------------------

  test("off() removes a stats handler — further stats ticks do not call it", async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({ statsIntervalMs: 100 });
      let callsBeforeOff = 0;
      let callsAfterOff = 0;
      const handler = () => { callsBeforeOff++; };
      const handler2 = () => { callsAfterOff++; };
      recorder.on('stats', handler);
      recorder.on('stats', handler2);
      await recorder.start();
      // Let both handlers accumulate ticks
      await new Promise((r) => setTimeout(r, 250));
      // Remove handler — reset counter so we only count post-off ticks
      recorder.off('stats', handler);
      callsBeforeOff = 0;
      // Let handler2 still receive ticks
      await new Promise((r) => setTimeout(r, 250));
      await recorder.stop();
      return { callsBeforeOff, callsAfterOff };
    });

    // handler was removed — must not fire again after off()
    expect(result.callsBeforeOff).toBe(0);
    // handler2 was NOT removed — must still fire
    expect(result.callsAfterOff).toBeGreaterThan(0);
  });

  test("off() with unknown handler is a no-op and returns the recorder (chainable)", async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({ statsIntervalMs: 100 });
      let fired = 0;
      const keepHandler = () => { fired++; };
      recorder.on('stats', keepHandler);
      // off() with a handler that was never registered — should be no-op
      const ret = recorder.off('stats', () => {});
      await recorder.start();
      await new Promise((r) => setTimeout(r, 250));
      await recorder.stop();
      // off() must return the recorder itself (chainable)
      return { sameRef: ret === recorder, fired };
    });

    expect(result.sameRef).toBe(true);
    // keepHandler was never removed — it should have fired at least once
    expect(result.fired).toBeGreaterThan(0);
  });

  // -------------------------------------------------------------------------
  // addMetadata
  // -------------------------------------------------------------------------

  test('addMetadata stores key-value pairs accessible via pagehide recovery path', async ({ page }) => {
    // addMetadata() stores key-value pairs in the recorder's in-memory metadata map.
    // The unload handler serializes this metadata to localStorage on pagehide so it
    // can be recovered on the next session start. We verify by triggering a simulated
    // pagehide (non-persisted) and reading the localStorage recovery marker.
    // Note: the in-memory map is also written to IDB on stop() via updateSessionMetadata;
    // however, the test environment uses a minimal inline-blob worker that does not open
    // IDB, so the localStorage path is the only verifiable persistence path here.
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({});
      recorder.addMetadata('userId', 'u-123');
      recorder.addMetadata('plan', 'pro');
      await recorder.start();
      const sessionId = recorder.getStats().sessionId!;

      // Wait briefly for at least one DOM snapshot event to accumulate in
      // the ShadowBuffer (UnloadHandler checks events.length > 0 before writing).
      await new Promise((r) => setTimeout(r, 50));

      // Trigger a simulated pagehide (non-persisted) so the UnloadHandler fires.
      window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));

      // Read the localStorage recovery marker written by the UnloadHandler.
      const raw = localStorage.getItem(`sr-recovery-${sessionId}`);
      if (!raw) return { found: false, marker: null };
      let marker: Record<string, unknown> | null = null;
      try { marker = JSON.parse(raw); } catch { /* leave null */ }
      return { found: true, marker };
    });

    expect(result.found).toBe(true);
    // Marker must be valid JSON
    expect(result.marker).not.toBeNull();
    // sessionId field must be present
    expect(result.marker!.sessionId).toBeTruthy();
    // metadata field is an object containing our exact keys
    const meta = result.marker!.metadata as Record<string, unknown> | undefined;
    expect(meta).toBeDefined();
    expect(meta!.userId).toBe('u-123');
    expect(meta!.plan).toBe('pro');
  });
});
