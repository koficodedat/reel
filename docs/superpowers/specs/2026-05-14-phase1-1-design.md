# Phase 1.1 — Config + Hardened Recorder Design

> **Source of truth**: All architectural decisions, config fields, validation rules, state machine
> transitions, and slab protocol are derived from `docs/DESIGN.md` (v6). Consult that document
> for rationale; this spec documents scope, structure, and implementation decisions for Phase 1.1.

---

## Goal

Extend the Worker lifecycle prototype into a hardened recorder foundation: a full config system
with sensible defaults, a complete state machine, the overflow slab, SSR safety, and timestamp
branded types. This unblocks Phase 1.2 (DOM + event recording) which needs config, state machine
transitions, and slab allocation to be in place before any real events flow.

## Scope

**In scope:**
- Config types, defaults, mode presets, deep-merge resolver, validation
- Full state machine with transition table (7 states including `discarding` and `discarded`)
- `RecorderError` typed error class
- Worker ready timeout
- Full stop sequence hardening (per DESIGN.md §2.4)
- `discard()` as terminal state — Worker terminate + dispatcher deregister only (no storage cleanup — deferred to Phase 1.3)
- Overflow slab — CAS-bounded bump allocator (SAB 2, per DESIGN.md §2.3)
- Timestamp branded types (`Ts`, `At`, `Ms`)
- SSR-safe `NoOpRecorder`
- Wire everything into `recorder.ts`

**Out of scope (deferred):**
- DOM observer, event capturer, CSS recording — Phase 1.2
- Real Worker serializer, binary format, IndexedDB — Phase 1.3
- Storage cleanup in `discard()` (local delete, remote DELETE) — Phase 1.3
- Replay engine, player UI — Phase 1.4
- Remote streaming, OPFS, compaction — Phase 4

---

## Architecture

### File Structure

**New files:**

| File | Responsibility |
|------|----------------|
| `src/config/types.ts` | `SessionRecorderConfig`, `SessionRecorderConfigInput`, `DeepPartial<T>` |
| `src/config/defaults.ts` | `BASE_DEFAULTS` constant + `MODE_PRESETS` override tables |
| `src/config/resolve.ts` | `resolveConfig(input)` — merge base defaults → merge mode preset → merge user input → validate |
| `src/config/validate.ts` | 6 validation rules; each throws `RecorderError('invalid-config')` |
| `src/state-machine.ts` | `VALID_TRANSITIONS` table + `assertTransition()` guard |
| `src/errors.ts` | `RecorderError` class with typed `code` + optional `detail` |
| `src/transport/slab.ts` | `allocSlab`, `freeSlab`, `createSlabViews` |
| `src/types/timestamps.ts` | Branded types `Ts`, `At`, `Ms` + constructors `ts()`, `at()`, `ms()` |
| `src/no-op-recorder.ts` | `NoOpRecorder` — full `Recorder` interface, all methods resolve |

**Modified files:**

| File | Changes |
|------|---------|
| `src/recorder.ts` | Signature changes to `createRecorder(config: SessionRecorderConfigInput = {})`. Call `isSSR()` first — return `NoOpRecorder` immediately if true. Then call `resolveConfig(input)` — config errors throw synchronously at construction time, before any Worker or SAB is created. Wire `assertTransition`, `startPromise`, `stopPromise`, `discardPromise` (all three needed for idempotent concurrent call handling), ready timeout, full stop sequence, `discard()`, `totalEvents` counter (incremented each time `writeEvent` returns `true`, read by `getStats()`) |
| `src/transport/sab.ts` | `writeSlot` — oversized payload path writes to slab, sets `FLAG_IS_SLAB_PTR` |
| `src/worker/worker.ts` | `InitMessage` gains `sab2: SharedArrayBuffer`; create slab views; pass to `readLoop` |
| `src/worker/read-loop.ts` | Gains `slabHeader` + `slabData` params; dereferences slab-backed slots before calling `processSlot` |
| `src/worker/serializer.ts` | No signature change — `processSlot` stays `(buf: Uint8Array) => Promise<unknown>`; slab dereferencing is handled upstream in `readLoop` |
| `src/transport/sab-constants.ts` | No changes — all slot-format constants (`FLAGS_OFFSET`, `PAYLOAD_MAX`, `FLAG_IS_SLAB_PTR`, `FLAG_RETARGETED`) and slab constants already present from prototype; verify values |
| `src/index.ts` | Export: `createRecorder`, `Recorder`, `RecorderState`, `RecorderStats`, `RecorderError`, `RecorderErrorCode`, `SessionRecorderConfigInput`, `SessionRecorderConfig`, `Ts`, `At`, `Ms`, `ts`, `at`, `ms` |

---

## Section 1: Config System

### Types (`src/config/types.ts`)

