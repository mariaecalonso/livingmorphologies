/**
 * Unions bridge solids into a variant. The floor slab is copied.
 * The source variant is never the output.
 *
 * Usage: npx tsx scripts/apply-unions.ts <variant> <unions.json> [outputFolder]
 * S2g writes S2g-union-test unless an output folder is given.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");

type Section = { z: number; x1: number; x2: number; top: number };
type Loft = { id: string; filletRadius: number; requestedRadius: number; thickerWall: number; overlap: number; sections: Section[] };
type Union = {
  id: string;
  components: string[];
  names?: string[];
  site: { x: number; z: number };
  gap: number;
  lofts: Loft[];
};
type Route = { id: string; points: { x: number; z: number }[] };

function outputName(variant: string) {
  return variant === "S2g" ? "S2g-union-test" : `${variant}-union`;
}

function readObj(file: string) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1]) - 1, Number(part[2]) - 1, Number(part[3]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function writeObj(file: string, positions: Float32Array, indices: Uint32Array) {
  const lines: string[] = [];
  for (let index = 0; index < positions.length; index += 3) lines.push(`v ${positions[index]} ${positions[index + 1]} ${positions[index + 2]}`);
  for (let index = 0; index < indices.length; index += 3) lines.push(`f ${indices[index] + 1} ${indices[index + 1] + 1} ${indices[index + 2] + 1}`);
  writeFileSync(file, `${lines.join("\n")}\n`);
}

function meshVolume(positions: Float32Array, indices: Uint32Array) {
  let sum = 0;
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index] * 3;
    const b = indices[index + 1] * 3;
    const c = indices[index + 2] * 3;
    const ax = positions[a];
    const ay = positions[a + 1];
    const az = positions[a + 2];
    const bx = positions[b];
    const by = positions[b + 1];
    const bz = positions[b + 2];
    const cx = positions[c];
    const cy = positions[c + 1];
    const cz = positions[c + 2];
    sum += ax * (by * cz - cy * bz) + bx * (cy * az - ay * cz) + cx * (ay * bz - by * az);
  }
  return Math.abs(sum) / 6;
}

function ringOf(section: Section, radius: number, overlap: number) {
  const x1 = section.x1 - overlap;
  const x2 = section.x2 + overlap;
  const top = section.top;
  if (radius < 0.05) return [[x1, 0], [x1, top], [x2, top], [x2, 0]] as [number, number][];
  const left = (theta: number): [number, number] => [x1 - radius + radius * Math.cos(theta), radius + radius * Math.sin(theta)];
  const right = (theta: number): [number, number] => [x2 + radius + radius * Math.cos(theta), radius + radius * Math.sin(theta)];
  return [
    left(-Math.PI / 2),
    left(-Math.PI / 3),
    left(-Math.PI / 6),
    left(0),
    [x1, top],
    [x2, top],
    right(Math.PI),
    right(Math.PI * 7 / 6),
    right(Math.PI * 4 / 3),
    right(Math.PI * 3 / 2),
  ] as [number, number][];
}

function loftMesh(loft: Loft) {
  const sections = [...loft.sections].sort((a, b) => a.z - b.z);
  const rings = sections.map((section) => ringOf(section, loft.filletRadius, loft.overlap));
  const count = rings[0].length;
  const positions: number[] = [];
  const indices: number[] = [];
  rings.forEach((ring, sectionIndex) => {
    ring.forEach(([x, y]) => positions.push(x, y, sections[sectionIndex].z));
  });
  const at = (sectionIndex: number, point: number) => sectionIndex * count + point;
  for (let sectionIndex = 0; sectionIndex < rings.length - 1; sectionIndex += 1) {
    for (let point = 0; point < count; point += 1) {
      const next = (point + 1) % count;
      const a = at(sectionIndex, point);
      const b = at(sectionIndex, next);
      const c = at(sectionIndex + 1, next);
      const d = at(sectionIndex + 1, point);
      indices.push(a, b, c, a, c, d);
    }
  }
  for (let point = 1; point < count - 1; point += 1) indices.push(0, point + 1, point);
  const last = (rings.length - 1) * count;
  for (let point = 1; point < count - 1; point += 1) indices.push(last, last + point, last + point + 1);
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function footprint(loft: Loft) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const section of loft.sections) {
    minX = Math.min(minX, section.x1 - loft.overlap - loft.filletRadius);
    maxX = Math.max(maxX, section.x2 + loft.overlap + loft.filletRadius);
    minZ = Math.min(minZ, section.z);
    maxZ = Math.max(maxZ, section.z);
  }
  return { minX, maxX, minZ, maxZ };
}

function crosses(route: Route, box: { minX: number; maxX: number; minZ: number; maxZ: number }) {
  const inside = (point: { x: number; z: number }) => point.x >= box.minX && point.x <= box.maxX && point.z >= box.minZ && point.z <= box.maxZ;
  for (let index = 0; index < route.points.length; index += 1) {
    const point = route.points[index];
    if (inside(point)) return { hit: true, end: index === 0 || index === route.points.length - 1, x: point.x, z: point.z };
    if (index === 0) continue;
    const prev = route.points[index - 1];
    const steps = Math.ceil(Math.hypot(point.x - prev.x, point.z - prev.z) / 0.5);
    for (let step = 1; step < steps; step += 1) {
      const sample = { x: prev.x + (point.x - prev.x) * step / steps, z: prev.z + (point.z - prev.z) * step / steps };
      if (inside(sample)) return { hit: true, end: false, x: sample.x, z: sample.z };
    }
  }
  return { hit: false, end: false, x: 0, z: 0 };
}

function nearestRoute(routes: Route[], box: { minX: number; maxX: number; minZ: number; maxZ: number }) {
  let best = { id: "", d: Infinity, x: 0, z: 0, end: false };
  for (const route of routes) {
    route.points.forEach((point, index) => {
      const dx = point.x < box.minX ? box.minX - point.x : point.x > box.maxX ? point.x - box.maxX : 0;
      const dz = point.z < box.minZ ? box.minZ - point.z : point.z > box.maxZ ? point.z - box.maxZ : 0;
      const d = Math.hypot(dx, dz);
      if (d < best.d) best = { id: route.id, d, x: point.x, z: point.z, end: index === 0 || index === route.points.length - 1 };
    });
  }
  return best;
}

function commandArgs() {
  const args = process.argv.slice(2).filter((arg) => arg !== "--include-deprecated");
  const flag = args.indexOf("--exclude-unions");
  const exclude = new Set(flag >= 0 ? (args[flag + 1] ?? "").split(",").map((id) => id.trim()).filter(Boolean) : []);
  const positional = args.filter((arg, index) => flag < 0 || (index !== flag && index !== flag + 1));
  return { positional, exclude, includeDeprecated: process.argv.includes("--include-deprecated") };
}

async function main() {
  const { positional, exclude, includeDeprecated } = commandArgs();
  const variant = positional[0];
  const unionsPath = positional[1];
  if (!variant || !unionsPath) throw new Error("Usage: tsx scripts/apply-unions.ts <variant> <unions.json> [outputFolder] [--exclude-unions id,id]");
  const source = path.join(BLOCK, variant);
  const out = path.join(BLOCK, positional[2] || outputName(variant));
  if (path.resolve(out) === path.resolve(source)) throw new Error("The union output must be a new folder.");
  const book = JSON.parse(readFileSync(path.resolve(unionsPath), "utf8")) as { unions: Union[] };
  const planPath = path.join(ROOT, "data", "interpretation", "circulation-plan.json");
  const routes = (JSON.parse(readFileSync(planPath, "utf8")) as { routes: Route[] }).routes.filter((route) => route.points?.length);
  const kept: Union[] = [];
  const blocked: { id: string; loft: string; route: string; x: number; z: number }[] = [];
  for (const union of book.unions) {
    const record = union as Union & { deprecated?: boolean };
    if (!includeDeprecated && (record.deprecated || union.id.startsWith("A"))) {
      console.log(`${union.id} deprecated, not applied`);
      continue;
    }
    if (exclude.has(union.id)) {
      console.log(`${union.id} excluded`);
      continue;
    }
    const joinsWin = union.id.startsWith("J");
    const lofts = union.lofts.filter((loft) => {
      if (!joinsWin && loft.sections.some((section) => section.x2 - section.x1 > 6)) {
        console.log(`${union.id} ${loft.id} gap exceeds 6 ft. Not built.`);
        return false;
      }
      const box = footprint(loft);
      if (joinsWin) return true;
      for (const route of routes) {
        const hit = crosses(route, box);
        if (!hit.hit) continue;
        blocked.push({ id: union.id, loft: loft.id, route: route.id, x: Number(hit.x.toFixed(2)), z: Number(hit.z.toFixed(2)) });
        console.log(`${union.id} ${loft.id} would seal ${route.id} at (${hit.x.toFixed(1)}, ${hit.z.toFixed(1)}). Left open.`);
        return false;
      }
      const near = nearestRoute(routes, box);
      console.log(`${union.id} ${loft.id} nearest path ${near.id} ${near.d.toFixed(1)} ft at (${near.x.toFixed(1)}, ${near.z.toFixed(1)})${near.end ? " endpoint" : ""}`);
      return true;
    });
    if (lofts.length) kept.push({ ...union, lofts });
  }
  mkdirSync(out, { recursive: true });
  for (const name of readdirSync(source)) {
    if (name === "floor.obj" || /^component-\d+\.obj$/.test(name)) copyFileSync(path.join(source, name), path.join(out, name));
  }
  const wasm = await loadBooleanKernel();
  const report: { id: string; components: string[]; status: string; volumeAdded: number; bridgeVolume: number; merged: string[] }[] = [];
  const absorbed = new Map<string, string>();
  const remember = (dir: string) => {
    const file = path.join(dir, "unions-report.json");
    if (!existsSync(file)) return;
    const prior = JSON.parse(readFileSync(file, "utf8")) as { absorbed?: Record<string, string> };
    for (const [label, host] of Object.entries(prior.absorbed ?? {})) absorbed.set(label, host);
  };
  remember(source);
  remember(path.join(BLOCK, variant.replace(/-flared$/, "").replace(/-tunnels$/, "")));
  const resolve = (label: string) => {
    let current = label;
    const seen = new Set<string>();
    while (absorbed.has(current) && !seen.has(current)) {
      seen.add(current);
      current = absorbed.get(current)!;
    }
    return current;
  };
  for (const union of kept) {
    const pieces = union.lofts.map(loftMesh);
    const bridgeVolume = pieces.reduce((sum, piece) => sum + meshVolume(piece.positions, piece.indices), 0);
    const bridgePositions = new Float32Array(pieces.reduce((sum, piece) => sum + piece.positions.length, 0));
    const bridgeIndices = new Uint32Array(pieces.reduce((sum, piece) => sum + piece.indices.length, 0));
    let vertexBase = 0;
    let indexBase = 0;
    for (const piece of pieces) {
      bridgePositions.set(piece.positions, vertexBase);
      for (let index = 0; index < piece.indices.length; index += 1) bridgeIndices[indexBase + index] = piece.indices[index] + vertexBase / 3;
      vertexBase += piece.positions.length;
      indexBase += piece.indices.length;
    }
    writeObj(path.join(out, `bridge-${union.id}.obj`), bridgePositions, bridgeIndices);
    let bridge = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: pieces[0].positions, triVerts: pieces[0].indices }));
    for (let index = 1; index < pieces.length; index += 1) {
      const extra = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: pieces[index].positions, triVerts: pieces[index].indices }));
      const next = bridge.add(extra);
      extra.delete();
      bridge.delete();
      bridge = next;
    }
    const host = resolve(union.components[0]);
    const others = [...new Set(union.components.slice(1).map((label) => resolve(label)))].filter((label) => label !== host);
    const hostMesh = readObj(path.join(out, `component-${host}.obj`));
    let current = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: hostMesh.positions, triVerts: hostMesh.indices }));
    const before = [host, ...others].reduce((sum, label) => {
      const mesh = readObj(path.join(source, `component-${label}.obj`));
      return sum + meshVolume(mesh.positions, mesh.indices);
    }, 0);
    const joined = current.add(bridge);
    current.delete();
    current = joined;
    for (const label of others) {
      const mesh = readObj(path.join(out, `component-${label}.obj`));
      const piece = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
      const next = current.add(piece);
      piece.delete();
      current.delete();
      current = next;
    }
    bridge.delete();
    const status = current.status();
    if (status === "NoError") {
      const raw = current.getMesh();
      const rawStride = raw.numProp || 3;
      const count = raw.vertProperties.length / rawStride;
      const positions = new Float32Array(count * 3);
      for (let index = 0; index < count; index += 1) {
        positions[index * 3] = raw.vertProperties[index * rawStride];
        positions[index * 3 + 1] = raw.vertProperties[index * rawStride + 1];
        positions[index * 3 + 2] = raw.vertProperties[index * rawStride + 2];
      }
      writeObj(path.join(out, `component-${host}.obj`), positions, raw.triVerts);
      for (const label of others) {
        unlinkSync(path.join(out, `component-${label}.obj`));
        absorbed.set(label, host);
      }
      const volumeAdded = meshVolume(positions, raw.triVerts) - before;
      report.push({ id: union.id, components: union.components, status: "manifold", volumeAdded: Number(volumeAdded.toFixed(1)), bridgeVolume: Number(bridgeVolume.toFixed(1)), merged: union.components });
      console.log(`${union.id} manifold, bridge ${bridgeVolume.toFixed(1)} cu ft, net ${volumeAdded.toFixed(1)} cu ft, merged ${union.components.join("+")}`);
    } else {
      report.push({ id: union.id, components: union.components, status, volumeAdded: 0, bridgeVolume: Number(bridgeVolume.toFixed(1)), merged: [] });
      console.log(`${union.id} ${status}`);
    }
    current.delete();
  }
  const summary = { output: path.basename(out), unions: report, blocked, absorbed: Object.fromEntries(absorbed) };
  writeFileSync(path.join(out, "unions-report.json"), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
