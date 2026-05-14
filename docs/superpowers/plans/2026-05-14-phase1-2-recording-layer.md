# Phase 1.2 — DOM + Event Recording Layer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wire a live DOM recording layer (NodeRegistry, MutationObserver, EventCapturer, CSSObserver, sanitization) into the Phase 1.1 recorder so real browser events flow as typed `RecordingEvent` objects through the dispatcher.

**Architecture:** Six focused modules under `src/recording/` communicate only through `globalDispatchers` (already exported from `dispatcher.ts`) and a lightweight coordinator that reference-counts installs. The dispatcher grows one method (`record()`, a no-op stub) that Phase 1.3 will replace with binary encoding. All recording tests run under a separate JSDOM Vitest config; transport/worker tests remain on node.

**Tech Stack:** TypeScript ESM, Vitest 1.6 (JSDOM for recording tests), JSDOM MutationObserver, Web APIs (history, performance.now, ClipboardEvent, DragEvent)

---

## File Map

**New source files:**

| File | Responsibility |
|------|----------------|
| `packages/core/src/recording/events.ts` | `RecordingEvent` discriminated union, `FormState`, `SerializedNode` |
| `packages/core/src/recording/node-registry.ts` | `NodeRegistry` singleton, `sanitizeAttribute`, `sanitizeSvgTree`, `sanitizeNode`, `serializeFormState` |
| `packages/core/src/recording/dom-observer.ts` | `DOMObserver` class — MutationObserver, fan-out to dispatchers |
| `packages/core/src/recording/css-observer.ts` | `CSSObserver` class — adoptedStyleSheets proxy, sheet wrapping |
| `packages/core/src/recording/event-capturer.ts` | `EventCapturer` class — all 11 event categories, SPA patches |
| `packages/core/src/recording/index.ts` | `installRecording` / `uninstallRecording` coordinator |

**Modified source files:**

| File | Change |
|------|--------|
| `packages/core/src/dispatcher.ts` | Add `record(event: RecordingEvent): void` to interface + `createDispatcher` |
| `packages/core/src/recorder.ts` | Call `installRecording`/`uninstallRecording` in start/stop/discard |
| `packages/core/package.json` | Add `test:recording` and `test:unit` scripts |

**New config + test files:**

| File | Purpose |
|------|---------|
| `packages/core/vitest.recording.config.ts` | JSDOM environment for recording tests |
| `packages/core/test/recording/node-registry.test.ts` | NodeRegistry + sanitize |
| `packages/core/test/recording/dom-observer.test.ts` | DOMObserver mutations |
| `packages/core/test/recording/css-observer.test.ts` | CSSObserver sheets |
| `packages/core/test/recording/event-capturer.test.ts` | EventCapturer events + patches |
| `packages/core/test/recording/recording-coordinator.test.ts` | installRecording lifecycle |

---

## Task 1: Test infrastructure

**Files:**
- Create: `packages/core/vitest.recording.config.ts`
- Modify: `packages/core/package.json`

- [ ] **Step 1: Create the JSDOM Vitest config**

  `packages/core/vitest.recording.config.ts`:
  ```typescript
  import { defineConfig } from 'vitest/config';

  export default defineConfig({
    test: {
      environment: 'jsdom',
      include: ['test/recording/**/*.test.ts'],
    },
  });
  ```

- [ ] **Step 2: Add scripts to package.json**

  In `packages/core/package.json`, add two scripts under `"scripts"`:
  ```json
  "test:unit":      "vitest run",
  "test:recording": "vitest run --config vitest.recording.config.ts"
  ```

- [ ] **Step 3: Create the test/recording directory and verify the config loads**

  ```bash
  mkdir -p packages/core/test/recording
  cd packages/core && npx vitest run --config vitest.recording.config.ts --reporter=verbose 2>&1 | head -10
  ```
  Expected: exits cleanly with "No test files found" or 0 tests run — not an error.

- [ ] **Step 4: Commit**

  ```bash
  git add packages/core/vitest.recording.config.ts packages/core/package.json packages/core/test/recording/.gitkeep
  git commit -m "chore: add JSDOM vitest config and test:recording script for Phase 1.2"
  ```

---

## Task 2: RecordingEvent union

**Files:**
- Create: `packages/core/src/recording/events.ts`

These are TypeScript types only. No runtime tests needed — the type system validates them at compile time. They are the contract all other modules depend on.

- [ ] **Step 1: Create `src/recording/events.ts`**

  ```typescript
  export type NodeAddedEvent   = { type: 'node-added';   nodeId: number; parentId: number; nextSiblingId: number | null; serialized: SerializedNode }
  export type NodeRemovedEvent = { type: 'node-removed'; nodeId: number }
  export type AttrChangeEvent  = { type: 'attr-change';  nodeId: number; name: string; value: string | null; ts: number }
  export type CharDataEvent    = { type: 'char-data';    nodeId: number; text: string; ts: number }
  // retargeted: true when composedPath()[0] !== e.target (Shadow DOM re-targeting)
  export type PointerEvent_    = { type: 'pointer';      kind: 'pointerdown' | 'pointermove' | 'pointerup'; targetNodeId: number; retargeted: boolean; ts: number }
  export type KeyboardEvent_   = { type: 'keyboard';     kind: 'keydown' | 'keyup'; key: string; ts: number }
  export type InputEvent_      = { type: 'input';        targetNodeId: number; value: string; ts: number }
  export type FocusEvent_      = { type: 'focus';        kind: 'focusin' | 'focusout'; targetNodeId: number; ts: number }
  export type ScrollEvent_     = { type: 'scroll';       targetNodeId: number; x: number; y: number; ts: number }
  export type ResizeEvent_     = { type: 'resize';       width: number; height: number; ts: number }
  export type VisibilityEvent_ = { type: 'visibility';   hidden: boolean; ts: number }
  export type SelectionEvent_  = { type: 'selection';    text: string; ts: number }
  export type NavigationEvent_ = { type: 'navigation';   url: string; method: 'push' | 'replace' | 'pop'; ts: number }
  export type ClipboardEvent_  = { type: 'clipboard';    kind: 'paste' | 'copy' | 'cut'; targetNodeId: number; content: string; ts: number }
  export type DragEvent_       = { type: 'drag';         kind: 'dragstart' | 'drop'; targetNodeId: number; content: string; ts: number }
  export type CSSInsertEvent   = { type: 'css-insert';   sheetId: number; rule: string; index: number; ts: number }
  export type CSSDeleteEvent   = { type: 'css-delete';   sheetId: number; index: number; ts: number }
  export type CSSReplaceEvent  = { type: 'css-replace';  sheetId: number; text: string; ts: number }

  export type RecordingEvent =
    | NodeAddedEvent | NodeRemovedEvent | AttrChangeEvent | CharDataEvent
    | PointerEvent_ | KeyboardEvent_ | InputEvent_ | FocusEvent_ | ScrollEvent_
    | ResizeEvent_ | VisibilityEvent_ | SelectionEvent_ | NavigationEvent_
    | ClipboardEvent_ | DragEvent_ | CSSInsertEvent | CSSDeleteEvent | CSSReplaceEvent;

  export interface FormState {
    liveValue?: string;
    liveChecked?: boolean;
    liveSelectedIndex?: number;
  }

  // Minimal shape for Phase 1.2 — full schema added in Phase 1.3
  export interface SerializedNode {
    nodeType: number;
    tagName?: string;
    attributes?: Record<string, string>;
    childNodes?: SerializedNode[];
    textContent?: string;
    nodeId: number;
    blocked?: boolean;
    formState?: FormState;
  }
  ```

- [ ] **Step 2: Typecheck**

  ```bash
  cd packages/core && npm run typecheck
  ```
  Expected: no errors.

