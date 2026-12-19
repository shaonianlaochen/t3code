const CAPACITY = 1 << 18;
const MASK = CAPACITY - 1;
const MAX_LINKS = 200_000;
const MAX_UINT64 = (1n << 64n) - 1n;

// The scanner checks the volume first. Zero marks unused slots, even after all aliases are seen.
export class WorktreeLinks {
  private readonly ids = new BigUint64Array(CAPACITY);
  private readonly counts = new BigUint64Array(CAPACITY);
  private readonly remaining = new BigUint64Array(CAPACITY);
  private readonly bytes = new Float64Array(CAPACITY);
  private size = 0;
  shared = 0;

  // A service may run many scans before the next major GC. Release backing stores at scope exit.
  dispose() {
    for (const table of [this.ids, this.counts, this.remaining, this.bytes])
      table.buffer.transfer(0);
  }

  record(ino: bigint, count: bigint, bytes: number) {
    if (ino <= 0n || ino > MAX_UINT64 || count < 1n || count > MAX_UINT64) return "changed";
    const lo = Number(ino & 0xffffffffn);
    const hi = Number(ino >> 32n);
    let hash = Math.imul(lo, 0x9e3779b1) ^ Math.imul(hi, 0x85ebca77);
    hash = Math.imul(hash ^ (hash >>> 16), 0x7feb352d);
    hash ^= hash >>> 15;
    // An odd stride visits every slot. Only the full inode can establish identity.
    const step = (hash >>> 14) | 1;
    let slot = hash & MASK;
    while (this.ids[slot] !== 0n) {
      if (this.ids[slot] === ino) {
        if (this.counts[slot] !== count || this.bytes[slot] !== bytes || !this.remaining[slot])
          return "changed";
        if (--this.remaining[slot]! === 0n) this.shared -= bytes;
        return "alias";
      }
      slot = (slot + step) & MASK;
    }
    if (count === 1n) return "first";
    if (this.size === MAX_LINKS) return "limit";
    this.ids[slot] = ino;
    this.counts[slot] = count;
    this.remaining[slot] = count - 1n;
    this.bytes[slot] = bytes;
    this.size++;
    this.shared += bytes;
    return "first";
  }
}
