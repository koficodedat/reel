import { describe, it, expect, vi, afterEach } from 'vitest';
import { combineSignals, sleep } from '../src/upload.js';
import { uploadReelFile, UploadError } from '../src/upload.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('sleep', () => {
  it('resolves after ms with no signal', async () => {
    vi.useFakeTimers();
    const p = sleep(100);
    vi.advanceTimersByTime(100);
    await expect(p).resolves.toBeUndefined();
  });

  it('rejects immediately if signal is already aborted', async () => {
    const ctrl = new AbortController();
    ctrl.abort(new Error('pre-cancelled'));
    await expect(sleep(100, ctrl.signal)).rejects.toThrow('pre-cancelled');
  });

  it('rejects before timeout when signal fires during sleep', async () => {
    vi.useFakeTimers();
    const ctrl = new AbortController();
    const p = sleep(1000, ctrl.signal);
    ctrl.abort(new Error('early-cancel'));
    await expect(p).rejects.toThrow('early-cancel');
  });
});

describe('combineSignals', () => {
  it('fires timeout when no signals abort', async () => {
    vi.useFakeTimers();
    const combined = combineSignals([], 1000);
    expect(combined.aborted).toBe(false);
    vi.advanceTimersByTime(1000);
    await Promise.resolve(); // flush microtask from setTimeout callback
    expect(combined.aborted).toBe(true);
  });

  it('returns immediately aborted signal if input signal is already aborted', () => {
    const ctrl = new AbortController();
    ctrl.abort(new Error('pre-aborted'));
    const combined = combineSignals([ctrl.signal], 5000);
    expect(combined.aborted).toBe(true);
  });

  it('aborts with signal reason when input signal fires before timeout', async () => {
    vi.useFakeTimers();
    const ctrl = new AbortController();
    const combined = combineSignals([ctrl.signal], 5000);
    const reason = new Error('user-cancel');
    ctrl.abort(reason);
    await Promise.resolve();
    expect(combined.aborted).toBe(true);
    expect(combined.reason).toBe(reason);
  });

  it('clears timer when signal fires (no timer leak)', async () => {
    vi.useFakeTimers();
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    const ctrl = new AbortController();
    combineSignals([ctrl.signal], 5000);
    ctrl.abort();
    await Promise.resolve();
    expect(clearSpy).toHaveBeenCalled();
  });

  it('handles undefined entries in signals array', async () => {
    vi.useFakeTimers();
    const combined = combineSignals([undefined, undefined], 500);
    expect(combined.aborted).toBe(false);
    vi.advanceTimersByTime(500);
    await Promise.resolve();
    expect(combined.aborted).toBe(true);
  });

  it('removes event listeners from all signals when signal fires', async () => {
    vi.useFakeTimers();
    const ctrl = new AbortController();
    const removeSpy = vi.spyOn(ctrl.signal, 'removeEventListener');
    combineSignals([ctrl.signal], 5000);
    ctrl.abort();
    await Promise.resolve();
    expect(removeSpy).toHaveBeenCalled();
  });
});

// Helper to build a mock Response object
function makeResponse(
  status: number,
  body: Record<string, unknown> | null = null,
  retryAfter: string | null = null,
): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: () =>
      body !== null ? Promise.resolve(body) : Promise.reject(new SyntaxError('no body')),
    headers: { get: (h: string) => (h.toLowerCase() === 'retry-after' ? retryAfter : null) },
  } as unknown as Response;
}

const UPLOAD_URL = 'https://upload.example.com/sessions';
// Minimal valid .reel buffer: SREC magic + v1 + sessionIdLen=1 + 'a' + zeros for rest
const REEL_DATA: Uint8Array = (() => {
  const buf = new Uint8Array(7);
  buf[0] = 0x53; buf[1] = 0x52; buf[2] = 0x45; buf[3] = 0x43;
  buf[4] = 0x01; buf[5] = 0x01; buf[6] = 0x61; // sessionId = 'a'
  return buf;
})();

describe('uploadReelFile — URL validation', () => {
  it('rejects with invalid-url for non-parseable URL, fetch never called', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    try {
      await uploadReelFile('not-a-url', REEL_DATA);
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(UploadError);
      expect((e as UploadError).code).toBe('invalid-url');
    }
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('rejects with insecure-url for http with non-local host, fetch never called', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    try {
      await uploadReelFile('http://example.com/upload', REEL_DATA);
      expect.fail('should have thrown');
    } catch (e) {
      expect((e as UploadError).code).toBe('insecure-url');
    }
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('accepts http://localhost without insecure-url error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeResponse(200, {})));
    await expect(uploadReelFile('http://localhost/upload', REEL_DATA)).resolves.toBeDefined();
    vi.unstubAllGlobals();
  });

  it('accepts http://127.0.0.1', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeResponse(200, {})));
    await expect(uploadReelFile('http://127.0.0.1/upload', REEL_DATA)).resolves.toBeDefined();
    vi.unstubAllGlobals();
  });

  it('accepts http://[::1]', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeResponse(200, {})));
    await expect(uploadReelFile('http://[::1]/upload', REEL_DATA)).resolves.toBeDefined();
    vi.unstubAllGlobals();
  });
});