Two config types: `SessionRecorderConfigInput` is the public-facing type callers pass directly to
`createRecorder(config: SessionRecorderConfigInput)` — every field is optional and all duration
fields are plain `number`, so users can write `{ worker: { heartbeatTimeoutMs: 5000 } }` without
importing `ms()`. No `DeepPartial<>` wrapper is needed because the input type is already fully
optional by design. `SessionRecorderConfig` is the fully-resolved internal type returned by
`resolveConfig()`; internal code works exclusively with it. Branded types (`Ts`, `At`, `Ms`) are
used on **event and result timestamps only** — not on config values — to avoid friction in the
user-facing API.

```typescript
// Arrays replaced wholesale. RegExp, Worker, and functions not recursed into.
export type DeepPartial<T> = T extends Array<any>
  ? T
  : T extends RegExp | Worker | ((...args: any[]) => any)
  ? T
  : T extends object
  ? { [K in keyof T]?: DeepPartial<T[K]> }
  : T;

// Public input type — callers pass this directly to createRecorder(); already fully optional by design.
// Duration fields use plain number; no branded type imports required from callers.
export interface SessionRecorderConfigInput {
  mode?: 'lightweight' | 'standard' | 'full' | 'debug';

  session?: {
    maxDuration?: number | 'unlimited';
    expiresAfter?: number | null;
    expiryGracePeriodMs?: number;
    maxSizeBytes?: number | 'unlimited';
    onMaxSize?: 'stop' | 'drop-oldest-chunks' | 'downgrade-mode' | 'warn-and-continue';
    onMaxSizeAtMinMode?: 'stop' | 'warn-and-continue';
    onQuotaExhausted?: 'prune-aggressive' | 'fallback-remote' | 'stop';
    snapshotFetchTimeoutMs?: number;
    fallbackToHrefOnFetchFailure?: boolean;
  };

  worker?: {
    strategy?: 'inline-blob' | 'external' | 'provided';
    url?: string;
    worker?: Worker;
    factory?: () => Worker;
    heartbeatIntervalMs?: number;
    heartbeatTimeoutMs?: number;
    readyTimeoutMs?: number;
    stopTimeoutMs?: number;
    batchSizeMs?: number;
  };

  canvas?: {
    enabled?: boolean;
    webgl?: boolean;
    targetFPS?: number;
    quality?: 'exact' | 'adaptive';
    mask?: boolean;
    maskSelectors?: string[];
  };

  replay?: {
    animationSync?: 'frame-perfect' | 'approximate';
    approximateDropThreshold?: number;
    defaultSpeed?: number;
    allowScrubbing?: boolean;
    fastForwardCoalesce?: boolean;
  };

  storage?: {
    type?: 'local' | 'remote' | 'both';
    local?: { driver?: 'indexeddb' | 'opfs'; compressionLevel?: 0 | 1 | 2; };
    remote?: {
      endpoint?: string;
      protocol?: 'websocket' | 'http-batch';
      batchIntervalMs?: number;
      retryAttempts?: number;
      retryBackoffMs?: number;
      onRetryExhausted?: 'drop' | 'emit-error' | 'fallback-local';
    };
    checkpointInterval?: { domMs?: number; webglMs?: number; };
  };

  eventQueue?: {
    capacity?: number;
    slotSizeBytes?: number;
    onOverflow?: 'drop-newest' | 'drop-oldest' | 'warn-and-continue';
  };

  mc?: { bufferCount?: number; batchSizeBytes?: number; };

  privacy?: {
    maskInputs?: boolean;
    maskSelectors?: string[];
    blockSelectors?: string[];
    captureClipboardContent?: boolean;
    captureDragContent?: boolean;
    redactUrlParams?: string[];
    redactUrlParamsPattern?: RegExp;
  };

  captureEventsAt?: 'document' | 'window' | 'both';
  logLevel?: 'debug' | 'info' | 'warn' | 'error';
  plugins?: unknown[];
}

// Internal resolved type — every field present, no optionals except strategy-dependent fields.
// resolveConfig() returns this; internal code works exclusively with SessionRecorderConfig.
export interface SessionRecorderConfig {
  mode: 'lightweight' | 'standard' | 'full' | 'debug';
  session: {
    maxDuration: number | 'unlimited';
    expiresAfter: number | null;
    expiryGracePeriodMs: number;
    maxSizeBytes: number | 'unlimited';
    onMaxSize: 'stop' | 'drop-oldest-chunks' | 'downgrade-mode' | 'warn-and-continue';
    onMaxSizeAtMinMode: 'stop' | 'warn-and-continue';
    onQuotaExhausted: 'prune-aggressive' | 'fallback-remote' | 'stop';
    snapshotFetchTimeoutMs: number;
    fallbackToHrefOnFetchFailure: boolean;
  };
  worker: {
    strategy: 'inline-blob' | 'external' | 'provided';
    url?: string;
    worker?: Worker;
    factory?: () => Worker;
    heartbeatIntervalMs: number;
    heartbeatTimeoutMs: number;
    readyTimeoutMs: number;
    stopTimeoutMs: number;
    batchSizeMs: number;
  };
  canvas: { enabled: boolean; webgl: boolean; targetFPS: number; quality: 'exact' | 'adaptive'; mask: boolean; maskSelectors: string[]; };
  replay: { animationSync: 'frame-perfect' | 'approximate'; approximateDropThreshold: number; defaultSpeed: number; allowScrubbing: boolean; fastForwardCoalesce: boolean; };
  storage: {
    type: 'local' | 'remote' | 'both';
    local?: { driver: 'indexeddb' | 'opfs'; compressionLevel: 0 | 1 | 2; };
    remote?: { endpoint: string; protocol: 'websocket' | 'http-batch'; batchIntervalMs: number; retryAttempts: number; retryBackoffMs: number; onRetryExhausted: 'drop' | 'emit-error' | 'fallback-local'; };
    checkpointInterval: { domMs: number; webglMs: number; };
  };
  eventQueue: { capacity: number; slotSizeBytes: number; onOverflow: 'drop-newest' | 'drop-oldest' | 'warn-and-continue'; };
  mc: { bufferCount: number; batchSizeBytes: number; };
  privacy: { maskInputs: boolean; maskSelectors: string[]; blockSelectors: string[]; captureClipboardContent: boolean; captureDragContent: boolean; redactUrlParams: string[]; redactUrlParamsPattern?: RegExp; };
  captureEventsAt: 'document' | 'window' | 'both';
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  plugins: unknown[];
}
```

