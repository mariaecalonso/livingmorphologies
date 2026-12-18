import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir, acc = { n: 0, b: 0 }) {
  if (!existsSync(dir)) return acc;
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, acc);
    else {
      acc.n += 1;
      acc.b += st.size;
    }
  }
  return acc;
}

function mb(n) {
  return `${(n / 1048576).toFixed(2)} MB`;
}

const rows = [
  ["enclosure tracked", "data/skill5/.enclosure-cache/final-display-shell-v1"],
  ["enclosure public gzip", "public/enclosure-final-v1"],
  ["interpretation", "data/interpretation"],
  ["hybrid meshes", "data/skill4/final-clusters"],
  ["hybrid catalog json", "data/skill4/final-clusters-catalog.json"],
  ["hybrid display stills", "data/skill4/display-stills"],
  ["shared-catalog", "public/shared-catalog"],
  ["vertical-void", "public/shared-catalog/vertical-void"],
  ["evaluated slices", "data/skill5/evaluated-slices.json"],
  ["drawing artifacts", "data/skill5/drawing-artifacts"],
];

for (const [label, rel] of rows) {
  const full = path.join(root, rel);
  if (!existsSync(full)) {
    console.log(`${label}: MISSING`);
    continue;
  }
  const st = statSync(full);
  if (st.isFile()) console.log(`${label}: ${mb(st.size)}`);
  else {
    const acc = walk(full);
    console.log(`${label}: ${mb(acc.b)} / ${acc.n} files`);
  }
}

const entries = JSON.parse(readFileSync(path.join(root, "public/shared-catalog/vertical-void/entries.json"), "utf8"));
const list = Array.isArray(entries) ? entries : entries.entries || [];
let present = 0;
let missing = 0;
for (const entry of list) {
  if (!entry.image) continue;
  const file = path.join(root, "public", String(entry.image).replace(/^\//, ""));
  if (existsSync(file)) present += 1;
  else missing += 1;
}
console.log(`vertical-void entries: ${list.length}; images present ${present}; missing ${missing}`);
const catalog = JSON.parse(readFileSync(path.join(root, "data/skill4/final-clusters-catalog.json"), "utf8"));
console.log(`hybrid catalog clusters: ${catalog.clusters?.length ?? "unknown"}`);
