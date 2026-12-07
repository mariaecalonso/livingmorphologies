import { readFileSync, writeFileSync } from "node:fs";
import { finalClusterMeshPath } from "@/lib/skill4/final-cluster-placement";
import { readClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { poseFinishedMesh } from "@/lib/skill5/placed-cluster";

const manifest = JSON.parse(readFileSync("data/interpretation/presentation/a07-consolidation.json", "utf8")) as {
  parts: { files?: string[] }[];
};
const files = manifest.parts.flatMap((part) => part.files ?? []).filter((file) => file.endsWith(".obj"));
const minX = -80;
const maxX = 280;
const minZ = -600;
const maxZ = 220;
const cell = 6;
const nx = Math.ceil((maxX - minX) / cell);
const nz = Math.ceil((maxZ - minZ) / cell);
const plan = new Uint8Array(nx * nz);

function mark(x: number, z: number) {
  const ix = Math.floor((x - minX) / cell);
  const iz = Math.floor((z - minZ) / cell);
  if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) return;
  plan[ix + nx * iz] = 1;
}

for (const file of files) {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.startsWith("v ")) continue;
    const part = line.trim().split(/\s+/);
    mark(Number(part[1]), Number(part[3]));
  }
}

function unpack(value: string) {
  const bytes = Buffer.from(value, "base64");
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return new Float32Array(copy);
}

const assembly = readClusterAssembly("A07");
if (!assembly) throw new Error("A07 missing");
const labels = [];
for (const record of assembly.occupancy) {
  const file = finalClusterMeshPath(record.programId, record.finishedClusterId);
  let x = record.transform.x;
  let z = record.transform.z;
  try {
    const body = JSON.parse(readFileSync(file, "utf8")) as { mesh?: { positions?: string } };
    if (body.mesh?.positions) {
      const posed = poseFinishedMesh(unpack(body.mesh.positions), record.transform);
      let sx = 0;
      let sz = 0;
      let n = 0;
      const step = Math.max(3, Math.floor(posed.length / 600) * 3);
      for (let index = 0; index < posed.length; index += step) {
        sx += posed[index];
        sz += posed[index + 2];
        n += 1;
      }
      if (n) {
        x = sx / n;
        z = sz / n;
      }
    }
  } catch {
    // Keep the placement point when the mesh file is missing.
  }
  const short = record.occupancyId.replace("occ-", "");
  labels.push({ id: short, program: record.programId, x: Math.round(x), z: Math.round(z) });
}

const rows: string[] = [];
for (let iz = 0; iz < nz; iz += 1) {
  let row = "";
  for (let ix = 0; ix < nx; ix += 1) row += plan[ix + nx * iz] ? "1" : "0";
  rows.push(row);
}
writeFileSync("data/interpretation/reformed/studio-block/cluster-plan.json", JSON.stringify({ minX, maxX, minZ, maxZ, cell, nx, nz, rows, labels }));
console.log(`cells ${nx}x${nz}, labels ${labels.length}, files ${files.length}`);
