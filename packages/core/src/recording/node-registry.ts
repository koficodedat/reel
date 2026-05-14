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

export function sanitizeAttribute(_name: string, _value: string): { name: string; value: string } | null { return null; }
export function sanitizeSvgTree(_svg: Element): void {}
export function sanitizeNode(_node: Element, _blockSelectors: string[]): Element | null { return _node; }
export function serializeFormState(_node: Element): FormState | null { return null; }
