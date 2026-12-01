/**
 * Headless check: exterior graph connectivity + full primary organism coverage.
 */
import { resolveEnclosureSubstrate } from "@/lib/enclosure/test-substrate";
import {
  createPrimaryOrganism,
  prepareExteriorOrganism,
  primaryOrganismFinished,
  stepPrimaryOrganism,
  synthesizePrimaryExterior,
} from "@/lib/enclosure/primary-exterior-organism";
import { SOLID_SUPPORT_SPAN } from "@/lib/enclosure/growth";

const substrate = resolveEnclosureSubstrate((message) => console.log(message));
console.log(`seeds ${substrate.seeds.length}`);
for (const seed of substrate.seeds) {
  console.log(`  ${seed.id} face ${seed.face}`);
}

const pack = prepareExteriorOrganism(substrate.surface, substrate.seeds, substrate.span);
const { surface, span, seeds } = pack;

/** Component count after exterior bridges. */
const parent = new Int32Array(surface.faceCount).fill(-1);
const solids: number[] = [];
for (let face = 0; face < surface.faceCount; face += 1) {
  if ((span[face] ?? 1) >= SOLID_SUPPORT_SPAN) continue;
  solids.push(face);
  parent[face] = face;
}
const find = (f: number) => {
  let r = f;
  while (parent[r] !== r) r = parent[r];
  return r;
};
for (const face of solids) {
  for (let slot = 0; slot < 4; slot += 1) {
    const next = surface.neighbors[face * 4 + slot];
    if (next < 0 || parent[next] < 0) continue;
    const a = find(face);
    const b = find(next);
    if (a !== b) parent[b] = a;
  }
}
const roots = new Set<number>();
for (const face of solids) roots.add(find(face));
console.log(`exterior solid faces ${solids.length} · connected components ${roots.size}`);
console.log(`lobby seeds remapped: ${seeds.map((s) => `${s.id}@${s.face}`).join(", ")}`);

const organism = createPrimaryOrganism(pack, [], substrate.openness);
const started = Date.now();
let guard = 0;
while (!primaryOrganismFinished(organism) && guard < 1200) {
  stepPrimaryOrganism(organism);
  guard += 1;
  if (guard % 100 === 0) {
    let hit = 0;
    let total = 0;
    for (let face = 0; face < surface.faceCount; face += 1) {
      if ((span[face] ?? 1) >= SOLID_SUPPORT_SPAN) continue;
      total += 1;
      if (organism.growth.covered[face]) hit += 1;
    }
    console.log(
      `step ${organism.growth.step} · solid cover ${((hit / total) * 100).toFixed(1)}% · free paths ${organism.free.paths.length} · tips ${organism.free.tips.length}`,
    );
  }
}

let hit = 0;
let total = 0;
for (let face = 0; face < surface.faceCount; face += 1) {
  if ((span[face] ?? 1) >= SOLID_SUPPORT_SPAN) continue;
  total += 1;
  if (organism.growth.covered[face]) hit += 1;
}
const cover = total > 0 ? hit / total : 1;
console.log(`done in ${((Date.now() - started) / 1000).toFixed(1)}s · steps ${organism.growth.step} · solid cover ${(cover * 100).toFixed(1)}%`);
console.log(`free paths ${organism.free.paths.length} · claimed ${[...organism.free.claimed].filter(Boolean).length}/${organism.free.attractors.length}`);

const result = synthesizePrimaryExterior([], organism.growth, null, organism.free, organism.occupancy);
console.log(result.summary);
if (result.membrane) {
  const { positions, indices } = result.membrane;
  let maxEdge = 0;
  for (let i = 0; i < indices.length; i += 3) {
    for (const [u, v] of [[indices[i], indices[i + 1]], [indices[i + 1], indices[i + 2]], [indices[i + 2], indices[i]]] as const) {
      const e = Math.hypot(
        positions[u * 3] - positions[v * 3],
        positions[u * 3 + 1] - positions[v * 3 + 1],
        positions[u * 3 + 2] - positions[v * 3 + 2],
      );
      if (e > maxEdge) maxEdge = e;
    }
  }
  console.log(`membrane verts ${positions.length / 3} · tris ${indices.length / 3} · maxEdge ${maxEdge.toFixed(2)}`);
} else {
  console.log("membrane FAILED");
  process.exitCode = 1;
}

if (roots.size > 8) {
  console.log(`WARN: still ${roots.size} exterior components — graph may leave islands`);
}
if (cover < 0.7) {
  console.log("FAIL: solid exterior coverage below 70%");
  process.exitCode = 1;
}
if (seeds.length !== 3) {
  console.log("FAIL: expected 3 lobby seeds");
  process.exitCode = 1;
}
