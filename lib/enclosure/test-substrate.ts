import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ensureEnclosureCacheDir } from "./cache-write";
import { INTERPRETATION_STATIC_PREFIX, readTextOrStatic } from "@/lib/production-files";
import { finalClusterMeshPath, isFinalClusterCategory } from "@/lib/skill4/final-cluster-placement";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { generatePlacementNetworkVoid } from "@/lib/skill5/placement-network-void";
import { poseFinishedMesh, type PlacedCluster } from "@/lib/skill5/placed-cluster";
import type { NetworkBranch } from "@/lib/skill5/pockets";
import { packSubstrate, unpackSubstrate } from "./codec";
import { chooseExteriorCell, extractOutermostSurface, projectSeed } from "./exterior-surface";
import { assignSurfaceSpan } from "./backing";
import { assignProgramOpenness, pairProgramOpenness } from "./program-field";
import { buildInterpretedBuildingSubstrate, interpretedBuildingReady } from "./interpreted-substrate";
import {
  ENCLOSURE_SUBSTRATE_CONTRACT,
  type EnclosureSubstrate,
  type GrowthSeedId,
  type PackedSubstrate,
} from "./substrate";

const ARCHIVE = path.join(process.cwd(), "data", "skill5", "herald-arrival-v1.json");
const CACHE_DIR = path.join(process.cwd(), "data", "skill5", ".enclosure-cache");
const CACHE_FILE = path.join(CACHE_DIR, "test-substrate-v1.json");
const FIELD_FILE = path.join(CACHE_DIR, "program-openness-v1.json");
const SPAN_FILE = path.join(CACHE_DIR, "surface-span-v1.json");
const VOID_MESH_FILE = path.join(CACHE_DIR, "habitable-void-mesh-v1.json");
const LOBBY_GRADE_FT = 5;

const LOBBY_ROLES = [
  { role: "primary-lobby", id: "public-lobby", label: "Public Lobby" },
  { role: "private-lobby", id: "private-lobby", label: "Private Lobby" },
  { role: "north-lobby", id: "experimental-lobby", label: "Experimental Lobby" },
] as const;

/**
 * Resolves the body the enclosure grows on.
 * A complete Current Integrated Architectural Model takes over when that
 * provider can build a substrate. Until then the test body is used.
 */
export function resolveEnclosureSubstrate(log: (message: string) => void = () => undefined): EnclosureSubstrate {
  if (interpretedBuildingReady()) {
    const interpreted = buildInterpretedBuildingSubstrate();
    if (!interpreted) {
      throw new Error("The Current Integrated Architectural Model is complete, but the interpreted-building enclosure substrate is not built yet.");
    }
    return interpreted;
  }
  return loadTestSubstrate(log);
}

/** Placed solids and the cached habitable void, for display only. Does not rebuild either. */
export function loadEnclosureDisplayBodies() {
  const assembly = selectedClusterAssembly();
  if (!assembly) throw new Error("No selected cluster assembly. Save one from Cluster Placement.");
  const solids = assembly.occupancy.flatMap((record) => {
    const solid = loadPlacedSolid(record);
    return solid ? [solid] : [];
  });
  const key = [assembly.assemblyId, assembly.updatedAt, assembly.selectedNetworkId, "habitable-void-mesh-v1"].join("|");
  let voidMesh: { positions: Float32Array; indices: Uint32Array } | null = null;
  if (existsSync(VOID_MESH_FILE)) {
    try {
      const cached = JSON.parse(readFileSync(VOID_MESH_FILE, "utf8")) as { key?: string; positions?: string; indices?: string };
      if (cached.key === key && cached.positions && cached.indices) {
        voidMesh = { positions: unpackF32(cached.positions), indices: unpackU32(cached.indices) };
      }
    } catch {
      voidMesh = null;
    }
  }
  return { solids, voidMesh };
}

