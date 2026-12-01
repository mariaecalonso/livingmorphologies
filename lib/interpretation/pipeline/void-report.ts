import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { readVoidEvidence } from "@/lib/interpretation/composition-source";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import {
  NETWORK_LINE_OFFSET_FT,
  PLACEMENT_VOID_HUG_GAP_FT,
  PLACEMENT_VOID_MORPHOLOGY_REACH_FT,
  PLACEMENT_VOID_SOLID_CLEARANCE_CELLS,
} from "@/lib/skill5/placement-network-void";

const CACHE_DIR = path.join(process.cwd(), "data", "skill5", ".void-cache");
const CACHE_MARK = "shell-wall-v39";

export const VOID_VERIFICATION_CONTRACT = "interpretation-void-verification-v1" as const;

export type VoidRequirement = {
  id: string;
  present: boolean;
  detail: string;
};

export type VoidVerification = {
  contract: typeof VOID_VERIFICATION_CONTRACT;
  standing: "verified" | "missing" | "identity-mismatch" | "pose-unverified";
  message: string;
  cacheFile: string | null;
  headerFields: string[];
  requirements: VoidRequirement[];
  observed: { minSolidGapFt: number | null; statedMinimumGapFt: number | null } | null;
};

function cacheKey(assembly: { assemblyId: string; selectedNetworkId: string; occupancy: readonly unknown[] }) {
  return createHash("sha1")
    .update(
      [
        assembly.assemblyId,
        assembly.selectedNetworkId,
        String(assembly.occupancy.length),
        String(NETWORK_LINE_OFFSET_FT),
        String(PLACEMENT_VOID_MORPHOLOGY_REACH_FT),
        String(PLACEMENT_VOID_HUG_GAP_FT),
        String(PLACEMENT_VOID_SOLID_CLEARANCE_CELLS),
        CACHE_MARK,
      ].join("|"),
    )
    .digest("hex");
}

