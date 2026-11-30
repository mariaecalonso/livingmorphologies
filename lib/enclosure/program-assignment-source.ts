import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TYPOLOGIES } from "@/lib/catalog";
import { finalClusterMeshPath, isFinalClusterCategory, readFinalClusterRecord } from "@/lib/skill4/final-cluster-placement";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { compareTile } from "@/lib/skill5/client-compatibility";
import { loadArchitecturalDnaDocument, loadClientActivitiesDocument } from "@/lib/skill5/load-client-documents";
import { poseFinishedMesh, type PlacedCluster } from "@/lib/skill5/placed-cluster";
import type { TypologyId } from "@/lib/types";
import { ROOM_COLORS, type AssignmentCluster, type AssignmentKind, type ProgramAssignment } from "./program-assignment";

const FILE = path.join(process.cwd(), "data", "skill5", "enclosure-program-assignment-v1.json");
const ARCHIVE = path.join(process.cwd(), "data", "skill5", "herald-arrival-v1.json");

const KIND_OF = new Map<string, AssignmentKind>();
for (const typology of TYPOLOGIES) {
  if (typology.id !== "lobby" && typology.id !== "workspace" && typology.id !== "gathering") continue;
  for (const archetype of typology.archetypes) KIND_OF.set(archetype.id, typology.id);
}

type Cluster = {
  occupancyId: string;
  zoneId: string;
  kinds: Set<AssignmentKind>;
  min: [number, number, number];
  max: [number, number, number];
  x: number;
  y: number;
  z: number;
  volume: number;
  grade: boolean;
  publicFt: number;
  privateFt: number;
  dna: Map<string, number>;
};

type Lobbies = { public: { x: number; z: number }; private: { x: number; z: number }; north: { x: number; z: number } };

function unpack(value: string) {
  const bytes = Buffer.from(value, "base64");
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return new Float32Array(copy);
}

function lobbies(networkId: string): Lobbies {
  const archive = JSON.parse(readFileSync(ARCHIVE, "utf8")) as {
    iterations?: { id?: string; nodes?: { id?: string; x?: number; z?: number; architecture?: { role?: string } }[] }[];
  };
  const iteration = archive.iterations?.find((item) => item.id === networkId);
  const found = { public: null as { x: number; z: number } | null, private: null as { x: number; z: number } | null, north: null as { x: number; z: number } | null };
  for (const node of iteration?.nodes ?? []) {
    if (typeof node.id === "string" && node.id.startsWith("n-zone-")) continue;
    if (typeof node.x !== "number" || typeof node.z !== "number") continue;
    const role = node.architecture?.role;
    if (role === "primary-lobby" && !found.public) found.public = { x: node.x, z: node.z };
    if (role === "private-lobby" && !found.private) found.private = { x: node.x, z: node.z };
    if (role === "north-lobby" && !found.north) found.north = { x: node.x, z: node.z };
  }
  return {
    public: found.public ?? { x: 0, z: 0 },
    private: found.private ?? { x: 0, z: 0 },
    north: found.north ?? { x: 0, z: 0 },
  };
}

