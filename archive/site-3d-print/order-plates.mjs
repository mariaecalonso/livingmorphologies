import JSZip from "jszip";
import { readFileSync, writeFileSync } from "node:fs";

const file = "C:/Users/renat/AppData/Local/Temp/living-morphologies-site-models/B-4-plates-1-96/Bambu-P1S-four-plates.3mf";
const zip = await JSZip.loadAsync(readFileSync(file));
let cfg = await zip.file("Metadata/model_settings.config").async("string");
const plates = [...cfg.matchAll(/<plate>[\s\S]*?<\/plate>/g)].map((match) => match[0]);
const order = [3, 4, 1, 2];
const titles = ["Southwest", "Southeast", "Northwest", "Northeast"];
const renamed = order.map((oldIndex, index) => {
  let block = plates[oldIndex - 1];
  block = block.replace(/plater_id" value="\d+"/, `plater_id" value="${index + 1}"`);
  block = block.replace(/plater_name" value="[^"]*"/, `plater_name" value="${titles[index]}"`);
  block = block.replace(/plate_no_light_\d+/g, `plate_no_light_${index + 1}`);
  block = block.replace(/plate_\d+/g, `plate_${index + 1}`);
  block = block.replace(/top_\d+/g, `top_${index + 1}`);
  block = block.replace(/pick_\d+/g, `pick_${index + 1}`);
  return block;
});
cfg = cfg.replace(/<plate>[\s\S]*<\/plate>/, renamed.join("\n"));
const objectNames = {
  "tile-r0-c0-bed.stl": "Southwest",
  "tile-r0-c1-bed.stl": "Southeast",
  "tile-r1-c0-bed.stl": "Northwest",
  "tile-r1-c1-bed.stl": "Northeast",
};
for (const [from, to] of Object.entries(objectNames)) cfg = cfg.replaceAll(`value="${from}"`, `value="${to}"`);
zip.file("Metadata/model_settings.config", cfg);

const files = Object.keys(zip.files).filter((name) => name.startsWith("Metadata/") && name.endsWith(".png"));
const holding = new Map();
for (const name of files) holding.set(name, await zip.file(name).async("nodebuffer"));
for (const name of files) zip.remove(name);
for (const [name, data] of holding) {
  const next = name.replace(/(plate_no_light_|plate_|top_|pick_)(\d+)/, (_, prefix, number) => {
    const mapped = order.indexOf(Number(number)) + 1;
    return mapped ? `${prefix}${mapped}` : _;
  });
  zip.file(next, data);
}
writeFileSync(file, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
console.log("rewritten", (await JSZip.loadAsync(readFileSync(file))).file("Metadata/model_settings.config") ? "ok" : "missing");
