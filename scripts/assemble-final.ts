/**
 * Final assembly, in order:
 * chosen geometry → unions → flares → path and door tunnels → fragments over 20 cu ft → final-report.json.
 * Tunnels come from carve-paths.ts, so they cut through any bridge.
 * A fragment over 20 cu ft is merged when it touches the floor or another solid within 0.5 ft.
 * Otherwise it is deleted and logged.
 *
 * Usage: npx tsx scripts/assemble-final.ts <variant> <unions.json> [--exclude-unions id,id]
 */
import { appendFileSync, existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const flag = args.indexOf("--exclude-unions");
const exclude = flag >= 0 ? (args[flag + 1] ?? "").split(",").map((id) => id.trim()).filter(Boolean) : [];
const positional = args.filter((arg, index) => flag < 0 || (index !== flag && index !== flag + 1));
const variant = positional[0];
const unions = positional[1];
if (!variant || !unions) throw new Error("Usage: tsx scripts/assemble-final.ts <variant> <unions.json> [--exclude-unions id,id]");

function writeChunk(dir: string) {
  const parts = [
    ...readdirSync(dir).filter((name) => /^component-\d+\.obj$/.test(name)).sort(),
    ...(existsSync(path.join(dir, "floor.obj")) ? ["floor.obj"] : []),
  ];
  const chunkPath = path.join(dir, "chunk.obj");
  writeFileSync(chunkPath, "# feet. +X east, +Y up, +Z north.\n");
  let vertexBase = 0;
  let vertices = 0;
  let faces = 0;
  for (const name of parts) {
    const body: string[] = [`# ${name}`];
    let fileVertices = 0;
    for (const line of readFileSync(path.join(dir, name), "utf8").split("\n")) {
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
    vertices += fileVertices;
    appendFileSync(chunkPath, `${body.join("\n")}\n`);
  }
  return {
    file: "chunk.obj",
    units: "feet",
    axes: "+X east, +Y up, +Z north",
    parts,
    vertices,
    faces,
  };
}

const stage = `${variant}-union`;
const flared = `${variant}-flared`;
const finalName = `${variant}-final`;
const block = path.join(process.cwd(), "data", "interpretation", "reformed", "studio-block");

function run(command: string) {
  const result = spawnSync(command, { shell: true, stdio: "inherit", cwd: process.cwd(), env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=8192" } });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const finalDirEarly = path.join(block, finalName);
if (process.argv.includes("--chunk-only")) {
  const reportPath = path.join(finalDirEarly, "final-report.json");
  const existing = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) as Record<string, unknown> : { geometry: variant, output: finalName };
  existing.chunk = writeChunk(finalDirEarly);
  writeFileSync(reportPath, `${JSON.stringify(existing, null, 2)}\n`);
  console.log(JSON.stringify(existing.chunk, null, 2));
  process.exit(0);
}

const excludeArg = exclude.length ? ` --exclude-unions ${exclude.join(",")}` : "";
run(`npx tsx scripts/apply-unions.ts ${variant} ${unions} ${stage}${excludeArg}`);
run(`npx tsx scripts/apply-flares.ts ${stage} ${flared}`);
run(`npx tsx scripts/carve-paths.ts ${flared} ${finalName}`);

const finalDir = path.join(block, finalName);
const staleDoors = path.join(finalDir, "doors-report.json");
if (existsSync(staleDoors)) unlinkSync(staleDoors);
const unionsReport = JSON.parse(readFileSync(path.join(block, stage, "unions-report.json"), "utf8")) as { unions: unknown; blocked: unknown };
const flaresReport = JSON.parse(readFileSync(path.join(block, flared, "flares-report.json"), "utf8")) as { flares: number; volumeAdded: number; flareVolume: number; poked: string[]; items: unknown };
const pathsReport = JSON.parse(readFileSync(path.join(finalDir, "paths-report.json"), "utf8")) as {
  crossings: unknown;
  doors: unknown;
  fragmentsRemoved: unknown;
  dangling: { id: string; x: number; z: number }[];
  open: number;
  closed: string[];
};
const uncutIds = ["P08", "P12", "P14", "P16", "P20"];
const report = {
  geometry: variant,
  unionsFile: path.basename(unions),
  excludedUnions: exclude,
  stage,
  output: finalName,
  order: ["geometry", "unions", "flares", "path-and-door-tunnels", "fragments-over-20"],
  tunnels: "carve-paths",
  unions: unionsReport.unions,
  unionsBlocked: unionsReport.blocked,
  flares: { count: flaresReport.flares, volumeAdded: flaresReport.volumeAdded, flareVolume: flaresReport.flareVolume, poked: flaresReport.poked, items: flaresReport.items },
  fragments: pathsReport.fragmentsRemoved,
  uncutEnds: uncutIds.map((id) => {
    const end = pathsReport.dangling.find((entry) => entry.id === id);
    return end ? { id, x: end.x, z: end.z, cut: false } : { id, x: null, z: null, cut: true };
  }),
  dangling: pathsReport.dangling,
  crossings: pathsReport.crossings,
  doors: pathsReport.doors,
  open: pathsReport.open,
  closed: pathsReport.closed,
  chunk: writeChunk(finalDir),
};
writeFileSync(path.join(finalDir, "final-report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ output: finalName, flares: flaresReport.flares, volumeAdded: flaresReport.volumeAdded, poked: flaresReport.poked, open: report.open, closed: report.closed, fragments: report.fragments }, null, 2));
