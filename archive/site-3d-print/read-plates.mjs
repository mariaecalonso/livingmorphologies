import JSZip from "jszip";
import { readFileSync } from "node:fs";

const file = "C:/Users/renat/AppData/Local/Temp/living-morphologies-site-models/B-4-plates-1-96/Bambu-P1S-four-plates.3mf";
const z = await JSZip.loadAsync(readFileSync(file));
const cfg = await z.file("Metadata/model_settings.config").async("string");
const objects = [...cfg.matchAll(/<object id="(\d+)">[\s\S]*?<metadata key="name" value="([^"]+)"/g)].map((match) => ({ id: match[1], name: match[2] }));
console.log("objects");
for (const object of objects) console.log(object.id, object.name);
const plates = [...cfg.matchAll(/<plate>([\s\S]*?)<\/plate>/g)];
console.log("plates", plates.length);
plates.forEach((plate, index) => {
  const id = plate[1].match(/plater_id" value="(\d+)"/);
  const name = plate[1].match(/plater_name" value="([^"]*)"/);
  const objectsOnPlate = [...plate[1].matchAll(/object_id="(\d+)"/g)].map((match) => match[1]);
  console.log("plate", id && id[1], "name", name && name[1], "objects", objectsOnPlate.join(","));
});
plates.forEach((plate) => {
  const id = plate[1].match(/plater_id" value="(\d+)"/);
  const objectId = plate[1].match(/object_id" value="(\d+)"/);
  const object = objects.find((item) => item.id === (objectId && objectId[1]));
  console.log("plate", id && id[1], "object", objectId && objectId[1], object && object.name);
});
