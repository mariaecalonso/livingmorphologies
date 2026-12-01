/**
 * Join the uniform chunks across their boundaries and write building.obj.
 * Reads reformed/<chunk> and reformed/studio-block-uniform. Does not write
 * a FROZEN folder or anything under reformed/studio-block.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const OUT = path.join(ROOT, "data", "interpretation", "final", "building");
const staged = path.join(OUT, "staged");
const joined = path.join(OUT, "joined");
const report = JSON.parse(readFileSync(path.join(OUT, "building-report.json"), "utf8")) as {
  recipeHash: string;
  chunks: Record<string, { recipeHash?: string }>;
};
const partition = JSON.parse(readFileSync(path.join(ROOT, "data/interpretation/building-partition.json"), "utf8")) as {
  chunks: { id: string }[];
};
const sources = [
  ...partition.chunks.map((chunk) => ({ id: chunk.id, dir: path.join(ROOT, "data", "interpretation", "reformed", chunk.id) })),
  { id: "studio-block-uniform", dir: path.join(ROOT, "data", "interpretation", "reformed", "studio-block-uniform") },
];
for (const source of sources) {
  if (report.chunks[source.id]?.recipeHash !== report.recipeHash) throw new Error(`${source.id} is not on recipe ${report.recipeHash}.`);
}

rmSync(staged, { recursive: true, force: true });
rmSync(joined, { recursive: true, force: true });
mkdirSync(staged, { recursive: true });
const parts: { chunk: string; file: string }[] = [];
let number = 1;
for (const source of sources) {
  for (const name of readdirSync(source.dir).filter((item) => /^component-\d+\.obj$/.test(item)).sort()) {
    const file = `component-${String(number).padStart(2, "0")}.obj`;
    copyFileSync(path.join(source.dir, name), path.join(staged, file));
    parts.push({ chunk: source.id, file });
    number += 1;
  }
}
copyFileSync(path.join(ROOT, "data/interpretation/reformed/building/floor-F5a.obj"), path.join(staged, "floor.obj"));
const unions = path.join(OUT, "cross-unions.json");
const review = path.join(OUT, "review");
writeFileSync(unions, `${JSON.stringify({ unions: [] }, null, 2)}\n`);
mkdirSync(review, { recursive: true });

function run(command: string) {
  const result = spawnSync(command, {
    cwd: ROOT,
    shell: true,
    stdio: "inherit",
    env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=8192" },
  });
  if (result.status !== 0) throw new Error(command);
}

run(`npx tsx scripts/find-joins.ts --source "${staged}" --unions "${unions}" --review "${review}" --no-circulation`);
run(`npx tsx scripts/organic-joins.ts --source "${staged}" --out "${joined}" --unions "${unions}" --review "${review}" --no-circulation`);

const body: string[] = ["# building"];
let vertexBase = 0;
let faces = 0;
for (const name of readdirSync(joined).filter((item) => /^component-\d+\.obj$/.test(item)).sort()) {
  let fileVertices = 0;
  for (const line of readFileSync(path.join(joined, name), "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      body.push(line);
      fileVertices += 1;
    } else if (line.startsWith("f ")) {
      const ids = line.trim().split(/\s+/).slice(1).map((part) => String(Number(part.split("/")[0]) + vertexBase));
      body.push(`f ${ids.join(" ")}`);
      faces += 1;
    }
  }
  vertexBase += fileVertices;
}
writeFileSync(path.join(OUT, "building.obj"), `${body.join("\n")}\n`);
writeFileSync(path.join(OUT, "assembly.json"), `${JSON.stringify({ parts, faces, joins: "organic, up to 15 ft, no circulation" }, null, 2)}\n`);
console.log(JSON.stringify({ building: "data/interpretation/final/building/building.obj", faces, parts: parts.length }));
