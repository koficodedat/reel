export class UploadError extends Error {
  readonly code: 'upload-failed' | 'invalid-url' | 'insecure-url' | 'upload-in-progress';
  readonly detail?: { attempts?: number; status?: number; cause?: unknown };

  constructor(
    code: UploadError['code'],
    detail?: UploadError['detail'],
  ) {
    super(`UploadError: ${code}`);
    this.name = 'UploadError';
    this.code = code;
    this.detail = detail;
  }
}

export type UploadResult = { shareUrl?: string };
export type UploadOptions = {
  maxRetries?:       number;
  retryBaseDelayMs?: number;
  timeoutMs?:        number;
  signal?:           AbortSignal;
};

export function combineSignals(
  signals: (AbortSignal | undefined)[],
  timeoutMs: number,
): AbortSignal {
  const controller = new AbortController();
  const handlers: Array<[AbortSignal, () => void]> = [];

  const cleanup = (): void => {
    clearTimeout(timer);
    for (const [sig, fn] of handlers) sig.removeEventListener('abort', fn);
  };

  const timer = setTimeout(() => {
    cleanup();
    controller.abort(new DOMException('TimeoutError', 'TimeoutError'));
  }, timeoutMs);

  for (const sig of signals) {
    if (!sig) continue;
    if (sig.aborted) { cleanup(); controller.abort(sig.reason); return controller.signal; }
    const fn = (): void => { cleanup(); controller.abort(sig.reason); };
    handlers.push([sig, fn]);
    sig.addEventListener('abort', fn, { once: true });
  }

  return controller.signal;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => { clearTimeout(timer); reject(signal.reason); },
      { once: true },
    );
  });
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function extractSessionId(data: Uint8Array): string {
  // Reads sessionId from the binary at layout offset: 4(magic)+1(ver)+1(len)+sessionId
  if (data.byteLength < 6) return '';
  const len = data[5]!;
  if (data.byteLength < 6 + len) return '';
  return new TextDecoder().decode(data.subarray(6, 6 + len));
}

export async function uploadReelFile(
  url: string,
  data: Uint8Array,
  opts: UploadOptions = {},
): Promise<UploadResult> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UploadError('invalid-url');
  }

  if (parsed.protocol === 'http:' && !LOCAL_HOSTS.has(parsed.hostname)) {
    throw new UploadError('insecure-url');
  }

  const maxRetries  = Math.max(1, opts.maxRetries ?? 3);
  const baseDelayMs = opts.retryBaseDelayMs ?? 1000;
  const timeoutMs   = opts.timeoutMs ?? 30_000;
  // Strip CRLF: some HTTP servers fold long headers and may inject \r\n into
  // the reflected session-id value; strip defensively before using as a header value.
  const sessionId   = extractSessionId(data).replace(/[\r\n]/g, '');

  let lastError: UploadError = new UploadError('upload-failed', { attempts: maxRetries });

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const combined = combineSignals([opts.signal], timeoutMs);

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type':      'application/octet-stream',
          'X-Reel-Session-Id': sessionId,
        },
        body: data as unknown as BodyInit,
        signal: combined,
      });
    } catch (err) {
      lastError = new UploadError('upload-failed', { attempts: attempt + 1, cause: err });
      if (attempt < maxRetries - 1) {
        const delay = baseDelayMs * Math.pow(2, attempt);
        try { await sleep(delay, opts.signal); } catch { throw lastError; }
        continue;
      }
      break;
    }

    const { status } = response;

    if (status === 200 || status === 201) {
      let shareUrl: string | undefined;
      try {
        const body = await response.json() as Record<string, unknown>;
        shareUrl = typeof body.shareUrl === 'string' ? body.shareUrl : undefined;
      } catch {
        // JSON parse failure — retryable
        lastError = new UploadError('upload-failed', { attempts: attempt + 1, status });
        if (attempt < maxRetries - 1) {
          const delay = baseDelayMs * Math.pow(2, attempt);
          try { await sleep(delay, opts.signal); } catch { throw lastError; }
          continue;
        }
        break;
      }
      return { shareUrl };
    }

    if (status >= 200 && status < 300) {
      return { shareUrl: undefined }; // 204 and other 2xx
    }

    if (status === 429 || status >= 500) {
      lastError = new UploadError('upload-failed', { attempts: attempt + 1, status });
      if (attempt < maxRetries - 1) {
        let delay: number;
        if (status === 429) {
          const retryAfter = response.headers.get('Retry-After');
          const seconds = parseInt(retryAfter ?? '', 10);
          delay = Number.isFinite(seconds)
            ? Math.min(Math.max(0, seconds * 1000), 60_000)
            : baseDelayMs * Math.pow(2, attempt);
        } else {
          delay = baseDelayMs * Math.pow(2, attempt);
        }
        try { await sleep(delay, opts.signal); } catch { throw lastError; }
        continue;
      }
      break; // final attempt — fall through to throw
    }

    // 4xx (except 429) — non-retryable
    throw new UploadError('upload-failed', { attempts: attempt + 1, status });
  }

  throw lastError;
}