export function loadTestSubstrate(log: (message: string) => void = () => undefined) {
  const assembly = selectedClusterAssembly();
  if (!assembly) throw new Error("No selected cluster assembly. Save one from Cluster Placement.");
  const key = cacheKey(assembly.assemblyId, assembly.updatedAt, assembly.selectedNetworkId, assembly.occupancy.length);
  const cached = readCache(key);
  const substrate = cached ?? buildTestSubstrate(log);
  if (!cached) writeCache(key, substrate);
  else log("enclosure substrate cache hit");
  return withProgramField(substrate, key, log);
}

function buildTestSubstrate(log: (message: string) => void): EnclosureSubstrate {
  const started = Date.now();
  const assembly = selectedClusterAssembly();
  if (!assembly) throw new Error("No selected cluster assembly. Save one from Cluster Placement.");
  const solids = assembly.occupancy.flatMap((record) => {
    const solid = loadPlacedSolid(record);
    return solid ? [solid] : [];
  });
  if (solids.length < 2) throw new Error("Fewer than two placed cluster solids are available for the enclosure test.");
  const network = readNetwork(assembly.selectedNetworkId);
  log(`test substrate ${assembly.assemblyId} · ${solids.length} solids · network ${assembly.selectedNetworkId}`);
  const voidMesh = loadOrGenerateVoidMesh(assembly.assemblyId, assembly.updatedAt, assembly.selectedNetworkId, assembly, network.branches, log);
  const spans = boundsOf(solids, voidMesh.positions);
  const cell = chooseExteriorCell(spans.maxX - spans.minX, spans.maxY - spans.minY, spans.maxZ - spans.minZ);
  const extracted = extractOutermostSurface(
    solids.map((solid) => ({ positions: solid.positions, indices: solid.indices })),
    voidMesh,
    cell,
    log,
  );
  const seeds = LOBBY_ROLES.map((lobby) => {
    const node = network.lobbies.find((item) => item.role === lobby.role);
    if (!node) throw new Error(`${lobby.label} is not on network ${assembly.selectedNetworkId}.`);
    return projectSeed(extracted.surface, lobby.id as GrowthSeedId, lobby.label, { x: node.x, y: LOBBY_GRADE_FT, z: node.z });
  });
  log(`seeds ${seeds.map((seed) => `${seed.label} ${seed.distanceFt.toFixed(1)} ft`).join(" · ")}`);
  log(`substrate ready in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  return {
    contract: ENCLOSURE_SUBSTRATE_CONTRACT,
    provider: "test-placed-clusters-and-habitable-void",
    provisional: true,
    assemblyId: assembly.assemblyId,
    note: "Test substrate. Placed cluster solids and the habitable void form one temporary body. Only its outermost exterior is used. An interpreted building replaces this provider later.",
    cell: extracted.diagnostics.cell,
    surface: extracted.surface,
    seeds,
    openness: new Float32Array(extracted.surface.faceCount).fill(0.45),
    span: new Float32Array(extracted.surface.faceCount),
  };
}

function withProgramField(substrate: EnclosureSubstrate, key: string, log: (message: string) => void) {
  const fieldKey = `${key}|program-openness-v1`;
  const spanKey = `${key}|surface-span-v1`;
  const cached = readField(FIELD_FILE, fieldKey, substrate.surface.faceCount);
  const cachedSpan = readField(SPAN_FILE, spanKey, substrate.surface.faceCount);
  if (cached) {
    log("program openness cache hit");
    substrate.openness = cached;
  }
  if (cachedSpan) {
    log("surface span cache hit");
    substrate.span = cachedSpan;
  }
  if (cached && cachedSpan) return substrate;
  const assembly = selectedClusterAssembly();
  if (!assembly) return substrate;
  const started = Date.now();
  const clusters = assembly.occupancy.flatMap((record) => {
    const solid = loadPlacedSolid(record);
    if (!solid) return [];
    return [{ positions: solid.positions, openness: pairProgramOpenness(record.programId) }];
  });
  if (!cached) {
    substrate.openness = assignProgramOpenness(substrate.surface, clusters);
    writeField(FIELD_FILE, fieldKey, substrate.openness);
    log(`program openness ${clusters.length} clusters in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  }
  if (!cachedSpan) {
    const spanStarted = Date.now();
    substrate.span = assignSurfaceSpan(substrate.surface, clusters.map((cluster) => cluster.positions));
    writeField(SPAN_FILE, spanKey, substrate.span);
    log(`surface span in ${((Date.now() - spanStarted) / 1000).toFixed(1)}s`);
  }
  return substrate;
}