- [ ] **Step 3: Commit**

  ```bash
  git add packages/core/src/recording/events.ts
  git commit -m "feat(recording): add RecordingEvent discriminated union and shared types"
  ```

---

## Task 3: NodeRegistry

**Files:**
- Create: `packages/core/src/recording/node-registry.ts`
- Create: `packages/core/test/recording/node-registry.test.ts`

`NodeRegistry` is a module-level singleton (one instance shared across all recorders). It wraps a `WeakMap<Node, number>` with an auto-incrementing counter so that `getId` is lazy (assigns on first call).

- [ ] **Step 1: Write failing tests for `NodeRegistry`**

  `packages/core/test/recording/node-registry.test.ts`:
  ```typescript
  import { describe, it, expect } from 'vitest';
  import { NodeRegistry } from '../../src/recording/node-registry.js';

  describe('NodeRegistry', () => {
    it('getId assigns a new ID on first call and returns the same ID on repeat calls', () => {
      const reg = new NodeRegistry();
      const div = document.createElement('div');
      const id1 = reg.getId(div);
      const id2 = reg.getId(div);
      expect(typeof id1).toBe('number');
      expect(id1).toBe(id2);
    });

    it('different nodes get different IDs', () => {
      const reg = new NodeRegistry();
      const a = document.createElement('div');
      const b = document.createElement('span');
      expect(reg.getId(a)).not.toBe(reg.getId(b));
    });

    it('has() returns false before getId, true after', () => {
      const reg = new NodeRegistry();
      const el = document.createElement('p');
      expect(reg.has(el)).toBe(false);
      reg.getId(el);
      expect(reg.has(el)).toBe(true);
    });
  });
  ```

- [ ] **Step 2: Run the test and confirm it fails**

  ```bash
  cd packages/core && npm run test:recording -- --reporter=verbose 2>&1 | grep -E "FAIL|Error|Cannot find"
  ```
  Expected: fails with "Cannot find module" or similar.

- [ ] **Step 3: Implement `NodeRegistry`**

  `packages/core/src/recording/node-registry.ts` (partial — more functions added in Task 4):
  ```typescript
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
  ```

  Add stubs for the functions that Task 4 will implement (keeps TypeScript happy for imports):
  ```typescript
  export function sanitizeAttribute(_name: string, _value: string): { name: string; value: string } | null { return null; }
  export function sanitizeSvgTree(_svg: Element): void {}
  export function sanitizeNode(_node: Element, _blockSelectors: string[]): Element | null { return _node; }
  export function serializeFormState(_node: Element): FormState | null { return null; }
  ```

- [ ] **Step 4: Run the test and confirm it passes**

  ```bash
  cd packages/core && npm run test:recording -- --reporter=verbose
  ```
  Expected: 3 tests pass.

- [ ] **Step 5: Commit**

  ```bash
  git add packages/core/src/recording/node-registry.ts packages/core/test/recording/node-registry.test.ts
  git commit -m "feat(recording): add NodeRegistry singleton with getId/has"
  ```

---

## Task 4: Sanitize functions

**Files:**
- Modify: `packages/core/src/recording/node-registry.ts` (replace stubs with real implementations)
- Modify: `packages/core/test/recording/node-registry.test.ts` (add tests)

- [ ] **Step 1: Write failing tests for `sanitizeAttribute`**

  Append to `packages/core/test/recording/node-registry.test.ts`:
  ```typescript
  import { sanitizeAttribute } from '../../src/recording/node-registry.js';

  describe('sanitizeAttribute', () => {
    it('drops event handler attributes (onclick, onmouseover, etc.)', () => {
      expect(sanitizeAttribute('onclick', 'alert(1)')).toBeNull();
      expect(sanitizeAttribute('onmouseover', 'x()')).toBeNull();
      expect(sanitizeAttribute('ONCLICK', 'x')).toBeNull();
    });

    it('drops javascript: in URL attributes', () => {
      expect(sanitizeAttribute('href', 'javascript:void(0)')).toBeNull();
      expect(sanitizeAttribute('src', '  javascript:alert(1)')).toBeNull();
      expect(sanitizeAttribute('action', 'JAVASCRIPT:x')).toBeNull();
    });

    it('drops data:text/html in URL attributes', () => {
      expect(sanitizeAttribute('href', 'data:text/html,<script>x</script>')).toBeNull();
    });

    it('passes clean attributes unchanged', () => {
      expect(sanitizeAttribute('class', 'foo')).toEqual({ name: 'class', value: 'foo' });
      expect(sanitizeAttribute('href', 'https://example.com')).toEqual({ name: 'href', value: 'https://example.com' });
      expect(sanitizeAttribute('data-x', 'value')).toEqual({ name: 'data-x', value: 'value' });
    });
  });
  ```

- [ ] **Step 2: Run and confirm the new tests fail**

  ```bash
  cd packages/core && npm run test:recording -- --reporter=verbose 2>&1 | grep -E "FAIL|✗|×"
  ```

- [ ] **Step 3: Implement `sanitizeAttribute`**

  Replace the stub in `packages/core/src/recording/node-registry.ts`:
  ```typescript
  const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction']);

  export function sanitizeAttribute(name: string, value: string): { name: string; value: string } | null {
    if (/^on[a-z]+$/i.test(name)) return null;
    if (URL_ATTRS.has(name.toLowerCase())) {
      const trimmed = value.trim().toLowerCase();
      if (trimmed.startsWith('javascript:') || trimmed.startsWith('data:text/html')) return null;
    }
    return { name, value };
  }
  ```

- [ ] **Step 4: Write failing tests for `sanitizeSvgTree`**

  Append to `packages/core/test/recording/node-registry.test.ts`:
  ```typescript
  import { sanitizeSvgTree } from '../../src/recording/node-registry.js';

  describe('sanitizeSvgTree', () => {
    it('removes <script> descendants', () => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      const script = document.createElementNS('http://www.w3.org/2000/svg', 'script');
      script.textContent = 'alert(1)';
      svg.appendChild(script);
      sanitizeSvgTree(svg);
      expect(svg.querySelector('script')).toBeNull();
    });

    it('neutralizes xlink:href javascript: attributes', () => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('xlink:href', 'javascript:alert(1)');
      svg.appendChild(use);
      sanitizeSvgTree(svg);
      expect(use.getAttribute('xlink:href')).toBe('#');
    });

    it('neutralizes href javascript: attributes', () => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      const a = document.createElementNS('http://www.w3.org/2000/svg', 'a');
      a.setAttribute('href', 'javascript:void(0)');
      svg.appendChild(a);
      sanitizeSvgTree(svg);
      expect(a.getAttribute('href')).toBe('#');
    });
  });
  ```

- [ ] **Step 5: Implement `sanitizeSvgTree`**

  Replace the stub in `packages/core/src/recording/node-registry.ts`:
  ```typescript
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
  ```

