# Phase 1.2 — DOM + Event Recording Layer Design

> **Source of truth**: `docs/DESIGN.md` (v6). This spec documents scope, structure, and
> implementation decisions for Phase 1.2. Consult DESIGN.md §4.1, §4.2, §11.1 for rationale.

---

## Goal

Wire a live DOM recording layer into the hardened recorder from Phase 1.1. After this phase,
real DOM mutations, user events, and CSS changes flow as typed `RecordingEvent` objects through
the dispatcher's `record()` method (a no-op stub until Phase 1.3 adds binary encoding).
The recording layer is fully testable in isolation without the SAB/Worker pipeline.

## Scope

**In scope:**
- `NodeRegistry` — module-level singleton `WeakMap<Node, number>` shared across all recorders; `getId`, `has`
- `sanitizeNode` + `sanitizeAttribute` + `sanitizeSvgTree` — integrated with every mutation and node-add; SVG strips `<script>` and `xlink:href javascript:`
- `blockSelectors` placeholder substitution (placeholder node ID preserved, children not walked)
- `serializeFormState` — defined (`liveValue`, `liveChecked`, `liveSelectedIndex`) but not called until Phase 1.3 when checkpoints are written
- `DOMObserver` — `MutationObserver` on `document.documentElement` with full options per §4.1
- `EventCapturer` — all 11 event categories, `composedPath()[0]` correction, `captureEventsAt: 'both'`,
  SPA nav monkey-patches (`pushState`/`replaceState`) + `popstate` listener, URL redaction, clipboard/drag opt-in
- `CSSObserver` — both stylesheet paths:
  - `Document.prototype.adoptedStyleSheets` proxy with `configurable: true` + chaining
  - `document.styleSheets` walk at start (`wrapDocumentStyleSheets`)
  - Dynamic `<style>`/`<link>` detection via MutationObserver microtask
  - `insertRule`/`deleteRule`/`replaceSync` proxies with double-wrap guard
- `RecordingEvent` typed union — discriminated union of all event shapes; Phase 1.3 replaces stub
- Dispatcher fan-out — all recording modules use `if (d.active)` check per `globalDispatchers`
- Recording coordinator — `installRecording` / `uninstallRecording` wired into `recorder.ts`
- JSDOM test environment for recording tests (node environment retained for transport/worker tests)

**Out of scope (deferred):**
- CSS inlining: async `<link>` fetch, `@import` resolution, `@font-face` base64 — Phase 1.3
- Full `FullSnapshot` DOM serialization — Phase 1.3 (tied to binary format)
- Binary slot encoding — Phase 1.3
- IndexedDB, session manager — Phase 1.3
- Replay engine — Phase 1.3+
- Canvas/WebGL proxies — Phase 2/3

---

## Architecture

### File Structure

**New files:**

| File | Responsibility |
|------|----------------|
| `src/recording/events.ts` | `RecordingEvent` discriminated union; all event shapes |
| `src/recording/node-registry.ts` | `NodeRegistry` class: `getId`, `has`; `sanitizeNode`; `sanitizeAttribute`; `sanitizeSvgTree`; `serializeFormState`; `blockSelectors` placeholder |
| `src/recording/dom-observer.ts` | `DOMObserver` class: install/uninstall `MutationObserver`; routes mutations through dispatcher |
| `src/recording/css-observer.ts` | `CSSObserver` class: `adoptedStyleSheets` proxy; `wrapDocumentStyleSheets`; dynamic sheet microtask; `insertRule`/`deleteRule`/`replaceSync` proxies; double-wrap guard |
| `src/recording/event-capturer.ts` | `EventCapturer` class: install/uninstall all event listeners and monkey-patches; URL redaction |
| `src/recording/index.ts` | `installRecording(config)` + `uninstallRecording()` coordinator; fan-out via `globalDispatchers` (no dispatcher param) |

**Modified files:**

| File | Change |
|------|--------|
| `src/dispatcher.ts` | Add `record(event: RecordingEvent): void` stub to `Dispatcher` interface and `createDispatcher` factory (`globalDispatchers` is already exported) |
| `src/recorder.ts` | Call `installRecording` / `uninstallRecording` at correct points in start/stop/discard |
| `src/config/types.ts` | No changes needed — all required fields already exist from Phase 1.1 |
| `vite.config.ts` | No changes — existing node/forks config retained for transport and worker tests |
| `vitest.recording.config.ts` | **New file** — separate Vitest config with `environment: 'jsdom'` for recording tests (per-file pragma unsupported in Vitest 1.6 with `pool: 'forks'`) |
| `package.json` | Add `"test:recording"` and `"test:unit"` scripts |

**New test files:**

