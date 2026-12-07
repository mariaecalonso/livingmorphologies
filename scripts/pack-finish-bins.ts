/** Pack the finished studio meshes so the viewer does not parse OBJ text on request. */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const MANIFEST = "data/interpretation/presentation/a07-consolidation.json";
const OUT = "data/interpretation/presentation/cache";

function packObj(file: string) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1].split("/")[0]) - 1, Number(part[2].split("/")[0]) - 1, Number(part[3].split("/")[0]) - 1);
    }
  }
  const positionBytes = Float32Array.from(positions);
  const indexBytes = Uint32Array.from(indices);
  const out = Buffer.alloc(8 + positionBytes.byteLength + indexBytes.byteLength);
  out.writeUInt32LE(positionBytes.length / 3, 0);
  out.writeUInt32LE(indexBytes.length, 4);
  Buffer.from(positionBytes.buffer, positionBytes.byteOffset, positionBytes.byteLength).copy(out, 8);
  Buffer.from(indexBytes.buffer, indexBytes.byteOffset, indexBytes.byteLength).copy(out, 8 + positionBytes.byteLength);
  return out;
}

const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { parts: { id: string; files: string[] }[] };
const studio = manifest.parts.find((part) => part.id === "studio");
if (!studio) throw new Error("studio part missing");
studio.files = studio.files.map((file) => {
  const id = file.match(/component-(\d+)/)?.[1];
  if (!id) throw new Error(file);
  const bin = `${OUT}/studio-finish-${id}.bin`;
  writeFileSync(bin, packObj(file));
  console.log(`${id} ${bin}`);
  return bin;
});
writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
console.log("packed");
