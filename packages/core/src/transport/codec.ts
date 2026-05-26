import type {
  RecordingEvent, SerializedNode, FormState, SerializedArg, PathSource,
} from '../recording/events.js';
import { PAYLOAD_OFFSET, FLAG_RETARGETED } from './sab-constants.js';

export const EVENT_TYPE = {
  FULL_SNAPSHOT : 0x01, CSS_INLINE    : 0x02,
  NODE_ADDED    : 0x10, NODE_REMOVED  : 0x11, ATTR_CHANGE   : 0x12, CHAR_DATA     : 0x13,
  POINTER       : 0x20, KEYBOARD      : 0x21, INPUT         : 0x22, FOCUS         : 0x23,
  SCROLL        : 0x24, RESIZE        : 0x25, VISIBILITY    : 0x26, SELECTION     : 0x27,
  NAVIGATION    : 0x28, CLIPBOARD     : 0x29, DRAG          : 0x2a,
  CSS_INSERT    : 0x30, CSS_DELETE    : 0x31, CSS_REPLACE   : 0x32,
  NETWORK_REQUEST : 0x40,
  CONSOLE         : 0x41,
  ERROR_          : 0x42,
  CUSTOM          : 0x43,
  SHADOW_ROOT     : 0x44,
  RECORDING_GAP   : 0x45,
  CANVAS_2D_INIT        : 0x50,
  CANVAS_EPOCH          : 0x51,
  CANVAS_2D_CALL        : 0x52,
  CANVAS_2D_PROP        : 0x53,
  CANVAS_PATH2D_INIT    : 0x54,
  CANVAS_GRADIENT_INIT  : 0x55,
  CANVAS_GRADIENT_STOP  : 0x56,
  CANVAS_PATTERN_INIT   : 0x57,
  CANVAS_OFFSCREEN_INIT : 0x58,
} as const;

const ENC = new TextEncoder();
const DEC = new TextDecoder();

// Module-level kind→index maps — avoids per-call array allocation on hot event paths
const POINTER_KIND_IDX: Readonly<Record<string, number>> = { pointerdown: 0, pointermove: 1, pointerup: 2 };
const KEYBOARD_KIND_IDX: Readonly<Record<string, number>> = { keydown: 0, keyup: 1 };
const FOCUS_KIND_IDX: Readonly<Record<string, number>> = { focusin: 0, focusout: 1 };
const NAV_METHOD_IDX: Readonly<Record<string, number>> = { push: 0, replace: 1, pop: 2 };
const CLIPBOARD_KIND_IDX: Readonly<Record<string, number>> = { paste: 0, copy: 1, cut: 2 };
const DRAG_KIND_IDX: Readonly<Record<string, number>> = { dragstart: 0, drop: 1 };
const CONSOLE_LEVEL_IDX: Readonly<Record<string, number>> = { log: 0, warn: 1, error: 2, info: 3, debug: 4 };
const CONSOLE_LEVEL_NAMES = ['log', 'warn', 'error', 'info', 'debug'] as const;
const ERROR_KIND_IDX: Readonly<Record<string, number>> = { onerror: 0, unhandledrejection: 1 };
const ERROR_KIND_NAMES = ['onerror', 'unhandledrejection'] as const;

// ── Writer ────────────────────────────────────────────────────────────────────

class Writer {
  private buf: Uint8Array;
  private view: DataView;
  pos = 0;

  constructor(initial = 512) {
    this.buf = new Uint8Array(initial);
    this.view = new DataView(this.buf.buffer);
  }

  private grow(n: number): void {
    if (this.pos + n <= this.buf.byteLength) return;
    let cap = this.buf.byteLength * 2;
    while (cap < this.pos + n) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf);
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  // Advance pos by n without writing (pre-zeroed by Uint8Array construction)
  skip(n: number): void { this.grow(n); this.pos += n; }

  u8(v: number): void { this.grow(1); this.view.setUint8(this.pos++, v); }
  u16(v: number): void { this.grow(2); this.view.setUint16(this.pos, v, true); this.pos += 2; }
  u32(v: number): void { this.grow(4); this.view.setUint32(this.pos, v, true); this.pos += 4; }
  i32(v: number): void { this.grow(4); this.view.setInt32(this.pos, v, true); this.pos += 4; }
  f64(v: number): void { this.grow(8); this.view.setFloat64(this.pos, v, true); this.pos += 8; }

  bytes(src: Uint8Array): void {
    this.grow(src.byteLength);
    this.buf.set(src, this.pos);
    this.pos += src.byteLength;
  }

