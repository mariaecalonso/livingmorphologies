/**
 * Isolated reconstruction check for Vertical Void 351 N24.
 * Reads stored meshes. Writes nothing.
 * The historical generator is a local snapshot, not the production function.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { architecturalIntentFor } from "@/lib/skill3/architectural-intent";
import { naturalContinuationId, naturalContinuationSeed, type NaturalContinuation } from "@/lib/skill3/continuations";
import { continuationRecipesFor } from "@/lib/skill3/continuation-recipes";
import { createIntegratedEmphasis } from "@/lib/skill3/diagnostic-emphasis";
import { DEFAULT_EVENT_CONFIG, sampleFromParent } from "@/lib/skill3/events";
import { buildXytMacroCase as currentBuild } from "@/lib/skill3/experiments/xyt-saddle-macro";
import { openVerifiedSemanticHandoff } from "@/lib/skill3/semantic-handoff";
import { decodeSolidifiedMesh } from "@/lib/skill3/solidified-mesh";
import { toVerticalViewerField } from "@/lib/skill3/viewer-field";
import { buildXytMacroCase as historicalBuild } from "./historical-xyt";

const PLATES = [600, 620, 631, 639, 648, 660];
const ROOT = process.cwd();

function loadStored(file: string): IsoMesh {
  const record = JSON.parse(readFileSync(file, "utf8")) as { geometry: { encoding: string; positions: string; normals: string; indices: string; triangles: number } };
  return decodeSolidifiedMesh(record.geometry);
}

function boundsOf(mesh: IsoMesh) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < mesh.positions.length; index += 3) {
    const x = mesh.positions[index];
    const y = mesh.positions[index + 1];
    const z = mesh.positions[index + 2];
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return {
    min: [round(minX), round(minY), round(minZ)],
    max: [round(maxX), round(maxY), round(maxZ)],
  };
}

function hashPositions(mesh: IsoMesh) {
  return createHash("sha256").update(Buffer.from(mesh.positions.buffer)).digest("hex").slice(0, 16);
}

function nearestStats(from: IsoMesh, to: IsoMesh) {
  const cell = 0.4;
  const buckets = new Map<string, number[]>();
  const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  const positions = to.positions;
  for (let index = 0; index < positions.length; index += 3) {
    const bucket = key(positions[index], positions[index + 1], positions[index + 2]);
    const list = buckets.get(bucket);
    if (list) list.push(index);
    else buckets.set(bucket, [index]);
  }
  let sum = 0;
  let max = 0;
  let count = 0;
  const source = from.positions;
  for (let index = 0; index < source.length; index += 3) {
    const x = source[index];
    const y = source[index + 1];
    const z = source[index + 2];
    const ix = Math.floor(x / cell);
    const iy = Math.floor(y / cell);
    const iz = Math.floor(z / cell);
    let best = Infinity;
    let foundAt = -1;
    for (let radius = 0; radius <= 8 && (foundAt < 0 || radius <= foundAt + 1); radius += 1) {
      for (let dz = -radius; dz <= radius; dz += 1) {
        for (let dy = -radius; dy <= radius; dy += 1) {
          for (let dx = -radius; dx <= radius; dx += 1) {
            if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== radius) continue;
            const list = buckets.get(`${ix + dx},${iy + dy},${iz + dz}`);
            if (!list) continue;
            for (const other of list) {
              const distance = Math.hypot(positions[other] - x, positions[other + 1] - y, positions[other + 2] - z);
              if (distance < best) {
                best = distance;
                foundAt = radius;
              }
            }
          }
        }
      }
    }
    if (best === Infinity) best = 99;
    sum += best;
    if (best > max) max = best;
    count += 1;
  }
  return { mean: count ? sum / count : 0, max };
}

function occupancy(mesh: IsoMesh, bins = 28) {
  const solid = new Uint8Array(bins * bins * bins);
  const positions = mesh.positions;
  const indices = mesh.indices;
  const mark = (x: number, y: number, z: number) => {
    const ix = Math.min(bins - 1, Math.max(0, Math.floor(((x + 10) / 20) * bins)));
    const iy = Math.min(bins - 1, Math.max(0, Math.floor(((y + 10) / 20) * bins)));
    const iz = Math.min(bins - 1, Math.max(0, Math.floor(((z + 10) / 20) * bins)));
    solid[(iz * bins + iy) * bins + ix] = 1;
  };
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index] * 3;
    const b = indices[index + 1] * 3;
    const c = indices[index + 2] * 3;
    for (let step = 0; step <= 4; step += 1) {
      const t = step / 4;
      mark(
        positions[a] * (1 - t) + positions[b] * t,
        positions[a + 1] * (1 - t) + positions[b + 1] * t,
        positions[a + 2] * (1 - t) + positions[b + 2] * t,
      );
      mark(
        positions[a] * (1 - t) + positions[c] * t,
        positions[a + 1] * (1 - t) + positions[c + 1] * t,
        positions[a + 2] * (1 - t) + positions[c + 2] * t,
      );
      mark(
        positions[b] * (1 - t) + positions[c] * t,
        positions[b + 1] * (1 - t) + positions[c + 1] * t,
        positions[b + 2] * (1 - t) + positions[c + 2] * t,
      );
    }
  }
  return solid;
}

function overlap(a: Uint8Array, b: Uint8Array) {
  let both = 0;
  let either = 0;
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index];
    const right = b[index];
    if (left || right) either += 1;
    if (left && right) both += 1;
  }
  return either ? both / either : 1;
}

function enclosedVoids(solid: Uint8Array, bins: number) {
  const outside = new Uint8Array(solid.length);
  const queue: number[] = [];
  const push = (index: number) => {
    if (index < 0 || index >= solid.length || solid[index] || outside[index]) return;
    outside[index] = 1;
    queue.push(index);
  };
  for (let x = 0; x < bins; x += 1) {
    for (let y = 0; y < bins; y += 1) {
      push((0 * bins + y) * bins + x);
      push(((bins - 1) * bins + y) * bins + x);
      push((y * bins + 0) * bins + x);
      push((y * bins + (bins - 1)) * bins + x);
      push((y * bins + x) * bins + 0);
      push((y * bins + x) * bins + (bins - 1));
    }
  }
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head];
    const z = Math.floor(index / (bins * bins));
    const y = Math.floor((index / bins) % bins);
    const x = index % bins;
    if (x > 0) push(index - 1);
    if (x + 1 < bins) push(index + 1);
    if (y > 0) push(index - bins);
    if (y + 1 < bins) push(index + bins);
    if (z > 0) push(index - bins * bins);
    if (z + 1 < bins) push(index + bins * bins);
  }
  const seen = new Uint8Array(solid.length);
  let components = 0;
  let cells = 0;
  for (let start = 0; start < solid.length; start += 1) {
    if (solid[start] || outside[start] || seen[start]) continue;
    components += 1;
    const local: number[] = [start];
    seen[start] = 1;
    for (let head = 0; head < local.length; head += 1) {
      const index = local[head];
      cells += 1;
      const z = Math.floor(index / (bins * bins));
      const y = Math.floor((index / bins) % bins);
      const x = index % bins;
      const next = (neighbor: number) => {
        if (neighbor < 0 || neighbor >= solid.length || solid[neighbor] || outside[neighbor] || seen[neighbor]) return;
        seen[neighbor] = 1;
        local.push(neighbor);
      };
      if (x > 0) next(index - 1);
      if (x + 1 < bins) next(index + 1);
      if (y > 0) next(index - bins);
      if (y + 1 < bins) next(index + bins);
      if (z > 0) next(index - bins * bins);
      if (z + 1 < bins) next(index + bins * bins);
    }
  }
  return { components, cells };
}

function silhouette(mesh: IsoMesh, size = 96) {
  const yaw = Math.PI / 4;
  const pitch = Math.atan(1 / Math.SQRT2);
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const image = new Uint8Array(size * size);
  const positions = mesh.positions;
  for (let index = 0; index < positions.length; index += 3) {
    const x = positions[index];
    const y = positions[index + 1];
    const z = positions[index + 2];
    const x1 = x * cy + z * sy;
    const z1 = -x * sy + z * cy;
    const y2 = y * cp - z1 * sp;
    const px = Math.min(size - 1, Math.max(0, Math.floor(((x1 / 16) + 1) * 0.5 * size)));
    const py = Math.min(size - 1, Math.max(0, Math.floor((1 - (y2 / 16 + 1) * 0.5) * size)));
    image[py * size + px] = 1;
  }
  return image;
}

function prefix(base: NaturalContinuation, count: number): NaturalContinuation {
  const slices = base.field.slices.slice(0, count);
  const iterations = new Set(slices.map((slice) => slice.iteration));
  return {
    ...base,
    acceptedIterations: base.acceptedIterations.filter((iteration) => iterations.has(iteration)),
    events: base.events.filter((event) => iterations.has(event.iteration)),
    sampleCount: slices.length,
    eventCount: Math.max(0, slices.length - 1),
    field: { ...base.field, slices },
  };
}

function compare(label: string, built: IsoMesh, stored: IsoMesh) {
  const forward = nearestStats(built, stored);
  const backward = nearestStats(stored, built);
  const builtOcc = occupancy(built);
  const storedOcc = occupancy(stored);
  const builtVoid = enclosedVoids(builtOcc, 28);
  const storedVoid = enclosedVoids(storedOcc, 28);
  const same = hashPositions(built) === hashPositions(stored) && built.indices.length === stored.indices.length;
  const report = {
    label,
    sameBuffer: same,
    triangles: { built: built.triangles, stored: stored.triangles },
    vertices: { built: built.positions.length / 3, stored: stored.positions.length / 3 },
    bounds: { built: boundsOf(built), stored: boundsOf(stored) },
    surface: {
      builtToStoredMean: Number(forward.mean.toFixed(4)),
      builtToStoredMax: Number(forward.max.toFixed(4)),
      storedToBuiltMean: Number(backward.mean.toFixed(4)),
      storedToBuiltMax: Number(backward.max.toFixed(4)),
    },
    occupancyIou: Number(overlap(builtOcc, storedOcc).toFixed(4)),
    silhouetteIou: Number(overlap(silhouette(built), silhouette(stored)).toFixed(4)),
    enclosedVoids: { built: builtVoid, stored: storedVoid },
  };
  console.log(`RESULT ${JSON.stringify(report)}`);
}

function loadN24(): NaturalContinuation {
  const opened = openVerifiedSemanticHandoff({ archetypeId: "vertical-void", candidateId: 351 });
  if (!opened) throw new Error("verified Vertical Void 351 Z0 is not stored");
  const { record, handoff } = opened;
  const identity = {
    typologyId: record.identity.typologyId,
    archetypeId: record.identity.archetypeId,
    archetypeName: record.identity.archetypeName,
    candidateId: record.identity.candidateId,
    runKey: record.identity.runKey,
  };
  const branch = 24;
  const recipe = continuationRecipesFor(identity.archetypeId, identity.candidateId).recipes[branch - 1];
  const continuationSeed = naturalContinuationSeed(identity, branch);
  if (!recipe || recipe.id !== naturalContinuationId(branch) || recipe.seed !== continuationSeed) {
    throw new Error("N24 recipe does not match the stored continuation");
  }
  const profile = architecturalIntentFor(identity.archetypeId);
  const { transform } = createIntegratedEmphasis(handoff.selected.simulationState, profile, recipe.schedule);
  const sampling = sampleFromParent(handoff.selected.simulationState, handoff, record, continuationSeed, DEFAULT_EVENT_CONFIG, transform);
  const events = sampling.samples.map((sample) => ({
    index: sample.index,
    iteration: sample.iteration,
    reason: sample.reason,
    referenceIteration: sample.referenceIteration,
    delta: sample.measures.delta,
    persistence: sample.measures.persistence,
    migration: sample.measures.migration,
    reinforcement: sample.measures.reinforcement,
    connectivityChange: sample.measures.connectivityChange,
  }));
  return {
    id: "N24",
    index: branch,
    continuationSeed,
    focus: recipe.focus,
    families: recipe.families,
    ...identity,
    z0Iteration: record.z0.iteration,
    parentChecksum: record.z0.checksum,
    acceptedIterations: events.map((event) => event.iteration),
    sampleCount: events.length,
    eventCount: events.filter((event) => event.reason !== "z0").length,
    events,
    field: toVerticalViewerField(sampling, "N24"),
  };
}

const continuation = loadN24();
const iterations = continuation.field.slices.map((slice) => slice.iteration);
console.log(`PLATES ${iterations.join(",")}`);
if (iterations.join(",") !== PLATES.join(",")) {
  throw new Error(`N24 retained iterations are ${iterations.join(",")}, not the six stored plates`);
}

const references = [2, 3, 4, 5, 6].map((count) => {
  const file = count === 6
    ? path.join(ROOT, "data", "experiments", "criteria-hybrid", "vertical-void-351", "N24.json")
    : path.join(ROOT, "data", "experiments", "process-form", "vertical-void-351", "N24", `p${String(count).padStart(2, "0")}.json`);
  return { count, mesh: loadStored(file) };
});

for (const reference of references) {
  const stack = prefix(continuation, reference.count);
  console.log(`RUN historical ${reference.count}`);
  const historical = historicalBuild(stack, true, false, false, true, false, true, false);
  compare(`historical-p${String(reference.count).padStart(2, "0")}`, historical.mesh, reference.mesh);
  console.log(`RUN current ${reference.count}`);
  const current = currentBuild(stack, true, false, false, true);
  compare(`current-p${String(reference.count).padStart(2, "0")}`, current.mesh, reference.mesh);
}
console.log("DONE");
