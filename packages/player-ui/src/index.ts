import './style.css';
import { createPlayer } from '@reel/player';
import type { Player, SessionRef } from '@reel/player';
import type { NetworkRequestEventUI, ConsoleEventUI, AppErrorEventUI, CustomEventUI, NavigationEventUI, InteractionEvent } from '@reel/player';
import { buildShell } from './shell.js';
import { injectSprite } from './icons.js';
import { buildTopBar } from './hud/top-bar.js';
import { buildBottomBar } from './hud/bottom-bar.js';
import { buildTimeline } from './hud/timeline.js';
import { buildPanel } from './hud/panel.js';
import { buildMarkerLane } from './events/marker-lane.js';
import { buildTabViews } from './events/tab-views.js';
import { openAnnotationStore } from './annotations/store.js';
import type { AnnotationStore } from './annotations/store.js';
import { buildInlineInput } from './annotations/inline-input.js';
import { attachKeyboard } from './keyboard.js';
import type { KeyboardHandle } from './keyboard.js';

export type { SessionRef };

/** Configuration for {@link createPlayerUI}. */
export interface PlayerUIConfig {
  /** Session reference obtained from `@reel/session` or a stored export. */
  session: SessionRef;
  /** Number of chunks to prefetch ahead of the playhead. Default: 2. */
  prefetchChunks?: number;
  /** Initial playback speed multiplier. Default: 1. */
  speed?: number;
  /** Initial dock position for the event panel. Default: `'right'`. */
  defaultDock?: 'left' | 'right' | 'bottom';
  /** ResizeObserver constructor — injectable for tests and SSR environments. */
  ResizeObserverCtor?: typeof ResizeObserver;
}

/** Handle returned by {@link createPlayerUI}. Call `destroy()` to release all resources. */
export interface PlayerUI {
  destroy(): void;
}

/**
 * Mount the Reel session player into `container`.
 *
 * The container must have a non-zero size; the player fills it 100%.
 * Throws synchronously if the container already has a player mounted.
 */

