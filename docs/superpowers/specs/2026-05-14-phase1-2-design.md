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
- `NodeRegistry` — lazy `WeakMap<Node, number>` ID assignment with `getId`, `has`
- `sanitizeNode` + `sanitizeAttribute` — integrated with every mutation and node-add
- `blockSelectors` placeholder substitution (placeholder node ID preserved, children not walked)
- `serializeFormState` — defined (`liveValue`, `liveChecked`, `liveSelectedIndex`) but not called until Phase 1.3 when checkpoints are written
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
| `src/dispatcher.ts` | Add `record(event: RecordingEvent): void` stub to `Dispatcher` interface and `createDispatcher` factory (`globalDispatchers` is already exported) |
| `src/recorder.ts` | Call `installRecording` / `uninstallRecording` at correct points in start/stop/discard |
| `src/config/types.ts` | No changes needed — all required fields already exist from Phase 1.1 |
| `vite.config.ts` | No global config change needed — recording tests use per-file `@vitest-environment jsdom` pragma |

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
Width/height are read from `element.getBoundingClientRect()` at serialization time (integer pixels).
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
3. Patch `insertRule`, `deleteRule`, `replaceSync` — call original, then fan-out `CSSInsertEvent` / `CSSDeleteEvent` / `CSSReplaceEvent`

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
- Captures previous descriptor (`get`/`set`) with `Object.getOwnPropertyDescriptor`
- New `set` calls `wrapCSSStyleSheet` on each sheet, calls through to `prevSetter`
- `configurable: true` so the descriptor can be restored by `Object.defineProperty` at `uninstallRecording`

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
1. Install `CSSObserver`:
   a. Wrap pre-existing `document.adoptedStyleSheets` entries (`wrapExistingAdoptedSheets`)
   b. Install `Document.prototype.adoptedStyleSheets` proxy
   c. Walk and wrap `document.styleSheets` (`wrapDocumentStyleSheets`)
2. Install `DOMObserver` (wired with `onSheetAdded` callback to `CSSObserver.handleSheetAdded`)
3. Install `EventCapturer` (register listeners + monkey-patches)

`uninstallRecording` order (reverse):
1. Uninstall `EventCapturer` — remove all `addEventListener` listeners (`document` + `window`);
   restore `history.pushState` and `history.replaceState` to their captured `prev*` values
2. Disconnect `DOMObserver` (`observer.disconnect()`)
3. Restore `CSSObserver` — call `Object.defineProperty(Document.prototype, 'adoptedStyleSheets', prevDescriptor)`
   to undo the prototype-level proxy; sheet-level patches are left in place (permanently silent via `d.active` gate)

### Dispatcher Extension (`src/dispatcher.ts`)

`globalDispatchers` is already exported. No change needed there.

Add `record` to the `Dispatcher` interface and to `createDispatcher`:
```typescript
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

**Multi-recorder note**: Listeners are installed per-recorder. If two recorders are both active
with `captureEventsAt: 'both'`, each installs its own set of listeners on `document` and `window`.
Each DOM event fires once and triggers both listener sets — one for each recorder's dispatcher.
This is correct: each recorder gets an independent stream of events. It does mean the same DOM
event appears twice across dispatchers, once per active recorder, which is the intended behavior.

### Integration with `recorder.ts`

**`start()`** — call `installRecording(cfg)` immediately after `state = 'recording'` (currently
line 207) and before `startPromise = null`. Recording must not begin before the state machine
confirms we are in the `recording` state, to avoid emitting events into an idle dispatcher.

```typescript
assertTransition(state, 'recording');
state = 'recording';
installRecording(cfg);       // ← insert here
startPromise = null;
```

**`stop()`** — call `uninstallRecording()` immediately alongside `removeDispatcher(dispatcher)`,
in the synchronous preamble before the async body begins (currently after `assertTransition` but
before `state = 'stopping'`). This matches DESIGN.md §2.4 step 1: "Set dispatcher.active = false
(synchronous — proxies and observers become no-ops)."

```typescript
assertTransition(state, 'stopping');
heartbeatMonitor?.stop();
uninstallRecording();                    // ← insert here, before state changes
dispatcher && removeDispatcher(dispatcher);
state = 'stopping';
```

**`discard()`** — same pattern, in the synchronous preamble alongside `removeDispatcher`:

```typescript
heartbeatMonitor?.stop();
uninstallRecording();                    // ← insert here
dispatcher && removeDispatcher(dispatcher);
state = 'discarding';
```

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

`vite.config.ts` stays unchanged (global `environment: 'node'`). The project uses Vitest 1.6,
which does not support `environmentMatchGlobs`. Instead, each recording test file declares its
own environment via a docblock pragma:

```typescript
// @vitest-environment jsdom

import { describe, it, expect } from 'vitest';
// ...
```

This pragma must be the **first line** of each file under `test/recording/`. It is supported in
Vitest 1.x with `pool: 'forks'` (already configured). Existing transport and worker tests remain
on the node environment with no changes.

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
