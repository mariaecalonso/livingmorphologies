/**
 * Provisional enforcement for the Private Staff Lobby.
 * Preservation masks use the existing surface-region resolver. Habitable air is the zoning ring
 * minus the refined solid footprints, then sampled against the stored void. Nothing here is approved.
 * This module does not write meshes, the void cache, or the Atlas.
 */
import { developFromInstruction } from "@/lib/interpretation/engine/develop";
import { partitionSurfaceRoles, ROLE_CODE } from "@/lib/interpretation/engine/region-resolve";
import { perimeterFromInstruction } from "@/lib/interpretation/engine/perimeter";
import { readRefinedSolid } from "./provisional-model";
import { readStoredVoidMesh } from "./void-report";
import type { ResolvedBase } from "./contracts";
import { emptySubjects } from "./contracts";
import {
  pointInsideRing,
  staffLobbyConstraintScope,
  type ConstraintScope,
  type HabitableCandidate,
  type PreservationMask,
} from "./constraint-geometry";

const CELL_FT = 4;
const CLEARANCE_FT = 8;
const MOVE_FT = 1e-4;

type Field = {
  masks: PreservationMask[];
  supportVertex: Map<string, Uint8Array>;
  positions: Map<string, Float32Array>;
  indices: Map<string, Uint32Array>;
  air: HabitableCandidate;
  airKey: (x: number, z: number) => boolean;
};

let field: Field | null = null;

function covers(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, x: number, z: number) {
  const ab = (bx - ax) * (z - az) - (bz - az) * (x - ax);
  const bc = (cx - bx) * (z - bz) - (cz - bz) * (x - bx);
  const ca = (ax - cx) * (z - cz) - (az - cz) * (x - cx);
  return (ab >= 0 && bc >= 0 && ca >= 0) || (ab <= 0 && bc <= 0 && ca <= 0);
}