- [ ] **Step 6: Write failing tests for `sanitizeNode`**

  Append to `packages/core/test/recording/node-registry.test.ts`:
  ```typescript
  import { sanitizeNode } from '../../src/recording/node-registry.js';

  describe('sanitizeNode', () => {
    it('returns a placeholder span for <script>', () => {
      const script = document.createElement('script');
      script.textContent = 'alert(1)';
      const result = sanitizeNode(script, []);
      expect(result).not.toBeNull();
      expect(result).not.toBe(script);
      expect((result as Element).getAttribute('data-sr-placeholder')).toBe('script');
    });

    it('returns a placeholder span for <noscript>', () => {
      const noscript = document.createElement('noscript');
      const result = sanitizeNode(noscript, []);
      expect(result).not.toBeNull();
      expect((result as Element).getAttribute('data-sr-placeholder')).toBe('script');
    });

    it('returns null for <meta http-equiv="refresh">', () => {
      const meta = document.createElement('meta');
      meta.setAttribute('http-equiv', 'refresh');
      expect(sanitizeNode(meta, [])).toBeNull();
    });

    it('returns a blocked placeholder for elements matching blockSelectors', () => {
      const div = document.createElement('div');
      div.className = 'secret';
      const result = sanitizeNode(div, ['.secret']);
      expect(result).not.toBeNull();
      expect(result).not.toBe(div);
      expect((result as Element).hasAttribute('data-sr-blocked')).toBe(true);
      expect((result as Element).getAttribute('data-sr-original-tag')).toBe('div');
    });

    it('returns the original element after stripping bad attributes', () => {
      const div = document.createElement('div');
      div.setAttribute('onclick', 'x()');
      div.setAttribute('class', 'ok');
      const result = sanitizeNode(div, []);
      expect(result).toBe(div);
      expect(div.hasAttribute('onclick')).toBe(false);
      expect(div.getAttribute('class')).toBe('ok');
    });

    it('skips invalid blockSelectors without throwing', () => {
      const div = document.createElement('div');
      expect(() => sanitizeNode(div, [':::invalid'])).not.toThrow();
    });
  });
  ```

- [ ] **Step 7: Implement `sanitizeNode`**

  Replace the stub in `packages/core/src/recording/node-registry.ts`:
  ```typescript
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
      if (sanitizeAttribute(attr.name, attr.value) === null) {
        node.removeAttribute(attr.name);
      }
    }
    return node;
  }
  ```

- [ ] **Step 8: Write failing tests for `serializeFormState`**

  Append to `packages/core/test/recording/node-registry.test.ts`:
  ```typescript
  import { serializeFormState } from '../../src/recording/node-registry.js';

  describe('serializeFormState', () => {
    it('returns liveValue for text input', () => {
      const input = document.createElement('input');
      input.type = 'text';
      input.value = 'hello';
      expect(serializeFormState(input)).toEqual({ liveValue: 'hello' });
    });

    it('returns liveChecked for checkbox', () => {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = true;
      expect(serializeFormState(cb)).toEqual({ liveChecked: true });
    });

    it('returns liveSelectedIndex for select', () => {
      const sel = document.createElement('select');
      const opt = document.createElement('option');
      sel.appendChild(opt);
      sel.selectedIndex = 0;
      expect(serializeFormState(sel)).toEqual({ liveSelectedIndex: 0 });
    });

    it('returns liveValue for textarea', () => {
      const ta = document.createElement('textarea');
      ta.value = 'text';
      expect(serializeFormState(ta)).toEqual({ liveValue: 'text' });
    });

    it('returns null for non-form elements', () => {
      expect(serializeFormState(document.createElement('div'))).toBeNull();
    });
  });
  ```

- [ ] **Step 9: Implement `serializeFormState`**

  Replace the stub in `packages/core/src/recording/node-registry.ts`:
  ```typescript
  export function serializeFormState(node: Element): FormState | null {
    const tag = node.tagName.toLowerCase();
    if (tag === 'input') {
      const input = node as HTMLInputElement;
      if (input.type === 'checkbox' || input.type === 'radio') return { liveChecked: input.checked };
      return { liveValue: input.value };
    }
    if (tag === 'textarea') return { liveValue: (node as HTMLTextAreaElement).value };
    if (tag === 'select') return { liveSelectedIndex: (node as HTMLSelectElement).selectedIndex };
    return null;
  }
  ```

- [ ] **Step 10: Run all recording tests and confirm all pass**

  ```bash
  cd packages/core && npm run test:recording -- --reporter=verbose
  ```
  Expected: all NodeRegistry tests pass.

- [ ] **Step 11: Run the unit (node) tests to confirm no regressions**

  ```bash
  cd packages/core && npm run test:unit
  ```
  Expected: all existing tests pass.

- [ ] **Step 12: Commit**

  ```bash
  git add packages/core/src/recording/node-registry.ts packages/core/test/recording/node-registry.test.ts
  git commit -m "feat(recording): add sanitizeAttribute, sanitizeSvgTree, sanitizeNode, serializeFormState"
  ```

---

## Task 5: Dispatcher extension

**Files:**
- Modify: `packages/core/src/dispatcher.ts`

The `Dispatcher` interface grows one method: `record(event: RecordingEvent): void`. The implementation is a no-op stub in Phase 1.2. Use `import type` to avoid a circular dependency (`recording/events.ts` → nothing; `dispatcher.ts` → `recording/events.ts` type-only; `recording/*.ts` → `dispatcher.ts`).

- [ ] **Step 1: Add `import type` and extend the interface**

  Replace the entire content of `packages/core/src/dispatcher.ts`:
  ```typescript
  // Global patches install once per page and fan out to all active recorder instances.
  // stop() unregisters the dispatcher — it does NOT remove the global patch.

  import type { RecordingEvent } from './recording/events.js';

  export interface Dispatcher {
    active: boolean;
    record(event: RecordingEvent): void;
  }

  export const globalDispatchers = new Set<Dispatcher>();

  export function createDispatcher(): Dispatcher {
    const dispatcher: Dispatcher = {
      active: true,
      record(_event: RecordingEvent): void {
        // Stub: Phase 1.3 replaces with binary encode → writeSlot / mcBuffer.writeEvent
      },
    };
    globalDispatchers.add(dispatcher);
    return dispatcher;
  }

  export function removeDispatcher(dispatcher: Dispatcher): void {
    dispatcher.active = false;
    globalDispatchers.delete(dispatcher);
  }
  ```

- [ ] **Step 2: Typecheck to verify no circular dependency**

  ```bash
  cd packages/core && npm run typecheck
  ```
  Expected: no errors.

- [ ] **Step 3: Run existing unit tests to confirm no regressions**

  ```bash
  cd packages/core && npm run test:unit
  ```
  Expected: all existing tests pass.

- [ ] **Step 4: Commit**

  ```bash
  git add packages/core/src/dispatcher.ts
  git commit -m "feat(recording): add record() stub to Dispatcher interface (Phase 1.3 will encode)"
  ```

---

## Task 6: DOMObserver

**Files:**
- Create: `packages/core/src/recording/dom-observer.ts`
- Create: `packages/core/test/recording/dom-observer.test.ts`

`DOMObserver` wraps a `MutationObserver` on `document.documentElement`. It fans out mutations to all active dispatchers and calls an `onSheetAdded` callback (via `queueMicrotask`) when a `<style>` or `<link rel="stylesheet">` is added.

