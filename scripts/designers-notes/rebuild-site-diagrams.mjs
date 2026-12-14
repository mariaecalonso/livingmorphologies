/**
 * Reconstruct plan diagrams from stored site strategy and designer zoning.
 * These are not screenshots.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const zoning = JSON.parse(await readFile(path.join(root, "data/skill5/designer-zoning.json"), "utf8"));
const arrival = JSON.parse(await readFile(path.join(root, "data/skill5/herald-arrival-v1.json"), "utf8"));
const networkId = arrival.massingNetworkId;
const iteration = arrival.iterations.find((item) => item.id === networkId) ?? arrival.iterations[0];

const fill = { lobby: "rgba(199,126,95,0.42)", workspace: "rgba(255,255,255,0.18)", gathering: "rgba(73,215,222,0.38)" };
const stroke = { lobby: "#c77e5f", workspace: "rgba(255,255,255,0.55)", gathering: "#49d7de" };

const xs = [];
const zs = [];
for (const region of zoning.regions) {
  if (region.visible === false) continue;
  for (const point of region.points ?? []) {
    xs.push(point.x);
    zs.push(point.z);
  }
}
for (const branch of iteration.branches ?? []) {
  xs.push(branch.x0, branch.x1);
  zs.push(branch.z0, branch.z1);
}
const minX = Math.min(...xs);
const maxX = Math.max(...xs);
const minZ = Math.min(...zs);
const maxZ = Math.max(...zs);
const width = 960;
const height = 540;
const pad = 48;
const scale = Math.min((width - pad * 2) / Math.max(maxX - minX, 1), (height - pad * 2 - 24) / Math.max(maxZ - minZ, 1));
const mapX = (x) => pad + (x - minX) * scale;
const mapZ = (z) => pad + 36 + (z - minZ) * scale;

const polygons = zoning.regions.flatMap((region) => {
  if (region.visible === false || !region.points?.length) return [];
  const points = region.points.map((point) => `${mapX(point.x).toFixed(1)},${mapZ(point.z).toFixed(1)}`).join(" ");
  const kind = region.kind === "lobby" || region.kind === "workspace" || region.kind === "gathering" ? region.kind : "workspace";
  return [`<polygon points="${points}" fill="${fill[kind]}" stroke="${stroke[kind]}" stroke-width="0.8"/>`];
});

const lines = (iteration.branches ?? []).map((branch) => (
  `<line x1="${mapX(branch.x0).toFixed(1)}" y1="${mapZ(branch.z0).toFixed(1)}" x2="${mapX(branch.x1).toFixed(1)}" y2="${mapZ(branch.z1).toFixed(1)}" stroke="rgba(73,215,222,0.85)" stroke-width="1.05"/>`
));

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" fill="#000000"/>
  <text x="36" y="32" fill="#c77e5f" font-family="Arial, sans-serif" font-size="12" letter-spacing="2.2">RECONSTRUCTED FROM HERALD-ARRIVAL AND DESIGNER ZONING · NOT A SCREENSHOT</text>
  ${polygons.join("\n  ")}
  ${lines.join("\n  ")}
</svg>
`;

await writeFile(path.join(root, "public/designers-notes/zoning-network.svg"), svg);
console.log({ regions: polygons.length, branches: lines.length, networkId });