function buildField(): Field {
  const scope = staffLobbyConstraintScope();
  const masks: PreservationMask[] = [];
  const supportVertex = new Map<string, Uint8Array>();
  const positions = new Map<string, Float32Array>();
  const indices = new Map<string, Uint32Array>();
  const solids: { positions: Float32Array; indices: Uint32Array }[] = [];
  for (const occupancyId of scope.preserve.sourceOccupancyIds) {
    const mesh = readRefinedSolid("A07", occupancyId);
    if (!("positions" in mesh)) continue;
    solids.push(mesh);
    positions.set(occupancyId, mesh.positions);
    indices.set(occupancyId, mesh.indices);
    const partition = partitionSurfaceRoles(mesh.positions, mesh.indices);
    const pin = new Uint8Array(mesh.positions.length / 3);
    let triangles = 0;
    let area = 0;
    for (let triangle = 0; triangle < partition.labels.length; triangle += 1) {
      if (partition.labels[triangle] !== ROLE_CODE.support) continue;
      triangles += 1;
      area += partition.areas[triangle];
      for (let corner = 0; corner < 3; corner += 1) pin[mesh.indices[triangle * 3 + corner]] = 1;
    }
    supportVertex.set(occupancyId, pin);
    masks.push({
      occupancyId,
      classifierRole: "support",
      standing: "provisional",
      method: "interpretation-surface-region-resolver-v1",
      triangles,
      areaSf: Number(area.toFixed(1)),
      recordedSupportSf: 184,
      columnLocated: false,
    });
  }
  const rings = scope.protect.zoningEnvelopes;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const ring of rings) {
    for (const point of ring.polygon) {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minZ = Math.min(minZ, point.z);
      maxZ = Math.max(maxZ, point.z);
    }
  }
  const originX = Math.floor(minX / CELL_FT) * CELL_FT;
  const originZ = Math.floor(minZ / CELL_FT) * CELL_FT;
  const columns = Math.max(1, Math.ceil((maxX - minX) / CELL_FT) + 1);
  const rows = Math.max(1, Math.ceil((maxZ - minZ) / CELL_FT) + 1);
  const solid = new Uint8Array(columns * rows);
  const inside = new Uint8Array(columns * rows);
  const at = (x: number, z: number) => {
    const ix = Math.floor((x - originX) / CELL_FT);
    const iz = Math.floor((z - originZ) / CELL_FT);
    if (ix < 0 || iz < 0 || ix >= columns || iz >= rows) return -1;
    return iz * columns + ix;
  };
  for (let iz = 0; iz < rows; iz += 1) {
    for (let ix = 0; ix < columns; ix += 1) {
      const x = originX + (ix + 0.5) * CELL_FT;
      const z = originZ + (iz + 0.5) * CELL_FT;
      if (rings.some((ring) => pointInsideRing(ring.polygon, x, z))) inside[iz * columns + ix] = 1;
    }
  }
  for (const mesh of solids) {
    for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
      const a = mesh.indices[triangle] * 3;
      const b = mesh.indices[triangle + 1] * 3;
      const c = mesh.indices[triangle + 2] * 3;
      const ax = mesh.positions[a];
      const az = mesh.positions[a + 2];
      const bx = mesh.positions[b];
      const bz = mesh.positions[b + 2];
      const cx = mesh.positions[c];
      const cz = mesh.positions[c + 2];
      const ix0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - originX) / CELL_FT));
      const ix1 = Math.min(columns - 1, Math.floor((Math.max(ax, bx, cx) - originX) / CELL_FT));
      const iz0 = Math.max(0, Math.floor((Math.min(az, bz, cz) - originZ) / CELL_FT));
      const iz1 = Math.min(rows - 1, Math.floor((Math.max(az, bz, cz) - originZ) / CELL_FT));
      for (let iz = iz0; iz <= iz1; iz += 1) {
        for (let ix = ix0; ix <= ix1; ix += 1) {
          const index = iz * columns + ix;
          if (!inside[index] || solid[index]) continue;
          const x = originX + (ix + 0.5) * CELL_FT;
          const z = originZ + (iz + 0.5) * CELL_FT;
          if (covers(ax, az, bx, bz, cx, cz, x, z)) solid[index] = 1;
        }
      }
    }
  }
  const airCells = new Set<number>();
  let solidCells = 0;
  for (let index = 0; index < inside.length; index += 1) {
    if (!inside[index]) continue;
    if (solid[index]) solidCells += 1;
    else airCells.add(index);
  }
  let voidVerticesInAir = 0;
  const stored = readStoredVoidMesh();
  const voidPositions = stored.mesh?.positions;
  if (voidPositions) {
    for (let index = 0; index < voidPositions.length; index += 3) {
      const y = voidPositions[index + 1];
      if (y < 0 || y >= CLEARANCE_FT) continue;
      const cell = at(voidPositions[index], voidPositions[index + 2]);
      if (cell >= 0 && airCells.has(cell)) voidVerticesInAir += 1;
    }
  }
  const air: HabitableCandidate = {
    standing: "provisional",
    cellFt: CELL_FT,
    solidCells,
    airCells: airCells.size,
    airSf: airCells.size * CELL_FT * CELL_FT,
    recordedAirSf: 1530,
    voidVerticesInAir,
    voidStanding: "pose-unverified",
    note: "Open cells are inside z15 or z13 and outside the refined solid footprints. The 1,530 sf sample stays the recorded measurement. The void sample is not a verified shell.",
  };
  return {
    masks,
    supportVertex,
    positions,
    indices,
    air,
    airKey: (x, z) => {
      const cell = at(x, z);
      return cell >= 0 && airCells.has(cell);
    },
  };
}

function enforcementField() {
  if (!field) field = buildField();
  return field;
}

/** Staff scope plus provisional masks and the candidate air split. Cached. Other rooms are not included. */
export function enforcedStaffScope(): ConstraintScope {
  const scope = staffLobbyConstraintScope();
  const current = enforcementField();
  scope.preservationMasks = current.masks;
  scope.protect.habitableCandidate = current.air;
  return scope;
}

export type ConstraintViolation = {
  code: "preserved-support-moved" | "habitable-air-occupied";
  provisional: true;
  count: number;
  message: string;
};