- [ ] **Step 1: Write failing tests**

  `packages/core/test/recording/dom-observer.test.ts`:
  ```typescript
  import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
  import { DOMObserver } from '../../src/recording/dom-observer.js';
  import { globalDispatchers } from '../../src/dispatcher.js';
  import type { Dispatcher } from '../../src/dispatcher.js';
  import type { RecordingEvent } from '../../src/recording/events.js';

  let observer: DOMObserver;
  let dispatcher: Dispatcher;
  let events: RecordingEvent[];
  let onSheetAdded: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    events = [];
    dispatcher = { active: true, record: (e) => events.push(e) };
    globalDispatchers.add(dispatcher);
    onSheetAdded = vi.fn();
    observer = new DOMObserver(onSheetAdded, []);
    observer.install();
  });

  afterEach(() => {
    observer.disconnect();
    globalDispatchers.delete(dispatcher);
  });

  describe('DOMObserver — childList', () => {
    it('emits node-added when an element is appended', async () => {
      const div = document.createElement('div');
      document.body.appendChild(div);
      await Promise.resolve();
      expect(events.some(e => e.type === 'node-added')).toBe(true);
      const ev = events.find(e => e.type === 'node-added')!;
      expect(ev.type).toBe('node-added');
    });

    it('emits node-removed for elements that had a prior ID', async () => {
      const div = document.createElement('div');
      document.body.appendChild(div);
      await Promise.resolve();
      events.length = 0; // clear node-added
      document.body.removeChild(div);
      await Promise.resolve();
      expect(events.some(e => e.type === 'node-removed')).toBe(true);
    });

    it('does NOT emit node-removed for elements never seen by the registry', async () => {
      // element removed without ever being observed/added
      const div = document.createElement('div');
      // add it directly to JSDOM without triggering the observer first
      // by disconnecting, inserting, then reconnecting
      observer.disconnect();
      document.body.appendChild(div);
      observer.install();
      events.length = 0;
      document.body.removeChild(div);
      await Promise.resolve();
      expect(events.filter(e => e.type === 'node-removed')).toHaveLength(0);
    });
  });

  describe('DOMObserver — attributes', () => {
    it('emits attr-change for clean attribute mutations', async () => {
      const div = document.createElement('div');
      document.body.appendChild(div);
      await Promise.resolve();
      events.length = 0;
      div.setAttribute('class', 'new-class');
      await Promise.resolve();
      const ev = events.find(e => e.type === 'attr-change');
      expect(ev).toBeDefined();
      if (ev?.type === 'attr-change') expect(ev.name).toBe('class');
    });

    it('does NOT emit attr-change for on* attributes (sanitizeAttribute drops them)', async () => {
      const div = document.createElement('div');
      document.body.appendChild(div);
      await Promise.resolve();
      events.length = 0;
      div.setAttribute('onclick', 'x()');
      await Promise.resolve();
      expect(events.filter(e => e.type === 'attr-change')).toHaveLength(0);
    });
  });

  describe('DOMObserver — characterData', () => {
    it('emits char-data for text node changes', async () => {
      const p = document.createElement('p');
      const text = document.createTextNode('hello');
      p.appendChild(text);
      document.body.appendChild(p);
      await Promise.resolve();
      events.length = 0;
      text.data = 'world';
      await Promise.resolve();
      expect(events.some(e => e.type === 'char-data')).toBe(true);
    });

    it('does NOT emit char-data for text inside <script>', async () => {
      const script = document.createElement('script');
      const text = document.createTextNode('console.log(1)');
      script.appendChild(text);
      document.body.appendChild(script);
      await Promise.resolve();
      events.length = 0;
      text.data = 'alert(1)';
      await Promise.resolve();
      expect(events.filter(e => e.type === 'char-data')).toHaveLength(0);
    });

    it('does NOT emit char-data for text inside <style>', async () => {
      const style = document.createElement('style');
      const text = document.createTextNode('.a { color: red }');
      style.appendChild(text);
      document.body.appendChild(style);
      await Promise.resolve();
      events.length = 0;
      text.data = '.a { color: blue }';
      await Promise.resolve();
      expect(events.filter(e => e.type === 'char-data')).toHaveLength(0);
    });
  });

  describe('DOMObserver — sheet detection', () => {
    it('calls onSheetAdded after microtask when <style> is appended', async () => {
      const style = document.createElement('style');
      document.head.appendChild(style);
      // MutationObserver fires in first microtask, queueMicrotask fires in second
      await Promise.resolve();
      await Promise.resolve();
      expect(onSheetAdded).toHaveBeenCalledWith(style);
    });
  });
  ```

- [ ] **Step 2: Run tests and confirm they fail**

  ```bash
  cd packages/core && npm run test:recording -- --reporter=verbose 2>&1 | grep -E "FAIL|Cannot find"
  ```

- [ ] **Step 3: Implement `DOMObserver`**

  `packages/core/src/recording/dom-observer.ts`:
  ```typescript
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
          if (result === null) continue;
          emit({ type: 'attr-change', nodeId: nodeRegistry.getId(el), name: result.name, value, ts: performance.now() });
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
  ```

- [ ] **Step 4: Run recording tests and confirm all pass**

  ```bash
  cd packages/core && npm run test:recording -- --reporter=verbose
  ```

- [ ] **Step 5: Typecheck**

  ```bash
  cd packages/core && npm run typecheck
  ```

- [ ] **Step 6: Commit**

  ```bash
  git add packages/core/src/recording/dom-observer.ts packages/core/test/recording/dom-observer.test.ts
  git commit -m "feat(recording): add DOMObserver with mutation fan-out, sheet detection, and sanitization"
  ```

---

## Task 7: CSSObserver

**Files:**
- Create: `packages/core/src/recording/css-observer.ts`
- Create: `packages/core/test/recording/css-observer.test.ts`

`CSSObserver` has two module-level singletons (`wrappedSheets`, `sheetRegistry`) that persist across recorder sessions so that double-wrapping is impossible even across stop/start cycles.

- [ ] **Step 1: Write failing tests**

  `packages/core/test/recording/css-observer.test.ts`:
  ```typescript
  import { describe, it, expect, beforeEach, afterEach } from 'vitest';
  import { CSSObserver } from '../../src/recording/css-observer.js';
  import { globalDispatchers } from '../../src/dispatcher.js';
  import type { Dispatcher } from '../../src/dispatcher.js';
  import type { RecordingEvent } from '../../src/recording/events.js';

  let cssObserver: CSSObserver;
  let dispatcher: Dispatcher;
  let events: RecordingEvent[];

  beforeEach(() => {
    events = [];
    dispatcher = { active: true, record: (e) => events.push(e) };
    globalDispatchers.add(dispatcher);
    cssObserver = new CSSObserver();
    cssObserver.install();
  });

  afterEach(() => {
    cssObserver.restore();
    globalDispatchers.delete(dispatcher);
  });

  describe('CSSObserver — wrapDocumentStyleSheets', () => {
    it('wraps sheets already in document.styleSheets at install time', () => {
      const style = document.createElement('style');
      style.textContent = '.a {}';
      document.head.appendChild(style);
      // reinstall so wrapDocumentStyleSheets picks up the style
      cssObserver.restore();
      cssObserver = new CSSObserver();
      cssObserver.install();
      const sheet = style.sheet!;
      sheet.insertRule('.b { color: red }', 0);
      expect(events.some(e => e.type === 'css-insert')).toBe(true);
      document.head.removeChild(style);
    });
  });

  describe('CSSObserver — insertRule / deleteRule', () => {
    it('emits css-insert with the actual insertion index (return value)', () => {
      const sheet = new CSSStyleSheet();
      document.adoptedStyleSheets = [sheet];
      const idx = sheet.insertRule('.x { color: red }', 0);
      const ev = events.find(e => e.type === 'css-insert');
      expect(ev).toBeDefined();
      if (ev?.type === 'css-insert') {
        expect(ev.rule).toBe('.x { color: red }');
        expect(ev.index).toBe(idx);
      }
    });

    it('emits css-delete', () => {
      const sheet = new CSSStyleSheet();
      document.adoptedStyleSheets = [sheet];
      sheet.insertRule('.x { color: red }', 0);
      events.length = 0;
      sheet.deleteRule(0);
      const ev = events.find(e => e.type === 'css-delete');
      expect(ev).toBeDefined();
      if (ev?.type === 'css-delete') expect(ev.index).toBe(0);
    });
  });

  describe('CSSObserver — double-wrap guard', () => {
    it('insertRule fires only one event when sheet is in both adoptedStyleSheets and styleSheets', () => {
      // install wraps existing styleSheets; adoptedStyleSheets setter also wraps
      const style = document.createElement('style');
      document.head.appendChild(style);
      cssObserver.restore();
      cssObserver = new CSSObserver();
      cssObserver.install();
      // Now manually trigger adoptedStyleSheets set with the same sheet — guard must stop double-wrap
      const sheet = style.sheet!;
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      events.length = 0;
      sheet.insertRule('.z {}', 0);
      expect(events.filter(e => e.type === 'css-insert')).toHaveLength(1);
      document.head.removeChild(style);
    });
  });

  describe('CSSObserver — adoptedStyleSheets proxy', () => {
    it('wraps sheets set via adoptedStyleSheets and emits css-insert on insertRule', () => {
      const sheet = new CSSStyleSheet();
      document.adoptedStyleSheets = [sheet];
      sheet.insertRule('.test { color: blue }', 0);
      expect(events.some(e => e.type === 'css-insert')).toBe(true);
    });

    it('after restore(), setting adoptedStyleSheets produces no events', () => {
      cssObserver.restore();
      const sheet = new CSSStyleSheet();
      document.adoptedStyleSheets = [sheet];
      sheet.insertRule('.x {}', 0);
      expect(events.filter(e => e.type === 'css-insert')).toHaveLength(0);
    });
  });

  describe('CSSObserver — handleSheetAdded', () => {
    it('wraps a <style> sheet and emits css-insert on subsequent insertRule', () => {
      const style = document.createElement('style');
      document.head.appendChild(style);
      cssObserver.handleSheetAdded(style);
      style.sheet!.insertRule('.a {}', 0);
      expect(events.some(e => e.type === 'css-insert')).toBe(true);
      document.head.removeChild(style);
    });
  });
  ```

