/**
 * Synthetic and A07 checks for the perimeter enclosure.
 * Run: npx tsx lib/interpretation/engine/verify-perimeter.ts
 */
import assert from "node:assert/strict";
import { limitDrift, solveLimit } from "./catmull-clark";
import { enclosePerimeter, PERIMETER_CAPABILITY_ID, perimeterCapability, perimeterFromInstruction } from "./perimeter";
import { resolveSurfaceRegion } from "./region-resolve";
import { placedOccupancy, readPlacedMesh } from "./source-mesh";
import { compileInstruction } from "@/lib/interpretation/pipeline/compile";
import { emptySubjects, type GeometryInstruction } from "@/lib/interpretation/pipeline/contracts";
import { createRegistry, registerCapability, selectOperation } from "@/lib/interpretation/pipeline/registry";

function box(min: [number, number, number], max: [number, number, number]) {
  const corners = [
    [min[0], min[1], min[2]], [max[0], min[1], min[2]], [max[0], min[1], max[2]], [min[0], min[1], max[2]],
    [min[0], max[1], min[2]], [max[0], max[1], min[2]], [max[0], max[1], max[2]], [min[0], max[1], max[2]],
  ];
  const quads = [[0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]];
  const positions = Float32Array.from(corners.flat());
  const indices: number[] = [];
  for (const [a, b, c, d] of quads) indices.push(a, b, c, a, c, d);
  return { positions, indices: Uint32Array.from(indices) };
}

function instruction(partial: Partial<GeometryInstruction> & Pick<GeometryInstruction, "category" | "name">): GeometryInstruction {
  const compiled = compileInstruction({
    id: partial.intentId ?? partial.name,
    category: partial.category,
    name: partial.name,
    scope: partial.scope ?? "room",
    scopeIds: partial.scopeIds ?? ["synthetic"],
    zoneIds: partial.zoneIds ?? [],
    subjects: partial.subjects ?? emptySubjects(),
    capabilityId: partial.capabilityId,
  }, {
    assemblyId: "A07",
    assemblyRevision: "synthetic",
    voidStanding: "pose-unverified",
    zones: [],
    occupancy: (partial.subjects?.sourceRegions ?? []).map((region) => ({
      occupancyId: region.occupancyId,
      zoneId: "z0",
      programId: "synthetic",
      finishedClusterId: "synthetic",
    })),
    ownershipConflicts: [],
  }, {
    intents: [{ intentId: partial.intentId ?? partial.name, intentRevision: "unused", actor: "verify", at: "2026-11-28T12:40:00.000Z" }],
    zones: [],
    scopes: [],
  });
  return { ...compiled, status: "ready", withhold: [] };
}

