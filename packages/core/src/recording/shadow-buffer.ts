import { globalDispatchers } from '../dispatcher.js';
import type { RecordingEvent } from './events.js';
import type { Dispatcher } from '../dispatcher.js';

interface Entry { size: number; event: RecordingEvent; }

export class ShadowBuffer implements Dispatcher {
  active = true;
  private entries: Entry[] = [];
  private byteEstimate = 0;
  private readonly maxBytes: number;

  constructor(maxBytes = 65536) {
    this.maxBytes = maxBytes;
    globalDispatchers.add(this);
  }

  record(e: RecordingEvent): void {
    const size = JSON.stringify(e).length; // UTF-16 char count — acceptable rough bound
    this.byteEstimate += size;
    this.entries.push({ size, event: e });
    while (this.byteEstimate > this.maxBytes && this.entries.length > 0) {
      this.byteEstimate -= this.entries.shift()!.size; // reuse cached size, no re-stringify
    }
  }

  drain(): RecordingEvent[] {
    const events = this.entries.map(entry => entry.event);
    this.entries = [];
    this.byteEstimate = 0;
    return events;
  }

  dispose(): void {
    this.active = false;
    globalDispatchers.delete(this);
  }
}
