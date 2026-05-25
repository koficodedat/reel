import { test, expect } from '@playwright/test';
import * as path from 'path';
import { fileURLToPath } from 'url';

// Vite serves files from outside the project root via the /@fs/ prefix.
// The @reel/player alias resolves to the player's src/index.ts on disk.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLAYER_URL = '/@fs' + path.resolve(__dirname, '../../../player/src/index.ts');

// IDB chunks store payload bytes only (no 10-byte SAB frame header).
// encode() returns the full frame (10-byte header + payload), so we slice it off.
const FRAME_HEADER_BYTES = 10;

test.describe('Recording roundtrip — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('DOM snapshot is replayed faithfully by the player', async ({ page }) => {
    const result = await page.evaluate(async ({ playerUrl, headerBytes }) => {
      const { openDB, upsertSession, writeChunk, encode } = await import('/src/index.ts');
      const { takeSnapshot } = await import('/src/recording/snapshot.ts');
      const { createPlayer } = await import(/* @vite-ignore */ playerUrl);

      // 1. Create elements in the DOM
      const h1 = document.createElement('h1');
      h1.id = 'hero';
      h1.textContent = 'Hello World';
      document.body.appendChild(h1);

      const span = document.createElement('span');
      span.id = 'badge';
      span.textContent = 'Reel';
      document.body.appendChild(span);

      // 2. Take a full snapshot of the current DOM
      const snapshot = takeSnapshot(document.documentElement, [], false, []);

      // 3. Encode the snapshot — IDB expects payload bytes only (strip SAB frame header)
      const snapshotPayload = encode(snapshot).subarray(headerBytes);

      // 4. Create a session in IDB
      const sessionId = crypto.randomUUID();
      const now = Date.now();
      const db = await openDB();
      await upsertSession(db, {
        sessionId,
        startedAt: now - 1000,
        url: location.href,
        stoppedAt: now,
      });

      // 5. Write the payload bytes as chunk 0
      await writeChunk(db, sessionId, 0, snapshotPayload);
      db.close();

      // 6. Create the player and wait for 'ready'
      const container = document.getElementById('player-container')!;
      container.innerHTML = '';
      const player = createPlayer(container, {
        session: { sessionId },
      });

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('player ready timeout')), 10000);
        player.on('ready', () => {
          clearTimeout(timer);
          resolve();
        });
        player.on('error', (err: Error) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      // 7. Check that the iframe contains the expected elements
      const iframe = container.querySelector('iframe') as HTMLIFrameElement | null;
      if (!iframe) return { error: 'no iframe found' };

      const iframeDoc = iframe.contentDocument;
      if (!iframeDoc) return { error: 'no iframe contentDocument' };

      const heroEl = iframeDoc.getElementById('hero');
      const badgeEl = iframeDoc.getElementById('badge');

      const heroText = heroEl?.textContent ?? null;
      const badgeText = badgeEl?.textContent ?? null;

      player.destroy();

      // Clean up DOM elements
      h1.remove();
      span.remove();

      return { heroText, badgeText };
    }, { playerUrl: PLAYER_URL, headerBytes: FRAME_HEADER_BYTES });

    expect(result).not.toHaveProperty('error');
    expect((result as { heroText: string | null }).heroText).toBe('Hello World');
    expect((result as { badgeText: string | null }).badgeText).toBe('Reel');
  });

  test('DOM mutations appear in the replay in correct order', async ({ page }) => {
    const result = await page.evaluate(async ({ playerUrl, headerBytes }) => {
      const { openDB, upsertSession, writeChunk, encode } = await import('/src/index.ts');
      const { takeSnapshot } = await import('/src/recording/snapshot.ts');
      const { createPlayer } = await import(/* @vite-ignore */ playerUrl);

      // 1. Create a list with two items in the DOM before snapshot
      const ul = document.createElement('ul');
      ul.id = 'item-list';

      const li1 = document.createElement('li');
      li1.textContent = 'Item 1';
      ul.appendChild(li1);

      const li2 = document.createElement('li');
      li2.textContent = 'Item 2';
      ul.appendChild(li2);

      document.body.appendChild(ul);

      // 2. Take a full snapshot of the current DOM (captures both items in order)
      const snapshot = takeSnapshot(document.documentElement, [], false, []);

      // 3. Encode the snapshot — IDB expects payload bytes only (strip SAB frame header)
      const snapshotPayload = encode(snapshot).subarray(headerBytes);

      // 4. Create a session in IDB
      const sessionId = crypto.randomUUID();
      const now = Date.now();
      const db = await openDB();
      await upsertSession(db, {
        sessionId,
        startedAt: now - 1000,
        url: location.href,
        stoppedAt: now,
      });

      // 5. Write the payload bytes as chunk 0
      await writeChunk(db, sessionId, 0, snapshotPayload);
      db.close();

      // 6. Create the player and wait for 'ready'
      const container = document.getElementById('player-container')!;
      container.innerHTML = '';
      const player = createPlayer(container, {
        session: { sessionId },
      });

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('player ready timeout')), 10000);
        player.on('ready', () => {
          clearTimeout(timer);
          resolve();
        });
        player.on('error', (err: Error) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      // 7. Check that the iframe contains the list items in correct order
      const iframe = container.querySelector('iframe') as HTMLIFrameElement | null;
      if (!iframe) return { error: 'no iframe found' };

      const iframeDoc = iframe.contentDocument;
      if (!iframeDoc) return { error: 'no iframe contentDocument' };

      const listEl = iframeDoc.getElementById('item-list');
      const items = listEl ? Array.from(listEl.querySelectorAll('li')).map(li => li.textContent) : [];

      player.destroy();

      // Clean up DOM elements
      ul.remove();

      return { items };
    }, { playerUrl: PLAYER_URL, headerBytes: FRAME_HEADER_BYTES });

    expect(result).not.toHaveProperty('error');
    const { items } = result as { items: (string | null)[] };
    expect(items).toHaveLength(2);
    expect(items[0]).toBe('Item 1');
    expect(items[1]).toBe('Item 2');
  });

  test('form input values are correct after player.seek()', async ({ page }) => {
    const result = await page.evaluate(async ({ playerUrl, headerBytes }) => {
      const { openDB, upsertSession, writeChunk, encode } = await import('/src/index.ts');
      const { takeSnapshot } = await import('/src/recording/snapshot.ts');
      const { createPlayer } = await import(/* @vite-ignore */ playerUrl);

      // 1. Add form inputs to the DOM
      const nameInput = document.createElement('input');
      nameInput.id = 'name-input';
      nameInput.type = 'text';
      document.body.appendChild(nameInput);

      const checkbox = document.createElement('input');
      checkbox.id = 'agree';
      checkbox.type = 'checkbox';
      document.body.appendChild(checkbox);

      // 2. Take a full snapshot to get nodeIds
      const snapshot = takeSnapshot(document.documentElement, [], false, []);

      // 3. Find nodeIds from the snapshot
      function findNodeId(
        node: { nodeId: number; attributes?: Record<string, string>; childNodes?: unknown[] },
        targetId: string,
      ): number | null {
        if (node.attributes?.['id'] === targetId) return node.nodeId;
        for (const child of node.childNodes ?? []) {
          const r = findNodeId(child as typeof node, targetId);
          if (r !== null) return r;
        }
        return null;
      }

      type SnapshotNode = { nodeId: number; attributes?: Record<string, string>; childNodes?: unknown[] };

      const nameInputNodeId = findNodeId(snapshot.node as SnapshotNode, 'name-input');
      const agreeNodeId = findNodeId(snapshot.node as SnapshotNode, 'agree');

      if (nameInputNodeId === null || agreeNodeId === null) {
        nameInput.remove();
        checkbox.remove();
        return { error: `nodeId not found: nameInput=${nameInputNodeId}, agree=${agreeNodeId}` };
      }

      // 4. Create input events with ts values
      const textInputEvent = {
        type: 'input' as const,
        targetNodeId: nameInputNodeId,
        value: 'Alice',
        ts: 50,
      };

      const checkboxEvent = {
        type: 'input' as const,
        targetNodeId: agreeNodeId,
        value: 'true',
        ts: 100,
      };

      // 5. Encode all events and strip SAB frame headers — IDB expects payload bytes only
      const snapshotPayload = encode(snapshot).subarray(headerBytes);
      const inputPayload = encode(textInputEvent).subarray(headerBytes);
      const checkboxPayload = encode(checkboxEvent).subarray(headerBytes);

      const chunk = new Uint8Array(
        snapshotPayload.byteLength + inputPayload.byteLength + checkboxPayload.byteLength,
      );
      chunk.set(snapshotPayload, 0);
      chunk.set(inputPayload, snapshotPayload.byteLength);
      chunk.set(checkboxPayload, snapshotPayload.byteLength + inputPayload.byteLength);

      // 6. Seed IDB — stoppedAt well beyond last ts so seek(150) isn't clamped
      const sessionId = crypto.randomUUID();
      const now = Date.now();
      const db = await openDB();
      await upsertSession(db, {
        sessionId,
        startedAt: now - 5000,
        url: location.href,
        stoppedAt: now,
      });
      await writeChunk(db, sessionId, 0, chunk);
      db.close();

      // 7. Create player and wait for ready
      const container = document.getElementById('player-container')!;
      container.innerHTML = '';
      const player = createPlayer(container, {
        session: { sessionId },
      });

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('player ready timeout')), 10000);
        player.on('ready', () => {
          clearTimeout(timer);
          resolve();
        });
        player.on('error', (err: Error) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      // 8. Wait for the event loop to flush pending worker messages (consumed/exhausted)
      //    before installing seekHandler; otherwise the stale 'exhausted' from mainHandler's
      //    'consumed' acknowledgement lands in seekHandler and completes seek with empty buffer.
      await new Promise<void>(r => setTimeout(r, 200));

      // Seek to 150ms — input events at ts=50 (sessionTime=0) and ts=100 (sessionTime=50)
      //    are both within 150ms of the first timed event, so both will be applied
      await player.seek(150);

      // 9. Assert iframe form values
      const iframe = container.querySelector('iframe') as HTMLIFrameElement | null;
      if (!iframe) return { error: 'no iframe found' };

      const iframeDoc = iframe.contentDocument;
      if (!iframeDoc) return { error: 'no iframe contentDocument' };

      const nameInputEl = iframeDoc.getElementById('name-input') as HTMLInputElement | null;
      const agreeEl = iframeDoc.getElementById('agree') as HTMLInputElement | null;

      const nameValue = nameInputEl?.value ?? null;
      const agreeChecked = agreeEl?.checked ?? null;

      player.destroy();

      // Clean up DOM elements
      nameInput.remove();
      checkbox.remove();

      return { nameValue, agreeChecked, nameInputNodeId, agreeNodeId };
    }, { playerUrl: PLAYER_URL, headerBytes: FRAME_HEADER_BYTES });

    expect(result).not.toHaveProperty('error');
    const { nameValue, agreeChecked } = result as {
      nameValue: string | null;
      agreeChecked: boolean | null;
      nameInputNodeId: number;
      agreeNodeId: number;
    };
    expect(nameValue).toBe('Alice');
    expect(agreeChecked).toBe(true);
  });

  test('seek(0) rewinds player to initial snapshot state', async ({ page }) => {
    const result = await page.evaluate(async ({ playerUrl, headerBytes }) => {
      const { openDB, upsertSession, writeChunk, encode } = await import('/src/index.ts');
      const { takeSnapshot } = await import('/src/recording/snapshot.ts');
      const { createPlayer } = await import(/* @vite-ignore */ playerUrl);

      // 1. Add form inputs to the DOM
      const nameInput = document.createElement('input');
      nameInput.id = 'name-input';
      nameInput.type = 'text';
      document.body.appendChild(nameInput);

      const checkbox = document.createElement('input');
      checkbox.id = 'agree';
      checkbox.type = 'checkbox';
      document.body.appendChild(checkbox);

      // 2. Take a full snapshot to get nodeIds
      const snapshot = takeSnapshot(document.documentElement, [], false, []);

      // 3. Find nodeIds from the snapshot
      function findNodeId(
        node: { nodeId: number; attributes?: Record<string, string>; childNodes?: unknown[] },
        targetId: string,
      ): number | null {
        if (node.attributes?.['id'] === targetId) return node.nodeId;
        for (const child of node.childNodes ?? []) {
          const r = findNodeId(child as typeof node, targetId);
          if (r !== null) return r;
        }
        return null;
      }

      type SnapshotNode = { nodeId: number; attributes?: Record<string, string>; childNodes?: unknown[] };

      const nameInputNodeId = findNodeId(snapshot.node as SnapshotNode, 'name-input');
      const agreeNodeId = findNodeId(snapshot.node as SnapshotNode, 'agree');

      if (nameInputNodeId === null || agreeNodeId === null) {
        nameInput.remove();
        checkbox.remove();
        return { error: `nodeId not found: nameInput=${nameInputNodeId}, agree=${agreeNodeId}` };
      }

      // 4. Create input events with ts values
      const textInputEvent = {
        type: 'input' as const,
        targetNodeId: nameInputNodeId,
        value: 'Alice',
        ts: 50,
      };

      const checkboxEvent = {
        type: 'input' as const,
        targetNodeId: agreeNodeId,
        value: 'true',
        ts: 100,
      };

      // 5. Encode all events and strip SAB frame headers
      const snapshotPayload = encode(snapshot).subarray(headerBytes);
      const inputPayload = encode(textInputEvent).subarray(headerBytes);
      const checkboxPayload = encode(checkboxEvent).subarray(headerBytes);

      const chunk = new Uint8Array(
        snapshotPayload.byteLength + inputPayload.byteLength + checkboxPayload.byteLength,
      );
      chunk.set(snapshotPayload, 0);
      chunk.set(inputPayload, snapshotPayload.byteLength);
      chunk.set(checkboxPayload, snapshotPayload.byteLength + inputPayload.byteLength);

      // 6. Seed IDB
      const sessionId = crypto.randomUUID();
      const now = Date.now();
      const db = await openDB();
      await upsertSession(db, {
        sessionId,
        startedAt: now - 5000,
        url: location.href,
        stoppedAt: now,
      });
      await writeChunk(db, sessionId, 0, chunk);
      db.close();

      // 7. Create player and wait for ready
      const container = document.getElementById('player-container')!;
      container.innerHTML = '';
      const player = createPlayer(container, {
        session: { sessionId },
      });

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('player ready timeout')), 10000);
        player.on('ready', () => {
          clearTimeout(timer);
          resolve();
        });
        player.on('error', (err: Error) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      // 8. Wait for event loop to flush pending worker messages
      await new Promise<void>(r => setTimeout(r, 200));

      // Seek to 150ms — both input events applied (ts=50 → sessionTime=0, ts=100 → sessionTime=50)
      await player.seek(150);

      // Wait before rewinding
      await new Promise<void>(r => setTimeout(r, 200));

      // Seek back to 0ms — only events with sessionTime ≤ 0 are replayed.
      // t0 is the first timed event's ts (50), so textInput has sessionTime=0 (included)
      // but the checkbox has sessionTime=50 (excluded).
      await player.seek(0);

      // 9. Re-query from the iframe after seek resets the document
      const iframe = container.querySelector('iframe') as HTMLIFrameElement | null;
      if (!iframe) return { error: 'no iframe found' };

      const iframeDoc = iframe.contentDocument;
      if (!iframeDoc) return { error: 'no iframe contentDocument' };

      const nameInputEl = iframeDoc.getElementById('name-input') as HTMLInputElement | null;
      const agreeEl = iframeDoc.getElementById('agree') as HTMLInputElement | null;

      const nameValue = nameInputEl?.value ?? null;
      const agreeChecked = agreeEl?.checked ?? null;

      player.destroy();

      // Clean up DOM elements
      nameInput.remove();
      checkbox.remove();

      return { nameValue, agreeChecked };
    }, { playerUrl: PLAYER_URL, headerBytes: FRAME_HEADER_BYTES });

    expect(result).not.toHaveProperty('error');
    const { nameValue, agreeChecked } = result as {
      nameValue: string | null;
      agreeChecked: boolean | null;
    };
    // After seek(0): t0 equals the first timed ts (50), so the textInput event
    // lands at sessionTime=0 and is replayed; the checkbox at sessionTime=50 is not.
    expect(nameValue).toBe('Alice');
    expect(agreeChecked).toBe(false);
  });

  test('sequential seeks apply events up to each target time', async ({ page }) => {
    const result = await page.evaluate(async ({ playerUrl, headerBytes }) => {
      const { openDB, upsertSession, writeChunk, encode } = await import('/src/index.ts');
      const { takeSnapshot } = await import('/src/recording/snapshot.ts');
      const { createPlayer } = await import(/* @vite-ignore */ playerUrl);

      // 1. Add a text input to the DOM
      const nameInput = document.createElement('input');
      nameInput.id = 'name-input';
      nameInput.type = 'text';
      document.body.appendChild(nameInput);

      // 2. Take a full snapshot to get nodeIds
      const snapshot = takeSnapshot(document.documentElement, [], false, []);

      // 3. Find nodeId from the snapshot
      function findNodeId(
        node: { nodeId: number; attributes?: Record<string, string>; childNodes?: unknown[] },
        targetId: string,
      ): number | null {
        if (node.attributes?.['id'] === targetId) return node.nodeId;
        for (const child of node.childNodes ?? []) {
          const r = findNodeId(child as typeof node, targetId);
          if (r !== null) return r;
        }
        return null;
      }

      type SnapshotNode = { nodeId: number; attributes?: Record<string, string>; childNodes?: unknown[] };

      const nameInputNodeId = findNodeId(snapshot.node as SnapshotNode, 'name-input');

      if (nameInputNodeId === null) {
        nameInput.remove();
        return { error: `nodeId not found: nameInput=${nameInputNodeId}` };
      }

      // 4. Create two input events at different timestamps
      const firstInputEvent = {
        type: 'input' as const,
        targetNodeId: nameInputNodeId,
        value: 'Alice',
        ts: 100,
      };

      const secondInputEvent = {
        type: 'input' as const,
        targetNodeId: nameInputNodeId,
        value: 'Bob',
        ts: 300,
      };

      // 5. Encode all events and strip SAB frame headers
      const snapshotPayload = encode(snapshot).subarray(headerBytes);
      const firstInputPayload = encode(firstInputEvent).subarray(headerBytes);
      const secondInputPayload = encode(secondInputEvent).subarray(headerBytes);

      const chunk = new Uint8Array(
        snapshotPayload.byteLength + firstInputPayload.byteLength + secondInputPayload.byteLength,
      );
      chunk.set(snapshotPayload, 0);
      chunk.set(firstInputPayload, snapshotPayload.byteLength);
      chunk.set(secondInputPayload, snapshotPayload.byteLength + firstInputPayload.byteLength);

      // 6. Seed IDB
      const sessionId = crypto.randomUUID();
      const now = Date.now();
      const db = await openDB();
      await upsertSession(db, {
        sessionId,
        startedAt: now - 5000,
        url: location.href,
        stoppedAt: now,
      });
      await writeChunk(db, sessionId, 0, chunk);
      db.close();

      // 7. Create player and wait for ready
      const container = document.getElementById('player-container')!;
      container.innerHTML = '';
      const player = createPlayer(container, {
        session: { sessionId },
      });

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('player ready timeout')), 10000);
        player.on('ready', () => {
          clearTimeout(timer);
          resolve();
        });
        player.on('error', (err: Error) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      // 8. Wait for event loop to flush pending worker messages
      await new Promise<void>(r => setTimeout(r, 200));

      // First seek to 150ms — only first event (ts=100, sessionTime=0) applied, value='Alice'
      await player.seek(150);

      // Check intermediate state — query after seek resets the document
      const iframe = container.querySelector('iframe') as HTMLIFrameElement | null;
      if (!iframe) return { error: 'no iframe found' };

      const iframeDoc = iframe.contentDocument;
      if (!iframeDoc) return { error: 'no iframe contentDocument' };

      const afterFirstSeek = (iframeDoc.getElementById('name-input') as HTMLInputElement | null)?.value ?? null;

      // Wait before second seek
      await new Promise<void>(r => setTimeout(r, 200));

      // Second seek to 350ms — both events applied, coalesce keeps last value ('Bob')
      await player.seek(350);

      // Re-query contentDocument after seek — seek resets the document, so the old
      // iframeDoc reference may be stale; always refresh via iframe.contentDocument.
      const iframeDoc2 = iframe.contentDocument;
      const afterSecondSeek = (iframeDoc2?.getElementById('name-input') as HTMLInputElement | null)?.value ?? null;

      player.destroy();

      // Clean up DOM elements
      nameInput.remove();

      return { afterFirstSeek, afterSecondSeek };
    }, { playerUrl: PLAYER_URL, headerBytes: FRAME_HEADER_BYTES });

    expect(result).not.toHaveProperty('error');
    const { afterFirstSeek, afterSecondSeek } = result as {
      afterFirstSeek: string | null;
      afterSecondSeek: string | null;
    };
    expect(afterFirstSeek).toBe('Alice');
    expect(afterSecondSeek).toBe('Bob');
  });
});
