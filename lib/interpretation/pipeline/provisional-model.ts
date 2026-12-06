import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { encodeMesh } from "@/lib/interpretation/mesh-codec";
import type { FloorCell } from "@/lib/interpretation/spaces-floor";
import { displayedGroundPlate } from "@/lib/interpretation/spaces-floor-mesh";
import { readSmoothedMorphology, readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { SPACES_DRAFT_CONTRACT } from "@/lib/interpretation/spaces-prototype";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { assemblyRevisionSignature } from "@/lib/skill5/downstream-pipeline";
import type { CapabilityProduces, OccupancyIndexEntry, RevisionRecord } from "./contracts";
import { PipelineError, stableHash } from "./contracts";
import { loadStore, readMesh, type PipelineStore } from "./store";
import { readJunctionFindings } from "@/lib/interpretation/pipeline/enclosure-constraints";
import { readThreeRoomTrialElements } from "@/lib/interpretation/three-room-trial";

export const PROVISIONAL_MODEL_CONTRACT = "interpretation-provisional-model-v1" as const;

/** Stored frame for every mesh in this model. The analysis Z-up swap is not applied. */
export const PROVISIONAL_COORDINATES = {
  frame: "site",
  x: "east",
  y: "up",
  z: "north",
  unit: "foot",
} as const;

export const PROVISIONAL_MATERIALS = [
  "refined-cluster",
  "modified-cluster",
  "architectural-element",
  "glazing",
  "shared-floor",
] as const;

export type ProvisionalMaterial = (typeof PROVISIONAL_MATERIALS)[number];

export type ProvisionalGeometry = {
  positions: string;
  indices: string;
  triangles: number;
};

export type ProvisionalElement = {
  id: string;
  material: ProvisionalMaterial;
  occupancyId: string | null;
  elementKey: string;
  /** Set when this element stands in for a refined solid that was not also emitted. */
  replacesOccupancyId: string | null;
  revisionId: string | null;
  parentRevisionId: string | null;
  standing: string | null;
  execution: string | null;
  instructionId: string | null;
  capabilityId: string | null;
  produces: CapabilityProduces | "refined" | "shared-floor" | null;
  meshRef: string | null;
  stale: boolean;
  zoneId: string | null;
  geometry: ProvisionalGeometry | null;
};

export type ProvisionalModel = {
  contract: typeof PROVISIONAL_MODEL_CONTRACT;
  /** Identity of this provisional assembly. It is not an interpretation revision and it is not written downstream. */
  provisionalRevision: string;
  assemblyId: string;
  assemblyRevision: string | null;
  coordinates: typeof PROVISIONAL_COORDINATES;
  acceptance: "provisional";
  productionModel: {
    name: "Current Integrated Architectural Model";
    fulfilled: false;
    outputGeometryRef: null;
    reason: string;
  };
  workingApplied: boolean;
  /** Refined solids left out because an endorsed mesh now occupies that occupancy. */
  omittedSourceIds: string[];
  /** Unmodified solids whose Proposed Only part could not be read. Raw A07 is not substituted. */
  missingRefined: MissingRefinedPart[];
  /** Set when the zoning-union plate Proposed Only displays could not be read. Cell boxes are not substituted. */
  missingFloor: string | null;
  elements: ProvisionalElement[];
  /** Junction findings shown with the three-room proposal. Empty when that proposal is absent. */
  trialFindings: string[];
};

export type MissingRefinedPart = {
  occupancyId: string;
  reason: string;
};

/** A Proposed Only smoothed part. meshRef names that part, not the raw Skill 4 source. */
export type RefinedSolid = {
  positions: Float32Array;
  indices: Uint32Array;
  meshRef: string;
};

/** The plate `displayedGroundPlate` returns for the stored ground proposal. Not a pipeline mesh file. */
export const PROVISIONAL_FLOOR_MESH_REF = "zoning-union:ground" as const;

export type FloorPlate = {
  positions: string;
  indices: string;
  meshRef: typeof PROVISIONAL_FLOOR_MESH_REF;
};

export type StoredFloor = {
  cellFt: number;
  cells: FloorCell[];
  areaSf: number;
  zoneIds: string[];
};

const FLOOR_FILE = path.join(process.cwd(), "data", "interpretation", "spaces-draft.json");
const PRODUCTION_REASON = "This is the provisional working model. It is not the Current Integrated Architectural Model. Production acceptance stays a separate decision and is unchanged by this document.";

function revisionById(store: PipelineStore, id: string | null | undefined) {
  if (!id) return undefined;
  return store.document.revisions.find((revision) => revision.id === id);
}

function encode(positions: Float32Array, indices: Uint32Array): ProvisionalGeometry {
  return encodeMesh(positions, indices);
}

function elementFromRevision(
  id: string,
  material: ProvisionalMaterial,
  elementKey: string,
  revision: RevisionRecord,
  geometry: ProvisionalGeometry | null,
  replacesOccupancyId: string | null,
  zoneId: string | null,
): ProvisionalElement {
  return {
    id,
    material,
    occupancyId: revision.occupancyIds.length === 1 ? revision.occupancyIds[0] : replacesOccupancyId,
    elementKey,
    replacesOccupancyId,
    revisionId: revision.id,
    parentRevisionId: revision.parentRevisionId,
    standing: revision.standing,
    execution: revision.execution,
    instructionId: revision.instructionId,
    capabilityId: revision.capabilityId,
    produces: revision.produces,
    meshRef: revision.meshRef,
    stale: revision.stale,
    zoneId,
    geometry,
  };
}

function unpackEncoded(positions: string, indices: string) {
  const positionBytes = Buffer.from(positions, "base64");
  const indexBytes = Buffer.from(indices, "base64");
  return {
    positions: new Float32Array(positionBytes.buffer.slice(positionBytes.byteOffset, positionBytes.byteOffset + positionBytes.byteLength)),
    indices: new Uint32Array(indexBytes.buffer.slice(indexBytes.byteOffset, indexBytes.byteOffset + indexBytes.byteLength)),
  };
}

/** The existing smoothed part for one occupancy. Does not generate, rewrite, or fall back to the raw pose. */
export function readRefinedSolid(assemblyId: string, occupancyId: string): RefinedSolid | { missing: string } {
  let document: ReturnType<typeof readSmoothedMorphology>;
  try {
    document = readSmoothedMorphology();
  } catch (caught) {
    const reason = caught instanceof Error ? caught.message : "The refined layer could not be read.";
    return { missing: reason };
  }
  if (!document) return { missing: "The refined layer is not written." };
  if (document.status !== "provisional" || document.assemblyId !== assemblyId) {
    return { missing: `The refined layer is ${document.status} for ${document.assemblyId}, not the provisional copy for ${assemblyId}.` };
  }
  if (!document.parts.some((part) => part.id === occupancyId)) {
    return { missing: `${occupancyId} is not in the refined layer.` };
  }
  try {
    const part = readSmoothedPart(occupancyId);
    const mesh = unpackEncoded(part.positions, part.indices);
    if (mesh.positions.length < 9 || mesh.indices.length < 3) return { missing: `The refined copy for ${occupancyId} has no triangles.` };
    return { ...mesh, meshRef: `refined:${occupancyId}` };
  } catch (caught) {
    const reason = caught instanceof Error ? caught.message : `The refined copy for ${occupancyId} could not be read.`;
    return { missing: reason };
  }
}

function endorsedMesh(store: PipelineStore, elementKey: string) {
  const revision = revisionById(store, store.document.workingHeads[elementKey]);
  if (!revision || revision.stale || revision.standing !== "endorsed") return null;
  const mesh = readMesh(store, revision.meshRef);
  if (!mesh) return null;
  return { revision, mesh };
}

/** Read the stored shared floor. Does not derive, rewrite, or resize it. */
export function readStoredSharedFloor(): StoredFloor | null {
  if (!existsSync(FLOOR_FILE)) return null;
  const parsed = JSON.parse(readFileSync(FLOOR_FILE, "utf8")) as {
    contract?: string;
    status?: string;
    cellFt?: number;
    selectedId?: string;
    zoneIds?: string[];
    proposals?: { id?: string; areaSf?: number; cells?: FloorCell[] }[];
  };
  if (parsed.contract !== SPACES_DRAFT_CONTRACT || parsed.status !== "provisional" || typeof parsed.cellFt !== "number") return null;
  const proposal = parsed.proposals?.find((item) => item.id === parsed.selectedId) ?? parsed.proposals?.[0];
  if (!proposal?.cells?.length) return null;
  return {
    cellFt: parsed.cellFt,
    cells: proposal.cells,
    areaSf: typeof proposal.areaSf === "number" ? proposal.areaSf : proposal.cells.length * parsed.cellFt * parsed.cellFt,
    zoneIds: parsed.zoneIds ?? [],
  };
}

export function assembleProvisionalModel(input: {
  assemblyId: string;
  assemblyRevision: string | null;
  occupancy: readonly OccupancyIndexEntry[];
  store: PipelineStore;
  readSource: (occupancyId: string) => RefinedSolid | { missing: string };
  floorPlate: FloorPlate | null;
  missingFloor: string | null;
  workingApplied: boolean;
}): ProvisionalModel {
  const elements: ProvisionalElement[] = [];
  const omittedSourceIds: string[] = [];
  const missingRefined: MissingRefinedPart[] = [];
  const zoneByOccupancy = new Map(input.occupancy.map((entry) => [entry.occupancyId, entry.zoneId]));

  for (const entry of [...input.occupancy].sort((left, right) => left.occupancyId.localeCompare(right.occupancyId))) {
    const elementKey = `occupancy:${entry.occupancyId}`;
    const id = `solid:${entry.occupancyId}`;
    const endorsed = input.workingApplied ? endorsedMesh(input.store, elementKey) : null;
    if (endorsed) {
      omittedSourceIds.push(entry.occupancyId);
      elements.push(elementFromRevision(
        id,
        "modified-cluster",
        elementKey,
        endorsed.revision,
        encode(endorsed.mesh.positions, endorsed.mesh.indices),
        entry.occupancyId,
        entry.zoneId,
      ));
      continue;
    }
    const sourceId = input.store.document.heads[elementKey];
    const source = sourceId ? revisionById(input.store, sourceId) : undefined;
    const refined = input.readSource(entry.occupancyId);
    let meshRef: string | null = null;
    let geometry: ProvisionalGeometry | null = null;
    if ("missing" in refined) {
      if (refined.missing) missingRefined.push({ occupancyId: entry.occupancyId, reason: refined.missing });
    } else {
      meshRef = refined.meshRef;
      geometry = encode(refined.positions, refined.indices);
    }
    elements.push({
      id,
      material: "refined-cluster",
      occupancyId: entry.occupancyId,
      elementKey,
      replacesOccupancyId: null,
      revisionId: null,
      parentRevisionId: source?.execution === "source" ? source.id : null,
      standing: "original",
      execution: "refined",
      instructionId: null,
      capabilityId: null,
      produces: "refined",
      meshRef,
      stale: false,
      zoneId: entry.zoneId,
      geometry,
    });
  }

  if (input.workingApplied) {
    const generated = Object.entries(input.store.document.workingHeads)
      .filter(([elementKey]) => !elementKey.startsWith("occupancy:") && !elementKey.startsWith("constraint:"))
      .sort(([left], [right]) => left.localeCompare(right));
    for (const [elementKey] of generated) {
      const endorsed = endorsedMesh(input.store, elementKey);
      if (!endorsed) continue;
      const material = elementKey.startsWith("glazing:") || endorsed.revision.produces === "glazing"
        ? "glazing"
        : "architectural-element";
      const occupancyId = endorsed.revision.occupancyIds.length === 1 ? endorsed.revision.occupancyIds[0] : null;
      elements.push(elementFromRevision(
        elementKey,
        material,
        elementKey,
        endorsed.revision,
        encode(endorsed.mesh.positions, endorsed.mesh.indices),
        null,
        occupancyId ? zoneByOccupancy.get(occupancyId) ?? null : null,
      ));
    }
  }

  const floorPlate = input.floorPlate;
  elements.push({
    id: "shared-floor",
    material: "shared-floor",
    occupancyId: null,
    elementKey: "shared-floor",
    replacesOccupancyId: null,
    revisionId: null,
    parentRevisionId: null,
    standing: "provisional",
    execution: null,
    instructionId: null,
    capabilityId: null,
    produces: "shared-floor",
    meshRef: floorPlate?.meshRef ?? null,
    stale: false,
    zoneId: null,
    geometry: floorPlate ? {
      positions: floorPlate.positions,
      indices: floorPlate.indices,
      triangles: Buffer.from(floorPlate.indices, "base64").byteLength / 12,
    } : null,
  });

  const provisionalRevision = stableHash({
    assemblyId: input.assemblyId,
    assemblyRevision: input.assemblyRevision,
    elements: elements.map((element) => ({
      id: element.id,
      material: element.material,
      revisionId: element.revisionId,
      meshRef: element.meshRef,
    })),
  });

  return {
    contract: PROVISIONAL_MODEL_CONTRACT,
    provisionalRevision,
    assemblyId: input.assemblyId,
    assemblyRevision: input.assemblyRevision,
    coordinates: PROVISIONAL_COORDINATES,
    acceptance: "provisional",
    productionModel: {
      name: "Current Integrated Architectural Model",
      fulfilled: false,
      outputGeometryRef: null,
      reason: PRODUCTION_REASON,
    },
    workingApplied: input.workingApplied,
    omittedSourceIds,
    missingRefined,
    missingFloor: input.missingFloor,
    elements,
    trialFindings: [],
  };
}

/** The zoning-union plate Proposed Only displays. Reads the stored draft and does not rewrite it. */
export async function readDisplayedFloorPlate(): Promise<FloorPlate | { missing: string }> {
  if (!existsSync(FLOOR_FILE)) return { missing: "The stored shared floor is not present." };
  const parsed = JSON.parse(readFileSync(FLOOR_FILE, "utf8")) as {
    contract?: string;
    status?: string;
    cellFt?: number;
    zoneIds?: string[];
    proposals?: { id?: string; status?: string; offsetFt?: number; cells?: FloorCell[] }[];
  };
  if (parsed.contract !== SPACES_DRAFT_CONTRACT || parsed.status !== "provisional" || typeof parsed.cellFt !== "number") {
    return { missing: "The stored shared floor is not the provisional spaces draft." };
  }
  const ground = parsed.proposals?.find((item) => item.id === "ground" && item.status !== "rejected");
  if (!ground?.cells?.length) return { missing: "The ground proposal is not in the stored shared floor." };
  if (ground.offsetFt) return { missing: `The ground proposal is raised ${ground.offsetFt} ft. The provisional model keeps the unshifted zoning-union plate.` };
  try {
    const plate = await displayedGroundPlate({
      cellFt: parsed.cellFt,
      zoneIds: parsed.zoneIds ?? [],
      proposals: parsed.proposals ?? [],
    });
    if (!plate) return { missing: "The zoning-union plate for the ground proposal is not available." };
    return { positions: plate.positions, indices: plate.indices, meshRef: PROVISIONAL_FLOOR_MESH_REF };
  } catch (caught) {
    const reason = caught instanceof Error ? caught.message : "The zoning-union plate could not be read.";
    return { missing: reason };
  }
}

/** The live provisional model. Reads the Proposed Only parts, the pipeline store, and the displayed floor plate. Writes none of them. */
export async function readProvisionalModel(): Promise<ProvisionalModel> {
  const assembly = selectedClusterAssembly();
  if (!assembly) throw new PipelineError("no-assembly", "Architectural Interpretation has no Selected Assembly for Development.");
  const assemblyRevision = assemblyRevisionSignature(assembly);
  const store = loadStore();
  const workingApplied = store.document.assemblyId === assembly.assemblyId && store.document.assemblyRevision === assemblyRevision;
  const plate = await readDisplayedFloorPlate();
  const floorPlate = "missing" in plate ? null : plate;
  const missingFloor = "missing" in plate ? plate.missing : null;
  const model = assembleProvisionalModel({
    assemblyId: assembly.assemblyId,
    assemblyRevision,
    occupancy: assembly.occupancy.map((record) => ({
      occupancyId: record.occupancyId,
      zoneId: record.zoneId,
      programId: record.programId,
      finishedClusterId: record.finishedClusterId,
    })),
    store,
    readSource: (occupancyId) => readRefinedSolid(assembly.assemblyId, occupancyId),
    floorPlate,
    missingFloor,
    workingApplied,
  });
  const trial = readThreeRoomTrialElements();
  if (trial.length === 0) return model;
  const elements = [...model.elements, ...trial];
  return {
    ...model,
    trialFindings: readJunctionFindings(),
    elements,
    provisionalRevision: stableHash({
      assemblyId: model.assemblyId,
      assemblyRevision: model.assemblyRevision,
      elements: elements.map((element) => ({
        id: element.id,
        material: element.material,
        revisionId: element.revisionId,
        meshRef: element.meshRef,
      })),
    }),
  };
}
