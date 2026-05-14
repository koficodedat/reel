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