function main() {
  const flat = new Float32Array(5 * 5 * 3);
  for (let v = 0; v < 5; v += 1) {
    for (let u = 0; u < 5; u += 1) {
      const index = (v * 5 + u) * 3;
      flat[index] = u;
      flat[index + 1] = u === 2 && v === 2 ? 2 : 0;
      flat[index + 2] = v;
    }
  }
  const targets = Float32Array.from(flat);
  const solved = solveLimit({ nu: 4, nv: 4, positions: flat }, targets);
  const mask = new Uint8Array(25).fill(1);
  const drift = limitDrift({ nu: 4, nv: 4, positions: solved.positions }, targets, mask);
  assert.equal(solved.reverted, false);
  assert.ok(drift.max < 0.05, `solver drift ${drift.max}`);

  const west = box([0, 0, 0], [4, 16, 20]);
  const south = box([4, 0, 0], [24, 16, 4]);
  const north = box([4, 0, 16], [24, 15, 20]);
  const overhead = resolveSurfaceRegion("west", "overhead", west.positions, west.indices);
  const wall = resolveSurfaceRegion("west", "wall", west.positions, west.indices);
  const unknown = resolveSurfaceRegion("west", "lobby-nose", west.positions, west.indices);
  assert.equal(overhead.ok, true);
  assert.equal(wall.ok, true);
  assert.equal(unknown.ok, false);
  if (overhead.ok && wall.ok) {
    assert.ok(overhead.region.triangles > 0);
    assert.ok(wall.region.triangles > overhead.region.triangles);
  }

  const sources = [
    { occupancyId: "west", regionId: null, ...west },
    { occupancyId: "south", regionId: null, ...south },
    { occupancyId: "north", regionId: null, ...north },
  ];
  const opening = { id: "east-mouth", start: { x: 24, z: 4 }, end: { x: 24, z: 16 } };
  const domain = [{ x: -2, z: -2 }, { x: 28, z: -2 }, { x: 28, z: 22 }, { x: -2, z: 22 }];
  const stopped = enclosePerimeter({ sources, opening, domainPolygon: domain });
  assert.equal(stopped.status, "failed");
  assert.equal(stopped.mesh, null);
  assert.match(stopped.message, /Exterior roof generation is stopped/);
  const refused = perimeterCapability().execute?.({} as never);
  assert.equal(refused?.status, "failed");
  assert.equal(refused?.mesh, null);
  assert.match(refused?.message ?? "", /Exterior roof generation is stopped/);

  const unnamed = instruction({
    category: "EXTEND",
    name: "Extend",
    subjects: {
      ...emptySubjects(),
      sourceRegions: [{ occupancyId: "occ-a", regionId: null }, { occupancyId: "occ-b", regionId: null }],
      enclosureDomains: [{ id: "court", zoneIds: [], occupancyIds: [] }],
      openings: [{ id: "mouth", zoneIds: [], occupancyIds: [] }],
    },
  });
  const registry = registerCapability(createRegistry(), perimeterCapability());
  const second = registerCapability(registry, {
    ...perimeterCapability(),
    id: "engine.extension",
    execute: () => ({ status: "failed", mesh: null, parameters: {}, message: "The other EXTEND operation." }),
  });
  assert.equal(selectOperation(second, unnamed, "experiment", "pose-unverified").status, "blocked");
  const named = selectOperation(second, { ...unnamed, capabilityId: "engine.extension" }, "experiment", "pose-unverified");
  assert.equal(named.status, "selected");
  if (named.status === "selected") assert.equal(named.capability.id, "engine.extension");
  const onlyPerimeter = selectOperation(registry, unnamed, "experiment", "pose-unverified");
  assert.equal(onlyPerimeter.status, "selected");
  if (onlyPerimeter.status === "selected") assert.equal(onlyPerimeter.capability.id, PERIMETER_CAPABILITY_ID);
  const noSegment = perimeterFromInstruction(unnamed);
  assert.equal(noSegment.status, "failed");
  assert.match(noSegment.message, /plan segment/);

  const staff = new Set(["occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z15--1h"]);
  const records = placedOccupancy();
  const groups: { ids: string[]; opening: { start: { x: number; z: number }; end: { x: number; z: number } }; polygon: { x: number; z: number }[] }[] = [];
  const seen = new Set<string>();
  for (const origin of records) {
    const near = records
      .filter((item) => item.occupancyId !== origin.occupancyId)
      .map((item) => ({ item, distance: Math.hypot(item.transform.x - origin.transform.x, item.transform.z - origin.transform.z) }))
      .filter((item) => item.distance > 18 && item.distance < 80)
      .sort((left, right) => left.distance - right.distance)
      .slice(0, 4);
    for (let left = 0; left < near.length; left += 1) {
      for (let right = left + 1; right < near.length; right += 1) {
        const trio = [origin, near[left].item, near[right].item];
        if (trio.every((item) => staff.has(item.occupancyId))) continue;
        const key = trio.map((item) => item.occupancyId).sort().join("|");
        if (seen.has(key)) continue;
        const points = trio.map((item) => ({ x: item.transform.x, z: item.transform.z }));
        const sides = [
          { length: Math.hypot(points[1].x - points[0].x, points[1].z - points[0].z), a: points[0], b: points[1], other: points[2] },
          { length: Math.hypot(points[2].x - points[1].x, points[2].z - points[1].z), a: points[1], b: points[2], other: points[0] },
          { length: Math.hypot(points[0].x - points[2].x, points[0].z - points[2].z), a: points[2], b: points[0], other: points[1] },
        ].sort((first, second) => second.length - first.length);
        const span = sides[0];
        const area = Math.abs(
          (points[1].x - points[0].x) * (points[2].z - points[0].z) - (points[2].x - points[0].x) * (points[1].z - points[0].z),
        ) / 2;
        if (area < 400 || span.length < sides[2].length * 1.2) continue;
        const mx = (span.a.x + span.b.x) / 2;
        const mz = (span.a.z + span.b.z) / 2;
        const separation = Math.hypot(mx - span.other.x, mz - span.other.z) || 1;
        const ox = (mx - span.other.x) / separation;
        const oz = (mz - span.other.z) / separation;
        const outward = (mx - span.other.x) * ox + (mz - span.other.z) * oz;
        const sign = outward >= 0 ? 1 : -1;
        const shift = 6 * sign;
        seen.add(key);
        const xs = points.map((point) => point.x);
        const zs = points.map((point) => point.z);
        groups.push({
          ids: trio.map((item) => item.occupancyId),
          opening: {
            start: { x: span.a.x + ox * shift, z: span.a.z + oz * shift },
            end: { x: span.b.x + ox * shift, z: span.b.z + oz * shift },
          },
          polygon: [
            { x: Math.min(...xs) - 30, z: Math.min(...zs) - 30 },
            { x: Math.max(...xs) + 30, z: Math.min(...zs) - 30 },
            { x: Math.max(...xs) + 30, z: Math.max(...zs) + 30 },
            { x: Math.min(...xs) - 30, z: Math.max(...zs) + 30 },
          ],
        });
        if (groups.length === 8) break;
      }
      if (groups.length === 8) break;
    }
    if (groups.length === 8) break;
  }
  assert.ok(groups.length >= 3, "three A07 configurations");
  const placed = readPlacedMesh(groups[0].ids[0]);
  assert.ok(placed);
  if (placed) {
    const role = resolveSurfaceRegion(placed.occupancyId, "overhead", placed.positions, placed.indices);
    assert.equal(role.ok, true, role.ok ? "" : role.message);
    if (role.ok) assert.ok(role.region.triangles > 0);
    const missing = resolveSurfaceRegion(placed.occupancyId, "not-a-region", placed.positions, placed.indices);
    assert.equal(missing.ok, false);
  }
  const a07 = [];
  for (const group of groups) {
    const meshes = group.ids.map((id) => readPlacedMesh(id));
    assert.ok(meshes.every((mesh) => mesh));
    const result = enclosePerimeter({
      sources: meshes.map((mesh, index) => ({
        occupancyId: group.ids[index],
        regionId: null,
        positions: mesh!.positions,
        indices: mesh!.indices,
      })),
      opening: { id: "configured-mouth", ...group.opening },
      domainPolygon: group.polygon,
      parameters: { sampleStepFt: 4, gridDivisions: 6 },
    });
    assert.equal(result.status, "failed");
    assert.equal(result.mesh, null);
    assert.match(result.message, /Exterior roof generation is stopped/);
    a07.push({ ids: group.ids, status: result.status, message: result.message, continuity: result.parameters.limitVertexMaxFt ?? null, pocketSf: result.parameters.pocketSf ?? null });
    if (a07.filter((item) => item.continuity !== null).length >= 3) break;
  }
  assert.ok(a07.length >= 3, "three A07 executions");
  console.log(JSON.stringify({ synthetic: { status: stopped.status, message: stopped.message }, a07 }, null, 2));
  console.log("perimeter enclosure verify ok");
}

main();
