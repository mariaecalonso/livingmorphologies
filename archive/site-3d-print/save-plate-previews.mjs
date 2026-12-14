import JSZip from "jszip";
import { readFileSync, writeFileSync } from "node:fs";

const root = "C:/Users/renat/AppData/Local/Temp/living-morphologies-site-models/B-4-plates-1-96";
const zip = await JSZip.loadAsync(readFileSync(`${root}/Bambu-P1S-four-plates.3mf`));
const names = ["southwest", "southeast", "northwest", "northeast"];
for (let index = 0; index < 4; index += 1) {
  const png = await zip.file(`Metadata/plate_${index + 1}.png`).async("nodebuffer");
  writeFileSync(`${root}/slice-preview/plate-${index + 1}-${names[index]}.png`, png);
  console.log(index + 1, names[index], png.length);
}
const report = JSON.parse(readFileSync(`${root}/option-b-report.json`, "utf8"));
report.bambu = {
  project: `${root}/Bambu-P1S-four-plates.3mf`,
  printer: "Bambu Lab P1S 0.4 nozzle",
  process: "0.20mm Standard",
  filament: "Bambu PLA Basic",
  plates: ["Southwest", "Southeast", "Northwest", "Northeast"],
  sliceCheck: "Success, four plates, no plate warnings",
};
writeFileSync(`${root}/option-b-report.json`, JSON.stringify(report, null, 2));
