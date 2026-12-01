/**
 * Run one building chunk through the studio-block method.
 *   npx tsx scripts/run-chunk.ts <chunk-id>
 *   npx tsx scripts/run-chunk.ts <chunk-id> --continue
 *
 * Writes under data/interpretation/reformed/<chunk-id>. Never writes a FROZEN
 * folder or anything under studio-block.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const id = process.argv[2];
if (!id || id.startsWith("--")) throw new Error("Usage: npx tsx scripts/run-chunk.ts <chunk-id>");
if (id === "studio-block" || id.includes("FROZEN")) throw new Error(`${id} is frozen and is not run.`);
const recipe = JSON.parse(readFileSync(path.join(ROOT, "data/interpretation/chunk-recipe.json"), "utf8")) as {
  parameters: Record<string, number | string>;
};
const partition = JSON.parse(readFileSync(path.join(ROOT, "data/interpretation/building-partition.json"), "utf8")) as {
  chunks: { id: string; occupancyIds: string[] }[];
};
const studioOccupancy = () => {
  const book = JSON.parse(readFileSync(path.join(ROOT, "data/interpretation/reformed/studio-block/S2g-fuse-interior-v3-joined/components.json"), "utf8")) as { components: { occupancyIds: string[] }[] };
  return [...new Set(book.components.flatMap((component) => component.occupancyIds))];
};
const chunk = id === "studio-block-uniform"
  ? { id, occupancyIds: studioOccupancy() }
  : partition.chunks.find((item) => item.id === id);
if (!chunk) throw new Error(`${id} is not in building-partition.json`);
const recipeBody = {
  ...recipe.parameters,
  underhang: { fillBelowFt: 7, archMinHeightFt: 7, archMinWidthFt: 4 },
  extendWithin: 12,
  joinsMaxFt: 15,
  interior: "v3",
  circulation: false,
};
const recipeHash = createHash("sha256").update(JSON.stringify(recipeBody)).digest("hex").slice(0, 16);
const work = path.join(ROOT, "data", "interpretation", "reformed", id);
const progressFile = path.join(ROOT, "data", "interpretation", "final", "building", "progress.md");
const ORDER = ["studio-block-uniform", "zone-z20-z22-z25-z27", "public-lobby-01", "public-lobby-02", "public-lobby-03", "zone-z38"];
function dueId() {
  if (!existsSync(progressFile)) return ORDER[0];
  const text = readFileSync(progressFile, "utf8");
  const marker = text.lastIndexOf("- standard pass");
  const body = marker >= 0 ? text.slice(marker) : "";
  return ORDER.find((item) => !body.includes(`- ${item} done`) && !body.includes(`- ${item} partial`)) ?? "";
}
if (process.argv.includes("--continue") && !process.argv.includes("--campaign")) {
  const due = dueId();
  if (due && due !== id) {
    console.log(`- ${id} deferred, next is ${due}`);
    const child = spawnSync(`npx tsx scripts/run-chunk.ts ${due} --continue`, {
      cwd: ROOT,
      shell: true,
      stdio: "inherit",
      env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=8192" },
    });
    process.exit(child.status ?? 1);
  }
}
const params = recipe.parameters;
mkdirSync(work, { recursive: true });
mkdirSync(path.dirname(progressFile), { recursive: true });
if (!existsSync(progressFile)) writeFileSync(progressFile, "# Building progress\n\n");

function progress(line: string) {
  writeFileSync(progressFile, `${readFileSync(progressFile, "utf8").replace(/\s*$/, "")}\n${line}\n`);
  console.log(line);
}

function run(command: string) {
  console.log(command);
  const result = spawnSync(command, {
    cwd: ROOT,
    shell: true,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=8192" },
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  return result.status === 0;
}

function chainsOf(dir: string) {
  if (!run(`npx tsx scripts/slice-final.ts "${dir}" --plans 4,12,24`)) return null;
  const report = JSON.parse(readFileSync(path.join(dir, "review", "slice-report.json"), "utf8")) as {
    cuts: { title: string; counts: { openChains: number } }[];
  };
  const at = (height: number) => report.cuts.find((cut) => cut.title.includes(`y = ${height}`))?.counts.openChains ?? -1;
  return { y4: at(4), y12: at(12), y24: at(24) };
}

function closed(chains: { y4: number; y12: number; y24: number } | null) {
  return Boolean(chains && chains.y4 === 0 && chains.y12 === 0 && chains.y24 === 0);
}

function floorContactPercent(dir: string) {
  const columns = new Map<string, { low: boolean; wall: boolean }>();
  for (const name of readdirSync(dir)) {
    if (!/^component-\d+\.obj$/.test(name)) continue;
    for (const line of readFileSync(path.join(dir, name), "utf8").split("\n")) {
      if (!line.startsWith("v ")) continue;
      const part = line.trim().split(/\s+/);
      const key = `${Math.round(Number(part[1]))}:${Math.round(Number(part[3]))}`;
      const cell = columns.get(key) ?? { low: false, wall: false };
      const y = Number(part[2]);
      if (y <= 0.5) cell.low = true;
      if (y > 1 && y < 40) cell.wall = true;
      columns.set(key, cell);
    }
  }
  let wall = 0;
  let hit = 0;
  for (const cell of columns.values()) {
    if (!cell.wall) continue;
    wall += 1;
    if (cell.low) hit += 1;
  }
  return wall ? Math.round((1000 * hit) / wall) / 10 : 100;
}

function componentTouch(dir: string) {
  const rows: { id: string; percent: number; minY: number; x: number; z: number }[] = [];
  for (const name of readdirSync(dir).filter((item) => /^component-\d+\.obj$/.test(item)).sort()) {
    const columns = new Map<string, { low: boolean; wall: boolean }>();
    let minY = Infinity;
    let x = 0;
    let z = 0;
    let count = 0;
    for (const line of readFileSync(path.join(dir, name), "utf8").split("\n")) {
      if (!line.startsWith("v ")) continue;
      const part = line.trim().split(/\s+/);
      const px = Number(part[1]);
      const py = Number(part[2]);
      const pz = Number(part[3]);
      minY = Math.min(minY, py);
      x += px;
      z += pz;
      count += 1;
      const key = `${Math.round(px)}:${Math.round(pz)}`;
      const cell = columns.get(key) ?? { low: false, wall: false };
      if (py <= 0.5) cell.low = true;
      if (py > 1 && py < 40) cell.wall = true;
      columns.set(key, cell);
    }
    let wall = 0;
    let hit = 0;
    for (const cell of columns.values()) {
      if (!cell.wall) continue;
      wall += 1;
      if (cell.low) hit += 1;
    }
    rows.push({ id: name.replace(".obj", ""), percent: wall ? Math.round((1000 * hit) / wall) / 10 : 100, minY: count ? minY : 0, x: count ? Math.round(x / count) : 0, z: count ? Math.round(z / count) : 0 });
  }
  return rows;
}

function recordChunk(dir: string) {
  const reportFile = path.join(dir, "review", "slice-report.json");
  const chains = existsSync(reportFile)
    ? (() => {
      const slice = JSON.parse(readFileSync(reportFile, "utf8")) as { cuts: { title: string; counts: { openChains: number } }[] };
      const at = (height: number) => slice.cuts.find((cut) => cut.title.includes(`y = ${height}`))?.counts.openChains ?? -1;
      return { y4: at(4), y12: at(12), y24: at(24) };
    })()
    : { y4: -1, y12: -1, y24: -1 };
  const roofFile = path.join(roof, "roof-extensions.json");
  const extensions = existsSync(roofFile)
    ? JSON.parse(readFileSync(roofFile, "utf8")) as { kept: string[]; dropped: { id: string; x?: number; y?: number; z?: number }[] }
    : { kept: [], dropped: [] };
  const file = path.join(ROOT, "data/interpretation/final/building/building-report.json");
  const report = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as { chunks: Record<string, unknown> } : { contract: "building-report-v1", chunks: {} };
  const body = {
    ...report,
    contract: "building-report-v1",
    recipe: recipeBody,
    recipeHash,
    chunks: {
      ...report.chunks,
      [id]: {
        recipeHash,
        parameters: recipeBody,
        keptStage: keptName,
        status: keptName ? "pending" : "partial",
        floorContactPercent: floorContactPercent(dir),
        roofExtensions: { kept: extensions.kept.length, dropped: extensions.dropped.length, droppedIds: extensions.dropped },
        openChains: chains,
      },
    },
  };
  writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
}

function stairShares(dir: string) {
  if (!existsSync(dir)) return [];
  const shares: { component: string; share: number }[] = [];
  for (const name of readdirSync(dir).filter((item) => /^component-\d+\.obj$/.test(item)).sort()) {
    const positions: number[] = [];
    const indices: number[] = [];
    for (const line of readFileSync(path.join(dir, name), "utf8").split("\n")) {
      if (line.startsWith("v ")) {
        const part = line.trim().split(/\s+/);
        positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
      } else if (line.startsWith("f ")) {
        const part = line.trim().split(/\s+/);
        indices.push(Number(part[1].split("/")[0]) - 1, Number(part[2].split("/")[0]) - 1, Number(part[3].split("/")[0]) - 1);
      }
    }
    const count = positions.length / 3;
    const nx = new Float32Array(count);
    const ny = new Float32Array(count);
    const nz = new Float32Array(count);
    for (let face = 0; face < indices.length; face += 3) {
      const a = indices[face];
      const b = indices[face + 1];
      const c = indices[face + 2];
      const ux = positions[b * 3] - positions[a * 3];
      const uy = positions[b * 3 + 1] - positions[a * 3 + 1];
      const uz = positions[b * 3 + 2] - positions[a * 3 + 2];
      const vx = positions[c * 3] - positions[a * 3];
      const vy = positions[c * 3 + 1] - positions[a * 3 + 1];
      const vz = positions[c * 3 + 2] - positions[a * 3 + 2];
      const cx = uy * vz - uz * vy;
      const cy = uz * vx - ux * vz;
      const cz = ux * vy - uy * vx;
      nx[a] += cx; ny[a] += cy; nz[a] += cz;
      nx[b] += cx; ny[b] += cy; nz[b] += cz;
      nx[c] += cx; ny[c] += cy; nz[c] += cz;
    }
    for (let vertex = 0; vertex < count; vertex += 1) {
      const length = Math.hypot(nx[vertex], ny[vertex], nz[vertex]) || 1;
      nx[vertex] /= length; ny[vertex] /= length; nz[vertex] /= length;
    }
    const ring: number[][] = Array.from({ length: count }, () => []);
    const seen = new Set<string>();
    for (let face = 0; face < indices.length; face += 3) {
      const corners = [indices[face], indices[face + 1], indices[face + 2]];
      for (let edge = 0; edge < 3; edge += 1) {
        const a = corners[edge];
        const b = corners[(edge + 1) % 3];
        const key = a < b ? `${a}:${b}` : `${b}:${a}`;
        if (seen.has(key)) continue;
        seen.add(key);
        ring[a].push(b);
        ring[b].push(a);
      }
    }
    const limit = Math.cos(30 * Math.PI / 180);
    let turned = 0;
    let used = 0;
    for (let vertex = 0; vertex < count; vertex += 1) {
      if (!ring[vertex].length) continue;
      used += 1;
      for (const other of ring[vertex]) {
        if (nx[vertex] * nx[other] + ny[vertex] * ny[other] + nz[vertex] * nz[other] < limit) {
          turned += 1;
          break;
        }
      }
    }
    shares.push({ component: name.match(/(\d+)/)?.[1] ?? name, share: used ? turned / used : 0 });
  }
  return shares;
}

function publish(dir: string, stage: string) {
  for (const name of readdirSync(dir)) {
    if (/^(component-\d+|floor)\.obj$/.test(name)) copyFileSync(path.join(dir, name), path.join(work, name));
  }
  const finishedFile = path.join(ROOT, "data/interpretation/final/building/finished.json");
  const finished = existsSync(finishedFile) ? JSON.parse(readFileSync(finishedFile, "utf8")) as { chunks: { id: string; occupancyIds: string[]; files: string[] }[] } : { chunks: [] };
  const files = readdirSync(work).filter((name) => /^component-\d+\.obj$/.test(name)).sort().map((name) => `data/interpretation/reformed/${id}/${name}`);
  const prior = finished.chunks.filter((item) => item.id !== id);
  finished.chunks = [...prior, { id, occupancyIds: chunk!.occupancyIds, files }];
  writeFileSync(finishedFile, `${JSON.stringify(finished, null, 2)}\n`);
  const roofFile = path.join(work, "roof", "roof-extensions.json");
  const counts = existsSync(roofFile) ? JSON.parse(readFileSync(roofFile, "utf8")) as { kept: string[]; dropped: unknown[] } : null;
  const tally = counts ? `, roof extensions kept ${counts.kept.length}, dropped ${counts.dropped.length}` : "";
  progress(`- ${id} published from ${stage}${tally}`);
}

const base = path.join(work, "base");
const roof = path.join(work, "roof");
const interior = path.join(work, "interior");
const flares = path.join(work, "flares");
const joined = path.join(work, "joined");
const review = path.join(work, "review");
const unions = path.join(work, "unions.json");
const roofOnly = id === "zone-z20-z22-z25-z27"
  && existsSync(progressFile)
  && readFileSync(progressFile, "utf8").includes(`${id} base only, roof extensions pending`)
  && existsSync(path.join(base, "component-01.obj"));
const flareSource = roofOnly ? roof : interior;

const steps: { name: string; dir: string; command: string; prepare?: () => void }[] = [
  {
    name: "base",
    dir: base,
    command: `npx tsx scripts/reform-chunk.ts --chunk ${id} --label base --floor --voxelSize ${params.voxelSize} --closeRadius ${params.closeRadius} --thickenRadius ${params.thickenRadius} --smoothSigma ${params.smoothSigma} --regularSigma ${params.regularSigma} --floorThickness ${params.floorThickness} --floorCloseRadius ${params.floorCloseRadius} --floorOutline ${params.floorOutline} --junctionProfile ${params.junctionProfile} --junctionScale ${params.junctionScale} --junctionMin ${params.junctionMin} --junctionMax ${params.junctionMax} --underhang --naturalArches --splitBand${existsSync(base) && readdirSync(base).some((name) => /^component-\d+\.obj$/.test(name)) ? " --resume" : ""}`,
  },
  { name: "roof", dir: roof, command: "" },
  { name: "interior", dir: interior, command: `npx tsx scripts/interior-pass.ts "${roof}" 150 --strength v3 --out "${interior}"` },
  {
    name: "flares",
    dir: flares,
    prepare: () => { if (!roofOnly && existsSync(path.join(roof, "attachments.json"))) copyFileSync(path.join(roof, "attachments.json"), path.join(interior, "attachments.json")); },
    command: `npx tsx scripts/apply-flares.ts "${flareSource}" "${flares}"`,
  },
  {
    name: "joins",
    dir: joined,
    prepare: () => {
      mkdirSync(review, { recursive: true });
      writeFileSync(unions, `${JSON.stringify({ unions: [] }, null, 2)}\n`);
      run(`npx tsx scripts/find-joins.ts --source "${flares}" --unions "${unions}" --review "${review}" --no-circulation --overlap 0.5`);
    },
    command: `npx tsx scripts/organic-joins.ts --source "${flares}" --out "${joined}" --unions "${unions}" --review "${review}" --no-circulation`,
  },
];

function roofExtensions() {
  const listed = path.join(work, "roof-list");
  rmSync(listed, { recursive: true, force: true });
  rmSync(roof, { recursive: true, force: true });
  if (!run(`npx tsx scripts/fuse-attach.ts "${base}" "${listed}" --extendWithin 12 --dump`)) return false;
  const attachments = JSON.parse(readFileSync(path.join(listed, "attachments.json"), "utf8")) as { outOfReach?: { id: string; x: number; y: number; z: number; gap: number }[]; results: { walls: { id: string; component?: string; anchor?: { x: number; y: number; z: number } }[] }[] };
  const walls = attachments.results.flatMap((result) => result.walls);
  cpSync(base, roof, { recursive: true });
  const keptIds: string[] = [];
  const keptWalls: typeof walls = [];
  const dropped: { id: string; x?: number; y?: number; z?: number }[] = [];
  for (const wall of walls) {
    const loft = path.join(listed, "lofts", `${wall.id}.obj`);
    const place = wall.anchor ?? {};
    if (!existsSync(loft)) {
      dropped.push({ id: wall.id, ...place });
      progress(`- ${id} roof ${wall.id} dropped at ${place.x ?? "?"}, ${place.y ?? "?"}, ${place.z ?? "?"}`);
      continue;
    }
    const component = String(wall.component ?? wall.id.split("-")[0]).padStart(2, "0");
    const trial = path.join(work, "roof-trial");
    rmSync(trial, { recursive: true, force: true });
    progress(`- ${id} roof ${wall.id} at ${place.x ?? "?"}, ${place.y ?? "?"}, ${place.z ?? "?"}`);
    const ok = run(`npx tsx scripts/fuse-attach.ts "${roof}" "${trial}" --loft "${loft}" --component ${component}`);
    const trialChains = ok ? chainsOf(trial) : null;
    if (ok && closed(trialChains)) {
      rmSync(roof, { recursive: true, force: true });
      cpSync(trial, roof, { recursive: true });
      keptIds.push(wall.id);
      keptWalls.push(wall);
      progress(`- ${id} roof ${wall.id} kept`);
    } else {
      dropped.push({ id: wall.id, x: place.x, y: place.y, z: place.z });
      progress(`- ${id} roof ${wall.id} dropped at ${place.x ?? "?"}, ${place.y ?? "?"}, ${place.z ?? "?"}`);
    }
    rmSync(trial, { recursive: true, force: true });
  }
  writeFileSync(path.join(roof, "roof-extensions.json"), `${JSON.stringify({ extendWithin: 12, kept: keptIds, dropped, outOfReach: attachments.outOfReach ?? [] }, null, 2)}\n`);
  writeFileSync(path.join(roof, "attachments.json"), `${JSON.stringify({ results: [{ walls: keptWalls }] }, null, 2)}\n`);
  return true;
}

if (process.argv.includes("--campaign")) progress(`- uniform recipe ${recipeHash} started`);
progress(`- ${id} started, ${chunk.occupancyIds.length} clusters, recipe ${recipeHash}, close ${params.closeRadius}, thicken ${params.thickenRadius}, smooth ${params.smoothSigma}, voxel ${params.voxelSize}, extendWithin 12`);
let kept = "";
let keptName = "";
for (const step of steps) {
  if (roofOnly && (step.name === "base" || step.name === "interior" || step.name === "joins")) continue;
  let accepted = false;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    progress(`- ${id} ${step.name} attempt ${attempt}`);
    if (step.name === "roof") {
      const ok = roofExtensions();
      const chains = ok ? chainsOf(roof) : null;
      progress(`- ${id} roof attempt ${attempt}: ${ok ? "ran" : "failed"}, chains ${chains ? `${chains.y4}/${chains.y12}/${chains.y24}` : "none"}`);
      if (ok && closed(chains)) {
        kept = roof;
        keptName = "roof";
        accepted = true;
        break;
      }
      continue;
    }
    step.prepare?.();
    const ok = run(step.command);
    const chains = ok ? chainsOf(step.dir) : null;
    progress(`- ${id} ${step.name} attempt ${attempt}: ${ok ? "ran" : "failed"}, chains ${chains ? `${chains.y4}/${chains.y12}/${chains.y24}` : "none"}`);
    if (ok && closed(chains)) {
      kept = step.dir;
      keptName = step.name;
      accepted = true;
      break;
    }
  }
  if (!accepted) {
    progress(`- ${id} ${step.name} dropped after two failures, staying on ${keptName || "nothing"}`);
    break;
  }
}
if (id === "studio-block-uniform" && kept) {
  const stairs = stairShares(kept);
  const reference = stairShares(path.join(ROOT, "data", "interpretation", "reformed", "zone-z20-z22-z25-z27"));
  progress(`- studio-block-uniform stair-step ${stairs.map((item) => `${item.component} ${item.share.toFixed(3)}`).join(", ")}`);
  progress(`- studio-block-uniform reference stair-step ${reference.map((item) => `${item.component} ${item.share.toFixed(3)}`).join(", ") || "none"}`);
}
const touch = kept ? componentTouch(kept) : [];
const contact = kept ? floorContactPercent(kept) : 0;
const floating = touch.filter((item) => item.percent === 0 || item.minY > 0.5);
const roofFile = path.join(roof, "roof-extensions.json");
const extensions = existsSync(roofFile)
  ? JSON.parse(readFileSync(roofFile, "utf8")) as { kept: string[]; dropped: unknown[]; outOfReach?: unknown[] }
  : null;
const chainReport = kept && existsSync(path.join(kept, "review", "slice-report.json"))
  ? (() => {
    const slice = JSON.parse(readFileSync(path.join(kept, "review", "slice-report.json"), "utf8")) as { cuts: { title: string; counts: { openChains: number } }[] };
    const at = (height: number) => slice.cuts.find((cut) => cut.title.includes(`y = ${height}`))?.counts.openChains ?? -1;
    return { y4: at(4), y12: at(12), y24: at(24) };
  })()
  : { y4: -1, y12: -1, y24: -1 };
const done = Boolean(kept && extensions && keptName !== "base" && floating.length === 0 && closed(chainReport));
const verdict = done ? "done" : "partial";
const reason = done ? "" : floating.length ? `, off floor ${floating.map((item) => item.id).join(" ")}` : !extensions ? ", roof pass missing" : keptName === "base" ? ", stopped before the roof" : !closed(chainReport) ? ", open chains" : ", incomplete";
const line = `- ${id} ${verdict}, recipe ${recipeHash}, floor ${contact}%, roof kept ${extensions?.kept.length ?? 0} dropped ${extensions?.dropped.length ?? 0}, chains ${chainReport.y4}/${chainReport.y12}/${chainReport.y24}${reason}`;
progress(line);
writeFileSync(path.join(ROOT, "data/interpretation/final/building/chunk-lines.md"), `${existsSync(path.join(ROOT, "data/interpretation/final/building/chunk-lines.md")) ? readFileSync(path.join(ROOT, "data/interpretation/final/building/chunk-lines.md"), "utf8") : ""}${line}\n`);
if (kept) {
  publish(kept, keptName);
  recordChunk(kept);
  const reportFile = path.join(ROOT, "data/interpretation/final/building/building-report.json");
  const report = JSON.parse(readFileSync(reportFile, "utf8")) as { chunks: Record<string, { status?: string }> };
  report.chunks[id].status = verdict;
  writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`);
  run("npx tsx scripts/assemble-building-view.ts");
}
console.log(JSON.stringify({ id, kept: keptName, verdict, clusters: chunk.occupancyIds.length, recipe: recipeHash }));

if (process.argv.includes("--continue")) {
  const next = dueId();
  if (next && next !== id) {
    const child = spawnSync(`npx tsx scripts/run-chunk.ts ${next} --continue`, {
      cwd: ROOT,
      shell: true,
      stdio: "inherit",
      env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=8192" },
    });
    process.exit(child.status ?? 1);
  }
  progress("- building chunks finished");
  run("npx tsx scripts/assemble-final-building.ts");
}