- [ ] **Step 2: Run tests and confirm they fail**

  ```bash
  cd packages/core && npm run test:recording -- --reporter=verbose 2>&1 | grep -E "FAIL|Cannot find"
  ```

- [ ] **Step 3: Implement `CSSObserver`**

  `packages/core/src/recording/css-observer.ts`:
  ```typescript
  import { globalDispatchers } from '../dispatcher.js';
  import type { RecordingEvent } from './events.js';

  function emit(event: RecordingEvent): void {
    for (const d of globalDispatchers) {
      if (d.active) d.record(event);
    }
  }

  class SheetRegistry {
    private map = new WeakMap<CSSStyleSheet, number>();
    private counter = 0;
    register(sheet: CSSStyleSheet): number {
      if (!this.map.has(sheet)) this.map.set(sheet, ++this.counter);
      return this.map.get(sheet)!;
    }
  }

  // Module-level — persists across recorder sessions to prevent double-wrapping
  const wrappedSheets = new WeakSet<CSSStyleSheet>();
  const sheetRegistry = new SheetRegistry();

  function wrapCSSStyleSheet(sheet: CSSStyleSheet): void {
    if (wrappedSheets.has(sheet)) return;
    wrappedSheets.add(sheet);
    const sheetId = sheetRegistry.register(sheet);

    const origInsert = sheet.insertRule.bind(sheet);
    sheet.insertRule = (rule: string, index = 0): number => {
      const actual = origInsert(rule, index);
      emit({ type: 'css-insert', sheetId, rule, index: actual, ts: performance.now() });
      return actual;
    };

    const origDelete = sheet.deleteRule.bind(sheet);
    sheet.deleteRule = (index: number): void => {
      origDelete(index);
      emit({ type: 'css-delete', sheetId, index, ts: performance.now() });
    };

    const origReplace = (sheet as unknown as { replaceSync(text: string): void }).replaceSync?.bind(sheet);
    if (origReplace) {
      (sheet as unknown as { replaceSync(text: string): void }).replaceSync = (text: string): void => {
        origReplace(text);
        emit({ type: 'css-replace', sheetId, text, ts: performance.now() });
      };
    }
  }

  export class CSSObserver {
    private prevDescriptor: PropertyDescriptor | null = null;

    install(): void {
      this.wrapExistingAdoptedSheets();
      this.installAdoptedProxy();
      this.wrapDocumentStyleSheets();
    }

    restore(): void {
      if (!this.prevDescriptor) return;
      Object.defineProperty(Document.prototype, 'adoptedStyleSheets', this.prevDescriptor);
      this.prevDescriptor = null;
    }

    handleSheetAdded(node: HTMLStyleElement | HTMLLinkElement): void {
      if (node.sheet) {
        wrapCSSStyleSheet(node.sheet);
        return;
      }
      if (node instanceof HTMLLinkElement) {
        node.addEventListener('load', () => {
          if (node.sheet) wrapCSSStyleSheet(node.sheet);
        }, { once: true });
      }
    }

    private wrapExistingAdoptedSheets(): void {
      try {
        for (const sheet of document.adoptedStyleSheets) wrapCSSStyleSheet(sheet);
      } catch { /* not supported */ }
    }

    private installAdoptedProxy(): void {
      const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'adoptedStyleSheets');
      if (!desc) return; // not supported (Safari < 16.4)
      this.prevDescriptor = desc;
      Object.defineProperty(Document.prototype, 'adoptedStyleSheets', {
        get: desc.get,
        set(newSheets: CSSStyleSheet[]) {
          for (const sheet of newSheets) wrapCSSStyleSheet(sheet);
          desc.set!.call(this, newSheets);
        },
        configurable: true,
      });
    }

    private wrapDocumentStyleSheets(): void {
      try {
        for (const sheet of Array.from(document.styleSheets)) {
          try { wrapCSSStyleSheet(sheet); } catch { /* cross-origin — skip */ }
        }
      } catch { /* not supported */ }
    }
  }
  ```

- [ ] **Step 4: Run recording tests and confirm all pass**

  ```bash
  cd packages/core && npm run test:recording -- --reporter=verbose
  ```

- [ ] **Step 5: Commit**

  ```bash
  git add packages/core/src/recording/css-observer.ts packages/core/test/recording/css-observer.test.ts
  git commit -m "feat(recording): add CSSObserver with adoptedStyleSheets proxy and sheet wrapping"
  ```

---

## Task 8: EventCapturer

**Files:**
- Create: `packages/core/src/recording/event-capturer.ts`
- Create: `packages/core/test/recording/event-capturer.test.ts`

Registration strategy: `propagating` events go on `document` when `captureEventsAt: 'document'`, on `window` otherwise. `doc-only` events always on `document` (except when `'window'`). `win-only` always on `window` (except when `'document'`). This prevents double-emission from overlapping capture listeners.

