/**
 * Confirms the studio mesh covers the ten component bounds, then writes
 * exact binary copies for the presentation view. Source OBJs are not changed.
 */
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";

const root = process.cwd();
const studioFile = "data/interpretation/reformed/studio-block/S2g-final-v2/component-01.obj";
const catalogFile = "data/interpretation/reformed/studio-block/S2g-fuse-interior-v3-joined/components.json";
const manifestFile = "data/interpretation/presentation/a07-consolidation.json";
const cacheDir = path.join(root, "data/interpretation/presentation/cache");

type Box = { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };
type Mesh = { positions: Float32Array; indices: Uint32Array };

function pack(mesh: Mesh) {
  const out = Buffer.alloc(8 + mesh.positions.byteLength + mesh.indices.byteLength);
  out.writeUInt32LE(mesh.positions.length / 3, 0);
  out.writeUInt32LE(mesh.indices.length, 4);
  Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength).copy(out, 8);
  Buffer.from(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength).copy(out, 8 + mesh.positions.byteLength);
  return out;
}

function readObj(file: string): Promise<Mesh & { verticesIn: number[] }> {
  const catalog = JSON.parse(readFileSync(path.join(root, catalogFile), "utf8")) as { components: { number: number; bounds: Box }[] };
  const boxes = catalog.components.map((item) => item.bounds);
  const hits = boxes.map(() => 0);
  const positions: number[] = [];
  const indices: number[] = [];
  return new Promise((resolve, reject) => {
    const stream = readline.createInterface({ input: createReadStream(path.join(root, file)), crlfDelay: Infinity });
    stream.on("line", (line) => {
      if (line.startsWith("v ")) {
        const part = line.split(/\s+/);
        const x = Number(part[1]);
        const y = Number(part[2]);
        const z = Number(part[3]);
        positions.push(x, y, z);
        for (let index = 0; index < boxes.length; index += 1) {
          const box = boxes[index];
          if (x >= box.minX - 1 && x <= box.maxX + 1 && y >= box.minY - 1 && y <= box.maxY + 1 && z >= box.minZ - 1 && z <= box.maxZ + 1) hits[index] += 1;
        }
      } else if (line.startsWith("f ")) {
        const part = line.trim().split(/\s+/);
        const corner = (token: string) => Number(token.split("/")[0]) - 1;
        if (part.length >= 4) indices.push(corner(part[1]), corner(part[2]), corner(part[3]));
      }
    });
    stream.on("close", () => resolve({ positions: Float32Array.from(positions), indices: Uint32Array.from(indices), verticesIn: hits }));
    stream.on("error", reject);
  });
}

function readSmallObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(path.join(root, file), "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      const corner = (token: string) => Number(token.split("/")[0]) - 1;
      indices.push(corner(part[1]), corner(part[2]), corner(part[3]));
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function readJsonMesh(file: string): Mesh {
  const body = JSON.parse(readFileSync(path.join(root, file), "utf8")) as { positions: string; indices: string };
  const positions = Buffer.from(body.positions, "base64");
  const indices = Buffer.from(body.indices, "base64");
  return {
    positions: new Float32Array(positions.buffer, positions.byteOffset, positions.byteLength / 4),
    indices: new Uint32Array(indices.buffer, indices.byteOffset, indices.byteLength / 4),
  };
}

async function main() {
const catalog = JSON.parse(readFileSync(path.join(root, catalogFile), "utf8")) as { components: { number: number; occupancyIds: string[]; faces: number; bounds: Box }[] };
const studio = await readObj(studioFile);
const coverage = catalog.components.map((item, index) => ({
  component: item.number,
  placements: item.occupancyIds.length,
  catalogFaces: item.faces,
  verticesInside: studio.verticesIn[index],
}));
const missed = coverage.filter((item) => item.verticesInside < 500);
console.log(JSON.stringify({
  studioVertices: studio.positions.length / 3,
  studioFaces: studio.indices.length / 3,
  components: coverage.length,
  placements: coverage.reduce((sum, item) => sum + item.placements, 0),
  missed,
}, null, 2));
if (missed.length) throw new Error("Studio mesh does not cover every component box.");

mkdirSync(cacheDir, { recursive: true });
const written: { id: string; source: string; cache: string; bytes: number; faces: number }[] = [];
function save(id: string, source: string, mesh: Mesh) {
  const cache = `data/interpretation/presentation/cache/${id}.bin`;
  const bytes = pack(mesh);
  writeFileSync(path.join(root, cache), bytes);
  written.push({ id, source, cache, bytes: bytes.byteLength, faces: mesh.indices.length / 3 });
}
save("studio", studioFile, studio);
save("floor", "data/interpretation/reformed/building/floor-F5a.obj", readSmallObj("data/interpretation/reformed/building/floor-F5a.obj"));

const manifest = JSON.parse(readFileSync(path.join(root, manifestFile), "utf8")) as {
  parts: { id: string; files: string[]; source?: string }[];
  floor: { file: string; source?: string };
};
for (const part of manifest.parts) {
  if (part.id === "studio") continue;
  const source = part.source ?? part.files[0];
  const mesh = source.endsWith(".json") ? readJsonMesh(source) : readSmallObj(source);
  if (part.files.length > 1) {
    const positions: number[] = [];
    const indices: number[] = [];
    let offset = 0;
    for (const file of part.files) {
      const piece = readSmallObj(part.source ? file : file);
      for (let index = 0; index < piece.positions.length; index += 1) positions.push(piece.positions[index]);
      for (let index = 0; index < piece.indices.length; index += 1) indices.push(piece.indices[index] + offset);
      offset += piece.positions.length / 3;
    }
    save(part.id, part.files.join(" + "), { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) });
  } else {
    save(part.id, source, mesh);
  }
}

const next = {
  ...manifest,
  geometryAuthority: "Each cached mass is the working presentation mesh. occupancyIds and source paths are provenance. Original cluster meshes and the detailed OBJs stay in place.",
  simplification: "None. Caches are the same triangles in the existing packed binary. Quadric reduction was not run.",
  floor: { ...manifest.floor, source: manifest.floor.source ?? manifest.floor.file, file: "data/interpretation/presentation/cache/floor.bin" },
  parts: manifest.parts.map((part) => ({
    ...part,
    source: part.files.length > 1 ? part.files.join(" + ") : (part.source ?? part.files[0]),
    files: [`data/interpretation/presentation/cache/${part.id}.bin`],
  })),
  cache: written.map((item) => ({
    ...item,
    sourceBytes: existsSync(path.join(root, item.source)) ? statSync(path.join(root, item.source)).size : null,
  })),
};
writeFileSync(path.join(root, manifestFile), `${JSON.stringify(next, null, 2)}\n`);
console.log(JSON.stringify(next.cache, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
