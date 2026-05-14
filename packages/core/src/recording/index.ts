import { CSSObserver } from './css-observer.js';
import { DOMObserver } from './dom-observer.js';
import { EventCapturer } from './event-capturer.js';
import type { SessionRecorderConfig } from '../config/types.js';

let refCount = 0;
let cssObserver: CSSObserver | null = null;
let domObserver: DOMObserver | null = null;
let eventCapturer: EventCapturer | null = null;

export function installRecording(config: SessionRecorderConfig): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  refCount++;
  if (refCount > 1) return;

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