  // Write UTF-8 string with byte-count prefix of width lenBytes (1, 2, or 4)
  utf8(s: string, lenBytes: 1 | 2 | 4): void {
    const encoded = ENC.encode(s);
    if (lenBytes === 1 && encoded.byteLength > 255)
      throw new RangeError(`string too long for u8 length prefix: ${encoded.byteLength} bytes`);
    if (lenBytes === 1) this.u8(encoded.byteLength);
    else if (lenBytes === 2) this.u16(encoded.byteLength);
    else this.u32(encoded.byteLength);
    this.bytes(encoded);
  }

  // Patch frame header in-place after the payload has been written
  patch(offset: number, value: number, bytes: 1 | 2 | 4): void {
    if (bytes === 1) this.view.setUint8(offset, value);
    else if (bytes === 2) this.view.setUint16(offset, value, true);
    else this.view.setUint32(offset, value, true);
  }

  // Returns the used portion [0, pos) — a view, not a copy
  finish(): Uint8Array { return this.buf.subarray(0, this.pos); }
}

// ── Reader ────────────────────────────────────────────────────────────────────

class Reader {
  pos = 0;
  private readonly view: DataView;

  constructor(private readonly buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  u8(): number  { return this.view.getUint8(this.pos++); }
  u16(): number { const v = this.view.getUint16(this.pos, true); this.pos += 2; return v; }
  u32(): number { const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }
  i32(): number { const v = this.view.getInt32(this.pos, true); this.pos += 4; return v; }
  f64(): number { const v = this.view.getFloat64(this.pos, true); this.pos += 8; return v; }
  utf8(n: number): string {
    const s = DEC.decode(this.buf.subarray(this.pos, this.pos + n));
    this.pos += n;
    return s;
  }
}

// ── SerializedArg encode / decode ────────────────────────────────────────────

function encodeArg(w: Writer, arg: SerializedArg): void {
  switch (arg.k) {
    case 'null':      w.u8(0x00); break;
    case 'n':         w.u8(0x01); w.f64(arg.v); break;
    case 's':         w.u8(0x02); w.utf8(arg.v, 2); break;
    case 'b':         w.u8(0x03); w.u8(arg.v ? 1 : 0); break;
    case 'n[]':
      if (arg.v.length > 255) throw new RangeError(`n[] arg length ${arg.v.length} exceeds 255`);
      w.u8(0x04); w.u8(arg.v.length); for (const n of arg.v) w.f64(n); break;
    case 'canvas':    w.u8(0x10); w.u32(arg.canvasId); w.u32(arg.epoch); break;
    case 'offscreen': w.u8(0x11); w.u32(arg.canvasId); break;
    case 'path2d':    w.u8(0x12); w.u32(arg.pathId); break;
    case 'gradient':  w.u8(0x13); w.u32(arg.gradientId); break;
    case 'pattern':   w.u8(0x14); w.u32(arg.patternId); break;
    case 'bitmap':    w.u8(0x15); w.u32(arg.hashHi); w.u32(arg.hashLo); break;
    case 'video':     w.u8(0x16); w.u32(arg.hashHi); w.u32(arg.hashLo); break;
    case 'idata':     w.u8(0x17); w.u32(arg.hashHi); w.u32(arg.hashLo); break;
    case 'img':       w.u8(0x18); w.utf8(arg.src, 2); break;
  }
}

function decodeArg(r: Reader): SerializedArg {
  const tag = r.u8();
  switch (tag) {
    case 0x00: return { k: 'null' };
    case 0x01: return { k: 'n', v: r.f64() };
    case 0x02: return { k: 's', v: r.utf8(r.u16()) };
    case 0x03: return { k: 'b', v: r.u8() === 1 };
    case 0x04: { const c = r.u8(); const v: number[] = []; for (let i = 0; i < c; i++) v.push(r.f64()); return { k: 'n[]', v }; }
    case 0x10: return { k: 'canvas', canvasId: r.u32(), epoch: r.u32() };
    case 0x11: return { k: 'offscreen', canvasId: r.u32() };
    case 0x12: return { k: 'path2d', pathId: r.u32() };
    case 0x13: return { k: 'gradient', gradientId: r.u32() };
    case 0x14: return { k: 'pattern', patternId: r.u32() };
    case 0x15: return { k: 'bitmap', hashHi: r.u32(), hashLo: r.u32() };
    case 0x16: return { k: 'video', hashHi: r.u32(), hashLo: r.u32() };
    case 0x17: return { k: 'idata', hashHi: r.u32(), hashLo: r.u32() };
    case 0x18: return { k: 'img', src: r.utf8(r.u16()) };
    default: throw new RangeError(`unknown SerializedArg tag: 0x${tag.toString(16)}`);
  }
}

// ── SerializedNode encode / decode ────────────────────────────────────────────

function encodeNode(w: Writer, node: SerializedNode): void {
  w.u8(node.nodeType);
  w.u32(node.nodeId);

  if (node.nodeType === 3) {
    // Text node
    const blocked = node.blocked === true;
    w.u8(blocked ? 0x01 : 0x00);
    if (blocked) {
      w.u16(0);
    } else {
      w.utf8(node.textContent ?? '', 2);
    }
    return;
  }

  // Element node
  const blocked = node.blocked === true;
  const hasAttributes = !blocked && node.attributes != null && Object.keys(node.attributes).length > 0;
  const hasChildren = !blocked && node.childNodes != null && node.childNodes.length > 0;
  const hasFormState = !blocked && node.formState != null;
  const hasShadowRoot = !blocked && node.shadowRoot != null;
  const hasAdoptedSheets = !blocked && node.adoptedSheets != null && node.adoptedSheets.length > 0;

  let nodeFlags = 0;
  if (blocked)           nodeFlags |= 0x01;
  if (hasFormState)      nodeFlags |= 0x02;
  if (hasAttributes)     nodeFlags |= 0x04;
  if (hasChildren)       nodeFlags |= 0x08;
  if (hasShadowRoot)     nodeFlags |= 0x10;
  if (hasAdoptedSheets)  nodeFlags |= 0x20;

  w.u8(nodeFlags);
  w.utf8(node.tagName ?? '', 1);
  if (blocked) return; // nodeFlags = 0x01 only; no further sections

  if (hasAttributes) {
    const entries = Object.entries(node.attributes!);
    w.u8(entries.length);
    for (const [key, val] of entries) {
      w.utf8(key, 1);
      w.utf8(val, 2);
    }
  }

  if (hasChildren) {
    const children = node.childNodes!;
    w.u32(children.length);
    for (const child of children) encodeNode(w, child);
  }

  if (hasFormState) {
    const fs = node.formState!;
    let formFlags = 0;
    if (fs.liveValue !== undefined)         formFlags |= 0x01;
    if (fs.liveChecked !== undefined)       formFlags |= 0x02;
    if (fs.liveSelectedIndex !== undefined) formFlags |= 0x04;
    w.u8(formFlags);
    if (fs.liveValue !== undefined)         w.utf8(fs.liveValue, 2);
    if (fs.liveChecked !== undefined)       w.u8(fs.liveChecked ? 1 : 0);
    if (fs.liveSelectedIndex !== undefined) w.i32(fs.liveSelectedIndex);
  }

  if (hasShadowRoot) encodeNode(w, node.shadowRoot!);

  if (hasAdoptedSheets) {
    const sheets = node.adoptedSheets!;
    w.u16(sheets.length);
    for (const cssText of sheets) w.utf8(cssText, 4);
  }
}

function decodeNode(r: Reader): SerializedNode {
  const nodeType = r.u8();
  const nodeId = r.u32();

  if (nodeType === 3) {
    const nodeFlags = r.u8();
    const textLen = r.u16();
    const textContent = r.utf8(textLen);
    const blocked = (nodeFlags & 0x01) !== 0;
    const node: SerializedNode = { nodeType, nodeId };
    if (blocked) { node.blocked = true; } else { node.textContent = textContent; }
    return node;
  }

  // Element node
  const nodeFlags = r.u8();
  const blocked        = (nodeFlags & 0x01) !== 0;
  const hasFormState   = (nodeFlags & 0x02) !== 0;
  const hasAttributes  = (nodeFlags & 0x04) !== 0;
  const hasChildren    = (nodeFlags & 0x08) !== 0;
  const hasShadowRoot    = (nodeFlags & 0x10) !== 0;
  const hasAdoptedSheets = (nodeFlags & 0x20) !== 0;

  const tagNameLen = r.u8();
  const tagName = r.utf8(tagNameLen);
  const node: SerializedNode = { nodeType, nodeId, tagName };

  if (blocked) { node.blocked = true; return node; }

  if (hasAttributes) {
    const attrCount = r.u8();
    const attributes: Record<string, string> = {};
    for (let i = 0; i < attrCount; i++) {
      const keyLen = r.u8();
      const key = r.utf8(keyLen);
      const valLen = r.u16();
      attributes[key] = r.utf8(valLen);
    }
    node.attributes = attributes;
  }

  if (hasChildren) {
    const childCount = r.u32();
    const childNodes: SerializedNode[] = [];
    for (let i = 0; i < childCount; i++) childNodes.push(decodeNode(r));
    node.childNodes = childNodes;
  }

  if (hasFormState) {
    const formFlags = r.u8();
    const fs: FormState = {};
    if (formFlags & 0x01) { const len = r.u16(); fs.liveValue = r.utf8(len); }
    if (formFlags & 0x02) { fs.liveChecked = r.u8() === 1; }
    if (formFlags & 0x04) { fs.liveSelectedIndex = r.i32(); }
    node.formState = fs;
  }

  if (hasShadowRoot) {
    node.shadowRoot = decodeNode(r);
  }

  if (hasAdoptedSheets) {
    const count = r.u16();
    const sheets: string[] = [];
    for (let i = 0; i < count; i++) {
      const len = r.u32();
      sheets.push(r.utf8(len));
    }
    node.adoptedSheets = sheets;
  }

  return node;
}

// ── encode() ─────────────────────────────────────────────────────────────────

export function encode(event: RecordingEvent): Uint8Array {
  const w = new Writer();
  w.skip(PAYLOAD_OFFSET); // bytes 0–7 reserved for frame header (pre-zeroed)

  let eventTypeId = 0;
  let flags = 0;

  switch (event.type) {
    case 'full-snapshot': {
      eventTypeId = EVENT_TYPE.FULL_SNAPSHOT;
      w.u8(eventTypeId); w.u8(flags); w.f64(0.0); // no ts field on FullSnapshotEvent
      w.i32(event.scrollX);
      w.i32(event.scrollY);
      w.u32(event.viewportWidth);
      w.u32(event.viewportHeight);
      w.u16(event.adoptedSheets.length);
      for (const cssText of event.adoptedSheets) w.utf8(cssText, 4);
      encodeNode(w, event.node);
      break;
    }
    case 'css-inline': {
      eventTypeId = EVENT_TYPE.CSS_INLINE;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u16(event.sheets.length);
      for (const { href, cssText } of event.sheets) {
        w.utf8(href, 2);
        w.utf8(cssText, 4); // u32 length: stylesheets can exceed 64 KB
      }
      break;
    }
    case 'node-added': {
      eventTypeId = EVENT_TYPE.NODE_ADDED;
      w.u8(eventTypeId); w.u8(flags); w.f64(0.0); // no ts field on NodeAddedEvent
      w.u32(event.nodeId);
      w.u32(event.parentId);
      w.u32(event.nextSiblingId === null ? 0xFFFFFFFF : event.nextSiblingId);
      encodeNode(w, event.serialized);
      break;
    }
    case 'node-removed': {
      eventTypeId = EVENT_TYPE.NODE_REMOVED;
      w.u8(eventTypeId); w.u8(flags); w.f64(0.0); // no ts field on NodeRemovedEvent
      w.u32(event.nodeId);
      break;
    }
    case 'attr-change': {
      eventTypeId = EVENT_TYPE.ATTR_CHANGE;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.nodeId);
      w.utf8(event.name, 1);
      if (event.value === null) {
        w.u8(0); // hasValue = 0
      } else {
        w.u8(1); // hasValue = 1
        w.utf8(event.value, 2);
      }
      break;
    }
    case 'char-data': {
      eventTypeId = EVENT_TYPE.CHAR_DATA;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.nodeId);
      w.utf8(event.text, 2);
      break;
    }
    case 'pointer': {
      eventTypeId = EVENT_TYPE.POINTER;
      flags = event.retargeted ? FLAG_RETARGETED : 0;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u8(POINTER_KIND_IDX[event.kind] ?? 0);
      w.u32(event.targetNodeId);
      w.i32(event.x);
      w.i32(event.y);
      break;
    }
    case 'keyboard': {
      eventTypeId = EVENT_TYPE.KEYBOARD;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u8(KEYBOARD_KIND_IDX[event.kind] ?? 0);
      w.utf8(event.key, 2);
      break;
    }
    case 'input': {
      eventTypeId = EVENT_TYPE.INPUT;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.targetNodeId);
      w.utf8(event.value, 2);
      break;
    }
    case 'focus': {
      eventTypeId = EVENT_TYPE.FOCUS;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u8(FOCUS_KIND_IDX[event.kind] ?? 0);
      w.u32(event.targetNodeId);
      break;
    }
    case 'scroll': {
      eventTypeId = EVENT_TYPE.SCROLL;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.targetNodeId);
      w.i32(event.x);
      w.i32(event.y);
      break;
    }
    case 'resize': {
      eventTypeId = EVENT_TYPE.RESIZE;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.width);
      w.u32(event.height);
      break;
    }
    case 'visibility': {
      eventTypeId = EVENT_TYPE.VISIBILITY;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u8(event.hidden ? 1 : 0);
      break;
    }
    case 'selection': {
      eventTypeId = EVENT_TYPE.SELECTION;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.utf8(event.text, 2);
      break;
    }
    case 'navigation': {
      eventTypeId = EVENT_TYPE.NAVIGATION;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u8(NAV_METHOD_IDX[event.method] ?? 0);
      w.utf8(event.url, 2);
      break;
    }
    case 'clipboard': {
      eventTypeId = EVENT_TYPE.CLIPBOARD;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u8(CLIPBOARD_KIND_IDX[event.kind] ?? 0);
      w.u32(event.targetNodeId);
      w.utf8(event.content, 2);
      break;
    }
    case 'drag': {
      eventTypeId = EVENT_TYPE.DRAG;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u8(DRAG_KIND_IDX[event.kind] ?? 0);
      w.u32(event.targetNodeId);
      w.utf8(event.content, 2);
      break;
    }
    case 'css-insert': {
      eventTypeId = EVENT_TYPE.CSS_INSERT;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.sheetId);
      w.utf8(event.rule, 2);
      w.u32(event.index);
      break;
    }
    case 'css-delete': {
      eventTypeId = EVENT_TYPE.CSS_DELETE;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.sheetId);
      w.u32(event.index);
      break;
    }
    case 'css-replace': {
      eventTypeId = EVENT_TYPE.CSS_REPLACE;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.sheetId);
      w.utf8(event.text, 4); // u32 length: replaced stylesheet can exceed 64 KB
      break;
    }
    case 'network-request': {
      eventTypeId = EVENT_TYPE.NETWORK_REQUEST;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.utf8(event.method, 1);
      w.utf8(event.url, 2);
      w.u16(event.status);
      w.f64(event.durationMs);
      const bodyFlags =
        (event.requestBodySize !== undefined  ? 0x01 : 0) |
        (event.responseBodySize !== undefined ? 0x02 : 0) |
        (event.requestBody !== undefined      ? 0x04 : 0) |
        (event.responseBody !== undefined     ? 0x08 : 0);
      w.u8(bodyFlags);
      if (event.requestBodySize  !== undefined) w.u32(event.requestBodySize);
      if (event.responseBodySize !== undefined) w.u32(event.responseBodySize);
      if (event.requestBody  !== undefined) w.utf8(event.requestBody,  4);
      if (event.responseBody !== undefined) w.utf8(event.responseBody, 4);
      break;
    }
    case 'console': {
      eventTypeId = EVENT_TYPE.CONSOLE;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u8(CONSOLE_LEVEL_IDX[event.level] ?? 0);
      w.u8(event.args.length);
      for (const arg of event.args) w.utf8(arg, 4);
      break;
    }
    case 'error': {
      eventTypeId = EVENT_TYPE.ERROR_;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u8(ERROR_KIND_IDX[event.kind] ?? 0);
      w.utf8(event.message, 2);
      const fieldFlags =
        (event.source  !== undefined ? 0x01 : 0) |
        (event.lineno  !== undefined ? 0x02 : 0) |
        (event.colno   !== undefined ? 0x04 : 0) |
        (event.stack   !== undefined ? 0x08 : 0);
      w.u8(fieldFlags);
      if (event.source  !== undefined) w.utf8(event.source, 2);
      if (event.lineno  !== undefined) w.u32(event.lineno);
      if (event.colno   !== undefined) w.u32(event.colno);
      if (event.stack   !== undefined) w.utf8(event.stack, 4);
      break;
    }
    case 'custom': {
      eventTypeId = EVENT_TYPE.CUSTOM;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.utf8(event.name, 2);
      if (event.data !== undefined) {
        w.u8(1);
        const seen = new WeakSet<object>();
        const jsonStr = JSON.stringify(event.data, function(_key, val) {
          if (val !== null && (typeof val === 'object' || typeof val === 'function')) {
            if (seen.has(val)) return '[Circular]';
            seen.add(val);
          }
          return val;
        }) ?? 'null';
        w.utf8(jsonStr, 4);
      } else {
        w.u8(0);
      }
      break;
    }
    case 'shadow-root': {
      eventTypeId = EVENT_TYPE.SHADOW_ROOT;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.hostId);
      encodeNode(w, event.shadowRoot);
      break;
    }
    case 'recording-gap': {
      eventTypeId = EVENT_TYPE.RECORDING_GAP;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      // reason is always 'worker-crash' (0x00) for now
      w.u8(0x00);
      break;
    }
    case 'canvas-2d-init': {
      eventTypeId = EVENT_TYPE.CANVAS_2D_INIT;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.canvasId); w.u32(event.nodeId); w.u32(event.width); w.u32(event.height);
      break;
    }
    case 'canvas-epoch': {
      eventTypeId = EVENT_TYPE.CANVAS_EPOCH;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.canvasId); w.u32(event.epoch);
      w.u8(event.checkpoint ? 1 : 0);
      if (event.checkpoint) { w.u32(event.checkpoint.hashHi); w.u32(event.checkpoint.hashLo); }
      break;
    }
    case 'canvas-2d-call': {
      eventTypeId = EVENT_TYPE.CANVAS_2D_CALL;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.canvasId); w.u32(event.epoch);
      w.utf8(event.method, 1);
      if (event.args.length > 255) throw new RangeError(`canvas-2d-call args length ${event.args.length} exceeds 255`);
      w.u8(event.args.length);
      for (const arg of event.args) encodeArg(w, arg);
      break;
    }
    case 'canvas-2d-prop': {
      eventTypeId = EVENT_TYPE.CANVAS_2D_PROP;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.canvasId); w.u32(event.epoch);
      w.utf8(event.prop, 1);
      encodeArg(w, event.value);
      break;
    }
    case 'canvas-path2d-init': {
      eventTypeId = EVENT_TYPE.CANVAS_PATH2D_INIT;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.pathId);
      if (event.source.kind === 'empty') {
        w.u8(0);
      } else if (event.source.kind === 'svg') {
        w.u8(1); w.utf8(event.source.svgPath, 4);
      } else {
        w.u8(2); w.u32(event.source.sourceId);
      }
      break;
    }
    case 'canvas-gradient-init': {
      eventTypeId = EVENT_TYPE.CANVAS_GRADIENT_INIT;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.gradientId);
      w.u8(event.kind === 'linear' ? 0 : event.kind === 'radial' ? 1 : 2);
      w.u8(event.args.length);
      for (const n of event.args) w.f64(n);
      break;
    }
    case 'canvas-gradient-stop': {
      eventTypeId = EVENT_TYPE.CANVAS_GRADIENT_STOP;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.gradientId); w.f64(event.offset); w.utf8(event.color, 1);
      break;
    }
    case 'canvas-pattern-init': {
      eventTypeId = EVENT_TYPE.CANVAS_PATTERN_INIT;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.patternId);
      encodeArg(w, event.source);
      w.utf8(event.repetition, 1);
      break;
    }
    case 'canvas-offscreen-init': {
      eventTypeId = EVENT_TYPE.CANVAS_OFFSCREEN_INIT;
      w.u8(eventTypeId); w.u8(flags); w.f64(event.ts);
      w.u32(event.canvasId); w.u32(event.width); w.u32(event.height);
      break;
    }
    default: {
      const _: never = event;
      throw new RangeError(`unknown event type: ${(event as RecordingEvent & { type: string }).type}`);
    }
  }

  const payloadLen = w.pos - PAYLOAD_OFFSET;

  // Patch 8-byte frame header in-place:
  // [0] eventType, [1] flags, [2–3] payloadLen LE, [4–7] eventId = 0 (filled by writeSlot)
  w.patch(0, eventTypeId, 1);
  w.patch(1, flags, 1);
  w.patch(2, payloadLen, 4);

  return w.finish();
}

