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
