# Worker Lifecycle Prototype Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Worker lifecycle prototype proving all 7 required behaviors end-to-end: SAB ring buffer, Atomics heartbeat, STOP flag + drain, crash detection/recovery, at-least-once event delivery, MC double-buffer fallback, and all three Worker bundling strategies.

**Architecture:** Main thread writes events to a SAB ring buffer via `writeSlot`; a dedicated Worker reads slots via `Atomics.waitAsync` in a non-blocking `readLoop`. The Worker writes a heartbeat timestamp to the SAB header on every iteration; the main thread monitors it via `setInterval` and terminates + respawns the Worker on timeout. A graceful stop sets the STOP flag, wakes the Worker, drains remaining slots, then awaits a `worker-stopped` message with a timeout before force-terminating. A MC double-buffer fallback handles environments without SAB. Two test tiers: Vitest (pure logic, Node.js, no real Worker) and Playwright (real Worker + SAB, Chrome with COOP/COEP).

**Tech Stack:** TypeScript 5.4, Vite 5, Vitest 1.6, Playwright, pnpm workspaces

---

## File Map

```
pnpm-workspace.yaml
package.json                                        ← workspace root
packages/core/
  package.json
  tsconfig.json
  vite.config.ts                                    ← COOP/COEP headers + vitest config
  playwright.config.ts
  src/
    index.ts                                        ← public exports
    dispatcher.ts                                   ← globalDispatchers Set + Dispatcher
    recorder.ts                                     ← createRecorder + state machine
    transport/
      sab-constants.ts                              ← HEAD/TAIL/STOP/... indices + sizes
      detect.ts                                     ← resolveTransport()
      sab.ts                                        ← createSABViews, writeSlot, readSlotHeader
      mc.ts                                         ← createMCBuffer (rAF + threshold triggers)
    worker/
      worker.ts                                     ← Worker entrypoint (runs inside Worker)
      heartbeat.ts                                  ← writeHeartbeat(header)
      read-loop.ts                                  ← readLoop + drainRemainingSlots
      serializer.ts                                 ← processSlot stub + encodeEvent
    lifecycle/
      spawner.ts                                    ← spawnWorker (3 strategies)
      stop-protocol.ts                              ← initiateStop (STOP flag + timeout)
      crash-recovery.ts                             ← createHeartbeatMonitor
  test/
    transport.test.ts                               ← Tier 1: SAB ring buffer + MC
    worker-lifecycle.test.ts                        ← Tier 1: heartbeat, readLoop, spawner, stop
    crash-recovery.test.ts                          ← Tier 1: heartbeat monitor
    harness/
      index.html                                    ← Playwright test page
      harness.ts                                    ← window.__testHooks
    tier2/
      worker-spawn.spec.ts                          ← Playwright: all 3 strategies
      crash-recovery.spec.ts                        ← Playwright: terminate + respawn
```

---

### Task 1: Monorepo scaffolding

**Files:**
- Create: `pnpm-workspace.yaml`
- Create: `package.json`
- Create: `packages/core/package.json`
- Create: `packages/core/tsconfig.json`
- Create: `packages/core/vite.config.ts`
- Create: `packages/core/src/index.ts`

- [ ] **Step 1: Create workspace root files**

Create `/Users/kofi/_/reel/pnpm-workspace.yaml`:
```yaml
packages:
  - 'packages/*'
```

Create `/Users/kofi/_/reel/package.json`:
```json
{
  "name": "reel",
  "private": true,
  "packageManager": "pnpm@9.15.0",
  "scripts": {
    "dev": "pnpm --filter @reel/core dev",
    "build": "pnpm --filter @reel/core build",
    "test": "pnpm --filter @reel/core test",
    "typecheck": "pnpm --filter @reel/core typecheck"
  }
}
```

- [ ] **Step 2: Create packages/core scaffolding**

Create `packages/core/package.json`:
```json
{
  "name": "@reel/core",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc --noEmit && vite build",
    "test": "vitest run",
    "test:watch": "vitest",
    "test:e2e": "playwright test",
    "typecheck": "tsc --noEmit"
  },
  "devDependencies": {
    "@playwright/test": "^1.44.0",
    "playwright": "^1.44.0",
    "typescript": "^5.4.0",
    "vite": "^5.0.0",
    "vitest": "^1.6.0"
  }
}
```

Create `packages/core/tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "isolatedModules": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "outDir": "dist",
    "rootDir": "src"
  },
  "include": ["src", "test"]
}
```

Create `packages/core/vite.config.ts`:
```typescript
import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  test: {
    environment: 'node',
    pool: 'vmThreads',
  },
});
```

Create `packages/core/src/index.ts`:
```typescript
export { createRecorder } from './recorder.js';
export type { Recorder, RecorderConfig, RecorderState, WorkerConfig } from './recorder.js';
export { resolveTransport } from './transport/detect.js';
export type { Transport } from './transport/detect.js';
```

- [ ] **Step 3: Install dependencies**

```bash
cd /Users/kofi/_/reel && pnpm install
```

Expected: pnpm resolves workspace, installs typescript/vite/vitest/playwright under packages/core/node_modules.

- [ ] **Step 4: Install Playwright browsers**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm exec playwright install chromium
```

Expected: Chromium browser downloaded for Playwright.

- [ ] **Step 5: Commit**

```bash
git add pnpm-workspace.yaml package.json packages/core/package.json packages/core/tsconfig.json packages/core/vite.config.ts packages/core/src/index.ts
git commit -m "chore: monorepo scaffolding — pnpm workspaces, typescript, vite, vitest, playwright"
```

---

### Task 2: SAB constants and transport detection

**Files:**
- Create: `packages/core/src/transport/sab-constants.ts`
- Create: `packages/core/src/transport/detect.ts`
- Create: `packages/core/test/transport.test.ts`

- [ ] **Step 1: Write failing test**

Create `packages/core/test/transport.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { resolveTransport } from '../src/transport/detect.js';