### Defaults (`src/config/defaults.ts`)

```typescript
export const BASE_DEFAULTS: SessionRecorderConfig = {
  mode: 'standard',
  session: {
    maxDuration: 'unlimited',
    expiresAfter: null,
    expiryGracePeriodMs: 3_600_000,
    maxSizeBytes: 'unlimited',
    onMaxSize: 'stop',
    onMaxSizeAtMinMode: 'stop',
    onQuotaExhausted: 'prune-aggressive',
    snapshotFetchTimeoutMs: 3000,
    fallbackToHrefOnFetchFailure: true,
  },
  worker: {
    strategy: 'inline-blob',
    heartbeatIntervalMs: 1000,
    heartbeatTimeoutMs: 5000,
    readyTimeoutMs: 10_000,
    stopTimeoutMs: 5000,
    batchSizeMs: 1000,
  },
  canvas: {
    enabled: true,
    webgl: false,
    targetFPS: 24,
    quality: 'adaptive',
    mask: false,
    maskSelectors: [],
  },
  replay: {
    animationSync: 'approximate',
    approximateDropThreshold: 2.0,
    defaultSpeed: 1,
    allowScrubbing: true,
    fastForwardCoalesce: true,
  },
  storage: {
    type: 'local',
    local: { driver: 'indexeddb', compressionLevel: 1 },
    checkpointInterval: { domMs: 5000, webglMs: 30_000 },
  },
  eventQueue: {
    capacity: 8192,
    slotSizeBytes: 256,
    onOverflow: 'drop-newest',
  },
  mc: {
    bufferCount: 2,
    batchSizeBytes: 256_000,
  },
  privacy: {
    maskInputs: false,
    maskSelectors: [],
    blockSelectors: [],
    captureClipboardContent: false,
    captureDragContent: false,
    redactUrlParams: ['token', 'api_key', 'apikey', 'session', 'code', 'state', 'signin', 'auth'],
  },
  captureEventsAt: 'both',
  logLevel: 'warn',
  plugins: [],
};

export const MODE_PRESETS: Record<SessionRecorderConfig['mode'], DeepPartial<SessionRecorderConfig>> = {
  lightweight: { canvas: { enabled: false, webgl: false } },
  standard:    { canvas: { enabled: true,  webgl: false } },
  full:        { canvas: { enabled: true,  webgl: true  } },
  debug:       { canvas: { enabled: true,  webgl: true  }, logLevel: 'debug' },
};
```

### Resolver (`src/config/resolve.ts`)

Three-step merge — base defaults → mode preset → user overrides. Deep merge preserves nested
fields the caller didn't specify:

```typescript
export function resolveConfig(input: SessionRecorderConfigInput): SessionRecorderConfig {
  const mode = input.mode ?? BASE_DEFAULTS.mode;
  const preset = MODE_PRESETS[mode];
  const merged = deepMerge(deepMerge(BASE_DEFAULTS, preset), input) as SessionRecorderConfig;
  validateConfig(merged);
  return merged;
}
```