async function headerText(file: string) {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(1800);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

function headerFields(header: string) {
  const meshAt = header.indexOf("\"voidMesh\"");
  const slice = meshAt > 0 ? header.slice(0, meshAt) : header;
  return [...new Set([...slice.matchAll(/"([A-Za-z0-9]+)"\s*:/g)].map((match) => match[1]))];
}

function numberIn(header: string, name: string) {
  const match = header.match(new RegExp(`"${name}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`));
  return match ? Number(match[1]) : null;
}

/** Read-only. Does not generate a shell and does not write the cache. */
export async function readVoidVerification(): Promise<VoidVerification> {
  const assembly = selectedClusterAssembly();
  const evidence = await readVoidEvidence(assembly);
  const requirements: VoidRequirement[] = [
    {
      id: "pose-manifest",
      present: false,
      detail: "Each placed solid needs occupancyId, zoneId, programId, finishedClusterId, and its site pose (x, y, z, rotationY, and rotationX, rotationZ, mirror when set), equal to the selected assembly.",
    },
    {
      id: "pose-in-cache-key",
      present: false,
      detail: "The cache key is assembly id, network id, occupancy count, and the generation constants. A pose change that keeps the same count reuses the file.",
    },
    {
      id: "pose-on-header",
      present: false,
      detail: "The stored header has no occupancy ids, finished-cluster ids, or transforms.",
    },
    {
      id: "reader-can-verify",
      present: false,
      detail: "readVoidEvidence has no verified result. A matching count returns pose-unverified and shown false.",
    },
  ];
  if (!assembly) {
    return {
      contract: VOID_VERIFICATION_CONTRACT,
      standing: evidence.state,
      message: evidence.message,
      cacheFile: null,
      headerFields: [],
      requirements,
      observed: null,
    };
  }
  let names: string[] = [];
  try {
    names = (await readdir(CACHE_DIR)).filter((name) => name.endsWith(".json"));
  } catch {
    names = [];
  }
  const expected = `${cacheKey(assembly)}.json`;
  const match = names.find((name) => name === expected) ?? null;
  if (!match) {
    return {
      contract: VOID_VERIFICATION_CONTRACT,
      standing: evidence.state,
      message: evidence.message,
      cacheFile: null,
      headerFields: [],
      requirements,
      observed: null,
    };
  }
  const file = path.join(CACHE_DIR, match);
  const header = await headerText(file);
  const fields = headerFields(header);
  const poseOnHeader = fields.some((field) => field === "poses" || field === "transforms" || field === "occupancyIds");
  requirements[2] = { ...requirements[2], present: poseOnHeader };
  await stat(file);
  return {
    contract: VOID_VERIFICATION_CONTRACT,
    standing: evidence.state,
    message: evidence.message,
    cacheFile: match,
    headerFields: fields,
    requirements,
    observed: {
      minSolidGapFt: numberIn(header, "minSolidGapFt"),
      statedMinimumGapFt: numberIn(header, "minimumGap"),
    },
  };
}

export type StoredVoidMesh = {
  source: "skill5-placement-network-void-v1";
  cacheFile: string | null;
  minimumGapFt: number | null;
  minSolidGapFt: number | null;
  mesh: { positions: Float32Array; indices: Uint32Array } | null;
  message: string;
};

let storedVoid: StoredVoidMesh | null = null;

function unpack(value: string, kind: "float" | "index") {
  const binary = Buffer.from(value, "base64");
  const copy = binary.buffer.slice(binary.byteOffset, binary.byteOffset + binary.byteLength);
  return kind === "float" ? new Float32Array(copy) : new Uint32Array(copy);
}

/** Reads the stored void mesh. Does not generate a shell and does not write the cache. */
export function readStoredVoidMesh(): StoredVoidMesh {
  if (storedVoid) return storedVoid;
  const assembly = selectedClusterAssembly();
  if (!assembly) {
    storedVoid = {
      source: "skill5-placement-network-void-v1",
      cacheFile: null,
      minimumGapFt: null,
      minSolidGapFt: null,
      mesh: null,
      message: "No selected assembly. The stored void mesh was not read.",
    };
    return storedVoid;
  }
  const file = path.join(CACHE_DIR, `${cacheKey(assembly)}.json`);
  if (!existsSync(file)) {
    storedVoid = {
      source: "skill5-placement-network-void-v1",
      cacheFile: null,
      minimumGapFt: null,
      minSolidGapFt: null,
      mesh: null,
      message: "No stored void mesh matches this assembly.",
    };
    return storedVoid;
  }
  const body = JSON.parse(readFileSync(file, "utf8")) as {
    contract?: string;
    assemblyId?: string;
    selectedNetworkId?: string;
    solidCount?: number;
    minimumGap?: number;
    minSolidGapFt?: number;
    voidMesh?: { positions?: string; indices?: string };
  };
  const packed = body.voidMesh;
  const mesh = packed?.positions && packed.indices
    ? { positions: unpack(packed.positions, "float") as Float32Array, indices: unpack(packed.indices, "index") as Uint32Array }
    : null;
  const identity = body.contract === "skill5-placement-network-void-v1"
    && body.assemblyId === assembly.assemblyId
    && body.selectedNetworkId === assembly.selectedNetworkId
    && body.solidCount === assembly.occupancy.length;
  storedVoid = {
    source: "skill5-placement-network-void-v1",
    cacheFile: path.basename(file),
    minimumGapFt: typeof body.minimumGap === "number" ? body.minimumGap : null,
    minSolidGapFt: typeof body.minSolidGapFt === "number" ? body.minSolidGapFt : null,
    mesh: identity ? mesh : null,
    message: identity && mesh
      ? "Stored void mesh from the placement-void cache. The shell standing is separate and stays unverified until a pose manifest matches."
      : "The stored void file does not match this assembly. Its mesh was not attached.",
  };
  return storedVoid;
}
