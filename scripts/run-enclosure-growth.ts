import { runGrowthToCover } from "@/lib/enclosure/growth";
import { enclosureOpenness, roofWeight } from "@/lib/enclosure/program-openness";
import { buildPorousEnvelope, ENVELOPE_STRIDE, PORE_OPEN } from "@/lib/enclosure/porous-envelope";
import { resolveEnclosureSubstrate } from "@/lib/enclosure/test-substrate";
import { surfaceArea } from "@/lib/enclosure/substrate";

const substrate = resolveEnclosureSubstrate((message) => {
  console.log(message);
});
const area = surfaceArea(substrate.surface);
console.log(`faces ${substrate.surface.faceCount} · area ${Math.round(area)} sq ft · cell ${substrate.cell} ft`);
for (const seed of substrate.seeds) {
  console.log(`${seed.label} face ${seed.face} · ${seed.distanceFt.toFixed(1)} ft from (${seed.source.x.toFixed(1)}, ${seed.source.y.toFixed(1)}, ${seed.source.z.toFixed(1)})`);
}
const started = Date.now();
const { state, snapshot } = runGrowthToCover(substrate.surface, substrate.seeds, substrate.openness, substrate.span);
console.log(`growth ${((Date.now() - started) / 1000).toFixed(1)}s`);
console.log(JSON.stringify({ ...snapshot, coverage: Number(snapshot.coverage.toFixed(2)) }, null, 2));
const bands = [
  { name: "workspace", test: (open: number) => open < 0.28 },
  { name: "gathering", test: (open: number) => open >= 0.28 && open < 0.72 },
  { name: "lobby", test: (open: number) => open >= 0.72 },
];
for (const band of bands) {
  let area = 0;
  let covered = 0;
  for (let face = 0; face < state.surface.faceCount; face += 1) {
    const open = enclosureOpenness(state.openness[face] ?? 0, state.surface.normals[face * 3 + 1] ?? 0);
    if (!band.test(open)) continue;
    area += state.surface.areas[face];
    if (state.covered[face]) covered += state.surface.areas[face];
  }
  console.log(`${band.name} ${area > 0 ? ((covered / area) * 100).toFixed(1) : "0"}% of ${Math.round(area)} sq ft`);
}
let roofArea = 0;
let roofCovered = 0;
for (let face = 0; face < state.surface.faceCount; face += 1) {
  if (roofWeight(state.surface.normals[face * 3 + 1] ?? 0) < 0.55) continue;
  roofArea += state.surface.areas[face];
  if (state.covered[face]) roofCovered += state.surface.areas[face];
}
console.log(`roof ${roofArea > 0 ? ((roofCovered / roofArea) * 100).toFixed(1) : "0"}% of ${Math.round(roofArea)} sq ft`);
let solidArea = 0;
let voidArea = 0;
for (let face = 0; face < state.surface.faceCount; face += 1) {
  const area = state.surface.areas[face];
  const across = substrate.span[face] ?? 0;
  if (across < 0.35) solidArea += area;
  else if (across > 0.65) voidArea += area;
}
console.log(`span solid ${Math.round(solidArea)} sq ft · void ${Math.round(voidArea)} sq ft`);
const envelopeStarted = Date.now();
const envelope = buildPorousEnvelope(state.surface, state.openness, substrate.span, state.seeds.map((seed) => seed.point));
let hole = 0;
let sheet = 0;
if (envelope) {
  for (let face = 0; face < state.surface.faceCount; face += 1) {
    if (envelope.faceVerts[face * ENVELOPE_STRIDE] < 0) continue;
    const area = state.surface.areas[face];
    sheet += area;
    const center = Math.floor(ENVELOPE_STRIDE / 2);
    if ((envelope.basePore[envelope.faceVerts[face * ENVELOPE_STRIDE + center]] ?? 0) > PORE_OPEN) hole += area;
  }
}
console.log(`envelope ${((Date.now() - envelopeStarted) / 1000).toFixed(2)}s · sheet ${Math.round(sheet)} sq ft · pockets ${sheet ? Math.round(100 * hole / sheet) : 0}%`);