export function createPlayerUI(container: HTMLElement, config: PlayerUIConfig): PlayerUI {
  // Multiple-instance guard
  if (container.querySelector('.reel-shell')) {
    throw new Error('reel: container already has a player');
  }

  const {
    session,
    prefetchChunks,
    speed,
    defaultDock = 'right',
    ResizeObserverCtor,
  } = config;

  // ── DOM skeleton ────────────────────────────────────────────────────────────
  injectSprite();

  const { shell, topBar: topBarEl, bottomBar: bottomBarEl, stopBarMeasure } = buildShell(container, ResizeObserverCtor);

  // ── IDB (non-blocking) ──────────────────────────────────────────────────────
  let db: AnnotationStore | null = null;
  const dbPromise: Promise<AnnotationStore | null> = openAnnotationStore()
    .then(store => { db = store; return store; })
    .catch((): null => null);

  // ── State ───────────────────────────────────────────────────────────────────
  let pendingSeekMs: number | null = null;
  let rafHandle = 0;
  let isPlaying = false;
  let duration = 0;
  let rowSeq = 0;

  // ── Player ──────────────────────────────────────────────────────────────────
  let player = createPlayer(shell, { session, prefetchChunks, speed, ResizeObserverCtor });

  // ── HUD components ──────────────────────────────────────────────────────────
  const topBar = buildTopBar(topBarEl);
  topBar.updateRouteBadge(player.getStats().startedUrl);

  const timeline = buildTimeline(bottomBarEl, (ms) => {
    pendingSeekMs = ms;
    player.seek(ms);
  });
  const bottomBar = buildBottomBar(bottomBarEl, {
    onPlay:         () => { player.play(); },
    onPause:        () => { player.pause(); },
    onRewind:       () => { player.seek(Math.max(0, player.getStats().currentTime - 10000)); },
    onForward:      () => { player.seek(Math.min(duration, player.getStats().currentTime + 10000)); },
    onSpeedChange:  (rate) => { player.setSpeed(rate); },
    onFullscreen:   () => {
      if (!document.fullscreenElement) (shell as { requestFullscreen?: () => void }).requestFullscreen?.();
      else (document as { exitFullscreen?: () => void }).exitFullscreen?.();
    },
  });

  const panel = buildPanel(shell, defaultDock);
  const tabContents = {
    network: panel.networkContent,
    console: panel.consoleContent,
    events:  panel.eventsContent,
    notes:   panel.notesContent,
  };

  const tabViews = buildTabViews(tabContents, (sessionTime) => {
    pendingSeekMs = sessionTime;
    player.seek(sessionTime);
  });

  const markerLane = buildMarkerLane(timeline.track, ResizeObserverCtor);

  // ── Inline annotation input ─────────────────────────────────────────────────
  const inlineInput = buildInlineInput(
    timeline.track,
    () => db,
    () => duration,
    () => session.sessionId,
    (ann) => {
      const el = document.createElement('div');
      el.className = 'reel-row reel-annotation-row';
      el.textContent = ann.text;
      tabViews.append('notes', { id: ann.id, sessionTime: ann.ts, el });
      markerLane.addMarker(ann.ts, 'annotation', duration);
    },
  );

  // ── Error overlay helpers ───────────────────────────────────────────────────
  let errorOverlay: HTMLElement | null = null;

  function showError(err: Error): void {
    errorOverlay?.remove();
    const overlay = document.createElement('div');
    overlay.className = 'reel-error-overlay';
    const msg = document.createElement('p');
    msg.className = 'reel-error-msg';
    msg.textContent = err.message;
    const retryBtn = document.createElement('button');
    retryBtn.className = 'reel-btn reel-retry-btn';
    retryBtn.textContent = 'Retry';
    retryBtn.addEventListener('click', () => { retry(); }, { once: true });
    overlay.append(msg, retryBtn);
    shell.appendChild(overlay);
    errorOverlay = overlay;
  }

  function hideError(): void {
    errorOverlay?.remove();
    errorOverlay = null;
  }

  // ── Row builders ────────────────────────────────────────────────────────────
  function addNetworkRow(e: NetworkRequestEventUI): void {
    const el = document.createElement('div');
    el.className = 'reel-row reel-network-row';
    el.textContent = `${e.method} ${e.url} ${e.status}`;
    tabViews.append('network', { id: `net-${rowSeq++}`, sessionTime: e.sessionTime, el });
  }

  function addConsoleRow(e: ConsoleEventUI): void {
    const el = document.createElement('div');
    el.className = `reel-row reel-console-row reel-console-${e.level}`;
    el.textContent = `[${e.level}] ${String(e.args?.[0] ?? '')}`;
    tabViews.append('console', { id: `con-${rowSeq++}`, sessionTime: e.sessionTime, el });
  }

  function addErrorRow(e: AppErrorEventUI): void {
    const el = document.createElement('div');
    el.className = 'reel-row reel-error-row';
    el.textContent = e.message;
    tabViews.append('events', { id: `err-${rowSeq++}`, sessionTime: e.sessionTime, el });
  }

  function addEventRow(e: { sessionTime: number }): void {
    const el = document.createElement('div');
    el.className = 'reel-row reel-event-row';
    el.textContent = `interaction @ ${e.sessionTime}ms`;
    tabViews.append('events', { id: `evt-${rowSeq++}`, sessionTime: e.sessionTime, el });
  }

  function addMarker(entry: { type: Parameters<typeof markerLane.addMarker>[1]; sessionTime: number }): void {
    markerLane.addMarker(entry.sessionTime, entry.type, duration);
  }

  // ── Display loop ────────────────────────────────────────────────────────────
  function startLoop(): void {
    // Prev-value sentinels: undefined means "not yet seen", so first frame always updates.
    let prevTime: number | undefined;
    let prevDuration: number | undefined;
    let prevPending: number | null | undefined;
    function loop(): void {
      const stats = player.getStats();
      duration = stats.duration;
      const ct = stats.currentTime;
      const dur = stats.duration;
      const pending = pendingSeekMs;
      if (ct !== prevTime || dur !== prevDuration || pending !== prevPending) {
        const durationChanged = dur !== prevDuration;
        prevTime = ct;
        prevDuration = dur;
        prevPending = pending;
        bottomBar.setCurrentTime(ct);
        bottomBar.setDuration(dur);
        timeline.updatePosition(ct, dur, pending);
        if (durationChanged && dur > 0) markerLane.onDurationReady(dur);
      }
      rafHandle = requestAnimationFrame(loop);
    }
    rafHandle = requestAnimationFrame(loop);
  }

  function stopLoop(): void {
    cancelAnimationFrame(rafHandle);
  }

  // ── Player event handlers ───────────────────────────────────────────────────
  function onReady():        void { hideError(); }
  function onPlay():         void { isPlaying = true;  bottomBar.updatePlayState(true); }
  function onPause():        void { isPlaying = false; bottomBar.updatePlayState(false); }
  function onBuffering():    void { /* show buffering indicator */ }
  function onBufferingResolved(): void { /* hide buffering indicator */ }
  function onEnded():        void { isPlaying = false; bottomBar.updatePlayState(false); }
  function onError(err: Error):   void { showError(err); }
  function onNavigation(e: NavigationEventUI): void {
    addMarker({ type: 'navigation', sessionTime: e.sessionTime });
    topBar.updateRouteBadge(e.url);
  }
  function onNetworkRequest(e: NetworkRequestEventUI): void {
    addMarker({ type: 'network', sessionTime: e.sessionTime });
    addNetworkRow(e);
  }
  function onConsole(e: ConsoleEventUI): void {
    if (e.level === 'error' || e.level === 'warn') {
      addMarker({ type: 'warning', sessionTime: e.sessionTime });
    }
    addConsoleRow(e);
  }
  function onAppError(e: AppErrorEventUI): void {
    addMarker({ type: 'error', sessionTime: e.sessionTime });
    addErrorRow(e);
  }
  function onInteraction(e: InteractionEvent): void {
    addMarker({ type: 'interaction', sessionTime: e.sessionTime });
    addEventRow(e);
  }
  function onCustom(e: CustomEventUI): void {
    addMarker({ type: 'custom', sessionTime: e.sessionTime });
  }
  function onSeeked(_e: { currentTime: number }): void {
    pendingSeekMs = null;
  }

  function subscribePlayer(p: Player): void {
    p.on('ready',              onReady);
    p.on('play',               onPlay);
    p.on('pause',              onPause);
    p.on('buffering',          onBuffering);
    p.on('buffering-resolved', onBufferingResolved);
    p.on('ended',              onEnded);
    p.on('error',              onError);
    p.on('navigation',         onNavigation);
    p.on('network-request',    onNetworkRequest);
    p.on('console',            onConsole);
    p.on('app-error',          onAppError);
    p.on('interaction',        onInteraction);
    p.on('custom',             onCustom);
    p.on('seeked',             onSeeked);
  }

  function unsubscribePlayer(p: Player): void {
    p.off('ready',              onReady);
    p.off('play',               onPlay);
    p.off('pause',              onPause);
    p.off('buffering',          onBuffering);
    p.off('buffering-resolved', onBufferingResolved);
    p.off('ended',              onEnded);
    p.off('error',              onError);
    p.off('navigation',         onNavigation);
    p.off('network-request',    onNetworkRequest);
    p.off('console',            onConsole);
    p.off('app-error',          onAppError);
    p.off('interaction',        onInteraction);
    p.off('custom',             onCustom);
    p.off('seeked',             onSeeked);
  }

  // ── Keyboard ────────────────────────────────────────────────────────────────
  function makeKeyboardOpts() {
    return {
      getDuration:      () => duration,
      getCurrentTime:   () => player.getStats().currentTime,
      getPendingSeekMs: () => pendingSeekMs,
      setPendingSeekMs: (ms: number | null) => { pendingSeekMs = ms; },
      getAllMarkers:     () => markerLane.getAllMarkers(),
      onPlay:           () => {
        if (isPlaying) player.pause();
        else           player.play();
      },
      onPause:          () => { player.pause(); },
      onSeek:           (ms: number) => {
        pendingSeekMs = ms;
        player.seek(ms);
      },
      onTogglePanel:    () => { panel.setDock(defaultDock); },
      onFullscreen:     () => {
        if (!document.fullscreenElement) (shell as { requestFullscreen?: () => void }).requestFullscreen?.();
        else (document as { exitFullscreen?: () => void }).exitFullscreen?.();
      },
    };
  }

  let keyboardHandle: KeyboardHandle = attachKeyboard(shell, makeKeyboardOpts());

  // ── Page lifecycle handlers ─────────────────────────────────────────────────
  function onPageShow(e: PageTransitionEvent): void {
    // bfcache restore: restart RAF loop which was frozen during suspension
    if (e.persisted) { stopLoop(); startLoop(); }
  }
  function onVisibilityChange(): void {
    if (document.hidden) player.pause();
  }

  // ── Boot ────────────────────────────────────────────────────────────────────
  subscribePlayer(player);
  startLoop();
  window.addEventListener('pageshow', onPageShow);
  document.addEventListener('visibilitychange', onVisibilityChange);

  // ── Retry ───────────────────────────────────────────────────────────────────
  function retry(): void {
    keyboardHandle.destroy();
    unsubscribePlayer(player);
    stopLoop();
    player.destroy();
    // Reset play state so the new player starts in the correct paused state
    isPlaying = false;

    tabViews.clear();
    markerLane.clearMarkers();
    pendingSeekMs = null;
    hideError();

    player = createPlayer(shell, { session, prefetchChunks, speed, ResizeObserverCtor });
    subscribePlayer(player);
    startLoop();
    keyboardHandle = attachKeyboard(shell, makeKeyboardOpts());
  }

  // ── Public API ──────────────────────────────────────────────────────────────
  let destroyed = false;
  return {
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      keyboardHandle.destroy();
      unsubscribePlayer(player);
      stopLoop();
      stopBarMeasure();
      player.destroy();
      bottomBar.destroy();
      timeline.destroy();
      inlineInput.destroy();
      markerLane.destroy();
      tabViews.destroy();
      if (db) {
        db.close();
      } else {
        void dbPromise.then(store => { if (store) store.close(); });
      }
      shell.remove();
    },
  };
}
