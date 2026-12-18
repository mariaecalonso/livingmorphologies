/**
 * Registers chunk-3 in chunks.json from chunk-3-definition.json and the v4 report.
 * Re-reads the catalogue immediately before each write and replaces only the chunk-3 entry.
 * Does not edit any chunk-1 file or entry.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const lab = join(process.cwd(), "data", "interpretation", "lab");
const file = join(lab, "chunks.json");
const backup = join(lab, "chunks.backup-before-chunk-3-v4.json");

type Point = { x: number; z: number };
type Stage = {
  id: string;
  label: string;
  skin: "ghost";
  mesh: string;
  caption: string;
  dependsOnBoundary: false;
  boundary: { version: string; hash: string; status: string } | null;
  metrics: Record<string, string>;
};

function endOfObject(text: string, start: number) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i += 1) {
    const c = text[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (c === "\\") { esc = true; continue; }
      if (c === "\"") inStr = false;
      continue;
    }
    if (c === "\"") { inStr = true; continue; }
    if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  throw new Error("chunk-3 object does not close");
}

function findChunk(text: string) {
  const token = "\"id\": \"chunk-3\"";
  let from = 0;
  while (from < text.length) {
    const at = text.indexOf(token, from);
    if (at < 0) return null;
    const brace = text.lastIndexOf("{", at);
    if (/^\s*$/.test(text.slice(brace + 1, at))) return { start: brace, end: endOfObject(text, brace) };
    from = at + token.length;
  }
  return null;
}

function indent(record: unknown) {
  return JSON.stringify(record, null, 2).split("\n").map((line) => `    ${line}`).join("\n");
}

function buildRecord(catalogueText: string) {
  const catalogue = JSON.parse(catalogueText) as {
    chunks: { id: string; stages?: { id: string; boundary?: Stage["boundary"] }[] }[];
  };
  const def = JSON.parse(readFileSync(join(lab, "chunk-3-definition.json"), "utf8")) as {
    name: string;
    source: string;
    trimRule: string;
    rooms: string[];
    clusters: { id: string; zoneId: string; roomId: string; room: string }[];
  };
  const report = JSON.parse(readFileSync(join(lab, "chunk-3-v4", "report.json"), "utf8")) as {
    clusters: number;
    fusedGroups: number;
    fused: string[][];
    components: number;
    closed: boolean;
    volume: { smoothVsClusters: number; connectVsSmooth: number };
    joints: number;
    smoothRows: { open: number; components: number }[];
    clusterRows: { open: number; components: number }[];
  };
  const zoning = JSON.parse(readFileSync(join(process.cwd(), "data", "skill5", "designer-zoning.json"), "utf8")) as {
    regions: { id: string; points: Point[]; baseFt?: number; heightFt?: number }[];
  };
  const chunk1 = catalogue.chunks.find((chunk) => chunk.id === "chunk-1");
  const boundary = chunk1?.stages?.find((stage) => stage.id === "clusters")?.boundary ?? null;
  const zoneIds: string[] = [];
  for (const cluster of def.clusters) if (!zoneIds.includes(cluster.zoneId)) zoneIds.push(cluster.zoneId);
  const byId = new Map(zoning.regions.map((region) => [region.id, region]));
  const zones = zoneIds.map((id) => {
    const region = byId.get(id);
    if (!region) throw new Error(`designer zoning has no ${id}`);
    return {
      id,
      points: region.points.map((point) => ({ x: point.x, z: point.z })),
      baseFt: typeof region.baseFt === "number" ? region.baseFt : 0,
      heightFt: typeof region.heightFt === "number" ? region.heightFt : 12,
    };
  });
  const roomOrder: string[] = [];
  const roomClusters: { room: string; roomId: string; zoneIds: string[]; clusterIds: string[] }[] = [];
  for (const cluster of def.clusters) {
    let room = roomClusters.find((item) => item.roomId === cluster.roomId);
    if (!room) {
      room = { room: cluster.room, roomId: cluster.roomId, zoneIds: [], clusterIds: [] };
      roomClusters.push(room);
      roomOrder.push(cluster.room);
    }
    if (!room.zoneIds.includes(cluster.zoneId)) room.zoneIds.push(cluster.zoneId);
    room.clusterIds.push(cluster.id);
  }
  const part = def.name;
  const count = String(report.clusters);
  const metrics = (closed: boolean): Record<string, string> => ({
    partOfBuilding: part,
    clusters: count,
    levels: "1",
    floorArea: "",
    entrances: "",
    narrowestRoute: "",
    resemblance: "",
    closedSolid: closed ? "yes" : "no",
    skinContact: "",
  });
  const clustersClosed = report.clusterRows.every((row) => row.open === 0 && row.components === 1);
  const smoothClosed = report.smoothRows.every((row) => row.open === 0 && row.components === 1);
  const smoothPct = Math.round(report.volume.smoothVsClusters * 1000) / 10;
  const connectPct = Math.round(report.volume.connectVsSmooth * 1000) / 10;
  const stage = (id: string, label: string, mesh: string, caption: string, closed: boolean): Stage => ({
    id,
    label,
    skin: "ghost",
    mesh,
    caption,
    dependsOnBoundary: false,
    boundary,
    metrics: metrics(closed),
  });
  return {
    id: "chunk-3",
    label: part,
    rooms: def.rooms,
    zoneIds,
    clusterIds: def.clusters.map((cluster) => cluster.id),
    zones,
    stages: [
      stage(
        "clusters",
        "Clusters",
        "data/interpretation/lab/chunk-3-v4/stage-2-clusters-outward.obj",
        `${count} picked clusters, each closed on its own and wound outward.`,
        clustersClosed,
      ),
      stage(
        "smooth",
        "Smooth",
        "data/interpretation/lab/chunk-3-v4/stage-3-smooth.obj",
        `Each cluster closed 1.5 ft, opened 0.75 ft, then polished on its own. No skirt and no fusing. Volume ${smoothPct}% against the clusters.`,
        smoothClosed,
      ),
      stage(
        "connect",
        "Connect",
        "data/interpretation/lab/chunk-3-v4/stage-4-connect.obj",
        `${report.fusedGroups} fused groups, ${report.joints} contacts, ${report.components} components. Blend 2.5 ft at the contact. Volume ${connectPct}% against Smooth.`,
        report.closed,
      ),
    ],
    roomClusters,
    notes: `${def.source} ${def.trimRule} Rooms: ${roomOrder.join(", ")}.`,
  };
}

function splice(text: string, record: unknown) {
  const span = findChunk(text);
  if (!span) throw new Error("chunk-3 is not in chunks.json");
  return text.slice(0, span.start) + indent(record) + text.slice(span.end);
}

function verify(before: string, after: string) {
  const oldCat = JSON.parse(before) as { contract: string; site: unknown; chunks: { id: string }[] };
  const newCat = JSON.parse(after) as { contract: string; site: unknown; chunks: { id: string }[] };
  if (oldCat.contract !== newCat.contract) throw new Error("contract changed");
  if (JSON.stringify(oldCat.site) !== JSON.stringify(newCat.site)) throw new Error("site changed");
  if (oldCat.chunks.length !== newCat.chunks.length) throw new Error("chunk count changed");
  const oldRest = oldCat.chunks.filter((chunk) => chunk.id !== "chunk-3");
  const newRest = newCat.chunks.filter((chunk) => chunk.id !== "chunk-3");
  if (JSON.stringify(oldRest) !== JSON.stringify(newRest)) throw new Error("a chunk other than chunk-3 changed");
  const chunk = newCat.chunks.find((item) => item.id === "chunk-3");
  if (!chunk) throw new Error("chunk-3 missing after the edit");
}

function main() {
  let text = readFileSync(file, "utf8");
  if (!existsSync(backup)) writeFileSync(backup, text);
  const record = buildRecord(text);
  for (let attempt = 0; attempt < 6; attempt += 1) {
    text = readFileSync(file, "utf8");
    const next = splice(text, record);
    verify(text, next);
    const again = readFileSync(file, "utf8");
    if (again !== text) continue;
    writeFileSync(file, next);
    const check = readFileSync(file, "utf8");
    if (check !== next) continue;
    const saved = JSON.parse(check) as { chunks: { id: string; stages: { label: string; mesh: string }[] }[] };
    const chunk = saved.chunks.find((item) => item.id === "chunk-3");
    console.log(chunk?.stages.map((stage) => `${stage.label} ${stage.mesh}`).join(" | "));
    return;
  }
  throw new Error("chunks.json changed while chunk-3 was being written");
}

main();
