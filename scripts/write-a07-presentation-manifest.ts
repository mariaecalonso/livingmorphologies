/**
 * Writes the consolidation manifest from existing meshes.
 * Reads catalogues and vertex bounds. Does not modify source geometry.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();

type Box = { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };

function idsOf(file: string) {
  const body = JSON.parse(readFileSync(path.join(root, file), "utf8")) as { components: { occupancyIds: string[]; bounds: Box }[] };
  return body.components;
}

function union(boxes: Box[]): Box {
  return boxes.reduce((box, item) => ({
    minX: Math.min(box.minX, item.minX),
    minY: Math.min(box.minY, item.minY),
    minZ: Math.min(box.minZ, item.minZ),
    maxX: Math.max(box.maxX, item.maxX),
    maxY: Math.max(box.maxY, item.maxY),
    maxZ: Math.max(box.maxZ, item.maxZ),
  }));
}

function smoothedCenter(id: string) {
  const original = path.join(root, "data/interpretation/smoothed-parts-original", `${id}.json`);
  const file = existsSync(original) ? original : path.join(root, "data/interpretation/smoothed-parts", `${id}.json`);
  const body = JSON.parse(readFileSync(file, "utf8")) as { positions: string };
  const bytes = Buffer.from(body.positions, "base64");
  const pos = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < pos.length; index += 3) {
    minX = Math.min(minX, pos[index]);
    minY = Math.min(minY, pos[index + 1]);
    minZ = Math.min(minZ, pos[index + 2]);
    maxX = Math.max(maxX, pos[index]);
    maxY = Math.max(maxY, pos[index + 1]);
    maxZ = Math.max(maxZ, pos[index + 2]);
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 };
}

const studio = idsOf("data/interpretation/reformed/studio-block/S2g-fuse-interior-v3-joined/components.json");
const z20 = idsOf("data/interpretation/reformed/zone-z20-z22-z25-z27/base/components.json");
const lobby01 = idsOf("data/interpretation/reformed/public-lobby-01/base/components.json");
const lobby02 = idsOf("data/interpretation/reformed/public-lobby-02/base/components.json");
const lobby03 = idsOf("data/interpretation/reformed/public-lobby-03/base/components.json");
const z38 = idsOf("data/interpretation/reformed/zone-z38/base/components.json");

const parts = [
  {
    id: "studio",
    role: "morphology",
    stage: "S2g-final-v2",
    files: ["data/interpretation/reformed/studio-block/S2g-final-v2/component-01.obj"],
    occupancyIds: studio.flatMap((item) => item.occupancyIds),
    catalogBounds: union(studio.map((item) => item.bounds)),
  },
  {
    id: "zone-z20",
    role: "morphology",
    stage: "flares",
    files: [1, 2, 3, 4].map((number) => `data/interpretation/reformed/zone-z20-z22-z25-z27/flares/component-0${number}.obj`),
    occupancyIds: z20.flatMap((item) => item.occupancyIds),
    catalogBounds: union(z20.map((item) => item.bounds)),
  },
  {
    id: "public-lobby-01",
    role: "morphology",
    stage: "joined",
    files: ["data/interpretation/reformed/public-lobby-01/joined/component-01.obj"],
    occupancyIds: lobby01.flatMap((item) => item.occupancyIds),
    catalogBounds: union(lobby01.map((item) => item.bounds)),
  },
  {
    id: "public-lobby-02",
    role: "morphology",
    stage: "base",
    files: ["data/interpretation/reformed/public-lobby-02/base/component-01.obj"],
    occupancyIds: lobby02.flatMap((item) => item.occupancyIds),
    catalogBounds: union(lobby02.map((item) => item.bounds)),
    limitation: "No joined folder exists. Roof was dropped. This is the closed base publish.",
  },
  {
    id: "public-lobby-03",
    role: "morphology",
    stage: "joined",
    files: ["data/interpretation/reformed/public-lobby-03/joined/component-01.obj"],
    occupancyIds: lobby03.flatMap((item) => item.occupancyIds),
    catalogBounds: union(lobby03.map((item) => item.bounds)),
  },
  {
    id: "zone-z38",
    role: "morphology",
    stage: "joined",
    files: ["data/interpretation/reformed/zone-z38/joined/component-01.obj"],
    occupancyIds: z38.flatMap((item) => item.occupancyIds),
    catalogBounds: union(z38.map((item) => item.bounds)),
  },
  {
    id: "occ-z33--d",
    role: "morphology",
    stage: "smoothed-original",
    files: ["data/interpretation/smoothed-parts-original/occ-z33--d.json"],
    occupancyIds: ["occ-z33--d"],
    catalogBounds: null,
  },
];

const assembly = JSON.parse(readFileSync(path.join(root, "data/skill5/cluster-assemblies.json"), "utf8")) as {
  selectedAssemblyId: string;
  assemblies: { assemblyId: string; occupancy: { occupancyId: string }[] }[];
};
const placed = assembly.assemblies.find((item) => item.assemblyId === "A07")!.occupancy.map((item) => item.occupancyId);
const assigned = parts.flatMap((part) => part.occupancyIds);
const missing = placed.filter((id) => !assigned.includes(id));
const extra = assigned.filter((id) => !placed.includes(id));
const duplicates = assigned.filter((id, index) => assigned.indexOf(id) !== index);

const outside: string[] = [];
for (const part of parts) {
  if (!part.catalogBounds) continue;
  const box = part.catalogBounds;
  for (const id of part.occupancyIds) {
    const center = smoothedCenter(id);
    const pad = 2;
    const inside = center.x >= box.minX - pad && center.x <= box.maxX + pad
      && center.y >= box.minY - pad && center.y <= box.maxY + pad
      && center.z >= box.minZ - pad && center.z <= box.maxZ + pad;
    if (!inside) outside.push(id);
  }
}

for (const part of parts) {
  for (const file of part.files) {
    if (!existsSync(path.join(root, file))) throw new Error(`Missing ${file}`);
  }
}
if (!existsSync(path.join(root, "data/interpretation/reformed/building/floor-F5a.obj"))) {
  throw new Error("Missing F5a floor.");
}

const orphan = smoothedCenter("occ-z33--d");
const manifest = {
  contract: "a07-presentation-consolidation-v1",
  standing: "presentation",
  reversible: true,
  assemblyId: "A07",
  selectedAssemblyId: assembly.selectedAssemblyId,
  coordinates: { frame: "site", x: "east", y: "up", z: "north", unit: "foot" },
  note: "Display assembly. Source meshes are referenced, not rewritten. Chunk floor.obj files are excluded.",
  floor: {
    id: "floor",
    role: "floor",
    file: "data/interpretation/reformed/building/floor-F5a.obj",
  },
  enclosure: {
    id: "enclosure",
    role: "enclosure",
    route: "/api/interpretation/atlas?reference=exterior",
  },
  parts: parts.map((part) => ({
    id: part.id,
    role: part.role,
    stage: part.stage,
    files: part.files,
    occupancyIds: part.occupancyIds,
    catalogBounds: part.catalogBounds,
    ...(part.limitation ? { limitation: part.limitation } : {}),
  })),
  coverage: {
    placed: placed.length,
    assigned: assigned.length,
    missing,
    extra,
    duplicates,
    centersOutsideCatalogBounds: outside,
  },
  boundsSource: "components.json bounds of the mesh that was reformed. Smoothed-copy centers must fall inside that box, expanded by 2 ft. The presentation does not recompute those meshes.",
  orphanCenter: orphan,
  excludedFloors: [
    "data/interpretation/reformed/studio-block/S2g-final-v2/floor.obj",
    "data/interpretation/reformed/zone-z20-z22-z25-z27/flares/floor.obj",
    "data/interpretation/reformed/public-lobby-01/joined/floor.obj",
    "data/interpretation/reformed/public-lobby-03/joined/floor.obj",
    "data/interpretation/reformed/zone-z38/joined/floor.obj",
    "data/interpretation/reformed/public-lobby-02/base/floor.obj",
  ],
  display: {
    slabCutFt: 0.45,
    note: "The viewer hides morphology faces whose highest vertex is at or below 0.45 ft so the shared F5a plate is the only ground. Source files stay intact.",
  },
};

const dir = path.join(root, "data/interpretation/presentation");
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, "a07-consolidation.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify({ placed: placed.length, assigned: assigned.length, missing, extra, duplicates, outside }, null, 2));
