import { createHash } from "node:crypto";
import { open, readdir } from "node:fs/promises";
import path from "node:path";
import { readAuthoritativeProgram, type AreaPair } from "@/lib/interpretation/program-record";
import type { RoomRequirements } from "@/lib/interpretation/active-program";
import {
  NETWORK_LINE_OFFSET_FT,
  PLACEMENT_VOID_HUG_GAP_FT,
  PLACEMENT_VOID_MORPHOLOGY_REACH_FT,
  PLACEMENT_VOID_SOLID_CLEARANCE_CELLS,
} from "@/lib/skill5/placement-network-void";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import type { ClusterAssemblyRecord } from "@/lib/skill5/placed-cluster";

const CACHE_DIR = path.join(process.cwd(), "data", "skill5", ".void-cache");
const CACHE_MARK = "shell-wall-v39";

export type { AreaPair };

export type CompositionRoom = {
  id: string;
  name: string;
  access: string;
  operations: string;
  contexts: string[];
  criteria: { criterionId: string; value: number; weight: number }[];
  codeArea: AreaPair | null;
  storedArea: AreaPair | null;
  approvedArea: AreaPair | null;
  areasDisagree: boolean;
  requirements: RoomRequirements;
  location: "not-recorded";
};

export type VoidEvidenceStatus = {
  shown: false;
  state: "missing" | "identity-mismatch" | "pose-unverified";
  message: string;
};

export type CompositionBrief = {
  assemblyId: string | null;
  occupancyCount: number;
  zoneCount: number;
  rooms: CompositionRoom[];
  retired: { id: string; name: string; reason: string }[];
  exterior: { id: string; name: string; note: string }[];
  voidEvidence: VoidEvidenceStatus;
};

function cacheKey(assembly: ClusterAssemblyRecord) {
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

async function headerOf(file: string) {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(1200);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

function field(header: string, name: string) {
  const match = header.match(new RegExp(`"${name}"\\s*:\\s*"([^"]+)"`));
  return match?.[1] ?? null;
}

function numberField(header: string, name: string) {
  const match = header.match(new RegExp(`"${name}"\\s*:\\s*(\\d+)`));
  return match ? Number(match[1]) : null;
}

/** Reads an existing placement-void cache. Does not generate a skin. */
export async function readVoidEvidence(assembly: ClusterAssemblyRecord | null): Promise<VoidEvidenceStatus> {
  if (!assembly) {
    return { shown: false, state: "missing", message: "No selected assembly. The void skin is not shown." };
  }
  const expected = cacheKey(assembly);
  let names: string[] = [];
  try {
    names = await readdir(CACHE_DIR);
  } catch {
    names = [];
  }
  const jsonNames = names.filter((name) => name.endsWith(".json"));
  if (jsonNames.length === 0) {
    return {
      shown: false,
      state: "missing",
      message: "No placement-void result is stored. The skin was not generated.",
    };
  }
  const matchName = jsonNames.find((name) => name.startsWith(expected));
  if (!matchName) {
    return {
      shown: false,
      state: "identity-mismatch",
      message: "A stored void result does not match this assembly, network, and cluster count. It is not shown.",
    };
  }
  const header = await headerOf(path.join(CACHE_DIR, matchName));
  const assemblyId = field(header, "assemblyId");
  const networkId = field(header, "selectedNetworkId");
  const solidCount = numberField(header, "solidCount");
  if (assemblyId !== assembly.assemblyId || networkId !== assembly.selectedNetworkId || solidCount !== assembly.occupancy.length) {
    return {
      shown: false,
      state: "identity-mismatch",
      message: "The stored void result header does not match the selected assembly. It is not shown.",
    };
  }
  return {
    shown: false,
    state: "pose-unverified",
    message: "A void cache matches the assembly, network, and cluster count. It does not record poses, so the skin is not shown.",
  };
}

export async function readCompositionBrief(): Promise<CompositionBrief> {
  const assembly = selectedClusterAssembly();
  const program = await readAuthoritativeProgram();
  return {
    assemblyId: assembly?.assemblyId ?? null,
    occupancyCount: assembly?.occupancy.length ?? 0,
    zoneCount: assembly?.zones.length ?? 0,
    rooms: program.rooms.map((room) => ({
      id: room.id,
      name: room.name,
      access: room.access,
      operations: room.operations,
      contexts: room.contexts,
      criteria: room.criteria.map((criterion) => ({
        criterionId: criterion.criterionId,
        value: criterion.value,
        weight: criterion.weight,
      })),
      codeArea: room.codeArea,
      storedArea: room.storedArea,
      approvedArea: room.approvedArea,
      areasDisagree: room.areasDisagree,
      requirements: room.requirements,
      location: room.location,
    })),
    retired: program.retired,
    exterior: program.exterior,
    voidEvidence: await readVoidEvidence(assembly),
  };
}
