import { globalDispatchers } from '../dispatcher.js';
import type { RecordingEvent } from './events.js';

export function emit(event: RecordingEvent): void {
  for (const d of globalDispatchers) {
    if (d.active) d.record(event);
  }
}
