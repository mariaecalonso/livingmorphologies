import { readFileSync } from "node:fs";
import { decodeSolidifiedMesh } from "../lib/skill3/solidified-mesh";
import { signedMeshVolume } from "../lib/skill4/compact-measures";
import { placeTileMesh } from "../lib/skill4/cluster-void";
import { blurDistanceLattice, buildDistanceLattice, extractDistanceLattice } from "../lib/skill4/film-wrap";
import { loadSkill3HandoffRecord } from "../lib/skill4/skill3-handoff";
import type { TileInstance } from "../lib/skill4/tiles";

function unpack(packed: { positions: string; indices: string } | null) {
  if (!packed?.positions || !packed.indices) return null;
  const positions = Buffer.from(packed.positions, "base64");
  const indices = Buffer.from(packed.indices, "base64");
  return {
    positions: new Float32Array(positions.buffer, positions.byteOffset, positions.byteLength / 4),
    indices: new Uint32Array(indices.buffer, indices.byteOffset, indices.byteLength / 4),
  };
}

function meshesOf(pairId: string, id: string) {
  const pair = JSON.parse(readFileSync(`data/skill4/final-clusters-pairs/${pairId}.json`, "utf8")) as {
    clusters: { id: string; tiles: TileInstance[] }[];
  };
  const cluster = pair.clusters.find((item) => item.id === id);
  if (!cluster) throw new Error(id);
  const stored = JSON.parse(readFileSync(`data/skill4/final-clusters/${pairId}/${id.replaceAll(":", "__")}.json`, "utf8")) as {
    connections: { validatedHybrid: { positions: string; indices: string } | null }[];
  };
  const parents = cluster.tiles.map((tile) => {
    const record = loadSkill3HandoffRecord(tile.archetypeId);
    if (!record) throw new Error(tile.archetypeId);
    return placeTileMesh(tile, decodeSolidifiedMesh(record.geometry));
  });
  const connectors = stored.connections.flatMap((connection) => {
    const mesh = unpack(connection.validatedHybrid);
    return mesh ? [mesh] : [];
  });
  return [...parents, ...connectors];
}

const jobs = [
  ["workspace-workspace", "workspace-workspace:9"],
  ["workspace-lobby", "workspace-lobby:20"],
] as const;
const isos = [-0.3, -0.2, -0.1, -0.05, 0, 0.05, 0.1, 0.2, 0.3];

for (const [pairId, id] of jobs) {
  const lattice = buildDistanceLattice(meshesOf(pairId, id), 0.5, 64);
  if (!lattice) throw new Error(id);
  const shell = extractDistanceLattice(lattice, 0);
  if (!shell) throw new Error(id);
  const target = signedMeshVolume(shell.mesh);
  console.log(id, "target", target.toFixed(1));
  for (const passes of [1, 2]) {
    const blurred = blurDistanceLattice(lattice, passes);
    const row = isos.map((iso) => {
      const wrap = extractDistanceLattice(blurred, iso);
      return wrap ? `${iso}:${signedMeshVolume(wrap.mesh).toFixed(0)}/${wrap.openEdges}` : `${iso}:none`;
    });
    console.log(passes, row.join(" "));
  }
}
