/**
 * Provisional enclosure reference for the Architectural Interpretation geometry engine.
 * Reads the saved meshes. It does not build the enclosure or read the live lab.
 */
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

export const ENCLOSURE_REFERENCE_CONTRACT = "interpretation-enclosure-reference-v1" as const;
const DIR = path.join(process.cwd(), "data", "interpretation", "enclosure-reference", "v1");

export type EnclosureReferenceMeshName = "exterior" | "primary" | "secondary" | "roof" | "openings";

export type EnclosureReferenceManifest = {
  contract: typeof ENCLOSURE_REFERENCE_CONTRACT;
  version: 1;
  status: "provisional";
  approved: false;
  acceptedModel: false;
  coordinates: { frame: "site"; x: "east"; y: "up"; z: "north"; unit: "foot" };
  meshes: Record<EnclosureReferenceMeshName, { file: string; vertices: number; triangles: number }>;
};

export function enclosureReferenceDir() {
  return DIR;
}

export function readEnclosureReferenceManifest(): EnclosureReferenceManifest {
  const file = path.join(DIR, "manifest.json");
  if (!existsSync(file)) throw new Error("The enclosure reference has not been extracted.");
  const body = JSON.parse(readFileSync(file, "utf8")) as EnclosureReferenceManifest;
  if (body.contract !== ENCLOSURE_REFERENCE_CONTRACT || body.version !== 1) {
    throw new Error("The enclosure reference contract does not match.");
  }
  return body;
}

export function readEnclosureReferenceMesh(name: EnclosureReferenceMeshName) {
  const manifest = readEnclosureReferenceManifest();
  const record = manifest.meshes[name];
  const bytes = readFileSync(path.join(DIR, record.file));
  const vertices = bytes.readUInt32LE(0);
  const indexCount = bytes.readUInt32LE(4);
  const positionBytes = vertices * 12;
  const positions = new Float32Array(vertices * 3);
  const indices = new Uint32Array(indexCount);
  bytes.copy(Buffer.from(positions.buffer), 0, 8, 8 + positionBytes);
  bytes.copy(Buffer.from(indices.buffer), 0, 8 + positionBytes, 8 + positionBytes + indexCount * 4);
  return { positions, indices, vertices, triangles: indexCount / 3 };
}