- [ ] **Step 1: Write failing tests**

  `packages/core/test/recording/event-capturer.test.ts`:
  ```typescript
  import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
  import { EventCapturer } from '../../src/recording/event-capturer.js';
  import { globalDispatchers } from '../../src/dispatcher.js';
  import type { Dispatcher } from '../../src/dispatcher.js';
  import type { RecordingEvent } from '../../src/recording/events.js';
  import { resolveConfig } from '../../src/config/resolve.js';

  const defaultConfig = resolveConfig({});

  let capturer: EventCapturer;
  let dispatcher: Dispatcher;
  let events: RecordingEvent[];

  beforeEach(() => {
    events = [];
    dispatcher = { active: true, record: (e) => events.push(e) };
    globalDispatchers.add(dispatcher);
    capturer = new EventCapturer(defaultConfig);
    capturer.install();
  });

  afterEach(() => {
    capturer.uninstall();
    globalDispatchers.delete(dispatcher);
  });

  describe('EventCapturer — pointer events', () => {
    it('emits pointer event on pointerdown', () => {
      const div = document.createElement('div');
      document.body.appendChild(div);
      div.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
      const ev = events.find(e => e.type === 'pointer');
      expect(ev).toBeDefined();
      if (ev?.type === 'pointer') expect(ev.kind).toBe('pointerdown');
    });
  });

  describe('EventCapturer — keyboard events', () => {
    it('emits keyboard event with key field', () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      const ev = events.find(e => e.type === 'keyboard');
      expect(ev).toBeDefined();
      if (ev?.type === 'keyboard') expect(ev.key).toBe('Enter');
    });
  });

  describe('EventCapturer — input events', () => {
    it('emits input event with value', () => {
      const input = document.createElement('input');
      input.value = 'hello';
      document.body.appendChild(input);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const ev = events.find(e => e.type === 'input');
      expect(ev).toBeDefined();
      if (ev?.type === 'input') expect(ev.value).toBe('hello');
    });

    it('emits input event for change on select', () => {
      const sel = document.createElement('select');
      const opt = document.createElement('option');
      opt.value = 'a';
      sel.appendChild(opt);
      sel.value = 'a';
      document.body.appendChild(sel);
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const ev = events.find(e => e.type === 'input');
      expect(ev).toBeDefined();
    });
  });

  describe('EventCapturer — focus events', () => {
    it('emits focus event with kind', () => {
      const input = document.createElement('input');
      document.body.appendChild(input);
      input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      const ev = events.find(e => e.type === 'focus');
      expect(ev).toBeDefined();
      if (ev?.type === 'focus') expect(ev.kind).toBe('focusin');
    });
  });

  describe('EventCapturer — scroll throttle', () => {
    it('emits first scroll and throttles subsequent within 16ms', () => {
      const nowSpy = vi.spyOn(performance, 'now');
      nowSpy.mockReturnValueOnce(100).mockReturnValueOnce(110).mockReturnValueOnce(120);
      const div = document.createElement('div');
      document.body.appendChild(div);
      div.dispatchEvent(new Event('scroll', { bubbles: false }));  // t=100: emits
      div.dispatchEvent(new Event('scroll', { bubbles: false }));  // t=110: suppressed (< 16)
      div.dispatchEvent(new Event('scroll', { bubbles: false }));  // t=120: suppressed (< 16)
      expect(events.filter(e => e.type === 'scroll')).toHaveLength(1);
      nowSpy.mockRestore();
    });

    it('emits scroll after 16ms has elapsed', () => {
      const nowSpy = vi.spyOn(performance, 'now');
      nowSpy.mockReturnValueOnce(100).mockReturnValueOnce(120);
      const div = document.createElement('div');
      document.body.appendChild(div);
      div.dispatchEvent(new Event('scroll', { bubbles: false })); // t=100: emits
      div.dispatchEvent(new Event('scroll', { bubbles: false })); // t=120: emits (>= 16)
      expect(events.filter(e => e.type === 'scroll')).toHaveLength(2);
      nowSpy.mockRestore();
    });

    it('emits page scroll x/y from window.scrollX/Y (not scrollLeft/Top)', () => {
      const nowSpy = vi.spyOn(performance, 'now').mockReturnValue(200);
      document.dispatchEvent(new Event('scroll', { bubbles: false }));
      const ev = events.find(e => e.type === 'scroll');
      expect(ev).toBeDefined();
      if (ev?.type === 'scroll') {
        // JSDOM window.scrollX/Y are 0 by default — just verify the event was emitted correctly
        expect(typeof ev.x).toBe('number');
        expect(typeof ev.y).toBe('number');
      }
      nowSpy.mockRestore();
    });
  });

  describe('EventCapturer — resize', () => {
    it('emits resize event with innerWidth/innerHeight', () => {
      window.dispatchEvent(new Event('resize'));
      const ev = events.find(e => e.type === 'resize');
      expect(ev).toBeDefined();
      if (ev?.type === 'resize') {
        expect(ev.width).toBe(window.innerWidth);
        expect(ev.height).toBe(window.innerHeight);
      }
    });
  });

  describe('EventCapturer — visibility', () => {
    it('emits visibility event', () => {
      document.dispatchEvent(new Event('visibilitychange'));
      expect(events.some(e => e.type === 'visibility')).toBe(true);
    });
  });

  describe('EventCapturer — SPA navigation', () => {
    it('emits navigation push on pushState', () => {
      history.pushState({}, '', '/new-path');
      const ev = events.find(e => e.type === 'navigation');
      expect(ev).toBeDefined();
      if (ev?.type === 'navigation') {
        expect(ev.method).toBe('push');
        expect(ev.url).toContain('/new-path');
      }
    });

    it('falls back to location.href when pushState URL is undefined', () => {
      const before = location.href;
      history.pushState({}, '', undefined as unknown as string);
      const ev = events.find(e => e.type === 'navigation');
      if (ev?.type === 'navigation') expect(ev.url).toBe(before);
    });

    it('emits navigation replace on replaceState', () => {
      history.replaceState({}, '', '/replaced');
      const ev = events.find(e => e.type === 'navigation');
      expect(ev).toBeDefined();
      if (ev?.type === 'navigation') expect(ev.method).toBe('replace');
    });

    it('redacts configured URL params', () => {
      history.pushState({}, '', '/path?token=secret&other=ok');
      const ev = events.find(e => e.type === 'navigation');
      if (ev?.type === 'navigation') {
        expect(ev.url).toContain('token=%5BREDACTED%5D');
        expect(ev.url).toContain('other=ok');
      }
    });

    it('emits navigation pop on popstate', () => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
      const ev = events.find(e => e.type === 'navigation');
      expect(ev).toBeDefined();
      if (ev?.type === 'navigation') expect(ev.method).toBe('pop');
    });
  });

  describe('EventCapturer — captureEventsAt: document', () => {
    it('does not capture resize (win-only) when captureEventsAt is document', () => {
      capturer.uninstall();
      capturer = new EventCapturer(resolveConfig({ captureEventsAt: 'document' }));
      capturer.install();
      events.length = 0;
      window.dispatchEvent(new Event('resize'));
      expect(events.filter(e => e.type === 'resize')).toHaveLength(0);
    });
  });

  describe('EventCapturer — uninstall', () => {
    it('removes all listeners and restores pushState after uninstall', () => {
      const originalPushState = history.pushState;
      capturer.uninstall();
      history.pushState({}, '', '/after-uninstall');
      expect(events.filter(e => e.type === 'navigation')).toHaveLength(0);
      // pushState should be restored (structural check)
      expect(typeof history.pushState).toBe('function');
      capturer.install(); // re-install for afterEach cleanup
      history.pushState = originalPushState; // ensure restored
    });
  });
  ```

- [ ] **Step 2: Run tests and confirm they fail**

  ```bash
  cd packages/core && npm run test:recording -- --reporter=verbose 2>&1 | grep -E "FAIL|Cannot find"
  ```

