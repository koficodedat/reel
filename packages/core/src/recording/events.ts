export type NodeAddedEvent   = { type: 'node-added';   nodeId: number; parentId: number; nextSiblingId: number | null; serialized: SerializedNode }
export type NodeRemovedEvent = { type: 'node-removed'; nodeId: number }
export type AttrChangeEvent  = { type: 'attr-change';  nodeId: number; name: string; value: string | null; ts: number }
export type CharDataEvent    = { type: 'char-data';    nodeId: number; text: string; ts: number }
// retargeted: true when composedPath()[0] !== e.target (Shadow DOM re-targeting)
export type PointerEvent_    = { type: 'pointer';      kind: 'pointerdown' | 'pointermove' | 'pointerup'; targetNodeId: number; x: number; y: number; retargeted: boolean; ts: number }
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

export type NetworkRequestEvent = {
  type: 'network-request';
  method: string;
  url: string;
  status: number;
  ts: number;
  durationMs: number;
  requestBodySize?: number;
  responseBodySize?: number;
  requestBody?: string;
  responseBody?: string;
};

export type ConsoleEvent = {
  type: 'console';
  level: 'log' | 'warn' | 'error' | 'info' | 'debug';
  args: string[];
  ts: number;
};

export type ErrorEvent_ = {
  type: 'error';
  kind: 'onerror' | 'unhandledrejection';
  message: string;
  source?: string;
  lineno?: number;
  colno?: number;
  stack?: string;
  ts: number;
};

export type CustomEvent_ = {
  type: 'custom';
  name: string;
  data?: unknown;
  ts: number;
};

export type ShadowRootEvent = {
  type: 'shadow-root';
  hostId: number;             // nodeId of the host element
  shadowRoot: SerializedNode; // serialized shadow subtree (nodeType: 11 container)
  ts: number;
};

export type RecordingGapEvent = {
  type: 'recording-gap';
  reason: 'worker-crash';
  ts: number;
};

export type FullSnapshotEvent = {
  type: 'full-snapshot';
  node: SerializedNode;
  adoptedSheets: string[];
  scrollX: number;
  scrollY: number;
  viewportWidth: number;
  viewportHeight: number;
};

export type CSSInlineEvent = {
  type: 'css-inline';
  sheets: Array<{ href: string; cssText: string }>;
  ts: number;
};

export type PathSource =
  | { kind: 'empty' }
  | { kind: 'svg'; svgPath: string }
  | { kind: 'path'; sourceId: number }

export type SerializedArg =
  | { k: 'n';        v: number }
  | { k: 's';        v: string }
  | { k: 'b';        v: boolean }
  | { k: 'null' }
  | { k: 'n[]';      v: number[] }
  | { k: 'img';      src: string }
  | { k: 'canvas';   canvasId: number; epoch: number }
  | { k: 'offscreen'; canvasId: number }
  | { k: 'path2d';   pathId: number }
  | { k: 'gradient'; gradientId: number }
  | { k: 'pattern';  patternId: number }
  | { k: 'bitmap';   hashHi: number; hashLo: number }
  | { k: 'video';    hashHi: number; hashLo: number }
  | { k: 'idata';    hashHi: number; hashLo: number }

export type Canvas2DInitEvent       = { type: 'canvas-2d-init';       canvasId: number; nodeId: number; width: number; height: number; ts: number }
export type CanvasEpochEvent        = { type: 'canvas-epoch';          canvasId: number; epoch: number; checkpoint?: { hashHi: number; hashLo: number }; ts: number }
export type Canvas2DCallEvent       = { type: 'canvas-2d-call';        canvasId: number; epoch: number; method: string; args: SerializedArg[]; ts: number }
export type Canvas2DPropEvent       = { type: 'canvas-2d-prop';        canvasId: number; epoch: number; prop: string; value: SerializedArg; ts: number }
export type CanvasPath2DInitEvent   = { type: 'canvas-path2d-init';    pathId: number; source: PathSource; ts: number }
export type CanvasGradientInitEvent = { type: 'canvas-gradient-init';  gradientId: number; kind: 'linear' | 'radial' | 'conic'; args: number[]; ts: number }
export type CanvasGradientStopEvent = { type: 'canvas-gradient-stop';  gradientId: number; offset: number; color: string; ts: number }
export type CanvasPatternInitEvent  = { type: 'canvas-pattern-init';   patternId: number; source: SerializedArg; repetition: string; ts: number }
export type CanvasOffscreenInitEvent = { type: 'canvas-offscreen-init'; canvasId: number; width: number; height: number; ts: number }

export type CanvasRecordingEvent =
  | Canvas2DInitEvent | CanvasEpochEvent | Canvas2DCallEvent | Canvas2DPropEvent
  | CanvasPath2DInitEvent | CanvasGradientInitEvent | CanvasGradientStopEvent
  | CanvasPatternInitEvent | CanvasOffscreenInitEvent

export type RecordingEvent =
  | FullSnapshotEvent
  | CSSInlineEvent
  | NodeAddedEvent | NodeRemovedEvent | AttrChangeEvent | CharDataEvent
  | PointerEvent_ | KeyboardEvent_ | InputEvent_ | FocusEvent_ | ScrollEvent_
  | ResizeEvent_ | VisibilityEvent_ | SelectionEvent_ | NavigationEvent_
  | ClipboardEvent_ | DragEvent_ | CSSInsertEvent | CSSDeleteEvent | CSSReplaceEvent
  | NetworkRequestEvent | ConsoleEvent | ErrorEvent_ | CustomEvent_
  | ShadowRootEvent | RecordingGapEvent
  | Canvas2DInitEvent | CanvasEpochEvent | Canvas2DCallEvent | Canvas2DPropEvent
  | CanvasPath2DInitEvent | CanvasGradientInitEvent | CanvasGradientStopEvent
  | CanvasPatternInitEvent | CanvasOffscreenInitEvent;

export interface FormState {
  liveValue?: string;
  liveChecked?: boolean;
  liveSelectedIndex?: number;
}

export interface SerializedNode {
  nodeType: number;                        // Node.ELEMENT_NODE (1), Node.TEXT_NODE (3), or 11 (shadow root container)
  tagName?: string;                        // element nodes only; lowercase
  attributes?: Record<string, string>;     // element nodes only; post-sanitization
  childNodes?: SerializedNode[];           // element nodes only
  textContent?: string;                    // text nodes only
  nodeId: number;                          // always present; assigned by nodeRegistry
  blocked?: true;                          // node replaced by a placeholder (blockSelectors privacy mask OR script/noscript security replacement)
  formState?: FormState;                   // input/textarea/select elements only
  shadowRoot?: SerializedNode;             // present only on elements with open shadow roots; nodeType: 11 container
  adoptedSheets?: string[];                // CSS text of adopted stylesheets; only on nodeType 11 nodes
}