| File | Tests |
|------|-------|
| `test/recording/node-registry.test.ts` | getId laziness, has, sanitizeNode, sanitizeAttribute, blockSelectors, serializeFormState |
| `test/recording/dom-observer.test.ts` | childList, attributes, characterData mutations; sanitization integration; blockSelectors |
| `test/recording/css-observer.test.ts` | adoptedStyleSheets proxy, wrapDocumentStyleSheets, dynamic sheet microtask, double-wrap guard, insertRule/deleteRule/replaceSync |
| `test/recording/event-capturer.test.ts` | All 11 event categories, composedPath correction, SPA nav, URL redaction, clipboard/drag opt-in |
| `test/recording/recording-coordinator.test.ts` | install/uninstall lifecycle, dispatcher active-check gate |

---

## Component Design

### `RecordingEvent` union (`src/recording/events.ts`)

Discriminated union covering every event type the recording layer emits. Phase 1.3 will consume
these as input to the binary encoder.

```typescript
export type NodeAddedEvent    = { type: 'node-added';    nodeId: number; parentId: number; nextSiblingId: number | null; serialized: SerializedNode }
export type NodeRemovedEvent  = { type: 'node-removed';  nodeId: number }
export type AttrChangeEvent   = { type: 'attr-change';   nodeId: number; name: string; value: string | null; ts: number }
export type CharDataEvent     = { type: 'char-data';     nodeId: number; text: string; ts: number }
export type PointerEvent_     = { type: 'pointer';       kind: 'pointerdown' | 'pointermove' | 'pointerup'; targetNodeId: number; retargeted: boolean; ts: number }
// retargeted: true when composedPath()[0] !== e.target (Shadow DOM re-targeting corrected the target)
export type KeyboardEvent_    = { type: 'keyboard';      kind: 'keydown' | 'keyup'; key: string; ts: number }
export type InputEvent_       = { type: 'input';         targetNodeId: number; value: string; ts: number }
export type FocusEvent_       = { type: 'focus';         kind: 'focusin' | 'focusout'; targetNodeId: number; ts: number }
export type ScrollEvent_      = { type: 'scroll';        targetNodeId: number; x: number; y: number; ts: number }
export type ResizeEvent_      = { type: 'resize';        width: number; height: number; ts: number }
export type VisibilityEvent_  = { type: 'visibility';    hidden: boolean; ts: number }
export type SelectionEvent_   = { type: 'selection';     text: string; ts: number }
export type NavigationEvent_  = { type: 'navigation';    url: string; method: 'push' | 'replace' | 'pop'; ts: number }
export type ClipboardEvent_   = { type: 'clipboard';     kind: 'paste' | 'copy' | 'cut'; targetNodeId: number; content: string; ts: number }
export type DragEvent_        = { type: 'drag';          kind: 'dragstart' | 'drop'; targetNodeId: number; content: string; ts: number }
export type CSSInsertEvent    = { type: 'css-insert';    sheetId: number; rule: string; index: number; ts: number }
export type CSSDeleteEvent    = { type: 'css-delete';    sheetId: number; index: number; ts: number }
export type CSSReplaceEvent   = { type: 'css-replace';   sheetId: number; text: string; ts: number }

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

// Minimal serialized node shape — full schema in Phase 1.3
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

### `NodeRegistry` (`src/recording/node-registry.ts`)

`NodeRegistry` is a **module-level singleton** — one instance shared across all active recorders on
the page. This means two recorders always use the same node IDs for the same DOM nodes, which is
correct: IDs identify DOM node identity, not recorder identity. There is no per-recorder registry.

```typescript
export class NodeRegistry {
  private map = new WeakMap<Node, number>();
  private counter = 0;

  getId(node: Node): number {
    if (!this.map.has(node)) this.map.set(node, ++this.counter);
    return this.map.get(node)!;
  }

  has(node: Node): boolean { return this.map.has(node); }
}

export const nodeRegistry = new NodeRegistry(); // module-level singleton
```

WeakMap semantics: if a node is GC'd its ID is reclaimed. If a new node later occupies the same
visual position in the DOM, it is a different object and gets a new ID. This is correct for replay.

Sanitization functions live in this module (pure functions, no class state):

```typescript
export function sanitizeNode(node: Element, blockSelectors: string[]): Element | null
export function sanitizeAttribute(name: string, value: string): { name: string; value: string } | null
export function sanitizeSvgTree(svg: Element): void
export function serializeFormState(node: Element): FormState | null
```

**`sanitizeNode` return value semantics** — three distinct cases that the caller must handle:

| Return value | Meaning | Caller action |
|---|---|---|
| `null` | Drop node entirely | Do not emit any event for this node |
| Same object as input | Node sanitized in-place (attributes stripped/modified) | Serialize the original node |
| Different object | Replacement placeholder element | Serialize the placeholder; assign it the same nodeId via `nodeRegistry.getId(originalNode)` |

```typescript
// Calling pattern in DOMObserver.handleNodeAdded:
const sanitized = sanitizeNode(addedNode, blockSelectors);
if (sanitized === null) return;          // drop
const nodeId = nodeRegistry.getId(addedNode); // always key on original node
const serialized = serializeElement(sanitized, nodeRegistry);
emit({ type: 'node-added', nodeId, parentId, nextSiblingId, serialized });
```

`sanitizeNode` behavior by node type:
- `<script>`, `<noscript>` → return new placeholder `<span data-sr-placeholder="script" />`
- `<meta http-equiv="refresh">` → return `null`
- `<svg>` and descendants → call `sanitizeSvgTree(node)` in-place, return original node
- Element matching any `blockSelector` → return new `data-sr-blocked` placeholder
- All other elements → strip/neutralize attributes via `sanitizeAttribute`, return original node

`sanitizeSvgTree(svg)`:
- Recursively remove any `<script>` descendant
- For any attribute with `xlink:href` or `href` containing `javascript:`, replace with `#`