`deepMerge(target, source)` — private recursive helper defined in `resolve.ts` (not an external
library). For each key in `source`: if the source value is `undefined`, skip it (preserve the
target value — callers who pass `{ field: undefined }` get the default, not `undefined`); if both
values are plain objects, recurse; otherwise source value wins. Arrays, RegExp, Worker, and
functions are replaced wholesale, not merged. Does not mutate either argument.

### Validation (`src/config/validate.ts`)

All 6 violations from DESIGN.md §3. Each throws `RecorderError('invalid-config', { field, reason })`:

| Check | Field | Reason |
|-------|-------|--------|
| `heartbeatTimeoutMs < heartbeatIntervalMs * 2` | `worker.heartbeatTimeoutMs` | Would fire before first heartbeat |
| `strategy === 'provided'` without `worker` or `factory` | `worker` | Required field missing |
| `strategy === 'external'` without `url` | `worker.url` | Required field missing |
| `storage.type === 'remote'` without `storage.remote.endpoint` | `storage.remote.endpoint` | Required field missing |
| `eventQueue.slotSizeBytes < 32` | `eventQueue.slotSizeBytes` | Must hold 8-byte header + payload |
| `eventQueue.capacity` not a power of 2 | `eventQueue.capacity` | Required for ring-buffer wraparound: `(tail + 1) % capacity` |

**Note on `slotSizeBytes` for Phase 1.1:** `eventQueue.slotSizeBytes` is validated but not wired into
the SAB machinery in this phase — `writeSlot`, `readLoop`, and `createSABViews` continue to use the
compile-time `SLOT_SIZE` constant (256). The validation rule prevents obviously invalid values.
Phase 1.2 will wire the config field into all SAB dimensions when dynamic slot sizing is needed.

---

## Section 2: State Machine

### States and Transitions (`src/state-machine.ts`)

```typescript
export type RecorderState =
  | 'idle' | 'starting' | 'recording'
  | 'stopping' | 'stopped'
  | 'discarding' | 'discarded';

export const VALID_TRANSITIONS: Record<RecorderState, RecorderState[]> = {
  idle:       ['starting'],
  starting:   ['recording', 'stopped'],  // stopped on ready-timeout
  recording:  ['stopping', 'discarding'],
  stopping:   ['stopped'],
  stopped:    [],
  discarding: ['discarded'],
  discarded:  [],
};

export function assertTransition(from: RecorderState, to: RecorderState): void {
  if (!VALID_TRANSITIONS[from].includes(to)) {
    throw new RecorderError('invalid-transition', { from, to });
  }
}
```

### RecorderError (`src/errors.ts`)

```typescript
export type RecorderErrorCode =
  | 'invalid-config'
  | 'invalid-transition'
  | 'invalid-state'
  | 'worker-init-timeout'
  | 'worker-stop-timeout'
  | 'worker-crash'
  | 'recorder-terminated';

export class RecorderError extends Error {
  constructor(
    public readonly code: RecorderErrorCode,
    public readonly detail?: Record<string, unknown>,
  ) {
    super(`RecorderError: ${code}`);
    this.name = 'RecorderError';
  }
}
```

### Behavioral Rules

**`start()`**
- State must be `idle`; throws `RecorderError('recorder-terminated')` if `stopped` or `discarded`.
  Implementation checks terminal states BEFORE calling `assertTransition` to produce the
  specific `recorder-terminated` code rather than the generic `invalid-transition`.
- Concurrent calls while `starting`: return same in-flight promise. Requires a `let startPromise:
  Promise<void> | null = null` closure variable (parallel to `stopPromise`) — set when
  `state === 'starting'`, cleared when start resolves or rejects.
- Spawns Worker, starts `readyTimeoutMs` timer
- On ready timeout: `worker.terminate()`, transition `starting → stopped`, reject with
  `RecorderError('worker-init-timeout', { recoverable: false })`
- On `ready` message: send `init`, start heartbeat monitor, transition `starting → recording`

**`stop()`**
- If `starting`: throws `RecorderError('invalid-transition', { from: 'starting', to: 'stopping' })` — callers must `await start()` before calling `stop()`
- If `stopping`: return the same in-flight promise (concurrent calls share one drain)
- If `stopped`: return a new `Promise.resolve()` (stop already completed; no in-flight promise exists)
- **State transitions to `stopping` immediately** (before any async work) so concurrent callers see the `stopping` state and return `stopPromise`
- Sets `dispatcher.active = false`
- Stops heartbeat monitor (`heartbeatMonitor?.stop()`) before drain — prevents `handleCrash` firing during the stop window
- **SAB transport**: `Atomics.store(header, STOP, 1)` + `Atomics.notify(header, TAIL, 1)`; await `worker-stopped` message within `stopTimeoutMs`
  - On timeout: `worker.terminate()`, unregister dispatcher, emit `on('stop')`, transition `stopping → stopped`, resolve (stop always resolves — timeout fires an error event via `on('error', ...)` but does not reject the promise)
  - On clean stop: unregister dispatcher, emit `on('stop')`, transition `stopping → stopped`, resolve
