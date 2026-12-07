import { readFileSync, writeFileSync } from "node:fs";

const source = readFileSync(
  "C:/Users/renat/.cursor/projects/c-Users-renat-livingmorphologies-main/canvases/a07-cluster-plan.canvas.tsx",
  "utf8",
);
const match = source.match(/const plan = ("(?:\\.|[^"\\])*");/);
if (!match) throw new Error("plan string missing");
const svg = JSON.parse(match[1]) as string;
writeFileSync("public/a07-cluster-plan.svg", svg);
console.log(svg.includes("#c77e5f") ? "orange" : "not orange");
