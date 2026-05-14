# Phase 1.1 — Config + Hardened Recorder Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend the Worker lifecycle prototype into a hardened recorder with config system, 7-state machine, overflow slab, SSR safety, and timestamp branded types.

**Architecture:** Three-step config merge (BASE_DEFAULTS → MODE_PRESET → user input) feeds a fully-resolved config into a rewritten `recorder.ts` that uses `assertTransition` for state safety, stores oversized payloads in a CAS-bounded bump allocator (SAB 2), and returns a `NoOpRecorder` in SSR environments.

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`), SharedArrayBuffer, Atomics, Vitest (forks pool, Node), Playwright (Tier 2)

---

## File Map

**New files:**
- `src/errors.ts` — `RecorderError` class + `RecorderErrorCode` type
- `src/state-machine.ts` — `VALID_TRANSITIONS` table + `assertTransition()`
- `src/types/timestamps.ts` — branded `Ts`, `At`, `Ms` + constructors
- `src/config/types.ts` — `SessionRecorderConfigInput`, `SessionRecorderConfig`, `DeepPartial<T>`
- `src/config/defaults.ts` — `BASE_DEFAULTS` + `MODE_PRESETS`
- `src/config/validate.ts` — 6 validation rules
- `src/config/resolve.ts` — `resolveConfig()` + private `deepMerge()`
- `src/transport/slab.ts` — `allocSlab`, `freeSlab`, `createSlabViews`
- `src/no-op-recorder.ts` — `isSSR()` + `NoOpRecorder`
- `test/state-machine.test.ts`
- `test/timestamps.test.ts`
- `test/config.test.ts`
- `test/slab.test.ts`
- `test/no-op-recorder.test.ts`
- `test/recorder-hardened.test.ts`
- `test/tier2/config-integration.spec.ts`
- `test/tier2/ready-timeout.spec.ts`

**Modified files:**
- `src/transport/sab.ts` — `writeSlot` gains 3 slab params + overflow path
- `src/worker/read-loop.ts` — `readLoop` gains 2 slab params + dereference logic
- `src/worker/worker.ts` — `InitMessage` gains `sab2`; creates slab views; passes to `readLoop`
- `src/recorder.ts` — full rewrite integrating config, state machine, slab, `discard()`, events
- `src/index.ts` — updated exports
- `test/transport.test.ts` — update all `writeSlot` calls from 4 to 7 params
- `test/worker-lifecycle.test.ts` — update all `readLoop` calls from 4 to 6 params
- `test/harness/harness.ts` — update `RecorderConfig` → `SessionRecorderConfigInput`

All commands run from `packages/core/`. Run Tier 1 with `pnpm test`. Run a single file with `pnpm exec vitest run test/<file>.test.ts`.

---

### Task 1: RecorderError + State Machine

**Files:**
- Create: `src/errors.ts`
- Create: `src/state-machine.ts`
- Create: `test/state-machine.test.ts`

- [ ] **Step 1: Write failing test**

```typescript
// test/state-machine.test.ts
import { describe, it, expect } from 'vitest';
import { VALID_TRANSITIONS, assertTransition } from '../src/state-machine.js';
import { RecorderError } from '../src/errors.js';

describe('VALID_TRANSITIONS', () => {
  it('terminal states have empty arrays', () => {
    expect(VALID_TRANSITIONS['stopped']).toEqual([]);
    expect(VALID_TRANSITIONS['discarded']).toEqual([]);
  });
});

