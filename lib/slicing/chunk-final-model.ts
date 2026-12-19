/**
 * Optional final-model manifest for a chunk slicer source.
 * Absent manifest: the chunk loader keeps the Complete-mesh path.
 * sourceKind stays preview. The final enclosed revision stays null.
 */
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import path from "node:path";
import { INTERPRETATION_STATIC_PREFIX, readTextOrStatic, readTrackedOrStatic, repoRelative } from "@/lib/production-files";
import type { ChunkRecord } from "@/lib/interpretation/lab/types";
import type { Bounds, MorphElement, PreviewModel } from "./types";

export type FinalPieceKind = "mass" | "glass" | "skin";

export type FinalPiece = {
  name: string;
  kind: FinalPieceKind;
  file: string;
};

const KINDS = new Set<FinalPieceKind>(["mass", "glass", "skin"]);

export function chunkFinalManifestPath(chunkId: string) {
  const suffix = chunkId.startsWith("chunk-") ? chunkId.slice("chunk-".length) : chunkId;
  return path.join(process.cwd(), "data", "interpretation", "lab", `chunk-${suffix}-final`, "manifest.json");
}

function insideRepo(file: string) {
  const root = path.resolve(process.cwd());
  const resolved = path.resolve(root, file);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("A final-model piece is outside the project.");
  return resolved;
}

export function manifestHash(file: string) {
  return createHash("sha256").update(readTrackedOrStatic(repoRelative(file), INTERPRETATION_STATIC_PREFIX)).digest("hex");
}

export function finalSourceRevision(chunkId: string, file: string) {
  return `preview:chunk:${chunkId}:final:${manifestHash(file)}`;
}

export function readFinalManifest(file: string): FinalPiece[] {
  const body = JSON.parse(readTextOrStatic(file, INTERPRETATION_STATIC_PREFIX)) as { pieces?: unknown };
  if (!Array.isArray(body.pieces) || body.pieces.length === 0) throw new Error("The final-model manifest needs a pieces list.");
  return body.pieces.map((value) => {
    const piece = value as { name?: unknown; kind?: unknown; file?: unknown };
    if (typeof piece.name !== "string" || !piece.name.trim()) throw new Error("Each final-model piece needs a name.");
    if (typeof piece.kind !== "string" || !KINDS.has(piece.kind as FinalPieceKind)) throw new Error("Each final-model piece kind must be mass, glass, or skin.");
    if (typeof piece.file !== "string" || !piece.file.trim()) throw new Error("Each final-model piece needs a file.");
    return { name: piece.name.trim(), kind: piece.kind as FinalPieceKind, file: piece.file };
  });
}

function readObj(file: string) {
  const text = readTextOrStatic(file, INTERPRETATION_STATIC_PREFIX);
  const positions: number[] = [];
  const indices: number[] = [];
  let start = 0;
  for (let index = 0; index <= text.length; index += 1) {
    if (index !== text.length && text.charCodeAt(index) !== 10) continue;
    let end = index;
    if (end > start && text.charCodeAt(end - 1) === 13) end -= 1;
    const head = text.charCodeAt(start);
    if (head === 118 && text.charCodeAt(start + 1) === 32) {
      const parts = text.slice(start, end).split(" ");
      positions.push(Number(parts[1]), Number(parts[2]), Number(parts[3]));
    } else if (head === 102 && text.charCodeAt(start + 1) === 32) {
      const parts = text.slice(start, end).trim().split(/\s+/);
      const ids: number[] = [];
      for (let part = 1; part < parts.length; part += 1) {
        const token = parts[part];
        const slash = token.indexOf("/");
        const raw = slash >= 0 ? token.slice(0, slash) : token;
        const vertex = Number(raw);
        if (Number.isFinite(vertex) && vertex > 0) ids.push(vertex - 1);
      }
      for (let triangle = 1; triangle + 1 < ids.length; triangle += 1) indices.push(ids[0], ids[triangle], ids[triangle + 1]);
    }
    start = index + 1;
  }
  if (positions.length < 9 || indices.length < 3) throw new Error(`The final-model piece ${file} has no triangles.`);
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function boundsOf(positions: Float32Array): Bounds {
  const bounds: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let index = 0; index < positions.length; index += 3) {
    bounds.minX = Math.min(bounds.minX, positions[index]);
    bounds.maxX = Math.max(bounds.maxX, positions[index]);
    bounds.minY = Math.min(bounds.minY, positions[index + 1]);
    bounds.maxY = Math.max(bounds.maxY, positions[index + 1]);
    bounds.minZ = Math.min(bounds.minZ, positions[index + 2]);
    bounds.maxZ = Math.max(bounds.maxZ, positions[index + 2]);
  }
  return bounds;
}

function elementId(piece: FinalPiece, counts: Map<FinalPieceKind, number>) {
  const count = counts.get(piece.kind) ?? 0;
  counts.set(piece.kind, count + 1);
  return count === 0 ? piece.kind : `${piece.kind}:${piece.name}`;
}

/** Closed solids named by kind. The revision is the manifest file hash. */
export function modelFromFinalManifest(chunk: ChunkRecord, manifestFile: string): PreviewModel {
  const pieces = readFinalManifest(manifestFile);
  const counts = new Map<FinalPieceKind, number>();
  const elements: MorphElement[] = pieces.map((piece) => {
    const resolved = insideRepo(piece.file);
    const mesh = readObj(resolved);
    const id = elementId(piece, counts);
    return {
      id,
      zoneId: chunk.zoneIds[0] ?? chunk.id,
      programLabel: piece.name,
      solidKind: "cluster" as const,
      positions: mesh.positions,
      indices: mesh.indices,
      bounds: boundsOf(mesh.positions),
    };
  });
  const bounds = elements.reduce((total, element) => ({
    minX: Math.min(total.minX, element.bounds.minX),
    maxX: Math.max(total.maxX, element.bounds.maxX),
    minY: Math.min(total.minY, element.bounds.minY),
    maxY: Math.max(total.maxY, element.bounds.maxY),
    minZ: Math.min(total.minZ, element.bounds.minZ),
    maxZ: Math.max(total.maxZ, element.bounds.maxZ),
  }), elements[0].bounds);
  const zones = (chunk.zones ?? []).flatMap((zone) => (
    zone.points.length >= 3 && typeof zone.baseFt === "number" && typeof zone.heightFt === "number"
      ? [{ id: zone.id, points: zone.points, baseFt: zone.baseFt, heightFt: zone.heightFt }]
      : []
  ));
  const relative = path.relative(process.cwd(), manifestFile).replaceAll("\\", "/");
  return {
    sourceKind: "preview",
    assemblyId: chunk.id,
    assemblyUpdatedAt: `final:${manifestHash(manifestFile).slice(0, 12)}`,
    morphologyContract: "interpretation-lab-chunk-final",
    morphologyRef: relative,
    sourceRevision: finalSourceRevision(chunk.id, manifestFile),
    finalEnclosedModelRevisionId: null,
    units: "foot",
    axes: { x: "east", y: "up", z: "north" },
    elements,
    zones,
    rooms: [{ roomId: chunk.id, zoneIds: [...chunk.zoneIds] }],
    bounds,
    anchor: { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2, z: (bounds.minZ + bounds.maxZ) / 2 },
  };
}

export function finalManifestStamp(file: string) {
  try {
    const stat = statSync(file);
    return `final:${stat.mtimeMs}:${stat.size}:${manifestHash(file)}`;
  } catch {
    return `final:production:${manifestHash(file)}`;
  }
}