- [ ] **Step 3: Implement `EventCapturer`**

  `packages/core/src/recording/event-capturer.ts`:
  ```typescript
  import { nodeRegistry } from './node-registry.js';
  import { globalDispatchers } from '../dispatcher.js';
  import type { RecordingEvent } from './events.js';
  import type { SessionRecorderConfig } from '../config/types.js';

  function emit(event: RecordingEvent): void {
    for (const d of globalDispatchers) {
      if (d.active) d.record(event);
    }
  }

  function redactUrl(url: string, params: string[]): string {
    try {
      const u = new URL(url, location.href);
      for (const p of params) {
        if (u.searchParams.has(p)) u.searchParams.set(p, '[REDACTED]');
      }
      return u.toString();
    } catch { return url; }
  }

  export class EventCapturer {
    private listeners: Array<{ target: EventTarget; type: string; handler: EventListener }> = [];
    private prevPushState: typeof history.pushState | null = null;
    private prevReplaceState: typeof history.replaceState | null = null;
    private lastScrollTs = -Infinity;

    constructor(private config: SessionRecorderConfig) {}

    install(): void {
      const { captureEventsAt } = this.config;
      // propagating events: 'document' → document, 'window'/'both' → window
      const prop: EventTarget = captureEventsAt === 'document' ? document : window;

      this.on(prop, 'pointerdown',  this.handlePointer);
      this.on(prop, 'pointermove',  this.handlePointer);
      this.on(prop, 'pointerup',    this.handlePointer);
      this.on(prop, 'keydown',      this.handleKeyboard);
      this.on(prop, 'keyup',        this.handleKeyboard);
      this.on(prop, 'input',        this.handleInput);
      this.on(prop, 'change',       this.handleInput);
      this.on(prop, 'focusin',      this.handleFocus);
      this.on(prop, 'focusout',     this.handleFocus);
      this.on(prop, 'scroll',       this.handleScroll);
      this.on(prop, 'paste',        this.handleClipboard);
      this.on(prop, 'copy',         this.handleClipboard);
      this.on(prop, 'cut',          this.handleClipboard);
      this.on(prop, 'dragstart',    this.handleDrag);
      this.on(prop, 'drop',         this.handleDrag);

      // doc-only: skip when 'window'
      if (captureEventsAt !== 'window') {
        this.on(document, 'visibilitychange', this.handleVisibility);
        this.on(document, 'selectionchange',  this.handleSelection);
      }

      // win-only: skip when 'document'
      if (captureEventsAt !== 'document') {
        this.on(window, 'resize',   this.handleResize);
        this.on(window, 'popstate', this.handlePopstate);
      }

      // SPA patches
      this.prevPushState = history.pushState;
      this.prevReplaceState = history.replaceState;
      const self = this;
      history.pushState = (...args: Parameters<typeof history.pushState>) => {
        self.prevPushState!.apply(history, args);
        const rawUrl = args[2];
        const url = typeof rawUrl === 'string'
          ? redactUrl(rawUrl, self.config.privacy.redactUrlParams)
          : location.href;
        emit({ type: 'navigation', url, method: 'push', ts: performance.now() });
      };
      history.replaceState = (...args: Parameters<typeof history.replaceState>) => {
        self.prevReplaceState!.apply(history, args);
        const rawUrl = args[2];
        const url = typeof rawUrl === 'string'
          ? redactUrl(rawUrl, self.config.privacy.redactUrlParams)
          : location.href;
        emit({ type: 'navigation', url, method: 'replace', ts: performance.now() });
      };
    }

    uninstall(): void {
      for (const { target, type, handler } of this.listeners) {
        target.removeEventListener(type, handler, { capture: true });
      }
      this.listeners = [];
      if (this.prevPushState !== null) { history.pushState = this.prevPushState; this.prevPushState = null; }
      if (this.prevReplaceState !== null) { history.replaceState = this.prevReplaceState; this.prevReplaceState = null; }
    }

    private on(target: EventTarget, type: string, handler: EventListener): void {
      target.addEventListener(type, handler, { capture: true });
      this.listeners.push({ target, type, handler });
    }

    private handlePointer = (e: Event): void => {
      const pe = e as PointerEvent;
      const path = pe.composedPath();
      const raw = path.length > 0 ? path[0] : pe.target;
      if (!(raw instanceof Element)) return;
      emit({ type: 'pointer', kind: pe.type as 'pointerdown' | 'pointermove' | 'pointerup',
             targetNodeId: nodeRegistry.getId(raw), retargeted: raw !== pe.target, ts: pe.timeStamp });
    };

    private handleKeyboard = (e: Event): void => {
      const ke = e as KeyboardEvent;
      emit({ type: 'keyboard', kind: ke.type as 'keydown' | 'keyup', key: ke.key, ts: ke.timeStamp });
    };

    private handleInput = (e: Event): void => {
      const target = e.target as HTMLInputElement | HTMLTextAreaElement | null;
      if (!target) return;
      const value = target.value ?? '';
      emit({ type: 'input', targetNodeId: nodeRegistry.getId(target), value, ts: (e as InputEvent).timeStamp });
    };

    private handleFocus = (e: Event): void => {
      const fe = e as FocusEvent;
      if (!(fe.target instanceof Element)) return;
      emit({ type: 'focus', kind: fe.type as 'focusin' | 'focusout',
             targetNodeId: nodeRegistry.getId(fe.target), ts: fe.timeStamp });
    };

    private handleScroll = (e: Event): void => {
      const now = performance.now();
      if (now - this.lastScrollTs < 16) return;
      this.lastScrollTs = now;
      const isPage = e.target === document;
      const targetNode = isPage ? document.documentElement : (e.target as Element);
      const x = isPage ? window.scrollX : targetNode.scrollLeft;
      const y = isPage ? window.scrollY : targetNode.scrollTop;
      emit({ type: 'scroll', targetNodeId: nodeRegistry.getId(targetNode), x, y, ts: now });
    };

    private handleResize = (_e: Event): void => {
      emit({ type: 'resize', width: window.innerWidth, height: window.innerHeight, ts: performance.now() });
    };

    private handleVisibility = (_e: Event): void => {
      emit({ type: 'visibility', hidden: document.hidden, ts: performance.now() });
    };

    private handleSelection = (_e: Event): void => {
      const text = window.getSelection()?.toString() ?? '';
      emit({ type: 'selection', text, ts: performance.now() });
    };

    private handlePopstate = (e: Event): void => {
      emit({ type: 'navigation', url: location.href, method: 'pop', ts: (e as PopStateEvent).timeStamp });
    };

    private handleClipboard = (e: Event): void => {
      const ce = e as ClipboardEvent;
      if (!(ce.target instanceof Element)) return;
      const content = this.config.privacy.captureClipboardContent
        ? ce.clipboardData?.getData('text/plain') ?? ''
        : '<elided>';
      emit({ type: 'clipboard', kind: ce.type as 'paste' | 'copy' | 'cut',
             targetNodeId: nodeRegistry.getId(ce.target), content, ts: ce.timeStamp });
    };

    private handleDrag = (e: Event): void => {
      const de = e as DragEvent;
      if (!(de.target instanceof Element)) return;
      const content = this.config.privacy.captureDragContent
        ? de.dataTransfer?.getData('text/plain') ?? ''
        : '<elided>';
      emit({ type: 'drag', kind: de.type as 'dragstart' | 'drop',
             targetNodeId: nodeRegistry.getId(de.target), content, ts: de.timeStamp });
    };
  }
  ```

- [ ] **Step 4: Run recording tests and confirm all pass**

  ```bash
  cd packages/core && npm run test:recording -- --reporter=verbose
  ```

- [ ] **Step 5: Commit**

  ```bash
  git add packages/core/src/recording/event-capturer.ts packages/core/test/recording/event-capturer.test.ts
  git commit -m "feat(recording): add EventCapturer with all 11 event categories and SPA patches"
  ```

---

## Task 9: Recording coordinator

**Files:**
- Create: `packages/core/src/recording/index.ts`
- Create: `packages/core/test/recording/recording-coordinator.test.ts`

The coordinator is reference-counted. `installRecording` increments; `uninstallRecording` decrements and disconnects only when count reaches 0. Both functions are idempotent.

