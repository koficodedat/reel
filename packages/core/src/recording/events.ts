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

export type FullSnapshotEvent = {
  type: 'full-snapshot';
  node: SerializedNode;        // serialized document.documentElement subtree
  adoptedSheets: string[];     // cssText per sheet in document.adoptedStyleSheets at snapshot time
  scrollX: number;             // window.scrollX
  scrollY: number;             // window.scrollY
  viewportWidth: number;       // window.innerWidth
  viewportHeight: number;      // window.innerHeight
};

export type CSSInlineEvent = {
  type: 'css-inline';
  sheets: Array<{ href: string; cssText: string }>; // successfully-fetched sheets only
  ts: number;
};

export type RecordingEvent =
  | FullSnapshotEvent
  | CSSInlineEvent
  | NodeAddedEvent | NodeRemovedEvent | AttrChangeEvent | CharDataEvent
  | PointerEvent_ | KeyboardEvent_ | InputEvent_ | FocusEvent_ | ScrollEvent_
  | ResizeEvent_ | VisibilityEvent_ | SelectionEvent_ | NavigationEvent_
  | ClipboardEvent_ | DragEvent_ | CSSInsertEvent | CSSDeleteEvent | CSSReplaceEvent;

export interface FormState {
  liveValue?: string;
  liveChecked?: boolean;
  liveSelectedIndex?: number;
}

export interface SerializedNode {
  nodeType: number;                        // Node.ELEMENT_NODE (1) or Node.TEXT_NODE (3)
  tagName?: string;                        // element nodes only; lowercase
  attributes?: Record<string, string>;     // element nodes only; post-sanitization
  childNodes?: SerializedNode[];           // element nodes only
  textContent?: string;                    // text nodes only
  nodeId: number;                          // always present; assigned by nodeRegistry
  blocked?: true;                          // node replaced by a placeholder (blockSelectors privacy mask OR script/noscript security replacement)
  formState?: FormState;                   // input/textarea/select elements only
}