- **MC transport**: no SAB header — `worker.terminate()` immediately, unregister dispatcher, emit `on('stop')`, transition `stopping → stopped`, resolve
- Transition path: `recording → stopping → stopped`

**`discard()`**
- Only valid from `recording`; all other states throw `RecorderError('invalid-transition', { from, to })`:
  - `idle`, `starting` — not yet recording
  - `stopping`, `stopped` — already on the stop path, not the discard path
- If `discarding`: return same in-flight promise. If `discarded`: return fresh `Promise.resolve()` (terminal — no in-flight promise exists)
- **State transitions to `discarding` immediately** (synchronously, before terminate) so any concurrent caller sees `discarding` and returns the in-flight promise
- Stops heartbeat monitor (`heartbeatMonitor?.stop()`) before terminating
- Sets `dispatcher.active = false`
- `worker.terminate()` immediately (no drain)
- Unregisters dispatcher from `globalDispatchers`
- Emits `on('discarded')`
- Transition `recording → discarding → discarded`
- Storage cleanup (delete local chunks) deferred to Phase 1.3

**`addMetadata()`**
- Valid in `idle` or `recording` only; throws `RecorderError('invalid-state')` otherwise

---

## Section 3: Overflow Slab

### Layout (`src/transport/sab-constants.ts` — existing constants, verify values)

```typescript
export const SLAB_WRITE_PTR = 0;
export const SLAB_READ_PTR  = 1;
export const SLAB_HEADER_BYTE_SIZE = 64;
export const SLAB_CAPACITY = 2 * 1024 * 1024;  // 2MB data region
```

SAB 2 total size: `SLAB_HEADER_BYTE_SIZE + SLAB_CAPACITY` bytes.

### Slot format reference (`src/transport/sab-constants.ts` — no changes needed)

All slot-format constants already exist in the prototype — no additions required:

```typescript
export const EVENT_TYPE_OFFSET = 0;   // u8  — event type
export const FLAGS_OFFSET      = 1;   // u8  — flag bits
export const PAYLOAD_LEN_OFFSET = 2;  // u16 LE — payload byte count
export const EVENT_ID_OFFSET   = 4;   // u32 LE — monotonic event ID (filled by writeSlot)
export const PAYLOAD_OFFSET    = 8;   // start of 248-byte payload area
export const PAYLOAD_MAX       = 248; // SLOT_SIZE - PAYLOAD_OFFSET

export const FLAG_IS_SLAB_PTR = 0x01; // payload is a slab pointer, not inline bytes
export const FLAG_RETARGETED  = 0x02; // (existing; not used by Phase 1.1)
```

Full 256-byte slot layout: `[event_type(1), flags(1), payload_len(2), event_id(4), payload(248)]`.

`PAYLOAD_MAX = 248` is the threshold at which `writeSlot` spills to the slab. The condition
is checked against the **decoded payload length** read from `data[PAYLOAD_LEN_OFFSET]`, not
`data.byteLength` — `data` is always `SLOT_SIZE = 256` bytes (pre-formatted by `encodeEvent`).

### API (`src/transport/slab.ts`)

```typescript
export interface SlabViews {
  slabHeader: Int32Array;
  slabData: Uint8Array;
}

export function createSlabViews(sab: SharedArrayBuffer): SlabViews {
  return {
    slabHeader: new Int32Array(sab, 0, SLAB_HEADER_BYTE_SIZE / 4),
    slabData:   new Uint8Array(sab, SLAB_HEADER_BYTE_SIZE, SLAB_CAPACITY),
  };
}

// Main thread — returns byte offset into slabData, or null if full or wrap-around.
export function allocSlab(slabHeader: Int32Array, size: number): number | null {
  while (true) {
    const writePtr = Atomics.load(slabHeader, SLAB_WRITE_PTR);
    const readPtr  = Atomics.load(slabHeader, SLAB_READ_PTR);
    if (writePtr - readPtr + size > SLAB_CAPACITY) return null;
    const offset = writePtr % SLAB_CAPACITY;
    // Guard: reject allocs that would cross the end of the circular buffer.
    // The tail bytes are wasted until writePtr laps around. Safe over rejection.
    if (offset + size > SLAB_CAPACITY) return null;
    if (
      Atomics.compareExchange(slabHeader, SLAB_WRITE_PTR, writePtr, writePtr + size) === writePtr
    ) {
      return offset;
    }
  }
}

// Worker — advance read pointer after consuming a slab-backed slot.
export function freeSlab(slabHeader: Int32Array, size: number): void {
  Atomics.add(slabHeader, SLAB_READ_PTR, size);
}
```