function readField(file: string, key: string, faceCount: number) {
  if (!existsSync(file)) return null;
  try {
    const body = JSON.parse(readFileSync(file, "utf8")) as { key?: string; values?: string; openness?: string };
    const encoded = body.values ?? body.openness;
    if (body.key !== key || !encoded) return null;
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.byteLength !== faceCount * 4) return null;
    const copy = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(copy).set(bytes);
    return new Float32Array(copy);
  } catch {
    return null;
  }
}

function writeField(file: string, key: string, field: Float32Array) {
  if (!ensureEnclosureCacheDir(CACHE_DIR)) return;
  try {
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify({
      key,
      values: Buffer.from(field.buffer, field.byteOffset, field.byteLength).toString("base64"),
    }));
    renameSync(tmp, file);
  } catch {
    /* Production keeps the computed field in memory only. */
  }
}

function loadOrGenerateVoidMesh(
  assemblyId: string,
  updatedAt: string,
  networkId: string,
  assembly: NonNullable<ReturnType<typeof selectedClusterAssembly>>,
  branches: NetworkBranch[],
  log: (message: string) => void,
) {
  const key = [assemblyId, updatedAt, networkId, "habitable-void-mesh-v1"].join("|");
  if (existsSync(VOID_MESH_FILE)) {
    try {
      const cached = JSON.parse(readFileSync(VOID_MESH_FILE, "utf8")) as { key?: string; triangles?: number; positions?: string; indices?: string };
      if (cached.key === key && cached.positions && cached.indices) {
        log(`habitable void mesh cache hit · ${cached.triangles ?? 0} triangles`);
        return { positions: unpackF32(cached.positions), indices: unpackU32(cached.indices) };
      }
    } catch {
      // rebuild
    }
  }
  const voidStarted = Date.now();
  const voidReport = generatePlacementNetworkVoid({ assembly, branches });
  log(`habitable void mesh ${voidReport.voidMesh.triangles} triangles in ${((Date.now() - voidStarted) / 1000).toFixed(1)}s`);
  if (ensureEnclosureCacheDir(CACHE_DIR)) {
    try {
      const tmp = `${VOID_MESH_FILE}.tmp`;
      writeFileSync(tmp, JSON.stringify({
        key,
        triangles: voidReport.voidMesh.triangles,
        positions: Buffer.from(voidReport.voidMesh.positions.buffer, voidReport.voidMesh.positions.byteOffset, voidReport.voidMesh.positions.byteLength).toString("base64"),
        indices: Buffer.from(voidReport.voidMesh.indices.buffer, voidReport.voidMesh.indices.byteOffset, voidReport.voidMesh.indices.byteLength).toString("base64"),
      }));
      renameSync(tmp, VOID_MESH_FILE);
    } catch {
      /* Production keeps the computed void in the response only. */
    }
  }
  return voidReport.voidMesh;
}

function cacheKey(assemblyId: string, updatedAt: string, networkId: string, occupancy: number) {
  return [assemblyId, updatedAt, networkId, String(occupancy), "enclosure-test-v1"].join("|");
}

function readCache(key: string): EnclosureSubstrate | null {
  if (!existsSync(CACHE_FILE)) return null;
  try {
    const body = JSON.parse(readFileSync(CACHE_FILE, "utf8")) as { key?: string; payload?: PackedSubstrate };
    if (body.key !== key || !body.payload) return null;
    return unpackSubstrate(body.payload);
  } catch {
    return null;
  }
}

