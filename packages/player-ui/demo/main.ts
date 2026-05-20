import { createPlayerUI } from '../src/index.js';
import type { SessionRef } from '../src/index.js';
import { openDB, getSession, upsertSession, writeChunk } from '@reel/core';

const DEMO_SESSION_ID = 'reel-demo-session-001';
const PAYLOAD_OFFSET = 10; // SAB frame header: 2-byte type + 4-byte seqNo + 4-byte reserved

function buildChunk(payloads: Uint8Array[]): Uint8Array {
  const total = payloads.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of payloads) { out.set(p, off); off += p.byteLength; }
  return out;
}

async function seedDemo(): Promise<void> {
  const db = await openDB();
  const existing = await getSession(db, DEMO_SESSION_ID);
  if (existing) { db.close(); return; }

  const now = Date.now();
  const startedAt = now - 8_000;
  const stoppedAt = now;

  await upsertSession(db, {
    sessionId: DEMO_SESSION_ID,
    startedAt,
    stoppedAt,
    url: window.location.href,
  });

  const { encode } = await import('@reel/core');
  const events = [
    { type: 'resize',     width: window.innerWidth, height: window.innerHeight, ts: 100 },
    { type: 'navigation', url: window.location.href, method: 'push', ts: 200 },
    { type: 'pointer',    kind: 'pointerdown', targetNodeId: 1, x: 200, y: 150, retargeted: false, ts: 1_000 },
    { type: 'pointer',    kind: 'pointerup',   targetNodeId: 1, x: 200, y: 150, retargeted: false, ts: 1_050 },
    { type: 'scroll',     targetNodeId: 1, x: 0, y: 300, ts: 3_000 },
    { type: 'navigation', url: window.location.href + '#section', method: 'push', ts: 5_000 },
    { type: 'pointer',    kind: 'pointerdown', targetNodeId: 1, x: 400, y: 300, retargeted: false, ts: 6_000 },
    { type: 'pointer',    kind: 'pointerup',   targetNodeId: 1, x: 400, y: 300, retargeted: false, ts: 6_050 },
  ] as Parameters<typeof encode>[0][];

  const payloads = events.map(e => encode(e).subarray(PAYLOAD_OFFSET));
  await writeChunk(db, DEMO_SESSION_ID, 0, buildChunk(payloads));
  db.close();
}

async function main(): Promise<void> {
  try {
    await seedDemo();
  } catch (err) {
    console.warn('[reel-demo] IDB seed failed — player will show session-not-found error', err);
  }

  const container = document.getElementById('app') as HTMLElement;
  const session: SessionRef = { sessionId: DEMO_SESSION_ID };
  createPlayerUI(container, { session, defaultDock: 'right' });

  console.log('[reel-demo] Player UI mounted with seeded session', DEMO_SESSION_ID);
}

main().catch(console.error);
