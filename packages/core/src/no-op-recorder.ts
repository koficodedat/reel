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
  setLogLevel(_level: string): void { }
  track(_name: string, _data?: unknown): void { }
  on(_event: string, _handler: (...args: unknown[]) => void): this { return this; }
  off(_event: string, _handler: (...args: unknown[]) => void): this { return this; }
  exportSession(_sessionId: string): Promise<Uint8Array> {
    return Promise.reject(new Error('ReelError: no-op'));
  }
  uploadSession(_sessionId: string): Promise<{ shareUrl?: string }> {
    return Promise.reject(new Error('ReelError: no-op'));
  }
  getStats() {
    return {
      state: 'idle' as const,
      sessionId: null,
      startTs: null,
      startAt: null,
      durationMs: 0,
      eventCount: 0,
      eventCountByType: {} as Record<string, number>,
      workerStatus: 'unknown' as const,
      workerLastHeartbeatTs: null,
      storageQuotaUsed: null,
      storageQuotaTotal: null,
      storageQuotaCheckedAt: null,
    };
  }
}
