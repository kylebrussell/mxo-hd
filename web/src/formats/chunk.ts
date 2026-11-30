import { Reader, fourcc } from './bin';

/**
 * Monolith "chunk file" container used by .prop (SIMP), .eprf (EPRF), .slod, .cod, .mla (MLIB) ...
 *
 * File header (0x20 bytes): tag, u32 size, u32, u32, u32 0xdabeef02, zero padding. Roots start at 0x20.
 * Older files pad the header to 0x80 with 0xcc and carry no magic; roots then start at 0x80.
 * Chunk: tag, u32 size (payload bytes after this 12-byte header), u32 word.
 *   word & 0x80000000: leaf; payload is data, (word >>> 24) & 0x7f are format flags
 *                      (0x02/0x03 seen on meshes, 0x03 = zlib-compressed SMSH).
 *   otherwise: node; payload is `word` child chunks.
 */
export const CHUNK_MAGIC = 0xdabeef02;

export interface Chunk {
  tag: string;
  /** Offset of the payload in the file. */
  offset: number;
  size: number;
  leaf: boolean;
  flags: number;
  count: number;
  children: Chunk[];
}

export function chunkRoot(bytes: Uint8Array): number {
  if (bytes.length >= 0x20 && new Reader(bytes, 0x10).u32() === CHUNK_MAGIC) return 0x20;
  // Old files: 0x80-byte header (0xcc fill, or leftover tool memory) and the root tag repeated at 0x80.
  if (bytes.length >= 0x8c && bytes[0] === bytes[0x80] && bytes[1] === bytes[0x81] && bytes[2] === bytes[0x82] && bytes[3] === bytes[0x83]) return 0x80;
  if (bytes.length >= 0x8c && bytes[0x20] === 0xcc && bytes[0x7f] === 0xcc) return 0x80;
  return 0x20;
}

/** `maxDepth`: node chunks at that depth keep `children` empty (read them later with readChunks on their payload). */
export function readChunks(bytes: Uint8Array, start: number, end: number, depth = 0, maxDepth = Infinity): Chunk[] {
  if (depth > 32) throw new Error('chunk tree too deep');
  const out: Chunk[] = [];
  let p = start;
  while (p + 12 <= end) {
    const r = new Reader(bytes, p);
    const tag = fourcc(r.bytesAt(4));
    const size = r.u32();
    const word = r.u32();
    const offset = p + 12;
    if (offset + size > end) throw new Error(`chunk ${tag} at 0x${p.toString(16)} overruns its parent`);
    const leaf = (word & 0x80000000) !== 0;
    const c: Chunk = { tag, offset, size, leaf, flags: leaf ? (word >>> 24) & 0x7f : 0, count: leaf ? 0 : word, children: [] };
    if (!leaf && size > 0 && depth + 1 < maxDepth) c.children = readChunks(bytes, offset, offset + size, depth + 1, maxDepth);
    out.push(c);
    p = offset + size;
  }
  return out;
}

export function parseChunkFile(bytes: Uint8Array): Chunk[] {
  return readChunks(bytes, chunkRoot(bytes), bytes.length);
}

export function find(chunks: Chunk[], tag: string): Chunk | undefined {
  return chunks.find((c) => c.tag === tag);
}

export function* walk(chunks: Chunk[]): Generator<Chunk> {
  for (const c of chunks) { yield c; yield* walk(c.children); }
}

export function payload(bytes: Uint8Array, c: Chunk): Uint8Array {
  return bytes.subarray(c.offset, c.offset + c.size);
}