- [ ] **Step 1: Write failing tests**

  `packages/core/test/recording/recording-coordinator.test.ts`:
  ```typescript
  import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
  import { installRecording, uninstallRecording } from '../../src/recording/index.js';
  import { globalDispatchers } from '../../src/dispatcher.js';
  import type { Dispatcher } from '../../src/dispatcher.js';
  import type { RecordingEvent } from '../../src/recording/events.js';
  import { resolveConfig } from '../../src/config/resolve.js';

  const defaultConfig = resolveConfig({});

  let dispatcher: Dispatcher;
  let events: RecordingEvent[];

  beforeEach(() => {
    events = [];
    dispatcher = { active: true, record: (e) => events.push(e) };
    globalDispatchers.add(dispatcher);
    installRecording(defaultConfig);
  });

  afterEach(() => {
    uninstallRecording();
    globalDispatchers.delete(dispatcher);
  });

  describe('Recording coordinator — lifecycle', () => {
    it('records node-added after install', async () => {
      const div = document.createElement('div');
      document.body.appendChild(div);
      await Promise.resolve();
      expect(events.some(e => e.type === 'node-added')).toBe(true);
      document.body.removeChild(div);
    });

    it('stops recording after uninstall', async () => {
      uninstallRecording(); // brings refCount to 0
      events.length = 0;
      const div = document.createElement('div');
      document.body.appendChild(div);
      await Promise.resolve();
      expect(events.filter(e => e.type === 'node-added')).toHaveLength(0);
      document.body.removeChild(div);
      installRecording(defaultConfig); // restore for afterEach
    });

    it('uninstallRecording before installRecording is a no-op', () => {
      uninstallRecording(); // count → 0
      uninstallRecording(); // count would go negative — must clamp at 0
      expect(() => uninstallRecording()).not.toThrow();
      installRecording(defaultConfig); // restore for afterEach
    });
  });

  describe('Recording coordinator — reference counting', () => {
    it('second installRecording does not reset patches; first uninstall keeps recording', async () => {
      const events2: RecordingEvent[] = [];
      const d2: Dispatcher = { active: true, record: (e) => events2.push(e) };
      globalDispatchers.add(d2);
      installRecording(defaultConfig); // refCount → 2

      uninstallRecording(); // refCount → 1 — should still record
      const div = document.createElement('div');
      document.body.appendChild(div);
      await Promise.resolve();
      expect(events.some(e => e.type === 'node-added')).toBe(true);
      document.body.removeChild(div);

      uninstallRecording(); // refCount → 0 — actually disconnects
      globalDispatchers.delete(d2);
    });
  });

  describe('Recording coordinator — SSR guard', () => {
    it('installRecording is a no-op when document is undefined', () => {
      vi.stubGlobal('document', undefined);
      expect(() => installRecording(defaultConfig)).not.toThrow();
      vi.unstubAllGlobals();
    });
  });

  describe('Recording coordinator — dispatcher active gate', () => {
    it('inactive dispatcher receives no events even while observer is connected', async () => {
      dispatcher.active = false;
      const div = document.createElement('div');
      document.body.appendChild(div);
      await Promise.resolve();
      expect(events.filter(e => e.type === 'node-added')).toHaveLength(0);
      dispatcher.active = true;
      document.body.removeChild(div);
    });
  });
  ```

- [ ] **Step 2: Run tests and confirm they fail**

  ```bash
  cd packages/core && npm run test:recording -- --reporter=verbose 2>&1 | grep -E "FAIL|Cannot find"
  ```

- [ ] **Step 3: Implement the coordinator**

  `packages/core/src/recording/index.ts`:
  ```typescript
  import { CSSObserver } from './css-observer.js';
  import { DOMObserver } from './dom-observer.js';
  import { EventCapturer } from './event-capturer.js';
  import type { SessionRecorderConfig } from '../config/types.js';

  let refCount = 0;
  let cssObserver: CSSObserver | null = null;
  let domObserver: DOMObserver | null = null;
  let eventCapturer: EventCapturer | null = null;

  export function installRecording(config: SessionRecorderConfig): void {
    if (typeof document === 'undefined' || !document.documentElement) return;
    refCount++;
    if (refCount > 1) return;

    cssObserver = new CSSObserver();
    domObserver = new DOMObserver(
      (node) => cssObserver!.handleSheetAdded(node),
      config.privacy.blockSelectors,
    );
    eventCapturer = new EventCapturer(config);

    cssObserver.install();
    domObserver.install();
    eventCapturer.install();
  }

  export function uninstallRecording(): void {
    if (refCount <= 0) return;
    refCount--;
    if (refCount > 0) return;

    eventCapturer?.uninstall();
    domObserver?.disconnect();
    cssObserver?.restore();
    cssObserver = null;
    domObserver = null;
    eventCapturer = null;
  }
  ```

- [ ] **Step 4: Run all recording tests and confirm all pass**

  ```bash
  cd packages/core && npm run test:recording -- --reporter=verbose
  ```

- [ ] **Step 5: Run unit tests to confirm no regressions**

  ```bash
  cd packages/core && npm run test:unit
  ```

- [ ] **Step 6: Commit**

  ```bash
  git add packages/core/src/recording/index.ts packages/core/test/recording/recording-coordinator.test.ts
  git commit -m "feat(recording): add installRecording/uninstallRecording coordinator with reference counting"
  ```

---

## Task 10: Wire into recorder.ts

**Files:**
- Modify: `packages/core/src/recorder.ts`

Three surgical insertions — no logic changes, no new tests (existing tests cover the recorder; coordinator tests cover recording behavior).

- [ ] **Step 1: Add the import**

  At the top of `packages/core/src/recorder.ts`, after the existing imports, add:
  ```typescript
  import { installRecording, uninstallRecording } from './recording/index.js';
  ```

- [ ] **Step 2: Wire into `start()` — insert after `state = 'recording'`**

  In `start()`, the async body ends with:
  ```typescript
  assertTransition(state, 'recording');
  state = 'recording';
  startPromise = null;
  ```

  Change to:
  ```typescript
  assertTransition(state, 'recording');
  state = 'recording';
  installRecording(cfg);
  startPromise = null;
  ```

- [ ] **Step 3: Wire into `stop()` — insert alongside `removeDispatcher`**

  In `stop()`, the synchronous preamble currently reads:
  ```typescript
  assertTransition(state, 'stopping');

  heartbeatMonitor?.stop();
  dispatcher && removeDispatcher(dispatcher);
  state = 'stopping';
  ```

  Change to:
  ```typescript
  assertTransition(state, 'stopping');

  heartbeatMonitor?.stop();
  uninstallRecording();
  dispatcher && removeDispatcher(dispatcher);
  state = 'stopping';
  ```

- [ ] **Step 4: Wire into `discard()` — insert alongside `removeDispatcher`**

  In `discard()`, the synchronous preamble currently reads:
  ```typescript
  heartbeatMonitor?.stop();
  dispatcher && removeDispatcher(dispatcher);
  state = 'discarding';
  ```

  Change to:
  ```typescript
  heartbeatMonitor?.stop();
  uninstallRecording();
  dispatcher && removeDispatcher(dispatcher);
  state = 'discarding';
  ```

- [ ] **Step 5: Typecheck**

  ```bash
  cd packages/core && npm run typecheck
  ```
  Expected: no errors.

- [ ] **Step 6: Run both test suites**

  ```bash
  cd packages/core && npm run test:unit && npm run test:recording
  ```
  Expected: all tests in both suites pass.

- [ ] **Step 7: Commit**

  ```bash
  git add packages/core/src/recorder.ts
  git commit -m "feat(recording): wire installRecording/uninstallRecording into recorder start/stop/discard"
  ```

---

## Completion check

After Task 10, run both suites together one final time:

```bash
cd packages/core && npm run test:unit && npm run test:recording
```

All tests must pass. TypeScript must be clean:

```bash
cd packages/core && npm run typecheck
```

Phase 1.2 is complete when:
- `npm run test:unit` passes (no regressions in transport/worker/recorder tests)
- `npm run test:recording` passes (all new recording tests green)
- `npm run typecheck` reports no errors
- `installRecording`/`uninstallRecording` are called from `recorder.ts` in start/stop/discard
