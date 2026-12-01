import { TYPOLOGIES, groupsForArchetype } from "../catalog";
import type { IsoMesh } from "../scan/isomesh";
import { sliceSpacing } from "../scan/isomesh";
import type { CriterionGroup, GroupId, TypologyId } from "../types";
import {
  COORDINATE_CONVENTION,
  FACE_IDS,
  SKILL4_MODULE_CONTRACT,
  faceFrames,
  registrationEnvelope,
  type FaceFrame,
  type FaceId,
  type Skill4ModuleRecord,
  type Vec3,
} from "./contract";

export type ModuleIdentity = {
  archetypeId: string;
  name: string;
  typologyId: TypologyId;
  typologyLabel: string;
  descriptors: Record<GroupId, string>;
  criteria: CriterionGroup[];
};

export type ReadyModule = {
  status: "ready";
  moduleId: string;
  revision: number;
  source: Skill4ModuleRecord["source"];
  provisional: boolean;
  selectedFinal: boolean;
  provenance: Skill4ModuleRecord["provenance"];
  identity: ModuleIdentity;
  geometry: IsoMesh;
  registration: Skill4ModuleRecord["registration"];
  faces: Record<FaceId, FaceFrame>;
  coordinates: typeof COORDINATE_CONVENTION;
  pitch: number;
  geometryExceedsEnvelope: boolean;
};

export type UnavailableModule = {
  status: "unavailable";
  moduleId: string;
  revision: number;
  archetypeId: string;
  source: Skill4ModuleRecord["source"];
  provisional: boolean;
  selectedFinal: boolean;
  reason: string;
  substituted: false;
  identity: ModuleIdentity | null;
  geometry: null;
};

export type ModuleHandoff = ReadyModule | UnavailableModule;

export function catalogIdentity(archetypeId: string): ModuleIdentity | null {
  for (const typology of TYPOLOGIES) {
    const archetype = typology.archetypes.find((item) => item.id === archetypeId);
    if (!archetype) continue;
    return {
      archetypeId: archetype.id,
      name: archetype.name,
      typologyId: typology.id,
      typologyLabel: typology.label,
      descriptors: archetype.descriptors,
      criteria: groupsForArchetype(typology.id, archetype, archetype.ratings),
    };
  }
  return null;
}

function bytesFromBase64(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function float32From(bytes: Uint8Array) {
  if (bytes.byteLength % 4 !== 0) throw new Error("float buffer is not a multiple of 4 bytes");
  const copy = new Float32Array(bytes.byteLength / 4);
  new Uint8Array(copy.buffer).set(bytes);
  return copy;
}

function uint32From(bytes: Uint8Array) {
  if (bytes.byteLength % 4 !== 0) throw new Error("index buffer is not a multiple of 4 bytes");
  const copy = new Uint32Array(bytes.byteLength / 4);
  new Uint8Array(copy.buffer).set(bytes);
  return copy;
}

function readKeyedNumber(value: ArrayLike<number> | Record<string, number>, key: string): number {
  if (!Object.prototype.hasOwnProperty.call(value, key)) return Number.NaN;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return Number(descriptor?.value);
}

function asFloat32(value: ArrayLike<number> | Record<string, number>): Float32Array {
  if (value instanceof Float32Array) return value;
  if (Array.isArray(value)) return Float32Array.from(value);
  const keys = Object.keys(value);
  const out = new Float32Array(keys.length);
  for (const key of keys) out[Number(key)] = readKeyedNumber(value, key);
  return out;
}

function asUint32(value: ArrayLike<number> | Record<string, number>): Uint32Array {
  if (value instanceof Uint32Array) return value;
  if (Array.isArray(value)) return Uint32Array.from(value);
  const keys = Object.keys(value);
  const out = new Uint32Array(keys.length);
  for (const key of keys) out[Number(key)] = readKeyedNumber(value, key);
  return out;
}

export function decodeGeometry(geometry: Skill4ModuleRecord["geometry"]): IsoMesh | null {
  if (!geometry) return null;
  if ("encoding" in geometry) {
    const positions = float32From(bytesFromBase64(geometry.positions));
    const normals = float32From(bytesFromBase64(geometry.normals));
    const indices = uint32From(bytesFromBase64(geometry.indices));
    return { positions, normals, indices, triangles: geometry.triangles };
  }
  const positions = asFloat32(geometry.positions as ArrayLike<number> | Record<string, number>);
  const normals = asFloat32(geometry.normals as ArrayLike<number> | Record<string, number>);
  const indices = asUint32(geometry.indices as ArrayLike<number> | Record<string, number>);
  return { positions, normals, indices, triangles: geometry.triangles };
}

function assertRecord(record: Skill4ModuleRecord) {
  if (record.contract !== SKILL4_MODULE_CONTRACT) {
    throw new Error(`unsupported module contract: ${record.contract}`);
  }
  if (!record.moduleId || !Number.isInteger(record.revision) || record.revision < 1) {
    throw new Error("module id and revision are required");
  }
  if (record.source !== "mock" && record.source !== "skill03") {
    throw new Error(`unknown module source: ${record.source}`);
  }
  if (record.source === "mock" && (!record.provisional || record.selectedFinal)) {
    throw new Error("a mock module must stay provisional and cannot be marked as a selected Skill 03 output");
  }
  if (record.source === "mock" && record.provenance.role !== "provisional-mock") {
    throw new Error("mock provenance must say provisional-mock");
  }
  if (record.source === "skill03" && record.provenance.role !== "skill03-output") {
    throw new Error("skill03 provenance must say skill03-output");
  }
  for (const point of [record.registration.origin, record.registration.min, record.registration.max]) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) {
      throw new Error("registration envelope is not finite");
    }
  }
  if (record.scan.slices < 2) throw new Error("a module scan needs at least two slices");
}

