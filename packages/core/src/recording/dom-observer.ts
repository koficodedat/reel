import { nodeRegistry, sanitizeNode, sanitizeAttribute } from './node-registry.js';
import { emit } from './emit.js';
import { serializeNode } from './snapshot.js';
import type { SerializedNode } from './events.js';


export class DOMObserver {
  private observer: MutationObserver;
  private origAttachShadow: typeof Element.prototype.attachShadow | null = null;
  private shadowObservers = new Map<ShadowRoot, MutationObserver>();
  private pendingShadowHosts = new Set<Element>();

  constructor(
    private onSheetAdded: (node: HTMLStyleElement | HTMLLinkElement) => void,
    private blockSelectors: string[],
    private maskInputs: boolean,
    private maskSelectors: string[],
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
    this.patchAttachShadow();
    for (const el of Array.from(document.querySelectorAll('*'))) {
      if (el.shadowRoot) this.watchShadowRoot(el.shadowRoot);
    }
  }

  disconnect(): void {
    this.observer.disconnect();
    if (this.origAttachShadow) {
      Element.prototype.attachShadow = this.origAttachShadow;
      this.origAttachShadow = null;
    }
    for (const obs of this.shadowObservers.values()) obs.disconnect();
    this.shadowObservers.clear();
    this.pendingShadowHosts.clear();
  }

  private patchAttachShadow(): void {
    if (this.origAttachShadow) return;
    const self = this;
    this.origAttachShadow = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function(init) {
      const shadowRoot = self.origAttachShadow!.call(this, init);
      if (init.mode === 'open') {
        if ((this as Element).isConnected) {
          self.observeShadowRoot(shadowRoot, this as Element);
        } else {
          // Host not yet in DOM — defer shadow-root event to handleNodeAdded
          self.pendingShadowHosts.add(this as Element);
          self.watchShadowRoot(shadowRoot);
        }
      }
      return shadowRoot;
    };
  }

  private watchShadowRoot(shadowRoot: ShadowRoot): void {
    if (this.shadowObservers.has(shadowRoot)) return;
    const obs = new MutationObserver(this.handleMutations.bind(this));
    obs.observe(shadowRoot, {
      childList: true, subtree: true,
      attributes: true, attributeOldValue: false,
      characterData: true, characterDataOldValue: false,
    });
    this.shadowObservers.set(shadowRoot, obs);
  }

  private observeShadowRoot(shadowRoot: ShadowRoot, host: Element): void {
    const shadowChildren: SerializedNode[] = [];
    for (const child of Array.from(shadowRoot.childNodes)) {
      const s = serializeNode(child, this.blockSelectors, this.maskInputs, this.maskSelectors);
      if (s !== null) shadowChildren.push(s);
    }
    emit({
      type: 'shadow-root',
      hostId: nodeRegistry.getId(host),
      shadowRoot: { nodeType: 11, nodeId: nodeRegistry.getId(shadowRoot), childNodes: shadowChildren },
      ts: performance.now(),
    });
    this.watchShadowRoot(shadowRoot);
  }

  private handleMutations(records: MutationRecord[]): void {
    for (const record of records) {
      if (record.type === 'childList') {
        for (const node of record.removedNodes) {
          if (node.nodeType === Node.TEXT_NODE) {
            if (nodeRegistry.has(node)) {
              emit({ type: 'node-removed', nodeId: nodeRegistry.getId(node) });
            }
            continue;
          }
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          const el = node as Element;
          if (!nodeRegistry.has(el)) continue;
          emit({ type: 'node-removed', nodeId: nodeRegistry.getId(el) });
          // Clean up any pending shadow root that was never emitted (element removed before insertion).
          if (this.pendingShadowHosts.has(el)) {
            this.pendingShadowHosts.delete(el);
            if (el.shadowRoot) {
              const obs = this.shadowObservers.get(el.shadowRoot);
              if (obs) { obs.disconnect(); this.shadowObservers.delete(el.shadowRoot); }
            }
          }
        }
        for (const node of record.addedNodes) {
          if (node.nodeType === Node.TEXT_NODE) {
            const text = node as Text;
            const parent = text.parentElement;
            if (parent?.tagName === 'SCRIPT' || parent?.tagName === 'STYLE') continue;
            const serialized = {
              nodeType: 3 as const,
              textContent: text.data,
              nodeId: nodeRegistry.getId(text),
            };
            const parentId = nodeRegistry.getId(record.target as Node);
            const nextSiblingId = record.nextSibling ? nodeRegistry.getId(record.nextSibling) : null;
            emit({ type: 'node-added', nodeId: serialized.nodeId, parentId, nextSiblingId, serialized });
            continue;
          }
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
    // Use serializeNode so that children already present on the node
    // (assembled off-DOM before insertion) are captured in the node-added event.
    const serialized = serializeNode(node, this.blockSelectors, this.maskInputs, this.maskSelectors)!;

    // If attachShadow was called before insertion, include the shadow root now.
    if (node.shadowRoot && this.pendingShadowHosts.has(node)) {
      this.pendingShadowHosts.delete(node);
      const shadowChildren: SerializedNode[] = [];
      for (const child of Array.from(node.shadowRoot.childNodes)) {
        const s = serializeNode(child, this.blockSelectors, this.maskInputs, this.maskSelectors);
        if (s !== null) shadowChildren.push(s);
      }
      serialized.shadowRoot = {
        nodeType: 11,
        nodeId: nodeRegistry.getId(node.shadowRoot),
        childNodes: shadowChildren,
      };
      if (node.shadowRoot.adoptedStyleSheets?.length) {
        serialized.shadowRoot.adoptedSheets = Array.from(node.shadowRoot.adoptedStyleSheets).map(sheet => {
          try { return Array.from(sheet.cssRules).map(r => r.cssText).join('\n'); } catch { return ''; }
        });
      }
      this.watchShadowRoot(node.shadowRoot); // ensure observer is still active (watchShadowRoot is idempotent)
    }

    emit({ type: 'node-added', nodeId, parentId, nextSiblingId, serialized });

    const tag = node.tagName.toLowerCase();
    if (tag === 'style' || (tag === 'link' && node.getAttribute('rel') === 'stylesheet')) {
      queueMicrotask(() => this.onSheetAdded(node as HTMLStyleElement | HTMLLinkElement));
    }
  }
}
