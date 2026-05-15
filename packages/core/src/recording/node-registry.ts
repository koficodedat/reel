import type { FormState } from './events.js';

export class NodeRegistry {
  private map = new WeakMap<Node, number>();
  private counter = 0;

  getId(node: Node): number {
    if (!this.map.has(node)) this.map.set(node, ++this.counter);
    return this.map.get(node)!;
  }

  has(node: Node): boolean { return this.map.has(node); }
}

export const nodeRegistry = new NodeRegistry();

const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction']);

export function sanitizeAttribute(name: string, value: string): { name: string; value: string } | null {
  if (/^on[a-z]+$/i.test(name)) return null;
  if (URL_ATTRS.has(name.toLowerCase())) {
    const trimmed = value.trim().toLowerCase();
    if (trimmed.startsWith('javascript:') || trimmed.startsWith('data:text/html')) {
      return { name, value: '#' };
    }
  }
  return { name, value };
}

export function sanitizeSvgTree(svg: Element): void {
  svg.querySelectorAll('script').forEach(s => s.parentNode?.removeChild(s));
  svg.querySelectorAll('*').forEach(el => {
    for (const attrName of ['href', 'xlink:href']) {
      const val = el.getAttribute(attrName);
      if (val && val.trim().toLowerCase().startsWith('javascript:')) {
        el.setAttribute(attrName, '#');
      }
    }
  });
}

export function sanitizeNode(node: Element, blockSelectors: string[]): Element | null {
  const tag = node.tagName.toLowerCase();

  for (const sel of blockSelectors) {
    try {
      if (node.matches(sel)) {
        const rect = node.getBoundingClientRect();
        const ph = document.createElement('div');
        ph.setAttribute('data-sr-blocked', '');
        ph.setAttribute('data-sr-original-tag', tag);
        ph.setAttribute('style',
          `background:#eee; width:${Math.round(rect.width)}px; height:${Math.round(rect.height)}px;`);
        return ph;
      }
    } catch { /* invalid selector — skip */ }
  }

  if (tag === 'script' || tag === 'noscript') {
    const ph = document.createElement('span');
    ph.setAttribute('data-sr-placeholder', 'script');
    return ph;
  }

  if (tag === 'meta' && node.getAttribute('http-equiv')?.toLowerCase() === 'refresh') {
    return null;
  }

  if (tag === 'svg') {
    sanitizeSvgTree(node);
    return node;
  }

  for (const attr of Array.from(node.attributes)) {
    const result = sanitizeAttribute(attr.name, attr.value);
    if (result === null) node.removeAttribute(attr.name);
    else if (result.value !== attr.value) node.setAttribute(attr.name, result.value);
  }
  return node;
}

function shouldMaskValue(el: Element, maskInputs: boolean, maskSelectors: string[]): boolean {
  if (el instanceof HTMLInputElement && el.type === 'password') return true;
  if (maskSelectors.some(sel => { try { return el.matches(sel); } catch { return false; } })) return true;
  return maskInputs && !(el instanceof HTMLSelectElement);
}

export function serializeFormState(node: Element, maskInputs = false, maskSelectors: string[] = []): FormState | null {
  const tag = node.tagName.toLowerCase();
  if (tag === 'input') {
    const input = node as HTMLInputElement;
    if (input.type === 'checkbox' || input.type === 'radio') return { liveChecked: input.checked };
    return { liveValue: shouldMaskValue(input, maskInputs, maskSelectors) ? '***' : input.value };
  }
  if (tag === 'textarea') {
    return { liveValue: shouldMaskValue(node, maskInputs, maskSelectors) ? '***' : (node as HTMLTextAreaElement).value };
  }
  if (tag === 'select') return { liveSelectedIndex: (node as HTMLSelectElement).selectedIndex };
  return null;
}

export function serializeAttributes(el: Element): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const attr of Array.from(el.attributes)) attrs[attr.name] = attr.value;
  return attrs;
}