`blockSelectors` placeholder shape:
```html
<div data-sr-blocked
     style="background:#eee; width:{width}px; height:{height}px;"
     data-sr-original-tag="{tagName}" />
```
Width/height from `element.getBoundingClientRect()` at serialization time (integer pixels).
The original node's ID is preserved via `nodeRegistry.getId(originalNode)`. Children are not walked.

Note: JSDOM always returns `{width: 0, height: 0}` from `getBoundingClientRect()`. Tests for blocked
elements should assert the `data-sr-blocked` attribute presence, not specific pixel dimensions.

`sanitizeAttribute` drops:
- Any attribute matching `/^on[a-z]+$/i` (event handlers)
- `javascript:` and `data:text/html` in known URL attributes (`href`, `src`, `xlink:href`, `action`, `formaction`)

### `DOMObserver` (`src/recording/dom-observer.ts`)

Observes `document.documentElement` with the exact options from §4.1:

```typescript
observer.observe(document.documentElement, {
  childList: true,
  attributes: true,
  attributeOldValue: false,
  characterData: true,
  characterDataOldValue: false,
  subtree: true,
});
```

`handleMutations(records)` fans out to all active dispatchers:
- `childList` → `NodeAddedEvent` / `NodeRemovedEvent`:
  - Added node: sanitize, then serialize with `nodeRegistry.getId(addedNode)` (see calling pattern above)
  - Removed node: **only emit if `nodeRegistry.has(node)`** — nodes present in the DOM before
    `installRecording()` was called were never assigned an ID; emitting a `node-removed` for them
    would produce an event the replay engine can never reconcile.
    ```typescript
    if (!nodeRegistry.has(removedNode)) return;
    emit({ type: 'node-removed', nodeId: nodeRegistry.getId(removedNode) });
    ```
- `attributes` → `AttrChangeEvent` (passes through `sanitizeAttribute`; null result = attribute dropped, event not emitted)
- `characterData` → `CharDataEvent` — skipped when the text node's **parent element** is `<script>`
  or `<style>`. The mutation target is the text node itself, not the element — check
  `target.parentElement?.tagName`:
  ```typescript
  const parent = (record.target as Text).parentElement;
  if (parent?.tagName === 'SCRIPT' || parent?.tagName === 'STYLE') return;
  ```
- Added `<style>` / `<link rel="stylesheet">` → calls an injected `onSheetAdded(node)` callback via `queueMicrotask`

`DOMObserver` accepts an `onSheetAdded?: (node: HTMLStyleElement | HTMLLinkElement) => void` callback at construction. The coordinator wires this to `CSSObserver.handleSheetAdded` — no direct cross-import between the two modules.

### `CSSObserver` (`src/recording/css-observer.ts`)

**`SheetRegistry`** — class wrapping a WeakMap with an auto-incrementing counter:
```typescript
class SheetRegistry {
  private map = new WeakMap<CSSStyleSheet, number>();
  private counter = 0;
  register(sheet: CSSStyleSheet): number {
    if (!this.map.has(sheet)) this.map.set(sheet, ++this.counter);
    return this.map.get(sheet)!;
  }
}
```

**Double-wrap guard**: `WeakSet<CSSStyleSheet>` — `wrappedSheets.has(sheet)` before any patch.

`wrapCSSStyleSheet(sheet)`:
1. Guard: if `wrappedSheets.has(sheet)`, return immediately
2. `wrappedSheets.add(sheet)`; `sheetId = sheetRegistry.register(sheet)`
3. Patch `insertRule`, `deleteRule`, `replaceSync` — call original, then fan-out:
   - `insertRule`: emit `CSSInsertEvent` with `index` set to the **return value** of `insertRule()`
     (the actual insertion index — browser may clamp the requested index to a valid range, so the
     return value is what the replay engine must use, not the argument)
   - `deleteRule`: emit `CSSDeleteEvent` with the index argument
   - `replaceSync`: emit `CSSReplaceEvent` with the full text argument

Note: TypeScript's bundled DOM types do not always include `replaceSync` on `CSSStyleSheet`. Use
`(sheet as any).replaceSync` or add a local `declare global { interface CSSStyleSheet { replaceSync(text: string): void } }`
block per DESIGN.md guidance.