### SAB 2 Creation and Transfer

`recorder.ts` creates SAB 2 alongside SAB 1 during `start()`:

```typescript
const sab2 = new SharedArrayBuffer(SLAB_HEADER_BYTE_SIZE + SLAB_CAPACITY);
const { slabHeader, slabData } = createSlabViews(sab2);
```

The `init` message sent to the Worker gains a `sab2` field. Update `InitMessage` in `worker.ts`. This applies to **both** the initial `start()` send and the crash-recovery re-init in `handleCrash` — the respawned Worker receives the same SAB 2 reference (the slab is preserved across respawns):

```typescript
interface InitMessage {
  type: 'init';
  sab: SharedArrayBuffer;   // SAB 1 — ring buffer
  sab2: SharedArrayBuffer;  // SAB 2 — overflow slab
  capacity: number;
}
```

`recorder.ts` sends `sab2` in the message body — no transfer list. `SharedArrayBuffer` is not
`Transferable`; it is shared automatically by the structured-clone algorithm. Adding SABs to the
transfer list throws a `DataCloneError` in modern browsers:

```typescript
worker.postMessage({ type: 'init', sab, sab2, capacity }); // no transfer list
```

`worker.ts` creates slab views from `sab2` and passes `slabHeader` + `slabData` to `readLoop`
so `readLoop` can dereference slab-backed slots before calling `processSlot`.

### Integration with `writeSlot` and `processSlot`

`writeSlot` in `sab.ts` gains two new parameters — `slabHeader` and `slabData` — needed for
oversized payloads. Updated signature:

```typescript
export function writeSlot(
  header: Int32Array,
  slots: Uint8Array,
  data: Uint8Array,
  capacity: number,       // kept — needed for (tail + 1) % capacity ring-buffer wraparound
  slabHeader: Int32Array,
  slabData: Uint8Array,
  onOverflow: SessionRecorderConfig['eventQueue']['onOverflow'],
): boolean
```

The `data` argument is a pre-formatted `SLOT_SIZE`-byte buffer produced by `encodeEvent` —
it already contains `event_type`, `flags`, `payload_len` (u16 LE at bytes 2-3), `event_id`
(zeroed; filled by `writeSlot` via `Atomics.add`), and payload bytes starting at byte 8.

Overflow check: read `payloadLen = data[PAYLOAD_LEN_OFFSET] | (data[PAYLOAD_LEN_OFFSET + 1] << 8)`.
If `payloadLen > PAYLOAD_MAX` (248), the payload doesn't fit inline — spill to slab:

1. Call `allocSlab(slabHeader, payloadLen)`. On `null`, apply `onOverflow` policy, return `false`.
   **Phase 1.1 `onOverflow` policy behavior:** All three values (`drop-newest`, `drop-oldest`,
   `warn-and-continue`) act identically — return `false` and drop the event. The distinction
   between policies is implemented in Phase 1.2 when `drop-oldest` eviction and `warn-and-continue`
   logging are wired to the dispatcher and log layer.
2. Copy payload bytes: `slabData.set(data.subarray(PAYLOAD_OFFSET, PAYLOAD_OFFSET + payloadLen), slabOffset)`.
3. Write the slab-backed slot into the ring buffer:
   - `slots[slotOffset + EVENT_TYPE_OFFSET]` = `data[EVENT_TYPE_OFFSET]` (unchanged)
   - `slots[slotOffset + FLAGS_OFFSET]` = `data[FLAGS_OFFSET] | FLAG_IS_SLAB_PTR`
   - `PAYLOAD_LEN_OFFSET` u16: set to 8 (the pointer occupies 8 bytes of payload area)
   - `EVENT_ID_OFFSET` u32: assigned by `Atomics.add(header, LAST_EVENT_ID, 1)`
   - Payload bytes 0–3 (slot bytes 8–11): `slabOffset` as u32 LE via `DataView`
   - Payload bytes 4–7 (slot bytes 12–15): `payloadLen` as u32 LE via `DataView`

Using two separate u32 fields handles the full 2MB offset range (max ~2,097,151 — requires
21 bits, exceeds what a 16-bit field can hold).

`readLoop` in `read-loop.ts` gains two new parameters and handles slab dereferencing before
calling `processSlot`:

```typescript
export async function readLoop(
  header: Int32Array,
  slots: Uint8Array,
  capacity: number,
  processSlot: SlotProcessor,
  slabHeader: Int32Array,   // new
  slabData: Uint8Array,     // new
): Promise<void>
```

