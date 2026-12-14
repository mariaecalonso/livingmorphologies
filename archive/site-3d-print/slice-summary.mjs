import { readFileSync, readdirSync } from "node:fs";

const root = "C:/Users/renat/AppData/Local/Temp/living-morphologies-site-models";
for (const folder of ["A-4-plates-1-64", "C-6-plates-1-64", "D-9-plates-1-64"]) {
  const result = JSON.parse(readFileSync(`${root}/${folder}/slice-check/result.json`, "utf8"));
  const gcode = readdirSync(`${root}/${folder}/slice-check`).filter((name) => name.endsWith(".gcode"));
  console.log(folder, result.error_string, "code", result.return_code, "gcode", gcode.length);
  for (const plate of result.sliced_plates) {
    const object = plate.objects[0];
    const box = object.bbox;
    console.log(`  plate ${plate.id} ${object.name} ${box.width.toFixed(0)}x${box.depth.toFixed(0)}x${box.height.toFixed(1)} at ${box.x.toFixed(1)},${box.y.toFixed(1)} warn=${plate.warning_message || "none"}`);
  }
}