function writeCache(key: string, substrate: EnclosureSubstrate) {
  if (!ensureEnclosureCacheDir(CACHE_DIR)) return;
  try {
    const tmp = `${CACHE_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify({ key, payload: packSubstrate(substrate) }));
    renameSync(tmp, CACHE_FILE);
  } catch {
    /* Production keeps the computed substrate in memory only. */
  }
}

function readNetwork(id: string) {
  const archive = JSON.parse(readFileSync(ARCHIVE, "utf8")) as {
    iterations?: {
      id?: string;
      branches?: { x0: number; z0: number; x1: number; z1: number; conductivity?: number }[];
      nodes?: { id?: string; kind?: string; x?: number; z?: number; architecture?: { role?: string } }[];
    }[];
  };
  const iteration = archive.iterations?.find((item) => item.id === id);
  if (!iteration) throw new Error(`Network ${id} is not in the Site Strategy archive.`);
  const branches: NetworkBranch[] = (iteration.branches ?? []).map((branch) => ({
    x0: branch.x0,
    z0: branch.z0,
    x1: branch.x1,
    z1: branch.z1,
    conductivity: typeof branch.conductivity === "number" ? branch.conductivity : 1,
  }));
  if (branches.length === 0) throw new Error(`Network ${id} has no branches.`);
  const lobbies = (iteration.nodes ?? []).flatMap((node) => {
    if (typeof node.x !== "number" || typeof node.z !== "number") return [];
    if (zoneNodeId(node)?.startsWith("n-zone-")) return [];
    const role = node.architecture?.role;
    if (role !== "primary-lobby" && role !== "private-lobby" && role !== "north-lobby") return [];
    return [{ role, x: node.x, z: node.z }];
  });
  return { branches, lobbies };
}

function zoneNodeId(node: { id?: unknown; x?: number; z?: number }) {
  return typeof node.id === "string" ? node.id : null;
}

function loadPlacedSolid(record: PlacedCluster) {
  const category = isFinalClusterCategory(record.programId)
    ? record.programId
    : isFinalClusterCategory(record.finishedClusterId.split(":")[0] ?? "")
      ? record.finishedClusterId.split(":")[0]
      : null;
  if (!category) return null;
  const file = finalClusterMeshPath(category, record.finishedClusterId);
  let body: { mesh?: { triangles?: number; positions?: string; indices?: string } };
  try {
    body = JSON.parse(existsSync(file) ? readFileSync(file, "utf8") : readTextOrStatic(file, INTERPRETATION_STATIC_PREFIX)) as { mesh?: { triangles?: number; positions?: string; indices?: string } };
  } catch {
    return null;
  }
  const packed = body.mesh;
  if (!packed?.positions || !packed.indices || !(packed.triangles && packed.triangles > 4)) return null;
  return {
    positions: poseFinishedMesh(unpackF32(packed.positions), record.transform),
    indices: unpackU32(packed.indices),
  };
}

function unpackF32(value: string) {
  const bytes = Buffer.from(value, "base64");
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return new Float32Array(copy);
}

function unpackU32(value: string) {
  const bytes = Buffer.from(value, "base64");
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return new Uint32Array(copy);
}

function boundsOf(solids: readonly { positions: Float32Array }[], voidPositions: Float32Array) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const take = (positions: Float32Array) => {
    for (let index = 0; index < positions.length; index += 3) {
      minX = Math.min(minX, positions[index]);
      minY = Math.min(minY, positions[index + 1]);
      minZ = Math.min(minZ, positions[index + 2]);
      maxX = Math.max(maxX, positions[index]);
      maxY = Math.max(maxY, positions[index + 1]);
      maxZ = Math.max(maxZ, positions[index + 2]);
    }
  };
  solids.forEach((solid) => take(solid.positions));
  take(voidPositions);
  return { minX, minY, minZ, maxX, maxY, maxZ };
}