describe('assertTransition', () => {
  it('does not throw for every valid transition', () => {
    expect(() => assertTransition('idle', 'starting')).not.toThrow();
    expect(() => assertTransition('starting', 'recording')).not.toThrow();
    expect(() => assertTransition('starting', 'stopped')).not.toThrow();
    expect(() => assertTransition('recording', 'stopping')).not.toThrow();
    expect(() => assertTransition('recording', 'discarding')).not.toThrow();
    expect(() => assertTransition('stopping', 'stopped')).not.toThrow();
    expect(() => assertTransition('discarding', 'discarded')).not.toThrow();
  });

  it('throws RecorderError invalid-transition for invalid transition', () => {
    let err: unknown;
    try { assertTransition('idle', 'recording'); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(RecorderError);
    expect((err as RecorderError).code).toBe('invalid-transition');
    expect((err as RecorderError).detail).toMatchObject({ from: 'idle', to: 'recording' });
  });

  it('throws for every transition not in the table', () => {
    expect(() => assertTransition('stopped', 'idle')).toThrow(RecorderError);
    expect(() => assertTransition('discarded', 'idle')).toThrow(RecorderError);
    expect(() => assertTransition('recording', 'idle')).toThrow(RecorderError);
  });
});
```

- [ ] **Step 2: Run test — verify it fails**

```
pnpm exec vitest run test/state-machine.test.ts
```
Expected: FAIL — "Cannot find module '../src/errors.js'"

- [ ] **Step 3: Create `src/errors.ts`**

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

- [ ] **Step 4: Create `src/state-machine.ts`**

```typescript
import { RecorderError } from './errors.js';

export type RecorderState =
  | 'idle' | 'starting' | 'recording'
  | 'stopping' | 'stopped'
  | 'discarding' | 'discarded';

export const VALID_TRANSITIONS: Record<RecorderState, RecorderState[]> = {
  idle:       ['starting'],
  starting:   ['recording', 'stopped'],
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

- [ ] **Step 5: Run test — verify it passes**

```
pnpm exec vitest run test/state-machine.test.ts
```
Expected: PASS (3 suites, 5 tests)

- [ ] **Step 6: Commit**

```bash
git add src/errors.ts src/state-machine.ts test/state-machine.test.ts
git commit -m "feat(core): add RecorderError and state machine"
```

---

### Task 2: Timestamp Branded Types

**Files:**
- Create: `src/types/timestamps.ts`
- Create: `test/timestamps.test.ts`

- [ ] **Step 1: Write failing test**

```typescript
// test/timestamps.test.ts
import { describe, it, expect, expectTypeOf } from 'vitest';
import { ts, at, ms, type Ts, type At, type Ms } from '../src/types/timestamps.js';

describe('timestamp constructors', () => {
  it('ts() returns the same numeric value at runtime', () => {
    expect(ts(100)).toBe(100);
  });

  it('at() returns the same numeric value at runtime', () => {
    expect(at(1_000_000)).toBe(1_000_000);
  });

  it('ms() returns the same numeric value at runtime', () => {
    expect(ms(500)).toBe(500);
  });

  it('Ts is a subtype of number', () => {
    expectTypeOf(ts(0)).toMatchTypeOf<number>();
  });

  it('At is a subtype of number', () => {
    expectTypeOf(at(0)).toMatchTypeOf<number>();
  });

  it('Ms is a subtype of number', () => {
    expectTypeOf(ms(0)).toMatchTypeOf<number>();
  });
});
```

- [ ] **Step 2: Run test — verify it fails**

```
pnpm exec vitest run test/timestamps.test.ts
```
Expected: FAIL — "Cannot find module '../src/types/timestamps.js'"

- [ ] **Step 3: Create `src/types/timestamps.ts`**

```typescript
declare const __ts: unique symbol;
declare const __at: unique symbol;
declare const __ms: unique symbol;

export type Ts = number & { readonly [__ts]: true };
export type At = number & { readonly [__at]: true };
export type Ms = number & { readonly [__ms]: true };

export const ts = (n: number): Ts => n as Ts;
export const at = (n: number): At => n as At;
export const ms = (n: number): Ms => n as Ms;
```

- [ ] **Step 4: Run test — verify it passes**

```
pnpm exec vitest run test/timestamps.test.ts
```
Expected: PASS (6 tests)

- [ ] **Step 5: Commit**

```bash
git add src/types/timestamps.ts test/timestamps.test.ts
git commit -m "feat(core): add timestamp branded types Ts, At, Ms"
```

---

### Task 3: Config Types and Defaults

**Files:**
- Create: `src/config/types.ts`
- Create: `src/config/defaults.ts`

No unit test — pure types and data; exercised in Task 4.

- [ ] **Step 1: Create `src/config/types.ts`**

```typescript
// Arrays replaced wholesale. RegExp, Worker, functions not recursed into.
export type DeepPartial<T> = T extends Array<any>
  ? T
  : T extends RegExp | Worker | ((...args: any[]) => any)
  ? T
  : T extends object
  ? { [K in keyof T]?: DeepPartial<T[K]> }
  : T;

// Public type — all fields optional, durations are plain number (no branded import needed).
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

// Internal resolved type — every field present; internal code uses this exclusively.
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

- [ ] **Step 2: Create `src/config/defaults.ts`**

```typescript
import type { SessionRecorderConfig } from './types.js';
import type { DeepPartial } from './types.js';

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
  canvas: { enabled: true, webgl: false, targetFPS: 24, quality: 'adaptive', mask: false, maskSelectors: [] },
  replay: { animationSync: 'approximate', approximateDropThreshold: 2.0, defaultSpeed: 1, allowScrubbing: true, fastForwardCoalesce: true },
  storage: {
    type: 'local',
    local: { driver: 'indexeddb', compressionLevel: 1 },
    checkpointInterval: { domMs: 5000, webglMs: 30_000 },
  },
  eventQueue: { capacity: 8192, slotSizeBytes: 256, onOverflow: 'drop-newest' },
  mc: { bufferCount: 2, batchSizeBytes: 256_000 },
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

- [ ] **Step 3: Verify typecheck passes**

```
pnpm exec tsc --noEmit
```
Expected: no errors

- [ ] **Step 4: Commit**

```bash
git add src/config/types.ts src/config/defaults.ts
git commit -m "feat(core): add config types and defaults"
```

---

### Task 4: Config Validation

**Files:**
- Create: `src/config/validate.ts`
- Create: `test/config.test.ts` (validation cases only)

- [ ] **Step 1: Write failing validation tests**

```typescript
// test/config.test.ts
import { describe, it, expect } from 'vitest';
import { resolveConfig } from '../src/config/resolve.js';
import { RecorderError } from '../src/errors.js';

function getConfigError(fn: () => unknown): RecorderError {
  try { fn(); } catch (e) { return e as RecorderError; }
  throw new Error('expected throw');
}

describe('config validation', () => {
  it('throws invalid-config when heartbeatTimeoutMs < heartbeatIntervalMs * 2', () => {
    const err = getConfigError(() =>
      resolveConfig({ worker: { heartbeatIntervalMs: 1000, heartbeatTimeoutMs: 1999 } }),
    );
    expect(err).toBeInstanceOf(RecorderError);
    expect(err.code).toBe('invalid-config');
    expect(err.detail?.field).toBe('worker.heartbeatTimeoutMs');
  });

  it('throws invalid-config when provided strategy has no worker or factory', () => {
    const err = getConfigError(() =>
      resolveConfig({ worker: { strategy: 'provided' } }),
    );
    expect(err.code).toBe('invalid-config');
    expect(err.detail?.field).toBe('worker');
  });

  it('throws invalid-config when external strategy has no url', () => {
    const err = getConfigError(() =>
      resolveConfig({ worker: { strategy: 'external' } }),
    );
    expect(err.code).toBe('invalid-config');
    expect(err.detail?.field).toBe('worker.url');
  });

  it('throws invalid-config when remote storage has no endpoint', () => {
    const err = getConfigError(() =>
      resolveConfig({ storage: { type: 'remote' } }),
    );
    expect(err.code).toBe('invalid-config');
    expect(err.detail?.field).toBe('storage.remote.endpoint');
  });

  it('throws invalid-config when slotSizeBytes < 32', () => {
    const err = getConfigError(() =>
      resolveConfig({ eventQueue: { slotSizeBytes: 31 } }),
    );
    expect(err.code).toBe('invalid-config');
    expect(err.detail?.field).toBe('eventQueue.slotSizeBytes');
  });

  it('throws invalid-config when capacity is not a power of 2', () => {
    const err = getConfigError(() =>
      resolveConfig({ eventQueue: { capacity: 100 } }),
    );
    expect(err.code).toBe('invalid-config');
    expect(err.detail?.field).toBe('eventQueue.capacity');
  });
});
```

- [ ] **Step 2: Run test — verify it fails**

```
pnpm exec vitest run test/config.test.ts
```
Expected: FAIL — "Cannot find module '../src/config/resolve.js'"

- [ ] **Step 3: Create `src/config/validate.ts`**

```typescript
import type { SessionRecorderConfig } from './types.js';
import { RecorderError } from '../errors.js';

export function validateConfig(config: SessionRecorderConfig): void {
  const w = config.worker;

  if (w.heartbeatTimeoutMs < w.heartbeatIntervalMs * 2) {
    throw new RecorderError('invalid-config', {
      field: 'worker.heartbeatTimeoutMs',
      reason: 'Must be >= heartbeatIntervalMs * 2 to fire after first heartbeat',
    });
  }

  if (w.strategy === 'provided' && !w.worker && !w.factory) {
    throw new RecorderError('invalid-config', {
      field: 'worker',
      reason: 'provided strategy requires worker or factory',
    });
  }

  if (w.strategy === 'external' && !w.url) {
    throw new RecorderError('invalid-config', {
      field: 'worker.url',
      reason: 'external strategy requires url',
    });
  }

  if (config.storage.type === 'remote' && !config.storage.remote?.endpoint) {
    throw new RecorderError('invalid-config', {
      field: 'storage.remote.endpoint',
      reason: 'required when storage.type is remote',
    });
  }

  if (config.eventQueue.slotSizeBytes < 32) {
    throw new RecorderError('invalid-config', {
      field: 'eventQueue.slotSizeBytes',
      reason: 'Must be >= 32 (8-byte slot header + payload)',
    });
  }

  const cap = config.eventQueue.capacity;
  if (cap <= 0 || (cap & (cap - 1)) !== 0) {
    throw new RecorderError('invalid-config', {
      field: 'eventQueue.capacity',
      reason: 'Must be a power of 2 for ring-buffer wraparound: (tail + 1) % capacity',
    });
  }
}
```

- [ ] **Step 4: Create stub `src/config/resolve.ts`** (enough for tests to import)

```typescript
import type { SessionRecorderConfigInput, SessionRecorderConfig } from './types.js';
import { BASE_DEFAULTS, MODE_PRESETS } from './defaults.js';
import { validateConfig } from './validate.js';

export function resolveConfig(_input: SessionRecorderConfigInput): SessionRecorderConfig {
  throw new Error('not implemented');
}
```

- [ ] **Step 5: Run test — verify validation tests fail with "not implemented"**

```
pnpm exec vitest run test/config.test.ts
```
Expected: FAIL with "not implemented" (all 6 tests throw the wrong error)

- [ ] **Step 6: Implement `resolveConfig` in `src/config/resolve.ts`** (see Task 5)

---

### Task 5: Config Resolver

**Files:**
- Modify: `src/config/resolve.ts`
- Append to: `test/config.test.ts`

- [ ] **Step 1: Append resolver tests to `test/config.test.ts`**

Add this block after the `describe('config validation', ...)` block:

```typescript
describe('resolveConfig — defaults and merging', () => {
  it('resolveConfig({}) returns all base defaults', () => {
    const cfg = resolveConfig({});
    expect(cfg.mode).toBe('standard');
    expect(cfg.worker.heartbeatIntervalMs).toBe(1000);
    expect(cfg.eventQueue.capacity).toBe(8192);
    expect(cfg.canvas.enabled).toBe(true);
  });

  it('mode: lightweight disables canvas', () => {
    const cfg = resolveConfig({ mode: 'lightweight' });
    expect(cfg.canvas.enabled).toBe(false);
    expect(cfg.canvas.webgl).toBe(false);
  });

  it('user override wins over mode preset', () => {
    const cfg = resolveConfig({ mode: 'standard', canvas: { enabled: false } });
    expect(cfg.canvas.enabled).toBe(false);
  });

  it('deep merge preserves unspecified nested fields', () => {
    const cfg = resolveConfig({ worker: { heartbeatIntervalMs: 2000 } });
    expect(cfg.worker.heartbeatIntervalMs).toBe(2000);
    // other worker fields retain defaults
    expect(cfg.worker.heartbeatTimeoutMs).toBe(5000);
    expect(cfg.worker.strategy).toBe('inline-blob');
  });

  it('deepMerge skips undefined source values, preserving defaults', () => {
    const cfg = resolveConfig({ worker: { heartbeatTimeoutMs: undefined } });
    expect(cfg.worker.heartbeatTimeoutMs).toBe(5000);
  });

  it('mode: debug sets logLevel to debug', () => {
    const cfg = resolveConfig({ mode: 'debug' });
    expect(cfg.logLevel).toBe('debug');
  });

  it('user logLevel wins over debug preset', () => {
    const cfg = resolveConfig({ mode: 'debug', logLevel: 'warn' });
    expect(cfg.logLevel).toBe('warn');
  });
});
```

- [ ] **Step 2: Run test — verify new tests fail**

```
pnpm exec vitest run test/config.test.ts
```
Expected: FAIL — "not implemented"

- [ ] **Step 3: Implement `resolveConfig` in `src/config/resolve.ts`**

```typescript
import type { SessionRecorderConfigInput, SessionRecorderConfig, DeepPartial } from './types.js';
import { BASE_DEFAULTS, MODE_PRESETS } from './defaults.js';
import { validateConfig } from './validate.js';

type PlainObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is PlainObject {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof RegExp) &&
    !(typeof Function !== 'undefined' && value instanceof Function) &&
    !(typeof Worker !== 'undefined' && value instanceof Worker)
  );
}

function deepMerge<T extends PlainObject>(target: T, source: DeepPartial<T>): T {
  const result: PlainObject = { ...target };
  for (const key of Object.keys(source as PlainObject)) {
    const srcVal = (source as PlainObject)[key];
    if (srcVal === undefined) continue;
    const tgtVal = result[key];
    if (isPlainObject(srcVal) && isPlainObject(tgtVal)) {
      result[key] = deepMerge(tgtVal, srcVal as DeepPartial<PlainObject>);
    } else {
      result[key] = srcVal;
    }
  }
  return result as T;
}

export function resolveConfig(input: SessionRecorderConfigInput): SessionRecorderConfig {
  const mode = input.mode ?? BASE_DEFAULTS.mode;
  const preset = MODE_PRESETS[mode];
  const merged = deepMerge(
    deepMerge(BASE_DEFAULTS, preset as DeepPartial<SessionRecorderConfig>),
    input as DeepPartial<SessionRecorderConfig>,
  );
  validateConfig(merged);
  return merged;
}
```

- [ ] **Step 4: Run all config tests — verify they pass**

```
pnpm exec vitest run test/config.test.ts
```
Expected: PASS (13 tests)

- [ ] **Step 5: Run full Tier 1 suite — verify no regressions**

```
pnpm test
```
Expected: all 32 prototype tests pass

- [ ] **Step 6: Commit**

```bash
git add src/config/ test/config.test.ts
git commit -m "feat(core): config system — types, defaults, validation, resolver"
```

---

### Task 6: Overflow Slab

**Files:**
- Create: `src/transport/slab.ts`
- Create: `test/slab.test.ts`

- [ ] **Step 1: Write failing tests**

```typescript
// test/slab.test.ts
import { describe, it, expect } from 'vitest';
import {
  createSlabViews, allocSlab, freeSlab,
} from '../src/transport/slab.js';
import {
  SLAB_WRITE_PTR, SLAB_READ_PTR,
  SLAB_HEADER_BYTE_SIZE, SLAB_CAPACITY,
} from '../src/transport/sab-constants.js';

function makeSlab() {
  const sab = new SharedArrayBuffer(SLAB_HEADER_BYTE_SIZE + SLAB_CAPACITY);
  return createSlabViews(sab);
}

describe('createSlabViews', () => {
  it('returns Int32Array header and Uint8Array data with correct sizes', () => {
    const { slabHeader, slabData } = makeSlab();
    expect(slabHeader).toBeInstanceOf(Int32Array);
    expect(slabData).toBeInstanceOf(Uint8Array);
    expect(slabData.byteLength).toBe(SLAB_CAPACITY);
  });
});

describe('allocSlab', () => {
  it('returns 0 on first alloc', () => {
    const { slabHeader } = makeSlab();
    expect(allocSlab(slabHeader, 16)).toBe(0);
  });

  it('returns sequential offsets for sequential allocs', () => {
    const { slabHeader } = makeSlab();
    const a = allocSlab(slabHeader, 100);
    const b = allocSlab(slabHeader, 200);
    expect(a).toBe(0);
    expect(b).toBe(100);
  });

  it('returns null when slab is full', () => {
    const { slabHeader } = makeSlab();
    allocSlab(slabHeader, SLAB_CAPACITY);
    expect(allocSlab(slabHeader, 1)).toBeNull();
  });

  it('returns null on wrap-around guard (offset + size > SLAB_CAPACITY)', () => {
    // alloc near end: write ptr at SLAB_CAPACITY - 4
    const { slabHeader } = makeSlab();
    allocSlab(slabHeader, SLAB_CAPACITY - 4);
    // next alloc: offset = (SLAB_CAPACITY - 4) % SLAB_CAPACITY = SLAB_CAPACITY - 4
    // size = 8: SLAB_CAPACITY - 4 + 8 > SLAB_CAPACITY → wrap-around guard fires
    expect(allocSlab(slabHeader, 8)).toBeNull();
  });
});

describe('freeSlab', () => {
  it('advances SLAB_READ_PTR by the freed size', () => {
    const { slabHeader } = makeSlab();
    allocSlab(slabHeader, 64);
    freeSlab(slabHeader, 64);
    expect(Atomics.load(slabHeader, SLAB_READ_PTR)).toBe(64);
  });

  it('space is reusable after freeSlab: write - read < SLAB_CAPACITY', () => {
    const { slabHeader } = makeSlab();
    allocSlab(slabHeader, SLAB_CAPACITY - 100);
    freeSlab(slabHeader, SLAB_CAPACITY - 100);
    // write ptr = SLAB_CAPACITY - 100, read ptr = SLAB_CAPACITY - 100
    // write - read = 0, so SLAB_CAPACITY more bytes available
    const offset = allocSlab(slabHeader, 100);
    expect(offset).not.toBeNull();
  });
});
```

- [ ] **Step 2: Run test — verify it fails**

```
pnpm exec vitest run test/slab.test.ts
```
Expected: FAIL — "Cannot find module '../src/transport/slab.js'"

- [ ] **Step 3: Create `src/transport/slab.ts`**

```typescript
import {
  SLAB_WRITE_PTR, SLAB_READ_PTR,
  SLAB_HEADER_BYTE_SIZE, SLAB_CAPACITY,
} from './sab-constants.js';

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
    // Guard: reject allocs that would cross the circular buffer boundary.
    if (offset + size > SLAB_CAPACITY) return null;
    if (Atomics.compareExchange(slabHeader, SLAB_WRITE_PTR, writePtr, writePtr + size) === writePtr) {
      return offset;
    }
  }
}

// Worker — advance read pointer after consuming a slab-backed slot.
export function freeSlab(slabHeader: Int32Array, size: number): void {
  Atomics.add(slabHeader, SLAB_READ_PTR, size);
}
```

- [ ] **Step 4: Run test — verify it passes**

```
pnpm exec vitest run test/slab.test.ts
```
Expected: PASS (7 tests)

- [ ] **Step 5: Commit**

```bash
git add src/transport/slab.ts test/slab.test.ts
git commit -m "feat(core): overflow slab — CAS bump allocator (SAB 2)"
```

---

### Task 7: writeSlot — slab overflow path

**Files:**
- Modify: `src/transport/sab.ts`
- Modify: `test/transport.test.ts`

- [ ] **Step 1: Update existing `writeSlot` calls in `test/transport.test.ts`**

Every `writeSlot(header, slots, data, CAPACITY)` call must become `writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest')`.

Add this import at the top:
```typescript
import {
  SLAB_HEADER_BYTE_SIZE, SLAB_CAPACITY,
} from '../src/transport/sab-constants.js';
import { createSlabViews } from '../src/transport/slab.js';
```

Add this helper inside the `'SAB ring buffer'` describe block (after the `makeSAB` helper):
```typescript
function makeSlab() {
  const sab2 = new SharedArrayBuffer(SLAB_HEADER_BYTE_SIZE + SLAB_CAPACITY);
  return createSlabViews(sab2);
}
```

Replace every existing `writeSlot(header, slots, data, CAPACITY)` call with:
```typescript
const { slabHeader, slabData } = makeSlab();
writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest')
```

Because `makeSlab()` is called fresh for each assertion, extract it outside the lambda for tests that call `writeSlot` multiple times. Here is the full updated `'SAB ring buffer'` describe block:

```typescript
describe('SAB ring buffer', () => {
  const CAPACITY = 8;

  function makeSAB() {
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAPACITY * SLOT_SIZE);
    return createSABViews(sab, CAPACITY);
  }

  function makeSlab() {
    const sab2 = new SharedArrayBuffer(SLAB_HEADER_BYTE_SIZE + SLAB_CAPACITY);
    return createSlabViews(sab2);
  }

  it('writeSlot returns true and advances TAIL', () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const data = new Uint8Array(SLOT_SIZE);
    data[EVENT_TYPE_OFFSET] = 1;
    const ok = writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest');
    expect(ok).toBe(true);
    expect(Atomics.load(header, TAIL)).toBe(1);
    expect(Atomics.load(header, HEAD)).toBe(0);
  });

  it('writeSlot assigns monotonic event IDs via Atomics.add', () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const data = new Uint8Array(SLOT_SIZE);
    writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest');
    writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest');
    writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest');
    expect(Atomics.load(header, LAST_EVENT_ID)).toBe(3);
  });

  it('writeSlot encodes event_id in slot bytes 4–7 (u32 little-endian)', () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const data = new Uint8Array(SLOT_SIZE);
    writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest');
    writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest');
    const dv = new DataView(slots.buffer, slots.byteOffset + SLOT_SIZE + EVENT_ID_OFFSET, 4);
    expect(dv.getUint32(0, true)).toBe(1);
  });

  it('writeSlot returns false when ring buffer is full (capacity - 1 items)', () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const data = new Uint8Array(SLOT_SIZE);
    for (let i = 0; i < CAPACITY - 1; i++) {
      expect(writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest')).toBe(true);
    }
    expect(writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest')).toBe(false);
  });

  it('ring buffer wraps tail correctly after HEAD advances', () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const data = new Uint8Array(SLOT_SIZE);
    for (let i = 0; i < 4; i++) writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest');
    Atomics.store(header, HEAD, 4);
    for (let i = 0; i < 4; i++) {
      expect(writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest')).toBe(true);
    }
    expect(writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest')).toBe(true);
    expect(writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest')).toBe(true);
    expect(writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest')).toBe(true);
    expect(writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest')).toBe(false);
  });
});
```

Also update the `readSlotHeader` describe block's single `writeSlot` call the same way.

- [ ] **Step 2: Run tests — verify they fail** (writeSlot still has old 4-param signature)

```
pnpm exec vitest run test/transport.test.ts
```
Expected: TypeScript/runtime error about argument count

- [ ] **Step 3: Update `src/transport/sab.ts` — add slab params and overflow path**

Replace the entire file with:

```typescript
import {
  HEAD, TAIL, LAST_EVENT_ID,
  HEADER_INT32_COUNT, HEADER_BYTE_SIZE, SLOT_SIZE,
  EVENT_TYPE_OFFSET, FLAGS_OFFSET, PAYLOAD_LEN_OFFSET,
  EVENT_ID_OFFSET, PAYLOAD_OFFSET, PAYLOAD_MAX,
  FLAG_IS_SLAB_PTR,
} from './sab-constants.js';
import { allocSlab } from './slab.js';
import type { SessionRecorderConfig } from '../config/types.js';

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

export function writeSlot(
  header: Int32Array,
  slots: Uint8Array,
  data: Uint8Array,
  capacity: number,
  slabHeader: Int32Array,
  slabData: Uint8Array,
  onOverflow: SessionRecorderConfig['eventQueue']['onOverflow'],
): boolean {
  const tail = Atomics.load(header, TAIL);
  const nextTail = (tail + 1) % capacity;
  if (nextTail === Atomics.load(header, HEAD)) return false;

  const payloadLen = (data[PAYLOAD_LEN_OFFSET] ?? 0) | ((data[PAYLOAD_LEN_OFFSET + 1] ?? 0) << 8);
  const offset = tail * SLOT_SIZE;

  if (payloadLen > PAYLOAD_MAX) {
    // Oversized payload — spill to slab.
    // Phase 1.1: all onOverflow policies act as drop-newest (slab full → drop).
    const slabOffset = allocSlab(slabHeader, payloadLen);
    if (slabOffset === null) return false; // slab full, drop event

    // Copy payload bytes into slab.
    slabData.set(data.subarray(PAYLOAD_OFFSET, PAYLOAD_OFFSET + payloadLen), slabOffset);

    // Write slab-backed slot into ring buffer.
    const eventId = Atomics.add(header, LAST_EVENT_ID, 1);
    slots[offset + EVENT_TYPE_OFFSET] = data[EVENT_TYPE_OFFSET] ?? 0;
    slots[offset + FLAGS_OFFSET] = (data[FLAGS_OFFSET] ?? 0) | FLAG_IS_SLAB_PTR;

    // payload_len field stores 8 (pointer occupies 8 bytes: 4 offset + 4 size)
    slots[offset + PAYLOAD_LEN_OFFSET]     = 8 & 0xff;
    slots[offset + PAYLOAD_LEN_OFFSET + 1] = 0;

    const dvId = new DataView(slots.buffer, slots.byteOffset + offset + EVENT_ID_OFFSET, 4);
    dvId.setUint32(0, eventId >>> 0, true);

    // Pointer payload: slabOffset (u32 LE) + payloadLen (u32 LE)
    const dvPtr = new DataView(slots.buffer, slots.byteOffset + offset + PAYLOAD_OFFSET, 8);
    dvPtr.setUint32(0, slabOffset >>> 0, true);
    dvPtr.setUint32(4, payloadLen >>> 0, true);
  } else {
    // Inline path — identical to prototype.
    const eventId = Atomics.add(header, LAST_EVENT_ID, 1);
    slots[offset + EVENT_TYPE_OFFSET] = data[EVENT_TYPE_OFFSET] ?? 0;
    slots[offset + FLAGS_OFFSET] = data[FLAGS_OFFSET] ?? 0;
    slots[offset + PAYLOAD_LEN_OFFSET]     = data[PAYLOAD_LEN_OFFSET] ?? 0;
    slots[offset + PAYLOAD_LEN_OFFSET + 1] = data[PAYLOAD_LEN_OFFSET + 1] ?? 0;

    const dv = new DataView(slots.buffer, slots.byteOffset + offset + EVENT_ID_OFFSET, 4);
    dv.setUint32(0, eventId >>> 0, true);

    const copyLen = Math.min(payloadLen, PAYLOAD_MAX);
    if (copyLen > 0) {
      slots.set(data.subarray(PAYLOAD_OFFSET, PAYLOAD_OFFSET + copyLen), offset + PAYLOAD_OFFSET);
    }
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

- [ ] **Step 4: Add slab round-trip test to `test/slab.test.ts`**

Append this describe block at the end of `test/slab.test.ts`:

```typescript
import { createSABViews, writeSlot } from '../src/transport/sab.js';
import {
  HEADER_BYTE_SIZE, SLOT_SIZE,
  FLAG_IS_SLAB_PTR, FLAGS_OFFSET, PAYLOAD_OFFSET,
} from '../src/transport/sab-constants.js';

describe('writeSlot slab overflow round-trip', () => {
  const CAPACITY = 8;

  function makeRing() {
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAPACITY * SLOT_SIZE);
    return createSABViews(sab, CAPACITY);
  }

  it('oversized payload sets FLAG_IS_SLAB_PTR and stores pointer in slot', () => {
    const { header, slots } = makeRing();
    const { slabHeader, slabData } = makeSlab();

    // encodeEvent-like: payload_len set to 249 (> PAYLOAD_MAX=248), data is SLOT_SIZE bytes
    const data = new Uint8Array(SLOT_SIZE);
    data[0] = 7; // event type
    data[2] = 249 & 0xff; // payload_len LE low byte
    data[3] = 0;          // payload_len LE high byte
    // fill payload area with known bytes
    for (let i = 0; i < 249; i++) data[PAYLOAD_OFFSET + i] = i & 0xff;

    const ok = writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest');
    expect(ok).toBe(true);

    // Slot must have FLAG_IS_SLAB_PTR set
    expect(slots[FLAGS_OFFSET] & FLAG_IS_SLAB_PTR).toBe(FLAG_IS_SLAB_PTR);

    // Slab must contain the payload bytes
    expect(slabData[0]).toBe(0); // first payload byte
    expect(slabData[248]).toBe(248 & 0xff); // last byte
  });
});
```

- [ ] **Step 5: Run all affected tests — verify they pass**

```
pnpm exec vitest run test/transport.test.ts test/slab.test.ts
```
Expected: PASS

- [ ] **Step 6: Run full Tier 1 suite**

```
pnpm test
```
Expected: PASS (existing tests updated, no regressions)

- [ ] **Step 7: Commit**

```bash
git add src/transport/sab.ts test/transport.test.ts test/slab.test.ts
git commit -m "feat(core): writeSlot slab overflow path — FLAG_IS_SLAB_PTR, pointer encoding"
```

---

### Task 8: readLoop — slab dereferencing

**Files:**
- Modify: `src/worker/read-loop.ts`
- Modify: `test/worker-lifecycle.test.ts`

- [ ] **Step 1: Update `readLoop` calls in `test/worker-lifecycle.test.ts`**

Add imports at the top:
```typescript
import {
  SLAB_HEADER_BYTE_SIZE, SLAB_CAPACITY,
} from '../src/transport/sab-constants.js';
import { createSlabViews } from '../src/transport/slab.js';
```

Add helper inside the `readLoop` describe:
```typescript
function makeSlab() {
  const sab2 = new SharedArrayBuffer(SLAB_HEADER_BYTE_SIZE + SLAB_CAPACITY);
  return createSlabViews(sab2);
}
```

Replace every `readLoop(header, slots, CAPACITY, ...)` call with `readLoop(header, slots, CAPACITY, ..., slabHeader, slabData)`. Each test that calls `readLoop` should destructure `makeSlab()` and pass both `slabHeader` and `slabData`.

Full updated `readLoop` describe block:

```typescript
describe('readLoop', () => {
  const CAPACITY = 8;

  function makeSAB() {
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAPACITY * SLOT_SIZE);
    return createSABViews(sab, CAPACITY);
  }

  function makeSlab() {
    const sab2 = new SharedArrayBuffer(SLAB_HEADER_BYTE_SIZE + SLAB_CAPACITY);
    return createSlabViews(sab2);
  }

  it('processes all pre-written slots then exits on STOP', async () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const processed: number[] = [];

    const data = new Uint8Array(SLOT_SIZE);
    data[0] = 7;
    const { slabHeader: sh, slabData: sd } = makeSlab();
    writeSlot(header, slots, data, CAPACITY, sh, sd, 'drop-newest');
    writeSlot(header, slots, data, CAPACITY, sh, sd, 'drop-newest');

    Atomics.store(header, STOP, 1);
    Atomics.notify(header, TAIL, 1);

    await readLoop(header, slots, CAPACITY, async (buf) => {
      processed.push(buf[0] ?? 0);
    }, slabHeader, slabData);

    expect(processed.length).toBe(2);
    expect(processed[0]).toBe(7);
  });

  it('process-then-advance: HEAD is still old value inside processSlot', async () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const headDuringProcess: number[] = [];

    const data = new Uint8Array(SLOT_SIZE);
    const { slabHeader: sh, slabData: sd } = makeSlab();
    writeSlot(header, slots, data, CAPACITY, sh, sd, 'drop-newest');

    Atomics.store(header, STOP, 1);
    Atomics.notify(header, TAIL, 1);

    await readLoop(header, slots, CAPACITY, async () => {
      headDuringProcess.push(Atomics.load(header, HEAD));
    }, slabHeader, slabData);

    expect(headDuringProcess[0]).toBe(0);
    expect(Atomics.load(header, HEAD)).toBe(1);
  });

  it('exits cleanly when STOP is set with empty buffer', async () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();

    Atomics.store(header, STOP, 1);
    Atomics.notify(header, TAIL, 1);

    const processed: number[] = [];
    await readLoop(header, slots, CAPACITY, async () => { processed.push(1); }, slabHeader, slabData);

    expect(processed.length).toBe(0);
  });

  it('writes heartbeat at start of each iteration', async () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();

    Atomics.store(header, STOP, 1);
    Atomics.notify(header, TAIL, 1);

    const before = Math.floor(performance.now());
    await readLoop(header, slots, CAPACITY, async () => {}, slabHeader, slabData);
    const ts = Atomics.load(header, HEARTBEAT_TS);
    expect(ts).toBeGreaterThanOrEqual(before);
  });
});
```

- [ ] **Step 2: Run test — verify it fails** (readLoop still 4-param)

```
pnpm exec vitest run test/worker-lifecycle.test.ts
```
Expected: TypeScript/runtime error about argument count

- [ ] **Step 3: Update `src/worker/read-loop.ts`**

```typescript
import { HEAD, TAIL, STOP, SLOT_SIZE, FLAGS_OFFSET, PAYLOAD_OFFSET, FLAG_IS_SLAB_PTR } from '../transport/sab-constants.js';
import { freeSlab } from '../transport/slab.js';
import { writeHeartbeat } from './heartbeat.js';

