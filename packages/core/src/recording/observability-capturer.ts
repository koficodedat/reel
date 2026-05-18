import { emit } from './emit.js';
import { redactUrl } from './privacy-utils.js';
import { smartStringify } from './smart-stringify.js';
import type { SessionRecorderConfig } from '../config/types.js';

const REEL_XHR = Symbol('reel');

function getBodySize(body: BodyInit | null | undefined): number | undefined {
  if (body == null) return undefined;
  if (typeof body === 'string') return new TextEncoder().encode(body).byteLength;
  if (body instanceof URLSearchParams) return new TextEncoder().encode(body.toString()).byteLength;
  if (body instanceof ArrayBuffer) return body.byteLength;
  if (ArrayBuffer.isView(body)) return body.byteLength;
  if (body instanceof Blob) return body.size;
  return undefined;
}

function extractTextBody(body: BodyInit | null | undefined): string | undefined {
  if (body == null) return undefined;
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof ArrayBuffer) { try { return new TextDecoder().decode(body); } catch { return undefined; } }
  if (ArrayBuffer.isView(body) && !(body instanceof DataView)) { try { return new TextDecoder().decode(body as ArrayBufferView); } catch { return undefined; } }
  return undefined;
}

function truncate(s: string | undefined, maxChars: number): string | undefined {
  if (s === undefined) return undefined;
  if (s.length <= maxChars) return s;
  return s.slice(0, maxChars) + '[truncated]';
}

function isTextContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const ct = contentType.toLowerCase().split(';')[0]!.trim();
  return ct.startsWith('text/') ||
    ct === 'application/json' ||
    ct === 'application/xml' ||
    ct === 'application/javascript' ||
    ct === 'application/x-www-form-urlencoded';
}

function getXHRResponseSize(xhr: XMLHttpRequest): number | undefined {
  const cl = xhr.getResponseHeader('Content-Length');
  if (cl) { const n = parseInt(cl, 10); if (Number.isFinite(n)) return n; }
  if (typeof xhr.response === 'string') return xhr.response.length;
  if (xhr.response instanceof ArrayBuffer) return xhr.response.byteLength;
  return undefined;
}

function getBodySize_fromHeader(res: Response): number | undefined {
  const cl = res.headers.get('Content-Length');
  if (cl) { const n = parseInt(cl, 10); if (Number.isFinite(n)) return n; }
  return undefined;
}

function normalizeInput(input: RequestInfo | URL): { url: string; method: string } {
  if (input instanceof Request) return { url: input.url, method: input.method.toUpperCase() };
  if (input instanceof URL) return { url: input.toString(), method: 'GET' };
  return { url: String(input), method: 'GET' };
}

function hashStr(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h) ^ s.charCodeAt(i);
  return (h >>> 0).toString(16);
}

export class ObservabilityCapture {
  readonly #config: SessionRecorderConfig;
  #installed = false;
  #origFetch: typeof window.fetch | null = null;
  #origXHROpen: typeof XMLHttpRequest.prototype.open | null = null;
  #origXHRSend: typeof XMLHttpRequest.prototype.send | null = null;
  #origConsole: Partial<Record<'log' | 'warn' | 'error' | 'info' | 'debug', typeof console.log>> = {};
  #origOnError: typeof window.onerror | undefined = undefined;
  #unhandledHandler: ((e: PromiseRejectionEvent) => void) | null = null;
  #errorMap = new Map<string, number>();

