import { ReplayClock } from './clock.js';
import { Scheduler, hasTs } from './scheduler.js';
import { DomReplayer } from './dom-replayer.js';
import { createIframe, initDoc } from './iframe.js';
import { CoalesceBuffer, applyCoalesceOrder } from './coalesce.js';
import type { RecordingEvent, NetworkRequestEvent, ConsoleEvent, ErrorEvent_, CustomEvent_ } from '@reel/core';

// ── Worker → player message protocol ─────────────────────────────────────────

type WReadyMsg       = { type: 'ready' };
type WSessionMetaMsg = { type: 'session-meta'; lastChunkIndex: number; startedAt: number; stoppedAt?: number; url: string };
type WEventsMsg      = {
  type: 'events';
  events: RecordingEvent[];
  chunkIndex: number;
  coveredUntilMs: number;
  blobs?: Array<{ hashHi: number; hashLo: number; width: number; height: number; data: ArrayBuffer }>;
};
type WExhaustedMsg   = { type: 'exhausted' };
type WErrorMsg       = { type: 'error'; message: string };
type OutMsg = WReadyMsg | WSessionMetaMsg | WEventsMsg | WExhaustedMsg | WErrorMsg;

export type PlayerState =
  | 'loading' | 'ready' | 'playing' | 'paused'
  | 'buffering' | 'ended' | 'error' | 'destroyed';

export type SessionRef = { sessionId: string };

export interface PlayerConfig {
  session: SessionRef;
  prefetchChunks?: number;
  speed?: number;
  ResizeObserverCtor?: typeof ResizeObserver;
}

export interface PlayerStats {
  state: PlayerState;
  currentTime: number;
  duration: number;
  speed: number;
  bufferedUntil: number;
  startedUrl: string;
}

export type WithSessionTime<T> = T & { sessionTime: number };
export type NetworkRequestEventUI = WithSessionTime<NetworkRequestEvent>;
export type ConsoleEventUI        = WithSessionTime<ConsoleEvent>;
export type AppErrorEventUI       = WithSessionTime<ErrorEvent_>;
export type CustomEventUI         = WithSessionTime<CustomEvent_>;
export type NavigationEventUI     = { url: string; method: 'push' | 'replace' | 'pop'; sessionTime: number };
export type InteractionEvent      = { type: 'click' | 'scroll' | 'input'; target: string; sessionTime: number };

export interface Player {
  play(): void;
  pause(): void;
  seek(ms: number): Promise<{ cancelled?: true }>;
  setSpeed(rate: number): void;
  prefetch(fromMs: number, toMs: number): void;
  getState(): PlayerState;
  getStats(): PlayerStats;
  // data events (with sessionTime)
  on(event: 'network-request', handler: (e: NetworkRequestEventUI)  => void): this;
  on(event: 'console',         handler: (e: ConsoleEventUI)         => void): this;
  on(event: 'app-error',       handler: (e: AppErrorEventUI)        => void): this;
  on(event: 'custom',          handler: (e: CustomEventUI)          => void): this;
  // interaction / navigation
  on(event: 'navigation',      handler: (e: NavigationEventUI)      => void): this;
  on(event: 'interaction',     handler: (e: InteractionEvent)       => void): this;
  // transport
  on(event: 'play',            handler: () => void): this;
  on(event: 'pause',           handler: () => void): this;
  on(event: 'buffering',       handler: () => void): this;
  on(event: 'buffering-resolved', handler: () => void): this;
  on(event: 'ended',           handler: () => void): this;
  on(event: 'ready',           handler: () => void): this;
  on(event: 'seeked',          handler: (e: { currentTime: number }) => void): this;
  // internal error
  on(event: 'error',           handler: (err: Error) => void): this;
  on(event: string,            handler: (...args: unknown[]) => void): this;
  // off mirrors
  off(event: 'network-request', handler: (e: NetworkRequestEventUI)  => void): this;
  off(event: 'console',         handler: (e: ConsoleEventUI)         => void): this;
  off(event: 'app-error',       handler: (e: AppErrorEventUI)        => void): this;
  off(event: 'custom',          handler: (e: CustomEventUI)          => void): this;
  off(event: 'navigation',      handler: (e: NavigationEventUI)      => void): this;
  off(event: 'interaction',     handler: (e: InteractionEvent)       => void): this;
  off(event: 'play',            handler: () => void): this;
  off(event: 'pause',           handler: () => void): this;
  off(event: 'buffering',       handler: () => void): this;
  off(event: 'buffering-resolved', handler: () => void): this;
  off(event: 'ended',           handler: () => void): this;
  off(event: 'ready',           handler: () => void): this;
  off(event: 'seeked',          handler: (e: { currentTime: number }) => void): this;
  off(event: 'error',           handler: (err: Error) => void): this;
  off(event: string,            handler: (...args: unknown[]) => void): this;
  destroy(): void;
}

