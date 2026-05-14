import type { SessionRecorderConfigInput, SessionRecorderConfig, DeepPartial } from './types.js';
import { BASE_DEFAULTS, MODE_PRESETS } from './defaults.js';
import { validateConfig } from './validate.js';

type PlainObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is PlainObject {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof RegExp) &&
    !(typeof Function !== 'undefined' && value instanceof Function) &&
    !(typeof Worker !== 'undefined' && value instanceof Worker)
  );
}

function deepMerge<T extends PlainObject>(target: T, source: DeepPartial<T>): T {
  const result: PlainObject = { ...target };
  for (const key of Object.keys(source as PlainObject)) {
    const srcVal = (source as PlainObject)[key];
    if (srcVal === undefined) continue;
    const tgtVal = result[key];
    if (isPlainObject(srcVal) && isPlainObject(tgtVal)) {
      result[key] = deepMerge(tgtVal, srcVal as DeepPartial<PlainObject>);
    } else {
      result[key] = srcVal;
    }
  }
  return result as T;
}

export function resolveConfig(input: SessionRecorderConfigInput): SessionRecorderConfig {
  const mode = input.mode ?? BASE_DEFAULTS.mode;
  const preset = MODE_PRESETS[mode];
  const merged = deepMerge(
    deepMerge(BASE_DEFAULTS, preset as DeepPartial<SessionRecorderConfig>),
    input as DeepPartial<SessionRecorderConfig>,
  );
  validateConfig(merged);
  return merged;
}
