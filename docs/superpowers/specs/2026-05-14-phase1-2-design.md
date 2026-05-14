# Phase 1.2 — DOM + Event Recording Layer Design

> **Source of truth**: `docs/DESIGN.md` (v6). This spec documents scope, structure, and
> implementation decisions for Phase 1.2. Consult DESIGN.md §4.1, §4.2, §11.1 for rationale.

---

## Goal

Wire a live DOM recording layer into the hardened recorder from Phase 1.1. After this phase,
real DOM mutations, user events, and CSS changes flow through the dispatcher into `processSlot`
(which remains a stub — Phase 1.3 adds binary encoding). The recording layer is fully testable
in isolation without the SAB/Worker pipeline.

## Scope

**In scope:**
- `NodeRegistry` — lazy `WeakMap<Node, number>` ID assignment with `getId`, `has`
- `sanitizeNode` + `sanitizeAttribute` — integrated with every mutation and node-add
- `blockSelectors` placeholder substitution (placeholder node ID preserved, children not walked)
- `serializeFormState` — `liveValue`, `liveChecked`, `liveSelectedIndex` per element
- `DOMObserver` — `MutationObserver` on `document.documentElement` with full options per §4.1
- `EventCapturer` — all 11 event categories, `composedPath()[0]` correction, `captureEventsAt: 'both'`,
  SPA nav monkey-patch (`pushState`/`replaceState`/`popstate`), URL redaction, clipboard/drag opt-in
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
| `src/recording/node-registry.ts` | `NodeRegistry` class: `getId`, `has`; `sanitizeNode`; `sanitizeAttribute`; `serializeFormState`; `blockSelectors` placeholder |
| `src/recording/dom-observer.ts` | `DOMObserver` class: install/uninstall `MutationObserver`; routes mutations through dispatcher |
| `src/recording/css-observer.ts` | `CSSObserver` class: `adoptedStyleSheets` proxy; `wrapDocumentStyleSheets`; dynamic sheet microtask; `insertRule`/`deleteRule`/`replaceSync` proxies; double-wrap guard |
| `src/recording/event-capturer.ts` | `EventCapturer` class: install/uninstall all event listeners and monkey-patches; URL redaction |
| `src/recording/index.ts` | `installRecording(dispatcher, config)` + `uninstallRecording()` coordinator |

**Modified files:**

| File | Change |
|------|--------|
| `src/dispatcher.ts` | Add `record(event: RecordingEvent): void` method; export `globalDispatchers` |
| `src/recorder.ts` | Call `installRecording` / `uninstallRecording` in start/stop/discard sequences |
| `src/config/types.ts` | Ensure `blockSelectors`, `privacy.*` config fields are present |
| `src/index.ts` | Re-export `RecordingEvent` type for downstream consumers |
| `vite.config.ts` | Per-file JSDOM environment for `test/recording/**` |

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
```

Sanitization functions live in this module (pure functions, no class state):

```typescript
export function sanitizeNode(node: Element, blockSelectors: string[]): Element | null { ... }
export function sanitizeAttribute(name: string, value: string): { name: string; value: string } | null { ... }
export function serializeFormState(node: Element): FormState | null { ... }
```

`blockSelectors` placeholder shape:
```html
<div data-sr-blocked
     style="background:#eee; width:{width}px; height:{height}px;"
     data-sr-original-tag="{tagName}" />
