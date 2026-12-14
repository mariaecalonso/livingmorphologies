export type PackedPart = {
  id: string;
  positions: Float32Array;
  indices: Uint32Array;
};

const MAGIC = 0x534c4d31;

function align(cursor: number) {
  return (cursor + 3) & ~3;
}

/** Same layout as the slicing mesh pack: id, positions, indices. */
export function packParts(parts: readonly PackedPart[]) {
  let bytes = 8;
  for (const part of parts) {
    const idBytes = Buffer.byteLength(part.id);
    bytes = align(bytes + 2 + idBytes);
    bytes += 4 + part.positions.byteLength;
    bytes = align(bytes + 4);
    bytes += part.indices.byteLength;
  }
  const buffer = Buffer.allocUnsafe(bytes);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, parts.length, true);
  let cursor = 8;
  for (const part of parts) {
    const id = Buffer.from(part.id);
    view.setUint16(cursor, id.length, true);
    cursor += 2;
    id.copy(buffer, cursor);
    cursor = align(cursor + id.length);
    view.setUint32(cursor, part.positions.length / 3, true);
    cursor += 4;
    Buffer.from(part.positions.buffer, part.positions.byteOffset, part.positions.byteLength).copy(buffer, cursor);
    cursor = align(cursor + part.positions.byteLength);
    view.setUint32(cursor, part.indices.length, true);
    cursor += 4;
    Buffer.from(part.indices.buffer, part.indices.byteOffset, part.indices.byteLength).copy(buffer, cursor);
    cursor += part.indices.byteLength;
  }
  return buffer;
}