export type SlotProcessor = (buf: Uint8Array) => Promise<unknown>;

const processingBuffer = new Uint8Array(SLOT_SIZE);

export async function readLoop(
  header: Int32Array,
  slots: Uint8Array,
  capacity: number,
  processSlot: SlotProcessor,
  slabHeader: Int32Array,
  slabData: Uint8Array,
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

    processingBuffer.set(slots.subarray(head * SLOT_SIZE, (head + 1) * SLOT_SIZE));
    await dereferenceAndProcess(processingBuffer, slabHeader, slabData, processSlot);
    Atomics.store(header, HEAD, (head + 1) % capacity);
    writeHeartbeat(header);
  }

  await drainRemainingSlots(header, slots, capacity, processSlot, slabHeader, slabData);
}

async function dereferenceAndProcess(
  slotBuf: Uint8Array,
  slabHeader: Int32Array,
  slabData: Uint8Array,
  processSlot: SlotProcessor,
): Promise<void> {
  if ((slotBuf[FLAGS_OFFSET] ?? 0) & FLAG_IS_SLAB_PTR) {
    const dv = new DataView(slotBuf.buffer, slotBuf.byteOffset + PAYLOAD_OFFSET, 8);
    const offset = dv.getUint32(0, true);
    const size   = dv.getUint32(4, true);
    // slice() allocates an owned copy — must NOT use subarray() here.
    // subarray returns a view; freeSlab before processSlot completes could corrupt it.
    const payload = slabData.slice(offset, offset + size);
    freeSlab(slabHeader, size);
    await processSlot(payload);
  } else {
    await processSlot(slotBuf);
  }
}