function meshBounds(mesh: IsoMesh) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < mesh.positions.length; index += 3) {
    minX = Math.min(minX, mesh.positions[index]);
    minY = Math.min(minY, mesh.positions[index + 1]);
    minZ = Math.min(minZ, mesh.positions[index + 2]);
    maxX = Math.max(maxX, mesh.positions[index]);
    maxY = Math.max(maxY, mesh.positions[index + 1]);
    maxZ = Math.max(maxZ, mesh.positions[index + 2]);
  }
  return { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } };
}

function geometryExceedsEnvelope(mesh: IsoMesh, bounds: { min: Vec3; max: Vec3 }) {
  const { positions } = mesh;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < bounds.min.x - 1e-4 || x > bounds.max.x + 1e-4) return true;
    if (y < bounds.min.y - 1e-4 || y > bounds.max.y + 1e-4) return true;
    if (z < bounds.min.z - 1e-4 || z > bounds.max.z + 1e-4) return true;
  }
  return false;
}

function usableMesh(mesh: IsoMesh | null): mesh is IsoMesh {
  if (!mesh || mesh.triangles < 1) return false;
  if (mesh.positions.length < 9 || mesh.positions.length % 3 !== 0) return false;
  if (mesh.normals.length !== mesh.positions.length) return false;
  if (mesh.indices.length !== mesh.triangles * 3) return false;
  return true;
}

/**
 * One entry for mock fixtures and future Skill 03 records.
 * Empty Skill 03 geometry stays unavailable. It is not replaced with a mock.
 */
const adaptedModules = new Map<string, ModuleHandoff>();

function adaptKey(record: Skill4ModuleRecord) {
  const geometry = record.geometry;
  const stamp = geometry && "encoding" in geometry
    ? `${geometry.encoding}:${geometry.triangles}:${geometry.positions.length}`
    : geometry
      ? `raw:${geometry.triangles}`
      : "empty";
  return `${record.archetypeId}@${record.revision}:${record.moduleId}:${stamp}`;
}

export function adaptModule(record: Skill4ModuleRecord): ModuleHandoff {
  const key = adaptKey(record);
  const cached = adaptedModules.get(key);
  if (cached) return cached;
  assertRecord(record);
  const identity = catalogIdentity(record.archetypeId);
  if (!identity) throw new Error(`unknown archetype: ${record.archetypeId}`);
  const mesh = decodeGeometry(record.geometry);
  if (!usableMesh(mesh)) {
    const reason = record.source === "skill03"
      ? "Skill 03 geometry is unavailable. Mock geometry was not substituted."
      : "Mock geometry is unavailable.";
    const unavailable: ModuleHandoff = {
      status: "unavailable",
      moduleId: record.moduleId,
      revision: record.revision,
      archetypeId: record.archetypeId,
      source: record.source,
      provisional: record.provisional,
      selectedFinal: record.selectedFinal,
      reason,
      substituted: false,
      identity,
      geometry: null,
    };
    adaptedModules.set(key, unavailable);
    return unavailable;
  }
  const faces = faceFrames(meshBounds(mesh));
  for (const id of FACE_IDS) {
    if (!faces[id]) throw new Error(`missing face ${id}`);
  }
  const ready: ModuleHandoff = {
    status: "ready",
    moduleId: record.moduleId,
    revision: record.revision,
    source: record.source,
    provisional: record.provisional,
    selectedFinal: record.selectedFinal,
    provenance: record.provenance,
    identity,
    geometry: mesh,
    registration: registrationEnvelope(),
    faces,
    coordinates: COORDINATE_CONVENTION,
    pitch: sliceSpacing(record.scan.spacing, record.scan.yaw),
    geometryExceedsEnvelope: geometryExceedsEnvelope(mesh, registrationEnvelope()),
  };
  adaptedModules.set(key, ready);
  return ready;
}
