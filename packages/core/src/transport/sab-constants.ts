// SAB header slot indices — Int32Array offsets into the first 64 bytes of SAB 1
export const HEAD = 0;
export const TAIL = 1;
export const STOP = 2;
export const HEARTBEAT_TS = 3;
export const LAST_EVENT_ID = 4;

// SAB layout sizes
export const HEADER_INT32_COUNT = 16; // 16 × i32 = 64 bytes
export const HEADER_BYTE_SIZE = HEADER_INT32_COUNT * 4; // 64
export const SLOT_SIZE = 256; // bytes per ring-buffer slot

// Byte offsets within each 256-byte slot
export const EVENT_TYPE_OFFSET = 0;      // u8
export const FLAGS_OFFSET = 1;           // u8
export const PAYLOAD_LEN_OFFSET = 2;     // u32 little-endian (4 bytes)
export const EVENT_ID_OFFSET = 6;        // 2 (type+flags) + 4 (payloadLen u32)
export const PAYLOAD_OFFSET = 10;        // 2 + 4 + 4 (eventId u32)
export const PAYLOAD_MAX = SLOT_SIZE - PAYLOAD_OFFSET; // 246

// Slot flag bits
export const FLAG_IS_SLAB_PTR = 0x01;
export const FLAG_RETARGETED = 0x02;

// Overflow slab (SAB 2) Int32Array offsets
export const SLAB_WRITE_PTR = 0;
export const SLAB_READ_PTR = 1;
export const SLAB_HEADER_BYTE_SIZE = 64;
export const SLAB_CAPACITY = 2 * 1024 * 1024; // 2 MB
