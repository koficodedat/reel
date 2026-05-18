export function smartStringify(
  value: unknown,
  maxDepth = 5,
  maxChars = Infinity,
  seen = new WeakSet<object>(),
): string {
  // Primitives
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
    return String(value);
  }
  // Error
  if (value instanceof Error) {
    const frames = (value.stack ?? '').split('\n').filter(l => l.trim()).slice(0, 5).join('\n  ');
    return `[Error: ${value.message}${frames ? '\n  ' + frames : ''}]`;
  }
  // DOM node
  if (typeof Node !== 'undefined' && value instanceof Node) {
    return `[${value.constructor?.name ?? 'Node'}]`;
  }
  // Typed array (excludes DataView)
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    return `[${value.constructor?.name ?? 'TypedArray'}(${(value as unknown as { length: number }).length})]`;
  }
  if (maxDepth <= 0) return '[Object]';

  // JSON.stringify with circular tracking
  let charCount = 0;
  let aborted = false;
  const suffix = '[truncated]';
  const result = JSON.stringify(value, function depthReplacer(_key: string, val: unknown) {
    if (aborted) return undefined;
    charCount += _key.length + 4;
    if (charCount >= maxChars - suffix.length) { aborted = true; return '[...]'; }
    if (val === null || (typeof val !== 'object' && typeof val !== 'function')) return val;
    if (seen.has(val as object)) return '[Circular]';
    seen.add(val as object);
    return val;
  }) ?? '[undefined]';

  if (result.length >= maxChars) {
    return result.slice(0, maxChars - suffix.length) + suffix;
  }
  return result;
}