  constructor(config: SessionRecorderConfig) { this.#config = config; }

  install(): void {
    if (this.#installed) return;
    this.#installed = true;
    const obs = this.#config.observability;
    if (obs.captureNetwork) this.#installNetwork();
    if (obs.captureConsole) this.#installConsole();
    if (obs.captureErrors)  this.#installErrors();
  }

  uninstall(): void {
    if (!this.#installed) return;
    this.#installed = false;
    if (this.#origFetch !== null) {
      window.fetch = this.#origFetch;
      this.#origFetch = null;
    }
    if (this.#origXHROpen !== null) {
      XMLHttpRequest.prototype.open = this.#origXHROpen;
      this.#origXHROpen = null;
    }
    if (this.#origXHRSend !== null) {
      XMLHttpRequest.prototype.send = this.#origXHRSend;
      this.#origXHRSend = null;
    }
    for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) {
      if (this.#origConsole[level] !== undefined) {
        console[level] = this.#origConsole[level]!;
      }
    }
    this.#origConsole = {};
    if (this.#origOnError !== undefined) {
      window.onerror = this.#origOnError;
      this.#origOnError = undefined;
    }
    if (this.#unhandledHandler !== null) {
      window.removeEventListener('unhandledrejection', this.#unhandledHandler);
      this.#unhandledHandler = null;
    }
    this.#errorMap.clear();
  }

  #installNetwork(): void {
    const { captureRequestBodies, captureResponseBodies, networkBodyMaxBytes,
            ignoreNetworkUrls } = this.#config.observability;
    const { redactUrlParams, redactUrlParamsPattern } = this.#config.privacy;

    if (typeof window.fetch === 'function') {
      const origFetch = window.fetch;
      this.#origFetch = origFetch;

      window.fetch = async (input, init) => {
        const { url: rawUrl, method: baseMethod } = normalizeInput(input as RequestInfo | URL);
        const method = ((init?.method ?? baseMethod) || 'GET').toUpperCase();
        const url = redactUrl(new URL(rawUrl, location.href).toString(),
                              redactUrlParams, redactUrlParamsPattern);
        if (ignoreNetworkUrls.some(r => r.test(url))) return origFetch(input as RequestInfo | URL, init);
        const ts = performance.now();
        const reqBodySize = getBodySize(init?.body);
        const reqBody = captureRequestBodies ? extractTextBody(init?.body) : undefined;

        try {
          const res = await origFetch(input as RequestInfo | URL, init);
          const responseEndTs = performance.now();
          const durationMs = responseEndTs - ts;
          const contentType = res.headers.get('Content-Type');
          const resBodySize = getBodySize_fromHeader(res) ?? undefined;

          if (captureResponseBodies && isTextContentType(contentType)) {
            res.clone().text().then(text => {
              emit({ type: 'network-request', method, url, status: res.status,
                     ts, durationMs,
                     requestBodySize: reqBodySize,
                     responseBodySize: text.length,
                     requestBody: truncate(reqBody, networkBodyMaxBytes),
                     responseBody: truncate(text, networkBodyMaxBytes) });
            }).catch(() => {
              emit({ type: 'network-request', method, url, status: res.status,
                     ts, durationMs,
                     requestBodySize: reqBodySize,
                     responseBodySize: resBodySize });
            });
          } else {
            emit({ type: 'network-request', method, url, status: res.status,
                   ts, durationMs,
                   requestBodySize: reqBodySize,
                   responseBodySize: resBodySize,
                   requestBody: truncate(reqBody, networkBodyMaxBytes) });
          }
          return res;
        } catch (err) {
          emit({ type: 'network-request', method, url, status: 0,
                 ts, durationMs: performance.now() - ts });
          throw err;
        }
      };
    }

    if (typeof XMLHttpRequest !== 'undefined') {
      const origXHROpen = XMLHttpRequest.prototype.open;
      this.#origXHROpen = origXHROpen;

      const origXHRSend = XMLHttpRequest.prototype.send;
      this.#origXHRSend = origXHRSend;

      XMLHttpRequest.prototype.open = function(method: string, url: string | URL, async?: boolean, username?: string | null, password?: string | null) {
        const resolved = new URL(String(url), location.href).toString();
        const redacted = redactUrl(resolved, redactUrlParams, redactUrlParamsPattern);
        (this as unknown as Record<symbol, unknown>)[REEL_XHR] = {
          method: method.toUpperCase(),
          url: redacted,
          ignored: ignoreNetworkUrls.some(r => r.test(redacted)),
          ts: 0, reqBodySize: undefined, reqBody: undefined,
        };
        if (async === undefined) {
          return origXHROpen.call(this, method, url, true);
        }
        return origXHROpen.call(this, method, url, async, username, password);
      };

      XMLHttpRequest.prototype.send = function(body?: Document | XMLHttpRequestBodyInit | null) {
        const state = (this as unknown as Record<symbol, { method: string; url: string; ignored: boolean; ts: number; reqBodySize: number | undefined; reqBody: string | undefined }>)[REEL_XHR];
        if (state && !state.ignored) {
          state.ts = performance.now();
          state.reqBodySize = getBodySize(body as BodyInit | null | undefined);
          state.reqBody = captureRequestBodies ? extractTextBody(body as BodyInit | null | undefined) : undefined;

          this.addEventListener('loadend', () => {
            const durationMs = performance.now() - state.ts;
            const ct = this.getResponseHeader('Content-Type');
            const resBody = captureResponseBodies && isTextContentType(ct)
              ? truncate(this.responseText, networkBodyMaxBytes) : undefined;
            emit({ type: 'network-request',
                   method: state.method, url: state.url,
                   status: this.status,
                   ts: state.ts, durationMs,
                   requestBodySize: state.reqBodySize,
                   responseBodySize: resBody?.length ?? getXHRResponseSize(this),
                   requestBody: truncate(state.reqBody, networkBodyMaxBytes),
                   responseBody: resBody });
          });
        }
        return origXHRSend.call(this, body);
      };
    }
  }

  #installConsole(): void {
    const { ignoreConsolePatterns, consoleArgMaxChars } = this.#config.observability;
    for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) {
      const orig = console[level];
      this.#origConsole[level] = orig;
      console[level] = (...args: unknown[]) => {
        orig(...args);
        const first = String(args[0] ?? '');
        if (first.startsWith('[reel]')) return;
        if (ignoreConsolePatterns.some(r => r.test(first))) return;
        emit({
          type: 'console',
          level,
          args: args.map(a => smartStringify(a, 5, consoleArgMaxChars)),
          ts: performance.now(),
        });
      };
    }
  }

