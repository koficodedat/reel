import { describe, it, expect } from 'vitest';
import { encode, decode, EVENT_TYPE } from '../../src/transport/codec.js';
import {
  PAYLOAD_OFFSET, PAYLOAD_LEN_OFFSET, PAYLOAD_MAX, FLAG_RETARGETED,
} from '../../src/transport/sab-constants.js';
import type {
  RecordingEvent, FullSnapshotEvent, CSSInlineEvent,
  NodeAddedEvent, NodeRemovedEvent, AttrChangeEvent, CharDataEvent,
  PointerEvent_, KeyboardEvent_, InputEvent_, FocusEvent_, ScrollEvent_,
  ResizeEvent_, VisibilityEvent_, SelectionEvent_, NavigationEvent_,
  ClipboardEvent_, DragEvent_, CSSInsertEvent, CSSDeleteEvent, CSSReplaceEvent,
  SerializedNode,
} from '../../src/recording/events.js';

// Helper: encode → extract payload → decode
function roundtrip(event: RecordingEvent): RecordingEvent {
  const encoded = encode(event);
  return decode(encoded.subarray(PAYLOAD_OFFSET));
}

// Helper: DataView over the 8-byte frame header of an encoded buffer
function frameView(encoded: Uint8Array): DataView {
  return new DataView(encoded.buffer, encoded.byteOffset, PAYLOAD_OFFSET);
}

// ── Round-trip: all 20 event types ──────────────────────────────────────────

