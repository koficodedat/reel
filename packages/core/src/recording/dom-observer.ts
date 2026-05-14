import { nodeRegistry, sanitizeNode, sanitizeAttribute } from './node-registry.js';
import { globalDispatchers } from '../dispatcher.js';
import type { RecordingEvent, SerializedNode } from './events.js';

function emit(event: RecordingEvent): void {
  for (const d of globalDispatchers) {
    if (d.active) d.record(event);
  }
}

function serializeElement(node: Element): SerializedNode {
  const attrs: Record<string, string> = {};
  for (const attr of Array.from(node.attributes)) attrs[attr.name] = attr.value;
  return { nodeType: node.nodeType, tagName: node.tagName.toLowerCase(), attributes: attrs, nodeId: nodeRegistry.getId(node) };
}

export class DOMObserver {
  private observer: MutationObserver;

  constructor(
    private onSheetAdded: (node: HTMLStyleElement | HTMLLinkElement) => void,
    private blockSelectors: string[],
  ) {
    this.observer = new MutationObserver(this.handleMutations.bind(this));
  }

  install(): void {
    this.observer.observe(document.documentElement, {
      childList: true,
      attributes: true,
      attributeOldValue: false,
      characterData: true,
      characterDataOldValue: false,
      subtree: true,
    });
  }

  disconnect(): void { this.observer.disconnect(); }

  private handleMutations(records: MutationRecord[]): void {
    for (const record of records) {
      if (record.type === 'childList') {
        for (const node of record.removedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          const el = node as Element;
          if (!nodeRegistry.has(el)) continue;
          emit({ type: 'node-removed', nodeId: nodeRegistry.getId(el) });
        }
        for (const node of record.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          this.handleNodeAdded(node as Element, record.target, record.nextSibling);
        }
      } else if (record.type === 'attributes' && record.attributeName) {
        const el = record.target as Element;
        const value = el.getAttribute(record.attributeName);
        const result = sanitizeAttribute(record.attributeName, value ?? '');
        if (result === null) {
          el.removeAttribute(record.attributeName);
          continue;
        }
        if (result.value !== (value ?? '')) el.setAttribute(result.name, result.value);
        emit({ type: 'attr-change', nodeId: nodeRegistry.getId(el), name: result.name, value: result.value, ts: performance.now() });
      } else if (record.type === 'characterData') {
        const textNode = record.target as Text;
        const parent = textNode.parentElement;
        if (parent?.tagName === 'SCRIPT' || parent?.tagName === 'STYLE') continue;
        emit({ type: 'char-data', nodeId: nodeRegistry.getId(textNode), text: textNode.data, ts: performance.now() });
      }
    }
  }

  private handleNodeAdded(node: Element, parent: Node, nextSibling: Node | null): void {
    const sanitized = sanitizeNode(node, this.blockSelectors);
    if (sanitized === null) return;
    const nodeId = nodeRegistry.getId(node);
    const parentId = nodeRegistry.getId(parent as Element);
    const nextSiblingId = nextSibling ? nodeRegistry.getId(nextSibling as Element) : null;
    const serialized = serializeElement(sanitized);
    emit({ type: 'node-added', nodeId, parentId, nextSiblingId, serialized });

    const tag = node.tagName.toLowerCase();
    if (tag === 'style' || (tag === 'link' && node.getAttribute('rel') === 'stylesheet')) {
      queueMicrotask(() => this.onSheetAdded(node as HTMLStyleElement | HTMLLinkElement));
    }
  }
}
