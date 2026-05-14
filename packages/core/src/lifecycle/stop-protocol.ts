import { STOP, TAIL } from '../transport/sab-constants.js';

export type StopReason = 'clean' | 'timeout';

export interface StopResult {
  reason: StopReason;
}

export async function initiateStop(
  header: Int32Array,
  worker: Worker,
  timeoutMs: number,
): Promise<StopResult> {
  Atomics.store(header, STOP, 1);
  Atomics.notify(header, TAIL, 1); // wake Worker if it's waiting on TAIL

  return new Promise<StopResult>(resolve => {
    const timer = setTimeout(() => {
      worker.terminate();
      resolve({ reason: 'timeout' });
    }, timeoutMs);

    const prevOnMessage = worker.onmessage;
    worker.onmessage = (event: MessageEvent) => {
      if (event.data?.type === 'worker-stopped') {
        clearTimeout(timer);
        worker.onmessage = prevOnMessage;
        resolve({ reason: 'clean' });
      } else {
        prevOnMessage?.call(worker, event);
      }
    };
  });
}
