import { readFileSync, writeFileSync } from "node:fs";

const data = JSON.parse(readFileSync("data/interpretation/reformed/studio-block/cluster-plan.json", "utf8")) as {
  minX: number; minZ: number; cell: number; nx: number; nz: number; rows: string[];
  labels: { id: string; program: string; x: number; z: number }[];
};
const { minX, minZ, cell, nx, nz, rows, labels } = data;
const scale = 7;
const pad = 36;
const width = nx * scale + pad * 2;
const height = nz * scale + pad * 2;
const parts: string[] = [];
for (let iz = 0; iz < nz; iz += 1) {
  const row = rows[iz];
  let run = -1;
  for (let ix = 0; ix <= nx; ix += 1) {
    const on = ix < nx && row[ix] === "1";
    if (on && run < 0) run = ix;
    if (!on && run >= 0) {
      const y = pad + (nz - 1 - iz) * scale;
      parts.push(`<rect x="${pad + run * scale}" y="${y}" width="${(ix - run) * scale}" height="${scale}"/>`);
      run = -1;
    }
  }
}
const used: { x: number; y: number }[] = [];
const texts = labels.map((label) => {
  let x = pad + ((label.x - minX) / cell) * scale;
  let y = pad + (nz - (label.z - minZ) / cell) * scale;
  for (const prev of used) {
    if (Math.abs(prev.x - x) < 52 && Math.abs(prev.y - y) < 12) y += 12;
  }
  used.push({ x, y });
  return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}">${label.id}</text>`;
}).join("");
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<rect width="100%" height="100%" fill="#000"/>
<g fill="#d4cfc6">${parts.join("")}</g>
<g fill="#49d7de" font-family="ui-monospace,monospace" font-size="10" text-anchor="middle">${texts}</g>
<text x="${pad}" y="22" fill="#49d7de" font-family="ui-monospace,monospace" font-size="12">N ↑</text>
<text x="${width - 70}" y="${height - 12}" fill="#49d7de" font-family="ui-monospace,monospace" font-size="12">E →</text>
</svg>`;
writeFileSync("C:/Users/renat/AppData/Local/Temp/a07-cluster-plan.svg", svg);
console.log(labels.map((label) => `${label.id} ${label.program} ${label.x} ${label.z}`).join("\n"));