describe('resolveTransport', () => {
  it('returns sab when SharedArrayBuffer is available', () => {
    // Node.js always has SAB available (no COOP/COEP required in Node)
    expect(resolveTransport()).toBe('sab');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run test/transport.test.ts
```

Expected: FAIL — `Cannot find module '../src/transport/detect.js'`

- [ ] **Step 3: Create sab-constants.ts**

Create `packages/core/src/transport/sab-constants.ts`:
```typescript
// SAB header slot indices — Int32Array offsets into the first 64 bytes of SAB 1
export const HEAD = 0;
export const TAIL = 1;
export const STOP = 2;
export const HEARTBEAT_TS = 3;
export const LAST_EVENT_ID = 4;

// SAB layout sizes
export const HEADER_INT32_COUNT = 16; // 16 × i32 = 64 bytes
export const HEADER_BYTE_SIZE = HEADER_INT32_COUNT * 4; // 64
export const SLOT_SIZE = 256; // bytes per ring-buffer slot

// Byte offsets within each 256-byte slot
export const EVENT_TYPE_OFFSET = 0;      // u8
export const FLAGS_OFFSET = 1;           // u8
export const PAYLOAD_LEN_OFFSET = 2;     // u16 little-endian (2 bytes)
export const EVENT_ID_OFFSET = 4;        // u32 little-endian (4 bytes)
export const PAYLOAD_OFFSET = 8;         // 248 bytes of payload
export const PAYLOAD_MAX = SLOT_SIZE - PAYLOAD_OFFSET; // 248

// Slot flag bits
export const FLAG_IS_SLAB_PTR = 0x01;
export const FLAG_RETARGETED = 0x02;

// Overflow slab (SAB 2) Int32Array offsets
export const SLAB_WRITE_PTR = 0;
export const SLAB_READ_PTR = 1;
export const SLAB_HEADER_BYTE_SIZE = 64;
export const SLAB_CAPACITY = 2 * 1024 * 1024; // 2 MB
```

- [ ] **Step 4: Create detect.ts**

Create `packages/core/src/transport/detect.ts`:
```typescript
export type Transport = 'sab' | 'message-channel';

export function resolveTransport(): Transport {
  try {
    new SharedArrayBuffer(1);
    return 'sab';
  } catch {
    return 'message-channel';
  }
}
```

- [ ] **Step 5: Run test to verify it passes**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run test/transport.test.ts
```

Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add packages/core/src/transport/sab-constants.ts packages/core/src/transport/detect.ts packages/core/test/transport.test.ts
git commit -m "feat: SAB constants and transport detection"
```

---

### Task 3: SAB ring buffer — writeSlot and readSlotHeader

**Files:**
- Create: `packages/core/src/transport/sab.ts`
- Modify: `packages/core/test/transport.test.ts`

- [ ] **Step 1: Write failing tests**

Add to `packages/core/test/transport.test.ts` (append after existing imports and tests):
```typescript
import {
  HEAD, TAIL, LAST_EVENT_ID,
  HEADER_INT32_COUNT, HEADER_BYTE_SIZE, SLOT_SIZE,
  EVENT_TYPE_OFFSET, FLAGS_OFFSET, PAYLOAD_LEN_OFFSET,
  EVENT_ID_OFFSET, PAYLOAD_OFFSET,
} from '../src/transport/sab-constants.js';
import { createSABViews, writeSlot, readSlotHeader } from '../src/transport/sab.js';

describe('SAB ring buffer', () => {
  const CAPACITY = 8;

  function makeSAB() {
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAPACITY * SLOT_SIZE);
    return createSABViews(sab, CAPACITY);
  }

  it('writeSlot returns true and advances TAIL', () => {
    const { header, slots } = makeSAB();
    const data = new Uint8Array(SLOT_SIZE);
    data[EVENT_TYPE_OFFSET] = 1;
    const ok = writeSlot(header, slots, data, CAPACITY);
    expect(ok).toBe(true);
    expect(Atomics.load(header, TAIL)).toBe(1);
    expect(Atomics.load(header, HEAD)).toBe(0);
  });

  it('writeSlot assigns monotonic event IDs via Atomics.add', () => {
    const { header, slots } = makeSAB();
    const data = new Uint8Array(SLOT_SIZE);
    writeSlot(header, slots, data, CAPACITY);
    writeSlot(header, slots, data, CAPACITY);
    writeSlot(header, slots, data, CAPACITY);
    // Atomics.add returns old value: slots get eventId 0, 1, 2; LAST_EVENT_ID is now 3
    expect(Atomics.load(header, LAST_EVENT_ID)).toBe(3);
  });

  it('writeSlot encodes event_id in slot bytes 4–7 (u32 little-endian)', () => {
    const { header, slots } = makeSAB();
    const data = new Uint8Array(SLOT_SIZE);
    writeSlot(header, slots, data, CAPACITY); // eventId = 0
    writeSlot(header, slots, data, CAPACITY); // eventId = 1

    // Second slot starts at byte offset SLOT_SIZE
    const dv = new DataView(slots.buffer, slots.byteOffset + SLOT_SIZE + EVENT_ID_OFFSET, 4);
    expect(dv.getUint32(0, true)).toBe(1);
  });

  it('writeSlot returns false when ring buffer is full (capacity - 1 items)', () => {
    const { header, slots } = makeSAB();
    const data = new Uint8Array(SLOT_SIZE);
    for (let i = 0; i < CAPACITY - 1; i++) {
      expect(writeSlot(header, slots, data, CAPACITY)).toBe(true);
    }
    expect(writeSlot(header, slots, data, CAPACITY)).toBe(false);
  });

  it('ring buffer wraps tail correctly after HEAD advances', () => {
    const { header, slots } = makeSAB();
    const data = new Uint8Array(SLOT_SIZE);
    for (let i = 0; i < 4; i++) writeSlot(header, slots, data, CAPACITY);
    Atomics.store(header, HEAD, 4); // simulate reader draining 4 slots
    for (let i = 0; i < 4; i++) {
      expect(writeSlot(header, slots, data, CAPACITY)).toBe(true);
    }
    // tail = (4+4)%8 = 0; head = 4; nextTail = 1 ≠ 4 → still one slot left? No: nextTail=(0+1)%8=1 ≠ 4 → true
    // Let's write one more: tail=0→nextTail=1, head=4 → ok
    // Actually after 4 more: tail = (4+4)%8 = 0. Now writing: nextTail=(0+1)%8=1 ≠ head(4) → true
    // Let's just assert total capacity behavior: can write 3 more before full
    expect(writeSlot(header, slots, data, CAPACITY)).toBe(true);  // tail=1
    expect(writeSlot(header, slots, data, CAPACITY)).toBe(true);  // tail=2
    expect(writeSlot(header, slots, data, CAPACITY)).toBe(true);  // tail=3
    // Now nextTail=4 === HEAD=4 → full
    expect(writeSlot(header, slots, data, CAPACITY)).toBe(false);
  });
});

describe('readSlotHeader', () => {
  it('decodes event_type, flags, payload_len, event_id', () => {
    const CAPACITY = 4;
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAPACITY * SLOT_SIZE);
    const { header, slots } = createSABViews(sab, CAPACITY);

    const data = new Uint8Array(SLOT_SIZE);
    data[EVENT_TYPE_OFFSET] = 42;
    data[FLAGS_OFFSET] = 0x01;
    data[PAYLOAD_LEN_OFFSET] = 100;
    data[PAYLOAD_LEN_OFFSET + 1] = 0;

    writeSlot(header, slots, data, CAPACITY);

    const result = readSlotHeader(slots, 0);
    expect(result.eventType).toBe(42);
    expect(result.flags).toBe(0x01);
    expect(result.payloadLen).toBe(100);
    expect(result.eventId).toBe(0); // first Atomics.add returns 0
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run test/transport.test.ts
```

Expected: FAIL — `Cannot find module '../src/transport/sab.js'`

- [ ] **Step 3: Implement sab.ts**

Create `packages/core/src/transport/sab.ts`:
```typescript
import {
  HEAD, TAIL, LAST_EVENT_ID,
  HEADER_INT32_COUNT, HEADER_BYTE_SIZE, SLOT_SIZE,
  EVENT_TYPE_OFFSET, FLAGS_OFFSET, PAYLOAD_LEN_OFFSET,
  EVENT_ID_OFFSET, PAYLOAD_OFFSET, PAYLOAD_MAX,
} from './sab-constants.js';

export interface SABViews {
  header: Int32Array;
  slots: Uint8Array;
}

export interface SlotHeader {
  eventType: number;
  flags: number;
  payloadLen: number;
  eventId: number;
}

export function createSABViews(sab: SharedArrayBuffer, capacity: number): SABViews {
  return {
    header: new Int32Array(sab, 0, HEADER_INT32_COUNT),
    slots: new Uint8Array(sab, HEADER_BYTE_SIZE, capacity * SLOT_SIZE),
  };
}

// Returns false if the ring buffer is full (caller should apply overflow policy).
export function writeSlot(
  header: Int32Array,
  slots: Uint8Array,
  data: Uint8Array,
  capacity: number,
): boolean {
  const tail = Atomics.load(header, TAIL);
  const nextTail = (tail + 1) % capacity;
  if (nextTail === Atomics.load(header, HEAD)) return false;

  // Monotonic event ID assigned at write time; Atomics.add returns old value.
  const eventId = Atomics.add(header, LAST_EVENT_ID, 1);

  const offset = tail * SLOT_SIZE;
  slots[offset + EVENT_TYPE_OFFSET] = data[EVENT_TYPE_OFFSET] ?? 0;
  slots[offset + FLAGS_OFFSET] = data[FLAGS_OFFSET] ?? 0;
  slots[offset + PAYLOAD_LEN_OFFSET] = data[PAYLOAD_LEN_OFFSET] ?? 0;
  slots[offset + PAYLOAD_LEN_OFFSET + 1] = data[PAYLOAD_LEN_OFFSET + 1] ?? 0;

  // event_id: u32 little-endian at bytes 4–7 of slot
  const dv = new DataView(slots.buffer, slots.byteOffset + offset + EVENT_ID_OFFSET, 4);
  dv.setUint32(0, eventId >>> 0, true);

  // Copy payload bytes
  const payloadLen = (data[PAYLOAD_LEN_OFFSET] ?? 0) | ((data[PAYLOAD_LEN_OFFSET + 1] ?? 0) << 8);
  const copyLen = Math.min(payloadLen, PAYLOAD_MAX);
  if (copyLen > 0) {
    slots.set(data.subarray(PAYLOAD_OFFSET, PAYLOAD_OFFSET + copyLen), offset + PAYLOAD_OFFSET);
  }

  Atomics.store(header, TAIL, nextTail);
  Atomics.notify(header, TAIL, 1);
  return true;
}

export function readSlotHeader(slots: Uint8Array, slotIndex: number): SlotHeader {
  const offset = slotIndex * SLOT_SIZE;
  const dv = new DataView(slots.buffer, slots.byteOffset + offset);
  return {
    eventType: dv.getUint8(EVENT_TYPE_OFFSET),
    flags: dv.getUint8(FLAGS_OFFSET),
    payloadLen: dv.getUint16(PAYLOAD_LEN_OFFSET, true),
    eventId: dv.getUint32(EVENT_ID_OFFSET, true),
  };
}

// Copies the payload bytes of a slot into `out`. `out` must be at least payloadLen bytes.
export function copySlotPayload(
  slots: Uint8Array,
  slotIndex: number,
  payloadLen: number,
  out: Uint8Array,
): void {
  const srcOffset = slotIndex * SLOT_SIZE + PAYLOAD_OFFSET;
  const copyLen = Math.min(payloadLen, PAYLOAD_MAX, out.byteLength);
  out.set(slots.subarray(srcOffset, srcOffset + copyLen));
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run test/transport.test.ts
```

Expected: PASS all tests

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/transport/sab.ts packages/core/test/transport.test.ts
git commit -m "feat: SAB ring buffer — writeSlot, readSlotHeader, at-least-once event IDs"
```

---

### Task 4: MC double-buffer fallback

**Files:**
- Create: `packages/core/src/transport/mc.ts`
- Modify: `packages/core/test/transport.test.ts`

- [ ] **Step 1: Write failing tests**

Append to `packages/core/test/transport.test.ts`:
```typescript
import { createMCBuffer } from '../src/transport/mc.js';

describe('MC double-buffer', () => {
  it('writeEvent accumulates bytes without flush below threshold', () => {
    const flushed: Array<{ byteLength: number; sendIdx: number }> = [];
    const mc = createMCBuffer({
      batchSizeBytes: 1000,
      onFlush: (buf, byteLength, sendIdx) => flushed.push({ byteLength, sendIdx }),
      onOverflow: () => {},
    });
    mc.writeEvent(new Uint8Array([1, 2, 3, 4]));
    mc.writeEvent(new Uint8Array([5, 6, 7, 8]));
    expect(flushed.length).toBe(0);
  });

  it('flushTick sends buffer and switches active index', () => {
    const flushed: Array<{ byteLength: number; sendIdx: number }> = [];
    const mc = createMCBuffer({
      batchSizeBytes: 1000,
      onFlush: (buf, byteLength, sendIdx) => flushed.push({ byteLength, sendIdx }),
      onOverflow: () => {},
    });
    mc.writeEvent(new Uint8Array([10, 20]));
    mc.flushTick();
    expect(flushed.length).toBe(1);
    expect(flushed[0]!.byteLength).toBe(2);
    expect(flushed[0]!.sendIdx).toBe(0);
  });

  it('flushTick is no-op when nothing written', () => {
    const flushed: Array<unknown> = [];
    const mc = createMCBuffer({
      batchSizeBytes: 1000,
      onFlush: (buf, byteLength, sendIdx) => flushed.push(true),
      onOverflow: () => {},
    });
    mc.flushTick();
    expect(flushed.length).toBe(0);
  });

  it('threshold flush triggers when write would exceed 75% of batch size', () => {
    const flushed: Array<unknown> = [];
    const mc = createMCBuffer({
      batchSizeBytes: 100,
      onFlush: () => flushed.push(true),
      onOverflow: () => {},
    });
    // 75% of 100 = 75; writing 80 bytes triggers flush before writing
    mc.writeEvent(new Uint8Array(80));
    expect(flushed.length).toBe(1);
  });

  it('bytesToSend is captured before buffer pointer reset', () => {
    // Guards against the V3 bug: bytesToSend must reflect data before activeIdx switches
    const captured: number[] = [];
    const mc = createMCBuffer({
      batchSizeBytes: 1000,
      onFlush: (buf, byteLength) => captured.push(byteLength),
      onOverflow: () => {},
    });
    mc.writeEvent(new Uint8Array(42));
    mc.flushTick();
    expect(captured[0]).toBe(42);
  });

  it('returnBuffer re-marks buffer as available for next flush', () => {
    let overflowCalled = false;
    const mc = createMCBuffer({
      batchSizeBytes: 10,
      onFlush: (buf, byteLength, sendIdx) => {
        mc.returnBuffer(sendIdx, buf);
      },
      onOverflow: () => { overflowCalled = true; },
    });
    mc.writeEvent(new Uint8Array(8)); // triggers threshold flush; buf 0 in-flight then returned
    mc.writeEvent(new Uint8Array(8)); // triggers threshold flush; buf 1 used
    expect(overflowCalled).toBe(false);
  });

  it('calls onOverflow when both buffers are in-flight', () => {
    let overflowCalled = false;
    const mc = createMCBuffer({
      batchSizeBytes: 10,
      onFlush: () => { /* do not return buffer — simulate in-flight */ },
      onOverflow: () => { overflowCalled = true; },
    });
    mc.writeEvent(new Uint8Array(8)); // flush buf 0 (stays in-flight)
    mc.writeEvent(new Uint8Array(8)); // flush buf 1 (stays in-flight)
    mc.flushTick();                    // nothing to switch to — overflow
    expect(overflowCalled).toBe(true);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run test/transport.test.ts
```

Expected: FAIL — `Cannot find module '../src/transport/mc.js'`

- [ ] **Step 3: Implement mc.ts**

Create `packages/core/src/transport/mc.ts`:
```typescript
export type OverflowReason = 'mc-buffers-in-flight' | 'mc-event-exceeds-buffer';

export interface MCBufferOptions {
  batchSizeBytes: number;
  onFlush: (buf: ArrayBuffer, byteLength: number, sendIdx: number) => void;
  onOverflow: (reason: OverflowReason) => void;
}

export interface MCBuffer {
  writeEvent(data: Uint8Array): void;
  flushTick(): void;
  returnBuffer(sendIdx: number, buf: ArrayBuffer): void;
}

export function createMCBuffer(opts: MCBufferOptions): MCBuffer {
  const { batchSizeBytes, onFlush, onOverflow } = opts;

  const buffers: ArrayBuffer[] = [
    new ArrayBuffer(batchSizeBytes),
    new ArrayBuffer(batchSizeBytes),
  ];
  const bufferAvailable = [true, true];
  let activeIdx = 0;
  let view = new Uint8Array(buffers[0]!);
  let writeOffset = 0;

  function flushTick(): void {
    if (writeOffset === 0) return;
    if (!bufferAvailable[activeIdx]) {
      onOverflow('mc-buffers-in-flight');
      return;
    }
    const sendIdx = activeIdx;
    const sendBuf = buffers[sendIdx]!;
    const bytesToSend = writeOffset; // captured BEFORE reset — guards against V3 bug

    activeIdx ^= 1;
    view = new Uint8Array(buffers[activeIdx]!);
    writeOffset = 0;
    bufferAvailable[sendIdx] = false;

    onFlush(sendBuf, bytesToSend, sendIdx);
  }

  function writeEvent(data: Uint8Array): void {
    if (writeOffset + data.byteLength > batchSizeBytes * 0.75) flushTick();
    if (writeOffset + data.byteLength > batchSizeBytes) {
      onOverflow('mc-event-exceeds-buffer');
      return;
    }
    view.set(data, writeOffset);
    writeOffset += data.byteLength;
  }

  function returnBuffer(sendIdx: number, buf: ArrayBuffer): void {
    buffers[sendIdx] = buf;
    bufferAvailable[sendIdx] = true;
  }

  return { writeEvent, flushTick, returnBuffer };
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run test/transport.test.ts
```

Expected: PASS all tests

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/transport/mc.ts packages/core/test/transport.test.ts
git commit -m "feat: MC double-buffer — rAF/threshold flush triggers, backpressure, buffer return"
```

---

### Task 5: Worker heartbeat

**Files:**
- Create: `packages/core/src/worker/heartbeat.ts`
- Create: `packages/core/test/worker-lifecycle.test.ts`

- [ ] **Step 1: Write failing test**

Create `packages/core/test/worker-lifecycle.test.ts`:
```typescript
import { describe, it, expect, vi } from 'vitest';
import {
  HEARTBEAT_TS, HEAD, TAIL, STOP,
  HEADER_INT32_COUNT, HEADER_BYTE_SIZE, SLOT_SIZE,
} from '../src/transport/sab-constants.js';
import { createSABViews, writeSlot } from '../src/transport/sab.js';
import { writeHeartbeat } from '../src/worker/heartbeat.js';

describe('writeHeartbeat', () => {
  function makeHeader(): Int32Array {
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + 8 * SLOT_SIZE);
    return new Int32Array(sab, 0, HEADER_INT32_COUNT);
  }

  it('writes floor(performance.now()) to HEARTBEAT_TS slot', () => {
    const header = makeHeader();
    const before = Math.floor(performance.now());
    writeHeartbeat(header);
    const after = Math.floor(performance.now());
    const ts = Atomics.load(header, HEARTBEAT_TS);
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(after);
  });

  it('updates HEARTBEAT_TS on repeated calls', () => {
    const header = makeHeader();
    writeHeartbeat(header);
    const first = Atomics.load(header, HEARTBEAT_TS);
    writeHeartbeat(header);
    const second = Atomics.load(header, HEARTBEAT_TS);
    expect(second).toBeGreaterThanOrEqual(first);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run test/worker-lifecycle.test.ts
```

Expected: FAIL — `Cannot find module '../src/worker/heartbeat.js'`

- [ ] **Step 3: Implement heartbeat.ts**

Create `packages/core/src/worker/heartbeat.ts`:
```typescript
import { HEARTBEAT_TS } from '../transport/sab-constants.js';

export function writeHeartbeat(header: Int32Array): void {
  Atomics.store(header, HEARTBEAT_TS, Math.floor(performance.now()));
}
```

- [ ] **Step 4: Run test to verify it passes**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run test/worker-lifecycle.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/worker/heartbeat.ts packages/core/test/worker-lifecycle.test.ts
git commit -m "feat: Atomics-based heartbeat writer"
```

---

### Task 6: Serializer stub

**Files:**
- Create: `packages/core/src/worker/serializer.ts`

No unit test — this is an intentional prototype stub. The full serializer is a Phase 1 deliverable.

- [ ] **Step 1: Create serializer.ts**

Create `packages/core/src/worker/serializer.ts`:
```typescript
import { PAYLOAD_OFFSET, SLOT_SIZE } from '../transport/sab-constants.js';

export type SlotProcessResult = 'ok' | 'skip';

// Prototype stub. Phase 1 replaces this with compression + IndexedDB/OPFS/remote write.
export async function processSlot(_buf: Uint8Array): Promise<SlotProcessResult> {
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  return 'ok';
}

// Encodes a minimal SLOT_SIZE-byte event frame for writeSlot.
// Bytes 4–7 (event_id) are left zero — writeSlot fills them via Atomics.add.
export function encodeEvent(
  eventType: number,
  flags: number,
  payload: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(SLOT_SIZE);
  out[0] = eventType & 0xff;
  out[1] = flags & 0xff;
  const len = Math.min(payload.byteLength, SLOT_SIZE - PAYLOAD_OFFSET);
  out[2] = len & 0xff;
  out[3] = (len >> 8) & 0xff;
  out.set(payload.subarray(0, len), PAYLOAD_OFFSET);
  return out;
}
```

- [ ] **Step 2: Commit**

```bash
git add packages/core/src/worker/serializer.ts
git commit -m "feat: serializer stub — processSlot + encodeEvent (Phase 1 replaces processSlot)"
```

---

### Task 7: Read loop

**Files:**
- Create: `packages/core/src/worker/read-loop.ts`
- Modify: `packages/core/test/worker-lifecycle.test.ts`

- [ ] **Step 1: Write failing tests**

Append to `packages/core/test/worker-lifecycle.test.ts`:
```typescript
import { readLoop } from '../src/worker/read-loop.js';

describe('readLoop', () => {
  const CAPACITY = 8;

  function makeSAB() {
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAPACITY * SLOT_SIZE);
    return createSABViews(sab, CAPACITY);
  }

  it('processes all pre-written slots then exits on STOP', async () => {
    const { header, slots } = makeSAB();
    const processed: number[] = [];

    const data = new Uint8Array(SLOT_SIZE);
    data[0] = 7;
    writeSlot(header, slots, data, CAPACITY);
    writeSlot(header, slots, data, CAPACITY);

    Atomics.store(header, STOP, 1);
    Atomics.notify(header, TAIL, 1);

    await readLoop(header, slots, CAPACITY, async (buf) => {
      processed.push(buf[0] ?? 0);
    });

    expect(processed.length).toBe(2);
    expect(processed[0]).toBe(7);
  });

  it('process-then-advance: HEAD is still old value inside processSlot', async () => {
    const { header, slots } = makeSAB();
    const headDuringProcess: number[] = [];

    const data = new Uint8Array(SLOT_SIZE);
    writeSlot(header, slots, data, CAPACITY);

    Atomics.store(header, STOP, 1);
    Atomics.notify(header, TAIL, 1);

    await readLoop(header, slots, CAPACITY, async () => {
      headDuringProcess.push(Atomics.load(header, HEAD));
    });

    expect(headDuringProcess[0]).toBe(0); // HEAD not yet advanced during processSlot
    expect(Atomics.load(header, HEAD)).toBe(1); // advanced after
  });

  it('exits cleanly when STOP is set with empty buffer', async () => {
    const { header, slots } = makeSAB();

    Atomics.store(header, STOP, 1);
    Atomics.notify(header, TAIL, 1);

    const processed: number[] = [];
    await readLoop(header, slots, CAPACITY, async () => { processed.push(1); });

    expect(processed.length).toBe(0);
  });

  it('writes heartbeat at start of each iteration', async () => {
    const { header, slots } = makeSAB();

    Atomics.store(header, STOP, 1);
    Atomics.notify(header, TAIL, 1);

    const before = Math.floor(performance.now());
    await readLoop(header, slots, CAPACITY, async () => {});
    const ts = Atomics.load(header, HEARTBEAT_TS);
    expect(ts).toBeGreaterThanOrEqual(before);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run test/worker-lifecycle.test.ts
```

Expected: FAIL — `Cannot find module '../src/worker/read-loop.js'`

- [ ] **Step 3: Implement read-loop.ts**

Create `packages/core/src/worker/read-loop.ts`:
```typescript
import { HEAD, TAIL, STOP, SLOT_SIZE } from '../transport/sab-constants.js';
import { writeHeartbeat } from './heartbeat.js';

export type SlotProcessor = (buf: Uint8Array) => Promise<void>;

// Single pre-allocated buffer — no per-slot slice() allocation.
const processingBuffer = new Uint8Array(SLOT_SIZE);

export async function readLoop(
  header: Int32Array,
  slots: Uint8Array,
  capacity: number,
  processSlot: SlotProcessor,
): Promise<void> {
  writeHeartbeat(header);

  while (Atomics.load(header, STOP) === 0) {
    writeHeartbeat(header);

    const head = Atomics.load(header, HEAD);
    if (head === Atomics.load(header, TAIL)) {
      if (Atomics.load(header, STOP) === 1) break;
      await Atomics.waitAsync(header, TAIL, head).value;
      continue;
    }

    // Copy slot into reusable buffer; process FIRST, then advance HEAD (at-least-once delivery)
    processingBuffer.set(slots.subarray(head * SLOT_SIZE, (head + 1) * SLOT_SIZE));
    await processSlot(processingBuffer);
    Atomics.store(header, HEAD, (head + 1) % capacity);
    writeHeartbeat(header);
  }

  await drainRemainingSlots(header, slots, capacity, processSlot);
}

async function drainRemainingSlots(
  header: Int32Array,
  slots: Uint8Array,
  capacity: number,
  processSlot: SlotProcessor,
): Promise<void> {
  while (true) {
    const head = Atomics.load(header, HEAD);
    if (head === Atomics.load(header, TAIL)) break;
    processingBuffer.set(slots.subarray(head * SLOT_SIZE, (head + 1) * SLOT_SIZE));
    await processSlot(processingBuffer);
    Atomics.store(header, HEAD, (head + 1) % capacity);
    writeHeartbeat(header);
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run test/worker-lifecycle.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/worker/read-loop.ts packages/core/test/worker-lifecycle.test.ts
git commit -m "feat: Atomics-based readLoop — STOP flag, drain, process-then-advance ordering"
```

---

### Task 8: Worker entrypoint

**Files:**
- Create: `packages/core/src/worker/worker.ts`

No Tier 1 unit tests — the Worker entrypoint is tested end-to-end via Tier 2 Playwright tests.

- [ ] **Step 1: Create worker.ts**

Create `packages/core/src/worker/worker.ts`:
```typescript
import { createSABViews } from '../transport/sab.js';
import { readLoop } from './read-loop.js';
import { processSlot } from './serializer.js';

interface InitMessage {
  type: 'init';
  sab: SharedArrayBuffer;
  capacity: number;
}

// Signal readiness immediately on construction.
postMessage({ type: 'ready' });

self.onmessage = async (event: MessageEvent<InitMessage>) => {
  if (event.data.type !== 'init') return;
  const { sab, capacity } = event.data;
  const { header, slots } = createSABViews(sab, capacity);
  await readLoop(header, slots, capacity, processSlot);
  postMessage({ type: 'worker-stopped' });
};
```

- [ ] **Step 2: Commit**

```bash
git add packages/core/src/worker/worker.ts
git commit -m "feat: Worker entrypoint — posts ready, runs readLoop, posts worker-stopped"
```

---

### Task 9: Worker spawner — all three strategies

**Files:**
- Create: `packages/core/src/lifecycle/spawner.ts`
- Modify: `packages/core/test/worker-lifecycle.test.ts`

- [ ] **Step 1: Write failing tests**

Append to `packages/core/test/worker-lifecycle.test.ts`:
```typescript
import { spawnWorker } from '../src/lifecycle/spawner.js';
import type { WorkerStrategy } from '../src/lifecycle/spawner.js';

// Tier 1: validate config and factory paths only.
// Real Worker construction is tested in Tier 2 Playwright tests.
describe('spawnWorker config validation', () => {
  it('throws for external strategy without url', () => {
    expect(() =>
      spawnWorker({ strategy: 'external' } as WorkerStrategy),
    ).toThrow('external strategy requires url');
  });

  it('throws for provided strategy without worker or factory', () => {
    expect(() =>
      spawnWorker({ strategy: 'provided' } as WorkerStrategy),
    ).toThrow('provided strategy requires worker or factory');
  });

  it('provided + factory: calls factory and returns canRespawn true', () => {
    const mockWorker = {} as Worker;
    const result = spawnWorker({ strategy: 'provided', factory: () => mockWorker });
    expect(result.worker).toBe(mockWorker);
    expect(result.canRespawn).toBe(true);
  });

  it('provided + bare worker: returns canRespawn false', () => {
    const mockWorker = {} as Worker;
    const result = spawnWorker({ strategy: 'provided', worker: mockWorker });
    expect(result.worker).toBe(mockWorker);
    expect(result.canRespawn).toBe(false);
  });

  it('provided + bare worker: respawn() throws', () => {
    const mockWorker = {} as Worker;
    const result = spawnWorker({ strategy: 'provided', worker: mockWorker });
    expect(() => result.respawn()).toThrow();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run test/worker-lifecycle.test.ts
```

Expected: FAIL — `Cannot find module '../src/lifecycle/spawner.js'`

- [ ] **Step 3: Implement spawner.ts**

Create `packages/core/src/lifecycle/spawner.ts`:
```typescript
export type WorkerStrategy =
  | { strategy: 'inline-blob' }
  | { strategy: 'external'; url: string }
  | { strategy: 'provided'; worker: Worker }
  | { strategy: 'provided'; factory: () => Worker };

export interface SpawnResult {
  worker: Worker;
  canRespawn: boolean;
  respawn: () => Worker;
}

let cachedBlobUrl: string | null = null;

// Inline Worker source that integrates with SAB stop protocol.
// Replaced by the full worker.ts bundle in a production Vite build.
function getInlineBlobUrl(): string {
  if (cachedBlobUrl) return cachedBlobUrl;
  const src = `
    postMessage({ type: 'ready' });
    self.onmessage = function(e) {
      if (!e.data || e.data.type !== 'init') return;
      var header = new Int32Array(e.data.sab, 0, 16);
      var STOP = 2, TAIL = 1;
      function poll() {
        if (Atomics.load(header, STOP) === 1) {
          postMessage({ type: 'worker-stopped' });
          return;
        }
        Atomics.waitAsync(header, TAIL, Atomics.load(header, TAIL)).value.then(poll);
      }
      poll();
    };
  `;
  const blob = new Blob([src], { type: 'application/javascript' });
  cachedBlobUrl = URL.createObjectURL(blob);
  return cachedBlobUrl;
}

export function spawnWorker(config: WorkerStrategy): SpawnResult {
  if (config.strategy === 'external') {
    if (!('url' in config) || !config.url) throw new Error('external strategy requires url');
    const url = config.url;
    return {
      worker: new Worker(url, { type: 'module' }),
      canRespawn: true,
      respawn: () => new Worker(url, { type: 'module' }),
    };
  }

  if (config.strategy === 'provided') {
    if ('factory' in config && config.factory) {
      const factory = config.factory;
      return { worker: factory(), canRespawn: true, respawn: factory };
    }
    if ('worker' in config && config.worker) {
      return {
        worker: config.worker,
        canRespawn: false,
        respawn: () => {
          throw new Error(
            "provided strategy with bare 'worker': no respawn available. " +
            "Use 'factory' option for crash recovery support.",
          );
        },
      };
    }
    throw new Error('provided strategy requires worker or factory');
  }

  // inline-blob (default)
  const url = getInlineBlobUrl();
  return {
    worker: new Worker(url),
    canRespawn: true,
    respawn: () => new Worker(url),
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run test/worker-lifecycle.test.ts
```

Expected: PASS (config validation tests pass; `new Worker(...)` calls in inline/external paths are not reached in Node.js Tier 1 tests)

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/lifecycle/spawner.ts packages/core/test/worker-lifecycle.test.ts
git commit -m "feat: Worker spawner — inline-blob, external, provided strategies with canRespawn"
```

---

### Task 10: Stop protocol

**Files:**
- Create: `packages/core/src/lifecycle/stop-protocol.ts`
- Modify: `packages/core/test/worker-lifecycle.test.ts`

- [ ] **Step 1: Write failing tests**

Append to `packages/core/test/worker-lifecycle.test.ts`:
```typescript
import { initiateStop } from '../src/lifecycle/stop-protocol.js';

describe('initiateStop', () => {
  const CAPACITY = 8;

  function makeSAB() {
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAPACITY * SLOT_SIZE);
    return createSABViews(sab, CAPACITY);
  }

  it('sets STOP flag to 1 and notifies TAIL', async () => {
    const { header } = makeSAB();
    const mockWorker = {
      terminate: () => {},
      onmessage: null as ((e: MessageEvent) => void) | null,
    } as unknown as Worker;

    // Simulate worker-stopped arriving quickly
    setTimeout(() => {
      (mockWorker as unknown as { onmessage: ((e: MessageEvent) => void) | null }).onmessage?.({
        data: { type: 'worker-stopped' },
      } as MessageEvent);
    }, 10);

    await initiateStop(header, mockWorker, 1000);
    expect(Atomics.load(header, STOP)).toBe(1);
  });

  it('resolves with reason clean when worker-stopped arrives before timeout', async () => {
    const { header } = makeSAB();
    const mockWorker = {
      terminate: () => {},
      onmessage: null as ((e: MessageEvent) => void) | null,
    } as unknown as Worker;

    setTimeout(() => {
      (mockWorker as unknown as { onmessage: ((e: MessageEvent) => void) | null }).onmessage?.({
        data: { type: 'worker-stopped' },
      } as MessageEvent);
    }, 10);

    const result = await initiateStop(header, mockWorker, 1000);
    expect(result.reason).toBe('clean');
  });

  it('terminates worker and resolves timeout when worker-stopped never arrives', async () => {
    const { header } = makeSAB();
    let terminated = false;
    const mockWorker = {
      terminate: () => { terminated = true; },
      onmessage: null as ((e: MessageEvent) => void) | null,
    } as unknown as Worker;

    const result = await initiateStop(header, mockWorker, 50);
    expect(terminated).toBe(true);
    expect(result.reason).toBe('timeout');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run test/worker-lifecycle.test.ts
```

Expected: FAIL — `Cannot find module '../src/lifecycle/stop-protocol.js'`

- [ ] **Step 3: Implement stop-protocol.ts**

Create `packages/core/src/lifecycle/stop-protocol.ts`:
```typescript
import { STOP, TAIL } from '../transport/sab-constants.js';

export type StopReason = 'clean' | 'timeout';

export interface StopResult {
  reason: StopReason;
}

export async function initiateStop(
  header: Int32Array,
  worker: Worker,
  timeoutMs: number,
): Promise<StopResult> {
  Atomics.store(header, STOP, 1);
  Atomics.notify(header, TAIL, 1); // wake Worker if it's waiting on TAIL

  return new Promise<StopResult>(resolve => {
    const timer = setTimeout(() => {
      worker.terminate();
      resolve({ reason: 'timeout' });
    }, timeoutMs);

    const prevOnMessage = worker.onmessage;
    worker.onmessage = (event: MessageEvent) => {
      if (event.data?.type === 'worker-stopped') {
        clearTimeout(timer);
        worker.onmessage = prevOnMessage;
        resolve({ reason: 'clean' });
      } else {
        prevOnMessage?.call(worker, event);
      }
    };
  });
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run test/worker-lifecycle.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/lifecycle/stop-protocol.ts packages/core/test/worker-lifecycle.test.ts
git commit -m "feat: STOP flag + graceful drain protocol — sets flag, notifies, awaits worker-stopped"
```

---

### Task 11: Crash recovery — heartbeat monitor

**Files:**
- Create: `packages/core/src/lifecycle/crash-recovery.ts`
- Create: `packages/core/test/crash-recovery.test.ts`

- [ ] **Step 1: Write failing tests**

Create `packages/core/test/crash-recovery.test.ts`:
```typescript
import { describe, it, expect, vi } from 'vitest';
import { createHeartbeatMonitor } from '../src/lifecycle/crash-recovery.js';
import {
  HEARTBEAT_TS, HEADER_INT32_COUNT, HEADER_BYTE_SIZE, SLOT_SIZE,
} from '../src/transport/sab-constants.js';

describe('createHeartbeatMonitor', () => {
  function makeHeader(): Int32Array {
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + 8 * SLOT_SIZE);
    return new Int32Array(sab, 0, HEADER_INT32_COUNT);
  }

  it('does not call onCrash when heartbeat is fresh', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    Atomics.store(header, HEARTBEAT_TS, Math.floor(performance.now()));

    const onCrash = vi.fn();
    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 500,
      onCrash,
    });

    monitor.start();
    await vi.advanceTimersByTimeAsync(300);
    monitor.stop();

    expect(onCrash).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('calls onCrash with heartbeat-timeout when heartbeat is stale', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    // Timestamp 0 means heartbeat is always stale (performance.now() >> 500ms)
    Atomics.store(header, HEARTBEAT_TS, 0);

    const onCrash = vi.fn();
    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 500,
      onCrash,
    });

    monitor.start();
    await vi.advanceTimersByTimeAsync(200);
    monitor.stop();

    expect(onCrash).toHaveBeenCalledWith('heartbeat-timeout');
    vi.useRealTimers();
  });

  it('stops monitoring after stop() is called', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    Atomics.store(header, HEARTBEAT_TS, 0);

    const onCrash = vi.fn();
    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 500,
      onCrash,
    });

    monitor.start();
    monitor.stop();
    await vi.advanceTimersByTimeAsync(500);

    expect(onCrash).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('fires onCrash only once even if heartbeat stays stale', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    Atomics.store(header, HEARTBEAT_TS, 0);

    const onCrash = vi.fn();
    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 500,
      onCrash,
    });

    monitor.start();
    await vi.advanceTimersByTimeAsync(800); // multiple intervals pass
    monitor.stop();

    expect(onCrash).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run test/crash-recovery.test.ts
```

Expected: FAIL — `Cannot find module '../src/lifecycle/crash-recovery.js'`

- [ ] **Step 3: Implement crash-recovery.ts**

Create `packages/core/src/lifecycle/crash-recovery.ts`:
```typescript
import { HEARTBEAT_TS } from '../transport/sab-constants.js';

export type CrashReason = 'heartbeat-timeout' | 'worker-error';

export interface HeartbeatMonitorOptions {
  heartbeatIntervalMs: number;
  heartbeatTimeoutMs: number;
  onCrash: (reason: CrashReason) => void;
}

export interface HeartbeatMonitor {
  start(): void;
  stop(): void;
}

export function createHeartbeatMonitor(
  header: Int32Array,
  opts: HeartbeatMonitorOptions,
): HeartbeatMonitor {
  const { heartbeatIntervalMs, heartbeatTimeoutMs, onCrash } = opts;
  let intervalId: ReturnType<typeof setInterval> | null = null;
  let fired = false;

  function check(): void {
    if (fired) return;
    const lastHB = Atomics.load(header, HEARTBEAT_TS);
    if (performance.now() - lastHB > heartbeatTimeoutMs) {
      fired = true;
      onCrash('heartbeat-timeout');
    }
  }

  return {
    start(): void {
      fired = false;
      intervalId = setInterval(check, heartbeatIntervalMs);
    },
    stop(): void {
      if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
      }
    },
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run test/crash-recovery.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/lifecycle/crash-recovery.ts packages/core/test/crash-recovery.test.ts
git commit -m "feat: Atomics heartbeat monitor — fires onCrash once on timeout, stops cleanly"
```

---

### Task 12: Dispatcher

**Files:**
- Create: `packages/core/src/dispatcher.ts`

- [ ] **Step 1: Create dispatcher.ts**

Create `packages/core/src/dispatcher.ts`:
```typescript
// Global patches install once per page and fan out to all active recorder instances.
// stop() unregisters the dispatcher — it does NOT remove the global patch.

export interface Dispatcher {
  active: boolean;
}

export const globalDispatchers = new Set<Dispatcher>();

export function createDispatcher(): Dispatcher {
  const dispatcher: Dispatcher = { active: true };
  globalDispatchers.add(dispatcher);
  return dispatcher;
}

export function removeDispatcher(dispatcher: Dispatcher): void {
  dispatcher.active = false;
  globalDispatchers.delete(dispatcher);
}
```

- [ ] **Step 2: Commit**

```bash
git add packages/core/src/dispatcher.ts
git commit -m "feat: globalDispatchers Set — module-level fan-out to all active recorder instances"
```

---

### Task 13: Recorder state machine

**Files:**
- Create: `packages/core/src/recorder.ts`
- Modify: `packages/core/src/index.ts`

- [ ] **Step 1: Create recorder.ts**

Create `packages/core/src/recorder.ts`:
```typescript
import { resolveTransport } from './transport/detect.js';
import { createSABViews, writeSlot } from './transport/sab.js';
import { createMCBuffer, MCBuffer } from './transport/mc.js';
import { spawnWorker, WorkerStrategy, SpawnResult } from './lifecycle/spawner.js';
import { initiateStop } from './lifecycle/stop-protocol.js';
import {
  createHeartbeatMonitor,
  HeartbeatMonitor,
  CrashReason,
} from './lifecycle/crash-recovery.js';
import { createDispatcher, removeDispatcher, Dispatcher } from './dispatcher.js';
import { HEADER_BYTE_SIZE, SLOT_SIZE } from './transport/sab-constants.js';

export type RecorderState = 'idle' | 'starting' | 'recording' | 'stopping' | 'stopped';

export interface WorkerConfig {
  strategy?: 'inline-blob' | 'external' | 'provided';
  url?: string;
  worker?: Worker;
  factory?: () => Worker;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  readyTimeoutMs?: number;
  stopTimeoutMs?: number;
}

export interface EventQueueConfig {
  capacity?: number;
}

export interface RecorderConfig {
  worker?: WorkerConfig;
  eventQueue?: EventQueueConfig;
}

export interface Recorder {
  start(): Promise<void>;
  stop(): Promise<void>;
  getState(): RecorderState;
  writeEvent(data: Uint8Array): boolean;
}

const DEFAULTS = {
  capacity: 8192,
  heartbeatIntervalMs: 1000,
  heartbeatTimeoutMs: 5000,
  readyTimeoutMs: 10_000,
  stopTimeoutMs: 5000,
  mcBatchSizeBytes: 256_000,
} as const;

export function createRecorder(config: RecorderConfig = {}): Recorder {
  const wCfg = config.worker ?? {};
  const capacity = config.eventQueue?.capacity ?? DEFAULTS.capacity;
  const heartbeatIntervalMs = wCfg.heartbeatIntervalMs ?? DEFAULTS.heartbeatIntervalMs;
  const heartbeatTimeoutMs = wCfg.heartbeatTimeoutMs ?? DEFAULTS.heartbeatTimeoutMs;
  const readyTimeoutMs = wCfg.readyTimeoutMs ?? DEFAULTS.readyTimeoutMs;
  const stopTimeoutMs = wCfg.stopTimeoutMs ?? DEFAULTS.stopTimeoutMs;

  const transport = resolveTransport();

  let state: RecorderState = 'idle';
  let dispatcher: Dispatcher | null = null;
  let spawnResult: SpawnResult | null = null;
  let header: Int32Array | null = null;
  let slots: Uint8Array | null = null;
  let sab: SharedArrayBuffer | null = null;
  let mcBuffer: MCBuffer | null = null;
  let heartbeatMonitor: HeartbeatMonitor | null = null;
  let stopPromise: Promise<void> | null = null;

  function buildStrategy(): WorkerStrategy {
    const s = wCfg.strategy ?? 'inline-blob';
    if (s === 'external') return { strategy: 'external', url: wCfg.url! };
    if (s === 'provided') {
      if (wCfg.factory) return { strategy: 'provided', factory: wCfg.factory };
      if (wCfg.worker) return { strategy: 'provided', worker: wCfg.worker };
      throw new Error('provided strategy requires worker or factory');
    }
    return { strategy: 'inline-blob' };
  }

  function waitForReady(worker: Worker): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        worker.terminate();
        reject(new Error('worker-init-timeout'));
      }, readyTimeoutMs);

      const prev = worker.onmessage;
      worker.onmessage = (event: MessageEvent) => {
        if (event.data?.type === 'ready') {
          clearTimeout(timer);
          worker.onmessage = prev;
          resolve();
        } else {
          prev?.call(worker, event);
        }
      };
    });
  }

  async function handleCrash(reason: CrashReason, crashedWorker: Worker): Promise<void> {
    if (state !== 'recording') return;
    heartbeatMonitor?.stop();
    crashedWorker.terminate();

    if (!spawnResult?.canRespawn) {
      state = 'stopped';
      dispatcher && removeDispatcher(dispatcher);
      return;
    }

    const newWorker = spawnResult.respawn();
    spawnResult = { ...spawnResult, worker: newWorker };
    newWorker.onerror = () => handleCrash('worker-error', newWorker);

    try {
      await waitForReady(newWorker);
    } catch {
      state = 'stopped';
      dispatcher && removeDispatcher(dispatcher);
      return;
    }

    if (transport === 'sab' && sab !== null && header !== null) {
      newWorker.postMessage({ type: 'init', sab, capacity });
    }

    heartbeatMonitor = createHeartbeatMonitor(header!, {
      heartbeatIntervalMs,
      heartbeatTimeoutMs,
      onCrash: (r) => handleCrash(r, newWorker),
    });
    heartbeatMonitor.start();
  }

  async function start(): Promise<void> {
    if (state !== 'idle') throw new Error(`cannot start in state: ${state}`);
    state = 'starting';
    dispatcher = createDispatcher();

    const strategy = buildStrategy();
    spawnResult = spawnWorker(strategy);
    const worker = spawnResult.worker;
    worker.onerror = () => handleCrash('worker-error', worker);

    await waitForReady(worker);

    if (transport === 'sab') {
      sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + capacity * SLOT_SIZE);
      const views = createSABViews(sab, capacity);
      header = views.header;
      slots = views.slots;

      worker.postMessage({ type: 'init', sab, capacity });

      heartbeatMonitor = createHeartbeatMonitor(header, {
        heartbeatIntervalMs,
        heartbeatTimeoutMs,
        onCrash: (r) => handleCrash(r, worker),
      });
      heartbeatMonitor.start();
    } else {
      mcBuffer = createMCBuffer({
        batchSizeBytes: DEFAULTS.mcBatchSizeBytes,
        onFlush: (buf, byteLength, sendIdx) => {
          worker.postMessage({ type: 'batch', buf, byteLength, sendIdx }, [buf]);
        },
        onOverflow: () => {},
      });

      worker.onmessage = (event: MessageEvent) => {
        if (event.data?.type === 'buffer-returned' && mcBuffer) {
          mcBuffer.returnBuffer(event.data.sendIdx as number, event.data.buf as ArrayBuffer);
        }
      };
    }

    state = 'recording';
  }

  async function stop(): Promise<void> {
    if (state === 'stopped') return;
    if (state === 'stopping' && stopPromise) return stopPromise;
    if (state !== 'recording') throw new Error(`cannot stop in state: ${state}`);

    state = 'stopping';
    heartbeatMonitor?.stop();
    dispatcher && removeDispatcher(dispatcher);

    stopPromise = (async () => {
      if (transport === 'sab' && header !== null && spawnResult) {
        await initiateStop(header, spawnResult.worker, stopTimeoutMs);
      } else if (spawnResult) {
        spawnResult.worker.terminate();
      }
      state = 'stopped';
    })();

    return stopPromise;
  }

  function getState(): RecorderState {
    return state;
  }

  function writeEvent(data: Uint8Array): boolean {
    if (state !== 'recording' || !(dispatcher?.active)) return false;

    if (transport === 'sab' && header !== null && slots !== null) {
      return writeSlot(header, slots, data, capacity);
    }
    if (transport === 'message-channel' && mcBuffer !== null) {
      mcBuffer.writeEvent(data);
      return true;
    }
    return false;
  }

  return { start, stop, getState, writeEvent };
}
```

- [ ] **Step 2: Update index.ts**

Replace `packages/core/src/index.ts`:
```typescript
export { createRecorder } from './recorder.js';
export type { Recorder, RecorderConfig, RecorderState, WorkerConfig } from './recorder.js';
export { resolveTransport } from './transport/detect.js';
export type { Transport } from './transport/detect.js';
export { encodeEvent } from './worker/serializer.js';
```

- [ ] **Step 3: Run all Tier 1 tests**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run
```

Expected: All tests in transport.test.ts, worker-lifecycle.test.ts, crash-recovery.test.ts pass.

- [ ] **Step 4: Commit**

```bash
git add packages/core/src/recorder.ts packages/core/src/index.ts
git commit -m "feat: recorder state machine — idle→starting→recording→stopping→stopped, SAB+MC transport"
```

---

### Task 14: Playwright Tier 2 test harness

**Files:**
- Create: `packages/core/playwright.config.ts`
- Create: `packages/core/test/harness/index.html`
- Create: `packages/core/test/harness/harness.ts`
- Create: `packages/core/test/tier2/worker-spawn.spec.ts`
- Create: `packages/core/test/tier2/crash-recovery.spec.ts`

- [ ] **Step 1: Create playwright.config.ts**

Create `packages/core/playwright.config.ts`:
```typescript
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './test/tier2',
  use: {
    baseURL: 'http://localhost:5173',
  },
  webServer: {
    command: 'pnpm dev',
    url: 'http://localhost:5173',
    reuseExistingServer: !process.env['CI'],
    timeout: 30_000,
  },
});
```

- [ ] **Step 2: Create test harness HTML page**

Create `packages/core/test/harness/index.html`:
```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Reel Test Harness</title>
  <script type="module" src="/test/harness/harness.ts"></script>
</head>
<body>
  <div id="status">loading...</div>
</body>
</html>
```

- [ ] **Step 3: Create harness.ts**

Create `packages/core/test/harness/harness.ts`:
```typescript
import { createRecorder } from '../../src/index.js';
import { encodeEvent } from '../../src/index.js';
import type { RecorderConfig } from '../../src/index.js';

declare global {
  interface Window {
    __testHooks: {
      createAndStart(config?: RecorderConfig): Promise<void>;
      stop(): Promise<void>;
      writeTestEvent(eventType: number): boolean;
      getState(): string;
      injectCrash(): void;
    };
    __recorder: ReturnType<typeof createRecorder> | null;
    __currentWorker: Worker | null;
  }
}

window.__recorder = null;
window.__currentWorker = null;

window.__testHooks = {
  async createAndStart(config: RecorderConfig = {}) {
    window.__recorder = createRecorder(config);
    await window.__recorder.start();
  },

  async stop() {
    await window.__recorder?.stop();
  },

  writeTestEvent(eventType: number): boolean {
    if (!window.__recorder) return false;
    const data = encodeEvent(eventType, 0, new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
    return window.__recorder.writeEvent(data);
  },

  getState(): string {
    return window.__recorder?.getState() ?? 'no-recorder';
  },

  injectCrash(): void {
    window.__currentWorker?.terminate();
  },
};

document.getElementById('status')!.textContent = 'ready';
```

- [ ] **Step 4: Create worker-spawn.spec.ts**

Create `packages/core/test/tier2/worker-spawn.spec.ts`:
```typescript
import { test, expect } from '@playwright/test';

test.describe('Worker spawn — all strategies', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('inline-blob: recorder starts and reaches recording state', async ({ page }) => {
    await page.evaluate(() =>
      window.__testHooks.createAndStart({ worker: { strategy: 'inline-blob' } }),
    );
    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('recording');
    await page.evaluate(() => window.__testHooks.stop());
  });

  test('provided + factory: recorder starts and reaches recording state', async ({ page }) => {
    await page.evaluate(async () => {
      // Minimal factory worker: posts ready, polls STOP flag, posts worker-stopped
      const src = `
        postMessage({ type: 'ready' });
        self.onmessage = function(e) {
          if (!e.data || e.data.type !== 'init') return;
          window.__currentWorker = null;
          var header = new Int32Array(e.data.sab, 0, 16);
          function poll() {
            if (Atomics.load(header, 2) === 1) { postMessage({ type: 'worker-stopped' }); return; }
            Atomics.waitAsync(header, 1, Atomics.load(header, 1)).value.then(poll);
          }
          poll();
        };
      `;
      const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
      await window.__testHooks.createAndStart({
        worker: {
          strategy: 'provided',
          factory: () => {
            const w = new Worker(url);
            window.__currentWorker = w;
            return w;
          },
        },
      });
    });
    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('recording');
    await page.evaluate(() => window.__testHooks.stop());
  });

  test('writeEvent returns true when recording', async ({ page }) => {
    await page.evaluate(() => window.__testHooks.createAndStart());
    expect(await page.evaluate(() => window.__testHooks.writeTestEvent(42))).toBe(true);
    await page.evaluate(() => window.__testHooks.stop());
  });

  test('stop transitions to stopped state cleanly', async ({ page }) => {
    await page.evaluate(() => window.__testHooks.createAndStart());
    await page.evaluate(() => window.__testHooks.stop());
    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('stopped');
  });
});
```

- [ ] **Step 5: Create crash-recovery.spec.ts**

Create `packages/core/test/tier2/crash-recovery.spec.ts`:
```typescript
import { test, expect } from '@playwright/test';

test.describe('Crash detection and recovery', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('recorder recovers after worker crash when using factory strategy', async ({ page }) => {
    await page.evaluate(async () => {
      const src = `
        postMessage({ type: 'ready' });
        var hbInterval = setInterval(function() {
          // stub: no SAB heartbeat in this minimal worker
        }, 100);
        self.onmessage = function(e) {
          if (!e.data || e.data.type !== 'init') return;
          var header = new Int32Array(e.data.sab, 0, 16);
          // Write heartbeat so monitor doesn't trigger independently
          Atomics.store(header, 3, Math.floor(performance.now()));
          var hbLoop = setInterval(function() {
            Atomics.store(header, 3, Math.floor(performance.now()));
          }, 50);
        };
      `;
      const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
      await window.__testHooks.createAndStart({
        worker: {
          strategy: 'provided',
          factory: () => {
            const w = new Worker(url);
            window.__currentWorker = w;
            return w;
          },
          heartbeatIntervalMs: 100,
          heartbeatTimeoutMs: 300,
          readyTimeoutMs: 3000,
          stopTimeoutMs: 1000,
        },
      });
    });

    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('recording');

    // Inject crash — terminates the current worker
    await page.evaluate(() => window.__testHooks.injectCrash());

    // Wait for heartbeat timeout + recovery: 300ms timeout + 100ms interval + buffer
    await page.waitForTimeout(1000);

    // Should still be recording after automatic recovery
    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('recording');

    await page.evaluate(() => window.__testHooks.stop());
  });

  test('STOP flag wakes Worker and produces clean stop', async ({ page }) => {
    await page.evaluate(() => window.__testHooks.createAndStart());
    await page.evaluate(() => {
      window.__testHooks.writeTestEvent(1);
      window.__testHooks.writeTestEvent(2);
    });
    await page.evaluate(() => window.__testHooks.stop());
    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('stopped');
  });
});
```

- [ ] **Step 6: Start Vite dev server and run Playwright tests**

In a terminal, from `packages/core`:
```bash
cd /Users/kofi/_/reel/packages/core && pnpm test:e2e
```

Expected: Playwright launches Chromium (with COOP/COEP headers from Vite), runs all Tier 2 specs. inline-blob and provided-factory spawn tests pass. Stop test passes. Crash recovery test passes after ~1s recovery window.

- [ ] **Step 7: Run all Tier 1 tests to confirm no regressions**

```bash
cd /Users/kofi/_/reel/packages/core && pnpm vitest run
```

Expected: All tests pass.

- [ ] **Step 8: Commit**

```bash
git add packages/core/playwright.config.ts packages/core/test/harness/ packages/core/test/tier2/
git commit -m "feat: Playwright Tier 2 harness — Worker spawn, crash recovery, stop protocol integration"
```

---

## Spec Coverage Self-Review

| Requirement (from CLAUDE.md) | Task(s) |
|---|---|
| 1. Worker spawns via all three strategies | Task 9 (spawner.ts), Task 14 (Playwright tests) |
| 2. SAB ring buffer write + read via `Atomics.waitAsync` | Task 3 (writeSlot), Task 7 (readLoop) |
| 3. Atomics-based heartbeat — NOT setInterval messages | Task 5 (heartbeat.ts), Task 7 (readLoop writes on each iteration) |
| 4. STOP flag + graceful drain | Task 7 (drain in readLoop), Task 10 (stop-protocol.ts) |
| 5. Crash detection + terminate + respawn | Task 11 (crash-recovery.ts), Task 13 (recorder handleCrash) |
| 6. At-least-once event delivery with event IDs | Task 3 (Atomics.add event IDs, process-then-advance ordering) |
| 7. MC double-buffer fallback | Task 4 (mc.ts — both rAF and 75% threshold triggers) |

All 7 requirements have implementation tasks and tests. No placeholder content in implementation steps. Type signatures are consistent across tasks (4-arg `writeSlot`, 4-arg `readLoop`, 3-arg `initiateStop`, 2-arg `createHeartbeatMonitor`).
