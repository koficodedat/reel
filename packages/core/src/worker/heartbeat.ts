import { HEARTBEAT_TS } from '../transport/sab-constants.js';

export function writeHeartbeat(header: Int32Array): void {
  Atomics.store(header, HEARTBEAT_TS, Math.floor(performance.now()));
}
