# Session Recorder — Design & Implementation Roadmap (v6)

> A high-fidelity, framework-agnostic session recording and replay library with first-class canvas support, configurable performance modes, and team-scale architecture.
>
> **v6 changes from v5**: Pass 6 (32 issues). Major restructurings: deactivation flag replaces impossible "uninstall proxies" (C1); global patches use dispatcher pattern for multi-recorder isolation (D9); heartbeat moves to Atomics-based SAB writes instead of setInterval messages (C4); honest unload reachability model documenting what can/cannot be flushed (C2, C3); explicit state machine documentation (D1); event IDs in slot layout for at-least-once delivery (M8); `worker.terminate()` in stop and crash recovery (M3); factory pattern for `provided` Worker strategy (M4); Worker `ready` timeout (M5); `document.styleSheets` regular sheets wrapped at start in addition to adopted (M1); MC `flushTick` trigger specified — rAF + threshold (M2); bundle-size budgets via mode-specific entry points (M7); Phase 0 (foundation setup) added; Phase 1 rescoped with deferred items; Phase 5 split into 5a + 5b; concrete `sanitizeAttribute`, `MutationObserver` options, scope, and fast-forward coalescing rules.

---

## Table of Contents

1. [Goals & Non-Goals](#1-goals--non-goals) — including §1.3 Reel vs rrweb
2. [Architecture Overview](#2-architecture-overview)
3. [Configuration System](#3-configuration-system)
4. [Recording Layer](#4-recording-layer)
5. [Canvas Strategy — 2D Context](#5-canvas-strategy--2d-context)
6. [Canvas Strategy — WebGL State Machine](#6-canvas-strategy--webgl-state-machine)
7. [Playback Layer](#7-playback-layer)
8. [Storage Pipeline](#8-storage-pipeline)
9. [Security Model](#9-security-model)
10. [UI Requirements](#10-ui-requirements)
11. [API Surface](#11-api-surface)
12. [Server-Side Component](#12-server-side-component)
13. [Performance Budgets & Benchmarks](#13-performance-budgets--benchmarks)
14. [Testing Strategy](#14-testing-strategy)
15. [Phase Roadmap](#15-phase-roadmap)
16. [Appendix — Key Technology Decisions](#16-appendix--key-technology-decisions)

---

## 1. Goals & Non-Goals

### Goals

- **Deterministic replay**: Replay is bit-identical to the original session — especially canvas output
- **Canvas fidelity**: Record and replay Canvas 2D API calls and WebGL state machine calls, not screenshots
- **Performance over rrweb**: Lower per-frame overhead via configurable modes and smarter diffing
- **Framework agnostic**: Works with any frontend stack — no React, Vue, or Angular dependency
- **Configurable everything**: Session length, storage, fidelity, performance mode, expiration, streaming
- **Team-scale API**: Easy to integrate as a team library; simple enough for solo developers
- **Modern browsers only**: Chrome 90+, Firefox 111+, Safari 16.4+, Edge 90+
- **SSR-safe import**: Module load does not touch `window`/`document`; safe to import in Next.js, Remix, Nuxt, SvelteKit
- **Adoption-friendly**: Documented CSP requirements, bundle size budgets, observability APIs, troubleshooting guide

### Non-Goals

- IE / legacy browser support
- Mobile native (iOS/Android) — browser only
- Mocking network responses during replay (real network calls fire)
- Mocking timers during replay (real timers fire)
- Server-side rendering capture
- `AudioContext` / `AudioWorklet` recording (deferred to v1.1 plugin)

### 1.3 Reel vs rrweb

**Where reel is genuinely ahead:**

| Advantage | Detail |
|---|---|
| **Canvas/WebGL fidelity** | rrweb captures canvas as periodic JPEG screenshots — lossy, large, not seekable between frames, WebGL effectively unrecordable. Reel intercepts Canvas 2D / WebGL API calls directly: bit-identical replay, fully seekable, fraction of the storage cost. This is the primary reason reel exists. |
| **Off-main-thread recording** | rrweb serializes synchronously on the main thread during MutationObserver callbacks, causing measurable jank on high-mutation apps. Reel's Worker + SAB transport keeps serialization and persistence off the main thread entirely. Target: ≤50% of rrweb recording overhead at equivalent fidelity. |
| **Crash recovery** | rrweb has no crash recovery — a crashed or killed tab loses the session. Reel's ShadowBuffer + localStorage recovery markers + IDB merge-on-next-start recovers the session tail automatically. |
| **Built-in session storage** | rrweb produces a raw event stream; developers manage their own storage. Reel ships IDB persistence, session list, expiry, discard, and (Phase 4) OPFS + remote streaming — all in the box. |
| **SSR-safe import** | rrweb throws when imported in a Node.js/SSR context. Reel's `NoOpRecorder` silently handles Next.js, Remix, Nuxt, and SvelteKit server builds without configuration. |
| **Compact binary encoding** | Reel encodes events as compact binary (MessagePack-inspired) rather than JSON. Smaller storage, faster decode in the player worker. |
| **Worker crash detection + respawn** | Reel's Atomics-based heartbeat detects a frozen Worker and respawns it within one heartbeat interval. rrweb has no Worker, so no crash detection or recovery. |
| **Multi-recorder isolation** | Reel's dispatcher pattern lets multiple recorders coexist on one page without global patch conflicts. rrweb's global patches can interfere between instances. |
| **Observability capture** | Network requests (`fetch`/XHR), console output, and uncaught errors recorded as structured events with full sanitization config (Phase 1.11). |
| **Bundle size discipline** | Per-mode entry points with CI size gates: lightweight < 25 KB, canvas < 60 KB, full < 120 KB. rrweb's bundle is larger and not gated by mode. |

**Where rrweb is currently ahead:**

| Advantage | Detail |
|---|---|
| **Production maturity** | rrweb powers Highlight.io, PostHog, OpenReplay, and others at massive scale. Reel is new and unproven in production. This is the most significant current gap. |
| **Shadow DOM** | rrweb v2 has Shadow DOM support. Reel defers Shadow DOM recording to Phase 6. |
| **Iframe recording** | rrweb supports same-origin iframe recording. Reel defers both same-origin and cross-origin (placeholder) iframe handling to Phase 6. Cross-origin iframe content cannot be recorded by any tool — browser security boundary. |
| **Ecosystem** | rrweb has years of plugins, framework integrations, community tutorials, and Stack Overflow coverage. Reel starts from zero. |

**Honest positioning:** Reel's compelling case is for teams with canvas-heavy apps, or teams that have hit rrweb's performance ceiling on high-mutation UIs, or teams that need reliable crash recovery. For a standard DOM-only app where rrweb already works without issues, the advantages are real but not dramatic enough to justify switching from a battle-tested library. Reel is what you reach for when rrweb's canvas story, recording overhead, or crash reliability is causing you pain.

> **Browser target details**:
> - OPFS: Chrome 86+, Firefox 111+, Safari 16.4+ (auto-fallback to IndexedDB otherwise)
> - `Atomics.waitAsync`: Chrome 87+, Firefox 79+, Safari 16.4+ (within all stated targets)
> - SAB requires COOP/COEP cross-origin isolation headers; MC double-buffer fallback otherwise

---

## 2. Architecture Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                        HOST APPLICATION                         │
└────────────────────────────┬────────────────────────────────────┘
                             │ SDK init
                             ▼
┌─────────────────────────────────────────────────────────────────┐
│                       RECORDER CORE                             │
│                                                                 │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────────┐  │
│  │  DOM Observer│  │ Event Capturer│  │  Canvas Interceptor  │  │
│  │ (MutationObs)│  │ (pointer/kbd/ │  │  (2D + WebGL proxy)  │  │
│  │              │  │  paste/drag)  │  │  + dispatcher set    │  │
│  └──────┬───────┘  └──────┬───────┘  └──────────┬───────────┘  │
│         └─────────────────┴──────────────────────┘             │
│                           │                                     │
│                    ┌──────▼───────┐                             │
│                    │  Event Queue │  SAB + Atomics-heartbeat    │
│                    │  + eventId   │  STOP flag + drain protocol │
│                    └──────┬───────┘                             │
│                           │  ▲                                  │
│                  ┌────────▼──┴───┐                              │
│                  │   Serializer  │  + ShadowBuffer + UnloadHandler│
│                  │   (Worker)    │    for pagehide drain        │
│                  └──────┬────────┘                              │
│                         │  pagehide → sendBeacon + recovery     │
│            ┌────────────┼──────────────┐                       │
│            ▼            ▼              ▼                        │
│     ┌──────────┐ ┌─────────────┐ ┌─────────────┐              │
│     │Local Store│ │  Streamer   │ │    Both     │              │
│     │(IDB/OPFS)│ │(WS w/nack +  │ │  (mirrored) │              │
│     │          │ │  HTTP batch) │ │             │              │
│     └──────────┘ └─────────────┘ └─────────────┘              │
└─────────────────────────────────────────────────────────────────┘

Multi-recorder coordination:
  Global prototype patches are installed once per page.
  Each recorder registers a "dispatcher" — patches fan out to all active dispatchers.
  recorder.stop() unregisters the dispatcher (does NOT remove the global patch).
```

### Core Design Principles

1. **Worker-first recording**: Serialization, compression, and I/O happen in a Worker
2. **SAB + `Atomics.waitAsync`, MC double-buffer fallback**: Both transports use non-blocking patterns
3. **Worker lifecycle is first-class**: init → Atomics-based heartbeat → crash detection → terminate + respawn → graceful stop with drain
4. **Event queue is a ring buffer with event IDs**: Bounded memory; overflow policy and backpressure configurable; events carry monotonic IDs for at-least-once delivery semantics
5. **Checkpoints are first-class**: WebGL uses dirty-flag differencing; `drop-oldest-chunks` is rolling-window compaction
6. **Canvas is call-graph based and timestamp-anchored**: Not screenshot-based; `performance.now()` drives replay
7. **Proxies are memoized**: Canvas/WebGL `getContext` returns the same proxy across calls (preserves `===` identity)
8. **Globals are patched once per page, dispatched many times**: Global patches install once and fan out to all active recorder instances via dispatcher pattern. `stop()` does not remove patches (impossible to "uninstall" Proxies the host has cached) — it unregisters the dispatcher so further calls become no-ops for that recorder.
9. **Recording durability is bounded by reality**: `pagehide` flushes via sendBeacon (remote) + localStorage recovery markers (local). What's reachable during unload is documented honestly (§2.7); OPFS sync write is **not** available on the main thread.
10. **Configuration resolved at init time**: No runtime branching in hot paths
11. **SSR-safe**: Module import does not touch DOM; recorders no-op in Node.js contexts

### 2.1 Transport — SAB vs MessageChannel

SAB requires `Cross-Origin-Opener-Policy: same-origin` + `Cross-Origin-Embedder-Policy: require-corp`.

**Detection at init time:**
```typescript
function resolveTransport(): 'sab' | 'message-channel' {
  try { new SharedArrayBuffer(1); return 'sab'; }
  catch { return 'message-channel'; }
}
```

**MessageChannel double-buffer with backpressure**:

```typescript
const buffers = [new ArrayBuffer(BATCH_SIZE), new ArrayBuffer(BATCH_SIZE)];
const bufferAvailable = [true, true];
let activeIdx = 0;
let view = new Uint8Array(buffers[0]);
let writeOffset = 0;

// Called when a buffer is ready to flush. Trigger conditions documented below.
function flushTick() {
  if (writeOffset === 0) return; // nothing to send
  if (!bufferAvailable[activeIdx]) {
    applyOverflowPolicy('mc-buffers-in-flight');
    return;
  }
  const sendIdx = activeIdx;
  const sendBuf = buffers[sendIdx];
  const bytesToSend = writeOffset;  // capture BEFORE reset

  activeIdx ^= 1;
  view = new Uint8Array(buffers[activeIdx]);
  writeOffset = 0;
  bufferAvailable[sendIdx] = false;

  worker.postMessage({ buf: sendBuf, byteLength: bytesToSend, sendIdx }, [sendBuf]);
}

// Trigger 1: rAF-driven — runs every animation frame
function rafFlushLoop() {
  flushTick();
  requestAnimationFrame(rafFlushLoop);
}
requestAnimationFrame(rafFlushLoop);

// Trigger 2: threshold-driven — flush immediately when buffer 75% full
function writeEvent(data: Uint8Array) {
  if (writeOffset + data.byteLength > BATCH_SIZE * 0.75) flushTick();
  if (writeOffset + data.byteLength > BATCH_SIZE) {
    applyOverflowPolicy('mc-event-exceeds-buffer'); // single event > buffer
    return;
  }
  view.set(data, writeOffset);
  writeOffset += data.byteLength;
}

worker.onmessage = ({ data }) => {
  if (data.type === 'buffer-returned') {
    buffers[data.sendIdx] = data.buf;
    bufferAvailable[data.sendIdx] = true;
  }
};
```

Latency expectation: events reach the Worker within one rAF tick (~16ms typical), or sooner if the 75% threshold trips. For high-throughput sessions, `mc.bufferCount` (default 2) can be increased to 3–4.

### 2.2 SAB Concurrency Protocol — Atomics

The ring buffer header includes an **Atomics-based heartbeat** slot — eliminating the false-positive crash detection caused by `setInterval` queueing behind long-running Worker work:

```
SAB 1 — Ring buffer header (16 i32 slots = 64 bytes):
[head][tail][stop][heartbeat_ts][last_event_id][...padding...][slots...]

Slot layout (256 bytes per slot):
[event_type: u8][flags: u8][payload_len: u16][event_id: u32]
[payload_or_slab_ptr: 248 bytes]

Flags: bit 0 = IS_SLAB_PTR, bit 1 = RETARGETED

SAB 2 — Overflow slab:
[write_ptr: i32][read_ptr: i32][padding: 56 bytes][2MB data region]
```

`event_id` is a monotonic 32-bit counter assigned by the main thread at write time. This enables **at-least-once delivery semantics**: if a Worker crashes after reading an event but before persisting it, the new Worker re-reads it and the replay layer deduplicates by `event_id`. Counter wraps at 2^32 (~4B events per session — for an 8hr session at 100K events/sec, ~3B events, still under the limit).

```typescript
const HEAD = 0, TAIL = 1, STOP = 2, HEARTBEAT_TS = 3, LAST_EVENT_ID = 4;

// Main thread — write a slot:
function writeSlot(header: Int32Array, slots: Uint8Array, data: Uint8Array): boolean {
  const tail = Atomics.load(header, TAIL);
  const nextTail = (tail + 1) % CAPACITY;
  if (nextTail === Atomics.load(header, HEAD)) return false;

  // Assign monotonic event ID
  const eventId = Atomics.add(header, LAST_EVENT_ID, 1);
  // [Encode eventId into bytes 4-7 of the slot; rest of payload follows]
  encodeEventId(data, eventId);

  slots.set(data, tail * SLOT_SIZE);
  Atomics.store(header, TAIL, nextTail);
  Atomics.notify(header, TAIL, 1);
  return true;
}

// Worker — non-blocking read loop with Atomics-based heartbeat:
const processingBuffer = new Uint8Array(SLOT_SIZE); // allocated once

async function readLoop(header: Int32Array, slots: Uint8Array) {
  // Heartbeat BEFORE the wait loop starts
  Atomics.store(header, HEARTBEAT_TS, Math.floor(performance.now()));

  while (Atomics.load(header, STOP) === 0) {
    // Update heartbeat at the top of each iteration (before any slow work)
    Atomics.store(header, HEARTBEAT_TS, Math.floor(performance.now()));

    const head = Atomics.load(header, HEAD);
    if (head === Atomics.load(header, TAIL)) {
      if (Atomics.load(header, STOP) === 1) break;
      await Atomics.waitAsync(header, TAIL, head).value;
      continue;
    }

    processingBuffer.set(slots.subarray(head * SLOT_SIZE, (head + 1) * SLOT_SIZE));

    // Process FIRST, then advance HEAD — at-least-once on crash
    await processSlot(processingBuffer);
    Atomics.store(header, HEAD, (head + 1) % CAPACITY);

    // Heartbeat AFTER each slot to confirm liveness during sustained work
    Atomics.store(header, HEARTBEAT_TS, Math.floor(performance.now()));
  }
  await drainRemainingSlots(header, slots);
  postMessage({ type: 'worker-stopped' });
}

// processSlot internal loop should periodically check/update heartbeat
// for very long operations:
async function processSlot(buf: Uint8Array) {
  // ... decode, queue for batch compression, async I/O ...
  // During long compression loops:
  if (compressionIterationCount % 100 === 0) {
    Atomics.store(header, HEARTBEAT_TS, Math.floor(performance.now()));
    await new Promise(resolve => setTimeout(resolve, 0)); // yield
  }
}
```

**Main thread crash detection** reads via `Atomics.load(header, HEARTBEAT_TS)` — no message-queue latency.

**Implementation: value-change detection, not timestamp comparison.** Dedicated Workers created from blob URLs have their own time origin (worker startup time ≈ page age at creation), not the page's navigation start. A naïve `performance.now() - heartbeat_ts` comparison on the main thread always sees a large positive delta (the page age when the worker was spawned), immediately exceeding `heartbeatTimeoutMs` and triggering spurious crash detection.

The `HeartbeatMonitor` (`lifecycle/crash-recovery.ts`) avoids this by comparing consecutive SAB reads rather than comparing against wall time:

```typescript
// Conceptual — simplified from actual createHeartbeatMonitor implementation
let lastSeenHB = Atomics.load(header, HEARTBEAT_TS); // snapshot at start()
let missedChecks = 0;
const checksUntilTimeout = Math.ceil(heartbeatTimeoutMs / heartbeatIntervalMs);

setInterval(() => {
  const currentHB = Atomics.load(header, HEARTBEAT_TS);
  if (currentHB !== lastSeenHB) {
    lastSeenHB = currentHB;
    missedChecks = 0;               // worker is alive — reset
  } else {
    missedChecks++;
    if (missedChecks >= checksUntilTimeout) {
      onCrash('heartbeat-timeout'); // fires exactly once
    }
  }
}, heartbeatIntervalMs);
```

Key properties of this design:
- **Time-domain agnostic**: only checks whether the value changed, not what the value means
- **Exact latency**: `start()` snapshots the current value immediately, so the first interval is a real check (no grace-period skip); actual timeout = `checksUntilTimeout × heartbeatIntervalMs`
- **Idle-safe**: the inline-blob worker passes `heartbeatIntervalMs` as the `Atomics.waitAsync` timeout so the poll loop wakes up periodically even when no events arrive, preventing spurious crashes on idle recorders
- **lastChangedAt()**: the monitor records a main-thread `performance.now()` timestamp each time a value change is detected, exposing it as `lastChangedAt()` so `RecorderStats.workerLastHeartbeatTs` is always in the main-thread time domain

### 2.3 Overflow Slab Protocol — CAS-Bounded Allocation

```typescript
const WRITE_PTR = 0, READ_PTR = 1;

function allocSlab(slabHeader: Int32Array, size: number): number | null {
  while (true) {
    const writePtr = Atomics.load(slabHeader, WRITE_PTR);
    const readPtr = Atomics.load(slabHeader, READ_PTR);
    if (writePtr + size - readPtr > SLAB_CAPACITY) return null; // full
    if (Atomics.compareExchange(slabHeader, WRITE_PTR, writePtr, writePtr + size) === writePtr) {
      return writePtr % SLAB_CAPACITY;
    }
  }
}
```

`null` return triggers `onOverflow` policy. Worker drains and advances `READ_PTR`; when `READ_PTR` catches `WRITE_PTR`, both reset atomically.

### 2.4 Worker Lifecycle

```
init:
  1. Main thread spawns Worker (per bundling strategy — §2.5)
  2. Wait for { type: 'ready' } with timeout (default 10s, config: worker.readyTimeoutMs)
     On timeout:
       - worker.terminate()
       - emit RecorderError('worker-init-timeout', recoverable: false)
       - start() rejects
  3. Main thread sends config + SAB handles
  4. Worker begins readLoop; updates HEARTBEAT_TS via Atomics
  5. Main thread starts heartbeat monitoring (read HEARTBEAT_TS every heartbeatIntervalMs)

heartbeat monitoring (main thread):
  Compare Atomics.load(header, HEARTBEAT_TS) against previous reading every heartbeatIntervalMs.
  Value-change detection avoids worker/main-thread time-origin mismatch (see §2.2).
  After ceil(heartbeatTimeoutMs / heartbeatIntervalMs) consecutive identical readings:
    → emit RecorderError('worker-crash', recoverable: true)
    → emit recorder-event-gap event into stream (player UI shows gap)
    → handleWorkerCrash('heartbeat-timeout')

crash recovery (handleWorkerCrash):
  1. worker.terminate()                    ← forcibly kill (prevents two-Worker race)
  2. Spawn new Worker (per strategy + factory; see §2.5 for 'provided')
  3. Wait for 'ready' (with timeout)
  4. Resend config + SAB handles (Worker resumes from current HEAD)
  5. At-least-once semantics: any event the dead Worker read but didn't persist
     will be re-read by the new Worker; replay layer deduplicates by event_id

stop:
  1. Set dispatcher.active = false (synchronous; proxies and observers become no-ops)
  2. observer.disconnect() for MutationObservers; remove addEventListener listeners
  3. Atomics.store(header, STOP, 1) + Atomics.notify(header, TAIL, 1)
  4. Worker drains remaining slots, flushes final chunk
     drain budget: 4s (within the 5s worker-stopped timeout below)
  5. Worker posts { type: 'worker-stopped' }
  6. Main thread awaits worker-stopped (timeout 5s)
     On timeout:
       - emit RecorderError('worker-stop-timeout', recoverable: false)
       - worker.terminate()
       - assume any in-flight chunks are lost
  7. Flush local storage; finalize session header (write endTs)
  8. If remote streaming: await all pending acks (5s timeout)
  9. Close WebSocket / abort HTTP retries
 10. Unregister dispatcher from globalDispatchers (§2.6.1)
 11. Emit on('stop') event
 12. stop() promise resolves with { id, durationMs, totalBytes }

discard:
  Same as stop steps 1–2, then:
  3. worker.terminate() immediately (no graceful drain)
  4. Delete all locally-stored chunks for sessionId
  5. If remote configured: send DELETE /sessions/:id (best-effort; ignore failure)
  6. Unregister dispatcher
  7. Emit on('discarded'); discard() resolves

idempotency:
  stop() / discard() called when stopped → resolves immediately with cached result
  stop() / discard() called during stop/discard → returns same in-flight promise
  After stop/discard, recorder is terminal: start() rejects RecorderError('recorder-terminated')
```

**Why "uninstall proxies" is impossible**: Host code that called `canvas.getContext('2d')` has a cached reference to the proxied context. That reference will keep flowing through the proxy on every subsequent draw call, regardless of what `stop()` does. The solution is a `dispatcher.active` flag — the proxy checks the flag at the top and no-ops when inactive. Global prototype overrides (Document.adoptedStyleSheets, history.pushState, OffscreenCanvas, createImageBitmap) are left in place permanently.

### 2.5 Web Worker Bundling Strategy

```typescript
const recorder = createRecorder({
  worker: {
    strategy: 'inline-blob',   // default
    // OR
    // strategy: 'external', url: '/static/session-recorder-worker.js',
    // OR
    // strategy: 'provided', factory: () => new Worker(myWorkerUrl),
  },
  // ...
});
```

| Strategy        | CSP Requirements                                    | Crash Recovery | Use Case                              |
|-----------------|-----------------------------------------------------|----------------|---------------------------------------|
| `inline-blob`   | `worker-src 'self' blob:`, `script-src 'self' blob:` | ✓ (re-create from inlined source) | Default; works with most bundlers     |
| `external`      | `worker-src 'self'` + URL on permitted origin       | ✓ (re-fetch from URL)             | Strict CSP without `blob:`            |
| `provided`      | Host manages CSP                                    | ✓ if `factory` provided; ✗ if `worker` provided | Tightly controlled environments       |

For `provided` strategy, the host should supply a `factory: () => Worker` for crash recovery to work. If a bare `worker: Worker` is provided, recovery is impossible — document this:

```
worker.strategy: 'provided' with bare 'worker':
  No crash recovery available. On Worker crash, recorder emits
  RecorderError('worker-crash', recoverable: false). Use 'factory' option
  for production deployments where recovery matters.
```

The npm package ships `/dist/worker.js` for the `external` strategy. CSP documentation in §11.7.

### 2.6 Timestamp Clock Convention

| Suffix | Meaning                                                              | Example                       |
|--------|----------------------------------------------------------------------|-------------------------------|
| `Ts`   | Session-relative `performance.now()` ms — main thread origin         | `event.ts`, `startTs`, `endTs` |
| `At`   | Unix milliseconds (`Date.now()`)                                     | `expiresAt`, `permanentDeleteAt` |
| `Ms`   | Duration in milliseconds — clock-independent                         | `durationMs`, `expiryGracePeriodMs` |

The session header stores both `startTs` (performance.now() at recording start) and `startAt` (Date.now() at recording start). The Worker uses received timestamps only; Worker-internal diagnostic timing uses `workerTs` distinctly. Server-side ingestion uses `serverAt` (wall-clock ms). Heartbeat slot in SAB stores `Math.floor(performance.now())` from the Worker — the value is meaningful only as a "freshness" indicator; the main thread doesn't reuse it as an event timestamp.

### 2.6.1 Multi-Recorder Dispatcher Pattern

Global prototype patches install once per page and dispatch to all active recorder instances:

```typescript
// Module-level state — installed exactly once per page:
const globalDispatchers = new Set<Dispatcher>();

interface Dispatcher {
  active: boolean;
  recordNavigation(url: string): void;
  recordCSSInsert(sheetId: number, rule: string, index: number): void;
  recordOffscreenCanvasCreation(canvas: OffscreenCanvas): void;
  recordImageBitmapCreation(bitmap: ImageBitmap, snapshot: any): void;
  // ... one method per global patch
}

// Install patches ONCE, fan out to all dispatchers:
const prevPushState = history.pushState;
history.pushState = function(...args) {
  prevPushState.apply(this, args);
  for (const d of globalDispatchers) {
    if (d.active) d.recordNavigation(String(args[2] ?? location.href));
  }
};

// In createRecorder:
function createRecorder(config: SessionRecorderConfig): Recorder {
  const dispatcher: Dispatcher = {
    active: true,
    recordNavigation: (url) => { /* push to this recorder's queue */ },
    // ... wire each method to this recorder's queue
  };
  globalDispatchers.add(dispatcher);
  // ... return recorder; stop()/discard() set dispatcher.active = false
  //     and remove from globalDispatchers
}
```

Every proxy and global patch checks `dispatcher.active` (or fans out via the `globalDispatchers` set) before recording. Stopped recorders are silently filtered.

### 2.7 Unload Reachability Model

`pagehide` is the recorder's last chance to flush data. What's reachable during unload depends on storage configuration:

| Source                                              | Reachable at pagehide? |
|-----------------------------------------------------|------------------------|
| Events in SAB ring buffer (written by EventCapturer, not yet consumed by Worker) | ✓ Yes, via ShadowBuffer (which shadow-copies all emitted events on the main thread) |
| Events consumed by Worker but not yet flushed to IDB | ✓ Partially — ShadowBuffer holds a rolling 64 KB tail; the overlap window is bounded by the flush interval (default 5 s) or 64 KB. Events beyond the tail are unrecoverable from this path. |
| Events already streamed remotely AND acked          | ✓ Already persisted on server |
| Events streamed remotely but not yet acked          | ✗ No retry possible during unload |
| Events flushed to local IndexedDB                   | ✓ Already persisted |
| Events flushed to local OPFS                        | ✓ Already persisted |

**Implications**:
- A "tail window" of events that the Worker has consumed but not yet flushed is **always unreachable**. Tune `worker.batchSizeMs` (default 1000ms) lower to reduce this window.
- For sessions where the tail matters most (debugging the moment the user closed the tab), configure `storage.type: 'both'` with WebSocket streaming. Recently-streamed events survive via the server.
- OPFS sync write is **not** available on the main thread (sync handles are Worker-only). The unload flush path is sendBeacon (remote) + localStorage recovery marker (small, last-resort, for local-only configs).

**Unload protocol** (full implementation in §11.1.1):

```
SAB path — pagehide handler (main thread, synchronous):
  1. If e.persisted === true (bfcache): return — worker suspended, not killed; session continues on restore
  2. Drain ShadowBuffer (rolling 64 KB main-thread event tail)
  3. If drain is empty: return
  4. Post { type: 'flush' } to worker (fire-and-forget; worker may not complete before page dies)
  5. JSON.stringify({ sessionId, startedAt, url, interruptedAt: Date.now(), events })
  6. localStorage.setItem(`sr-recovery-${sessionId}`, json)  — swallow QuotaExceededError
  7. If config.storage.remote?.endpoint:
       navigator.sendBeacon(endpoint, Blob([json], { type: 'application/json' }))
       — returns false if payload > ~64 KB browser limit; console.warn logged

SAB path — visibilitychange handler (document, fires before pagehide in most tab-switch/mobile-lock scenarios):
  If document.hidden: post { type: 'flush' } to worker

On next SDK init (SAB and MC paths):
  Scan localStorage for `sr-recovery-*` keys.
  Open IDB connection. For each marker:
    - Remove key from localStorage first (if IDB fails, key is gone — no retry)
    - Parse JSON; if corrupted: skip (key already removed)
    - Re-encode events: encode(e).subarray(PAYLOAD_OFFSET) — payload slice, strips 10-byte slot header
    - Concatenate payloads; writeChunk(db, sessionId, lastIndex + 1, data)
    - upsertSession(db, { sessionId, startedAt, url }) — creates session record if worker never opened IDB
  Close IDB connection.
```

ShadowBuffer and UnloadHandler are Phase 1.8 deliverables (SAB path only). The MC path does not write recovery markers; the recovery scan on next start() still runs on both paths.

---

## 3. Configuration System

```typescript
interface SessionRecorderConfig {
  mode: 'lightweight' | 'standard' | 'full' | 'debug';

  session: {
    maxDuration: number | 'unlimited';
    expiresAfter: number | null;
    expiryGracePeriodMs: number;               // Default: 3_600_000 (1hr)
    maxSizeBytes: number | 'unlimited';
    onMaxSize: 'stop' | 'drop-oldest-chunks' | 'downgrade-mode' | 'warn-and-continue';
    onMaxSizeAtMinMode: 'stop' | 'warn-and-continue';
    onQuotaExhausted: 'prune-aggressive' | 'fallback-remote' | 'stop'; // Default: 'prune-aggressive'
    snapshotFetchTimeoutMs: number;            // Default: 3000
    fallbackToHrefOnFetchFailure: boolean;     // Default: true
  };

  worker: {
    strategy: 'inline-blob' | 'external' | 'provided';
    url?: string;                              // for 'external'
    worker?: Worker;                           // for 'provided' (no recovery)
    factory?: () => Worker;                    // for 'provided' with recovery support
    heartbeatIntervalMs: number;               // Default: 1000
    heartbeatTimeoutMs: number;                // Default: 5000; MUST be >= 2 * heartbeatIntervalMs
    readyTimeoutMs: number;                    // Default: 10000
    stopTimeoutMs: number;                     // Default: 5000
    batchSizeMs: number;                       // Default: 1000 — Worker flush cadence
  };

  canvas: {
    enabled: boolean;
    webgl: boolean;
    targetFPS: number;
    quality: 'exact' | 'adaptive';
    mask: boolean;
    maskSelectors: string[];
  };

  replay: {
    animationSync: 'frame-perfect' | 'approximate';
    approximateDropThreshold: number;          // Default: 2.0
    defaultSpeed: number;
    allowScrubbing: boolean;
    fastForwardCoalesce: boolean;              // Default: true (see §7.3)
  };

  storage: {
    type: 'local' | 'remote' | 'both';
    local?: {
      driver: 'indexeddb' | 'opfs';
      compressionLevel: 0 | 1 | 2;
    };
    remote?: {
      endpoint: string;
      protocol: 'websocket' | 'http-batch';
      batchIntervalMs: number;
      retryAttempts: number;
      retryBackoffMs: number;
      onRetryExhausted: 'drop' | 'emit-error' | 'fallback-local';
    };
    checkpointInterval: {
      domMs: number;                           // Default: 5000
      webglMs: number;                         // Default: 30000
    };
  };

  eventQueue: {
    capacity: number;                          // Default: 8192
    slotSizeBytes: number;                     // Default: 256
    onOverflow: 'drop-newest' | 'drop-oldest' | 'warn-and-continue';
  };

  mc: {
    bufferCount: number;                       // Default: 2 (double-buffer)
    batchSizeBytes: number;                    // Default: 256_000
  };

  privacy: {
    maskInputs: boolean;
    maskSelectors: string[];
    blockSelectors: string[];
    captureClipboardContent: boolean;          // Default: false
    captureDragContent: boolean;               // Default: false
    redactUrlParams: string[];                 // Default: ['token','api_key','apikey','session','code','state','signin','auth']
    redactUrlParamsPattern?: RegExp;
  };

  captureEventsAt: 'document' | 'window' | 'both'; // Default: 'both'

  logLevel: 'debug' | 'info' | 'warn' | 'error';   // Default: 'warn'

  plugins: RecorderPlugin[];
}
```

### Config Validation

`createRecorder()` throws `RecorderError('invalid-config')` on:

| Violation                                                        | Reason                                                  |
|------------------------------------------------------------------|---------------------------------------------------------|
| `worker.heartbeatTimeoutMs < worker.heartbeatIntervalMs * 2`     | Would always fire before first heartbeat could arrive   |
| `worker.strategy === 'provided'` without `worker` or `factory`   | Required field missing                                  |
| `worker.strategy === 'external'` without `url`                   | Required field missing                                  |
| `storage.type === 'remote'` without `storage.remote.endpoint`    | Required field missing                                  |
| `eventQueue.slotSizeBytes < 32`                                  | Slot must hold the 8-byte header + minimal payload      |
| `eventQueue.capacity` not a power of 2                           | Required for efficient modulo via bitmask               |

### Mode Presets

| Feature                      | `lightweight` | `standard` | `full`     | `debug`    |
|------------------------------|---------------|------------|------------|------------|
| DOM mutations                | ✅             | ✅          | ✅          | ✅          |
| User events                  | ✅             | ✅          | ✅          | ✅          |
| Clipboard/drag events        | ✅             | ✅          | ✅          | ✅          |
| SPA navigation               | ✅             | ✅          | ✅          | ✅          |
| `adoptedStyleSheets`         | ✅             | ✅          | ✅          | ✅          |
| `document.styleSheets`       | ✅             | ✅          | ✅          | ✅          |
| `insertRule`/`deleteRule`    | ✅             | ✅          | ✅          | ✅          |
| Form property state          | ✅             | ✅          | ✅          | ✅          |
| Canvas 2D                    | ❌             | ✅          | ✅          | ✅          |
| `OffscreenCanvas`            | ❌             | ✅          | ✅          | ✅          |
| WebGL                        | ❌             | ❌          | ✅          | ✅          |
| `gl.getError()` after calls  | ❌             | ❌          | ❌          | ✅          |
| Performance marks            | ❌             | ❌          | ❌          | ✅          |
| Network metadata             | ❌             | ❌          | ❌          | ✅          |
| DOM checkpoint interval      | 10s           | 5s         | 5s         | 3s         |
| WebGL checkpoint interval    | —             | —          | 30s        | 15s        |
| Overhead target (SAB)        | <1ms/frame    | <3ms/frame | <5ms/frame | <8ms/frame |
| Overhead target (MC)         | <2ms/frame    | <4ms/frame | <6ms/frame | <9ms/frame |

---

## 4. Recording Layer

### 4.1 DOM Observer

**MutationObserver setup** — observe `document.documentElement` (root `<html>`) to catch both `<head>` and `<body>` changes:

```typescript
const observer = new MutationObserver(handleMutations);
observer.observe(document.documentElement, {
  childList:        true,    // node additions/removals
  attributes:       true,
  attributeOldValue: false,  // we record new value; don't need old
  characterData:    true,
  characterDataOldValue: false,
  subtree:          true,    // observe descendants
  // No attributeFilter — record all attributes (sanitization filters drop on*)
});
```

Captures:
- Node additions/removals (added nodes fully serialized; removals by node ID)
- Attribute changes: `[nodeId, attrName, newValue]` (filtered through `sanitizeAttribute`)
- Character data changes (filtered when target is `<script>` or `<style>`)
- Inline style mutations (computed style snapshotted on first record)
- `<title>` changes — captured by the same observer when `<head>` subtree is observed

```typescript
class NodeRegistry {
  private map = new WeakMap<Node, number>();
  private counter = 0;

  getId(node: Node): number {
    if (!this.map.has(node)) this.map.set(node, ++this.counter);
    return this.map.get(node)!;
  }

  has(node: Node): boolean {
    return this.map.has(node);
  }

  snapshot(root: Element): SerializedNode {
    return this.serializeNode(root);
  }
}
```

**Sanitization integration**: Every node-add and attribute-change passes through sanitization **before** serialization (not just at initial snapshot):

```typescript
function sanitizeNode(node: Element): Element | null {
  if (node.tagName === 'SCRIPT' || node.tagName === 'NOSCRIPT') {
    return createTemplatePlaceholder('script');
  }
  if (node.tagName === 'META' && node.getAttribute('http-equiv') === 'refresh') {
    return null; // drop
  }
  if (node.tagName === 'SVG') {
    sanitizeSvgTree(node); // recursively strip SVG <script>, xlink:href javascript:
  }
  // Sanitize all attributes via sanitizeAttribute below
  for (const attr of Array.from(node.attributes)) {
    const result = sanitizeAttribute(attr.name, attr.value);
    if (result === null) node.removeAttribute(attr.name);
    else if (result.value !== attr.value) node.setAttribute(attr.name, result.value);
  }
  return node;
}

function sanitizeAttribute(name: string, value: string): { name: string; value: string } | null {
  // Drop event handlers — strict regex to avoid false positives on data-on-*, aria-*
  if (/^on[a-z]+$/i.test(name)) return null;

  // Neutralize javascript: and data:text/html in known URL attributes
  if (['href','src','xlink:href','action','formaction'].includes(name.toLowerCase())) {
    const trimmed = value.trim().toLowerCase();
    if (trimmed.startsWith('javascript:') || trimmed.startsWith('data:text/html')) {
      return { name, value: '#' };
    }
  }

  return { name, value };
}
```

Applied to: initial `FullSnapshot`, every mutation (node-add and attribute-change), every `adoptedStyleSheets` rule.

**Form property state** (live `.value`, `.checked`, `.selectedIndex` — not observable via `MutationObserver`):

```typescript
function serializeFormState(node: Element): FormState | null {
  if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)
    return { liveValue: node.value, liveChecked: (node as HTMLInputElement).checked };
  if (node instanceof HTMLSelectElement)
    return { liveSelectedIndex: node.selectedIndex };
  return null;
}
```

Each DOM checkpoint includes a `formState` map (`nodeId → FormState`).

**`blockSelectors` semantics**: Elements matching are **replaced with a placeholder** in the snapshot (not omitted):
```html
<div data-sr-blocked
     style="background:#eee; width:{recorded}px; height:{recorded}px;"
     data-sr-original-tag="{tagName}" />
```
The placeholder has a node ID; child nodes are not serialized. Event targets inside blocked elements resolve to the nearest recorded ancestor.

**Stylesheet inlining**: At startup, every `<link rel="stylesheet">` is fetched and inlined. Recursive `@import` resolution. `@font-face` URLs fetched and base64-encoded. Per §11.1 startup sequence.

#### 4.1.1 Two Stylesheet Paths — Adopted AND Regular

The recorder wraps both `adoptedStyleSheets` (CSS-in-JS) and `document.styleSheets` (`<style>` and `<link>`-loaded sheets). Either can be mutated via `insertRule`/`deleteRule`/`replaceSync` at runtime.

**Adopted sheets path** (CSS-in-JS):

```typescript
const wrappedSheets = new WeakSet<CSSStyleSheet>();

const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'adoptedStyleSheets')!;
const prevSetter = desc.set!;

Object.defineProperty(Document.prototype, 'adoptedStyleSheets', {
  configurable: true,
  get: desc.get,
  set(sheets: CSSStyleSheet[]) {
    sheets.forEach(sheet => wrapCSSStyleSheet(sheet));
    for (const d of globalDispatchers) {
      if (d.active) d.recordAdoptedStyleSheets(sheets);
    }
    prevSetter.call(this, sheets);
  }
});

function wrapCSSStyleSheet(sheet: CSSStyleSheet) {
  if (wrappedSheets.has(sheet)) return; // double-wrap guard
  wrappedSheets.add(sheet);
  const sheetId = sheetRegistry.register(sheet);

  const origInsert = sheet.insertRule.bind(sheet);
  sheet.insertRule = (rule, index) => {
    const result = origInsert(rule, index);
    for (const d of globalDispatchers) {
      if (d.active) d.recordCSSInsert(sheetId, rule, index ?? 0);
    }
    return result;
  };

  const origDelete = sheet.deleteRule.bind(sheet);
  sheet.deleteRule = (index) => {
    origDelete(index);
    for (const d of globalDispatchers) {
      if (d.active) d.recordCSSDelete(sheetId, index);
    }
  };

  if ('replaceSync' in sheet) {
    const origReplaceSync = (sheet as any).replaceSync.bind(sheet);
    (sheet as any).replaceSync = (text: string) => {
      origReplaceSync(text);
      for (const d of globalDispatchers) {
        if (d.active) d.recordCSSReplaceSync(sheetId, text);
      }
    };
  }
}
```

**Regular sheets path** — at recorder start, walk `document.styleSheets`:

```typescript
// Called once during startup, after observer install:
function wrapDocumentStyleSheets() {
  for (const sheet of document.styleSheets) {
    try {
      wrapCSSStyleSheet(sheet as CSSStyleSheet);
    } catch (err) {
      // Cross-origin stylesheets throw on .cssRules / .insertRule access
      log('warn', 'cross-origin-stylesheet', { href: (sheet as any).href });
    }
  }
}
```

**Dynamically added regular sheets**: When the MutationObserver sees a `<style>` or `<link rel="stylesheet">` element added, schedule a microtask to wrap the resulting sheet:

```typescript
function handleNodeAdded(node: Node) {
  // ... regular mutation handling ...
  if (node instanceof HTMLStyleElement || (node instanceof HTMLLinkElement && node.rel === 'stylesheet')) {
    queueMicrotask(() => {
      if (node.sheet) wrapCSSStyleSheet(node.sheet);
    });
  }
}
```

The double-wrap guard (`wrappedSheets`) ensures the same sheet wrapped via both paths isn't doubled.

### 4.2 Event Capturer

| Category    | Events                                                              | Default Behavior      |
|-------------|---------------------------------------------------------------------|-----------------------|
| Pointer     | `pointerdown`, `pointermove`, `pointerup`                           | Captured              |
| Keyboard    | `keydown`, `keyup` (key only — no value)                            | Captured              |
| Input       | `input`, `change`                                                   | Captured              |
| Focus       | `focusin`, `focusout`                                               | Captured              |
| Scroll      | `scroll` (throttled)                                                | Captured              |
| Resize      | `resize` (viewport)                                                 | Captured              |
| Visibility  | `visibilitychange`                                                  | Captured              |
| Selection   | `selectionchange`                                                   | Captured              |
| Navigation  | `pushState`, `replaceState`, `popstate`                             | URL params redacted   |
| Clipboard   | `paste`, `copy`, `cut`                                              | Event captured; content elided unless `privacy.captureClipboardContent: true` |
| Drag        | `dragstart`, `drop`                                                 | Event captured; DataTransfer elided unless `privacy.captureDragContent: true` |

All events timestamped via `performance.now()` at capture time on the main thread.

**`captureEventsAt` config**: Default `'both'` — listeners registered on both `document` and `window`. Mitigates `stopImmediatePropagation` from host capture-phase listeners. Limitation documented: the recorder cannot guarantee event capture if host code calls `stopImmediatePropagation` in capture phase on both `document` and `window`.

**Shadow DOM event target correction**:
```typescript
function handlePointerDown(e: Event) {
  const actualTarget = e.composedPath()[0] as Element;
  const nodeId = nodeRegistry.getId(actualTarget);
  for (const d of globalDispatchers) {
    if (d.active) d.recordPointerEvent({
      type: 'pointerdown',
      targetNodeId: nodeId,
      retargeted: !nodeRegistry.has(actualTarget),
      ts: performance.now()
    });
  }
}
document.addEventListener('pointerdown', handlePointerDown, { capture: true });
window.addEventListener('pointerdown', handlePointerDown, { capture: true });
```

**SPA Navigation capture with URL token redaction**:
```typescript
const prevPushState = history.pushState;
history.pushState = function(state, title, url) {
  prevPushState.apply(this, [state, title, url]);
  const fullUrl = String(url ?? location.href);
  const redacted = redactUrl(fullUrl);
  for (const d of globalDispatchers) {
    if (d.active) d.recordNavigation(redacted);
  }
};

function redactUrl(url: string): string {
  try {
    const u = new URL(url, location.href);
    for (const p of config.privacy.redactUrlParams) {
      if (u.searchParams.has(p)) u.searchParams.set(p, '[REDACTED]');
    }
    return u.toString();
  } catch { return url; }
}
```

**Clipboard event handling** (`privacy.captureClipboardContent: false` by default):
```typescript
function handlePaste(e: ClipboardEvent) {
  for (const d of globalDispatchers) {
    if (!d.active) continue;
    d.recordClipboardEvent({
      type: 'clipboard-paste',
      targetNodeId: nodeRegistry.getId(e.composedPath()[0] as Element),
      content: d.config.privacy.captureClipboardContent
        ? e.clipboardData?.getData('text/plain') ?? '<elided>'
        : '<elided>',
      ts: performance.now()
    });
  }
}
```

Similar for `copy`, `cut`, `dragstart`, `drop`.

**Monkey-patch chaining pattern** is used throughout. All global patches:
- Capture the previous implementation
- Install with `configurable: true` (for `Object.defineProperty` cases)
- Call through to the previous implementation
- Fan out to all active dispatchers

### 4.3 Event Queue

Ring buffer with `Atomics` and event IDs (§2.2). Overflow policies via `eventQueue.onOverflow`:
- `drop-newest` (default), `drop-oldest`, `warn-and-continue`

Worker `processingBuffer` is pre-allocated. MC double-buffer with backpressure (§2.1).

### 4.4 Serialization

Per-event binary format (slot payload):
```
[event_id: u32][event_type: u8][reserved: u8][timestamp: f64][payload_length: u16][payload: bytes]
```

`format_version` is in the session header only. Per-chunk compression (zstd / deflate).

**ShadowBuffer + UnloadHandler** (Phase 1.8): A rolling 64 KB main-thread event ring (ShadowBuffer) shadow-copies every emitted event. On pagehide, UnloadHandler drains the buffer and writes a JSON recovery marker to localStorage (and optionally fires sendBeacon). On next start(), a recovery scan merges markers back into IndexedDB. SAB path only; the rolling tail bounds the unrecoverable overlap window to ≤64 KB or one flush interval.

---

## 5. Canvas Strategy — 2D Context

### 5.1 Standard Canvas Interception (Memoized)

Proxies are memoized so `ctx1 === ctx2` for repeated `getContext()` calls — required by every canvas library (Three.js, Chart.js, Konva, Fabric.js).

```typescript
const canvas2DProxyMap = new WeakMap<CanvasLike, CanvasRenderingContext2D>();

function interceptCanvas2D(canvas: HTMLCanvasElement, canvasId: number) {
  const realGetContext = canvas.getContext.bind(canvas);
  canvas.getContext = function(contextType: string, ...args: any[]) {
    const ctx = realGetContext(contextType, ...args);
    if (contextType !== '2d' || !ctx) return ctx;

    const cached = canvas2DProxyMap.get(canvas);
    if (cached) return cached;

    const proxy = createCanvas2DProxy(ctx, canvasId, getOrCreateEpoch(canvas));
    canvas2DProxyMap.set(canvas, proxy);
    return proxy;
  };
}

function onContextLost(canvas: CanvasLike) {
  canvas2DProxyMap.delete(canvas);
}
```

Same memoization for WebGL — `webglProxyMap`.

### 5.2 Context Epoch Tracking

```typescript
type CanvasLike = HTMLCanvasElement | OffscreenCanvas;

const canvasEpochMap   = new WeakMap<CanvasLike, number>();
const canvasHasContext = new WeakMap<CanvasLike, boolean>();

function getOrCreateEpoch(canvas: CanvasLike): number {
  if (!canvasHasContext.has(canvas)) {
    canvasEpochMap.set(canvas, 0);
    canvasHasContext.set(canvas, true);
  }
  return canvasEpochMap.get(canvas)!;
}

function incrementEpoch(canvas: CanvasLike): number {
  const next = (canvasEpochMap.get(canvas) ?? 0) + 1;
  canvasEpochMap.set(canvas, next);
  return next;
}
```

### 5.3 Proxy Construction

```typescript
function createCanvas2DProxy(ctx, canvasId, epoch): CanvasRenderingContext2D {
  return new Proxy(ctx, {
    get(target, prop) {
      const value = target[prop as keyof CanvasRenderingContext2D];
      if (typeof value === 'function') {
        return (...args: any[]) => {
          for (const d of globalDispatchers) {
            if (d.active) d.recordCanvas2DCall(canvasId, epoch, prop as string, args);
          }
          return (value as Function).apply(target, args);
        };
      }
      return value;
    },
    set(target, prop, value) {
      for (const d of globalDispatchers) {
        if (d.active) d.recordCanvas2DProp(canvasId, epoch, prop as string, value);
      }
      (target as any)[prop] = value;
      return true;
    }
  });
}
```

### 5.4 OffscreenCanvas (with Monkey-Patch Chaining)

```typescript
const OriginalOffscreenCanvas = globalThis.OffscreenCanvas;
globalThis.OffscreenCanvas = new Proxy(OriginalOffscreenCanvas, {
  construct(target, args) {
    const canvas = new target(...args);
    const offscreenId = offscreenCanvasRegistry.register(canvas);
    interceptCanvas2D(canvas as any, offscreenId);
    interceptWebGL(canvas as any, offscreenId);
    return canvas;
  }
});
```

**`transferControlToOffscreen` interception**: Inject recorder shim into receiving Worker via Blob URL rewriting or `importScripts`. CSP-blocked Workers fall back to periodic `ImageBitmap` snapshots at `targetFPS`.

### 5.5 `createImageBitmap` Interception (Synchronous Pre-Snapshot)

```typescript
const origCreateImageBitmap = globalThis.createImageBitmap;

globalThis.createImageBitmap = async (source: ImageBitmapSource, ...args: any[]) => {
  const preSnapshot = snapshotMutableSourceSync(source);
  const bitmap = await origCreateImageBitmap(source, ...args);
  const snapshot = preSnapshot ?? await snapshotImageSource(source);
  imageBitmapSnapshotRegistry.set(bitmap, snapshot);
  return bitmap;
};

function snapshotMutableSourceSync(source: ImageBitmapSource): CanvasSnapshot | null {
  if (source instanceof HTMLCanvasElement || source instanceof OffscreenCanvas) {
    return snapshotCanvasSync(source);
  }
  if (source instanceof HTMLVideoElement
   || (typeof VideoFrame !== 'undefined' && source instanceof VideoFrame)) {
    return snapshotVideoFrameSync(source);
  }
  return null;
}

function snapshotCanvasSync(source: HTMLCanvasElement | OffscreenCanvas): CanvasSnapshot | null {
  try {
    const ctx = source.getContext('2d');
    if (ctx) {
      return ctx.getImageData(0, 0, source.width, source.height);
    }
    // WebGL canvas — use drawImage into scratch 2D canvas to composite the current frame
    return snapshotWebGLCanvasSync(source);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'SecurityError') {
      recordEvent({ type: 'canvas-tainted-snapshot', ts: performance.now() });
      log('warn', 'tainted-canvas-fallback', { message: 'Cross-origin canvas not snapshottable' });
      return null;
    }
    throw err;
  }
}

function snapshotWebGLCanvasSync(source: HTMLCanvasElement | OffscreenCanvas): CanvasSnapshot | null {
  // Workaround for preserveDrawingBuffer: false — use drawImage from scratch 2D canvas
  // which composites the current WebGL frame.
  const scratch = scratchCanvasPool.acquire(source.width, source.height);
  try {
    const sctx = scratch.getContext('2d')!;
    sctx.drawImage(source as any, 0, 0);
    return sctx.getImageData(0, 0, source.width, source.height);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'SecurityError') {
      recordEvent({ type: 'canvas-tainted-snapshot', ts: performance.now() });
      return null;
    }
    return null;
  } finally {
    scratchCanvasPool.release(scratch);
  }
}
```

Scratch canvas pool used inside `snapshotVideoFrameSync` and `snapshotWebGLCanvasSync` to avoid per-call allocations.

### 5.6 Serializable Args

| Arg Type               | Strategy                                                            |
|------------------------|---------------------------------------------------------------------|
| Primitives             | Store as-is                                                         |
| `Path2D`               | Track by ID; record construction calls                              |
| `ImageBitmap`          | Pre-snapshotted blob from registry; deduplicate by hash             |
| `HTMLImageElement`     | Record `src`; player re-fetches                                     |
| `HTMLCanvasElement`    | Reference by canvas ID + epoch                                      |
| `OffscreenCanvas`      | Reference by offscreen canvas ID                                    |
| `HTMLVideoElement`     | Pre-snapshotted frame from registry                                 |
| `CanvasGradient`       | Track by ID; record `createLinearGradient` + `addColorStop`         |
| `CanvasPattern`        | Track by ID; record `createPattern`                                 |

### 5.7 Canvas Privacy

`canvas.mask = true` or matching `canvas.maskSelectors`: all draw ops replaced with blank fill.

---

## 6. Canvas Strategy — WebGL State Machine

### 6.1 WebGL State Model

(Same as v5: Program, Buffer, VAO, Texture, Framebuffer, Pipeline with complete `StencilState` + `pixelStore`, Transform Feedback, UBO, Sync, deleted objects, extensions.)

### 6.2 Object Tracking

```typescript
class WebGLObjectRegistry {
  private buffers   = new Map<WebGLBuffer, number>();
  private textures  = new Map<WebGLTexture, number>();
  // ... programs, shaders, fbos, rbos, vaos, tfos, samplers, queries, syncs
  private deleted   = new Set<number>();
  private counter   = 0;

  register(obj: WebGLObject): number { /* ... */ }
  getId(obj: WebGLObject | null): number | null { /* ... */ }
  delete(id: number): void { this.deleted.add(id); }
  isDeleted(id: number): boolean { return this.deleted.has(id); }
}
```

### 6.3 WebGL Interceptor (Memoized + `gl.getError` in debug + Dispatcher)

`DELETE_METHODS` hoisted to module constant. Proxy memoized via `webglProxyMap`.

```typescript
const DELETE_METHODS = new Set([
  'deleteBuffer','deleteTexture','deleteProgram','deleteShader',
  'deleteFramebuffer','deleteRenderbuffer','deleteVertexArray',
  'deleteTransformFeedback','deleteSampler','deleteQuery','deleteSync'
]);

function createWebGLProxy(gl, canvasId: number, registry: WebGLObjectRegistry, mode: Mode) {
  const epoch = getOrCreateEpoch(gl.canvas as CanvasLike);

  return new Proxy(gl, {
    get(target, prop) {
      const value = (target as any)[prop];
      if (typeof value !== 'function') return value;

      if (prop === 'getExtension') {
        return (name: string) => {
          const ext = (target as any).getExtension(name);
          if (!ext) return null;
          return createExtensionProxy(ext, name, canvasId, epoch, registry, mode);
        };
      }

      return (...args: any[]) => {
        let result: any, glError: string | null = null;
        try { result = value.apply(target, args); }
        catch (err) { glError = String(err); }

        registerIfWebGLObject(result, registry);

        if (DELETE_METHODS.has(prop as string) && args[0]) {
          const id = registry.getId(args[0]);
          if (id !== null) registry.delete(id);
        }

        let stateError: number | null = null;
        if (mode === 'debug' && typeof (target as any).getError === 'function') {
          const code = (target as any).getError();
          if (code !== 0) stateError = code;
        }

        for (const d of globalDispatchers) {
          if (d.active) d.recordWebGLCall(canvasId, epoch, prop as string, args, result, registry, glError, stateError);
        }

        if (glError !== null) throw new Error(glError);
        return result;
      };
    }
  });
}
```

### 6.4 Extension Proxying

#### 6.4.1 Canonical Extension Proxy Pattern

(Same as V5.)

### 6.5–6.13

(Uniform tracking, shader source capture, buffer/texture data capture, render-to-texture ordering, sync objects, `readPixels` handling, and checkpoint format. `cleanBufferRefs` format specified:)

```typescript
cleanBufferRefs: Map<number, { chunkIndex: number; byteOffset: number; byteLength: number }>;
```

During replay, restoring a clean buffer: load chunk N, seek to byteOffset, read byteLength bytes, upload via `gl.bufferData`.

### 6.10 Context Loss with Fallback

(Same as V5.)

---

## 7. Playback Layer

### 7.1 Replay Clock

(Same as v5.)

### 7.2 Event Replay Scheduler

(Same as v5. Replay layer deduplicates events by `event_id` — at-least-once delivery from the recorder produces a stream where duplicates are possible but always recoverable via ID-based dedup.)

### 7.3 Scrubbing — With Fast-Forward Coalescing

`player.prefetch(fromTs, toTs)` translates time range to chunk indices via binary search on checkpoint index.

Scrub sequence:
1. Binary search checkpoint index for nearest `C` where `C.ts <= T`
2. Restore DOM from `C`: apply full snapshot; rebuild node ID map; apply `formState`
3. Restore Canvas 2D from `C`
4. Restore WebGL from `C`: dirty buffers re-uploaded; clean buffers from stream-offset refs; texture params and pixelStore state restored
5. Fast-forward delta `C.ts → T` with coalescing (see below)
6. Blit GL framebuffer to visible canvas
7. Resume playback from `T`

**Fast-forward coalescing** (`replay.fastForwardCoalesce: true` by default):

| Event type                            | Coalesce strategy                              |
|---------------------------------------|------------------------------------------------|
| `input` on same nodeId                | Apply only the last value                      |
| `scroll` on same target               | Apply only the last position                   |
| `resize` (viewport)                   | Apply only the last dimensions                 |
| Pointer/keyboard/click                | Never coalesced — semantically distinct        |
| DOM mutations                         | Never coalesced — each represents state change |
| Canvas calls                          | Never coalesced — order matters                |
| Navigation                            | Never coalesced — each is a distinct route     |

Coalescing applies only during fast-forward (scrubbing). Real-time playback dispatches every event.

### 7.4 Animation Sync

(Same as v5.)

### 7.5 DOM Replayer

(Same as v5: sandboxed iframe sized to recorded viewport with letterboxing; `<base href>` applied; `allow-same-origin` only.)

---

## 8. Storage Pipeline

### 8.1 Chunk Format and Version Contract

```
Session File Layout
├── Header
│   ├── magic: [0x53, 0x52, 0x45, 0x43] ("SREC")
│   ├── format_version: u8
│   ├── sdk_version: string
│   ├── sdk_feature_flags: u32 bitmap (WEBGL2_USED, OFFSCREEN_CANVAS_USED, etc.)
│   ├── config_hash: u32
│   ├── recorded_viewport: { width: u16, height: u16 }
│   ├── startTs: f64
│   ├── startAt: f64
│   └── metadata: msgpack map
├── Checkpoint Index: sorted [ts: f64, chunkOffset: u32]
└── Chunks (variable length)
```

Player supports current + 2 prior format versions. Player validates `sdk_feature_flags` — refuses to play if a flag is set that the player's runtime can't support.

### 8.1.1 Phase 1.x Format (`SREC` v1) and `npx reel inspect`

The full chunk format described in §8.1 is the target for Phase 4+. During Phase 1.x, sessions are stored using a simplified `SREC v1` binary format owned by `@reel/session`:

```
magic:           4 bytes   "SREC" (0x53 0x52 0x45 0x43)
format_version:  1 byte    0x01
sessionIdLength: 1 byte    uint8 (max 255 UTF-8 bytes)
sessionId:       N bytes   UTF-8
startedAt:       8 bytes   int64 big-endian (ms since epoch)
stoppedAt:       8 bytes   int64 big-endian (ms since epoch)
urlLength:       2 bytes   uint16 big-endian (max 65535 UTF-8 bytes)
url:             M bytes   UTF-8
chunkCount:      4 bytes   uint32 big-endian
[chunkLength:    4 bytes   uint32 big-endian  ]  ← repeated chunkCount times
[chunkData:      chunkLength bytes             ]
```

`@reel/session` ships a thin `npx reel inspect <file.reel>` command that validates magic bytes and pretty-prints the session header and per-chunk byte sizes. Event decoding is out of scope for `inspect` (it requires the `@reel/core` codec; `@reel/session` has no dependency on `@reel/core`). The full interactive session viewer with event replay is the `cli` package deferred to Phase 5b.

`shareUrl` is stored in IDB only — it is never written to the `.reel` file.

**Format version upgrade protocol:** `FORMAT_VERSION` is currently `0x01`. When a new version is introduced, `decodeReelFile` will throw a `ReelFormatError` with `code: 'unsupported-version'` and `version: N`. Callers should catch this and either upgrade the file or reject it. New `FORMAT_VERSION` constants are added to `@reel/session/src/format.ts`; old versions remain decodeable until explicitly deprecated.

### 8.2 Local Storage — IndexedDB

(Flattened top-level metadata + `session_meta` companion store with indexes. Atomic compaction transaction across stores — same as v5.)

### 8.3 Local Storage — OPFS

Progressive enhancement; auto-fallback to IndexedDB. One file per session; seek to chunk offsets. **Synchronous handles available only in Workers** — the main thread cannot do sync OPFS writes (see §2.7 unload reachability). Compaction via write-new-file-then-rename (atomic on most platforms).

### 8.4 Remote Streaming

(Cumulative ack + nack + gap timeout + idempotency — same as v5.)

### 8.5 Session Expiration and Grace Period

(Same as v5.)

### 8.6 Storage Quota Management

(Same as v5: `stop` | `drop-oldest-chunks` | `downgrade-mode` | `warn-and-continue` + `onQuotaExhausted` for browser-level quota.)

### 8.7 Cross-Version Compatibility

(Same as v5.)

---

## 9. Security Model

(Same as v5: §9.1 sanitization integrated with both initial snapshot and MutationObserver; SVG sanitization; `<base href>` applied to replay iframe; §9.2 sandbox is `allow-same-origin` only — no scripts, no forms; §9.3 threat model with all categories.)

---

## 10. UI Requirements

(Same as v5: §10.1 timeline with icons+color; §10.5 keyboard navigation; §10.6 ARIA + screen reader; §10.7 i18n; §10.8 offline resilience; §10.9 responsive design.)

**Cross-origin iframe placeholder** (referenced in Phase 6 testing): rectangle sized to iframe outer dimensions, styled `background: #f0f0f0; border: 1px dashed #999;`, with centered text "Cross-origin iframe: {src}" — visible only in debug mode or via UI toggle.

**Multi-tab session replay UI** (Phase 4+): when replaying a grouped multi-tab session, the player UI displays a tab strip showing all tabs in the group. As replay flows through time, the active tab in the strip switches to match where the user was interacting. Each tab in the strip shows its URL/title and a timeline segment indicating when it was active. The replay iframe renders the DOM of whichever tab is currently active at the playhead position.

---

## 11. API Surface

### 11.1 Recording and Startup Sequence

```
Startup sequence:
  1. Validate config (§3 Config Validation); throw on invalid
  2. Detect SAB → select transport
  3. Spawn Worker (per worker.strategy — §2.5)
  4. Worker posts 'ready'; main thread sends config + SAB handles
     (timeout: worker.readyTimeoutMs, default 10s)
  5. Worker begins readLoop; updates HEARTBEAT_TS via Atomics
  6. Main thread starts heartbeat monitoring
  7. Register dispatcher in globalDispatchers
  8. Install DOM observer (on document.documentElement, full options per §4.1)
  9. Install global patches (if not already installed by another recorder)
 10. Install event capturer (listeners on document AND window)
 11. Install canvas/WebGL proxies (memoized; per §5.1, §6.3)
 12. Wrap pre-existing document.adoptedStyleSheets
 13. Wrap pre-existing document.styleSheets (§4.1.1)
 14. Async stylesheet inlining (timeout fallback + CORS + @import + font URLs)
 15. Serialize FullSnapshot (sync DOM traversal including formState; sanitization applied)
 16. Write FullSnapshot as first chunk — buffered events from step 8 onward flush after it
 17. Run localStorage recovery scan (§11.1.1) — before installRecording(); merges any interrupted-session markers into IDB
 18. Construct ShadowBuffer (SAB path only); call installRecording(); construct and install UnloadHandler (SAB path only; registers after EventCapturer for correct AT_TARGET ordering)
 19. State machine: starting → recording
 20. start() resolves with { id, startTs, startAt }
 21. Fire on('start') event

Race conditions (per state machine §11.1.2):
  pause()   before start() resolves → deferred; applied immediately after FullSnapshot
  stop()    before start() resolves → start() rejects RecorderError('stopped-before-start');
                                       stop() resolves cleanly with null session
  discard() before start() resolves → same as stop pattern, with on('discarded') fired

Failure cases:
  Worker init/ready timeout → start() rejects: RecorderError('worker-init-timeout')
  All stylesheet fetches fail + fallback disabled → start() rejects
  FullSnapshot failure → start() rejects
```

### 11.1.1 Unload Handling

```typescript
// SAB path only — installed after installRecording() to preserve AT_TARGET listener order
class UnloadHandler {
  install(sessionId, startedAt, url, config, shadowBuffer, worker) {
    // visibilitychange: proactive flush before pagehide fires
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) return;
      worker?.postMessage({ type: 'flush' }); // worker still alive; IDB writes complete normally
    });

    window.addEventListener('pagehide', (e) => {
      if (e.persisted) return; // bfcache — worker suspended, not killed; session continues on restore

      const events = shadowBuffer.drain(); // drain first
      if (events.length === 0) return;     // empty tail — nothing to recover

      worker?.postMessage({ type: 'flush' }); // fire-and-forget; may not complete before unload
      const json = JSON.stringify({ sessionId, startedAt, url, interruptedAt: Date.now(), events });
      try { localStorage.setItem(`sr-recovery-${sessionId}`, json); } catch { /* QuotaExceededError */ }
      if (config.storage.remote?.endpoint) {
        try {
          const sent = navigator.sendBeacon(config.storage.remote.endpoint,
            new Blob([json], { type: 'application/json' }));
          if (!sent) console.warn('[reel] sendBeacon rejected payload (> 64 KB); localStorage is primary');
        } catch { /* sendBeacon unsupported */ }
      }
    });
  }

  uninstall() { /* removes all listeners */ }
  updateWorker(worker) { this.worker = worker; } // call after crash respawn
}

// Recovery scan — runs on both SAB and MC paths, inside recorder.start() before installRecording()
async function recoverFromLocalStorage(recoveryKeys) {
  const db = await openDB().catch(() => null);
  if (!db) return; // IDB unavailable — markers retained for next start()
  for (const key of recoveryKeys) {
    try { localStorage.removeItem(key); } catch { /* locked environment */ }
    const raw = localStorage.getItem(key); // already removed — re-get is null; use pre-read value
    // Pattern: removeItem first, then parse; if corrupted, key is already gone
    const { sessionId, startedAt, url, events } = JSON.parse(raw);
    const lastIndex = await getLastChunkIndex(db, sessionId);
    const payloads = events.map(e => encode(e).subarray(PAYLOAD_OFFSET));
    // concatenate payloads into one Uint8Array
    await writeChunk(db, sessionId, lastIndex + 1, data);
    await upsertSession(db, { sessionId, startedAt, url }); // create session record if none exists
  }
  db.close();
}
```

### 11.1.2 State Machine

```
States: idle | starting | recording | paused | stopping | stopped

Transitions:
  idle      → starting   (start() called)
  starting  → recording  (start() resolves)
  starting  → stopped    (start() rejects or stop()/discard() during start)
  recording → paused     (pause())
  recording → stopping   (stop())
  recording → stopped    (discard())
  paused    → recording  (resume())
  paused    → stopping   (stop())
  paused    → stopped    (discard())
  stopping  → stopped    (Worker drain complete OR stop timeout)
  stopped   → (terminal)

Method behavior by state (legend: ✓=ok, def=deferred, inflight=returns existing promise, rej=reject, noop=no-op):

                idle  starting  recording  paused  stopping  stopped
  start()       ✓     inflight  rej        rej     rej       rej
  stop()        rej   def       ✓          ✓       inflight  noop (cached)
  pause()       rej   def       ✓          noop    rej       rej
  resume()      rej   def       noop       ✓       rej       rej
  discard()     rej   def       ✓          ✓       ✓         noop (cached)
  addMetadata() rej   queued    ✓          ✓       rej       rej
  getStats()    ✓     ✓         ✓          ✓       ✓         ✓ (frozen)
```

### 11.2 API Reference

```typescript
import { createRecorder } from '@session-recorder/core';

// SSR-safe: in Node.js context, returns a no-op recorder
const recorder = createRecorder({ mode: 'standard' });
await recorder.start();
recorder.addMetadata({ userId: 'abc123', route: '/checkout' });

recorder.pause();
recorder.resume();
recorder.isPaused();

const stats = recorder.getStats();  // synchronous snapshot with staleness fields

await recorder.stop();        // graceful drain + terminate; finalize and persist
// OR
await recorder.discard();     // immediate terminate; delete local; DELETE remote (best-effort)
```

```typescript
// Export a stored session as a .reel binary (works for historical sessions too)
// Throws ReelError('session-not-found') | ReelError('session-not-stopped') | ReelError('storage-unavailable')
const binary: Uint8Array = await recorder.exportSession(sessionId);

// Manually upload a session; returns { shareUrl? } from the server response.
// Throws ReelError('upload-not-configured') if no uploadUrl was set.
// Throws UploadError('upload-in-progress') if the same session is already uploading.
// Does NOT emit on('upload-error') — all failures propagate as rejections.
const result = await recorder.uploadSession(sessionId);
// result.shareUrl may be undefined if the server didn't return one

// Auto-upload on clean stop — configure uploadUrl at recorder construction:
const recorder = createRecorder({ uploadUrl: 'https://your-server.example.com/sessions' });
// After stop() resolves, a background upload fires automatically (fire-and-forget).
// Listen for upload-error to handle failures:
recorder.on('upload-error', (payload) => {
  // payload.code: 'assembly-failed' | 'upload-failed' | 'invalid-url' |
  //               'insecure-url' | 'share-url-storage-failed'
  console.error('Upload failed', payload.code, payload.cause);
});
// Note: calling uploadSession() immediately after stop() for the same session will
// throw UploadError('upload-in-progress') if the auto-upload is still in flight.
```

```typescript
interface RecordingStats {
  state: 'idle' | 'starting' | 'recording' | 'paused' | 'stopping' | 'stopped';
  sessionId: string | null;
  startTs: number | null;
  startAt: number | null;
  durationMs: number;
  eventCount: number;
  eventCountByType: Record<string, number>;
  chunkCount: number;
  bytesWritten: number;
  bytesStreamed: number;
  bytesAckedRemote: number;
  queueDepth: number;
  queueOverflowCount: number;

  // Staleness-aware fields:
  workerStatus: 'alive' | 'dead' | 'unknown';
  workerLastHeartbeatTs: number | null;       // when status was determined
  storageQuotaUsed: number | null;
  storageQuotaTotal: number | null;
  storageQuotaCheckedAt: number | null;       // when quota was last polled (default 30s interval)
}
```

`getStats()` is synchronous. Async-source fields reflect the last completed poll; freshness is exposed via the `*CheckedAt` / `*LastHeartbeatTs` fields so callers know how stale the data is.

### 11.3 Recorder Event API & Log Levels

```typescript
recorder.on('start',     (s: { id: string; startTs: number; startAt: number }) => {});
recorder.on('stop',      (s: { id: string; durationMs: number; totalBytes: number }) => {});
recorder.on('paused',    () => {});
recorder.on('resumed',   () => {});
recorder.on('discarded', () => {});
recorder.on('stats',     (s: RecordingStats) => {});
recorder.on('error',     (err: RecorderError) => {});
recorder.on('log',       (entry: {
  level: 'debug' | 'info' | 'warn' | 'error';
  type: string;
  message: string;
  context?: object;
  ts: number;
}) => {});
recorder.on('upload-error', (payload: {
  code: 'assembly-failed' | 'upload-failed' | 'invalid-url' | 'insecure-url' | 'share-url-storage-failed';
  attempts?: number;
  status?: number;
  cause?: unknown;
}) => {});

recorder.setLogLevel('debug'); // default 'warn'
```

```typescript
interface RecorderError {
  type:
    | 'worker-init-timeout'
    | 'worker-crash'
    | 'worker-stop-timeout'
    | 'recorder-terminated'
    | 'invalid-config'
    | 'storage-quota'
    | 'storage-quota-exhausted'
    | 'stream-failure'
    | 'chunk-fetch-failed'
    | 'context-lost'
    | 'queue-overflow'
    | 'canvas-transfer-fallback'
    | 'stylesheet-inline-failed'
    | 'stopped-before-start';
  message: string;
  recoverable: boolean;
  context?: Record<string, unknown>;
}
```

### 11.4 `addMetadata` Lifecycle

- Before `start()` resolves (`starting` state): queued; written to session header when `start()` resolves
- After `stop()` / `discard()`: throws `RecorderError('recorder-terminated')`
- Concurrent calls: last-write-wins per key
- Writes batched; flushed with next chunk write or after 1 second

### 11.5 Playback

(Same as v5.)

### 11.6 Session Management

(Same as v5.)

### 11.7 Content Security Policy

(Same as v5.)

### 11.8 SSR Safety

`@session-recorder/core` is safe to import in Node.js. The `NoOpRecorder` returned in Node contexts:

```
NoOpRecorder behavior:
  start()         → resolves immediately with { id: 'ssr-noop', startTs: 0, startAt: 0 }
                    fires on('start') synchronously next microtask
  stop()          → resolves immediately with { id: 'ssr-noop', durationMs: 0, totalBytes: 0 }
                    fires on('stop') synchronously next microtask
  discard()       → resolves immediately
                    fires on('discarded') synchronously next microtask
  pause()/resume()/isPaused() → no-op / no-op / returns false
  addMetadata()   → no-op
  getStats()      → returns a frozen RecordingStats with state: 'idle' and all-zero/null counters
  on()/off()      → register listeners; only 'start', 'stop', 'discarded' ever fire
  setLogLevel()   → no-op
```

The same module exports the full recorder for browser contexts. The decision is made inside `createRecorder` via `typeof window === 'undefined'`.

### 11.9 Multi-Recorder Coordination

Per §2.6.1 dispatcher pattern:
- Each `createRecorder()` registers a `Dispatcher` in module-level `globalDispatchers` set
- Global prototype patches (history.pushState, Document.adoptedStyleSheets, OffscreenCanvas, createImageBitmap, addEventListener-installed listeners) are installed **once per page** and fan out to all active dispatchers
- `stop()` / `discard()` sets `dispatcher.active = false` and removes from the set
- Multiple recorders share global patches but maintain independent SABs, Workers, sessions, and storage
- After the last recorder stops, global patches remain in place (harmless — they iterate over an empty set)

### 11.10 Plugin System

(Same as v5 with mandatory `namespace`.)

### 11.11 Package Structure — Mode-Specific Entry Points

Bundle size budgets apply to mode-specific entry points (per Pass 6 M7). Importing the unified `@session-recorder/core` brings in all modes (~120KB). Importing a mode-specific entry tree-shakes unused code:

```typescript
// Lightweight mode only (~25KB):
import { createRecorder } from '@session-recorder/core/lightweight';

// Standard mode (DOM + Canvas 2D, ~60KB):
import { createRecorder } from '@session-recorder/core/canvas';

// Full mode (DOM + Canvas 2D + WebGL, ~120KB):
import { createRecorder } from '@session-recorder/core/full';

// Convenience — all modes available; bundle size is `full`:
import { createRecorder } from '@session-recorder/core';
```

Mode-specific entries force the runtime mode to match the bundle:

```typescript
// In @session-recorder/core/lightweight:
export function createRecorder(config: Omit<SessionRecorderConfig, 'mode'>) {
  return createCoreRecorder({ ...config, mode: 'lightweight' });
}
```

The `mode` field in config is silently overridden if it conflicts with the imported entry point (or a warning is logged in dev builds).

Package structure:
```
@session-recorder/
├── core/lightweight  — DOM + events only (~25KB)
├── core/canvas       — + Canvas 2D (~60KB)
├── core/full         — + WebGL (~120KB)
├── core              — all-modes convenience entry (~120KB)
├── player            — Player + replay engine
├── ui                — Web components (open Shadow DOM, themeable)
├── storage           — Storage drivers (IndexedDB, OPFS, remote)
├── server            — Reference Node.js server (Fastify)
├── react             — React bindings
├── vue               — Vue bindings
├── angular           — Angular bindings
└── cli               — Local dev session viewer
```

---

## 12. Server-Side Component

(Same as v5: §12.1 API contract with ack/nack + health endpoints; §12.2 Fastify reference stack; §12.3 server-side prune cycle; §12.4 gap timeout protocol; §12.5 self-hosting.)

---

## 13. Performance Budgets & Benchmarks

### 13.1 Recording Overhead Targets

| Mode          | DOM      | Canvas 2D | WebGL     | Total (SAB)  | Total (MC)   |
|---------------|----------|-----------|-----------|--------------|--------------|
| `lightweight` | <0.5ms   | —         | —         | **<1ms**     | **<2ms**     |
| `standard`    | <1ms     | <2ms      | —         | **<3ms**     | **<4ms**     |
| `full`        | <1ms     | <2ms      | <2ms      | **<5ms**     | **<6ms**     |
| `debug`       | <1ms     | <2ms      | <3ms      | **<8ms**     | **<9ms**     |

Hardware target tiers (CI):
- **Desktop**: GitHub Actions Linux runner — budgets above apply directly
- **Mid-range mobile (emulated)**: Chrome DevTools 4× CPU throttle — budgets × 3 are acceptable

Both tiers are run in benchmark CI; separate target rows reported.

### 13.2 Why These Are Achievable Over rrweb

The two primary performance claims — recording overhead ≤ 50% of rrweb and storage size reduction — are achievable because of two structural differences:

**Off-main-thread serialization:** rrweb runs its `MutationObserver` callback, serializes the mutation record, and encodes the event synchronously on the main thread. On a high-mutation app (virtual scroller, rich text editor, live dashboard) this can add 2–5 ms per frame. Reel's `MutationObserver` callback writes a slot into the SAB ring buffer atomically (`Atomics.store`) — the main thread touches memory once and returns. The Worker reads and serializes asynchronously. The main thread never blocks on serialization.

**Binary encoding vs JSON:** rrweb events are JSON objects. A typical DOM mutation event serializes to 80–200 bytes of JSON. Reel's binary codec encodes the same event in 20–60 bytes. Over a 10-minute session with 50k events, the difference is 8–10 MB vs 2–3 MB before compression. This gap widens further with chunk-level zstd compression in Phase 4.

### 13.3 Benchmark Suite

Four reference apps, **each run twice** (SAB + MC paths) × **two hardware tiers**:
- **DOM-heavy**: Virtual scroller, 10K nodes, high mutation rate
- **Canvas 2D**: Chart.js, 6 live charts
- **WebGL**: Three.js, 100K vertices, animated
- **Multi-canvas**: 4 Chart.js canvases + 1 Three.js WebGL canvas

| Metric              | Method                                                                 |
|---------------------|------------------------------------------------------------------------|
| Recording overhead  | `performance.now()` delta per rAF: active vs. inactive (SAB and MC)    |
| Storage size        | Bytes/min at each mode vs. rrweb equivalent                            |
| Replay fidelity     | See §14 — two-level fidelity testing                                   |
| Scrub latency       | `performance.now()` from `seek(T)` to first frame presented            |
| Queue overflow rate | Overflow count / total events over 5-min high-load session             |
| Memory growth       | `performance.memory.usedJSHeapSize` delta per minute over 30-min run   |

Target: recording overhead ≤ 50% of rrweb at equivalent fidelity. Memory growth ≤ N MB/min (mode-dependent budget).

### 13.4 Bundle Size Budgets

Budgets apply to **mode-specific entry points** (see §11.11):

| Entry point                                | Min+Gzip Budget |
|--------------------------------------------|------------------|
| `@session-recorder/core/lightweight`       | **<25KB**        |
| `@session-recorder/core/canvas`            | **<60KB**        |
| `@session-recorder/core/full`              | **<120KB**       |
| `@session-recorder/core` (convenience)     | ~120KB (same as full) |
| `@session-recorder/player`                 | **<80KB**        |
| `@session-recorder/ui`                     | **<40KB**        |

`"sideEffects": false` in `package.json`. CI fails on bundle regression > 10% over budget.

---

## 14. Testing Strategy

(Same as v5 with additions for Pass 6 findings:)

### 14.1 Unit Tests

Additions:
- Dispatcher pattern: multiple recorders fan out correctly; stopped recorder filtered
- Atomics-based heartbeat: false-positive resistance under simulated slow Worker work
- Event ID assignment: monotonic; at-least-once dedup on replay
- `sanitizeAttribute`: regex correctness (drops `onclick`; preserves `data-on-*`, `aria-*`)
- MutationObserver options: verify `<head>` mutations captured (favicon, dynamic meta)
- Lite-path serializer: produces a chunk that the Worker serializer would produce equivalently
- State machine transitions: all valid transitions execute; all invalid throw

### 14.2 Integration Tests

Additions:
- Two recorders on same page: both record correctly; one stops while other continues
- Worker crash during long compression: heartbeat doesn't false-positive; legitimate crash detected
- Pre-existing `document.styleSheets` mutated post-start: captured correctly
- Dynamically added `<style>` element mutated: captured correctly
- `pagehide` flush via ShadowBuffer drain: assert sendBeacon called with valid chunk; localStorage recovery marker created with `startedAt`/`url`
- Recovery from localStorage on next init: merged into IndexedDB; recovery key removed
- `provided` Worker without factory: crash emits `recoverable: false`; with factory: crashes recover
- Fast-forward coalescing: typing 100 chars then scrubbing past — only final value applied

### 14.3–14.6

(Same as v5.)

---

## 15. Phase Roadmap

> **Estimates**: Each phase has a range assuming a small team (2–3 engineers) with deep frontend experience. Solo developer estimates scale up significantly. Pre-implementation setup (Phase 0) is now explicit.

### Phase 0 — Foundation Setup (1–2 weeks)

- [ ] Tooling decisions (Vitest, Playwright, Biome, Changesets, Vite-based bundling)
- [ ] Monorepo structure (Turborepo or Nx)
- [ ] CI/CD baseline (GitHub Actions: lint, typecheck, unit tests)
- [ ] Bundle size CI scaffold (no thresholds yet)
- [ ] Package skeletons (all packages from §11.11 with stub exports)
- [ ] Documentation site scaffold (Docusaurus or VitePress)
- [ ] Conventional commits + Changesets release flow

---

### Phase 1 — Core Foundation (6–9 weeks, rescoped from V5)

**Goal**: DOM + event recording and replay. Full concurrency model from day one. Deferred items from V5 Phase 1 moved to Phase 4 (where the server is built) or to Phase 1.5 cleanup.

**Architecture & Worker:**
- [x] SAB transport with `Atomics.waitAsync` + STOP flag termination — Phase 1.x
- [ ] Worker pre-allocated `processingBuffer` — not implemented; deferred
- [x] Atomics-based heartbeat in SAB header (NOT setInterval messages) — Phase 1.x
- [x] Worker `ready` timeout — Phase 1.x
- [x] Worker crash detection via Atomics-read of HEARTBEAT_TS + respawn — Phase 1.x
- [x] `worker.terminate()` on stop timeout AND on crash before respawn — Phase 1.x
- [x] Worker bundling strategies: `inline-blob`, `external`, `provided` (with `factory` for recovery) — Phase 1.x
- [ ] Overflow slab with CAS-bounded bump-allocator — not implemented; deferred
- [x] MC double-buffer fallback with backpressure + rAF + threshold triggers — Phase 1.x
- [x] SAB availability detection at init — Phase 1.x
- [ ] Event ID assignment for at-least-once semantics — not implemented; deferred to Phase 2.x (IDB key constraint makes local dedup unnecessary)
- [x] ShadowBuffer (rolling main-thread event tail, 64 KB) + UnloadHandler (pagehide/visibilitychange) — Phase 1.8
- [x] Timestamp clock convention (Ts/At/Ms) enforced via TypeScript types — Phase 1.x
- [x] Config validation (per §3 Config Validation table) — Phase 1.x

**Multi-recorder coordination:**
- [x] Module-level `globalDispatchers` set — Phase 1.x
- [x] Dispatcher registration in `createRecorder`; deactivation on stop/discard — Phase 1.x
- [x] All global patches use dispatcher fan-out pattern — Phase 1.x
- [ ] Patches use `configurable: true` and chain through previous

**Recording:**
- [x] DOM observer on `document.documentElement` with full options per §4.1 — Phase 1.x
- [x] `NodeRegistry` (`getId`, `has`) — Phase 1.x
- [x] `blockSelectors` placeholder serialization with node ID preservation — Phase 1.x
- [x] Form property state in snapshots and checkpoints — Phase 1.x
- [x] `Document.prototype.adoptedStyleSheets` proxy with chaining and `configurable: true` — Phase 1.x
- [ ] Wrap pre-existing `adoptedStyleSheets` at recorder start
- [x] Wrap pre-existing `document.styleSheets` at recorder start (§4.1.1) — Phase 1.x
- [x] Dynamically added `<style>`/`<link>` sheets wrapped via microtask after MutationObserver — Phase 1.x
- [x] `CSSStyleSheet.insertRule`/`deleteRule`/`replaceSync` proxy with double-wrap guard — Phase 1.x
- [x] CSS inlining: async fetch, timeout, fallback, CORS, recursive `@import`, font URL inlining — Phase 1.x
- [x] Event capturer with `composedPath()[0]` target correction — Phase 1.x
- [x] Clipboard event capture (`paste`, `copy`, `cut`) with `captureClipboardContent` opt-in — Phase 1.x
- [x] Drag event capture (`dragstart`, `drop`) with `captureDragContent` opt-in — Phase 1.x
- [x] SPA navigation capture with monkey-patch chaining — Phase 1.x
- [x] URL parameter redaction — Phase 1.x
- [x] DOM sanitization layer: `sanitizeNode` + `sanitizeAttribute` integrated with both initial snapshot AND `MutationObserver` — Phase 1.x
- [ ] SVG sanitization — not implemented; deferred
- [x] `captureEventsAt: 'both'` — listeners on document AND window — Phase 1.x

**Storage & API (Phase 1 subset; remainder in Phase 4):**
- [ ] Binary format v1 (`format_version` in header; `sdk_feature_flags` bitmap) — format_version=0x01 ✓; `sdk_feature_flags` field not yet added
- [x] IndexedDB driver: basic CRUD (no atomic compaction yet — deferred to Phase 4) — Phase 1.6
- [ ] Flattened metadata indexes + `session_meta` companion store — only `sessions` + `chunks` stores exist; `session_meta` not created
- [ ] Session manager (start, stop, pause/resume, list, delete, expiry) — start/stop/list/delete/expiry ✓; pause/resume not implemented (deferred)
- [x] `recorder.start()` full startup sequence + race condition handling per state machine — Phase 1.1–1.8
- [x] `recorder.stop()` full sequence (drain Worker, terminate on timeout, finalize header) — Phase 1.1–1.8
- [x] `recorder.discard()` for LOCAL storage only (remote `DELETE` deferred to Phase 4) — Phase 1.1
- [x] `recorder.getStats()` synchronous + `on('stats')` periodic — `storageQuotaUsed/Total/CheckedAt` always null (deferred) — Phase 1.9 / 1.16
- [x] Recorder lifecycle events: `start`, `stop`, `discarded`, `stats`, `log`, `error`, `upload-error` — Phase 1.16
- [x] `setLogLevel` + `on('log')` — Phase 1.16
- [x] `addMetadata` — Phase 1.16
- [x] State machine implementation (per §11.1.2 transition table) — Phase 1.1
- [x] SSR-safe import: `NoOpRecorder` for Node contexts (per §11.8) — Phase 1.1
- [x] `pagehide` flush via ShadowBuffer drain + sendBeacon (remote) + localStorage recovery marker (local) — Phase 1.8
- [x] `visibilitychange` Worker flush signal — MCLifecycleHandler (MC path) + UnloadHandler (SAB path) — Phase 1.15
- [x] On next init: scan localStorage for `sr-recovery-*` and merge into IndexedDB — Phase 1.8

**Observability Capture (Phase 1.11):**
- [x] `fetch` / `XHR` interception: URL, method, status code, timing; request/response body capture opt-in (off by default — bodies may contain PII/tokens) — Phase 1.11
- [x] URL parameter redaction applied to captured network request URLs (reuses recorder's existing redaction config) — Phase 1.11
- [x] `console.*` capture: log, warn, error, info, debug with timestamps and serialized arguments — Phase 1.11
- [x] `window.onerror` + `unhandledrejection` capture with message and stack trace — Phase 1.11
- [x] Sanitization config: `captureRequestBodies`, `captureResponseBodies`, `ignoreConsolePatterns` (regex array) — Phase 1.11
- [x] New `RecordingEvent` types: `NetworkRequestEvent`, `ConsoleEvent`, `ErrorEvent` — flow through existing SAB/MC → Worker → IDB pipeline unchanged — Phase 1.11
- [x] Player surfaces these as structured events available to the UI layer (timeline annotations in Phase 1.12) — Phase 1.12/1.14

**Replay (Phase 1.10 — engine; Phase 1.12 — UI):**
- [x] Replay engine: DOM replayer, event scheduler, clock (`packages/player`) — Phase 1.10
- [ ] At-least-once event dedup by `event_id` — deferred to Phase 2.x (server-side streaming); IDB key constraint makes local dedup unnecessary
- [x] Replay iframe: recorded-viewport sizing + letterbox; `allow-same-origin` only — Phase 1.10
- [x] `<base href>` applied to replay iframe — Phase 1.10
- [x] `SessionRef` type for forward-compatible multi-tab session grouping (Phase 4) — Phase 1.10
- [x] Player API: `play`, `pause`, `seek` (ms), `setSpeed`, `prefetch`, `on('buffering')` — Phase 1.10
- [x] Minimal player UI: play/pause/scrub + route track + pause regions + network/console/error annotations — Phase 1.12/1.14

**Testing & DX:**
- [x] Unit test harness (Vitest); coverage for all Phase 1 units per §14.1 — 39+ test files across packages
- [x] Integration test harness (Playwright); Phase 1 scenarios per §14.2 — playwright.config.ts + 14 spec files in test/tier2/ (37 tests) + 5 visual spec files in test/tier3/ (18 tests) using real worker pipeline and frameLocator iframe assertions
- [ ] Concurrency test skeleton (full coverage builds incrementally across Phases 2–5)
- [ ] Benchmark harness: DOM-heavy app + memory benchmark
- [ ] Bundle size CI: `@session-recorder/core/lightweight` < 25KB

**Phase 1.17 — Crash Detection and Heartbeat Monitor:**
- [x] Worker crash detection via value-change HeartbeatMonitor (Atomics.waitAsync polling HEARTBEAT_TS) — phase-1.17
- [x] `getStats().workerStatus` (`'alive' | 'crashed' | 'unknown'`) and `workerLastHeartbeatTs` — phase-1.17
- [x] `recording-gap` event (`RecordingGapEvent`) emitted in `handleCrash` after successful respawn — phase-1.17
- [x] `on('error')` fires with `code: 'worker-crash'` for EVERY crash including recoverable ones — phase-1.17

**Phase 1.18 — Test Coverage Completion:**
- [x] Recorder DX API tier-2 specs: `on('start')`, `on('log')`, `setLogLevel`, `on('stats')`, `addMetadata` — phase-1.18
- [x] Observability tier-2 specs: fetch interception, console capture, error capture, URL redaction, `ignoreConsolePatterns` — phase-1.18
- [x] Storage tier-2 specs: `storageQuota` fields, `exportSession` SREC validation — phase-1.18
- [x] External worker strategy tier-2 spec — phase-1.18
- [x] `RecordingGapEvent` type + codec round-trip + emission in `handleCrash` — phase-1.18
- [x] `on('error')` `worker-crash` assertion in crash-recovery spec — phase-1.18
- [x] Recording → IDB → player roundtrip tier-2 spec (DOM snapshot + mutations replayed in iframe) — phase-1.18
- [x] Form state fidelity: `input.value` + `checkbox.checked` correct after `player.seek()` — phase-1.18
- [x] `pagehide` data integrity: recovered session exports as valid SREC (recovery scan sets `stoppedAt`) — phase-1.18
- [x] Two-recorder session identity + independent export validation — phase-1.18

**Phase 1.19 — Visual Playwright Fixture Tests:**
- [x] Playwright config: trace + screenshot capture, expanded testDir to include test/tier3/ — phase-1.19
- [x] Real worker pipeline verified: strategy: 'external' + /src/worker/worker.ts writes full IDB session without manual seeding — phase-1.19
- [x] Todo SPA fixture (hash routing, CRUD, checkbox, filter) + visual roundtrip spec (4 tests) — phase-1.19
- [x] Form gauntlet fixture (text, email, select, radio, checkbox, textarea, validation) + visual spec (5 tests) — phase-1.19
- [x] News feed SPA fixture (hash routing, card navigation, article detail, back navigation) + visual spec (3 tests) — phase-1.19
- [x] Mutations stress fixture (add/remove/clear/shuffle rapid DOM mutations) + visual spec (5 tests) — phase-1.19
- [x] All tier3 specs use page.frameLocator() for iframe assertions — visible in Playwright trace viewer and --ui mode — phase-1.19
- [x] Bug fixes surfaced by visual specs: off-DOM subtree serialization, text node childList mutations, player seek race condition, checkbox/radio value encoding, select replay by value string — phase-1.19

**Phase 1 deferred items (moved out of V5 Phase 1):**
- Atomic compaction transaction → Phase 4
- `onQuotaExhausted` quota handling → Phase 4
- `recorder.discard()` remote `DELETE` call → Phase 4 (Phase 1 does local-only)
- Bundle size CI for canvas + webgl entry points → Phase 2, Phase 3a

**Exit criteria**:
- [x] Record a real SPA with `adoptedStyleSheets` + `insertRule` (both adopted and regular `document.styleSheets`), form inputs, `blockSelectors`, pre-existing CSS-in-JS sheets, clipboard paste, URL with `?token=`; replay accurately — recording-roundtrip.spec.ts
- [x] Form `.value` and `.checked` correct after mid-session scrub — recording-roundtrip.spec.ts (form state fidelity test)
- [x] URL tokens redacted in recording — observability.spec.ts (URL redaction test)
- [x] `pagehide` flushes via sendBeacon + creates recovery marker; recovery merged on next init — pagehide-recovery.spec.ts
- [x] Worker crash injection: auto-respawn within heartbeat timeout; replay shows `recorder-event-gap` — crash-recovery.spec.ts
- [x] Two recorders on same page: both record independently; one stops without affecting the other — two-recorders.spec.ts
- [x] `recorder.stop()` drains within budget; `worker.terminate()` called on timeout — stop-timeout.spec.ts
- [x] `recorder.discard()` removes local data — discard.spec.ts
- [x] SSR import doesn't crash; `NoOpRecorder` methods all resolve correctly — existing unit tests (ssr.test.ts)
- [x] CSP-strict integration works with `external` Worker strategy — csp-external-worker.spec.ts (positive: starts/records/stops under `worker-src 'self'`; negative: blob: worker blocked via securitypolicyviolation)
- [x] State machine transitions: invalid state transitions throw with clear errors — state-transitions.spec.ts

---

### Phase 2 — Canvas 2D (3–5 weeks)

(Same as v5, with additions:)
- [ ] WebGL canvas sync snapshot via `drawImage` to scratch 2D canvas (D4 fix)
- [ ] Bundle size CI: `@session-recorder/core/canvas` < 60KB

### Alpha Release (after Phase 2)

Internal team use; breaking changes likely.

---

### Phase 3a — WebGL 1.0 (4–6 weeks)

(Same as v5, with addition:)
- [ ] `cleanBufferRefs` resolution format (chunk+offset+length) specified and tested
- [ ] Bundle size CI: `@session-recorder/core/full` < 120KB

---

### Phase 3b — WebGL 2.0 (4–6 weeks)

(Same as v5.)

---

### Phase 4 — Storage, Streaming & Compaction (3–5 weeks)

Includes items deferred from Phase 1:

- [ ] **Cross-tab session stitching** — group sessions from the same user journey across tabs into a single logical recording:
  - `groupId?: string` field added to `SessionHeader`; propagated via `sessionStorage` when a tab is opened via link click from a recording tab (covers `window.open` / `target="_blank"`); falls back to a configurable sticky ID (e.g. derived from auth token or `localStorage`) for manually opened tabs
  - `SessionRef` type in the player API replaces bare `sessionId: string` — supports single session or a group, enabling multi-session replay without a breaking API change
  - Player interleaves events from all sessions in a group by timestamp; tab-switch boundaries emitted as synthetic `tab-switch` events for the UI layer
  - Acknowledged limitation: tabs opened by typing the URL directly (no `sessionStorage` propagation) start unlinked sessions unless a sticky `groupId` is configured
- [ ] OPFS driver with progressive-enhancement detection
- [ ] Chunk-level compression (zstd WASM + deflate fallback)
- [ ] WebSocket streaming with cumulative ack + nack + gap timeout
- [ ] HTTP batch transport with retry + `onRetryExhausted`
- [ ] Reconnect-safe streaming
- [ ] Session expiration + grace period + client prune cycle
- [ ] **Atomic compaction transaction across `sessions` and `chunks` stores** (deferred from Phase 1)
- [ ] `onMaxSize` all four policies + `onMaxSizeAtMinMode`
- [ ] **`onQuotaExhausted` browser-quota handling** (deferred from Phase 1)
- [ ] Format version compatibility (current + 2 prior); `sdk_feature_flags` validation
- [ ] **v1 read fidelity test against archived fixtures** (replaces synthetic v2 from V5)
- [ ] `@session-recorder/server` reference: Fastify + filesystem + S3
- [ ] Server: chunk index idempotency
- [ ] Server: background prune cycle (default 1hr, configurable)
- [ ] Server: `/healthz`, `/readyz`, `/status` endpoints
- [ ] Server: WebSocket gap timeout + nack protocol
- [ ] **`recorder.discard()` remote `DELETE` call** (deferred from Phase 1)

---

### Phase 5a — Player UI Foundation (4–5 weeks)

- [ ] `<session-player>` web component (open Shadow DOM; themeable via CSS custom properties)
- [ ] `<session-list>` web component (filterable metadata, expiry badges, sortable)
- [ ] Player keyboard navigation (full key map from §10.5)
- [ ] Basic ARIA: controls labeled; scrubber `role="slider"`
- [ ] `prefers-reduced-motion` support
- [ ] Responsive layout (viewport < 600px)
- [ ] Perf annotations icons + color (WCAG 1.4.1)
- [ ] Canvas overlay in replay iframe
- [ ] Player offline-resilient chunk fetching with local cache + retry + buffering UI
- [ ] Stats inspector overlay in Player (dev mode)
- [ ] Fast-forward coalescing during scrubbing (per §7.3)

### Beta Release (after Phase 5a)

External opt-in; breaking changes minimized.

---

### Phase 5b — DX & Adoption (4–6 weeks; parallelizable with Phase 6)

- [ ] Full ARIA / live region / screen reader pass
- [ ] `prefers-contrast` support
- [ ] Internationalization scaffolding (string table, `Intl` formatters, RTL via logical CSS)
- [ ] `@session-recorder/react` bindings
- [ ] `@session-recorder/vue` bindings
- [ ] `@session-recorder/angular` bindings
- [ ] `@session-recorder/cli` local dev server
- [ ] Plugin system + reference plugins (network metadata, error capture)
- [ ] CSP documentation guide
- [ ] Troubleshooting guide

Phase 5b runs in parallel with Phase 6 — minimal dependency overlap.

---

### Phase 6 — Shadow DOM, Cross-Frame & Release (5–7 weeks)

- [ ] Shadow DOM: `attachShadow` proxy; per-shadow-root `MutationObserver`
- [ ] `ShadowRoot.prototype.adoptedStyleSheets` proxy
- [ ] Shadow DOM `insertRule`/`deleteRule` proxy on shadow-root sheets
- [ ] Cross-frame / iframe recording:
  - Same-origin: full snapshot + mutation capture
  - Cross-origin: graceful degradation with placeholder per §10
  - Dynamic iframe detection
  - Nested iframes (2 levels)
- [ ] Cross-frame integration tests
- [ ] Full benchmark suite vs. rrweb (4 reference apps × SAB+MC × 2 hardware tiers)
- [ ] Load testing for high-volume configs
- [ ] Full API documentation
- [ ] Migration guide from rrweb
- [ ] CHANGELOG following Keep a Changelog format
- [ ] CDN distribution (jsdelivr/unpkg compatible)
- [ ] Source maps in published npm package

### Release Candidate (mid-Phase 6)

Feature freeze; only bugfixes.

### v1.0 OSS Release (end of Phase 6)

MIT license; GitHub; npm publish.

---

### Total v1.0 Timeline

| Phase    | Duration     | Cumulative |
|----------|--------------|------------|
| Phase 0  | 1–2 weeks    | 1–2 wk     |
| Phase 1  | 6–9 weeks    | 7–11 wk    |
| Phase 2  | 3–5 weeks    | 10–16 wk   |
| Phase 3a | 4–6 weeks    | 14–22 wk   |
| Phase 3b | 4–6 weeks    | 18–28 wk   |
| Phase 4  | 3–5 weeks    | 21–33 wk   |
| Phase 5a | 4–5 weeks    | 25–38 wk   |
| Phase 5b | 4–6 weeks*   | 29–44 wk*  |
| Phase 6  | 5–7 weeks    | 30–45 wk   |

\* Phase 5b parallelizes with Phase 6; the longer of the two determines critical path.

**Total v1.0: 30–45 weeks for a small team (2–3 engineers)**.

### 15.1 Post-v1 Lifecycle

(Same as v5: semver, deprecation, browser support policy.)

### 15.2 Post-v1 Roadmap (Tentative)

(Same as v5.)

---

## 16. Appendix — Key Technology Decisions

| Decision                                | Choice                                       | Rationale                                                                       |
|-----------------------------------------|----------------------------------------------|---------------------------------------------------------------------------------|
| Stop "uninstall" proxies                | Deactivation flag (`dispatcher.active`)     | Proxies cannot be uninstalled — host caches references to wrapped contexts     |
| Multi-recorder global patches           | Module-level dispatcher set + fan-out        | Global patches install once; recorder coordination is at dispatcher level     |
| Worker heartbeat                        | Atomics-based SAB write                     | setInterval messages queue behind sync work — causes false-positive crashes   |
| Worker `ready` message                  | Configurable timeout (default 10s)          | Slow CDN for external strategy can hang start() indefinitely                  |
| `worker.terminate()` after stop timeout | Mandatory                                    | Without it, dead Worker keeps writing to storage                              |
| `provided` Worker recovery              | Factory function pattern                     | Bare `worker` reference has no path to crash recovery                         |
| Event ID assignment                     | Monotonic 32-bit counter in slot header     | At-least-once delivery; replay dedups by ID                                  |
| Process THEN advance HEAD               | Worker reads + persists before HEAD++       | Crashes don't lose events (combined with at-least-once dedup)                |
| MC `flushTick` trigger                  | rAF + 75% threshold                          | rAF alone allows burst overflow; threshold catches before overflow            |
| Unload reachability                     | Documented honestly (§2.7)                  | OPFS sync write not available on main thread — was a false claim in v5       |
| ShadowBuffer + UnloadHandler (Phase 1.8) | ShadowBuffer buffers last 64 KB on main thread; UnloadHandler drains on pagehide | pagehide flush must run without Worker's full pipeline; Worker may be terminated |
| OPFS sync write on main thread          | NOT used — Worker-only API                  | Sync handles only available in Worker contexts                                |
| `document.styleSheets` regular sheets   | Wrapped at start (parallel to adopted path) | `<style>` and `<link>`-loaded sheets also mutable via `insertRule`            |
| Dynamic sheet detection                 | Microtask after MutationObserver add        | `<style>` element's `.sheet` populates after parse                            |
| MutationObserver scope                  | `document.documentElement`                   | Captures both `<head>` and `<body>` mutations                                 |
| Recorder state machine                  | Explicit states + transitions + method matrix | Removes ambiguity for `pause()` during stopping, etc.                       |
| `getStats()` async-source fields        | Sync return with `*CheckedAt` freshness     | Sync API; staleness is visible to caller                                      |
| Bundle size budgets                     | Per mode-specific entry points              | Runtime mode selection doesn't tree-shake                                     |
| Synthetic v2 migration test             | Replaced with v1 fidelity test              | Synthetic v2 is premature engineering — real migration when v2 exists       |
| Fast-forward coalescing                 | Per event-type rules                         | 100 input events on one field shouldn't cause 100 mutations during scrub     |
| `sanitizeAttribute` regex               | `/^on[a-z]+$/i` (strict)                    | Avoids false positives on `data-on-*`, `aria-on*`, etc.                       |
| MutationObserver options                | Specified: childList/attrs/charData/subtree | Cold implementers shouldn't have to guess                                     |
| `cleanBufferRefs` format                | `{ chunkIndex, byteOffset, byteLength }`    | Replay knows how to resolve buffer references                                 |
| WebGL canvas sync snapshot              | `drawImage` to scratch 2D canvas             | Works regardless of preserveDrawingBuffer setting                             |
| Cross-origin iframe placeholder         | Defined: gray dashed rect + src text         | Implementations would diverge otherwise                                       |
| Benchmark hardware tiers                | Desktop + mid-range mobile (CPU throttle)    | Single budget hides 3× variance across hardware                              |
| `NoOpRecorder` method behavior          | Explicitly specified per method              | Without spec, integrations can hang waiting for never-fired events           |
| Phase 0 added                           | 1–2 weeks for tooling/CI/scaffolding         | Pre-implementation work was uncounted in v5                                  |
| Phase 1 rescoped                        | 6–9 weeks; items deferred to Phase 4        | v5 Phase 1 (~73 items at 5–8 weeks) was unrealistic                          |
| Phase 5 split into 5a/5b                | 5a = Player UI; 5b = DX/adoption parallel    | v5 Phase 5 compressed 8–12 weeks into 4–6                                    |
| Config validation                       | Throw `RecorderError('invalid-config')` early | Catches `heartbeatTimeoutMs < heartbeatIntervalMs` etc. before runtime       |
| Browser target                          | Chrome 90+, Firefox 111+, Safari 16.4+, Edge 90+ | SAB, OPFS, `Atomics.waitAsync`, modern Proxy, WebGL2                       |