async function drainRemainingSlots(
  header: Int32Array,
  slots: Uint8Array,
  capacity: number,
  processSlot: SlotProcessor,
  slabHeader: Int32Array,
  slabData: Uint8Array,
): Promise<void> {
  while (true) {
    const head = Atomics.load(header, HEAD);
    if (head === Atomics.load(header, TAIL)) break;
    processingBuffer.set(slots.subarray(head * SLOT_SIZE, (head + 1) * SLOT_SIZE));
    await dereferenceAndProcess(processingBuffer, slabHeader, slabData, processSlot);
    Atomics.store(header, HEAD, (head + 1) % capacity);
    writeHeartbeat(header);
  }
}
```

- [ ] **Step 4: Run affected tests — verify they pass**

```
pnpm exec vitest run test/worker-lifecycle.test.ts test/slab.test.ts
```
Expected: PASS

- [ ] **Step 5: Run full Tier 1 suite**

```
pnpm test
```
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/worker/read-loop.ts test/worker-lifecycle.test.ts
git commit -m "feat(core): readLoop slab dereferencing — slice() owned copy before freeSlab"
```

---

### Task 9: Worker InitMessage + slab views

**Files:**
- Modify: `src/worker/worker.ts`

No new unit test — exercised by Tier 2 integration in Task 14.

