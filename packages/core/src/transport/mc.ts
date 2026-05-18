export type OverflowReason = 'mc-buffers-in-flight' | 'mc-event-exceeds-buffer';

export interface MCBufferOptions {
  batchSizeBytes: number;
  /** Optional pre-allocated double-buffers. When supplied, batchSizeBytes is
   *  used only for overflow detection; the caller is responsible for ensuring
   *  each buffer is at least batchSizeBytes bytes. */
  buffers?: [ArrayBuffer, ArrayBuffer];
  onFlush: (buf: ArrayBuffer, byteLength: number, sendIdx: number) => void;
  onOverflow: (reason: OverflowReason) => void;
}

export interface MCBuffer {
  writeEvent(data: Uint8Array): void;
  flushTick(): void;
  returnBuffer(sendIdx: number, buf: ArrayBuffer): void;
}

export function createMCBuffer(opts: MCBufferOptions): MCBuffer {
  const { batchSizeBytes, onFlush, onOverflow } = opts;

  const buffers: ArrayBuffer[] = opts.buffers
    ? [opts.buffers[0], opts.buffers[1]]
    : [new ArrayBuffer(batchSizeBytes), new ArrayBuffer(batchSizeBytes)];
  const bufferAvailable = [true, true];
  let activeIdx = 0;
  let view = new Uint8Array(buffers[0]!);
  let dataView = new DataView(buffers[0]!);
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
    dataView = new DataView(buffers[activeIdx]!);
    writeOffset = 0;
    bufferAvailable[sendIdx] = false;

    onFlush(sendBuf, bytesToSend, sendIdx);
  }

  function writeEvent(data: Uint8Array): void {
    const total = 4 + data.byteLength;
    if (writeOffset + total > batchSizeBytes) {
      onOverflow('mc-event-exceeds-buffer');
      return;
    }
    dataView.setUint32(writeOffset, data.byteLength, true);
    view.set(data, writeOffset + 4);
    writeOffset += total;
    if (writeOffset > batchSizeBytes * 0.75) flushTick();
  }

  function returnBuffer(sendIdx: number, buf: ArrayBuffer): void {
    buffers[sendIdx] = buf;
    bufferAvailable[sendIdx] = true;
  }

  return { writeEvent, flushTick, returnBuffer };
}
