/**
 * Drop insignificant shells left by the carving booleans.
 * The large bodies stay. A new file is written only when a shell is removed.
 *
 *   npx tsx scripts/clean-surface-shells.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";
import { writeObj } from "@/lib/interpretation/reformation/extract";

const OUT = "data/interpretation/reformed/studio-block/S2g-u01-b-void-surface";
const MANIFEST = "data/interpretation/presentation/a07-consolidation.json";
const MIN_VOLUME = 40;

const FILES: Record<string, string> = {
  "01": "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-01-r08.obj",
  "04": "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-04-r02.obj",
  "05": "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-05-r07.obj",
  "06": "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-06-v01.obj",
  "07": "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-07-r01.obj",
  "08": "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-08-r02.obj",
  "09": "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-09-r03.obj",
  "10": "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-10-r02.obj",
};

function readObj(file: string) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1].split("/")[0]) - 1, Number(part[2].split("/")[0]) - 1, Number(part[3].split("/")[0]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

async function main() {
  const started = performance.now();
  const wasm = await loadBooleanKernel();
  mkdirSync(OUT, { recursive: true });
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { parts: { id: string; stage?: string; source?: string; files: string[] }[] };
  const studio = manifest.parts.find((part) => part.id === "studio");
  if (!studio) throw new Error("studio part missing");
  for (const [id, file] of Object.entries(FILES)) {
    const mesh = readObj(file);
    const body = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    if (body.status() !== "NoError") {
      body.delete();
      console.log(`${id} KEEP status ${body.status()}`);
      continue;
    }
    const shells = body.decompose();
    body.delete();
    const ranked = shells.map((shell) => ({ shell, volume: shell.volume() })).sort((a, b) => b.volume - a.volume);
    const kept = ranked.filter((item, index) => index === 0 || item.volume >= MIN_VOLUME);
    const dropped = ranked.length - kept.length;
    const droppedVolume = ranked.filter((item) => !kept.includes(item)).reduce((sum, item) => sum + item.volume, 0);
    console.log(`${id} shells ${ranked.length} drop ${dropped} (${droppedVolume.toFixed(0)} cu ft) largest kept ${kept[0]?.volume.toFixed(0)} next ${kept[1]?.volume.toFixed(0) ?? "-"}`);
    if (dropped === 0) {
      for (const item of ranked) item.shell.delete();
      continue;
    }
    const composed = wasm.Manifold.compose(kept.map((item) => item.shell));
    for (const item of ranked) item.shell.delete();
    const stitched = composed.getMesh();
    composed.delete();
    const stride = stitched.numProp || 3;
    const count = stitched.vertProperties.length / stride;
    const positions = new Float32Array(count * 3);
    for (let index = 0; index < count; index += 1) {
      positions[index * 3] = stitched.vertProperties[index * stride];
      positions[index * 3 + 1] = stitched.vertProperties[index * stride + 1];
      positions[index * 3 + 2] = stitched.vertProperties[index * stride + 2];
    }
    const out = `${OUT}/component-${id}-c01.obj`;
    writeObj(path.join(out), { positions, normals: new Float32Array(), indices: Uint32Array.from(stitched.triVerts), triangles: stitched.triVerts.length / 3 });
    const slot = studio.files.findIndex((item) => item.includes(`component-${id}`));
    if (slot >= 0) studio.files[slot] = out;
  }
  studio.stage = "S2g-u01-b-void-surface";
  studio.source = OUT;
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`DONE ${((performance.now() - started) / 1000).toFixed(1)} s`);
}

main();