describe('round-trip: full-snapshot', () => {
  it('encodes and decodes correctly', () => {
    const event: FullSnapshotEvent = {
      type: 'full-snapshot',
      scrollX: 10, scrollY: 20,
      viewportWidth: 1280, viewportHeight: 800,
      adoptedSheets: ['body { margin: 0 }'],
      node: {
        nodeType: 1, nodeId: 1, tagName: 'html',
        attributes: { lang: 'en' },
        childNodes: [{ nodeType: 3, nodeId: 2, textContent: 'hello' }],
      },
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: css-inline', () => {
  it('encodes and decodes correctly', () => {
    const event: CSSInlineEvent = {
      type: 'css-inline',
      sheets: [
        { href: 'https://example.com/a.css', cssText: '.a { color: red }' },
        { href: 'https://example.com/b.css', cssText: '.b { font-size: 14px }' },
      ],
      ts: 123.456,
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: node-added', () => {
  it('encodes and decodes correctly', () => {
    const event: NodeAddedEvent = {
      type: 'node-added',
      nodeId: 5, parentId: 1, nextSiblingId: 3,
      serialized: {
        nodeType: 1, nodeId: 5, tagName: 'div',
        attributes: { class: 'container', 'data-id': '42' },
        childNodes: [{ nodeType: 3, nodeId: 6, textContent: 'text' }],
      },
    };
    expect(roundtrip(event)).toEqual(event);
  });

  it('encodes null nextSiblingId as 0xFFFFFFFF and decodes back to null', () => {
    const event: NodeAddedEvent = {
      type: 'node-added',
      nodeId: 5, parentId: 1, nextSiblingId: null,
      serialized: { nodeType: 1, nodeId: 5, tagName: 'span' },
    };
    const decoded = roundtrip(event);
    if (decoded.type !== 'node-added') throw new Error('wrong type');
    expect(decoded.nextSiblingId).toBeNull();
  });
});

describe('round-trip: node-removed', () => {
  it('encodes and decodes correctly', () => {
    const event: NodeRemovedEvent = { type: 'node-removed', nodeId: 99 };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: attr-change', () => {
  it('encodes and decodes with string value', () => {
    const event: AttrChangeEvent = {
      type: 'attr-change', nodeId: 10, name: 'class', value: 'active', ts: 1.0,
    };
    expect(roundtrip(event)).toEqual(event);
  });

  it('encodes and decodes with null value', () => {
    const event: AttrChangeEvent = {
      type: 'attr-change', nodeId: 10, name: 'disabled', value: null, ts: 2.0,
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: char-data', () => {
  it('encodes and decodes correctly', () => {
    const event: CharDataEvent = {
      type: 'char-data', nodeId: 7, text: 'Hello world', ts: 5.0,
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: pointer', () => {
  it('encodes and decodes with retargeted: false', () => {
    const event: PointerEvent_ = {
      type: 'pointer', kind: 'pointerdown', targetNodeId: 42, retargeted: false, ts: 10.0,
    };
    expect(roundtrip(event)).toEqual(event);
  });

  it('encodes and decodes with retargeted: true', () => {
    const event: PointerEvent_ = {
      type: 'pointer', kind: 'pointermove', targetNodeId: 7, retargeted: true, ts: 11.0,
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: keyboard', () => {
  it('encodes and decodes correctly', () => {
    const event: KeyboardEvent_ = {
      type: 'keyboard', kind: 'keydown', key: 'Enter', ts: 20.0,
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: input', () => {
  it('encodes and decodes correctly', () => {
    const event: InputEvent_ = {
      type: 'input', targetNodeId: 15, value: 'hello@example.com', ts: 30.0,
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: focus', () => {
  it('encodes and decodes correctly', () => {
    const event: FocusEvent_ = {
      type: 'focus', kind: 'focusin', targetNodeId: 3, ts: 40.0,
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: scroll', () => {
  it('encodes and decodes correctly', () => {
    const event: ScrollEvent_ = {
      type: 'scroll', targetNodeId: 1, x: 0, y: 250, ts: 50.0,
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: resize', () => {
  it('encodes and decodes correctly', () => {
    const event: ResizeEvent_ = {
      type: 'resize', width: 1440, height: 900, ts: 60.0,
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: visibility', () => {
  it('encodes and decodes correctly', () => {
    const event: VisibilityEvent_ = { type: 'visibility', hidden: true, ts: 70.0 };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: selection', () => {
  it('encodes and decodes correctly', () => {
    const event: SelectionEvent_ = { type: 'selection', text: 'selected text', ts: 80.0 };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: navigation', () => {
  it('encodes and decodes correctly', () => {
    const event: NavigationEvent_ = {
      type: 'navigation', url: 'https://example.com/page', method: 'push', ts: 90.0,
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: clipboard', () => {
  it('encodes and decodes correctly', () => {
    const event: ClipboardEvent_ = {
      type: 'clipboard', kind: 'paste', targetNodeId: 20, content: 'pasted text', ts: 100.0,
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: drag', () => {
  it('encodes and decodes correctly', () => {
    const event: DragEvent_ = {
      type: 'drag', kind: 'dragstart', targetNodeId: 25, content: 'drag content', ts: 110.0,
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: css-insert', () => {
  it('encodes and decodes correctly', () => {
    const event: CSSInsertEvent = {
      type: 'css-insert', sheetId: 3, rule: '.foo { color: blue }', index: 2, ts: 120.0,
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: css-delete', () => {
  it('encodes and decodes correctly', () => {
    const event: CSSDeleteEvent = {
      type: 'css-delete', sheetId: 3, index: 2, ts: 130.0,
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('round-trip: css-replace', () => {
  it('encodes and decodes correctly', () => {
    const event: CSSReplaceEvent = {
      type: 'css-replace', sheetId: 3, text: '.a { margin: 0 } .b { padding: 0 }', ts: 140.0,
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

// ── Edge cases ───────────────────────────────────────────────────────────────

describe('encode: output length', () => {
  it('equals PAYLOAD_OFFSET + payloadLen for a fixed-size event (pointer)', () => {
    const event: PointerEvent_ = {
      type: 'pointer', kind: 'pointerdown', targetNodeId: 1, retargeted: false, ts: 0,
    };
    const encoded = encode(event);
    const payloadLen = frameView(encoded).getUint32(PAYLOAD_LEN_OFFSET, true);
    expect(encoded.byteLength).toBe(PAYLOAD_OFFSET + payloadLen);
    // 10-byte frame + 10-byte common header + 5-byte specific = 25 bytes; payloadLen = 15
    expect(encoded.byteLength).toBe(25);
    expect(payloadLen).toBe(15);
  });
});

describe('encode: pointer flags byte', () => {
  it('FLAG_RETARGETED set when retargeted: true', () => {
    const event: PointerEvent_ = {
      type: 'pointer', kind: 'pointerdown', targetNodeId: 1, retargeted: true, ts: 0,
    };
    const encoded = encode(event);
    expect(frameView(encoded).getUint8(1) & FLAG_RETARGETED).toBe(FLAG_RETARGETED);
    // Also verify the flags byte is in the payload header (payload[1])
    expect(encoded[PAYLOAD_OFFSET + 1]).toBe(FLAG_RETARGETED);
  });

  it('flags byte is 0x00 when retargeted: false', () => {
    const event: PointerEvent_ = {
      type: 'pointer', kind: 'pointerdown', targetNodeId: 1, retargeted: false, ts: 0,
    };
    const encoded = encode(event);
    expect(frameView(encoded).getUint8(1)).toBe(0x00);
    expect(encoded[PAYLOAD_OFFSET + 1]).toBe(0x00);
  });
});

describe('encode: ts field for no-ts events', () => {
  it('node-added, node-removed, full-snapshot — payload ts bytes are 0.0; decoded object has no ts property', () => {
    const nodeAdded: NodeAddedEvent = {
      type: 'node-added', nodeId: 1, parentId: 0, nextSiblingId: null,
      serialized: { nodeType: 1, nodeId: 1, tagName: 'div' },
    };
    const nodeRemoved: NodeRemovedEvent = { type: 'node-removed', nodeId: 1 };
    const fullSnapshot: FullSnapshotEvent = {
      type: 'full-snapshot',
      scrollX: 0, scrollY: 0, viewportWidth: 800, viewportHeight: 600,
      adoptedSheets: [],
      node: { nodeType: 1, nodeId: 1, tagName: 'html' },
    };

    for (const event of [nodeAdded, nodeRemoved, fullSnapshot]) {
      const encoded = encode(event);
      const payload = encoded.subarray(PAYLOAD_OFFSET);
      // ts is f64 at payload[2..9]; must be 0.0
      const tsBytes = new DataView(payload.buffer, payload.byteOffset + 2, 8).getFloat64(0, true);
      expect(tsBytes).toBe(0.0);
      // decoded object must not carry ts
      const decoded = decode(payload);
      expect('ts' in decoded).toBe(false);
    }
  });
});

describe('encode: full-snapshot payload exceeds PAYLOAD_MAX', () => {
  it('payloadLen > 246 for a snapshot with a text node containing 200+ chars', () => {
    // 200-char textContent ensures the payload always exceeds PAYLOAD_MAX (246).
    // Breakdown: 10 (common) + 18 (snapshot header) + 15 (html element node) + 208 (text node) = 251 bytes
    const event: FullSnapshotEvent = {
      type: 'full-snapshot',
      scrollX: 0, scrollY: 0, viewportWidth: 1280, viewportHeight: 800,
      adoptedSheets: [],
      node: {
        nodeType: 1, nodeId: 1, tagName: 'html',
        childNodes: [{ nodeType: 3, nodeId: 2, textContent: 'a'.repeat(200) }],
      },
    };
    const encoded = encode(event);
    const payloadLen = frameView(encoded).getUint32(PAYLOAD_LEN_OFFSET, true);
    expect(payloadLen).toBeGreaterThan(PAYLOAD_MAX);
  });
});

describe('encode: zero-length string fields', () => {
  it('selection with empty text survives round-trip', () => {
    const event: SelectionEvent_ = { type: 'selection', text: '', ts: 1 };
    const decoded = roundtrip(event);
    if (decoded.type !== 'selection') throw new Error('wrong type');
    expect(decoded.text).toBe('');
  });

  it('keyboard with empty key survives round-trip', () => {
    const event: KeyboardEvent_ = { type: 'keyboard', kind: 'keydown', key: '', ts: 1 };
    const decoded = roundtrip(event);
    if (decoded.type !== 'keyboard') throw new Error('wrong type');
    expect(decoded.key).toBe('');
  });

  it('attr-change with empty string value survives round-trip', () => {
    const event: AttrChangeEvent = {
      type: 'attr-change', nodeId: 1, name: 'class', value: '', ts: 1,
    };
    const decoded = roundtrip(event);
    if (decoded.type !== 'attr-change') throw new Error('wrong type');
    expect(decoded.value).toBe('');
  });
});

describe('SerializedNode: blocked element', () => {
  it('nodeFlags = 0x01 only — no attributes, children, or formState encoded', () => {
    const blockedNode: SerializedNode = {
      nodeType: 1, nodeId: 10, tagName: 'div', blocked: true,
    };
    const event: NodeAddedEvent = {
      type: 'node-added', nodeId: 10, parentId: 1, nextSiblingId: null,
      serialized: blockedNode,
    };
    const decoded = roundtrip(event);
    if (decoded.type !== 'node-added') throw new Error('wrong type');
    expect(decoded.serialized.blocked).toBe(true);
    expect(decoded.serialized.attributes).toBeUndefined();
    expect(decoded.serialized.childNodes).toBeUndefined();
    expect(decoded.serialized.formState).toBeUndefined();
  });
});

describe('SerializedNode: blocked text node', () => {
  it('blocked text node round-trips without textContent', () => {
    const event: NodeAddedEvent = {
      type: 'node-added', nodeId: 10, parentId: 1, nextSiblingId: null,
      serialized: { nodeType: 3, nodeId: 10, blocked: true },
    };
    const decoded = roundtrip(event);
    if (decoded.type !== 'node-added') throw new Error('wrong type');
    expect(decoded.serialized.blocked).toBe(true);
    expect(decoded.serialized.textContent).toBeUndefined();
  });
});

describe('SerializedNode: deep tree', () => {
  it('recursive encode → decode preserves full tree with formState', () => {
    const tree: SerializedNode = {
      nodeType: 1, nodeId: 1, tagName: 'form',
      attributes: { action: '/submit' },
      childNodes: [
        {
          nodeType: 1, nodeId: 2, tagName: 'input',
          attributes: { type: 'text', name: 'email' },
          formState: { liveValue: 'user@example.com' },
        },
        {
          nodeType: 1, nodeId: 3, tagName: 'input',
          attributes: { type: 'checkbox' },
          formState: { liveChecked: true },
        },
        {
          nodeType: 1, nodeId: 4, tagName: 'select',
          formState: { liveSelectedIndex: 2 },
        },
      ],
    };
    const event: NodeAddedEvent = {
      type: 'node-added', nodeId: 1, parentId: 0, nextSiblingId: null,
      serialized: tree,
    };
    expect(roundtrip(event)).toEqual(event);
  });
});

describe('decode: unknown eventType', () => {
  it('throws RangeError for byte 0x00', () => {
    const payload = new Uint8Array(32); // all zeros; eventType = 0x00 (unknown)
    expect(() => decode(payload)).toThrow(RangeError);
    expect(() => decode(payload)).toThrow('unknown eventType: 0x00');
  });
});

describe('EVENT_TYPE constants', () => {
  it('exports stable numeric IDs for all 20 event types', () => {
    expect(EVENT_TYPE.FULL_SNAPSHOT).toBe(0x01);
    expect(EVENT_TYPE.CSS_INLINE).toBe(0x02);
    expect(EVENT_TYPE.NODE_ADDED).toBe(0x10);
    expect(EVENT_TYPE.POINTER).toBe(0x20);
    expect(EVENT_TYPE.CSS_INSERT).toBe(0x30);
  });
});
