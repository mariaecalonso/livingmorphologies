import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { decodeMesh } from "@/lib/interpretation/decode";
import { encodeMesh } from "@/lib/interpretation/mesh-codec";
import type {
  GeometryDecision,
  GeometryInstruction,
  IntentApproval,
  JobRecord,
  OccupancyIndexEntry,
  RevisionRecord,
  ScopeApproval,
  VoidShellStanding,
  ArchitecturalDependency,
  ZoneResolution,
} from "./contracts";
import { PIPELINE_STORE_CONTRACT, PipelineError, stableHash } from "./contracts";

export type PipelineDocument = {
  contract: typeof PIPELINE_STORE_CONTRACT;
  assemblyId: string | null;
  assemblyRevision: string | null;
  voidStanding: VoidShellStanding | null;
  occupancy: OccupancyIndexEntry[];
  intents: IntentApproval[];
  scopes: ScopeApproval[];
  zones: ZoneResolution[];
  dependencies: ArchitecturalDependency[];
  instructions: GeometryInstruction[];
  jobs: JobRecord[];
  revisions: RevisionRecord[];
  /** Accepted and source heads. Endorsement does not write this map. */
  heads: Record<string, string>;
  /** Endorsed experimental geometry. Independent of heads. */
  workingHeads: Record<string, string>;
  decisions: GeometryDecision[];
};

export type PipelineStore = {
  root: string;
  document: PipelineDocument;
};

export function emptyDocument(): PipelineDocument {
  return {
    contract: PIPELINE_STORE_CONTRACT,
    assemblyId: null,
    assemblyRevision: null,
    voidStanding: null,
    occupancy: [],
    intents: [],
    scopes: [],
    zones: [],
    dependencies: [],
    instructions: [],
    jobs: [],
    revisions: [],
    heads: {},
    workingHeads: {},
    decisions: [],
  };
}

function storeFile(root: string) {
  return path.join(root, "store.json");
}

export function pipelineRoot() {
  return process.env.INTERPRETATION_PIPELINE_STORE ?? path.join(process.cwd(), "data", "interpretation", "pipeline");
}

export function loadStore(root: string = pipelineRoot()): PipelineStore {
  const file = storeFile(root);
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as PipelineDocument;
    if (parsed.contract !== PIPELINE_STORE_CONTRACT) throw new PipelineError("store-contract", "The pipeline store is not the current contract.");
    return {
      root,
      document: {
        ...emptyDocument(),
        ...parsed,
        dependencies: parsed.dependencies ?? [],
        workingHeads: parsed.workingHeads ?? {},
        revisions: (parsed.revisions ?? []).map((revision) => ({
          ...revision,
          produces: revision.produces ?? null,
          baseRevisionIds: revision.baseRevisionIds ?? [],
          replacedWorking: revision.replacedWorking ?? [],
        })),
      },
    };
  } catch (error) {
    if (error instanceof PipelineError) throw error;
    return { root, document: emptyDocument() };
  }
}

export function saveStore(store: PipelineStore): PipelineStore {
  mkdirSync(store.root, { recursive: true });
  const file = storeFile(store.root);
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(store.document)}\n`, "utf8");
  rmSync(file, { force: true });
  renameSync(temporary, file);
  return store;
}

export function writeMesh(store: PipelineStore, positions: Float32Array, indices: Uint32Array): string {
  if (positions.length < 9 || indices.length < 3 || indices.length % 3 !== 0) {
    throw new PipelineError("mesh-empty", "A geometry result needs a triangle mesh. An empty result is not stored as success.");
  }
  const encoded = encodeMesh(positions, indices);
  const ref = stableHash(encoded);
  const file = path.join(store.root, "meshes", `${ref}.json`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(encoded)}\n`, "utf8");
  return ref;
}

export function readMesh(store: PipelineStore, meshRef: string | null): { positions: Float32Array; indices: Uint32Array } | null {
  if (!meshRef || meshRef.startsWith("source:")) return null;
  const file = path.join(store.root, "meshes", `${meshRef}.json`);
  if (!existsSync(file)) return null;
  const encoded = JSON.parse(readFileSync(file, "utf8")) as { positions?: string; indices?: string };
  if (!encoded.positions || !encoded.indices) return null;
  return decodeMesh({ positions: encoded.positions, indices: encoded.indices, triangles: 0 });
}