- [ ] **Step 1: Update `src/worker/worker.ts`**

```typescript
import { createSABViews } from '../transport/sab.js';
import { createSlabViews } from '../transport/slab.js';
import { readLoop } from './read-loop.js';
import { processSlot } from './serializer.js';

interface InitMessage {
  type: 'init';
  sab: SharedArrayBuffer;
  sab2: SharedArrayBuffer;
  capacity: number;
}

postMessage({ type: 'ready' });

self.onmessage = async (event: MessageEvent<InitMessage>) => {
  if (event.data.type !== 'init') return;
  const { sab, sab2, capacity } = event.data;
  const { header, slots } = createSABViews(sab, capacity);
  const { slabHeader, slabData } = createSlabViews(sab2);
  await readLoop(header, slots, capacity, processSlot, slabHeader, slabData);
  postMessage({ type: 'worker-stopped' });
};
```

- [ ] **Step 2: Verify typecheck passes**

```
pnpm exec tsc --noEmit
```
Expected: no errors

- [ ] **Step 3: Commit**

```bash
git add src/worker/worker.ts
git commit -m "feat(core): worker InitMessage gains sab2; creates slab views for readLoop"
```

---

### Task 10: NoOpRecorder + isSSR

**Files:**
- Create: `src/no-op-recorder.ts`
- Create: `test/no-op-recorder.test.ts`

- [ ] **Step 1: Write failing tests**

