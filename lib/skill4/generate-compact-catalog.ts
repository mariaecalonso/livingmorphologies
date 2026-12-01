/**
 * Experimental Compact catalog. Writes only under data/skill4/experiments/compact-catalog.
 * Does not read or write the frozen production catalog files except to measure them.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { IsoMesh } from "../scan/isomesh";
import { adaptModule } from "./adapt";
import { validateClusterAssembly } from "./cluster-hybrids";
import { placeTileMesh } from "./cluster-void";
import { measureAssembly, meshSpan, registrationSpan, signedMeshVolume, type AxisSpan } from "./compact-measures";
import { connectAdaptive } from "./connector-select";
import type { TileConnection } from "./connections";
import {
  FINAL_CLUSTER_PAIRS,
  growDirectCluster,
  structureSignature,
  type FinalClusterPair,
} from "./final-clusters";
import { readGrowth } from "./growth-reading";
import { loadSkill3HandoffRecords } from "./skill3-handoff";
import { resolveTileModule } from "./tiles";

const ROOT = path.join(process.cwd(), "data", "skill4", "experiments", "compact-catalog");
const MESHES = path.join(ROOT, "meshes");
const GOAL = 3;
const ATTEMPT_LIMIT = 28;
const SIZES = [5, 6, 7];

type Stored = {
  id: string;
  pairId: string;
  label: string;
  seed: number;
  tileCount: number;
  names: string[];
  tiles: unknown[];
  assignedBias: "compact";
  realizedPrimary: string;
  realizedSecondary: string[];
  structure: string;
  measures: ReturnType<typeof measureAssembly>;
  filmNote: string;
  validated: boolean;
};

function pack(mesh: IsoMesh | null | undefined) {
  if (!mesh || mesh.triangles < 1) return null;
  const bytes = (view: ArrayBufferView) => Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("base64");
  return {
    triangles: mesh.triangles,
    positions: bytes(mesh.positions),
    normals: bytes(mesh.normals),
    indices: bytes(mesh.indices),
  };
}

function writeJson(file: string, body: unknown) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(body));
}

function mean(values: number[]) {
  if (!values.length) return 0;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 1000) / 1000;
}

function summarizeSpans(rows: { registration: AxisSpan; morphology: AxisSpan | null; wrapRatio: number | null }[]) {
  return {
    count: rows.length,
    registrationBalance: mean(rows.map((row) => row.registration.balance)),
    registrationDispersion: mean(rows.map((row) => row.registration.dispersion)),
    morphologyBalance: mean(rows.flatMap((row) => row.morphology ? [row.morphology.balance] : [])),
    enclosureRatio: mean(rows.flatMap((row) => row.wrapRatio != null ? [row.wrapRatio] : [])),
  };
}

function productionBaseline() {
  const rows: {
    id: string;
    pairId: string;
    tileCount: number;
    registration: AxisSpan;
    film: (AxisSpan & { enclosedVolume: number; enclosureRatio: number }) | null;
  }[] = [];
  for (const pair of FINAL_CLUSTER_PAIRS) {
    const file = path.join(process.cwd(), "data", "skill4", "final-clusters-pairs", `${pair.id}.json`);
    if (!existsSync(file)) continue;
    const body = JSON.parse(readFileSync(file, "utf8")) as {
      clusters: { id: string; tileCount: number; tiles: Parameters<typeof registrationSpan>[0] }[];
    };
    for (const cluster of body.clusters) {
      const registration = registrationSpan(cluster.tiles);
      let film: (AxisSpan & { enclosedVolume: number; enclosureRatio: number }) | null = null;
      const meshFile = path.join(process.cwd(), "data", "skill4", "final-clusters", pair.id, `${cluster.id.replaceAll(":", "__")}.json`);
      if (existsSync(meshFile) && cluster.tileCount >= 4 && cluster.tileCount <= 8) {
        const packed = JSON.parse(readFileSync(meshFile, "utf8")) as { mesh?: { triangles: number; positions: string; indices: string } };
        if (packed.mesh && packed.mesh.triangles > 0) {
          const rawPositions = Buffer.from(packed.mesh.positions, "base64");
          const rawIndices = Buffer.from(packed.mesh.indices, "base64");
          const positions = new Float32Array(rawPositions.buffer, rawPositions.byteOffset, rawPositions.byteLength / 4);
          const indices = new Uint32Array(rawIndices.buffer, rawIndices.byteOffset, rawIndices.byteLength / 4);
          const span = meshSpan({ positions });
          const enclosedVolume = signedMeshVolume({ positions, indices });
          film = {
            ...span,
            enclosedVolume,
            enclosureRatio: span.boxVolume > 0 ? Math.round((enclosedVolume / span.boxVolume) * 1000) / 1000 : 0,
          };
        }
      }
      rows.push({ id: cluster.id, pairId: pair.id, tileCount: cluster.tileCount, registration, film });
    }
  }
  return rows;
}

const loaded = new Map(loadSkill3HandoffRecords().map((record) => [record.archetypeId, adaptModule(record)] as const));
const rejects: Record<string, number> = {};
const note = (reason: string) => {
  rejects[reason] = (rejects[reason] ?? 0) + 1;
};
const saved: Stored[] = [];
const structures = new Set<string>();

for (const pair of FINAL_CLUSTER_PAIRS) {
  let attempt = 0;
  let seated = 0;
  while (seated < GOAL && attempt < ATTEMPT_LIMIT) {
    const size = SIZES[seated] ?? 6;
    const seed = 4000 + attempt * 17 + pair.id.length;
    attempt += 1;
    const grown = growDirectCluster(pair as FinalClusterPair, size, seed, "linear", new Map(), "compact");
    if (!grown || grown.tiles.length < 4 || grown.tiles.length > 8) {
      note(`${pair.id}:grow`);
      continue;
    }
    const structure = structureSignature(grown.tiles, grown.connections);
    if (structures.has(structure)) {
      note(`${pair.id}:diversity`);
      continue;
    }
    let connections = grown.connections.slice();
    let hybrids = true;
    for (const current of connections) {
      try {
        const next = connectAdaptive(current, grown.tiles, loaded, current.separation ?? 29);
        if (!next || (next.validatedHybrid?.triangles ?? 0) < 8) {
          hybrids = false;
          break;
        }
        connections = connections.map((connection) => (connection.id === next.id ? next : connection));
      } catch {
        hybrids = false;
        break;
      }
    }
    if (!hybrids) {
      note(`${pair.id}:hybrid`);
      continue;
    }
    let film: IsoMesh | null = null;
    try {
      film = validateClusterAssembly(grown.tiles, connections, loaded);
    } catch {
      film = null;
    }
    if (!film) {
      note(`${pair.id}:validate`);
      continue;
    }
    const reading = readGrowth(grown.tiles, grown.connections);
    const morphologyMeshes = grown.tiles.flatMap((tile) => {
      const geometry = resolveTileModule(tile.archetypeId, loaded).geometry;
      if (!geometry) return [];
      return [placeTileMesh(tile, geometry)];
    });
    const measures = measureAssembly(grown.tiles, morphologyMeshes, film);
    const id = `compact:${pair.id}:${seated}`;
    const record: Stored = {
      id,
      pairId: pair.id,
      label: `${pair.label} compact ${seated + 1}`,
      seed,
      tileCount: grown.tiles.length,
      names: grown.names,
      tiles: grown.tiles,
      assignedBias: "compact",
      realizedPrimary: reading.primary,
      realizedSecondary: reading.secondary,
      structure,
      measures,
      filmNote: "Shrink Wrap adopted by validateClusterAssembly. Surface reconstruction can close small gaps and drop openings.",
      validated: true,
    };
    writeJson(path.join(MESHES, pair.id, `${id.replaceAll(":", "__")}.json`), {
      id,
      mesh: pack(film),
      connections: connections.map((connection: TileConnection) => ({
        id: connection.id,
        validatedHybrid: pack(connection.validatedHybrid),
      })),
    });
    structures.add(structure);
    saved.push(record);
    seated += 1;
    console.log(`saved ${id} | ${record.tileCount} tiles | ${reading.primary} | balance ${measures.registration.balance}`);
  }
  console.log(`${pair.id} seated ${seated}/${GOAL} in ${attempt} attempts`);
}

const production = productionBaseline();
const compactRows = saved.map((item) => ({
  registration: item.measures.registration,
  morphology: item.measures.morphologyMesh,
  wrapRatio: item.measures.shrinkWrap?.enclosureRatio ?? null,
}));
const productionSized = production.filter((item) => item.tileCount >= 4 && item.tileCount <= 8);
const comparison = {
  definitions: saved[0]?.measures.notes ?? [],
  compact: summarizeSpans(compactRows),
  productionRegistrationAll: {
    count: production.length,
    balance: mean(production.map((item) => item.registration.balance)),
    dispersion: mean(production.map((item) => item.registration.dispersion)),
  },
  productionSize4to8: {
    count: productionSized.length,
    registrationBalance: mean(productionSized.map((item) => item.registration.balance)),
    registrationDispersion: mean(productionSized.map((item) => item.registration.dispersion)),
    enclosureRatio: mean(productionSized.flatMap((item) => item.film ? [item.film.enclosureRatio] : [])),
  },
  byPair: FINAL_CLUSTER_PAIRS.map((pair) => ({
    pair: pair.id,
    compact: summarizeSpans(saved.filter((item) => item.pairId === pair.id).map((item) => ({
      registration: item.measures.registration,
      morphology: item.measures.morphologyMesh,
      wrapRatio: item.measures.shrinkWrap?.enclosureRatio ?? null,
    }))),
    production: summarizeSpans(production.filter((item) => item.pairId === pair.id && item.tileCount >= 4 && item.tileCount <= 8).map((item) => ({
      registration: item.registration,
      morphology: null,
      wrapRatio: item.film?.enclosureRatio ?? null,
    }))),
  })),
};

writeJson(path.join(ROOT, "catalog.json"), {
  contract: "skill4-compact-growth-experiment",
  generatedAt: new Date().toISOString(),
  assignedBias: "compact",
  goalPerCategory: GOAL,
  seated: saved.length,
  attemptedCategories: FINAL_CLUSTER_PAIRS.length,
  rejects,
  clusters: saved,
  comparison,
});
console.log(JSON.stringify({ seated: saved.length, rejects, comparison: { compact: comparison.compact, productionSize4to8: comparison.productionSize4to8 } }, null, 2));