After copying a slot into `processingBuffer`, `readLoop` checks `FLAG_IS_SLAB_PTR`
(byte at `FLAGS_OFFSET` = index 1). If set: read offset (bytes 8–11, u32 LE) and size
(bytes 12–15, u32 LE) via `DataView` on `processingBuffer`, then:

```typescript
const payload = slabData.slice(offset, offset + size); // owned copy — not subarray/view
freeSlab(slabHeader, size);
await processSlot(payload);
```

**Must use `.slice()`, not `.subarray()`**: `.subarray()` returns a view backed by the shared
slab memory. After `freeSlab`, the main thread may allocate a new event at the same offset
before `processSlot` finishes awaiting, silently corrupting the in-flight payload. `.slice()`
allocates a new `Uint8Array` and copies the bytes before the slab pointer is released.

If `FLAG_IS_SLAB_PTR` is not set, pass `processingBuffer` directly as before. `processSlot`
always receives owned payload bytes and its signature `(buf: Uint8Array) => Promise<unknown>`
is unchanged.

The same `FLAG_IS_SLAB_PTR` dereferencing logic applies inside `drainRemainingSlots` — it
receives the same `slabHeader` and `slabData` parameters and performs identical checks on every
slot it drains after the stop flag is set.

---

## Section 4: Timestamp Branded Types

### Types (`src/types/timestamps.ts`)

```typescript
declare const __ts: unique symbol;
declare const __at: unique symbol;
declare const __ms: unique symbol;

export type Ts = number & { readonly [__ts]: true };   // performance.now() ms, session-relative
export type At = number & { readonly [__at]: true };   // Date.now() ms, unix wall-clock
export type Ms = number & { readonly [__ms]: true };   // duration ms, clock-independent

export const ts = (n: number): Ts => n as Ts;
export const at = (n: number): At => n as At;
export const ms = (n: number): Ms => n as Ms;
```

Config fields use plain `number` (see Section 1). Branded types apply to **event and result
timestamps** in recorder output types — e.g. `startAt: At` (session wall-clock start),
`startTs: Ts` (performance.now() at start), `durationMs: Ms` (stop result). Internal code
constructs via `ts(performance.now())`, `at(Date.now())`, `ms(value)` — raw number assignment
to a branded field is a compile-time error. Callers never import `ts`/`at`/`ms`.

---

## Section 5: SSR-Safe NoOpRecorder

### Expanded `Recorder` Interface (`src/recorder.ts`)

Phase 1.1 expands the prototype's minimal `Recorder` interface. The updated interface in
`recorder.ts` must be:

```typescript
export interface Recorder {
  start(): Promise<void>;
  stop(): Promise<void>;
  discard(): Promise<void>;
  getState(): RecorderState;
  writeEvent(data: Uint8Array): boolean;
  addMetadata(key: string, value: unknown): this;
  on(event: string, handler: (...args: unknown[]) => void): this;
  off(event: string, handler: (...args: unknown[]) => void): this;
  getStats(): RecorderStats;
}

// Stub for Phase 1.1 — fleshed out in Phase 1.3 when storage is real
export interface RecorderStats {
  state: RecorderState;
  totalEvents: number;
}
```

`start()` and `stop()` remain `Promise<void>` in Phase 1.1. Session `id` and `totalBytes` require
storage (Phase 1.3) before they can be returned meaningfully. Return types will be updated then.

### Detection (`src/no-op-recorder.ts`)

```typescript
export function isSSR(): boolean {
  return typeof window === 'undefined';
}
```

Called at the top of `createRecorder()`. Returns `NoOpRecorder` immediately if true — no Worker,
no SAB, no DOM access.

### NoOpRecorder

Implements the full `Recorder` interface above. All methods resolve or return without throwing:

- `start()` → resolves (`void`)
- `stop()` → resolves (`void`)
- `discard()` → resolves (`void`)
- `getState()` → returns `'idle'`
- `getStats()` → returns `{ state: 'idle', totalEvents: 0 }`
- `on()`, `off()` → no-op, return `this`
- `addMetadata()` → no-op, returns `this`
- `writeEvent()` → returns `false`

---

## Section 6: Testing Strategy

### Tier 1 — Vitest (forks pool)

**`test/config.test.ts`**
- `resolveConfig({})` returns all base defaults
- `resolveConfig({ mode: 'lightweight' })` disables canvas
- User override wins over preset: `resolveConfig({ mode: 'standard', canvas: { enabled: false } })` → canvas disabled
- Deep merge preserves unspecified nested fields
- `deepMerge` skips `undefined` source values: `resolveConfig({ worker: { heartbeatTimeoutMs: undefined } })` returns config with default `heartbeatTimeoutMs` (not `undefined`)
- All 6 validation rules throw `RecorderError('invalid-config')` with correct `field` in `detail`

