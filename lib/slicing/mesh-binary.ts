import type { PreviewModel } from "./types";

const MAGIC = 0x534c4d31;

/** Packed site-foot meshes. Positions stay x east, y up, z north. */
function align(cursor: number) {
  return (cursor + 3) & ~3;
}

/** Packed site-foot meshes. Positions stay x east, y up, z north. */
export function packMeshes(model: PreviewModel) {
  let bytes = 8;
  for (const element of model.elements) {
    const idBytes = Buffer.byteLength(element.id);
    bytes = align(bytes + 2 + idBytes);
    bytes += 4 + element.positions.byteLength;
    bytes = align(bytes + 4);
    bytes += element.indices.byteLength;
  }
  const buffer = Buffer.allocUnsafe(bytes);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, model.elements.length, true);
  let cursor = 8;
  for (const element of model.elements) {
    const id = Buffer.from(element.id);
    view.setUint16(cursor, id.length, true);
    cursor += 2;
    id.copy(buffer, cursor);
    cursor = align(cursor + id.length);
    view.setUint32(cursor, element.positions.length / 3, true);
    cursor += 4;
    Buffer.from(element.positions.buffer, element.positions.byteOffset, element.positions.byteLength).copy(buffer, cursor);
    cursor = align(cursor + element.positions.byteLength);
    view.setUint32(cursor, element.indices.length, true);
    cursor += 4;
    Buffer.from(element.indices.buffer, element.indices.byteOffset, element.indices.byteLength).copy(buffer, cursor);
    cursor += element.indices.byteLength;
  }
  return buffer;
}
