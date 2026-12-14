/**
 * Reconstruct the Vertical Void Formal / Spatial / Atmospheric field
 * from the stored catalog, matching the Workflow Pareto plate projection.
 * This is not a screenshot.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const catalog = JSON.parse(await readFile(path.join(root, "public/demo/skill2/catalog.json"), "utf8"));
const picks = JSON.parse(await readFile(path.join(root, "public/demo/skill2/picks.json"), "utf8"));
const archetype = catalog.archetypes.find((item) => item.archetypeId === "vertical-void");
if (!archetype) throw new Error("vertical-void missing");
const pickId = picks.find((item) => item.archetypeId === "vertical-void")?.candidateId ?? null;
const candidates = archetype.candidates.filter((item) => (
  Number.isFinite(item.formal) && Number.isFinite(item.spatial) && Number.isFinite(item.atmospheric)
));

function project(formal, spatial, atmospheric, yaw) {
  const pitch = 0.42;
  const zoom = 1.55;
  const open = (value) => Math.min(1, Math.max(0, (value - 0.55) / 0.45));
  formal = open(formal);
  spatial = open(spatial);
  atmospheric = open(atmospheric);
  const px = formal - 0.5;
  const py = spatial - 0.5;
  const pz = atmospheric - 0.5;
  const rx = px * Math.cos(yaw) + pz * Math.sin(yaw);
  const rz = -px * Math.sin(yaw) + pz * Math.cos(yaw);
  const ry = py * Math.cos(pitch) - rz * Math.sin(pitch);
  const depth = py * Math.sin(pitch) + rz * Math.cos(pitch);
  const perspective = 1 / (2.05 - depth * 0.55);
  const spread = 78 * zoom;
  return { x: 50 + rx * spread * perspective, y: 50 - ry * spread * perspective, depth };
}

const yaw = -0.62;
const width = 960;
const height = 540;
const points = candidates
  .map((item) => ({ ...item, ...project(item.formal, item.spatial, item.atmospheric, yaw) }))
  .sort((a, b) => a.depth - b.depth);

const dots = points.map((item) => {
  const selected = item.id === pickId;
  const r = selected ? 6.4 : item.pareto ? 3.2 : 1.8;
  const fill = selected ? "#ffffff" : item.pareto ? "#49d7de" : "rgba(242,242,238,0.45)";
  const cx = (item.x / 100) * width;
  const cy = (item.y / 100) * height;
  const ring = selected ? ` stroke="#49d7de" stroke-width="1.6"` : "";
  return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" fill="${fill}"${ring}/>`;
});

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" fill="#000000"/>
  <text x="36" y="32" fill="#c77e5f" font-family="Arial, sans-serif" font-size="12" letter-spacing="2.2">RECONSTRUCTED FROM THE VERTICAL VOID CATALOG · NOT A SCREENSHOT</text>
  <text x="36" y="52" fill="rgba(255,255,255,0.55)" font-family="Arial, sans-serif" font-size="12" letter-spacing="1.6">FORMAL · SPATIAL · ATMOSPHERIC</text>
  ${dots.join("\n  ")}
</svg>
`;

await writeFile(path.join(root, "public/designers-notes/evaluation-pareto-reconstructed.svg"), svg);
console.log({ count: candidates.length, pareto: candidates.filter((item) => item.pareto).length, pickId });
