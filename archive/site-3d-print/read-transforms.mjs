import JSZip from "jszip";
import { readFileSync } from "node:fs";

const file = "C:/Users/renat/AppData/Local/Temp/living-morphologies-site-models/B-4-plates-1-96/Bambu-P1S-four-plates.3mf";
const zip = await JSZip.loadAsync(readFileSync(file));
const model = await zip.file("3D/3dmodel.model").async("string");
const items = [...model.matchAll(/<item[^>]*transform="([^"]+)"[^>]*objectid="(\d+)"|<item[^>]*objectid="(\d+)"[^>]*transform="([^"]+)"/g)];
console.log("items", items.length);
for (const item of items) console.log(item[0].slice(0, 240));
console.log("--- build snippet ---");
const build = model.indexOf("<build");
console.log(model.slice(build, build + 1800));
