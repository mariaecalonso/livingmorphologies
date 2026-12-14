import JSZip from "jszip";
import { readFileSync } from "node:fs";
const zip = await JSZip.loadAsync(readFileSync("C:/Users/renat/AppData/Local/Temp/living-morphologies-site-models/A-4-plates-1-64/Bambu-P1S-A.3mf"));
const cfg = await zip.file("Metadata/model_settings.config").async("string");
for (const match of cfg.matchAll(/key="name" value="([^"]+)"/g)) console.log(match[1]);
console.log("plates", [...cfg.matchAll(/<plate>/g)].length);
