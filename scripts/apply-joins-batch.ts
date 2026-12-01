/**
 * Union every proposed J bridge into the studio block in one manifold batch.
 * Each loft is extended 0.5 ft into both pieces so the ends overlap the walls
 * instead of stopping on a face.
 *
 * Usage: npx tsx scripts/apply-joins-batch.ts
 */
import { copyFileSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const SOURCE = path.join(BLOCK, "S2g-fuse-interior-v3");
const OUT = path.join(BLOCK, "S2g-fuse-interior-v3-joined");
const UNIONS = path.join(ROOT, "data", "interpretation", "unions.json");
const PENETRATION = 0.5;

type Section = { z: number; x1: number; x2: number; top: number };
type Loft = { id: string; filletRadius: number; requestedRadius: number; thickerWall: number; overlap: number; sections: Section[] };
type Join = {
  id: string;
  components: string[];
  pieces?: string[];
  site?: { x: number; z: number };
  gap?: number;
  axis?: "x" | "z";
  status?: string;
  applied?: boolean;
  droppedReason?: string;
  lofts: Loft[];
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

function clearPlane(value: number) {
  for (const plane of [4, 12, 24]) {
    if (Math.abs(value - plane) < 0.08) return plane + 0.15;
  }
  return value;
}

function ringOf(section: Section, radius: number, overlap: number) {
  const x1 = section.x1 - overlap;
  const x2 = section.x2 + overlap;
  const top = clearPlane(section.top);
  const fillet = clearPlane(radius) === radius ? radius : radius + 0.15;
  if (fillet < 0.05) return [[x1, 0], [x1, top], [x2, top], [x2, 0]] as [number, number][];
  const left = (theta: number): [number, number] => [x1 - fillet + fillet * Math.cos(theta), fillet + fillet * Math.sin(theta)];
  const right = (theta: number): [number, number] => [x2 + fillet + fillet * Math.cos(theta), fillet + fillet * Math.sin(theta)];
  return [left(-Math.PI / 2), left(-Math.PI / 3), left(-Math.PI / 6), left(0), [x1, top], [x2, top], right(Math.PI), right(Math.PI * 7 / 6), right(Math.PI * 4 / 3), right(Math.PI * 3 / 2)] as [number, number][];
}

function loftMesh(loft: Loft) {
  const sections = [...loft.sections].sort((a, b) => a.z - b.z);
  const rings = sections.map((section) => ringOf(section, loft.filletRadius, loft.overlap));
  const count = rings[0].length;
  const positions: number[] = [];
  const indices: number[] = [];
  rings.forEach((ring, sectionIndex) => ring.forEach(([x, y]) => positions.push(x, clearPlane(y), sections[sectionIndex].z)));
  const at = (sectionIndex: number, point: number) => sectionIndex * count + point;
  for (let sectionIndex = 0; sectionIndex < rings.length - 1; sectionIndex += 1) {
    for (let point = 0; point < count; point += 1) {
      const next = (point + 1) % count;
      const a = at(sectionIndex, point);
      const b = at(sectionIndex, next);
      const c = at(sectionIndex + 1, next);
      const d = at(sectionIndex + 1, point);
      indices.push(a, c, b, a, d, c);
    }
  }
  for (let point = 1; point < count - 1; point += 1) indices.push(0, point, point + 1);
  const last = (rings.length - 1) * count;
  for (let point = 1; point < count - 1; point += 1) indices.push(last, last + point + 1, last + point);
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** Push the loft 0.5 ft into each piece and keep its side faces off the wall faces. */
function seat(join: Join) {
  if (join.applied) return;
  const loft = join.lofts[0];
  const sections = loft.sections.map((section) => ({ ...section }));
  sections.sort((a, b) => a.z - b.z);
  if (join.axis === "z") {
    sections[0].z -= PENETRATION;
    sections[sections.length - 1].z += PENETRATION;
    for (const section of sections) {
      if (section.x2 - section.x1 > 0.3) {
        section.x1 += 0.05;
        section.x2 -= 0.05;
      }
      section.top = clearPlane(section.top);
    }
    loft.overlap = 0;
  } else {
    loft.overlap = PENETRATION;
    if (sections[sections.length - 1].z - sections[0].z > 0.4) {
      sections[0].z += 0.05;
      sections[sections.length - 1].z -= 0.05;
    }
    for (const section of sections) section.top = clearPlane(section.top);
  }
  loft.sections = sections;
  loft.filletRadius = clearPlane(loft.filletRadius) === loft.filletRadius ? loft.filletRadius : Number((loft.filletRadius + 0.15).toFixed(2));
}

async function draw(kept: Join[]) {
  const dots: [number, number][] = [];
  for (const name of readdirSync(SOURCE).filter((file) => /^component-\d+\.obj$/.test(file))) {
    const mesh = readObj(path.join(SOURCE, name));
    for (let index = 0; index < mesh.positions.length; index += 180) dots.push([mesh.positions[index], mesh.positions[index + 2]]);
  }
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of dots) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  minX -= 20; maxX += 20; minZ -= 20; maxZ += 20;
  const width = 1600, height = 1000;
  const sx = (x: number) => (x - minX) / (maxX - minX) * (width - 80) + 40;
  const sz = (z: number) => (maxZ - z) / (maxZ - minZ) * (height - 80) + 40;
  const dust = dots.map(([x, z]) => `<circle cx="${sx(x).toFixed(1)}" cy="${sz(z).toFixed(1)}" r="0.7" fill="#2a2a2a"/>`).join("");
  const marks = kept.map((join, index) => {
    const loft = join.lofts[0];
    const x = join.site?.x ?? (loft.sections[0].x1 + loft.sections[0].x2) / 2;
    const z = join.site?.z ?? loft.sections[0].z;
    return `<g><circle cx="${sx(x).toFixed(1)}" cy="${sz(z).toFixed(1)}" r="8" fill="#c77e5f"/><text x="${(sx(x) + 10).toFixed(1)}" y="${(sz(z) - 6).toFixed(1)}" fill="#c77e5f" font-size="16" font-family="Arial">${index + 1}</text></g>`;
  }).join("");
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#000"/>${dust}${marks}</svg>`;
  const png = path.join(BLOCK, "review", "joins-top.png");
  mkdirSync(path.dirname(png), { recursive: true });
  await sharp(Buffer.from(svg)).png().toFile(png);
  await sharp(Buffer.from(svg)).png().toFile(path.join(OUT, "review", "joins-top.png"));
}

async function main() {
  const book = JSON.parse(readFileSync(UNIONS, "utf8")) as { unions: Join[] };
  const joins = book.unions.filter((union) => union.id.startsWith("J") && !union.droppedReason);
  for (const join of joins) {
    join.status = "proposed";
    seat(join);
  }
  const wasm = await loadBooleanKernel();
  const files = readdirSync(SOURCE).filter((name) => /^component-\d+\.obj$/.test(name)).sort();
  const labels = files.map((name) => name.match(/(\d+)/)?.[1] ?? name);
  const originals = new Map<string, { manifold: { volume: () => number; delete: () => void }; volume: number }>();
  const batch: unknown[] = [];
  for (const label of labels) {
    const mesh = readObj(path.join(SOURCE, `component-${label}.obj`));
    const manifold = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    originals.set(label, { manifold, volume: manifold.volume() });
    batch.push(manifold);
  }
  const bridges = new Map<string, { manifold: { volume: () => number; delete: () => void; status: () => string }; volume: number }>();
  for (const join of joins) {
    const mesh = loftMesh(join.lofts[0]);
    const manifold = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    const status = manifold.status();
    if (status !== "NoError") {
      join.applied = false;
      join.droppedReason = `bridge mesh ${status}`;
      manifold.delete();
      console.log(`${join.id} dropped: ${status}`);
      continue;
    }
    bridges.set(join.id, { manifold, volume: manifold.volume() });
    batch.push(manifold);
    console.log(`${join.id} seated, ${manifold.volume().toFixed(1)} cu ft`);
  }
  const united = wasm.Manifold.union(batch as never);
  const status = united.status();
  console.log(`batch ${status}, volume ${united.volume().toFixed(1)}`);
  if (status !== "NoError") throw new Error(`Batch union ${status}`);
  const parts = united.decompose();
  mkdirSync(OUT, { recursive: true });
  for (const name of readdirSync(OUT)) {
    if (/^component-\d+\.obj$/.test(name)) unlinkSync(path.join(OUT, name));
  }
  const claimed = new Set<string>();
  for (const part of parts) {
    const owners: { label: string; volume: number }[] = [];
    for (const [label, original] of originals) {
      const hit = wasm.Manifold.intersection(part, original.manifold as never);
      const volume = hit.volume();
      hit.delete();
      if (volume > 5) owners.push({ label, volume });
    }
    if (!owners.length || part.volume() < 20) {
      part.delete();
      continue;
    }
    owners.sort((a, b) => a.label.localeCompare(b.label));
    const host = owners[0].label;
    const raw = part.getMesh();
    const stride = raw.numProp || 3;
    const count = raw.vertProperties.length / stride;
    const positions = new Float32Array(count * 3);
    for (let index = 0; index < count; index += 1) {
      positions[index * 3] = raw.vertProperties[index * stride];
      positions[index * 3 + 1] = raw.vertProperties[index * stride + 1];
      positions[index * 3 + 2] = raw.vertProperties[index * stride + 2];
    }
    writeObj(path.join(OUT, `component-${host}.obj`), positions, raw.triVerts);
    for (const owner of owners) claimed.add(owner.label);
    console.log(`part ${part.volume().toFixed(1)} -> ${owners.map((owner) => owner.label).join("+")}`);
    part.delete();
  }
  for (const label of labels) {
    if (!claimed.has(label)) copyFileSync(path.join(SOURCE, `component-${label}.obj`), path.join(OUT, `component-${label}.obj`));
  }
  if (readdirSync(SOURCE).includes("floor.obj")) copyFileSync(path.join(SOURCE, "floor.obj"), path.join(OUT, "floor.obj"));
  for (const join of joins) {
    if (!join.droppedReason) join.applied = true;
  }
  writeFileSync(UNIONS, `${JSON.stringify(book, null, 2)}\n`);
  united.delete();
  for (const original of originals.values()) original.manifold.delete();
  for (const bridge of bridges.values()) bridge.manifold.delete();
  const kept = joins.filter((join) => join.applied);
  const dropped = joins.filter((join) => join.droppedReason);
  if (dropped.length) await draw(kept);
  console.log(JSON.stringify({ kept: kept.map((join) => join.id), dropped: dropped.map((join) => ({ id: join.id, reason: join.droppedReason })) }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
