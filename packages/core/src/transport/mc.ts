export type OverflowReason = 'mc-buffers-in-flight' | 'mc-event-exceeds-buffer';

export interface MCBufferOptions {
  batchSizeBytes: number;
  onFlush: (buf: ArrayBuffer, byteLength: number, sendIdx: number) => void;
  onOverflow: (reason: OverflowReason) => void;
}

export interface MCBuffer {
  writeEvent(data: Uint8Array): void;
  flushTick(): void;
  returnBuffer(sendIdx: number, buf: ArrayBuffer): void;
}

const MC_AUTO_FLUSH_THRESHOLD = 0.75;

export function createMCBuffer(opts: MCBufferOptions): MCBuffer {
  const { batchSizeBytes, onFlush, onOverflow } = opts;

  const buffers: ArrayBuffer[] = [new ArrayBuffer(batchSizeBytes), new ArrayBuffer(batchSizeBytes)];
  const bufferAvailable = [true, true];
  let activeIdx = 0;
  let view = new Uint8Array(buffers[0]!);
  let writeOffset = 0;

  function flushTick(): void {
    if (!bufferAvailable[activeIdx]) {
      onOverflow('mc-buffers-in-flight');
      return;
    }
    if (writeOffset === 0) return;
    const sendIdx = activeIdx;
    const sendBuf = buffers[sendIdx]!;
    const bytesToSend = writeOffset;

    activeIdx ^= 1;
    view = new Uint8Array(buffers[activeIdx]!);
    writeOffset = 0;
    bufferAvailable[sendIdx] = false;

    onFlush(sendBuf, bytesToSend, sendIdx);
  }

  function writeEvent(data: Uint8Array): void {
    if (writeOffset + data.byteLength > batchSizeBytes) {
      onOverflow('mc-event-exceeds-buffer');
      return;
    }
    view.set(data, writeOffset);
    writeOffset += data.byteLength;
    if (writeOffset > batchSizeBytes * MC_AUTO_FLUSH_THRESHOLD) flushTick();
  }

  function returnBuffer(sendIdx: number, buf: ArrayBuffer): void {
    buffers[sendIdx] = buf;
    bufferAvailable[sendIdx] = true;
  }

  return { writeEvent, flushTick, returnBuffer };
}
