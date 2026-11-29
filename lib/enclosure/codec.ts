import type { EnclosureSubstrate, ExteriorSurface, PackedSubstrate } from "./substrate";

function encode(view: ArrayBufferView) {
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("base64");
}

function decodeBytes(value: string) {
  const bytes = Buffer.from(value, "base64");
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function decodeF32(value: string) {
  const bytes = decodeBytes(value);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Float32Array(copy.buffer);
}

function decodeI32(value: string) {
  const bytes = decodeBytes(value);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Int32Array(copy.buffer);
}

export function packSubstrate(substrate: EnclosureSubstrate): PackedSubstrate {
  const { surface } = substrate;
  let area = 0;
  for (let face = 0; face < surface.faceCount; face += 1) area += surface.areas[face];
  return {
    contract: substrate.contract,
    provider: substrate.provider,
    provisional: substrate.provisional,
    assemblyId: substrate.assemblyId,
    note: substrate.note,
    cell: substrate.cell,
    faceCount: surface.faceCount,
    areaSqFt: area,
    centers: encode(surface.centers),
    normals: encode(surface.normals),
    areas: encode(surface.areas),
    neighbors: encode(surface.neighbors),
    corners: encode(surface.corners),
    seeds: substrate.seeds.map((seed) => ({ ...seed })),
    openness: encode(substrate.openness),
    span: encode(substrate.span),
  };
}

export function unpackSubstrate(packed: PackedSubstrate): EnclosureSubstrate {
  const surface: ExteriorSurface = {
    faceCount: packed.faceCount,
    centers: decodeF32(packed.centers),
    normals: decodeF32(packed.normals),
    areas: decodeF32(packed.areas),
    neighbors: decodeI32(packed.neighbors),
    corners: decodeF32(packed.corners),
  };
  return {
    contract: packed.contract,
    provider: packed.provider,
    provisional: packed.provisional,
    assemblyId: packed.assemblyId,
    note: packed.note,
    cell: packed.cell,
    surface,
    seeds: packed.seeds,
    openness: decodeOpenness(packed.openness, packed.faceCount),
    span: decodeSpan(packed.span, packed.faceCount),
  };
}

function decodeSpan(value: string | undefined, faceCount: number) {
  if (!value) return new Float32Array(faceCount);
  const field = decodeF32(value);
  if (field.length !== faceCount) return new Float32Array(faceCount);
  return field;
}

function decodeOpenness(value: string | undefined, faceCount: number) {
  if (!value) return new Float32Array(faceCount).fill(0.45);
  const field = decodeF32(value);
  if (field.length !== faceCount) return new Float32Array(faceCount).fill(0.45);
  return field;
}
