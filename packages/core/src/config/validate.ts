import type { SessionRecorderConfig } from './types.js';
import { RecorderError } from '../errors.js';

export function validateConfig(config: SessionRecorderConfig): void {
  const w = config.worker;

  if (w.heartbeatTimeoutMs < w.heartbeatIntervalMs * 2) {
    throw new RecorderError('invalid-config', {
      field: 'worker.heartbeatTimeoutMs',
      reason: 'Must be >= heartbeatIntervalMs * 2 to fire after first heartbeat',
    });
  }

  if (w.strategy === 'provided' && !w.worker && !w.factory) {
    throw new RecorderError('invalid-config', {
      field: 'worker',
      reason: 'provided strategy requires worker or factory',
    });
  }

  if (w.strategy === 'external' && !w.url) {
    throw new RecorderError('invalid-config', {
      field: 'worker.url',
      reason: 'external strategy requires url',
    });
  }

  if ((config.storage.type === 'remote' || config.storage.type === 'both') && !config.storage.remote?.endpoint) {
    throw new RecorderError('invalid-config', {
      field: 'storage.remote.endpoint',
      reason: 'required when storage.type is remote',
    });
  }

  if (config.eventQueue.slotSizeBytes < 32) {
    throw new RecorderError('invalid-config', {
      field: 'eventQueue.slotSizeBytes',
      reason: 'Must be >= 32 (8-byte slot header + payload)',
    });
  }

  const cap = config.eventQueue.capacity;
  if (cap <= 0 || (cap & (cap - 1)) !== 0) {
    throw new RecorderError('invalid-config', {
      field: 'eventQueue.capacity',
      reason: 'Must be a power of 2 for ring-buffer wraparound: (tail + 1) % capacity',
    });
  }

  if (config.worker.maxRespawns < 0) {
    throw new RecorderError('invalid-config', {
      field: 'worker.maxRespawns',
      reason: 'Must be >= 0 (0 disables crash recovery)',
    });
  }

  if (config.observability.networkBodyMaxBytes < 0) {
    throw new RecorderError('invalid-config', {
      field: 'observability.networkBodyMaxBytes',
      reason: 'Must be >= 0',
    });
  }

  if (config.observability.consoleArgMaxChars < 0) {
    throw new RecorderError('invalid-config', {
      field: 'observability.consoleArgMaxChars',
      reason: 'Must be >= 0',
    });
  }

  if (config.observability.errorCooldownMs < 0) {
    throw new RecorderError('invalid-config', {
      field: 'observability.errorCooldownMs',
      reason: 'Must be >= 0',
    });
  }

  if (config.statsIntervalMs < 0) {
    throw new RecorderError('invalid-config', {
      field: 'statsIntervalMs',
      reason: 'Must be >= 0',
    });
  }

  if (config.uploadUrl !== undefined) {
    try {
      new URL(config.uploadUrl);
    } catch {
      throw new RecorderError('invalid-config', {
        field: 'uploadUrl',
        reason: 'Must be a valid absolute URL',
      });
    }
  }
}
