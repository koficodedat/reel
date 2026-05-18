// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ObservabilityCapture } from '../src/recording/observability-capturer.js';
import type { SessionRecorderConfig } from '../src/config/types.js';
import { resolveConfig } from '../src/config/resolve.js';

// Capture events emitted via the recording emit() function
const emitted: unknown[] = [];
vi.mock('../src/recording/emit.js', () => ({
  emit: (event: unknown) => emitted.push(event),
}));

function makeConfig(overrides: Record<string, unknown> = {}): SessionRecorderConfig {
  return resolveConfig({ observability: { enabled: true, ...overrides } } as never);
}

let origFetch: typeof window.fetch;
let origXHROpen: typeof XMLHttpRequest.prototype.open;
let origXHRSend: typeof XMLHttpRequest.prototype.send;
let origConsoleLog: typeof console.log;
let origOnerror: typeof window.onerror;

beforeEach(() => {
  emitted.length = 0;
  origXHROpen = XMLHttpRequest.prototype.open;
  origXHRSend = XMLHttpRequest.prototype.send;
  origConsoleLog = console.log;
  origOnerror = window.onerror;
  // Provide a minimal fetch stub
  window.fetch = vi.fn().mockResolvedValue({
    status: 200,
    headers: { get: (_h: string) => null },
    clone: () => ({ text: () => Promise.resolve('') }),
  } as unknown as Response);
  origFetch = window.fetch;
});

afterEach(() => {
  window.fetch = origFetch;
  XMLHttpRequest.prototype.open = origXHROpen;
  XMLHttpRequest.prototype.send = origXHRSend;
  console.log = origConsoleLog;
  window.onerror = origOnerror;
});

describe('ObservabilityCapture — install/uninstall', () => {
  it('install() is idempotent — calling twice does not double-patch globals', () => {
    const cap = new ObservabilityCapture(resolveConfig({ observability: { captureConsole: true } }));
    const origLog = console.log;
    cap.install();
    const patchedOnce = console.log;
    expect(patchedOnce).not.toBe(origLog);

    cap.install(); // second call should be a no-op
    expect(console.log).toBe(patchedOnce); // still the same patched function, not double-patched

    cap.uninstall();
    expect(console.log).toBe(origLog); // restored correctly
  });

  it('restores window.fetch on uninstall', () => {
    const cap = new ObservabilityCapture(makeConfig());
    cap.install();
    expect(window.fetch).not.toBe(origFetch);
    cap.uninstall();
    expect(window.fetch).toBe(origFetch);
  });

  it('restores console.log on uninstall', () => {
    const cap = new ObservabilityCapture(makeConfig());
    cap.install();
    expect(console.log).not.toBe(origConsoleLog);
    cap.uninstall();
    expect(console.log).toBe(origConsoleLog);
  });

  it('does not patch fetch when captureNetwork: false', () => {
    const cap = new ObservabilityCapture(makeConfig({ captureNetwork: false }));
    cap.install();
    expect(window.fetch).toBe(origFetch);
    cap.uninstall();
  });

  it('does not patch console when captureConsole: false', () => {
    const cap = new ObservabilityCapture(makeConfig({ captureConsole: false }));
    cap.install();
    expect(console.log).toBe(origConsoleLog);
    cap.uninstall();
  });

  it('does not patch onerror when captureErrors: false', () => {
    const cap = new ObservabilityCapture(makeConfig({ captureErrors: false }));
    cap.install();
    expect(window.onerror).toBe(origOnerror);
    cap.uninstall();
  });

  it('uninstall when captureErrors: false does NOT modify window.onerror', () => {
    const sentinel = vi.fn();
    window.onerror = sentinel;
    const cap = new ObservabilityCapture(makeConfig({ captureErrors: false }));
    cap.install();
    cap.uninstall();
    expect(window.onerror).toBe(sentinel);
  });
});

