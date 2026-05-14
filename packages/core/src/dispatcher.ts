// Global patches install once per page and fan out to all active recorder instances.
// stop() unregisters the dispatcher — it does NOT remove the global patch.

import type { RecordingEvent } from './recording/events.js';

export interface Dispatcher {
  active: boolean;
  record(event: RecordingEvent): void;
}

export const globalDispatchers = new Set<Dispatcher>();

export function createDispatcher(): Dispatcher {
  const dispatcher: Dispatcher = {
    active: true,
    record(_event: RecordingEvent): void {
      // Stub: Phase 1.3 replaces with binary encode → writeSlot / mcBuffer.writeEvent
    },
  };
  globalDispatchers.add(dispatcher);
  return dispatcher;
}

export function removeDispatcher(dispatcher: Dispatcher): void {
  dispatcher.active = false;
  globalDispatchers.delete(dispatcher);
}
