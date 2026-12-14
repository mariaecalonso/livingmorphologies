import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = "C:/Program Files/Bambu Studio/resources/profiles/BBL";
const index = new Map();
for (const folder of ["machine", "process", "filament"]) {
  for (const name of readdirSync(join(root, folder))) {
    if (!name.endsWith(".json")) continue;
    const path = join(root, folder, name);
    const json = JSON.parse(readFileSync(path, "utf8"));
    index.set(json.name || name.replace(/\.json$/, ""), { path, json });
  }
}

function flat(name) {
  const seen = new Set();
  const chain = [];
  let current = name;
  while (current && !seen.has(current)) {
    seen.add(current);
    const found = index.get(current);
    if (!found) throw new Error(`missing profile ${current}`);
    chain.unshift(found.json);
    current = found.json.inherits;
  }
  const out = {};
  for (const layer of chain) {
    for (const [key, value] of Object.entries(layer)) {
      if (key === "inherits" || key === "from" || key === "instantiation") continue;
      out[key] = value;
    }
  }
  return out;
}

const outDir = "C:/Users/renat/AppData/Local/Temp/living-morphologies-site-models/B-4-plates-1-96/slice-preview";
writeFileSync(`${outDir}/p1s-machine.json`, JSON.stringify(flat("Bambu Lab P1S 0.4 nozzle")));
writeFileSync(`${outDir}/p1s-process.json`, JSON.stringify(flat("0.20mm Standard @BBL X1C")));
writeFileSync(`${outDir}/p1s-pla.json`, JSON.stringify(flat("Bambu PLA Basic @BBL P1S 0.4 nozzle")));
const machine = flat("Bambu Lab P1S 0.4 nozzle");
console.log("printable", machine.printable_area, "exclude", machine.bed_exclude_area);