  #installErrors(): void {
    this.#origOnError = window.onerror;
    window.onerror = (message, source, lineno, colno, error) => {
      // Use message+source+lineno for dedup key (not error.stack, which varies per Error instance)
      this.#maybeEmitError('onerror', String(message ?? ''), source, lineno, colno,
                           error?.stack, String(message ?? '') + (source ?? '') + String(lineno ?? ''));
      return this.#origOnError?.(message as string, source, lineno, colno, error) ?? false;
    };

    this.#unhandledHandler = (e: PromiseRejectionEvent) => {
      const reason = e.reason;
      this.#maybeEmitError(
        'unhandledrejection',
        reason instanceof Error ? reason.message : String(reason ?? ''),
        undefined, undefined, undefined,
        reason instanceof Error ? reason.stack : undefined,
      );
    };
    window.addEventListener('unhandledrejection', this.#unhandledHandler);
  }

  #maybeEmitError(kind: 'onerror' | 'unhandledrejection', message: string,
                  source: string | undefined, lineno: number | undefined,
                  colno: number | undefined, stack: string | undefined,
                  dedupKey?: string): void {
    const key = dedupKey ?? (message + (stack ?? '').split('\n').filter(Boolean).slice(0, 3).join('\n'));
    const hash = hashStr(key);
    const now = performance.now();
    if (now - (this.#errorMap.get(hash) ?? -Infinity) < this.#config.observability.errorCooldownMs) return;
    this.#errorMap.set(hash, now);
    if (this.#errorMap.size > 500) {
      let pruned = 0;
      for (const k of this.#errorMap.keys()) {
        this.#errorMap.delete(k);
        if (++pruned >= 100) break;
      }
    }
    emit({ type: 'error', kind, message, source, lineno, colno, stack, ts: now });
  }
}
