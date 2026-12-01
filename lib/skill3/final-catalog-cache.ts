import selections from "@/data/skill3/final-selection.json";
import { readSolidifiedMesh, readSolidifiedStatus, type SolidifiedStatus } from "@/lib/skill3/solidified-catalogue";

type Selection = {
  archetypeId: string;
  candidateId: number;
  continuationId: string;
  moduleId: string;
};

export type PreparedCatalogMesh = {
  source: "carved-mass-solidified";
  moduleId: string;
  archetypeId: string;
  candidateId: number;
  continuationId: string;
  status: SolidifiedStatus;
  geometry: {
    encoding: string;
    positions: string;
    normals: string;
    indices: string;
    triangles: number;
  };
};

const stored = new Map<string, PreparedCatalogMesh>();
let edition = "";

function key(archetypeId: string, candidateId: number, continuationId: string) {
  return `${archetypeId}:${candidateId}:${continuationId}`;
}

function prepare() {
  for (const entry of selections.selections as Selection[]) {
    const mesh = readSolidifiedMesh(entry.archetypeId, entry.candidateId, entry.continuationId);
    const status = readSolidifiedStatus(entry.archetypeId, entry.candidateId, entry.continuationId);
    if (!mesh || mesh.moduleId !== entry.moduleId || !status) continue;
    if (mesh.geometry.encoding !== "isomesh-base64" || mesh.geometry.triangles < 1) continue;
    stored.set(key(entry.archetypeId, entry.candidateId, entry.continuationId), {
      source: "carved-mass-solidified",
      moduleId: entry.moduleId,
      archetypeId: entry.archetypeId,
      candidateId: entry.candidateId,
      continuationId: entry.continuationId,
      status,
      geometry: mesh.geometry,
    });
  }
}

function ensure() {
  if (edition === "solidified") return;
  stored.clear();
  prepare();
  edition = "solidified";
}

/** Reads the 15 repaired solids selected for the catalog once and keeps them. */
export function finalCatalogMesh(archetypeId: string, candidateId: number, continuationId: string) {
  ensure();
  return stored.get(key(archetypeId, candidateId, continuationId)) ?? null;
}

setTimeout(ensure, 0);