**`test/state-machine.test.ts`**
- Every entry in `VALID_TRANSITIONS` succeeds via `assertTransition`
- Every transition NOT in the table throws `RecorderError('invalid-transition', { from, to })`
- Terminal states (`stopped`, `discarded`) have empty transition arrays

**`test/slab.test.ts`**
- `allocSlab` returns correct byte offset for sequential allocs
- Capacity check: `allocSlab` returns `null` when full
- `freeSlab` advances `SLAB_READ_PTR` by correct amount
- Space is reusable after `freeSlab` (write - read < capacity again)
- Wrap-around guard: `allocSlab` returns `null` when `offset + size > SLAB_CAPACITY` even if total headroom is sufficient
- `FLAG_IS_SLAB_PTR` round-trip: `writeSlot` with oversized payload → `readLoop` dereferences slab pointer and delivers plain payload bytes to `processSlot`

**`test/recorder-hardened.test.ts`**
- Ready timeout: Worker that never posts `ready` → `start()` rejects with `worker-init-timeout` within `readyTimeoutMs`; `worker.terminate()` called
- `stop()` idempotency: concurrent calls return same promise
- `start()` idempotency: concurrent calls while `starting` return same promise
- `stop()` during `starting` throws `invalid-transition`
- `discard()` from `stopping` throws `invalid-transition`
- `discard()` in `recording`: Worker terminated immediately; dispatcher unregistered; `on('discarded')` fires
- `addMetadata()` throws `invalid-state` after `stop()`
- `start()` after `stopped` throws `recorder-terminated`

**`test/timestamps.test.ts`**
- `ts(100)` produces a value equal to `100` at runtime
- TypeScript compile-time errors verified via Vitest's built-in `expectTypeOf` for wrong-brand assignments

**`test/no-op-recorder.test.ts`**
- All `NoOpRecorder` methods resolve without throwing
- `writeEvent()` returns `false`
- `on()` / `off()` are callable without error

### Tier 2 — Playwright (real Chromium)

**`test/tier2/config-integration.spec.ts`**
- `createRecorder({ mode: 'standard' })` → `start()` → heartbeat flows → `stop()` completes within `stopTimeoutMs`
- Invalid config (`heartbeatTimeoutMs` too low) throws synchronously before Worker spawns

**`test/tier2/ready-timeout.spec.ts`**
- Worker that never posts `ready` (using `provided` strategy with a factory returning a Worker
  that stays silent) causes `start()` to reject with `worker-init-timeout` within `readyTimeoutMs`

### Existing tests stay green
All 32 prototype Tier 1 and 6 Tier 2 tests pass. Exception: any prototype test that calls
`writeSlot` directly must be updated to the new 7-parameter signature
`(header, slots, data, capacity, slabHeader, slabData, onOverflow)` — `capacity` is kept in
its original 4th position; `slabHeader`, `slabData`, and `onOverflow` are appended as three
new trailing parameters. Similarly, every call site in `recorder.ts` (the `writeEvent` method)
must pass `slabHeader`, `slabData`, and `config.eventQueue.onOverflow` as the three new
trailing arguments after `capacity`.

---

## Section 7: Exit Criteria

- `createRecorder({ mode: 'lightweight' })` resolves config with canvas disabled
- `createRecorder({ mode: 'standard', worker: { heartbeatTimeoutMs: 3000 } })` — user override wins (plain number, no ms() required; 3000 satisfies the `≥ heartbeatIntervalMs * 2` rule with default interval of 1000ms)
- All 6 validation violations throw `RecorderError('invalid-config')` with correct `field`
- Every invalid state machine transition throws `RecorderError('invalid-transition')` with `from`/`to`
- `start()` after `stopped` throws `RecorderError('recorder-terminated')`
- `stop()` concurrent calls return same promise; `discard()` same
- Ready timeout fires `worker.terminate()` and rejects `start()` within `readyTimeoutMs`
- Oversized payload writes to slab; `FLAG_IS_SLAB_PTR` set; Worker reads from slab correctly
- `allocSlab` returns `null` when full; space reusable after `freeSlab`
- `createRecorder()` in Node.js context returns `NoOpRecorder`; all methods resolve
- All 32 + 6 prototype tests still pass

---

## Known Follow-ups (not blocking Phase 1.1)

These are the four important issues (I1–I4) carried forward from the prototype final review:

- **I1** — Final `flushTick()` before `worker.terminate()` on MC stop path
- **I2** — `initiateStop` onmessage swap could clobber MC's `buffer-returned` handler
- **I3** — `HEARTBEAT_TS` not zeroed after respawn
- **I4** — No Tier 2 test for inline-blob heartbeat behavior

These are addressed in Phase 1.1 implementation only if they surface as test failures.
Otherwise they carry forward to Phase 1.2.
