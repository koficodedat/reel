// FNV-1a 64-bit hash returned as two u32 values to avoid BigInt overhead.
// Reference: http://www.isthe.com/chongo/tech/comp/fnv/
const FNV_PRIME_LO = 0x1b3;
const FNV_PRIME_HI = 0x100;
const FNV_OFFSET_LO = 0xcbf29ce4 | 0;
const FNV_OFFSET_HI = 0x84222325 | 0;

export function fnv1a64(data: Uint8ClampedArray): [hashHi: number, hashLo: number] {
  let lo = FNV_OFFSET_LO >>> 0;
  let hi = FNV_OFFSET_HI >>> 0;

  for (let i = 0; i < data.length; i++) {
    lo ^= data[i]!;
    const lo0 = lo & 0xffff;
    const lo1 = (lo >>> 16) & 0xffff;
    const hi0 = hi & 0xffff;
    const hi1 = (hi >>> 16) & 0xffff;

    const newLo0 = (lo0 * FNV_PRIME_LO) & 0xffff;
    const carry1 = Math.imul(lo0, FNV_PRIME_LO) >>> 16;
    const newLo1 = (lo1 * FNV_PRIME_LO + carry1) & 0xffff;
    const carry2 = (lo1 * FNV_PRIME_LO + carry1) >>> 16;
    const newHi0 = (hi0 * FNV_PRIME_LO + lo0 * FNV_PRIME_HI + carry2) & 0xffff;
    const newHi1 = (hi1 * FNV_PRIME_LO + lo1 * FNV_PRIME_HI + hi0 * FNV_PRIME_HI) & 0xffff;

    lo = ((newLo1 << 16) | newLo0) >>> 0;
    hi = ((newHi1 << 16) | newHi0) >>> 0;
  }

  return [hi >>> 0, lo >>> 0];
}