// ── decode() ─────────────────────────────────────────────────────────────────

function decodeFromReader(r: Reader): RecordingEvent {
  const eventTypeId = r.u8();
  const flags = r.u8();
  const tsRaw = r.f64();

  switch (eventTypeId) {
    case EVENT_TYPE.FULL_SNAPSHOT: {
      const scrollX = r.i32();
      const scrollY = r.i32();
      const viewportWidth = r.u32();
      const viewportHeight = r.u32();
      const adoptedCount = r.u16();
      const adoptedSheets: string[] = [];
      for (let i = 0; i < adoptedCount; i++) {
        const len = r.u32();
        adoptedSheets.push(r.utf8(len));
      }
      const node = decodeNode(r);
      return { type: 'full-snapshot', node, adoptedSheets, scrollX, scrollY, viewportWidth, viewportHeight };
    }
    case EVENT_TYPE.CSS_INLINE: {
      const sheetCount = r.u16();
      const sheets: Array<{ href: string; cssText: string }> = [];
      for (let i = 0; i < sheetCount; i++) {
        const hrefLen = r.u16();
        const href = r.utf8(hrefLen);
        const cssTextLen = r.u32();
        sheets.push({ href, cssText: r.utf8(cssTextLen) });
      }
      return { type: 'css-inline', sheets, ts: tsRaw };
    }
    case EVENT_TYPE.NODE_ADDED: {
      const nodeId = r.u32();
      const parentId = r.u32();
      const raw = r.u32();
      const nextSiblingId = raw === 0xFFFFFFFF ? null : raw;
      const serialized = decodeNode(r);
      return { type: 'node-added', nodeId, parentId, nextSiblingId, serialized };
    }
    case EVENT_TYPE.NODE_REMOVED: {
      return { type: 'node-removed', nodeId: r.u32() };
    }
    case EVENT_TYPE.ATTR_CHANGE: {
      const nodeId = r.u32();
      const nameLen = r.u8();
      const name = r.utf8(nameLen);
      const hasValue = r.u8();
      const value = hasValue === 1 ? r.utf8(r.u16()) : null;
      return { type: 'attr-change', nodeId, name, value, ts: tsRaw };
    }
    case EVENT_TYPE.CHAR_DATA: {
      const nodeId = r.u32();
      return { type: 'char-data', nodeId, text: r.utf8(r.u16()), ts: tsRaw };
    }
    case EVENT_TYPE.POINTER: {
      const KINDS = ['pointerdown', 'pointermove', 'pointerup'] as const;
      const kind = KINDS[r.u8()] ?? 'pointerdown';
      const targetNodeId = r.u32();
      const x = r.i32();
      const y = r.i32();
      return { type: 'pointer', kind, targetNodeId, x, y,
               retargeted: (flags & FLAG_RETARGETED) !== 0, ts: tsRaw };
    }
    case EVENT_TYPE.KEYBOARD: {
      const KINDS = ['keydown', 'keyup'] as const;
      const kind = KINDS[r.u8()] ?? 'keydown';
      return { type: 'keyboard', kind, key: r.utf8(r.u16()), ts: tsRaw };
    }
    case EVENT_TYPE.INPUT: {
      return { type: 'input', targetNodeId: r.u32(), value: r.utf8(r.u16()), ts: tsRaw };
    }
    case EVENT_TYPE.FOCUS: {
      const KINDS = ['focusin', 'focusout'] as const;
      const kind = KINDS[r.u8()] ?? 'focusin';
      return { type: 'focus', kind, targetNodeId: r.u32(), ts: tsRaw };
    }
    case EVENT_TYPE.SCROLL: {
      return { type: 'scroll', targetNodeId: r.u32(), x: r.i32(), y: r.i32(), ts: tsRaw };
    }
    case EVENT_TYPE.RESIZE: {
      return { type: 'resize', width: r.u32(), height: r.u32(), ts: tsRaw };
    }
    case EVENT_TYPE.VISIBILITY: {
      return { type: 'visibility', hidden: r.u8() === 1, ts: tsRaw };
    }
    case EVENT_TYPE.SELECTION: {
      return { type: 'selection', text: r.utf8(r.u16()), ts: tsRaw };
    }
    case EVENT_TYPE.NAVIGATION: {
      const METHODS = ['push', 'replace', 'pop'] as const;
      const method = METHODS[r.u8()] ?? 'push';
      return { type: 'navigation', url: r.utf8(r.u16()), method, ts: tsRaw };
    }
    case EVENT_TYPE.CLIPBOARD: {
      const KINDS = ['paste', 'copy', 'cut'] as const;
      const kind = KINDS[r.u8()] ?? 'paste';
      return { type: 'clipboard', kind, targetNodeId: r.u32(), content: r.utf8(r.u16()), ts: tsRaw };
    }
    case EVENT_TYPE.DRAG: {
      const KINDS = ['dragstart', 'drop'] as const;
      const kind = KINDS[r.u8()] ?? 'dragstart';
      return { type: 'drag', kind, targetNodeId: r.u32(), content: r.utf8(r.u16()), ts: tsRaw };
    }
    case EVENT_TYPE.CSS_INSERT: {
      const sheetId = r.u32();
      const rule = r.utf8(r.u16());
      return { type: 'css-insert', sheetId, rule, index: r.u32(), ts: tsRaw };
    }
    case EVENT_TYPE.CSS_DELETE: {
      return { type: 'css-delete', sheetId: r.u32(), index: r.u32(), ts: tsRaw };
    }
    case EVENT_TYPE.CSS_REPLACE: {
      return { type: 'css-replace', sheetId: r.u32(), text: r.utf8(r.u32()), ts: tsRaw };
    }
    case EVENT_TYPE.NETWORK_REQUEST: {
      const method = r.utf8(r.u8());
      const url = r.utf8(r.u16());
      const status = r.u16();
      const durationMs = r.f64();
      const bodyFlags = r.u8();
      const requestBodySize  = (bodyFlags & 0x01) ? r.u32() : undefined;
      const responseBodySize = (bodyFlags & 0x02) ? r.u32() : undefined;
      const requestBody      = (bodyFlags & 0x04) ? r.utf8(r.u32()) : undefined;
      const responseBody     = (bodyFlags & 0x08) ? r.utf8(r.u32()) : undefined;
      return { type: 'network-request', method, url, status, ts: tsRaw, durationMs,
               requestBodySize, responseBodySize, requestBody, responseBody };
    }
    case EVENT_TYPE.CONSOLE: {
      const level = CONSOLE_LEVEL_NAMES[r.u8()] ?? 'log';
      const argCount = r.u8();
      const args: string[] = [];
      for (let i = 0; i < argCount; i++) args.push(r.utf8(r.u32()));
      return { type: 'console', level, args, ts: tsRaw };
    }
    case EVENT_TYPE.ERROR_: {
      const kind = ERROR_KIND_NAMES[r.u8()] ?? 'onerror';
      const message = r.utf8(r.u16());
      const fieldFlags = r.u8();
      const source = (fieldFlags & 0x01) ? r.utf8(r.u16()) : undefined;
      const lineno = (fieldFlags & 0x02) ? r.u32() : undefined;
      const colno  = (fieldFlags & 0x04) ? r.u32() : undefined;
      const stack  = (fieldFlags & 0x08) ? r.utf8(r.u32()) : undefined;
      return { type: 'error', kind, message, source, lineno, colno, stack, ts: tsRaw };
    }
    case EVENT_TYPE.CUSTOM: {
      const name = r.utf8(r.u16());
      const hasData = r.u8();
      let data: unknown = undefined;
      if (hasData === 1) {
        const jsonStr = r.utf8(r.u32());
        try { data = JSON.parse(jsonStr); } catch { data = undefined; }
      }
      return { type: 'custom', name, data, ts: tsRaw };
    }
    case EVENT_TYPE.SHADOW_ROOT: {
      const hostId = r.u32();
      const shadowRoot = decodeNode(r);
      return { type: 'shadow-root', hostId, shadowRoot, ts: tsRaw };
    }
    case EVENT_TYPE.RECORDING_GAP: {
      r.u8(); // reason byte — always 0x00 ('worker-crash') for now
      return { type: 'recording-gap', reason: 'worker-crash', ts: tsRaw };
    }
    case EVENT_TYPE.CANVAS_2D_INIT: {
      return { type: 'canvas-2d-init', canvasId: r.u32(), nodeId: r.u32(), width: r.u32(), height: r.u32(), ts: tsRaw };
    }
    case EVENT_TYPE.CANVAS_EPOCH: {
      const canvasId = r.u32(); const epoch = r.u32();
      const hasCheckpoint = r.u8();
      const checkpoint = hasCheckpoint === 1 ? { hashHi: r.u32(), hashLo: r.u32() } : undefined;
      return { type: 'canvas-epoch', canvasId, epoch, checkpoint, ts: tsRaw };
    }
    case EVENT_TYPE.CANVAS_2D_CALL: {
      const canvasId = r.u32(); const epoch = r.u32();
      const method = r.utf8(r.u8());
      const argCount = r.u8();
      const args: SerializedArg[] = [];
      for (let i = 0; i < argCount; i++) args.push(decodeArg(r));
      return { type: 'canvas-2d-call', canvasId, epoch, method, args, ts: tsRaw };
    }
    case EVENT_TYPE.CANVAS_2D_PROP: {
      const canvasId = r.u32(); const epoch = r.u32();
      const prop = r.utf8(r.u8());
      const value = decodeArg(r);
      return { type: 'canvas-2d-prop', canvasId, epoch, prop, value, ts: tsRaw };
    }
    case EVENT_TYPE.CANVAS_PATH2D_INIT: {
      const pathId = r.u32(); const sourceKind = r.u8();
      let source: PathSource;
      if (sourceKind === 0) { source = { kind: 'empty' }; }
      else if (sourceKind === 1) { source = { kind: 'svg', svgPath: r.utf8(r.u32()) }; }
      else { source = { kind: 'path', sourceId: r.u32() }; }
      return { type: 'canvas-path2d-init', pathId, source, ts: tsRaw };
    }
    case EVENT_TYPE.CANVAS_GRADIENT_INIT: {
      const gradientId = r.u32(); const kindIdx = r.u8();
      const kind = kindIdx === 0 ? 'linear' : kindIdx === 1 ? 'radial' : 'conic';
      const argCount = r.u8();
      const args: number[] = [];
      for (let i = 0; i < argCount; i++) args.push(r.f64());
      return { type: 'canvas-gradient-init', gradientId, kind, args, ts: tsRaw };
    }
    case EVENT_TYPE.CANVAS_GRADIENT_STOP: {
      const gradientId = r.u32(); const offset = r.f64(); const color = r.utf8(r.u8());
      return { type: 'canvas-gradient-stop', gradientId, offset, color, ts: tsRaw };
    }
    case EVENT_TYPE.CANVAS_PATTERN_INIT: {
      const patternId = r.u32(); const source = decodeArg(r); const repetition = r.utf8(r.u8());
      return { type: 'canvas-pattern-init', patternId, source, repetition, ts: tsRaw };
    }
    case EVENT_TYPE.CANVAS_OFFSCREEN_INIT: {
      return { type: 'canvas-offscreen-init', canvasId: r.u32(), width: r.u32(), height: r.u32(), ts: tsRaw };
    }
    default:
      throw new RangeError(
        `unknown eventType: 0x${eventTypeId.toString(16).padStart(2, '0')}`,
      );
  }
}

export function decode(payload: Uint8Array): RecordingEvent {
  return decodeFromReader(new Reader(payload));
}

export function decodeChunk(chunk: Uint8Array): RecordingEvent[] {
  const r = new Reader(chunk);
  const events: RecordingEvent[] = [];
  while (r.pos < chunk.byteLength) {
    events.push(decodeFromReader(r));
  }
  return events;
}
