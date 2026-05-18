// Global patches install once per page and fan out to all active recorder instances.
// stop() unregisters the dispatcher — it does NOT remove the global patch.

import type { RecordingEvent } from './recording/events.js';
import type { SessionRecorderConfig } from './config/types.js';
import { encode } from './transport/codec.js';
import { writeSlot } from './transport/sab.js';
import { PAYLOAD_OFFSET } from './transport/sab-constants.js';
import type { MCBuffer } from './transport/mc.js';

export interface Dispatcher {
  active: boolean;
  record(event: RecordingEvent): void;
}

export const globalDispatchers = new Set<Dispatcher>();

export function createDispatcher(
  header: Int32Array,
  slots: Uint8Array,
  capacity: number,
  slabHeader: Int32Array,
  slabData: Uint8Array,
  onOverflow: SessionRecorderConfig['eventQueue']['onOverflow'],
  onRecord?: (event: RecordingEvent) => void,
): Dispatcher {
  const dispatcher: Dispatcher = {
    active: true,
    record(event: RecordingEvent): void {
      if (!dispatcher.active) return;
      const ok = writeSlot(header, slots, encode(event), capacity, slabHeader, slabData, onOverflow);
      if (ok) onRecord?.(event);
    },
  };
  globalDispatchers.add(dispatcher);
  return dispatcher;
}

export function removeDispatcher(dispatcher: Dispatcher): void {
  dispatcher.active = false;
  globalDispatchers.delete(dispatcher);
}

export function createMCDispatcher(
  buffer: MCBuffer,
  onRecord?: (event: RecordingEvent) => void,
): Dispatcher {
  const dispatcher: Dispatcher = {
    active: true,
    record(event: RecordingEvent): void {
      if (!dispatcher.active) return;
      // writeEvent silently drops on overflow; onRecord fires regardless (MCBuffer has no success return)
      buffer.writeEvent(encode(event).subarray(PAYLOAD_OFFSET));
      onRecord?.(event);
    },
  };
  globalDispatchers.add(dispatcher);
  return dispatcher;
}
