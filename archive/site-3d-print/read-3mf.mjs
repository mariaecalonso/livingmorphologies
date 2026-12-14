import JSZip from "jszip";
import { readFileSync, writeFileSync } from "node:fs";

const z = await JSZip.loadAsync(readFileSync("C:/Users/renat/AppData/Local/Temp/living-morphologies-site-models/B-4-plates-1-96/Bambu-P1S-four-plates.3mf"));
const dir = "C:/Users/renat/AppData/Local/Temp/living-morphologies-site-models/B-4-plates-1-96/slice-preview";
for (const name of ["Metadata/plate_1.png", "Metadata/plate_2.png", "Metadata/plate_3.png", "Metadata/plate_4.png", "Metadata/top_1.png", "Metadata/top_2.png", "Metadata/top_3.png", "Metadata/top_4.png"]) {
  const buf = await z.file(name).async("nodebuffer");
  writeFileSync(`${dir}/${name.split("/")[1]}`, buf);
  console.log(name, buf.length);
}
const cfg = await z.file("Metadata/model_settings.config").async("string");
const plates = [...cfg.matchAll(/<plate>([\s\S]*?)<\/plate>/g)];
console.log("plates", plates.length);
for (const plate of plates) {
  const meta = [...plate[1].matchAll(/<metadata key="([^"]+)" value="([^"]*)"/g)].map((match) => `${match[1]}=${match[2]}`);
  const objects = [...plate[1].matchAll(/object_id="(\d+)"/g)].map((match) => match[1]);
  console.log(meta.join(" | "), "objects", objects.join(","));
}