describe('ObservabilityCapture — fetch', () => {
  it('emits network-request on successful fetch', async () => {
    window.fetch = vi.fn().mockResolvedValue({
      status: 200,
      headers: { get: (_h: string) => null },
      clone: () => ({ text: () => Promise.resolve('') }),
    } as unknown as Response);

    const cap = new ObservabilityCapture(makeConfig());
    cap.install();
    await window.fetch('https://api.example.com/data');
    await Promise.resolve(); // flush microtask queue
    cap.uninstall();

    const ev = emitted.find((e: unknown) => (e as { type: string }).type === 'network-request') as {
      type: string; method: string; url: string; status: number; durationMs: number;
    } | undefined;
    expect(ev).toBeDefined();
    expect(ev!.method).toBe('GET');
    expect(ev!.url).toContain('api.example.com');
    expect(ev!.status).toBe(200);
    expect(typeof ev!.durationMs).toBe('number');
  });

  it('emits network-request with status 0 on fetch network error', async () => {
    window.fetch = vi.fn().mockRejectedValue(new Error('network error'));
    const cap = new ObservabilityCapture(makeConfig());
    cap.install();
    await window.fetch('https://example.com/fail').catch(() => {});
    cap.uninstall();

    const ev = emitted.find((e: unknown) => (e as { type: string }).type === 'network-request') as {
      status: number;
    } | undefined;
    expect(ev?.status).toBe(0);
  });

  it('suppresses requests matching ignoreNetworkUrls', async () => {
    window.fetch = vi.fn().mockResolvedValue({
      status: 200,
      headers: { get: () => null },
      clone: () => ({ text: () => Promise.resolve('') }),
    } as unknown as Response);

    const cap = new ObservabilityCapture(makeConfig({ ignoreNetworkUrls: [/analytics/] }));
    cap.install();
    await window.fetch('https://analytics.example.com/track');
    cap.uninstall();

    const ev = emitted.find((e: unknown) => (e as { type: string }).type === 'network-request');
    expect(ev).toBeUndefined();
  });
});

describe('ObservabilityCapture — console', () => {
  it('emits console event for each level', () => {
    const cap = new ObservabilityCapture(makeConfig());
    cap.install();
    console.log('hello');
    cap.uninstall();

    const ev = emitted.find((e: unknown) => (e as { type: string }).type === 'console') as {
      level: string; args: string[];
    } | undefined;
    expect(ev?.level).toBe('log');
    expect(ev?.args[0]).toBe('hello');
  });

  it('calls original console first (before emit)', () => {
    const calls: string[] = [];
    console.log = (...args: unknown[]) => calls.push(`orig:${args[0]}`);

    const cap = new ObservabilityCapture(makeConfig());
    cap.install();
    console.log('test');
    cap.uninstall();

    expect(calls[0]).toBe('orig:test');
    const consoleEv = emitted.find((e: unknown) => (e as { type: string }).type === 'console');
    expect(consoleEv).toBeDefined();
  });

  it('does NOT capture [reel] internal logs', () => {
    const cap = new ObservabilityCapture(makeConfig());
    cap.install();
    console.log('[reel] internal message');
    cap.uninstall();

    const ev = emitted.find((e: unknown) => (e as { type: string }).type === 'console');
    expect(ev).toBeUndefined();
  });

  it('suppresses logs matching ignoreConsolePatterns', () => {
    const cap = new ObservabilityCapture(makeConfig({ ignoreConsolePatterns: [/^\[analytics\]/] }));
    cap.install();
    console.log('[analytics] track page');
    cap.uninstall();

    const ev = emitted.find((e: unknown) => (e as { type: string }).type === 'console');
    expect(ev).toBeUndefined();
  });

  it('handles undefined args[0] without crashing', () => {
    const cap = new ObservabilityCapture(makeConfig());
    cap.install();
    expect(() => console.log(undefined)).not.toThrow();
    cap.uninstall();
  });
});

describe('ObservabilityCapture — errors', () => {
  it('emits error event from window.onerror', () => {
    const cap = new ObservabilityCapture(makeConfig());
    cap.install();
    window.onerror?.('Script error', 'bundle.js', 1, 2, new Error('Script error'));
    cap.uninstall();

    const ev = emitted.find((e: unknown) => (e as { type: string }).type === 'error') as {
      kind: string; message: string;
    } | undefined;
    expect(ev?.kind).toBe('onerror');
    expect(ev?.message).toContain('Script error');
  });

  it('deduplicates errors within errorCooldownMs', () => {
    const cap = new ObservabilityCapture(makeConfig({ errorCooldownMs: 5000 }));
    cap.install();
    window.onerror?.('Same error', 'a.js', 1, 0, new Error('Same error'));
    window.onerror?.('Same error', 'a.js', 1, 0, new Error('Same error'));
    cap.uninstall();

    const errorEvents = emitted.filter((e: unknown) => (e as { type: string }).type === 'error');
    expect(errorEvents).toHaveLength(1);
  });

  it('chains to original window.onerror handler', () => {
    const original = vi.fn().mockReturnValue(false);
    window.onerror = original;

    const cap = new ObservabilityCapture(makeConfig());
    cap.install();
    window.onerror?.('err', 'f.js', 1, 0, null as unknown as Error | undefined);
    cap.uninstall();

    expect(original).toHaveBeenCalledOnce();
  });
});
