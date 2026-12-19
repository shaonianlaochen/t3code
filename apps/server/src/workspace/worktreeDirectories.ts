const SMALL_DIRECTORY_BYTES = 64n * 1024n;
const INITIAL_CAPACITY = 4096;
// A trailing enumeration hint and byte length let us pop without retaining path objects.
const TRAILER_BYTES = 1 + 4;

export class WorktreeDirectories {
  private buffer = Buffer.alloc(INITIAL_CAPACITY);
  private end = 0;

  push(directory: string, size: bigint) {
    // Preserve JS code units, including unpaired surrogates, across the round trip.
    const bytes = directory.length * 2;
    const required = this.end + bytes + TRAILER_BYTES;
    if (required > this.buffer.length) {
      const larger = Buffer.alloc(Math.max(required, this.buffer.length * 2));
      this.buffer.copy(larger, 0, 0, this.end);
      this.buffer.buffer.transfer(0);
      this.buffer = larger;
    }
    this.buffer.write(directory, this.end, bytes, "utf16le");
    this.end += bytes;
    this.buffer[this.end++] = size > 0n && size <= SMALL_DIRECTORY_BYTES ? 1 : 0;
    this.end = this.buffer.writeUInt32LE(bytes, this.end);
  }

  pop() {
    if (!this.end) return;
    this.end -= 4;
    const bytes = this.buffer.readUInt32LE(this.end);
    const small = this.buffer[--this.end] === 1;
    const directory = this.buffer.toString("utf16le", this.end - bytes, this.end);
    this.end -= bytes;
    return { directory, small };
  }

  dispose() {
    this.buffer.buffer.transfer(0);
  }
}
