import JSZip from "jszip";
import { readFileSync, writeFileSync } from "node:fs";

const file = "C:/Users/renat/AppData/Local/Temp/living-morphologies-site-models/B-4-plates-1-96/Bambu-P1S-four-plates.3mf";
const zip = await JSZip.loadAsync(readFileSync(file));
let model = await zip.file("3D/3dmodel.model").async("string");
const place = {
  6: "-0.50023 1.00001 0",
  8: "306.69976 1.00001 0",
  2: "-0.50023 -307.69998 0",
  4: "306.69976 -307.69998 0",
};
for (const [id, translation] of Object.entries(place)) {
  const pattern = new RegExp(`(<item objectid="${id}"[^>]*transform="1 0 0 0 1 0 0 0 1 )[^"]+(")`);
  if (!pattern.test(model)) throw new Error(`missing object ${id}`);
  model = model.replace(pattern, `$1${translation}$2`);
}
zip.file("3D/3dmodel.model", model);
writeFileSync(file, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
console.log("transforms updated");
