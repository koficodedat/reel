export function smartStringify(
  value: unknown,
  maxDepth = 5,
  maxChars = Infinity,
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
  const seenInReplacer = new WeakSet<object>();
  const result = JSON.stringify(value, function depthReplacer(_key: string, val: unknown) {
    if (val === null || (typeof val !== 'object' && typeof val !== 'function')) return val;
    if (seenInReplacer.has(val as object)) return '[Circular]';
    seenInReplacer.add(val as object);
    return val;
  }) ?? '[undefined]';

  // Truncate if needed, accounting for suffix length in total
  const suffix = '[truncated]';
  if (result.length > maxChars) {
    const contentLength = Math.max(0, maxChars - suffix.length);
    return result.slice(0, contentLength) + suffix;
  }
  return result;
}