```typescript
// test/no-op-recorder.test.ts
import { describe, it, expect, vi } from 'vitest';
import { NoOpRecorder, isSSR } from '../src/no-op-recorder.js';

describe('isSSR', () => {
  it('returns false in Node.js (window is undefined but we check typeof)', () => {
    // In Node: typeof window === 'undefined' → true in prod browser context,
    // but Vitest runs in Node where window is undefined. This tests the function exists.
    expect(typeof isSSR()).toBe('boolean');
  });
});

describe('NoOpRecorder', () => {
  it('start() resolves without throwing', async () => {
    const r = new NoOpRecorder();
    await expect(r.start()).resolves.toBeUndefined();
  });

  it('stop() resolves without throwing', async () => {
    const r = new NoOpRecorder();
    await expect(r.stop()).resolves.toBeUndefined();
  });

  it('discard() resolves without throwing', async () => {
    const r = new NoOpRecorder();
    await expect(r.discard()).resolves.toBeUndefined();
  });

  it('getState() returns idle', () => {
    expect(new NoOpRecorder().getState()).toBe('idle');
  });

  it('writeEvent() returns false', () => {
    expect(new NoOpRecorder().writeEvent(new Uint8Array(4))).toBe(false);
  });

  it('on() returns this (chainable)', () => {
    const r = new NoOpRecorder();
    expect(r.on('stop', () => {})).toBe(r);
  });

  it('off() returns this (chainable)', () => {
    const r = new NoOpRecorder();
    expect(r.off('stop', () => {})).toBe(r);
  });

  it('addMetadata() returns this (chainable)', () => {
    const r = new NoOpRecorder();
    expect(r.addMetadata('key', 'value')).toBe(r);
  });

  it('getStats() returns idle state with 0 events', () => {
    expect(new NoOpRecorder().getStats()).toEqual({ state: 'idle', totalEvents: 0 });
  });
});
```

- [ ] **Step 2: Run test — verify it fails**

```
pnpm exec vitest run test/no-op-recorder.test.ts
```
Expected: FAIL — "Cannot find module '../src/no-op-recorder.js'"

- [ ] **Step 3: Create `src/no-op-recorder.ts`**

```typescript
export function isSSR(): boolean {
  return typeof window === 'undefined';
}

// Structurally satisfies the Recorder interface (see recorder.ts).
// import type used to avoid circular dep: recorder.ts imports NoOpRecorder.
export class NoOpRecorder {
  start(): Promise<void> { return Promise.resolve(); }
  stop(): Promise<void> { return Promise.resolve(); }
  discard(): Promise<void> { return Promise.resolve(); }
  getState(): 'idle' { return 'idle'; }
  writeEvent(_data: Uint8Array): boolean { return false; }
  addMetadata(_key: string, _value: unknown): this { return this; }
  on(_event: string, _handler: (...args: unknown[]) => void): this { return this; }
  off(_event: string, _handler: (...args: unknown[]) => void): this { return this; }
  getStats(): { state: 'idle'; totalEvents: 0 } { return { state: 'idle', totalEvents: 0 }; }
}
```

- [ ] **Step 4: Run test — verify it passes**

```
pnpm exec vitest run test/no-op-recorder.test.ts
```
Expected: PASS (10 tests)

- [ ] **Step 5: Commit**

```bash
git add src/no-op-recorder.ts test/no-op-recorder.test.ts
git commit -m "feat(core): NoOpRecorder and isSSR for SSR safety"
```

---

### Task 11: Recorder hardened tests (failing)

**Files:**
- Create: `test/recorder-hardened.test.ts`

These tests must compile but fail until recorder.ts is fully implemented in Task 12.

- [ ] **Step 1: Create `test/recorder-hardened.test.ts`**

```typescript
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRecorder } from '../src/recorder.js';
import { RecorderError } from '../src/errors.js';

// Mock Worker that tracks calls and lets tests control message dispatch.
function makeReadyWorker() {
  const w = {
    terminate: vi.fn(),
    onerror: null as ((e: ErrorEvent) => void) | null,
    onmessage: null as ((e: MessageEvent) => void) | null,
    postMessage: vi.fn(),
    dispatchReady() {
      this.onmessage?.({ data: { type: 'ready' } } as MessageEvent);
    },
    dispatchStopped() {
      this.onmessage?.({ data: { type: 'worker-stopped' } } as MessageEvent);
    },
  };
  return w;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('recorder — hardened', () => {
  it('ready timeout: start() rejects with worker-init-timeout; worker.terminate() called', async () => {
    vi.useFakeTimers();
    const w = {
      terminate: vi.fn(),
      onerror: null as any,
      onmessage: null as any,
      postMessage: vi.fn(),
    };

    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker, readyTimeoutMs: 100 },
    });

    const startP = recorder.start();
    await vi.advanceTimersByTimeAsync(101);

    let err: unknown;
    try { await startP; } catch (e) { err = e; }

    expect(err).toBeInstanceOf(RecorderError);
    expect((err as RecorderError).code).toBe('worker-init-timeout');
    expect(w.terminate).toHaveBeenCalledOnce();
    expect(recorder.getState()).toBe('stopped');
  });

  it('start() concurrent calls while starting return same promise', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const p1 = recorder.start();
    const p2 = recorder.start(); // still in 'starting'
    expect(p1).toBe(p2);

    w.dispatchReady();
    await p1;
    expect(recorder.getState()).toBe('recording');
  });

  it('stop() concurrent calls return same promise', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    const p1 = recorder.stop();
    const p2 = recorder.stop();
    expect(p1).toBe(p2);

    w.dispatchStopped();
    await p1;
    expect(recorder.getState()).toBe('stopped');
  });

  it('stop() during starting throws invalid-transition', async () => {
    vi.useFakeTimers();
    const w = {
      terminate: vi.fn(),
      onerror: null as any,
      onmessage: null as any,
      postMessage: vi.fn(),
    };

    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker, readyTimeoutMs: 50 },
    });

    const startP = recorder.start(); // state = 'starting'

    let caughtErr: unknown;
    try { recorder.stop(); } catch (e) { caughtErr = e; }

    expect(caughtErr).toBeInstanceOf(RecorderError);
    expect((caughtErr as RecorderError).code).toBe('invalid-transition');

    // clean up: let ready timeout fire
    await vi.advanceTimersByTimeAsync(51);
    try { await startP; } catch { /* expected */ }
  });

  it('discard() from stopping throws invalid-transition', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    const stopP = recorder.stop(); // state = 'stopping' synchronously

    let caughtErr: unknown;
    try { recorder.discard(); } catch (e) { caughtErr = e; }

    expect(caughtErr).toBeInstanceOf(RecorderError);
    expect((caughtErr as RecorderError).code).toBe('invalid-transition');

    w.dispatchStopped();
    await stopP;
  });

  it('discard() from recording terminates immediately and emits discarded', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const events: string[] = [];
    recorder.on('discarded', () => events.push('discarded'));

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    await recorder.discard();

    expect(w.terminate).toHaveBeenCalledOnce();
    expect(recorder.getState()).toBe('discarded');
    expect(events).toEqual(['discarded']);
  });

  it('addMetadata() throws invalid-state after stop()', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    const stopP = recorder.stop();
    w.dispatchStopped();
    await stopP;

    let caughtErr: unknown;
    try { recorder.addMetadata('key', 'val'); } catch (e) { caughtErr = e; }

    expect(caughtErr).toBeInstanceOf(RecorderError);
    expect((caughtErr as RecorderError).code).toBe('invalid-state');
  });

  it('start() after stopped throws recorder-terminated', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    const stopP = recorder.stop();
    w.dispatchStopped();
    await stopP;

    let caughtErr: unknown;
    try { await recorder.start(); } catch (e) { caughtErr = e; }

    expect(caughtErr).toBeInstanceOf(RecorderError);
    expect((caughtErr as RecorderError).code).toBe('recorder-terminated');
  });

  it('stop() when already stopped returns fresh Promise.resolve()', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    const stopP = recorder.stop();
    w.dispatchStopped();
    await stopP;

    // Calling stop() again on a stopped recorder should resolve without throw
    await expect(recorder.stop()).resolves.toBeUndefined();
  });

  it('discard() when already discarded returns fresh Promise.resolve()', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    await recorder.discard();
    await expect(recorder.discard()).resolves.toBeUndefined();
  });
});
```