Note on uninstall: sheet-level patches (`insertRule`, `deleteRule`, `replaceSync`) on individual
`CSSStyleSheet` instances are **not reversed** on `uninstallRecording()`. Reversing them would
break other references to the same sheet objects. Instead they remain in place but become silent
no-ops because every fan-out checks `if (d.active)` — once all dispatchers are removed, no events
are emitted. Only the `Document.prototype.adoptedStyleSheets` descriptor (installed at the
prototype level) is explicitly restored via `Object.defineProperty`.

`wrapDocumentStyleSheets()` — called once at `installRecording`:
- Iterates `document.styleSheets`
- Wraps each via `wrapCSSStyleSheet` inside a try/catch (cross-origin sheets throw; emit warn log, skip)

`wrapExistingAdoptedSheets()` — called once at `installRecording`, before installing the proxy:
- Reads `document.adoptedStyleSheets` (the pre-proxy value)
- Calls `wrapCSSStyleSheet` on each existing sheet
- Ensures sheets set before `installRecording()` are captured (double-wrap guard prevents re-wrapping
  when the proxy fires for subsequent setter calls)

`Document.prototype.adoptedStyleSheets` proxy:
- **Feature-detection guard first**: check `Object.getOwnPropertyDescriptor(Document.prototype, 'adoptedStyleSheets')`.
  If `undefined`, the browser does not support Constructable Stylesheets — skip proxy installation
  entirely and record `prevDescriptor = null` so `restore()` is also a no-op:
  ```typescript
  const prevDescriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'adoptedStyleSheets');
  if (!prevDescriptor) return; // not supported (Safari < 16.4, old Firefox) — skip
  ```
- Captures previous descriptor (`get`/`set`) with `Object.getOwnPropertyDescriptor`
- New `set` calls `wrapCSSStyleSheet` on each sheet, calls through to `prevSetter`
- `configurable: true` so the descriptor can be restored by `Object.defineProperty` at `uninstallRecording`
- `restore()` must be a no-op when proxy was never installed (prevDescriptor was null)

`handleSheetAdded(node)` — called from `DOMObserver` via `queueMicrotask`:

```typescript
function handleSheetAdded(node: HTMLStyleElement | HTMLLinkElement): void {
  if (node.sheet) {
    wrapCSSStyleSheet(node.sheet);
    return;
  }
  // <link> sheets populate only after the network fetch completes — which is
  // always after the microtask. Fall back to the load event.
  if (node instanceof HTMLLinkElement) {
    node.addEventListener('load', () => {
      if (node.sheet) wrapCSSStyleSheet(node.sheet);
    }, { once: true });
  }
  // <style> elements always have .sheet populated synchronously after parse,
  // so no load-event fallback is needed for them.
}
```

If `uninstallRecording()` fires while a `load` listener is pending, the listener will still fire
but `wrapCSSStyleSheet` is harmless: the double-wrap guard short-circuits immediately, and any
fan-out is gated by `d.active` (which will be false for all removed dispatchers).

### `EventCapturer` (`src/recording/event-capturer.ts`)

**Event table** — "Category" determines registration target; see registration rules below:

| Events | Category | Notes |
|--------|----------|-------|
| `pointerdown`, `pointermove`, `pointerup` | propagating | `composedPath()[0]` target |
| `keydown`, `keyup` | propagating | `e.key` only, no value |
| `input` | propagating | `(target as HTMLInputElement \| HTMLTextAreaElement).value ?? ''`; skip when target has no `.value` (contenteditable) |
| `change` | propagating | same `InputEvent_` shape as `input`; captures commit-time value on `<select>`, `<input type="checkbox">` |
| `focusin`, `focusout` | propagating | |
| `scroll` | propagating | timestamp-gated (see below) |
| `resize` | win-only | `window.innerWidth` / `window.innerHeight` |
| `visibilitychange` | doc-only | `document.hidden` |
| `selectionchange` | doc-only | `window.getSelection()?.toString()` |
| `paste`, `copy`, `cut` | propagating | `captureClipboardContent` opt-in; content from `e.clipboardData.getData('text/plain')` |
| `dragstart`, `drop` | propagating | `captureDragContent` opt-in |
| `popstate` | win-only | `method: 'pop'`; plain listener, not a patch |

All listeners use `{ capture: true }` to catch events before host `stopImmediatePropagation`.

**Registration rules** — the "Target(s)" column does not mean "register on both." Registering the
same event on both `document` and `window` with `{ capture: true }` causes double-emission: the
window capture fires first, then the document capture, both for the same event object. Instead:

| `captureEventsAt` | `propagating` events | `doc-only` events | `win-only` events |
|---|---|---|---|
| `'document'` | register on `document` | register on `document` | **not registered** (missed) |
| `'window'` | register on `window` | **not registered** | register on `window` |
| `'both'` | register on `window`* | register on `document` | register on `window` |

\* For `'both'`, `propagating` events go to `window` (window capture with `{ capture: true }` catches
all events on every descendant element, so a single window listener is sufficient). `doc-only` events
are additionally registered on `document` since they never propagate to window. This produces exactly
**one** handler invocation per event with no deduplication logic needed.

