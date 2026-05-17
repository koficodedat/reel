import type { RecordingEvent } from '@reel/core';

function coalesceKey(event: RecordingEvent): string | null {
  switch (event.type) {
    case 'input':       return `input:${event.targetNodeId}`;
    case 'scroll':      return `scroll:${event.targetNodeId}`;
    case 'resize':      return 'resize';
    case 'css-replace': return `css-replace:${event.sheetId}`;
    default:            return null;
  }
}

export class CoalesceBuffer {
  readonly #structural: RecordingEvent[] = [];
  readonly #buckets = new Map<string, RecordingEvent>();

  push(event: RecordingEvent): void {
    const key = coalesceKey(event);
    if (key !== null) {
      this.#buckets.set(key, event);
    } else {
      this.#structural.push(event);
    }
  }

  reset(): void {
    this.#structural.length = 0;
    this.#buckets.clear();
  }

  structural(): readonly RecordingEvent[] { return this.#structural; }
  buckets(): ReadonlyMap<string, RecordingEvent> { return this.#buckets; }
}

// Returns structural events first (stream order), then bucket values.
export function applyCoalesceOrder(buf: CoalesceBuffer): RecordingEvent[] {
  return [...buf.structural(), ...buf.buckets().values()];
}
