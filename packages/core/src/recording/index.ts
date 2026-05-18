import { CSSObserver } from './css-observer.js';
import { DOMObserver } from './dom-observer.js';
import { EventCapturer } from './event-capturer.js';
import { ObservabilityCapture } from './observability-capturer.js';
import { takeSnapshot } from './snapshot.js';
import { inlineStylesheets } from './stylesheet-inliner.js';
import { emit } from './emit.js';
import type { SessionRecorderConfig } from '../config/types.js';

let refCount = 0;
let cssObserver: CSSObserver | null = null;
let domObserver: DOMObserver | null = null;
let eventCapturer: EventCapturer | null = null;
let observabilityCapture: ObservabilityCapture | null = null;

export function installRecording(config: SessionRecorderConfig): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  refCount++;
  if (refCount > 1) return;

  try {
    emit(takeSnapshot(
      document.documentElement,
      config.privacy.blockSelectors,
      config.privacy.maskInputs,
      config.privacy.maskSelectors,
    ));
  } catch { /* snapshot failed — observers still install to capture mutations */ }

  inlineStylesheets(document.documentElement);

  cssObserver = new CSSObserver();
  domObserver = new DOMObserver(
    (node) => cssObserver!.handleSheetAdded(node),
    config.privacy.blockSelectors,
    config.privacy.maskInputs,
    config.privacy.maskSelectors,
  );
  eventCapturer = new EventCapturer(config);

  cssObserver.install();
  domObserver.install();
  eventCapturer.install();

  if (config.observability.enabled) {
    observabilityCapture = new ObservabilityCapture(config);
    observabilityCapture.install();
  }
}

export function uninstallRecording(): void {
  if (refCount <= 0) return;
  refCount--;
  if (refCount > 0) return;

  eventCapturer?.uninstall();
  domObserver?.disconnect();
  cssObserver?.restore();
  observabilityCapture?.uninstall();
  cssObserver = null;
  domObserver = null;
  eventCapturer = null;
  observabilityCapture = null;
}