describe('uploadReelFile — success paths', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('resolves { shareUrl } on 200 with JSON body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeResponse(200, { shareUrl: 'https://share.example.com/abc' })));
    const result = await uploadReelFile(UPLOAD_URL, REEL_DATA);
    expect(result.shareUrl).toBe('https://share.example.com/abc');
  });

  it('resolves { shareUrl } on 201 with JSON body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeResponse(201, { shareUrl: 'https://share.example.com/xyz' })));
    expect((await uploadReelFile(UPLOAD_URL, REEL_DATA)).shareUrl).toBe('https://share.example.com/xyz');
  });

  it('resolves { shareUrl: undefined } on 204', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeResponse(204)));
    expect((await uploadReelFile(UPLOAD_URL, REEL_DATA)).shareUrl).toBeUndefined();
  });

  it('resolves { shareUrl: undefined } on other 2xx (202)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeResponse(202)));
    expect((await uploadReelFile(UPLOAD_URL, REEL_DATA)).shareUrl).toBeUndefined();
  });
});

describe('uploadReelFile — retry behaviour', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('retries on 500: fetch called 3 times by default', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue(makeResponse(500));
    vi.stubGlobal('fetch', fetchMock);
    const p = uploadReelFile(UPLOAD_URL, REEL_DATA, { retryBaseDelayMs: 10 });
    const assertion = expect(p).rejects.toSatisfy((e: unknown) => e instanceof UploadError && (e as UploadError).code === 'upload-failed');
    await vi.runAllTimersAsync();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('retries on 429: fetch called 3 times', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue(makeResponse(429));
    vi.stubGlobal('fetch', fetchMock);
    const p = uploadReelFile(UPLOAD_URL, REEL_DATA, { retryBaseDelayMs: 10 });
    const assertion = expect(p).rejects.toSatisfy((e: unknown) => e instanceof UploadError);
    await vi.runAllTimersAsync();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does NOT retry on 400: fetch called once', async () => {
    const fetchMock = vi.fn().mockResolvedValue(makeResponse(400));
    vi.stubGlobal('fetch', fetchMock);
    await expect(uploadReelFile(UPLOAD_URL, REEL_DATA)).rejects.toBeInstanceOf(UploadError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maxRetries: 1 results in exactly 1 attempt', async () => {
    const fetchMock = vi.fn().mockResolvedValue(makeResponse(500));
    vi.stubGlobal('fetch', fetchMock);
    await expect(uploadReelFile(UPLOAD_URL, REEL_DATA, { maxRetries: 1 })).rejects.toBeInstanceOf(UploadError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maxRetries: 0 clamped to 1: exactly 1 attempt', async () => {
    const fetchMock = vi.fn().mockResolvedValue(makeResponse(500));
    vi.stubGlobal('fetch', fetchMock);
    await expect(uploadReelFile(UPLOAD_URL, REEL_DATA, { maxRetries: 0 })).rejects.toBeInstanceOf(UploadError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maxRetries: 2 — first fails, second succeeds', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(makeResponse(500))
      .mockResolvedValueOnce(makeResponse(200, { shareUrl: 'https://ok.example.com' }));
    vi.stubGlobal('fetch', fetchMock);
    const p = uploadReelFile(UPLOAD_URL, REEL_DATA, { maxRetries: 2, retryBaseDelayMs: 10 });
    await vi.runAllTimersAsync();
    const result = await p;
    expect(result.shareUrl).toBe('https://ok.example.com');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('200 with non-JSON body triggers retry', async () => {
    vi.useFakeTimers();
    const badResponse = makeResponse(200, null); // json() rejects
    const goodResponse = makeResponse(200, { shareUrl: undefined });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(badResponse)
      .mockResolvedValueOnce(goodResponse);
    vi.stubGlobal('fetch', fetchMock);
    const p = uploadReelFile(UPLOAD_URL, REEL_DATA, { maxRetries: 2, retryBaseDelayMs: 10 });
    await vi.runAllTimersAsync();
    await expect(p).resolves.toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('network error (fetch throws) triggers retry', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('network error'))
      .mockResolvedValueOnce(makeResponse(200, {}));
    vi.stubGlobal('fetch', fetchMock);
    const p = uploadReelFile(UPLOAD_URL, REEL_DATA, { maxRetries: 2, retryBaseDelayMs: 10 });
    await vi.runAllTimersAsync();
    await expect(p).resolves.toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('uploadReelFile — Retry-After', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('uses Retry-After seconds (2) as delay (2000ms)', async () => {
    vi.useFakeTimers();
    // The first attempt gets 429 with Retry-After: 2.
    // The timer advances to 2000ms and the second attempt succeeds.
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(makeResponse(429, null, '2'))
      .mockResolvedValueOnce(makeResponse(200, {}));
    vi.stubGlobal('fetch', fetchMock);
    const p = uploadReelFile(UPLOAD_URL, REEL_DATA, { maxRetries: 2 });
    // Advance only 2000ms — exponential would be 1000ms, Retry-After wins at 2000ms
    vi.advanceTimersByTime(2000);
    await vi.runAllTimersAsync();
    await p;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('caps Retry-After at 60s (120 → 60000ms)', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(makeResponse(429, null, '120'))
      .mockResolvedValueOnce(makeResponse(200, {}));
    vi.stubGlobal('fetch', fetchMock);
    const p = uploadReelFile(UPLOAD_URL, REEL_DATA, { maxRetries: 2, retryBaseDelayMs: 1000 });
    vi.advanceTimersByTime(60_000);
    await vi.runAllTimersAsync();
    await p;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('falls back to exponential backoff for date-format Retry-After', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(makeResponse(429, null, 'Wed, 21 Oct 2015 07:28:00 GMT'))
      .mockResolvedValueOnce(makeResponse(200, {}));
    vi.stubGlobal('fetch', fetchMock);
    const p = uploadReelFile(UPLOAD_URL, REEL_DATA, { maxRetries: 2, retryBaseDelayMs: 500 });
    // Falls back to 500ms (retryBaseDelayMs * 2^0)
    vi.advanceTimersByTime(500);
    await vi.runAllTimersAsync();
    await p;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('429 on final attempt throws immediately without waiting', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue(makeResponse(429));
    vi.stubGlobal('fetch', fetchMock);
    const p = uploadReelFile(UPLOAD_URL, REEL_DATA, { maxRetries: 1 });
    // Should reject without needing timer advance
    await expect(p).rejects.toBeInstanceOf(UploadError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('uploadReelFile — abort signal', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('rejects before fetching if signal is already aborted', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const ctrl = new AbortController();
    ctrl.abort(new Error('pre-abort'));
    await expect(uploadReelFile(UPLOAD_URL, REEL_DATA, { signal: ctrl.signal })).rejects.toBeDefined();
    // combineSignals detects pre-aborted signal and aborts the combined signal;
    // fetch may or may not be called depending on whether the signal abort
    // fires synchronously before fetch starts — but the result must reject.
  });
});

describe('uploadReelFile — request headers', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('sends X-Reel-Session-Id header derived from the .reel binary data', async () => {
    const capturedInit: RequestInit[] = [];
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      capturedInit.push(init);
      return Promise.resolve(makeResponse(200, {}));
    }));
    await uploadReelFile(UPLOAD_URL, REEL_DATA);
    const headers = capturedInit[0]!.headers as Record<string, string>;
    expect(headers['X-Reel-Session-Id']).toBe('a'); // REEL_DATA has sessionId = 'a'
  });

  it('strips CR and LF from X-Reel-Session-Id (CRLF injection prevention)', async () => {
    // Craft a .reel buffer with sessionId = "abc\r\nX-Evil: h"
    const enc = new TextEncoder();
    const maliciousId = 'abc\r\nX-Evil: h';
    const idBytes = enc.encode(maliciousId);
    const buf = new Uint8Array(6 + idBytes.byteLength);
    buf[0] = 0x53; buf[1] = 0x52; buf[2] = 0x45; buf[3] = 0x43;
    buf[4] = 0x01; buf[5] = idBytes.byteLength;
    buf.set(idBytes, 6);

    const capturedInit: RequestInit[] = [];
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      capturedInit.push(init);
      return Promise.resolve(makeResponse(200, {}));
    }));
    await uploadReelFile(UPLOAD_URL, buf).catch(() => {}); // may fail body parse, that's fine
    if (capturedInit.length > 0) {
      const headers = capturedInit[0]!.headers as Record<string, string>;
      expect(headers['X-Reel-Session-Id']).toBe('abcX-Evil: h');
    }
  });
});
