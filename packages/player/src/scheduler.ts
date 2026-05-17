import type { RecordingEvent } from '@reel/core';

export function hasTs(e: RecordingEvent): e is Extract<RecordingEvent, { ts: number }> {
  return 'ts' in e;
}

export interface SchedulerOptions {
  onEvent: (event: RecordingEvent) => void;
  onBuffering: () => void;
  onBufferingResolved: () => void;
  onEnded: () => void;
  lowWaterMs?: number;
}

export class Scheduler {
  readonly #opts: Required<SchedulerOptions>;
  #queue: RecordingEvent[] = [];
  #t0: number | null = null;
  #bufferedUntil = 0;
  #lastCurrentTime = 0;
  #exhausted = false;
  #buffering = false;

  constructor(opts: SchedulerOptions) {
    this.#opts = { lowWaterMs: 1000, ...opts };
  }

  getT0(): number | null { return this.#t0; }
  getBufferedUntil(): number { return this.#bufferedUntil; }

  setT0(t0: number): void { this.#t0 = t0; }

  push(events: RecordingEvent[], coveredUntilMs: number): void {
    // Establish t0 from first non-zero ts event if not yet set
    if (this.#t0 === null) {
      for (const e of events) {
        if (hasTs(e) && e.ts > 0) { this.#t0 = e.ts; break; }
      }
    }
    this.#queue.push(...events);
    if (coveredUntilMs > 0 && this.#t0 !== null) {
      const sessionUntil = coveredUntilMs - this.#t0;
      if (sessionUntil > this.#bufferedUntil) {
        this.#bufferedUntil = sessionUntil;
        // Check hysteresis exit while in buffering
        if (this.#buffering && this.#bufferedUntil >= this.#lastCurrentTime + this.#opts.lowWaterMs) {
          this.#buffering = false;
          this.#opts.onBufferingResolved();
        }
      }
    }
  }

  markExhausted(): void { this.#exhausted = true; }

  tick(currentTime: number): void {
    this.#lastCurrentTime = currentTime;
    while (this.#queue.length > 0) {
      const event = this.#queue[0]!;
      const sessionTime = hasTs(event) ? event.ts - (this.#t0 ?? 0) : 0;
      if (sessionTime > currentTime) break;
      this.#queue.shift();
      this.#opts.onEvent(event);
    }

    if (this.#queue.length === 0) {
      if (this.#exhausted) {
        this.#opts.onEnded();
      } else if (!this.#buffering) {
        this.#buffering = true;
        this.#opts.onBuffering();
      }
    }
  }

  reset(): void {
    this.#queue = [];
    this.#t0 = null;
    this.#bufferedUntil = 0;
    this.#lastCurrentTime = 0;
    this.#exhausted = false;
    this.#buffering = false;
  }
}