**Scroll throttle** — timestamp gate using `performance.now()`. No `requestAnimationFrame`
(JSDOM has no rAF, and rAF would not be mockable with Vitest fake timers):

```typescript
let lastScrollTs = 0;
function handleScroll(e: Event): void {
  const now = performance.now();
  if (now - lastScrollTs < 16) return;
  lastScrollTs = now;
  // When the page itself scrolls, e.target is the document — use window.scrollX/Y.
  // For scrollable elements, e.target is the element — use scrollLeft/scrollTop.
  const isPageScroll = e.target === document;
  const targetNode = isPageScroll ? document.documentElement : (e.target as Element);
  const x = isPageScroll ? window.scrollX : targetNode.scrollLeft;
  const y = isPageScroll ? window.scrollY : targetNode.scrollTop;
  for (const d of globalDispatchers) {
    if (d.active) d.record({ type: 'scroll', targetNodeId: nodeRegistry.getId(targetNode),
                              x, y, ts: now });
  }
}
```

Under Vitest fake timers, `performance.now()` is controlled by `vi.setSystemTime()`, so tests
can advance time to trigger or suppress throttled events.

**SPA navigation patches** — monkey-patches on `history` (`configurable: true`, chaining):
- `history.pushState(state, title, url?)` → `NavigationEvent_` with `method: 'push'`
- `history.replaceState(state, title, url?)` → `method: 'replace'`

