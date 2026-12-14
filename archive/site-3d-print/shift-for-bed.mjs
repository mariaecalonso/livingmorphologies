import { readFileSync, writeFileSync } from "node:fs";

const folder = "C:/Users/renat/AppData/Local/Temp/living-morphologies-site-models/B-4-plates-1-96";
const names = ["tile-r0-c0", "tile-r1-c0", "tile-r0-c1", "tile-r1-c1"];
const dx = 20;
const dy = 12;

for (const name of names) {
  const data = readFileSync(`${folder}/${name}.stl`);
  const out = Buffer.from(data);
  const count = out.readUInt32LE(80);
  for (let i = 0; i < count; i += 1) {
    const at = 84 + i * 50;
    for (let v = 0; v < 3; v += 1) {
      const p = at + 12 + v * 12;
      out.writeFloatLE(out.readFloatLE(p) + dx, p);
      out.writeFloatLE(out.readFloatLE(p + 4) + dy, p + 4);
    }
  }
  writeFileSync(`${folder}/slice-preview/${name}-bed.stl`, out);
  console.log(name, count);
}
