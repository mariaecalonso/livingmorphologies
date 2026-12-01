import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { diagnoseTopology } from "../lib/skill4/boolean-conditioning";
import { signedMeshVolume } from "../lib/skill4/compact-measures";
import { blurDistanceLattice, buildDistanceLattice, dropDetachedSpecks, extractDistanceLattice, extractVolumeMatched } from "../lib/skill4/film-wrap";
import type { IsoMesh } from "../lib/scan/isomesh";
import { assembly, selfIntersections } from "./verify-shrink-wrap";

type Catalog = { clusters: { id: string; pairId: string }[] };
type Stored = { id: string; mesh: { triangles: number; positions: string; normals: string; indices: string }; connections: unknown };

const catalogPath = "data/skill4/final-clusters-catalog.json";
const logPath = "data/skill4/experiments/distance-field/batch-log.jsonl";
const catalogHash = () => createHash("sha256").update(readFileSync(catalogPath)).digest("hex").slice(0, 16);

function pack(mesh: IsoMesh) {
  const bytes = (view: ArrayBufferView) => Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("base64");
  return { triangles: mesh.triangles, positions: bytes(mesh.positions), normals: bytes(mesh.normals), indices: bytes(mesh.indices) };
}

function orientedConflicts(mesh: IsoMesh) {
  const directed = new Map<string, number>();
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const ids = [mesh.indices[triangle], mesh.indices[triangle + 1], mesh.indices[triangle + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const key = `${ids[edge]}:${ids[(edge + 1) % 3]}`;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  let conflicts = 0;
  const seen = new Set<string>();
  directed.forEach((_uses, key) => {
    const [left, right] = key.split(":");
    const pair = Number(left) < Number(right) ? `${left}:${right}` : `${right}:${left}`;
    if (seen.has(pair)) return;
    seen.add(pair);
    const forward = directed.get(`${left}:${right}`) ?? 0;
    const back = directed.get(`${right}:${left}`) ?? 0;
    if (forward !== 1 || back !== 1) conflicts += 1;
  });
  return conflicts;
}

const before = catalogHash();
const catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as Catalog;
const done = new Set<string>();
if (existsSync(logPath)) {
  for (const line of readFileSync(logPath, "utf8").split(/\r?\n/)) {
    if (!line) continue;
    const row = JSON.parse(line) as { id: string; status: string };
    if (row.status === "ready") done.add(row.id);
  }
}
mkdirSync("data/skill4/shrink-wrap-previous", { recursive: true });
mkdirSync(dirname(logPath), { recursive: true });
console.log(JSON.stringify({ catalogHash: before, clusters: catalog.clusters.length, alreadyReady: done.size }));

for (const cluster of catalog.clusters) {
  if (done.has(cluster.id)) continue;
  const started = Date.now();
  const file = `data/skill4/final-clusters/${cluster.pairId}/${cluster.id.replaceAll(":", "__")}.json`;
  const backup = `data/skill4/shrink-wrap-previous/${cluster.pairId}/${cluster.id.replaceAll(":", "__")}.json`;
  try {
    const meshes = assembly(cluster.pairId, cluster.id);
    const lattice = buildDistanceLattice(meshes, 0.5, 64);
    const shell = lattice ? extractDistanceLattice(lattice, 0) : null;
    const blurred = lattice ? blurDistanceLattice(lattice, 1) : null;
    const matched = shell && blurred ? extractVolumeMatched(blurred, signedMeshVolume(shell.mesh)) : null;
    if (!shell || !matched) {
      appendFileSync(logPath, `${JSON.stringify({ id: cluster.id, status: "failed", reason: "no surface" })}\n`);
      console.log(JSON.stringify({ id: cluster.id, status: "failed", reason: "no surface" }));
      continue;
    }
    const cleaned = dropDetachedSpecks(matched.mesh);
    const topology = diagnoseTopology(cleaned.mesh);
    const volume = signedMeshVolume(cleaned.mesh);
    const target = signedMeshVolume(shell.mesh);
    const piercings = selfIntersections(cleaned.mesh).count;
    const conflicts = orientedConflicts(cleaned.mesh);
    const reasons: string[] = [];
    if (topology.boundaryEdgeCount !== 0) reasons.push(`${topology.boundaryEdgeCount} open edges`);
    if (topology.nonManifoldEdgeCount !== 0) reasons.push(`${topology.nonManifoldEdgeCount} non-manifold edges`);
    if (topology.duplicateTriangleCount !== 0) reasons.push(`${topology.duplicateTriangleCount} duplicate triangles`);
    if (conflicts !== 0) reasons.push(`${conflicts} orientation conflicts`);
    if (piercings !== 0) reasons.push(`${piercings} self-intersections`);
    if (!(target > 0) || Math.abs(volume - target) / target > 0.03) reasons.push(`volume ${volume} vs shell ${target}`);
    const row = {
      id: cluster.id,
      status: reasons.length ? "failed" : "ready",
      seconds: Number(((Date.now() - started) / 1000).toFixed(1)),
      iso: Number(matched.iso.toFixed(4)),
      shellVolume: target,
      volume,
      volumeRatio: target > 0 ? Number((volume / target).toFixed(4)) : null,
      triangles: cleaned.mesh.triangles,
      components: topology.componentCount,
      droppedComponents: cleaned.droppedComponents,
      openEdges: topology.boundaryEdgeCount,
      nonManifoldEdges: topology.nonManifoldEdgeCount,
      selfIntersections: piercings,
      reasons,
    };
    if (reasons.length) {
      appendFileSync(logPath, `${JSON.stringify(row)}\n`);
      console.log(JSON.stringify(row));
      continue;
    }
    mkdirSync(dirname(backup), { recursive: true });
    if (!existsSync(backup)) copyFileSync(file, backup);
    const stored = JSON.parse(readFileSync(file, "utf8")) as Stored;
    stored.mesh = pack(cleaned.mesh);
    writeFileSync(file, JSON.stringify(stored));
    appendFileSync(logPath, `${JSON.stringify(row)}\n`);
    console.log(JSON.stringify(row));
  } catch (error) {
    const row = { id: cluster.id, status: "failed", reason: error instanceof Error ? error.message : String(error) };
    appendFileSync(logPath, `${JSON.stringify(row)}\n`);
    console.log(JSON.stringify(row));
  }
}

const after = catalogHash();
console.log(JSON.stringify({ catalogHashBefore: before, catalogHashAfter: after, catalogUnchanged: before === after }));