URL capture: the third argument can be `undefined` or `null` (both are valid and mean "keep current
URL"). In that case emit `location.href` (the current URL after the state change, which the browser
doesn't modify when URL is absent):
```typescript
const url = typeof rawUrl === 'string' ? redactUrl(rawUrl, config.privacy.redactUrlParams)
                                       : location.href;
```

`popstate` is a normal DOM event (plain `window.addEventListener` in the event table above),
not a monkey-patch. `uninstall()` removes it via `removeEventListener` like any other listener.

**Chaining order**: `EventCapturer.install()` saves the current `history.pushState` /
`history.replaceState` at installation time and wraps them. Third-party code (analytics, SPA
routers) that also patches these methods **must be installed before `installRecording()`** for
correct chaining. The recorder wraps whatever is present at install time — if a framework patches
after the recorder, the recorder's saved reference will point to the original native method,
bypassing the framework for recorder-originated calls. This limitation is inherited from all
monkey-patch–based history interception; document it in integration guides.

**URL redaction** (`redactUrl(url, config.privacy.redactUrlParams)`):
```typescript
function redactUrl(url: string, params: string[]): string {
  try {
    const u = new URL(url, location.href);
    for (const p of params) {
      if (u.searchParams.has(p)) u.searchParams.set(p, '[REDACTED]');
    }
    return u.toString();
  } catch { return url; }
}
```

`uninstall()` removes all registered listeners and restores all monkey-patches to their captured `prev*` values.

### Recording Coordinator (`src/recording/index.ts`)

Per DESIGN.md §2.6.1: global patches install **once per page** and fan out to all active
dispatchers. The coordinator tracks a reference count so the last `uninstallRecording()` call
actually disconnects observers; earlier calls are no-ops. This is the correct multi-recorder model.

```typescript
export function installRecording(config: SessionRecorderConfig): void
export function uninstallRecording(): void
```

Both functions are idempotent and safe to call in any order. `installRecording` has a built-in
SSR guard — so calling it from a non-browser context (e.g., test code in Node.js) is a no-op.
The guard also covers documents that exist but have no `documentElement` yet (e.g., right after
`document.open()`), which would crash `DOMObserver.install()` if allowed through.

**Module-level state inside `src/recording/index.ts`:**
```typescript
let refCount = 0;
let cssObserver: CSSObserver | null = null;
let domObserver: DOMObserver | null = null;
let eventCapturer: EventCapturer | null = null;
```

`installRecording` logic:
```typescript
export function installRecording(config: SessionRecorderConfig): void {
  if (typeof document === 'undefined' || !document.documentElement) return; // SSR guard
  refCount++;
  if (refCount > 1) return; // patches already installed by a prior recorder

  cssObserver = new CSSObserver();
  domObserver = new DOMObserver((node) => cssObserver!.handleSheetAdded(node));
  eventCapturer = new EventCapturer(config);

  // Install order:
  cssObserver.install();   // 1a. wrap pre-existing adoptedStyleSheets
                           // 1b. install adoptedStyleSheets proxy
                           // 1c. walk document.styleSheets
  domObserver.install();   // 2. start MutationObserver
  eventCapturer.install(); // 3. register listeners + pushState/replaceState patches
}
```

`uninstallRecording` logic:
```typescript
export function uninstallRecording(): void {
  if (refCount <= 0) return; // idempotent — safe to call before install
  refCount--;
  if (refCount > 0) return; // other recorders still active; leave patches installed

  eventCapturer?.uninstall(); // 1. remove listeners, restore pushState/replaceState
  domObserver?.disconnect();  // 2. observer.disconnect()
  cssObserver?.restore();     // 3. restore adoptedStyleSheets descriptor
  cssObserver = null; domObserver = null; eventCapturer = null;
}
```

**Config for global patches**: the first `installRecording` call's config is used for the
shared patches (e.g., `captureEventsAt`, `blockSelectors`). If two recorders have different
configs, only the first caller's config takes effect. Reconciling per-recorder config divergence
is a Phase 2+ concern; for Phase 1.2 there is always one recorder at a time.

**Crash recovery**: the recording layer (MutationObserver, event listeners, CSS proxies) survives
a worker crash. There is no need to call `installRecording` after a successful respawn — the main-
thread observers continue running throughout. Events captured during the crash window reach
`d.record()` which is a stub no-op in Phase 1.2; they are effectively lost, which is acceptable
(DESIGN.md calls this a "recorder-event-gap"). The `dispatcher.active` flag remains `true` during
respawn and only becomes `false` on terminal failure (`maxRespawns` exhausted), which is correct.

### Dispatcher Extension (`src/dispatcher.ts`)

`globalDispatchers` is already exported. No change needed there.

Add `record` to the `Dispatcher` interface and to `createDispatcher`. Use a **type-only import**
for `RecordingEvent` to avoid a circular dependency (`recording/events.ts` → `dispatcher.ts` →
`recording/events.ts`):

```typescript
import type { RecordingEvent } from './recording/events.js';

export interface Dispatcher {
  active: boolean;
  record(event: RecordingEvent): void;
}

export function createDispatcher(): Dispatcher {
  const dispatcher: Dispatcher = {
    active: true,
    record(_event: RecordingEvent): void {
      // Stub: Phase 1.3 replaces with main-thread binary encode → writeSlot / mcBuffer.writeEvent
    },
  };
  globalDispatchers.add(dispatcher);
  return dispatcher;
}
```

Each recording module fans out using the already-exported set:
```typescript
import { globalDispatchers } from '../dispatcher.js';
// ...
for (const d of globalDispatchers) {
  if (d.active) d.record(event);
}
```

**Multi-recorder note**: Patches are global. If two recorders are both active, a single
MutationObserver and a single set of event listeners fan out to both dispatchers through
`globalDispatchers`. Each DOM event fires once and one fan-out loop delivers it to all active
dispatchers. This is the correct model per DESIGN.md §2.6.1 — no duplication, no double-wrapping.

### Integration with `recorder.ts`

**`start()`** — call `installRecording(cfg)` immediately after `state = 'recording'` (line 207)
and before `startPromise = null`. Patches must not install before the state machine confirms we
are recording, to avoid events flowing into an idle dispatcher.

```typescript
assertTransition(state, 'recording');
state = 'recording';
installRecording(cfg);   // ← insert here; SSR guard inside; idempotent if called again
startPromise = null;
```

**`stop()`** — call `uninstallRecording()` in the synchronous preamble, alongside
`removeDispatcher`, before the async body begins. This matches DESIGN.md §2.4 step 1:
"Set dispatcher.active = false (synchronous — proxies and observers become no-ops)."
With reference counting, this only actually disconnects observers when the last recorder stops.

```typescript
assertTransition(state, 'stopping');
heartbeatMonitor?.stop();
uninstallRecording();                        // ← insert here
dispatcher && removeDispatcher(dispatcher);
state = 'stopping';
```

**`discard()`** — same pattern:

```typescript
heartbeatMonitor?.stop();
uninstallRecording();                        // ← insert here
dispatcher && removeDispatcher(dispatcher);
state = 'discarding';
```

**Crash recovery** — `handleCrash` does NOT call `installRecording` or `uninstallRecording`.
The recording layer survives worker crashes on the main thread; observers keep running, the
existing dispatcher stays active, and events continue reaching `d.record()`. Only terminal
failure (`maxRespawns` exhausted) calls `removeDispatcher`, which silences all fan-out.

---

## Config Fields Used by Phase 1.2

All fields needed by the recording layer already exist in `SessionRecorderConfig` from Phase 1.1.
**No changes to `config/types.ts` or `config/defaults.ts` are required.**

The recording modules read these fields:

| Field | Location in resolved config | Default |
|-------|-----------------------------|---------|
| `blockSelectors` | `cfg.privacy.blockSelectors` | `[]` |
| `captureClipboardContent` | `cfg.privacy.captureClipboardContent` | `false` |
| `captureDragContent` | `cfg.privacy.captureDragContent` | `false` |
| `redactUrlParams` | `cfg.privacy.redactUrlParams` | `['token', 'api_key', 'apikey', 'session', 'code', 'state', 'signin', 'auth']` |
| `captureEventsAt` | `cfg.captureEventsAt` | `'both'` |

Note: `captureEventsAt` is a **top-level** field on `SessionRecorderConfig`, not nested under
`privacy`. Implementation code references `cfg.captureEventsAt`, not `cfg.privacy.captureEventsAt`.

No new validation rules needed — all fields are boolean flags or string arrays.

---

## Testing Strategy

### Environment Split

The project uses Vitest 1.6 with `pool: 'forks'` configured globally in `vite.config.ts`.
Per-file `@vitest-environment` docblock pragmas do **not** work with `pool: 'forks'` in Vitest
1.x (that support was added in Vitest 2.0). Running them under a mismatched pool silently produces
`TypeError: document is not defined` errors at runtime.

Instead, recording tests run under a **separate Vitest config**:

**`vitest.recording.config.ts`** (new file at package root):
```typescript
import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['test/recording/**/*.test.ts'],
  },
});
```

Add to `package.json` `scripts`:
```json
"test:recording": "vitest run --config vitest.recording.config.ts",
"test:unit":      "vitest run"
```

`vite.config.ts` is **not modified**. Transport and worker tests continue running under the node
environment via `npm test` / `vitest run`. Recording tests run via `npm run test:recording`.
Both suites must pass before Phase 1.2 is complete.

### Mock Dispatcher

Recording tests use a mock that collects events:
```typescript
function makeMockDispatcher(): { dispatcher: Dispatcher; events: RecordingEvent[] } {
  const events: RecordingEvent[] = [];
  const dispatcher: Dispatcher = { active: true, record: (e) => events.push(e) };
  return { dispatcher, events };
}
```

Standard test setup/teardown — each test gets a fresh dispatcher and a clean recording state:
```typescript
let dispatcher: Dispatcher;
let events: RecordingEvent[];

beforeEach(() => {
  ({ dispatcher, events } = makeMockDispatcher());
  globalDispatchers.add(dispatcher);
  installRecording(defaultConfig);
});
afterEach(() => {
  uninstallRecording();              // 1. decrement refCount; disconnect observers at 0
  globalDispatchers.delete(dispatcher); // 2. remove AFTER uninstall so active-check gate works during disconnect
});
```

Cleanup order matters: `uninstallRecording` synchronously disconnects the `MutationObserver` and
removes event listeners, potentially triggering pending microtasks. The dispatcher must still be
in `globalDispatchers` during that window (so `d.active` is the only gate), then removed
afterwards. Reversing the order would produce a dangling-Set entry problem on the next test's
install cycle.

Because `installRecording` is reference-counted, the `beforeEach/afterEach` pair above produces
exactly one install and one uninstall per test — no leaks, no leftover patches.

**`nodeRegistry` counter persists across tests** — it is a module-level singleton with an
ever-incrementing counter. Tests must not assert specific node ID values (e.g., "the first node
gets ID 1"). Assert that `getId(a) === getId(a)` (stability) and `getId(a) !== getId(b)` (uniqueness),
not that `getId(a) === 1`.

### Key Test Scenarios

**NodeRegistry (`test/recording/node-registry.test.ts`):**
- `getId` assigns sequential IDs; same node returns same ID on repeated calls
- `has` returns `false` before first `getId`, `true` after
- `sanitizeAttribute`: drops `onclick`, `onmouseover`; neutralizes `javascript:href` and `data:text/html:src`; passes clean attrs unchanged
- `sanitizeNode` — three return paths:
  - `<script>` → returns a new placeholder element (not null, not the original)
  - `<meta http-equiv="refresh">` → returns `null`
  - `<div class="blocked">` with matching blockSelector → returns new `data-sr-blocked` placeholder; original node ID preserved
  - `<div>` with clean attrs → returns same object; `onclick` attribute removed in-place
- `sanitizeSvgTree`: strips `<script>` descendants; neutralizes `xlink:href javascript:` attributes
- `serializeFormState`: returns `liveValue` for input; `liveChecked` for checkbox; `liveSelectedIndex` for select; `null` for div

**DOMObserver (`test/recording/dom-observer.test.ts`):**
- Node added → `node-added` event with correct `nodeId`, `parentId`, `nextSiblingId`
- Node removed → `node-removed` with correct `nodeId`
- Attribute change passes through `sanitizeAttribute`; `on*` attributes produce no event (null return = drop)
- `characterData` change in `<script>` or `<style>` → not emitted
- `characterData` change in regular text node → `char-data` emitted
- `<style>` element added → `onSheetAdded` callback fires after **two** microtasks: first the
  MutationObserver callback runs and calls `queueMicrotask(handleSheetAdded)`, then `handleSheetAdded`
  runs. Tests must `await Promise.resolve()` twice (or call a `flushMicrotasks()` helper) before
  asserting the sheet was wrapped.
- `<link rel="stylesheet">` added with `sheet === null` → `load` listener registered; fire a
  synthetic `load` event on the `<link>` element after the two microtasks; `wrapCSSStyleSheet` called

**CSSObserver (`test/recording/css-observer.test.ts`):**
- Pre-existing sheets in `document.adoptedStyleSheets` at install time → wrapped immediately (`wrapExistingAdoptedSheets`)
- `adoptedStyleSheets` setter → new sheets wrapped, `css-insert` not emitted (wrapping is not an event; subsequent `insertRule` is)
- `insertRule` on adopted sheet → `css-insert` event
- `deleteRule` → `css-delete`; `replaceSync` → `css-replace`
- Double-wrap guard: same sheet wrapped via both `adoptedStyleSheets` AND `document.styleSheets` → only wrapped once; `insertRule` fires one event, not two
- Cross-origin sheet in `document.styleSheets` walk → caught silently (error logged), skipped, no crash
- Dynamic `<style>` added → sheet wrapped after `await Promise.resolve()`
- After `uninstallRecording`: assigning `document.adoptedStyleSheets = [sheet]` produces NO event (descriptor restored); subsequent `insertRule` also produces no event (`d.active` gate)

**EventCapturer (`test/recording/event-capturer.test.ts`):**
- `pointerdown` → `pointer` event; `composedPath()[0]` used as target node; `retargeted: true` when `composedPath()[0] !== e.target` (Shadow DOM re-targeting)
- `keydown` → `key` field captured; no `.value` field
- `input` on `<input>` → `.value` captured; `input` on contenteditable (no `.value`) → `value: ''`
- `change` on `<select>` → `InputEvent_` with selected `.value`
- `focusin` / `focusout` → `focus` events with correct `kind`
- `scroll` (element): fire 3 scroll events within 16ms → only first emitted; advance `performance.now()` past 16ms → next fires
- `scroll` (page — `e.target === document`): `x`/`y` from `window.scrollX`/`window.scrollY`, not `scrollLeft`/`scrollTop`
- `resize` on window → `resize` event with `window.innerWidth`/`window.innerHeight`
- `visibilitychange` → `visibility` event with `hidden: true/false`
- `selectionchange` → `selection` event with selected text
- `popstate` → `navigation` event with `method: 'pop'`
- `paste` with `captureClipboardContent: false` → `content: '<elided>'`
- `paste` with `captureClipboardContent: true` → `e.clipboardData.getData('text/plain')` content
- `pushState('/path')` → `navigation` event with `method: 'push'`; URL redacted (`?token=` → `?token=[REDACTED]`)
- `pushState(null, '', undefined)` → URL falls back to `location.href`
- `replaceState(...)` → `method: 'replace'`
- `captureEventsAt: 'document'`: `propagating` events on `document`; `resize` and `popstate` (win-only) not captured
- `captureEventsAt: 'both'`: `propagating` events on `window` + `doc-only` on `document`; no double-emission
- After `uninstall()`: `pushState` calls original; no events emitted; all listeners removed

**Coordinator (`test/recording/recording-coordinator.test.ts`):**
- Single install/uninstall cycle: after uninstall, no `node-added` events from mutations
- Reference counting: two `installRecording` calls → first `uninstallRecording` still records; second uninstall removes patches
- `installRecording` SSR guard: use `vi.stubGlobal('document', undefined)` to simulate a non-browser
  environment inside the JSDOM suite; verify `installRecording` returns without throwing and no
  observers are connected. Restore with `vi.unstubAllGlobals()` in `afterEach`.
- `uninstallRecording` before `installRecording`: no-op, no crash (idempotent)
- Two recorders active simultaneously: mutations fan out to both dispatchers; one stops → remaining recorder still receives events
- Dispatcher `active: false` → DOM mutations produce no `node-added` events even while observer is connected

---

## Error Handling

| Situation | Behavior |
|-----------|----------|
| Invalid `blockSelector` CSS | Per-selector try/catch in `element.matches()`; bad selector skipped, warn logged |
| Cross-origin stylesheet | try/catch in `wrapDocumentStyleSheets`; sheet skipped, warn log emitted |
| SSR / Node.js context | `createRecorder` returns `NoOpRecorder` before `installRecording` is ever called; `installRecording` also guards with `typeof document === 'undefined' \|\| !document.documentElement` so direct calls are safe |
| Dispatcher inactive during crash recovery | `if (d.active)` check suppresses all event fan-out naturally |
| `uninstallRecording` called before `installRecording` | No-op; idempotent |

---

## Main-Thread vs Worker Boundary in Phase 1.2

**`processSlot`** is a `SlotProcessor` function defined in `src/worker/read-loop.ts` and used
inside the Worker. It is not on the main thread and is not part of this phase.

**`Dispatcher.record(event)`** is the main-thread integration seam. It is a stub no-op in
Phase 1.2 — events flow through the dispatcher fan-out and are discarded. Phase 1.3 replaces the
stub with a main-thread binary encoder that serializes the `RecordingEvent` into a `Uint8Array`
slot and calls `writeSlot()` (SAB) or `mcBuffer.writeEvent()` (MC), feeding the Worker's
existing `readLoop → processSlot` pipeline.

The typed `RecordingEvent` union ensures Phase 1.3 has a well-defined input contract from day one,
and that TypeScript will catch any shape mismatch between what the recording layer produces and
what the encoder expects.