```
The placeholder gets a node ID via `nodeRegistry.getId(originalNode)`. Children are not walked.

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
- `childList` → `NodeAddedEvent` / `NodeRemovedEvent` (each added node fully serialized via `NodeRegistry.getId`; removed node by existing ID)
- `attributes` → `AttrChangeEvent` (passes through `sanitizeAttribute`; null result = attribute dropped, event not emitted)
- `characterData` → `CharDataEvent` (skipped when target is `<script>` or `<style>`)
- Added `<style>` / `<link rel="stylesheet">` → calls an injected `onSheetAdded(node)` callback via `queueMicrotask`

`DOMObserver` accepts an `onSheetAdded?: (node: HTMLStyleElement | HTMLLinkElement) => void` callback at construction. The coordinator wires this to `CSSObserver.handleSheetAdded` — no direct cross-import between the two modules.

### `CSSObserver` (`src/recording/css-observer.ts`)

**Sheet registry**: `WeakMap<CSSStyleSheet, number>` for sheet IDs.
**Double-wrap guard**: `WeakSet<CSSStyleSheet>`.

`wrapCSSStyleSheet(sheet)`:
1. Guard: if already in `wrappedSheets`, return
2. Register in `sheetRegistry`, get `sheetId`
3. Patch `insertRule`, `deleteRule`, `replaceSync` — call through, then fan-out `CSSInsertEvent` / `CSSDeleteEvent` / `CSSReplaceEvent`

`wrapDocumentStyleSheets()` — called once at `installRecording`:
- Iterates `document.styleSheets`
- Wraps each via `wrapCSSStyleSheet` inside a try/catch (cross-origin sheets throw; emit warn log, skip)

`Document.prototype.adoptedStyleSheets` proxy:
- Captures previous descriptor (`get`/`set`)
- New `set` wraps each sheet, fans out `recordAdoptedStyleSheets`, calls through to `prevSetter`
- `configurable: true` so it can be restored at `uninstallRecording`

`handleSheetAdded(node)` — called from `DOMObserver` via `queueMicrotask`:
- If `node instanceof HTMLStyleElement || (node instanceof HTMLLinkElement && node.rel === 'stylesheet')`
- If `node.sheet` exists after microtask, call `wrapCSSStyleSheet(node.sheet)`

### `EventCapturer` (`src/recording/event-capturer.ts`)

Registers listeners on both `document` and `window` (when `captureEventsAt: 'both'`).

**Event table:**

| Events | Target(s) | Notes |
|--------|-----------|-------|
| `pointerdown`, `pointermove`, `pointerup` | doc + win | `composedPath()[0]` target |
| `keydown`, `keyup` | doc + win | `e.key` only, no value |
| `input`, `change` | doc + win | `(target as HTMLInputElement).value` |
| `focusin`, `focusout` | doc + win | |
| `scroll` | doc + win | throttled (16ms / rAF gate) |
| `resize` | win only | viewport dimensions |
| `visibilitychange` | doc only | `document.hidden` |
| `selectionchange` | doc only | `window.getSelection()?.toString()` |
| `paste`, `copy`, `cut` | doc + win | `captureClipboardContent` opt-in |
| `dragstart`, `drop` | doc + win | `captureDragContent` opt-in |

All with `{ capture: true }` to catch events before host `stopImmediatePropagation`.

**SPA navigation patches** (`configurable: true`, chaining):
- `history.pushState` → `NavigationEvent_` with `method: 'push'`
- `history.replaceState` → `method: 'replace'`
- `window.addEventListener('popstate', ...)` → `method: 'pop'`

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

```typescript
export function installRecording(config: SessionRecorderConfig): void
export function uninstallRecording(): void
```

`installRecording` order (per §11.1 startup sequence):
1. Install `DOMObserver` (start observing mutations)
2. Install `CSSObserver` (proxy `adoptedStyleSheets`, walk `document.styleSheets`)
3. Install `EventCapturer` (register listeners + monkey-patches)

`uninstallRecording` order (reverse):
1. Uninstall `EventCapturer` (remove listeners, restore patches)
2. Uninstall `CSSObserver` (restore `adoptedStyleSheets` descriptor, undo insertRule/deleteRule patches where feasible)
3. Disconnect `DOMObserver`

### Dispatcher Extension (`src/dispatcher.ts`)

Add to the `Dispatcher` class:
```typescript
record(event: RecordingEvent): void {
  // Stub: Phase 1.3 replaces with binary encode → writeSlot
  // For now: no-op (events flow through but are not persisted)
}
```

Export `globalDispatchers` set (currently module-private) so recording modules can import it.
Each recording module does:
```typescript
import { globalDispatchers } from '../dispatcher.js';
// ...
for (const d of globalDispatchers) {
  if (d.active) d.record(event);
}
```

### Integration with `recorder.ts`

Add to the `start()` sequence (after worker ready):
```typescript
installRecording(cfg);
```

Add to `stop()` and `discard()` teardown (before state transition):
```typescript
uninstallRecording();
```

---

## Config Fields Required

Phase 1.1 config already has the `eventQueue` and `worker` fields. Phase 1.2 requires:

```typescript
interface SessionRecorderConfig {
  // existing fields...
  blockSelectors: string[];           // CSS selectors for blocked elements; default []
  privacy: {
    captureClipboardContent: boolean; // default false
    captureDragContent: boolean;      // default false
    redactUrlParams: string[];        // params to redact; default ['token', 'access_token', 'api_key']
    captureEventsAt: 'document' | 'window' | 'both'; // default 'both'
  };
}
```

These are added to `src/config/types.ts` and `src/config/defaults.ts`. No new validation rules
needed (all are boolean flags or string arrays — any value is valid).

---

## Testing Strategy

### Environment Split

```typescript
// vite.config.ts — per-file environment override
test: {
  environmentMatchGlobs: [
    ['test/recording/**', 'jsdom'],
  ],
  environment: 'node',  // default for all other tests
}
```

### Mock Dispatcher

Recording tests use a mock that collects events:
```typescript
function makeMockDispatcher(): { dispatcher: Dispatcher; events: RecordingEvent[] } {
  const events: RecordingEvent[] = [];
  const dispatcher = {
    active: true,
    record: (e: RecordingEvent) => events.push(e),
  } as unknown as Dispatcher;
  return { dispatcher, events };
}
```

`globalDispatchers` is populated/cleared in test setup/teardown:
```typescript
beforeEach(() => { globalDispatchers.add(dispatcher); });
afterEach(() => { globalDispatchers.delete(dispatcher); uninstallRecording(); });
```

### Key Test Scenarios

**NodeRegistry:**
- `getId` assigns sequential IDs; same node returns same ID
- `has` returns false before `getId`, true after
- `sanitizeAttribute` drops `onclick`, `onmouseover`; neutralizes `javascript:href`; passes clean attrs
- `sanitizeNode` replaces `<script>` with placeholder; drops `<meta http-equiv="refresh">`
- `blockSelectors`: element matching selector gets placeholder with preserved node ID; children not serialized

**DOMObserver:**
- Node added → `node-added` event with correct `nodeId`, `parentId`
- Node removed → `node-removed` with correct `nodeId`
- Attribute change → `attr-change`; sanitized attrs filter through; `on*` attrs not emitted
- `characterData` in `<script>` or `<style>` — not emitted
- `<style>` node added triggers CSS observer microtask

**CSSObserver:**
- `adoptedStyleSheets` setter — wraps each sheet, emits record
- `insertRule` on adopted sheet → `css-insert` event
- `deleteRule` → `css-delete`
- `replaceSync` → `css-replace`
- Double-wrap guard: same sheet wrapped via both `adoptedStyleSheets` and `document.styleSheets` — not doubled
- Cross-origin sheet in `document.styleSheets` walk — caught, warn logged, skipped
- Dynamic `<style>` added via MutationObserver → sheet wrapped after microtask

**EventCapturer:**
- `pointerdown` on `document` → `pointer` event with `composedPath()[0]` as target
- `keydown` → `key` captured, no value
- `input` → value captured
- `scroll` throttled — multiple rapid scrolls produce bounded events
- `paste` with `captureClipboardContent: false` → content `'<elided>'`
- `paste` with `captureClipboardContent: true` → actual content
- `pushState` → `navigation` event with `method: 'push'`, URL redacted for configured params
- `uninstall` removes all listeners, restores patches

**Coordinator:**
- `installRecording` then `uninstallRecording` — no leaked listeners or patches
- Dispatcher `active: false` → no events emitted

---

## Error Handling

| Situation | Behavior |
|-----------|----------|
| Invalid `blockSelector` CSS | Per-selector try/catch in `element.matches()`; bad selector skipped, warn logged |
| Cross-origin stylesheet | try/catch in `wrapDocumentStyleSheets`; sheet skipped, warn log emitted |
| `document.documentElement` null (SSR) | `installRecording` is a no-op; `NoOpRecorder` handles SSR guard at recorder level |
| Dispatcher inactive during crash recovery | `if (d.active)` check suppresses all event fan-out naturally |
| `uninstallRecording` called before `installRecording` | No-op; idempotent |

---

## What `processSlot` Does in Phase 1.2

`processSlot` in `recorder.ts` remains a stub — it receives `RecordingEvent` objects via `d.record(event)` and currently discards them. Phase 1.3 replaces this with binary encoding and a `writeSlot` call into the SAB ring buffer. The typed union ensures the Phase 1.3 encoder has a well-defined input contract from day one.
