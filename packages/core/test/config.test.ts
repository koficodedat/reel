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

  it('throws invalid-config when type=both has no remote endpoint', () => {
    const err = getConfigError(() =>
      resolveConfig({ storage: { type: 'both' } }),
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

  // Gap 5: maxRespawns config validation
  it('throws invalid-config when worker.maxRespawns < 0', () => {
    expect(() => resolveConfig({ worker: { maxRespawns: -1 } }))
      .toThrow(RecorderError);
    try {
      resolveConfig({ worker: { maxRespawns: -1 } });
    } catch (e) {
      expect((e as RecorderError).code).toBe('invalid-config');
      expect((e as RecorderError).detail?.field).toBe('worker.maxRespawns');
    }
  });

  it('resolveConfig({}) sets worker.maxRespawns to 3', () => {
    const cfg = resolveConfig({});
    expect(cfg.worker.maxRespawns).toBe(3);
  });
});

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

describe('observability config validation', () => {
  it('throws when networkBodyMaxBytes is negative', () => {
    const err = getConfigError(() =>
      resolveConfig({ observability: { networkBodyMaxBytes: -1 } }),
    );
    expect(err).toBeInstanceOf(RecorderError);
    expect(err.code).toBe('invalid-config');
    expect(err.detail?.field).toBe('observability.networkBodyMaxBytes');
  });

  it('throws when consoleArgMaxChars is negative', () => {
    const err = getConfigError(() =>
      resolveConfig({ observability: { consoleArgMaxChars: -1 } }),
    );
    expect(err.code).toBe('invalid-config');
    expect(err.detail?.field).toBe('observability.consoleArgMaxChars');
  });

  it('throws when errorCooldownMs is negative', () => {
    const err = getConfigError(() =>
      resolveConfig({ observability: { errorCooldownMs: -1 } }),
    );
    expect(err.code).toBe('invalid-config');
    expect(err.detail?.field).toBe('observability.errorCooldownMs');
  });

  it('throws when statsIntervalMs is negative', () => {
    const err = getConfigError(() =>
      resolveConfig({ statsIntervalMs: -1 }),
    );
    expect(err.code).toBe('invalid-config');
    expect(err.detail?.field).toBe('statsIntervalMs');
  });

  it('accepts statsIntervalMs: 0 (disables periodic stats)', () => {
    expect(() => resolveConfig({ statsIntervalMs: 0 })).not.toThrow();
  });

  it('defaults observability.enabled to true for standard mode', () => {
    const cfg = resolveConfig({ mode: 'standard' });
    expect(cfg.observability.enabled).toBe(true);
  });

  it('defaults observability.enabled to false for lightweight mode', () => {
    const cfg = resolveConfig({ mode: 'lightweight' });
    expect(cfg.observability.enabled).toBe(false);
  });

  it('defaults statsIntervalMs to 10000', () => {
    const cfg = resolveConfig({});
    expect(cfg.statsIntervalMs).toBe(10000);
  });

  it('defaults captureRequestBodies to false', () => {
    const cfg = resolveConfig({});
    expect(cfg.observability.captureRequestBodies).toBe(false);
  });

  it('defaults networkBodyMaxBytes to 65536', () => {
    const cfg = resolveConfig({});
    expect(cfg.observability.networkBodyMaxBytes).toBe(65536);
  });
});