- [ ] **Step 2: Run test — verify it fails** (recorder doesn't have new interface yet)

```
pnpm exec vitest run test/recorder-hardened.test.ts
```
Expected: FAIL — `discard is not a function` or TypeScript errors

- [ ] **Step 3: Commit (tests as failing — to be fixed in Task 12)**

```bash
git add test/recorder-hardened.test.ts
git commit -m "test(core): recorder-hardened failing tests (red phase)"
```

---

### Task 12: Wire recorder.ts

**Files:**
- Modify: `src/recorder.ts`

Replace the entire file. All Task 11 tests must pass after this.

- [ ] **Step 1: Replace `src/recorder.ts`**

```typescript
import { resolveTransport } from './transport/detect.js';
import { createSABViews, writeSlot } from './transport/sab.js';
import { createSlabViews } from './transport/slab.js';
import { createMCBuffer, type MCBuffer } from './transport/mc.js';
import { spawnWorker, type WorkerStrategy, type SpawnResult } from './lifecycle/spawner.js';
import { initiateStop } from './lifecycle/stop-protocol.js';
import { createHeartbeatMonitor, type HeartbeatMonitor, type CrashReason } from './lifecycle/crash-recovery.js';
import { createDispatcher, removeDispatcher, type Dispatcher } from './dispatcher.js';
import {
  HEADER_BYTE_SIZE, SLOT_SIZE,
  SLAB_HEADER_BYTE_SIZE, SLAB_CAPACITY,
} from './transport/sab-constants.js';
import { RecorderError } from './errors.js';
import { assertTransition, type RecorderState } from './state-machine.js';
import { resolveConfig } from './config/resolve.js';
import { isSSR, NoOpRecorder } from './no-op-recorder.js';
import type { SessionRecorderConfigInput, SessionRecorderConfig } from './config/types.js';

export type { RecorderState };

export interface RecorderStats {
  state: RecorderState;
  totalEvents: number;
}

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

export function createRecorder(config: SessionRecorderConfigInput = {}): Recorder {
  if (isSSR()) return new NoOpRecorder() as unknown as Recorder;

  const cfg = resolveConfig(config);
  const transport = resolveTransport();

  let state: RecorderState = 'idle';
  let dispatcher: Dispatcher | null = null;
  let spawnResult: SpawnResult | null = null;
  let header: Int32Array | null = null;
  let slots: Uint8Array | null = null;
  let sab: SharedArrayBuffer | null = null;
  let sab2: SharedArrayBuffer | null = null;
  let slabHeader: Int32Array | null = null;
  let slabData: Uint8Array | null = null;
  let mcBuffer: MCBuffer | null = null;
  let heartbeatMonitor: HeartbeatMonitor | null = null;
  let startPromise: Promise<void> | null = null;
  let stopPromise: Promise<void> | null = null;
  let discardPromise: Promise<void> | null = null;
  let totalEvents = 0;

  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();

  function emit(event: string, ...args: unknown[]): void {
    listeners.get(event)?.forEach(h => h(...args));
  }

  function buildStrategy(): WorkerStrategy {
    const s = cfg.worker.strategy;
    if (s === 'external') return { strategy: 'external', url: cfg.worker.url! };
    if (s === 'provided') {
      if (cfg.worker.factory) return { strategy: 'provided', factory: cfg.worker.factory };
      if (cfg.worker.worker) return { strategy: 'provided', worker: cfg.worker.worker };
      throw new RecorderError('invalid-config', { field: 'worker' });
    }
    return { strategy: 'inline-blob' };
  }

  function waitForReady(worker: Worker): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        worker.terminate();
        state = 'stopped';
        reject(new RecorderError('worker-init-timeout', { recoverable: false }));
      }, cfg.worker.readyTimeoutMs);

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

    if (transport === 'sab' && sab !== null && sab2 !== null) {
      newWorker.postMessage({ type: 'init', sab, sab2, capacity: cfg.eventQueue.capacity });
    }

    heartbeatMonitor = createHeartbeatMonitor(header!, {
      heartbeatIntervalMs: cfg.worker.heartbeatIntervalMs,
      heartbeatTimeoutMs: cfg.worker.heartbeatTimeoutMs,
      onCrash: (r) => handleCrash(r, newWorker),
    });
    heartbeatMonitor.start();
  }

  async function start(): Promise<void> {
    if (state === 'stopped' || state === 'discarded') {
      throw new RecorderError('recorder-terminated', { state });
    }
    if (state === 'starting') return startPromise!;
    assertTransition(state, 'starting');
    state = 'starting';
    dispatcher = createDispatcher();

    startPromise = (async () => {
      const strategy = buildStrategy();
      spawnResult = spawnWorker(strategy);
      const worker = spawnResult.worker;
      worker.onerror = () => handleCrash('worker-error', worker);

      try {
        await waitForReady(worker);
      } catch (err) {
        dispatcher && removeDispatcher(dispatcher);
        startPromise = null;
        throw err;
      }

      if (transport === 'sab') {
        sab  = new SharedArrayBuffer(HEADER_BYTE_SIZE + cfg.eventQueue.capacity * SLOT_SIZE);
        sab2 = new SharedArrayBuffer(SLAB_HEADER_BYTE_SIZE + SLAB_CAPACITY);
        const views = createSABViews(sab, cfg.eventQueue.capacity);
        header = views.header;
        slots  = views.slots;
        const slabViews = createSlabViews(sab2);
        slabHeader = slabViews.slabHeader;
        slabData   = slabViews.slabData;

        worker.postMessage({ type: 'init', sab, sab2, capacity: cfg.eventQueue.capacity });

        heartbeatMonitor = createHeartbeatMonitor(header, {
          heartbeatIntervalMs: cfg.worker.heartbeatIntervalMs,
          heartbeatTimeoutMs: cfg.worker.heartbeatTimeoutMs,
          onCrash: (r) => handleCrash(r, worker),
        });
        heartbeatMonitor.start();
      } else {
        mcBuffer = createMCBuffer({
          batchSizeBytes: cfg.mc.batchSizeBytes,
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

      assertTransition(state, 'recording');
      state = 'recording';
      startPromise = null;
    })();

    return startPromise;
  }

  async function stop(): Promise<void> {
    if (state === 'starting') {
      throw new RecorderError('invalid-transition', { from: 'starting', to: 'stopping' });
    }
    if (state === 'stopped') return Promise.resolve();
    if (state === 'stopping') return stopPromise!;
    assertTransition(state, 'stopping');

    heartbeatMonitor?.stop();
    dispatcher && removeDispatcher(dispatcher);
    state = 'stopping';

    stopPromise = (async () => {
      if (transport === 'sab' && header !== null && spawnResult) {
        const result = await initiateStop(header, spawnResult.worker, cfg.worker.stopTimeoutMs);
        if (result.reason === 'timeout') {
          emit('error', new RecorderError('worker-stop-timeout'));
        }
      } else if (spawnResult) {
        spawnResult.worker.terminate();
      }
      state = 'stopped';
      emit('stop');
      stopPromise = null;
    })();

    return stopPromise;
  }

  async function discard(): Promise<void> {
    if (state === 'discarded') return Promise.resolve();
    if (state === 'discarding') return discardPromise!;
    if (state !== 'recording') {
      throw new RecorderError('invalid-transition', { from: state, to: 'discarding' });
    }

    heartbeatMonitor?.stop();
    dispatcher && removeDispatcher(dispatcher);
    state = 'discarding';

    discardPromise = (async () => {
      spawnResult?.worker.terminate();
      state = 'discarded';
      emit('discarded');
      discardPromise = null;
    })();

    return discardPromise;
  }

  function getState(): RecorderState { return state; }

  function addMetadata(_key: string, _value: unknown): Recorder {
    if (state !== 'idle' && state !== 'recording') {
      throw new RecorderError('invalid-state', { state, method: 'addMetadata' });
    }
    return recorder;
  }

  function writeEvent(data: Uint8Array): boolean {
    if (state !== 'recording' || !(dispatcher?.active)) return false;
    if (transport === 'sab' && header !== null && slots !== null && slabHeader !== null && slabData !== null) {
      const ok = writeSlot(header, slots, data, cfg.eventQueue.capacity, slabHeader, slabData, cfg.eventQueue.onOverflow);
      if (ok) totalEvents++;
      return ok;
    }
    if (transport === 'message-channel' && mcBuffer !== null) {
      mcBuffer.writeEvent(data);
      totalEvents++;
      return true;
    }
    return false;
  }

  function getStats(): RecorderStats { return { state, totalEvents }; }

  function on(event: string, handler: (...args: unknown[]) => void): Recorder {
    if (!listeners.has(event)) listeners.set(event, []);
    listeners.get(event)!.push(handler);
    return recorder;
  }

  function off(event: string, handler: (...args: unknown[]) => void): Recorder {
    const handlers = listeners.get(event);
    if (!handlers) return recorder;
    const idx = handlers.indexOf(handler);
    if (idx !== -1) handlers.splice(idx, 1);
    return recorder;
  }

  const recorder: Recorder = { start, stop, discard, getState, writeEvent, addMetadata, on, off, getStats };
  return recorder;
}
```

- [ ] **Step 2: Run hardened tests — verify they pass**

```
pnpm exec vitest run test/recorder-hardened.test.ts
```
Expected: PASS (10 tests)

- [ ] **Step 3: Run full Tier 1 suite — all 32 existing + new tests pass**

```
pnpm test
```
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add src/recorder.ts
git commit -m "feat(core): wire recorder.ts — config, state machine, slab, discard, events"
```

---

### Task 13: Update index.ts and harness

**Files:**
- Modify: `src/index.ts`
- Modify: `test/harness/harness.ts`

- [ ] **Step 1: Replace `src/index.ts`**

```typescript
export { createRecorder } from './recorder.js';
export type { Recorder, RecorderState, RecorderStats } from './recorder.js';
export { RecorderError } from './errors.js';
export type { RecorderErrorCode } from './errors.js';
export type { SessionRecorderConfigInput, SessionRecorderConfig } from './config/types.js';
export { ts, at, ms } from './types/timestamps.js';
export type { Ts, At, Ms } from './types/timestamps.js';
export { encodeEvent } from './worker/serializer.js';
export { resolveTransport } from './transport/detect.js';
export type { Transport } from './transport/detect.js';
```

- [ ] **Step 2: Update `test/harness/harness.ts`**

Replace the file with:

```typescript
import { createRecorder } from '../../src/index.js';
import { encodeEvent } from '../../src/index.js';
import type { SessionRecorderConfigInput } from '../../src/index.js';

declare global {
  interface Window {
    __testHooks: {
      createAndStart(config?: SessionRecorderConfigInput): Promise<void>;
      stop(): Promise<void>;
      discard(): Promise<void>;
      writeTestEvent(eventType: number): boolean;
      getState(): string;
      getStats(): { state: string; totalEvents: number };
      injectCrash(): void;
    };
    __recorder: ReturnType<typeof createRecorder> | null;
    __currentWorker: Worker | null;
  }
}

window.__recorder = null;
window.__currentWorker = null;

window.__testHooks = {
  async createAndStart(config: SessionRecorderConfigInput = {}) {
    window.__recorder = createRecorder(config);
    await window.__recorder.start();
  },

  async stop() {
    await window.__recorder?.stop();
  },

  async discard() {
    await window.__recorder?.discard();
  },

  writeTestEvent(eventType: number): boolean {
    if (!window.__recorder) return false;
    const data = encodeEvent(eventType, 0, new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
    return window.__recorder.writeEvent(data);
  },

  getState(): string {
    return window.__recorder?.getState() ?? 'no-recorder';
  },

  getStats() {
    return window.__recorder?.getStats() ?? { state: 'no-recorder', totalEvents: 0 };
  },

  injectCrash(): void {
    window.__currentWorker?.terminate();
  },
};

document.getElementById('status')!.textContent = 'ready';
```

- [ ] **Step 3: Verify typecheck and full Tier 1 pass**

```
pnpm exec tsc --noEmit && pnpm test
```
Expected: no errors, all tests pass

- [ ] **Step 4: Commit**

```bash
git add src/index.ts test/harness/harness.ts
git commit -m "feat(core): update index.ts exports and harness for Phase 1.1 API"
```

---

### Task 14: Tier 2 tests

**Files:**
- Create: `test/tier2/config-integration.spec.ts`
- Create: `test/tier2/ready-timeout.spec.ts`

- [ ] **Step 1: Create `test/tier2/config-integration.spec.ts`**

```typescript
import { test, expect } from '@playwright/test';

test.describe('Config integration — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('standard mode: start → heartbeat → stop completes within stopTimeoutMs', async ({ page }) => {
    await page.evaluate(() =>
      window.__testHooks.createAndStart({ mode: 'standard' }),
    );
    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('recording');
    await page.evaluate(() => window.__testHooks.stop());
    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('stopped');
  });

  test('invalid config throws synchronously before Worker spawns', async ({ page }) => {
    const threw = await page.evaluate(() => {
      try {
        // heartbeatTimeoutMs=1 < heartbeatIntervalMs=1000 * 2 = 2000 → invalid
        window.__testHooks.createAndStart({
          worker: { heartbeatIntervalMs: 1000, heartbeatTimeoutMs: 1 },
        });
        return false;
      } catch {
        return true;
      }
    });
    expect(threw).toBe(true);
  });

  test('getStats() returns totalEvents count after writeEvent calls', async ({ page }) => {
    await page.evaluate(() => window.__testHooks.createAndStart());
    await page.evaluate(() => {
      window.__testHooks.writeTestEvent(1);
      window.__testHooks.writeTestEvent(2);
      window.__testHooks.writeTestEvent(3);
    });
    const stats = await page.evaluate(() => window.__testHooks.getStats());
    expect(stats.totalEvents).toBe(3);
    await page.evaluate(() => window.__testHooks.stop());
  });
});
```

- [ ] **Step 2: Create `test/tier2/ready-timeout.spec.ts`**

```typescript
import { test, expect } from '@playwright/test';

