import { nodeRegistry, sanitizeNode, serializeFormState } from './node-registry.js';
import type { FullSnapshotEvent, SerializedNode } from './events.js';

function serializeAttributes(el: Element): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const attr of Array.from(el.attributes)) attrs[attr.name] = attr.value;
  return attrs;
}

function serializeNode(node: Node, blockSelectors: string[]): SerializedNode | null {
  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as Element;
    const sanitized = sanitizeNode(el, blockSelectors);

    if (sanitized === null) return null;

    const nodeId = nodeRegistry.getId(el); // always on the original node

    if (sanitized !== el) {
      // Placeholder: blockSelectors privacy mask OR script/noscript security replacement.
      // Serialize the placeholder's tagName/attributes; do NOT recurse into original children.
      return {
        nodeType: 1,
        tagName: sanitized.tagName.toLowerCase(),
        attributes: serializeAttributes(sanitized),
        nodeId,
        blocked: true,
      };
    }

    // Original node (sanitized in place): recurse into its children.
    const childNodes: SerializedNode[] = [];
    for (const child of Array.from(el.childNodes)) {
      const serialized = serializeNode(child, blockSelectors);
      if (serialized !== null) childNodes.push(serialized);
    }

    const result: SerializedNode = {
      nodeType: 1,
      tagName: el.tagName.toLowerCase(),
      attributes: serializeAttributes(el),
      childNodes,
      nodeId,
    };

    const formState = serializeFormState(el);
    if (formState !== null) result.formState = formState;

    return result;
  }

  if (node.nodeType === Node.TEXT_NODE) {
    const text = node as Text;
    if (text.parentElement?.tagName === 'SCRIPT') return null;
    return {
      nodeType: 3,
      textContent: text.data,
      nodeId: nodeRegistry.getId(text),
    };
  }

  return null; // comment, processing instruction, doctype, etc.
}

export function takeSnapshot(root: Element, blockSelectors: string[]): FullSnapshotEvent {
  const node = serializeNode(root, blockSelectors)!;

  const adoptedSheets: string[] = [];
  try {
    for (const sheet of document.adoptedStyleSheets) {
      try {
        adoptedSheets.push(Array.from(sheet.cssRules).map(r => r.cssText).join('\n'));
      } catch {
        adoptedSheets.push(''); // cross-origin sheet — not readable
      }
    }
  } catch { /* adoptedStyleSheets not supported */ }

  return {
    type: 'full-snapshot',
    node,
    adoptedSheets,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
  };
}