function plan(a: { x: number; z: number }, b: { x: number; z: number }) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function readCluster(record: PlacedCluster, zoneKind: AssignmentKind, doors: Lobbies, dna: ReturnType<typeof loadArchitecturalDnaDocument>, activities: ReturnType<typeof loadClientActivitiesDocument>): Cluster | null {
  const pair = isFinalClusterCategory(record.programId) ? record.programId : null;
  if (!pair) return null;
  const file = finalClusterMeshPath(pair, record.finishedClusterId);
  if (!existsSync(file)) return null;
  const body = JSON.parse(readFileSync(file, "utf8")) as { mesh?: { positions?: string; triangles?: number } };
  if (!body.mesh?.positions || !(body.mesh.triangles && body.mesh.triangles > 4)) return null;
  const posed = poseFinishedMesh(unpack(body.mesh.positions), record.transform);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < posed.length; index += 3) {
    const x = posed[index];
    const y = posed[index + 1];
    const z = posed[index + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const stored = readFinalClusterRecord(record.programId, record.finishedClusterId);
  const kinds = new Set<AssignmentKind>([zoneKind]);
  const archetypes: string[] = [];
  for (const tile of stored?.tiles ?? []) {
    if (KIND_OF.get(tile.archetypeId) === zoneKind && !archetypes.includes(tile.archetypeId)) archetypes.push(tile.archetypeId);
  }
  const scores = new Map<string, number>();
  for (const activity of activities.activities) {
    const hits = archetypes.flatMap((id) => {
      const profile = dna.profiles.find((item) => item.archetypeId === id && item.program === (activity.contexts[0] as TypologyId));
      if (!profile) return [];
      const result = compareTile(profile, activity);
      return result.applicable && result.universalPercent !== null ? [result.universalPercent] : [];
    });
    if (hits.length) scores.set(activity.id, hits.reduce((sum, value) => sum + value, 0) / hits.length);
  }
  const x = (minX + maxX) / 2;
  const y = (minY + maxY) / 2;
  const z = (minZ + maxZ) / 2;
  return {
    occupancyId: record.occupancyId,
    zoneId: record.zoneId,
    kinds,
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    x,
    y,
    z,
    volume: (maxX - minX) * (maxY - minY) * (maxZ - minZ),
    grade: minY < 8,
    publicFt: plan({ x, z }, doors.public),
    privateFt: plan({ x, z }, doors.private),
    dna: scores,
  };
}

function open(clusters: Cluster[], taken: Set<string>, kind: AssignmentKind) {
  return clusters.filter((cluster) => cluster.kinds.has(kind) && !taken.has(cluster.occupancyId));
}

function claim(chosen: Cluster[], taken: Set<string>, into: Map<string, string>, roomId: string, reason: string, reasons: Map<string, string>) {
  for (const cluster of chosen) {
    if (taken.has(cluster.occupancyId)) continue;
    taken.add(cluster.occupancyId);
    into.set(cluster.occupancyId, roomId);
    reasons.set(cluster.occupancyId, reason);
  }
}

function stacked(seed: Cluster[], pool: Cluster[]) {
  return pool.filter((cluster) => seed.some((base) => {
    if (base === cluster || Math.abs(base.y - cluster.y) < 6) return false;
    const overlapX = Math.min(base.max[0], cluster.max[0]) - Math.max(base.min[0], cluster.min[0]);
    const overlapZ = Math.min(base.max[2], cluster.max[2]) - Math.max(base.min[2], cluster.min[2]);
    const width = Math.min(base.max[0] - base.min[0], cluster.max[0] - cluster.min[0]);
    const depth = Math.min(base.max[2] - base.min[2], cluster.max[2] - cluster.min[2]);
    return width > 0 && depth > 0 && overlapX > width * 0.45 && overlapZ > depth * 0.45;
  }));
}

function nearest(pool: Cluster[], score: (cluster: Cluster) => number, count: number, spread: number) {
  const ranked = [...pool].sort((a, b) => score(a) - score(b));
  const first = ranked[0];
  if (!first) return [];
  const chosen = [first];
  for (const cluster of ranked.slice(1)) {
    if (chosen.length >= count) break;
    if (chosen.some((item) => plan(item, cluster) < spread && Math.abs(item.y - cluster.y) < 40)) chosen.push(cluster);
  }
  return chosen;
}

function mean(clusters: Cluster[]) {
  const count = clusters.length || 1;
  return {
    x: clusters.reduce((sum, cluster) => sum + cluster.x, 0) / count,
    y: clusters.reduce((sum, cluster) => sum + cluster.y, 0) / count,
    z: clusters.reduce((sum, cluster) => sum + cluster.z, 0) / count,
  };
}

function proposeRooms(clusters: Cluster[]) {
  const taken = new Set<string>();
  const rooms = new Map<string, string>();
  const reasons = new Map<string, string>();
  const give = (roomId: string, pool: Cluster[], count: number, spread: number, score: (cluster: Cluster) => number, reason: string) => {
    const picked = nearest(pool, score, count, spread);
    const extra = stacked(picked, pool);
    claim([...picked, ...extra], taken, rooms, roomId, reason, reasons);
    return [...picked, ...extra].filter((cluster) => rooms.get(cluster.occupancyId) === roomId);
  };

  give("public-lobby", open(clusters, taken, "lobby"), 4, 90, (cluster) => cluster.publicFt + (cluster.privateFt + 40 < cluster.publicFt ? 500 : 0) + (cluster.grade ? 0 : 80) - (cluster.dna.get("public-lobby") ?? 50) * 0.2, "Lobby volume nearer the public entrance than the private one.");
  give("private-staff-lobby", open(clusters, taken, "lobby"), 3, 70, (cluster) => cluster.privateFt + (cluster.publicFt + 40 < cluster.privateFt ? 200 : 0) + cluster.volume / 14000, "Lobby volume nearer the private entrance, kept smaller where the volumes allow it.");

  const water = give("waterfront-gathering", open(clusters, taken, "gathering"), 3, 50, (cluster) => -cluster.x + (cluster.grade ? 0 : 25), "Eastern edge, toward the bay.");
  const waterAt = mean(water);
  give("public-restaurant", open(clusters, taken, "gathering"), 2, 48, (cluster) => plan(cluster, waterAt) * 0.65 + cluster.publicFt * 0.35 + (cluster.grade ? 0 : 40), "Beside the waterfront gathering and closer to the public entrance.");
  give("staff-dining", open(clusters, taken, "gathering"), 1, 30, (cluster) => cluster.privateFt + (cluster.volume > 80000 ? 70 : 0) + cluster.x * 0.04, "Smaller gathering nearest the private entrance, off the water edge.");
  give("indoor-public-gathering", open(clusters, taken, "gathering"), 2, 55, (cluster) => -cluster.volume / 1000 + cluster.x * 0.35 + cluster.publicFt * 0.15, "Larger inland gathering volume, not on the water edge.");
  const exhibition = give("public-exhibition-gallery", open(clusters, taken, "gathering"), 2, 50, (cluster) => cluster.publicFt * 0.7 + Math.abs(cluster.x - waterAt.x) * 0.3, "Public gathering with a short path from the public entrance.");

  give("biological-research-lab", open(clusters, taken, "workspace"), 3, 55, (cluster) => -cluster.publicFt * 0.8 - cluster.privateFt * 0.2 + cluster.x * 0.15 - (cluster.y > 18 ? 12 : 0), "Workspace farthest from the public entrance.");
  const exhibitAt = mean(exhibition);
  give("prototyping-fabrication-lab", open(clusters, taken, "workspace"), 3, 50, (cluster) => plan(cluster, exhibitAt) + cluster.publicFt * 0.15, "Workspace nearest the exhibition volumes, still back from the public door.");
  const rest = open(clusters, taken, "workspace");
  const archSeed = [...rest].sort((a, b) => a.publicFt - b.publicFt)[0];
  const architecture = archSeed ? nearest(rest, (cluster) => plan(cluster, archSeed), 4, 75) : [];
  const productPool = rest.filter((cluster) => !architecture.includes(cluster));
  const product = nearest(productPool, (cluster) => plan(cluster, mean(architecture)), 4, 75);
  claim(architecture, taken, rooms, "architecture-design-studio", "A workspace group on the public side. The approved criteria match the product studio, so the two studios are split by position.", reasons);
  claim(product, taken, rooms, "product-design-studio", "The workspace group beside the architecture studios. The approved criteria do not distinguish the two studios.", reasons);
  const archAt = mean(architecture);
  const prodAt = mean(product);
  const hubAt = { x: (archAt.x + prodAt.x) / 2, y: (archAt.y + prodAt.y) / 2, z: (archAt.z + prodAt.z) / 2 };
  give("interdisciplinary-collaboration-hub", open(clusters, taken, "gathering"), 2, 50, (cluster) => plan(cluster, hubAt), "Gathering closest to the space between the architecture and product studio groups.");
  return { rooms, reasons };
}

function readOverrides(): Record<string, string | null> {
  if (!existsSync(FILE)) return {};
  try {
    const body = JSON.parse(readFileSync(FILE, "utf8")) as { overrides?: Record<string, string | null> };
    return body.overrides ?? {};
  } catch {
    return {};
  }
}

export function saveAssignmentOverride(occupancyId: string, roomId: string | null) {
  const overrides = readOverrides();
  overrides[occupancyId] = roomId;
  mkdirSync(path.dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify({ contract: "enclosure-program-assignment-v1", status: "proposed", appliedToSecondary: false, overrides }));
}

export function buildProgramAssignment(): ProgramAssignment {
  const assembly = selectedClusterAssembly();
  const activities = loadClientActivitiesDocument();
  const dna = loadArchitecturalDnaDocument();
  if (!assembly) {
    return { contract: "enclosure-program-assignment-v1", status: "proposed", appliedToSecondary: false, assemblyId: "", emptyZones: 0, rooms: [], clusters: [] };
  }
  const doors = lobbies(assembly.selectedNetworkId);
  const zoneKind = new Map(assembly.zones.map((zone) => [zone.id, zone.kind]));
  const clusters = assembly.occupancy.flatMap((record) => {
    const category = zoneKind.get(record.zoneId);
    if (category !== "lobby" && category !== "gathering" && category !== "workspace") return [];
    const cluster = readCluster(record, category, doors, dna, activities);
    return cluster ? [cluster] : [];
  });
  const occupied = new Set(assembly.occupancy.map((record) => record.zoneId));
  const emptyZones = assembly.zones.filter((zone) => !occupied.has(zone.id)).length;
  const proposed = proposeRooms(clusters);
  const overrides = readOverrides();
  const allowed = new Map(activities.activities.map((activity) => [activity.id, activity.contexts[0] as AssignmentKind]));
  const resolved: AssignmentCluster[] = clusters.map((cluster) => {
    const override = Object.prototype.hasOwnProperty.call(overrides, cluster.occupancyId) ? overrides[cluster.occupancyId] : undefined;
    let roomId = proposed.rooms.get(cluster.occupancyId) ?? null;
    let reason = proposed.reasons.get(cluster.occupancyId) ?? "No specific room. It stays in its category without a named assignment.";
    if (override !== undefined) {
      const kind = override ? allowed.get(override) : null;
      if (override === null || (kind && cluster.kinds.has(kind))) {
        roomId = override;
        reason = override ? "Moved by hand within the cluster's existing category." : "Cleared by hand. No specific room.";
      }
    }
    return {
      occupancyId: cluster.occupancyId,
      zoneId: cluster.zoneId,
      kinds: [...cluster.kinds],
      roomId,
      reason,
      min: cluster.min,
      max: cluster.max,
      centroid: [cluster.x, cluster.y, cluster.z],
    };
  });
  const rooms = activities.activities.map((activity) => ({
    id: activity.id,
    name: activity.name,
    kind: activity.contexts[0] as AssignmentKind,
    color: ROOM_COLORS[activity.id] ?? "#b7b2aa",
    count: resolved.filter((cluster) => cluster.roomId === activity.id).length,
  }));
  const proposal: ProgramAssignment = {
    contract: "enclosure-program-assignment-v1",
    status: "proposed",
    appliedToSecondary: false,
    assemblyId: assembly.assemblyId,
    emptyZones,
    rooms,
    clusters: resolved,
  };
  mkdirSync(path.dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify({ ...proposal, overrides }));
  return proposal;
}