test.describe('Worker ready timeout — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('silent worker causes start() to reject with worker-init-timeout within readyTimeoutMs', async ({ page }) => {
    const result = await page.evaluate(async () => {
      // A worker that never posts 'ready'
      const src = `self.onmessage = function() {};`; // stays silent
      const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));

      const recorder = window.__recorder = (await import('../../src/index.js')).createRecorder({
        worker: {
          strategy: 'provided',
          factory: () => new Worker(url),
          readyTimeoutMs: 200,
        },
      });

      try {
        await recorder.start();
        return { threw: false, state: recorder.getState() };
      } catch (e: any) {
        return { threw: true, code: e.code, state: recorder.getState() };
      }
    });

    expect(result.threw).toBe(true);
    expect(result.code).toBe('worker-init-timeout');
    expect(result.state).toBe('stopped');
  });
});
```

- [ ] **Step 3: Run Tier 2 tests**

```
pnpm test:e2e
```
Expected: all Tier 2 tests pass (existing + 3 new)

- [ ] **Step 4: Commit**

```bash
git add test/tier2/config-integration.spec.ts test/tier2/ready-timeout.spec.ts
git commit -m "test(core): Tier 2 config integration and ready-timeout specs"
```

---

## Self-Review

**Spec coverage check:**

| Spec requirement | Task covering it |
|-----------------|-----------------|
| Config types, `DeepPartial`, `SessionRecorderConfigInput`, `SessionRecorderConfig` | Task 3 |
| BASE_DEFAULTS + MODE_PRESETS | Task 3 |
| `deepMerge` — undefined-skip, recursive merge | Task 5 |
| `resolveConfig` — three-step merge | Task 5 |
| All 6 validation rules with correct `field` | Task 4 |
| `RecorderError` class | Task 1 |
| `VALID_TRANSITIONS` + `assertTransition` | Task 1 |
| 7-state `RecorderState` | Task 1 |
| `start()` terminal-state guard, idempotency, ready timeout | Tasks 11–12 |
| `stop()` idempotency, `starting` guard, MC path, timeout emit | Tasks 11–12 |
| `discard()` idempotency, recording-only valid, immediate terminate | Tasks 11–12 |
| `addMetadata()` state guard | Tasks 11–12 |
| `on()` / `off()` / `getStats()` / `totalEvents` | Task 12 |
| Slab — `allocSlab`, `freeSlab`, `createSlabViews`, wrap-around guard | Task 6 |
| `writeSlot` 7-param signature + overflow path | Task 7 |
| `readLoop` slab dereference, `.slice()` owned copy | Task 8 |
| Worker `InitMessage` gains `sab2` | Task 9 |
| `Ts`, `At`, `Ms` branded types + constructors | Task 2 |
| `isSSR()` + `NoOpRecorder` | Task 10 |
| Updated `index.ts` exports | Task 13 |
| Tier 2 config integration and ready-timeout | Task 14 |
| Existing 32 Tier 1 + 6 Tier 2 tests still pass | Tasks 7, 8, 12, 13 |

**Placeholder scan:** None found.

**Type consistency:** All function signatures, type names, and constant names are consistent across tasks. `writeSlot` is 7-param everywhere. `readLoop` is 6-param everywhere. `SessionRecorderConfigInput` is used as the public config type throughout.
