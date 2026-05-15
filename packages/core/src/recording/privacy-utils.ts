export function shouldMaskValue(el: Element, maskInputs: boolean, maskSelectors: string[]): boolean {
  if (el instanceof HTMLInputElement && el.type === 'password') return true;
  if (maskSelectors.some(sel => { try { return el.matches(sel); } catch { return false; } })) return true;
  return maskInputs && !(el instanceof HTMLSelectElement);
}