export function createPlayer(container: HTMLElement, config: PlayerConfig): Player {
  const prefetchChunks = config.prefetchChunks ?? 2;
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  // Start in 'loading' — waiting for worker 'ready' message
  let state: PlayerState = 'loading';
  let t0: number | null = null;
  let duration = 0;
  let sessionUrl = '';
  let seekInProgress = false;

  const { iframe, destroy: destroyIframe } =
    createIframe(container, config.ResizeObserverCtor);

  function emit(event: string, ...args: unknown[]): void {
    listeners.get(event)?.forEach(h => h(...args));
  }

  function setState(s: PlayerState): void { state = s; }

  function assertAlive(): void {
    if (state === 'destroyed') throw new Error('player destroyed');
    if (state === 'error') throw new Error('player error');
  }

  // ── Scheduler ───────────────────────────────────────────────────────────────

  const scheduler = new Scheduler({
    onEvent(event) {
      try {
        replayer.apply(event, sessionUrl);
      } catch (err) {
        setState('error');
        emit('error', err instanceof Error ? err : new Error(String(err)));
      }
    },
    onBuffering() {
      if (state !== 'playing') return;
      setState('buffering');
      clock.pause();
      emit('buffering');
    },
    onBufferingResolved() {
      if (state !== 'buffering') return;
      setState('playing');
      clock.play();
      emit('buffering-resolved');
    },
    onEnded() {
      setState('ended');
      clock.pause();
      emit('ended');
    },
  });

  // ── Clock ────────────────────────────────────────────────────────────────────

  const clock = new ReplayClock();
  clock.onTick(() => {
    if (state !== 'playing') return;
    scheduler.tick(clock.getTime());
  });

  // ── DomReplayer ───────────────────────────────────────────────────────────────

  const replayer = new DomReplayer({
    iframe,
    container,
    ResizeObserverCtor: config.ResizeObserverCtor,
    onNavigation(url, method, _ts) {
      if (seekInProgress) return;
      emit('navigation', { url, method, sessionTime: clock.getTime() });
    },
    onNetworkRequest(event) {
      if (seekInProgress) return;
      emit('network-request', { ...event, sessionTime: clock.getTime() });
    },
    onConsole(event) {
      if (seekInProgress) return;
      emit('console', { ...event, sessionTime: clock.getTime() });
    },
    onAppError(event) {
      if (seekInProgress) return;
      emit('app-error', { ...event, sessionTime: clock.getTime() }); // recorded as 'error'; surfaced as 'app-error' to avoid collision with internal player failures
    },
    onCustom(event) {
      if (seekInProgress) return;
      emit('custom', { ...event, sessionTime: clock.getTime() });
    },
    onInteraction(type, target, _ts) {
      if (seekInProgress) return;
      emit('interaction', { type, target, sessionTime: clock.getTime() });
    },
  });

  // ── Worker ────────────────────────────────────────────────────────────────────

  const worker = new Worker(
    new URL('./worker/player-worker.ts', import.meta.url),
    { type: 'module' },
  );

  // Active message handler — swapped during seek
  let activeHandler: ((e: MessageEvent) => void) | null = null;
  // Cancel callback for any in-flight seek
  let cancelSeek: (() => void) | null = null;

  function setHandler(fn: (e: MessageEvent) => void): void {
    if (activeHandler !== null) {
      // Worker extends EventTarget but TS's typed overloads require `(this: Worker, ev: MessageEvent) => any`.
      // Casting to EventTarget uses the generic overload to accept our `(e: MessageEvent) => void` handler.
      (worker as unknown as EventTarget).removeEventListener('message', activeHandler as EventListenerOrEventListenerObject);
    }
    activeHandler = fn;
    (worker as unknown as EventTarget).addEventListener('message', fn as EventListenerOrEventListenerObject);
  }

  let readyTimeout: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    setState('error');
    worker.terminate();
    emit('error', new Error('worker init timeout'));
  }, 5000);

  function mainHandler(e: MessageEvent): void {
    const msg = e.data as OutMsg;

    if (msg.type === 'ready') {
      if (readyTimeout !== null) { clearTimeout(readyTimeout); readyTimeout = null; }
      worker.postMessage({ type: 'init', sessionId: config.session.sessionId, prefetchChunks });
      // Stay in 'loading' — waiting for events with full-snapshot
      return;
    }

    if (msg.type === 'session-meta') {
      if (msg.url) sessionUrl = msg.url;
      if (msg.stoppedAt !== undefined && msg.stoppedAt > msg.startedAt) {
        duration = Math.max(duration, msg.stoppedAt - msg.startedAt);
      }
      return;
    }

    if (msg.type === 'events') {
      if (msg.blobs) {
        for (const blob of msg.blobs) {
          if (blob.data.byteLength !== blob.width * blob.height * 4) {
            console.warn('[reel] corrupt blob dimensions, skipping', blob.hashHi, blob.hashLo);
            continue;
          }
          replayer.cacheBlob(`${blob.hashHi}:${blob.hashLo}`, new ImageData(new Uint8ClampedArray(blob.data), blob.width, blob.height));
        }
      }
      if (state === 'loading' && msg.events.some(ev => ev.type === 'full-snapshot')) {
        scheduler.push(msg.events, msg.coveredUntilMs);
        if (t0 === null) t0 = scheduler.getT0();
        if (msg.coveredUntilMs > 0 && t0 !== null) duration = Math.max(duration, msg.coveredUntilMs - t0);
        scheduler.tick(0);
        setState('ready');
        emit('ready');
      } else {
        scheduler.push(msg.events, msg.coveredUntilMs);
        if (t0 === null) t0 = scheduler.getT0();
        if (msg.coveredUntilMs > 0 && t0 !== null) duration = Math.max(duration, msg.coveredUntilMs - t0);
      }

      worker.postMessage({ type: 'consumed', chunkIndex: msg.chunkIndex });
      return;
    }

    if (msg.type === 'exhausted') {
      scheduler.markExhausted();
      if (state === 'playing' || state === 'buffering') {
        scheduler.tick(clock.getTime());
      }
      return;
    }

    if (msg.type === 'error') {
      if (state === 'destroyed') return;
      setState('error');
      emit('error', new Error(msg.message));
    }
  }

  setHandler(mainHandler);

  // ── Public API ────────────────────────────────────────────────────────────────

  type PlayerHandler =
    | ((e: NetworkRequestEventUI) => void)
    | ((e: ConsoleEventUI) => void)
    | ((e: AppErrorEventUI) => void)
    | ((e: CustomEventUI) => void)
    | ((e: NavigationEventUI) => void)
    | ((e: InteractionEvent) => void)
    | ((e: { currentTime: number }) => void)
    | ((err: Error) => void)
    | (() => void)
    | ((...args: unknown[]) => void);

  function on(event: 'network-request', handler: (e: NetworkRequestEventUI)  => void): Player;
  function on(event: 'console',         handler: (e: ConsoleEventUI)         => void): Player;
  function on(event: 'app-error',       handler: (e: AppErrorEventUI)        => void): Player;
  function on(event: 'custom',          handler: (e: CustomEventUI)          => void): Player;
  function on(event: 'navigation',      handler: (e: NavigationEventUI)      => void): Player;
  function on(event: 'interaction',     handler: (e: InteractionEvent)       => void): Player;
  function on(event: 'play',            handler: () => void): Player;
  function on(event: 'pause',           handler: () => void): Player;
  function on(event: 'buffering',       handler: () => void): Player;
  function on(event: 'buffering-resolved', handler: () => void): Player;
  function on(event: 'ended',           handler: () => void): Player;
  function on(event: 'ready',           handler: () => void): Player;
  function on(event: 'seeked',          handler: (e: { currentTime: number }) => void): Player;
  function on(event: 'error',           handler: (err: Error) => void): Player;
  function on(event: string,            handler: (...args: unknown[]) => void): Player;
  function on(event: string, handler: PlayerHandler): Player {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event)!.add(handler as (...args: unknown[]) => void);
    return player;
  }

  function off(event: 'network-request', handler: (e: NetworkRequestEventUI)  => void): Player;
  function off(event: 'console',         handler: (e: ConsoleEventUI)         => void): Player;
  function off(event: 'app-error',       handler: (e: AppErrorEventUI)        => void): Player;
  function off(event: 'custom',          handler: (e: CustomEventUI)          => void): Player;
  function off(event: 'navigation',      handler: (e: NavigationEventUI)      => void): Player;
  function off(event: 'interaction',     handler: (e: InteractionEvent)       => void): Player;
  function off(event: 'play',            handler: () => void): Player;
  function off(event: 'pause',           handler: () => void): Player;
  function off(event: 'buffering',       handler: () => void): Player;
  function off(event: 'buffering-resolved', handler: () => void): Player;
  function off(event: 'ended',           handler: () => void): Player;
  function off(event: 'ready',           handler: () => void): Player;
  function off(event: 'seeked',          handler: (e: { currentTime: number }) => void): Player;
  function off(event: 'error',           handler: (err: Error) => void): Player;
  function off(event: string,            handler: (...args: unknown[]) => void): Player;
  function off(event: string, handler: PlayerHandler): Player {
    listeners.get(event)?.delete(handler as (...args: unknown[]) => void);
    return player;
  }

  const player: Player = {
    play(): void {
      if (state === 'loading' || state === 'ended') return;
      assertAlive();
      if (state === 'playing') return;
      setState('playing');
      clock.play();
      emit('play');
    },

    pause(): void {
      if (state === 'loading' || state === 'ended') return;
      assertAlive();
      if (state === 'paused') return;
      if (state === 'buffering') { setState('paused'); emit('pause'); return; }
      setState('paused');
      clock.pause();
      emit('pause');
    },

    async seek(ms: number): Promise<{ cancelled?: true }> {
      assertAlive();
      if (!Number.isFinite(ms)) throw new TypeError('seek ms must be finite');
      ms = Math.max(0, Math.min(ms, duration));

      // Cancel any pending seek immediately
      if (cancelSeek !== null) {
        const cancel = cancelSeek;
        cancelSeek = null;
        cancel();
      }

      setState('loading');
      scheduler.reset();
      clock.pause();
      worker.postMessage({ type: 'seek' });

      initDoc(iframe);

      return new Promise<{ cancelled?: true }>((resolve, reject) => {
        const coalesce = new CoalesceBuffer();
        let targetReached = false;
        let settled = false;

        function finish(result: { cancelled?: true }): void {
          if (settled) return;
          settled = true;
          resolve(result);
        }

        function failSeek(err: Error): void {
          if (settled) return;
          settled = true;
          reject(err);
        }

        // Register cancellation hook so a subsequent seek can cancel this one
        cancelSeek = () => {
          setHandler(mainHandler);
          finish({ cancelled: true });
        };

        function completeSeek(): void {
          cancelSeek = null;
          setHandler(mainHandler);
          const ordered = applyCoalesceOrder(coalesce);
          seekInProgress = true;
          for (const ev of ordered) {
            try {
              replayer.apply(ev, sessionUrl);
            } catch (err) {
              seekInProgress = false;
              setState('error');
              const error = err instanceof Error ? err : new Error(String(err));
              emit('error', error);
              failSeek(error);
              return;
            }
          }
          seekInProgress = false;
          clock.setTime(ms);
          scheduler.reset();
          setState('ready');
          emit('seeked', { currentTime: ms });
          finish({});
        }

        // True once we've received at least one 'events' message from the seek
        // pump. An 'exhausted' before any events is a stale message from a
        // pre-seek pumpChunks triggered by the 'consumed' we sent for the
        // last chunk before seek started.
        let seekEventsReceived = false;

        function seekHandler(e: MessageEvent): void {
          const msg = e.data as OutMsg;

          if (msg.type === 'events') {
            seekEventsReceived = true;
            worker.postMessage({ type: 'consumed', chunkIndex: msg.chunkIndex });
            if (msg.blobs) {
              for (const blob of msg.blobs) {
                if (blob.data.byteLength !== blob.width * blob.height * 4) {
                  console.warn('[reel] corrupt blob dimensions, skipping', blob.hashHi, blob.hashLo);
                  continue;
                }
                replayer.cacheBlob(`${blob.hashHi}:${blob.hashLo}`, new ImageData(new Uint8ClampedArray(blob.data), blob.width, blob.height));
              }
            }

            if (!targetReached) {
              for (const ev of msg.events) {
                const sessionTime = t0 !== null && hasTs(ev) ? ev.ts - t0 : 0;
                if (sessionTime <= ms) {
                  coalesce.push(ev);
                } else {
                  targetReached = true;
                  break;
                }
              }
            }

            if (targetReached) {
              completeSeek();
            }
            return;
          }

          if (msg.type === 'exhausted') {
            // Ignore stale 'exhausted' that arrives before the seek's own pump
            // has started delivering events. This happens when 'consumed' is
            // sent to the worker just before the 'seek' message, causing the
            // worker's pre-seek pumpChunks to finish and emit 'exhausted'
            // while the seek's pumpChunks hasn't started yet.
            if (!seekEventsReceived) return;
            completeSeek();
            return;
          }

          if (msg.type === 'error') {
            if (state === 'destroyed') return;
            cancelSeek = null;
            setHandler(mainHandler);
            setState('error');
            const err = new Error(msg.message);
            emit('error', err);
            failSeek(err);
          }
        }

        setHandler(seekHandler);
      });
    },

    setSpeed(rate: number): void {
      assertAlive();
      rate = Math.max(0.25, Math.min(16, rate));
      clock.setSpeed(rate);
    },

    prefetch(fromMs: number, toMs: number): void {
      if (fromMs > toMs) return;
      if (state === 'ended') return;
      assertAlive();
      worker.postMessage({ type: 'prefetch', fromMs, toMs });
    },

    getState(): PlayerState { return state; },

    getStats(): PlayerStats {
      return {
        state,
        currentTime: clock.getTime(),
        duration,
        speed: clock.speed,
        bufferedUntil: scheduler.getBufferedUntil(),
        startedUrl: sessionUrl,
      };
    },

    on,
    off,

    destroy(): void {
      if (state === 'destroyed') return;
      setState('destroyed');
      clock.pause();
      cancelSeek?.();
      if (readyTimeout !== null) { clearTimeout(readyTimeout); readyTimeout = null; }
      worker.postMessage({ type: 'destroy' });
      worker.terminate();
      destroyIframe();
    },
  };

  return player;
}
