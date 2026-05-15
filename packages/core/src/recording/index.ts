import { CSSObserver } from './css-observer.js';
import { DOMObserver } from './dom-observer.js';
import { EventCapturer } from './event-capturer.js';
import { takeSnapshot } from './snapshot.js';
import { inlineStylesheets } from './stylesheet-inliner.js';
import { emit } from './emit.js';
import type { SessionRecorderConfig } from '../config/types.js';

let refCount = 0;
let cssObserver: CSSObserver | null = null;
let domObserver: DOMObserver | null = null;
let eventCapturer: EventCapturer | null = null;

export function installRecording(config: SessionRecorderConfig): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  refCount++;
  if (refCount > 1) return;

  // Snapshot before any observer installs: DOM walk pre-populates node registry,
  // so all subsequent mutation events reference already-known IDs.
  try {
    emit(takeSnapshot(
      document.documentElement,
      config.privacy.blockSelectors,
      config.privacy.maskInputs,
      config.privacy.maskSelectors,
    ));
  } catch { /* snapshot failed — observers still install to capture mutations */ }

  // Fire-and-forget: parallel fetch of all <link rel="stylesheet"> hrefs.
  // Emits css-inline event when fetches settle (≤ 5s). Never rejects.
  inlineStylesheets(document.documentElement);

  cssObserver = new CSSObserver();
  domObserver = new DOMObserver(
    (node) => cssObserver!.handleSheetAdded(node),
    config.privacy.blockSelectors,
  );
  eventCapturer = new EventCapturer(config);

  cssObserver.install();
  domObserver.install();
  eventCapturer.install();
}

export function uninstallRecording(): void {
  if (refCount <= 0) return;
  refCount--;
  if (refCount > 0) return;

  eventCapturer?.uninstall();
  domObserver?.disconnect();
  cssObserver?.restore();
  cssObserver = null;
  domObserver = null;
  eventCapturer = null;
}
