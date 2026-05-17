export interface ClockOptions {
  getNow?: () => number;
  scheduleFrame?: (cb: () => void) => void;
}

export class ReplayClock {
  readonly #getNow: () => number;
  readonly #scheduleFrame: (cb: () => void) => void;
  readonly #maxCatchUpMs = 5000;

  #wallAnchor = 0;
  #sessionAnchor = 0;
  #speed = 1;
  #running = false;
  #tickFn: (() => void) | null = null;

  constructor(options: ClockOptions = {}) {
    this.#getNow = options.getNow ?? (() => performance.now());
    this.#scheduleFrame = options.scheduleFrame ?? ((cb) => requestAnimationFrame(cb));
  }

  get speed(): number { return this.#speed; }
  get running(): boolean { return this.#running; }

  getTime(): number {
    if (!this.#running) return this.#sessionAnchor;
    const maxWallDelta = this.#maxCatchUpMs / this.#speed; // convert session-time cap to wall-time units
    const effective = Math.min(this.#getNow(), this.#wallAnchor + maxWallDelta);
    return this.#sessionAnchor + (effective - this.#wallAnchor) * this.#speed;
  }

  play(): void {
    if (this.#running) return;
    this.#wallAnchor = this.#getNow();
    this.#running = true;
    this.#scheduleFrame(() => this.#tick());
  }

  pause(): void {
    if (!this.#running) return;
    this.#sessionAnchor = this.getTime();
    this.#running = false;
  }

  setSpeed(rate: number): void {
    this.#sessionAnchor = this.getTime();
    this.#wallAnchor = this.#getNow();
    this.#speed = rate;
  }

  setTime(ms: number): void {
    this.#sessionAnchor = ms;
    this.#wallAnchor = this.#getNow();
  }

  onTick(fn: () => void): void {
    this.#tickFn = fn;
  }

  #tick(): void {
    if (!this.#running) return;
    this.#tickFn?.();
    this.#scheduleFrame(() => this.#tick());
  }
}
