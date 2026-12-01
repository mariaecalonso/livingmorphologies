/**
 * Planar fallback for the slits whose closing did not produce a solid.
 * Usage: npx tsx scripts/slit-planar.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";

const ROOT = process.cwd();
const OUT = path.join(ROOT, "data/interpretation/reformed/studio-block/S2g-fuse-interior-v3-joined");
const UNIONS = path.join(ROOT, "data/interpretation/unions.json");
const IDS = ["J03", "J06", "J07"];

function clearPlane(value: number) {
  for (const plane of [4, 12, 24]) if (Math.abs(value - plane) < 0.08) return plane + 0.15;
  return value;
}

function readObj(file: string) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1]) - 1, Number(part[2]) - 1, Number(part[3]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function writeObj(file: string, positions: Float32Array, indices: Uint32Array) {
  const lines: string[] = [];
  for (let index = 0; index < positions.length; index += 3) lines.push(`v ${positions[index]} ${positions[index + 1]} ${positions[index + 2]}`);
  for (let index = 0; index < indices.length; index += 3) lines.push(`f ${indices[index] + 1} ${indices[index + 1] + 1} ${indices[index + 2] + 1}`);
  writeFileSync(file, `${lines.join("\n")}\n`);
}

function loftOf(loft: { filletRadius: number; overlap: number; sections: { z: number; x1: number; x2: number; top: number }[] }) {
  const sections = [...loft.sections].sort((a, b) => a.z - b.z);
  const rings = sections.map((section) => {
    const x1 = section.x1 - loft.overlap;
    const x2 = section.x2 + loft.overlap;
    const top = clearPlane(section.top);
    const radius = loft.filletRadius;
    if (radius < 0.05) return [[x1, 0], [x1, top], [x2, top], [x2, 0]] as [number, number][];
    const left = (theta: number): [number, number] => [x1 - radius + radius * Math.cos(theta), radius + radius * Math.sin(theta)];
    const right = (theta: number): [number, number] => [x2 + radius + radius * Math.cos(theta), radius + radius * Math.sin(theta)];
    return [left(-Math.PI / 2), left(-Math.PI / 3), left(-Math.PI / 6), left(0), [x1, top], [x2, top], right(Math.PI), right(Math.PI * 7 / 6), right(Math.PI * 4 / 3), right(Math.PI * 3 / 2)] as [number, number][];
  });
  const count = rings[0].length;
  const positions: number[] = [];
  const indices: number[] = [];
  rings.forEach((ring, sectionIndex) => ring.forEach(([x, y]) => positions.push(x, clearPlane(y), sections[sectionIndex].z)));
  const at = (sectionIndex: number, point: number) => sectionIndex * count + point;
  for (let sectionIndex = 0; sectionIndex < rings.length - 1; sectionIndex += 1) {
    for (let point = 0; point < count; point += 1) {
      const next = (point + 1) % count;
      const a = at(sectionIndex, point), b = at(sectionIndex, next), c = at(sectionIndex + 1, next), d = at(sectionIndex + 1, point);
      indices.push(a, c, b, a, d, c);
    }
  }
  for (let point = 1; point < count - 1; point += 1) indices.push(0, point, point + 1);
  const last = (rings.length - 1) * count;
  for (let point = 1; point < count - 1; point += 1) indices.push(last, last + point + 1, last + point);
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

async function main() {
  const book = JSON.parse(readFileSync(UNIONS, "utf8")) as { unions: { id: string; applied?: boolean; droppedReason?: string; method?: string; status?: string; lofts?: { filletRadius: number; overlap: number; sections: { z: number; x1: number; x2: number; top: number }[] }[] }[] };
  const wasm = await loadBooleanKernel();
  const bodyMesh = readObj(path.join(OUT, "component-01.obj"));
  const batch = [wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: bodyMesh.positions, triVerts: bodyMesh.indices }))];
  for (const id of IDS) {
    const join = book.unions.find((item) => item.id === id);
    const loft = join?.lofts?.[0];
    if (!join || !loft) throw new Error(`${id} has no planar loft`);
    const mesh = loftOf(loft);
    const bridge = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    console.log(`${id} planar ${bridge.status()} ${bridge.volume().toFixed(1)}`);
    if (bridge.volume() < 0) throw new Error(`${id} winding`);
    writeFileSync(path.join(OUT, "bridges", `bridge-${id}.obj`), "");
    const lines: string[] = [];
    for (let index = 0; index < mesh.positions.length; index += 3) lines.push(`v ${mesh.positions[index]} ${mesh.positions[index + 1]} ${mesh.positions[index + 2]}`);
    for (let index = 0; index < mesh.indices.length; index += 3) lines.push(`f ${mesh.indices[index] + 1} ${mesh.indices[index + 1] + 1} ${mesh.indices[index + 2] + 1}`);
    writeFileSync(path.join(OUT, "bridges", `bridge-${id}.obj`), `${lines.join("\n")}\n`);
    batch.push(bridge);
    join.method = "planar-slit";
    join.status = "proposed";
    join.applied = true;
    delete join.droppedReason;
  }
  const united = wasm.Manifold.union(batch as never);
  console.log(`slits ${united.status()} ${united.volume().toFixed(1)}`);
  if (united.status() !== "NoError") throw new Error(united.status());
  const raw = united.getMesh();
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    positions[index * 3] = raw.vertProperties[index * stride];
    positions[index * 3 + 1] = raw.vertProperties[index * stride + 1];
    positions[index * 3 + 2] = raw.vertProperties[index * stride + 2];
  }
  const lines: string[] = [];
  for (let index = 0; index < positions.length; index += 3) lines.push(`v ${positions[index]} ${positions[index + 1]} ${positions[index + 2]}`);
  for (let index = 0; index < raw.triVerts.length; index += 3) lines.push(`f ${raw.triVerts[index] + 1} ${raw.triVerts[index + 1] + 1} ${raw.triVerts[index + 2] + 1}`);
  writeFileSync(path.join(OUT, "component-01.obj"), `${lines.join("\n")}\n`);
  writeFileSync(UNIONS, `${JSON.stringify(book, null, 2)}\n`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
