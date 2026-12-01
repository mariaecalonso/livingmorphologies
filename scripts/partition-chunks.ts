/**
 * Groups clusters outside the studio block by zone and adjacency.
 *   npx tsx scripts/partition-chunks.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const studio = JSON.parse(readFileSync(path.join(root, "data/interpretation/reformed/studio-block/S2g-fuse-interior-v3-joined/components.json"), "utf8")) as {
  components: { occupancyIds: string[] }[];
};
const studioIds = new Set(studio.components.flatMap((component) => component.occupancyIds));
studioIds.add("occ-z33--d");
const summary = JSON.parse(readFileSync(path.join(process.env.TEMP ?? "", "lm-reform-view/cache/context-summary.json"), "utf8")) as {
  id: string; cx: number; cy: number; cz: number; minX: number; maxX: number; minZ: number; maxZ: number;
}[];
const boxes = new Map(summary.map((item) => [item.id, item]));
const lobby = JSON.parse(readFileSync(path.join(root, "data/interpretation/reformed/public-lobby/floor/components.json"), "utf8")) as {
  components: { number: number; occupancyIds: string[] }[];
};

type Box = { id: string; cx: number; cz: number; minX: number; maxX: number; minZ: number; maxZ: number };
type Chunk = { id: string; name: string; occupancyIds: string[]; source: string; zones: string[] };

function zoneOf(id: string) {
  return /^occ-(z\d+)--/.exec(id)?.[1] ?? "z";
}

function gap(a: Box, b: Box) {
  const dx = Math.max(0, Math.max(a.minX, b.minX) - Math.min(a.maxX, b.maxX));
  const dz = Math.max(0, Math.max(a.minZ, b.minZ) - Math.min(a.maxZ, b.maxZ));
  return Math.hypot(dx, dz);
}

const claimed = new Set<string>(studioIds);
const chunks: Chunk[] = [];
for (const component of lobby.components) {
  const ids = component.occupancyIds.filter((id) => !studioIds.has(id) && boxes.has(id));
  if (!ids.length || ids.length !== component.occupancyIds.filter((id) => boxes.has(id)).length) continue;
  if (component.occupancyIds.some((id) => studioIds.has(id))) continue;
  for (const id of ids) claimed.add(id);
  const zones = [...new Set(ids.map(zoneOf))].sort();
  chunks.push({ id: `public-lobby-${String(component.number).padStart(2, "0")}`, name: `Public Lobby ${component.number}`, occupancyIds: ids, source: "published public-lobby/floor component, reformed again from the refined clusters", zones });
}

const rest = [...boxes.values()].filter((box) => !claimed.has(box.id) && !studioIds.has(box.id));
const byZone = new Map<string, Box[]>();
for (const box of rest) {
  const zone = zoneOf(box.id);
  const list = byZone.get(zone) ?? [];
  list.push(box);
  byZone.set(zone, list);
}
const zoneBoxes = [...byZone.entries()].map(([zone, members]) => {
  const box = members.reduce((acc, item) => ({
    id: zone, cx: 0, cz: 0,
    minX: Math.min(acc.minX, item.minX), maxX: Math.max(acc.maxX, item.maxX),
    minZ: Math.min(acc.minZ, item.minZ), maxZ: Math.max(acc.maxZ, item.maxZ),
  }), { id: zone, cx: 0, cz: 0, minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity });
  box.cx = (box.minX + box.maxX) / 2;
  box.cz = (box.minZ + box.maxZ) / 2;
  return { zone, members, box };
});
const parent = zoneBoxes.map((_, index) => index);
const find = (index: number): number => parent[index] === index ? index : (parent[index] = find(parent[index]));
for (let a = 0; a < zoneBoxes.length; a += 1) {
  for (let b = a + 1; b < zoneBoxes.length; b += 1) {
    if (gap(zoneBoxes[a].box, zoneBoxes[b].box) <= 12) parent[find(b)] = find(a);
  }
}
const groups = new Map<number, typeof zoneBoxes>();
for (let index = 0; index < zoneBoxes.length; index += 1) {
  const key = find(index);
  const list = groups.get(key) ?? [];
  list.push(zoneBoxes[index]);
  groups.set(key, list);
}
for (const group of groups.values()) {
  const ids = group.flatMap((item) => item.members.map((member) => member.id)).sort();
  const zones = group.map((item) => item.zone).sort();
  chunks.push({ id: `zone-${zones.join("-")}`, name: zones.map((zone) => zone.toUpperCase()).join(" "), occupancyIds: ids, source: "A07 smoothed clusters", zones });
}

const studioBoxes = [...studioIds].map((id) => boxes.get(id)).filter((box): box is Box => Boolean(box));
const studioCenter = {
  x: studioBoxes.reduce((sum, box) => sum + box.cx, 0) / Math.max(1, studioBoxes.length),
  z: studioBoxes.reduce((sum, box) => sum + box.cz, 0) / Math.max(1, studioBoxes.length),
};
chunks.sort((a, b) => {
  const ca = a.occupancyIds.map((id) => boxes.get(id)!);
  const cb = b.occupancyIds.map((id) => boxes.get(id)!);
  const da = Math.min(...ca.map((box) => Math.hypot(box.cx - studioCenter.x, box.cz - studioCenter.z)));
  const db = Math.min(...cb.map((box) => Math.hypot(box.cx - studioCenter.x, box.cz - studioCenter.z)));
  return da - db;
});
const book = {
  contract: "building-partition-v1",
  studioBlock: "S2g-final-v2",
  excludedBecauseStudio: [...studioIds].sort(),
  chunks,
};
writeFileSync(path.join(root, "data/interpretation/building-partition.json"), `${JSON.stringify(book, null, 2)}\n`);
console.log(chunks.map((chunk) => `${chunk.id} ${chunk.occupancyIds.length} ${chunk.occupancyIds.join(",")}`).join("\n"));
