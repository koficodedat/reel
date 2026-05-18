export function shouldMaskValue(el: Element, maskInputs: boolean, maskSelectors: string[]): boolean {
  if (el instanceof HTMLInputElement && el.type === 'password') return true;
  if (maskSelectors.some(sel => { try { return el.matches(sel); } catch { return false; } })) return true;
  return maskInputs && !(el instanceof HTMLSelectElement);
}

export function redactUrl(url: string, params: string[], pattern?: RegExp): string {
  try {
    const u = new URL(url, location.href);
    for (const p of params) {
      if (u.searchParams.has(p)) u.searchParams.set(p, '[REDACTED]');
    }
    if (pattern) {
      const p = new RegExp(pattern.source, pattern.flags);
      for (const key of Array.from(u.searchParams.keys())) {
        p.lastIndex = 0;
        if (p.test(key)) u.searchParams.set(key, '[REDACTED]');
      }
    }
    return u.toString();
  } catch { return url; }
}
