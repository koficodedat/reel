import { test, expect } from '@playwright/test';

test.describe('Two recorders on the same page — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('two recorders operate independently', async ({ page }) => {
    const results = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');

      const rA = createRecorder({ worker: { strategy: 'inline-blob' } });
      const rB = createRecorder({ worker: { strategy: 'inline-blob' } });

      // Case 1: both reach 'recording' after start
      await rA.start();
      await rB.start();
      const bothRecording = rA.getState() === 'recording' && rB.getState() === 'recording';

      // Case 2: stopping A leaves B in 'recording'
      await rA.stop();
      const aStoppedBRecording = rA.getState() === 'stopped' && rB.getState() === 'recording';

      // Case 3: track() is isolated per recorder instance
      // Restart A as rA2 so we can test live isolation with two active recorders.
      const rA2 = createRecorder({ worker: { strategy: 'inline-blob' } });
      await rA2.start();
      rA2.track('a-event');
      rB.track('b-event');
      const a2Stats = rA2.getStats();
      const bStats = rB.getStats();
      // eventCountByType.custom is incremented only by track() calls; eventCount also
      // includes the DOM snapshot so eventCount !== 1 after a single track() call.
      const isolated =
        a2Stats.eventCountByType.custom === 1 && bStats.eventCountByType.custom === 1;

      // Case 4: stopping both reaches 'stopped'
      await rA2.stop();
      await rB.stop();
      const bothStopped = rA2.getState() === 'stopped' && rB.getState() === 'stopped';

      return { bothRecording, aStoppedBRecording, isolated, bothStopped };
    });

    expect(results.bothRecording).toBe(true);
    expect(results.aStoppedBRecording).toBe(true);
    expect(results.isolated).toBe(true);
    expect(results.bothStopped).toBe(true);
  });

  test('two recorders produce distinct session IDs and both export as valid SREC files', async ({ page }) => {
    // DOM mutations fan-out to all active dispatchers (both recorders see the same DOM).
    // What MUST hold: session IDs are unique and each session is independently exportable.
    //
    // Note: the inline-blob worker is a SAB-protocol stub that does not write to IDB.
    // We obtain each sessionId from getStats() after start(), seed the IDB with finalized
    // session records directly, then verify each can be independently exported as SREC.
    const sessions = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const { openDB, upsertSession, writeChunk } = await import('/src/storage/idb.ts');

      const rA = createRecorder({ worker: { strategy: 'inline-blob' } });
      await rA.start();
      const sessionIdA = rA.getStats().sessionId!;

      const rB = createRecorder({ worker: { strategy: 'inline-blob' } });
      await rB.start();
      const sessionIdB = rB.getStats().sessionId!;

      // Seed both sessions into IDB with stoppedAt so exportSession() can work.
      // The real worker.ts would do this via EventStore.close(); the stub does not.
      const db = await openDB();
      const now = Date.now();
      await upsertSession(db, { sessionId: sessionIdA, startedAt: now - 2000, url: location.href, stoppedAt: now });
      await writeChunk(db, sessionIdA, 0, new Uint8Array([0x01, 0x02, 0x03]));
      await upsertSession(db, { sessionId: sessionIdB, startedAt: now - 1000, url: location.href, stoppedAt: now });
      await writeChunk(db, sessionIdB, 0, new Uint8Array([0x01, 0x02, 0x03]));
      db.close();

      await rA.stop();
      await rB.stop();

      const bytesA = await rA.exportSession(sessionIdA);
      const bytesB = await rB.exportSession(sessionIdB);

      return {
        sessionIdA,
        sessionIdB,
        magicA: Array.from(bytesA.slice(0, 4)),
        magicB: Array.from(bytesB.slice(0, 4)),
        byteLengthA: bytesA.byteLength,
        byteLengthB: bytesB.byteLength,
      };
    });

    // Each recorder must have a distinct UUID session ID
    expect(sessions.sessionIdA).toHaveLength(36);
    expect(sessions.sessionIdB).toHaveLength(36);
    expect(sessions.sessionIdA).not.toBe(sessions.sessionIdB);

    // Both sessions must export as valid SREC files
    const SREC_MAGIC = [0x53, 0x52, 0x45, 0x43];
    expect(sessions.magicA).toEqual(SREC_MAGIC);
    expect(sessions.magicB).toEqual(SREC_MAGIC);

    // Both files must be non-trivially sized (header + seeded chunk)
    expect(sessions.byteLengthA).toBeGreaterThan(50);
    expect(sessions.byteLengthB).toBeGreaterThan(50);
  });

  test('two recorders both capture the same DOM mutation in their own sessions', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');

      // Use the real worker for both so mutations flow through to IDB
      const rA = createRecorder({ worker: { strategy: 'external', url: '/src/worker/worker.ts' } });
      const rB = createRecorder({ worker: { strategy: 'external', url: '/src/worker/worker.ts' } });

      await rA.start();
      const sessionIdA = rA.getStats().sessionId!;

      await rB.start();
      const sessionIdB = rB.getStats().sessionId!;

      // Mutate the DOM while both recorders are active
      const p = document.createElement('p');
      p.id = 'mutation-probe';
      p.textContent = 'reel-isolation-probe-xyz789';
      document.body.appendChild(p);

      // Give the MutationObserver a tick to fire
      await new Promise(r => setTimeout(r, 50));

      await rA.stop();
      await rB.stop();

      const bytesA = await rA.exportSession(sessionIdA);
      const bytesB = await rB.exportSession(sessionIdB);

      const textA = new TextDecoder().decode(bytesA);
      const textB = new TextDecoder().decode(bytesB);

      p.remove();

      return {
        sessionIdA,
        sessionIdB,
        aContainsProbe: textA.includes('reel-isolation-probe-xyz789'),
        bContainsProbe: textB.includes('reel-isolation-probe-xyz789'),
      };
    });

    // Session IDs must be distinct
    expect(result.sessionIdA).not.toBe(result.sessionIdB);
    // Both sessions must independently contain the mutation
    expect(result.aContainsProbe).toBe(true);
    expect(result.bContainsProbe).toBe(true);
  });
});
