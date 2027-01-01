/**
 * ZIP files without compression, for browsers that can only hand over single downloads. The
 * archive is a `Blob` made of headers and the stored files themselves, so nothing is copied into
 * memory, whatever the size.
 */

export type ZipEntry = {
  /** Path with `/` separators. */
  path: string;
  file: Blob;
  crc32: number;
  lastModified: number;
};

const MAX_32 = 0xffff_ffff;
const MAX_16 = 0xffff;
/** Names are UTF-8. */
const FLAG_UTF8 = 0x0800;
const encoder = new TextEncoder();

/** Little-endian fields, one after another. */
class Fields {
  private readonly bytes: number[] = [];
  u16(...values: number[]): this {
    for (const v of values) this.bytes.push(v & 0xff, (v >>> 8) & 0xff);
    return this;
  }
  u32(...values: number[]): this {
    for (const v of values) this.u16(v & 0xffff, Math.floor(v / 0x1_0000) & 0xffff);
    return this;
  }
  u64(...values: number[]): this {
    for (const v of values) this.u32(v % 2 ** 32, Math.floor(v / 2 ** 32));
    return this;
  }
  add(more: Uint8Array): this {
    for (const b of more) this.bytes.push(b);
    return this;
  }
  done(): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(this.bytes);
  }
}

/** ZIP stores local time in two-second steps, from 1980 to 2107. */
function dosTime(ms: number): [time: number, date: number] {
  const d = new Date(ms);
  const year = d.getFullYear();
  if (year < 1980) return [0, 0x21];
  if (year > 2107) return [0xbf7d, 0xff9f];
  return [
    (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  ];
}

export function zip(entries: readonly ZipEntry[]): Blob {
  const parts: BlobPart[] = [];
  const directory: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  let directoryBytes = 0;
  for (const { path, file, crc32, lastModified } of entries) {
    const name = encoder.encode(path);
    const [time, date] = dosTime(lastModified);
    const big = file.size >= MAX_32;
    // Sizes and offsets that need more than 32 bits go into an extra field instead.
    const version = big || offset >= MAX_32 ? 45 : 20;
    const size = big ? MAX_32 : file.size;
    const extra = big ? new Fields().u16(1, 16).u64(file.size, file.size).done() : NONE;
    const header = new Fields()
      .u32(0x0403_4b50)
      .u16(version, FLAG_UTF8, 0, time, date)
      .u32(crc32, size, size)
      .u16(name.length, extra.length)
      .add(name)
      .add(extra)
      .done();
    parts.push(header, file);

    const far = offset >= MAX_32;
    const wide = [...(big ? [file.size, file.size] : []), ...(far ? [offset] : [])];
    const wideExtra = wide.length
      ? new Fields()
          .u16(1, wide.length * 8)
          .u64(...wide)
          .done()
      : NONE;
    const record = new Fields()
      .u32(0x0201_4b50)
      .u16(version, version, FLAG_UTF8, 0, time, date)
      .u32(crc32, size, size)
      .u16(name.length, wideExtra.length, 0, 0, 0)
      .u32(0, far ? MAX_32 : offset)
      .add(name)
      .add(wideExtra)
      .done();
    directory.push(record);
    directoryBytes += record.length;
    offset += header.length + file.size;
  }

  const count = entries.length;
  const end = new Fields();
  if (count >= MAX_16 || offset >= MAX_32 || directoryBytes >= MAX_32) {
    end
      .u32(0x0606_4b50)
      .u64(44)
      .u16(45, 45)
      .u32(0, 0)
      .u64(count, count, directoryBytes, offset)
      .u32(0x0706_4b50, 0)
      .u64(offset + directoryBytes)
      .u32(1);
  }
  const shownCount = Math.min(count, MAX_16);
  end
    .u32(0x0605_4b50)
    .u16(0, 0, shownCount, shownCount)
    .u32(Math.min(directoryBytes, MAX_32), Math.min(offset, MAX_32))
    .u16(0);
  return new Blob([...parts, ...directory, end.done()], { type: "application/zip" });
}

const NONE = new Uint8Array(0);