/** Test a generated copy of one staff solid. Support motion and new occupancy of candidate air are violations. */
export function violationsOf(occupancyId: string, after: Float32Array): ConstraintViolation[] {
  const current = enforcementField();
  const before = current.positions.get(occupancyId);
  const support = current.supportVertex.get(occupancyId);
  const violations: ConstraintViolation[] = [];
  if (!before || !support || after.length !== before.length) {
    return violations;
  }
  let movedSupport = 0;
  let enteredAir = 0;
  for (let vertex = 0; vertex < support.length; vertex += 1) {
    const index = vertex * 3;
    const dx = after[index] - before[index];
    const dy = after[index + 1] - before[index + 1];
    const dz = after[index + 2] - before[index + 2];
    const moved = Math.hypot(dx, dy, dz) > MOVE_FT;
    if (support[vertex] && moved) movedSupport += 1;
    if (moved && after[index + 1] >= 0 && after[index + 1] < CLEARANCE_FT && current.airKey(after[index], after[index + 2])) enteredAir += 1;
  }
  if (movedSupport > 0) {
    violations.push({
      code: "preserved-support-moved",
      provisional: true,
      count: movedSupport,
      message: `${movedSupport} support vertices on ${occupancyId} moved. The support mask is provisional.`,
    });
  }
  if (enteredAir > 0) {
    violations.push({
      code: "habitable-air-occupied",
      provisional: true,
      count: enteredAir,
      message: `${enteredAir} moved vertices of ${occupancyId} entered candidate habitable air below 8 ft.`,
    });
  }
  return violations;
}

export type StaffExperimentAudit = {
  occupancyId: string;
  capabilityId: "engine.develop";
  mode: "experiment";
  status: string;
  message: string;
  violations: ConstraintViolation[];
  extend: { capabilityId: "engine.perimeter"; status: string; message: string; tested: false };
  connect: { capabilityId: null; status: "unavailable"; message: string; tested: false };
};

/** Run A01's DEVELOP on one refined staff solid and test the provisional constraints. EXTEND and CONNECT produce no mesh. */
export function auditStaffDevelop(occupancyId = "occ-z15--3"): StaffExperimentAudit {
  const current = enforcementField();
  const positions = current.positions.get(occupancyId);
  const indices = current.indices.get(occupancyId);
  const base: ResolvedBase = {
    elementKey: `occupancy:${occupancyId}`,
    revisionId: null,
    origin: "source",
    produces: "source",
    occupancyIds: [occupancyId],
    category: null,
    mesh: positions && indices ? { positions, indices } : null,
  };
  const developed = developFromInstruction({
    contract: "interpretation-geometry-instruction-v1",
    id: "staff-develop-audit",
    intentId: "private-staff-lobby:develop-audit",
    category: "DEVELOP",
    name: "Develop one staff solid against the provisional support mask",
    scope: "room",
    scopeIds: ["private-staff-lobby"],
    zoneIds: ["z15"],
    subjects: {
      ...emptySubjects(),
      sourceRegions: [{ occupancyId, regionId: null }],
    },
    capabilityId: "engine.develop",
    status: "ready",
    withhold: [],
    lineage: { assemblyId: "A07", assemblyRevision: "audit", intentRevision: "audit", voidStanding: "pose-unverified" },
  }, [base]);
  const extended = perimeterFromInstruction({
    contract: "interpretation-geometry-instruction-v1",
    id: "staff-extend-audit",
    intentId: "private-staff-lobby:extend-facing-overheads",
    category: "EXTEND",
    name: "Extend the facing overheads",
    scope: "room",
    scopeIds: ["private-staff-lobby"],
    zoneIds: ["z15"],
    subjects: {
      ...emptySubjects(),
      sourceRegions: [
        { occupancyId: "occ-z15--3", regionId: "overhead" },
        { occupancyId: "occ-z15--5", regionId: "overhead" },
      ],
    },
    capabilityId: "engine.perimeter",
    status: "withheld",
    withhold: [],
    lineage: { assemblyId: "A07", assemblyRevision: "audit", intentRevision: "audit", voidStanding: "pose-unverified" },
  });
  return {
    occupancyId,
    capabilityId: "engine.develop",
    mode: "experiment",
    status: developed.status,
    message: developed.message,
    violations: developed.mesh ? violationsOf(occupancyId, developed.mesh.positions) : [],
    extend: { capabilityId: "engine.perimeter", status: extended.status, message: extended.message, tested: false },
    connect: {
      capabilityId: null,
      status: "unavailable",
      message: "CONNECT has no registered execute function. No mesh was tested.",
      tested: false,
    },
  };
}
