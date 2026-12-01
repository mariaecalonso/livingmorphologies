import { mkdirSync, readFileSync, writeFileSync, openSync, writeSync, closeSync } from "node:fs";
import { readPlacedMesh } from "@/lib/interpretation/engine/source-mesh";
import { buildMultiProfileOverhead, LOBBY_LOFT_CONTRACT, LOBBY_LOFT_PARAMETERS } from "@/lib/interpretation/lobby/multi-profile-overhead";

const LOBBY = ["occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z15--1h"];
const NEIGHBORS = ["occ-z16--1u", "occ-z16--1z", "occ-z16--21", "occ-z17--2b"];
const pockets = JSON.parse(readFileSync("C:/Users/renat/AppData/Local/Temp/lobby-resolution/pockets.json", "utf8")).pockets as Array<{
  id: string;
  areaSf: number;
  centroid: [number, number];
  ring: Array<[number, number]>;
}>;
const spaces = [...pockets].sort((left, right) => right.areaSf - left.areaSf).slice(0, 3);
const names = ["P1", "P2", "P3"];
const labeled = spaces.map((pocket, index) => ({ id: names[index], ring: pocket.ring, centroid: pocket.centroid, areaSf: pocket.areaSf }));

function extend(from: [number, number], toward: [number, number], distance: number): [number, number] {
  const dx = from[0] - toward[0];
  const dz = from[1] - toward[1];
  const length = Math.hypot(dx, dz) || 1;
  return [from[0] + (dx / length) * distance, from[1] + (dz / length) * distance];
}

const ordered = [...labeled].sort((left, right) => left.centroid[1] - right.centroid[1]);
const spine = [
  extend(ordered[0].centroid, ordered[1].centroid, 26),
  ...ordered.map((pocket) => pocket.centroid),
  extend(ordered[2].centroid, ordered[1].centroid, 30),
];

const samples: Array<{ x: number; y: number; z: number }> = [];
for (const id of [...LOBBY, ...NEIGHBORS]) {
  const mesh = readPlacedMesh(id);
  if (!mesh) throw new Error(`Missing ${id}`);
  const lobby = LOBBY.includes(id);
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const ia = mesh.indices[triangle] * 3;
    const ib = mesh.indices[triangle + 1] * 3;
    const ic = mesh.indices[triangle + 2] * 3;
    const ax = mesh.positions[ia];
    const ay = mesh.positions[ia + 1];
    const az = mesh.positions[ia + 2];
    const bx = mesh.positions[ib];
    const by = mesh.positions[ib + 1];
    const bz = mesh.positions[ib + 2];
    const cx = mesh.positions[ic];
    const cy = mesh.positions[ic + 1];
    const cz = mesh.positions[ic + 2];
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-6 || ny / length < 0.42) continue;
    const x = (ax + bx + cx) / 3;
    const y = (ay + by + cy) / 3;
    const z = (az + bz + cz) / 3;
    if (y < 8) continue;
    if (!lobby && (x < -70 || x > 80 || z < -600 || z > -400)) continue;
    samples.push({ x, y, z });
  }
}

const built = buildMultiProfileOverhead({
  samples,
  pockets: labeled,
  spine,
});
if (built.status !== "ready" || !built.overhead) {
  console.error(built.reason);
  process.exit(1);
}

const dir = "C:\\Users\\renat\\AppData\\Local\\Temp\\lobby-architecture";
mkdirSync(dir, { recursive: true });
const record = {
  contract: LOBBY_LOFT_CONTRACT,
  status: "provisional",
  approved: false,
  acceptedModel: false,
  experiment: true,
  method: "Multi-profile loft. Profiles are sampled across the spine through P1, P2, and P3 and pinned to the existing upper surfaces, including the facing biology surfaces. loftSectionRings builds the station strip and the closing seam is removed. The same grid is solved for the Catmull-Clark limit and subdivided, then thickened, tapering to the source.",
  parameters: LOBBY_LOFT_PARAMETERS,
  assumptions: {
    pockets: "The three largest measured open floors are P1, P2, and P3. The six niches stay outside the profile span.",
    spine: "A provisional spine runs through the three centroids and extends past the outer pockets so the end profiles land on the solids.",
    supports: "Existing supports stay on the source meshes. No new supports are generated.",
    glazing: "No glazing in this pass. The previous flat panels were not framed by the morphology.",
    neighbors: "Biology upper surfaces within the lobby bounds are attachment samples. Hub and Product Design continuity remains the lobby surface already in those zones.",
  },
  result: {
    stations: built.stations,
    samples: built.sampleCount,
    ruledTriangles: built.ruled?.triangles ?? 0,
    yMin: Number(built.yMin.toFixed(2)),
    yMax: Number(built.yMax.toFixed(2)),
    rimDriftFt: Number(built.rimDriftFt.toFixed(2)),
    belowClearance: built.belowClearance,
    limitError: built.limitError,
    limitReverted: built.limitReverted,
    sourceSamples: samples.length,
  },
  spine,
  pockets: labeled.map((pocket) => ({ id: pocket.id, centroid: pocket.centroid, areaSf: pocket.areaSf })),
  profiles: built.profiles,
  unresolved: [
    "Void outer shell is unverified. This experiment is not accepted.",
    "The spine is a provisional assumption through the three measured centroids.",
    "Selective glazing is unresolved in this pass.",
  ],
};
writeFileSync(`${dir}\\record.json`, JSON.stringify({ ...record, profiles: undefined }, null, 2));
writeFileSync("c:/Users/renat/livingmorphologies-main/data/interpretation/lobby-loft-provisional.json", JSON.stringify(record));

const pack = (name: string, positions: Float32Array, indices: Uint32Array, fd: number) => {
  const nameBytes = Buffer.from(name);
  const header = Buffer.alloc(16);
  header.writeUInt32LE(nameBytes.length, 0);
  header.writeUInt32LE(positions.length / 3, 4);
  header.writeUInt32LE(indices.length, 8);
  writeSync(fd, header);
  writeSync(fd, nameBytes);
  writeSync(fd, Buffer.alloc((4 - (nameBytes.length % 4)) % 4));
  writeSync(fd, Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength));
  writeSync(fd, Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength));
};
const fd = openSync(`${dir}\\arch.bin`, "w");
writeSync(fd, Buffer.alloc(4));
pack("overhead", built.overhead.positions, built.overhead.indices, fd);
pack("glass", new Float32Array(0), new Uint32Array(0), fd);
const count = Buffer.alloc(4);
count.writeUInt32LE(2, 0);
writeSync(fd, count, 0, 4, 0);
closeSync(fd);
console.log(JSON.stringify(record.result));
