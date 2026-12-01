import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";
import { capFaces, writeObj } from "@/lib/interpretation/reformation/extract";
import { loadRefinedMeshes, type ReformMesh } from "@/lib/interpretation/reformation/components";
import type { IsoMesh } from "@/lib/scan/isomesh";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const SOURCE = path.join(BLOCK, "S2a");
const OUT = path.join(BLOCK, "S2a-supports");

const RAISED = [
  { id: "occ-z16--21", component: "03" },
  { id: "occ-z16--22", component: "03" },
  { id: "occ-z43--b", component: "10" },
  { id: "occ-z30--g", component: "09" },
] as const;

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Point = { x: number; y: number; z: number };

function readObj(file: string): Mesh {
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

function asIso(mesh: Mesh): IsoMesh {
  const normals = new Float32Array(mesh.positions.length);
  for (let index = 1; index < normals.length; index += 3) normals[index] = 1;
  return { positions: mesh.positions, indices: mesh.indices, normals, triangles: mesh.indices.length / 3 };
}

function neighborsOf(mesh: Mesh) {
  const count = mesh.positions.length / 3;
  const sets = Array.from({ length: count }, () => new Set<number>());
  const { indices } = mesh;
  for (let face = 0; face < indices.length; face += 3) {
    const a = indices[face];
    const b = indices[face + 1];
    const c = indices[face + 2];
    sets[a].add(b); sets[a].add(c);
    sets[b].add(a); sets[b].add(c);
    sets[c].add(a); sets[c].add(b);
  }
  return sets.map((set) => [...set]);
}

class Hash {
  private readonly cells = new Map<string, Point[]>();
  constructor(private readonly size: number) {}
  add(point: Point) {
    const key = this.key(point.x, point.z);
    const list = this.cells.get(key);
    if (list) list.push(point);
    else this.cells.set(key, [point]);
  }
  near(x: number, z: number, radius: number, accept: (point: Point) => boolean) {
    const reach = Math.ceil(radius / this.size);
    const ix = Math.floor(x / this.size);
    const iz = Math.floor(z / this.size);
    let best = Infinity;
    let hit: Point | null = null;
    for (let dx = -reach; dx <= reach; dx += 1) {
      for (let dz = -reach; dz <= reach; dz += 1) {
        const list = this.cells.get(`${ix + dx}:${iz + dz}`);
        if (!list) continue;
        for (const point of list) {
          if (!accept(point)) continue;
          const distance = Math.hypot(point.x - x, point.z - z);
          if (distance < best) {
            best = distance;
            hit = point;
          }
        }
      }
    }
    return { distance: best, hit };
  }
  private key(x: number, z: number) {
    return `${Math.floor(x / this.size)}:${Math.floor(z / this.size)}`;
  }
}

function slabConnected(mesh: Mesh) {
  const neighbors = neighborsOf(mesh);
  const count = neighbors.length;
  const seen = new Uint8Array(count);
  const stack: number[] = [];
  for (let vertex = 0; vertex < count; vertex += 1) {
    if (mesh.positions[vertex * 3 + 1] > 0.5) continue;
    seen[vertex] = 1;
    stack.push(vertex);
  }
  while (stack.length) {
    const vertex = stack.pop()!;
    for (const other of neighbors[vertex]) {
      if (seen[other]) continue;
      seen[other] = 1;
      stack.push(other);
    }
  }
  return seen;
}

function profileOf(height: number, diameter: number, fillet: number, blend: number, plug: number) {
  const radius = diameter / 2;
  const lower = radius * 1.08;
  const upper = radius * 0.86;
  const foot = lower + fillet;
  const crown = upper + blend;
  const points: [number, number][] = [[0, -0.55], [foot, -0.55]];
  const steps = 10;
  for (let step = 0; step <= steps; step += 1) {
    const angle = -Math.PI / 2 - (step / steps) * (Math.PI / 2);
    points.push([foot + fillet * Math.cos(angle), fillet + fillet * Math.sin(angle)]);
  }
  points.push([upper, height - blend]);
  for (let step = 0; step <= steps; step += 1) {
    const angle = Math.PI - (step / steps) * (Math.PI / 2);
    points.push([crown + blend * Math.cos(angle), height - blend + blend * Math.sin(angle)]);
  }
  points.push([crown, height + plug], [0, height + plug]);
  return points;
}

function sizesFor(height: number) {
  const diameter = height < 8 ? 3.5 : height < 16 ? 4 : 4.5;
  let fillet = Math.min(8, Math.max(3, height * 0.32));
  let blend = Math.min(4, Math.max(2, height * 0.22));
  if (fillet + blend > height - 0.2) {
    const spare = Math.max(0.2, height - 0.2);
    fillet = Math.min(fillet, spare * 0.62);
    blend = spare - fillet;
  }
  return { diameter, fillet, blend };
}

async function main() {
  const catalog = JSON.parse(readFileSync(path.join(SOURCE, "components.json"), "utf8")) as {
    components: { number: number; occupancyIds: string[]; file: string }[];
  };
  const ids = catalog.components.flatMap((component) => component.occupancyIds);
  const refined = new Map(loadRefinedMeshes(ids).map((mesh) => [mesh.id, mesh]));
  const raisedMeshes = RAISED.map((raised) => {
    const mesh = refined.get(raised.id);
    if (!mesh) throw new Error(`${raised.id} is missing from the refined layer.`);
    return mesh;
  });
  const componentFiles = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10"];
  const componentMesh = new Map<string, Mesh>();
  const grounded = new Hash(2);
  for (const label of componentFiles) {
    const mesh = readObj(path.join(SOURCE, `component-${label}.obj`));
    componentMesh.set(label, mesh);
    const connected = slabConnected(mesh);
    for (let vertex = 0; vertex < connected.length; vertex += 1) {
      if (!connected[vertex]) continue;
      const x = mesh.positions[vertex * 3];
      const y = mesh.positions[vertex * 3 + 1];
      const z = mesh.positions[vertex * 3 + 2];
      const close = raisedMeshes.some((cluster) => x >= cluster.minX - 2 && x <= cluster.maxX + 2 && y >= cluster.minY - 2 && y <= cluster.maxY + 2 && z >= cluster.minZ - 2 && z <= cluster.maxZ + 2);
      if (close) grounded.add({ x, y, z });
    }
  }

  const skipped: { cluster: string; reason: string; gap: number; clearHeight: number }[] = [];
  const unsupported: { id: string; component: string; mesh: ReformMesh; clearHeight: number }[] = [];
  for (const raised of RAISED) {
    const mesh = refined.get(raised.id)!;
    let gap = Infinity;
    let nearest = "";
    for (let vertex = 0; vertex < mesh.positions.length; vertex += 3) {
      const y = mesh.positions[vertex + 1];
      if (y > mesh.minY + 6 && vertex % 9 !== 0) continue;
      const x = mesh.positions[vertex];
      const z = mesh.positions[vertex + 2];
      const found = grounded.near(x, z, 1.5, (point) => Math.hypot(point.x - x, point.y - y, point.z - z) <= 1.5);
      if (!found.hit) continue;
      const distance = Math.hypot(found.hit.x - x, found.hit.y - y, found.hit.z - z);
      if (distance < gap) {
        gap = distance;
        nearest = `${found.hit.x.toFixed(1)},${found.hit.y.toFixed(1)},${found.hit.z.toFixed(1)}`;
      }
    }
    const clearHeight = mesh.minY;
    if (gap <= 1.5) {
      skipped.push({
        cluster: raised.id,
        reason: `within ${gap.toFixed(2)} ft of a solid that reaches the slab near ${nearest}`,
        gap,
        clearHeight,
      });
      console.log(JSON.stringify({ cluster: raised.id, supported: true, gap, nearest, clearHeight }));
      continue;
    }
    unsupported.push({ id: raised.id, component: raised.component, mesh, clearHeight });
    console.log(JSON.stringify({ cluster: raised.id, supported: false, gap: Number.isFinite(gap) ? gap : null, clearHeight }));
  }

  const placed: {
    cluster: string;
    component: string;
    x: number;
    y: number;
    z: number;
    height: number;
    diameter: number;
    fillet: number;
    topBlend: number;
  }[] = [];
  const columnsByComponent = new Map<string, typeof placed>();

  for (const cluster of unsupported) {
    const own = new Hash(2);
    for (let vertex = 0; vertex < cluster.mesh.positions.length; vertex += 3) {
      own.add({
        x: cluster.mesh.positions[vertex],
        y: cluster.mesh.positions[vertex + 1],
        z: cluster.mesh.positions[vertex + 2],
      });
    }
    const obstacles = new Hash(2);
    for (const [label, mesh] of componentMesh) {
      for (let vertex = 0; vertex < mesh.positions.length; vertex += 3) {
        const x = mesh.positions[vertex];
        const y = mesh.positions[vertex + 1];
        const z = mesh.positions[vertex + 2];
        if (y < 0.5 || y > cluster.clearHeight - 0.8) continue;
        if (x < cluster.mesh.minX - 30 || x > cluster.mesh.maxX + 30 || z < cluster.mesh.minZ - 30 || z > cluster.mesh.maxZ + 30) continue;
        if (label === cluster.component && own.near(x, z, 1.6, (point) => Math.hypot(point.x - x, point.y - y, point.z - z) <= 1.6).hit) continue;
        obstacles.add({ x, y, z });
      }
    }
    const low: Point[] = [];
    for (let vertex = 0; vertex < cluster.mesh.positions.length; vertex += 3) {
      const y = cluster.mesh.positions[vertex + 1];
      if (y > cluster.clearHeight + 1) continue;
      low.push({ x: cluster.mesh.positions[vertex], y, z: cluster.mesh.positions[vertex + 2] });
    }
    low.sort((a, b) => a.y - b.y);
    let span = 0;
    for (let index = 0; index < low.length; index += 12) {
      for (let other = index + 12; other < low.length; other += 12) {
        span = Math.max(span, Math.hypot(low[index].x - low[other].x, low[index].z - low[other].z));
      }
    }
    const wanted = span < 14 ? 1 : span < 28 ? 2 : 3;
    const seen = new Set<string>();
    const chosen: Point[] = [];
    for (const point of low) {
      if (chosen.length >= wanted) break;
      const key = `${Math.round(point.x)}:${Math.round(point.z)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const sizes = sizesFor(point.y);
      const foot = sizes.diameter / 2 * 1.08 + sizes.fillet;
      const nearest = obstacles.near(point.x, point.z, foot + 1, (obstacle) => obstacle.y > 0.5 && obstacle.y < point.y - 0.5);
      if (nearest.distance < foot + 0.75) continue;
      let narrow = false;
      let width = Infinity;
      for (let turn = 0; turn < 8; turn += 1) {
        const angle = turn * Math.PI / 8;
        const left = ray(obstacles, point, Math.cos(angle), Math.sin(angle));
        const right = ray(obstacles, point, -Math.cos(angle), -Math.sin(angle));
        width = Math.min(width, left + right);
        if (left + right < 8) narrow = true;
      }
      if (narrow) continue;
      if (placed.some((column) => Math.hypot(column.x - point.x, column.z - point.z) < 12)) continue;
      if (chosen.some((column) => Math.hypot(column.x - point.x, column.z - point.z) < 12)) continue;
      chosen.push(point);
      const column = {
        cluster: cluster.id,
        component: cluster.component,
        x: point.x,
        y: 0,
        z: point.z,
        height: point.y,
        diameter: sizes.diameter,
        fillet: sizes.fillet,
        topBlend: sizes.blend,
      };
      placed.push(column);
      const list = columnsByComponent.get(cluster.component);
      if (list) list.push(column);
      else columnsByComponent.set(cluster.component, [column]);
      console.log(JSON.stringify({ placed: cluster.id, x: point.x, z: point.z, height: point.y, diameter: sizes.diameter, width }));
    }
    if (!chosen.length) console.log(JSON.stringify({ cluster: cluster.id, placed: 0, span, wanted }));
  }

  mkdirSync(OUT, { recursive: true });
  for (const label of componentFiles) copyFileSync(path.join(SOURCE, `component-${label}.obj`), path.join(OUT, `component-${label}.obj`));
  copyFileSync(path.join(SOURCE, "floor.obj"), path.join(OUT, "floor.obj"));

  const wasm = await loadBooleanKernel();
  const faceCounts = new Map<string, number>();
  for (const [label, columns] of columnsByComponent) {
    const hostMesh = componentMesh.get(label)!;
    let host = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: hostMesh.positions, triVerts: hostMesh.indices }));
    if (host.status() !== "NoError") throw new Error(`component ${label} is ${host.status()}`);
    for (const column of columns) {
      const cluster = unsupported.find((item) => item.id === column.cluster)!;
      const plug = Math.min(1.2, Math.max(0.35, (cluster.mesh.maxY - column.height) * 0.35));
      const polygon = profileOf(column.height, column.diameter, column.fillet, column.topBlend, plug);
      let solid = wasm.Manifold.revolve([polygon], 40);
      solid = solid.rotate(-90, 0, 0).translate(column.x, 0, column.z);
      solid = solid.smoothOut(50, 0.7).refineToLength(0.45);
      const box = solid.boundingBox();
      console.log(JSON.stringify({
        column: column.cluster,
        min: [box.min[0], box.min[1], box.min[2]],
        max: [box.max[0], box.max[1], box.max[2]],
      }));
      const next = host.add(solid);
      host.delete();
      solid.delete();
      if (next.status() !== "NoError") throw new Error(`union ${column.cluster} is ${next.status()}`);
      host = next;
    }
    const raw = host.getMesh();
    const stride = raw.numProp;
    const count = raw.vertProperties.length / stride;
    const positions = new Float32Array(count * 3);
    for (let vertex = 0; vertex < count; vertex += 1) {
      positions[vertex * 3] = raw.vertProperties[vertex * stride];
      positions[vertex * 3 + 1] = raw.vertProperties[vertex * stride + 1];
      positions[vertex * 3 + 2] = raw.vertProperties[vertex * stride + 2];
    }
    const mesh = { positions, indices: raw.triVerts };
    faceCounts.set(label, mesh.indices.length / 3);
    await writeObj(path.join(OUT, `component-${label}.obj`), asIso(mesh));
    host.delete();
    console.log(JSON.stringify({ wrote: label, faces: mesh.indices.length / 3, manifold: "manifold" }));
  }

  const files = ["floor.obj", ...componentFiles.map((label) => `component-${label}.obj`)];
  let acc: InstanceType<typeof wasm.Manifold> | null = null;
  for (const file of files) {
    const mesh = readObj(path.join(OUT, file));
    const piece = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    if (piece.status() !== "NoError") throw new Error(`${file} is ${piece.status()}`);
    if (!acc) {
      acc = piece;
      continue;
    }
    const next = acc.add(piece);
    acc.delete();
    piece.delete();
    if (next.status() !== "NoError") throw new Error(`chunk union failed at ${file}: ${next.status()}`);
    acc = next;
  }
  if (!acc) throw new Error("empty chunk");
  let chunk = meshFrom(acc);
  acc.delete();
  if (chunk.indices.length / 3 > 600_000) chunk = asMesh(await capFaces(asIso(chunk), 600_000, 0.5));
  const probe = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: chunk.positions, triVerts: chunk.indices }));
  const chunkStatus = probe.status();
  probe.delete();
  await writeObj(path.join(OUT, "chunk.obj"), asIso(chunk));

  const byCluster = new Map<string, typeof placed>();
  for (const column of placed) {
    const list = byCluster.get(column.cluster);
    if (list) list.push(column);
    else byCluster.set(column.cluster, [column]);
  }
  const report = {
    source: "S2a",
    skipped: skipped.map((item) => ({ cluster: item.cluster, reason: item.reason, clearHeight: item.clearHeight })),
    clusters: [...unsupported.map((cluster) => ({
      cluster: cluster.id,
      clearHeight: cluster.clearHeight,
      columns: (byCluster.get(cluster.id) ?? []).map((column) => ({
        position: { x: column.x, y: column.y, z: column.z },
        height: column.height,
        diameter: column.diameter,
      })),
    })), ...skipped.map((item) => ({ cluster: item.cluster, clearHeight: item.clearHeight, columns: [] }))],
  };
  writeFileSync(path.join(OUT, "supports.json"), `${JSON.stringify(report, null, 2)}\n`);
  const nextCatalog = JSON.parse(readFileSync(path.join(SOURCE, "components.json"), "utf8")) as {
    components: { file: string; faces: number }[];
    chunkFile: string;
    chunkFaces: number;
    chunkManifold: string;
  };
  for (const component of nextCatalog.components) {
    const label = component.file.match(/component-(\d+)/)?.[1];
    const faces = label ? faceCounts.get(label) : undefined;
    if (faces) component.faces = faces;
  }
  nextCatalog.chunkFile = "chunk.obj";
  nextCatalog.chunkFaces = chunk.indices.length / 3;
  nextCatalog.chunkManifold = chunkStatus === "NoError" ? "manifold" : chunkStatus;
  writeFileSync(path.join(OUT, "components.json"), `${JSON.stringify(nextCatalog, null, 2)}\n`);
  console.log(JSON.stringify({ chunk: nextCatalog.chunkManifold, faces: nextCatalog.chunkFaces, columns: placed.length }));
}

function ray(obstacles: Hash, origin: Point, dx: number, dz: number) {
  for (let distance = 1; distance <= 40; distance += 0.5) {
    const x = origin.x + dx * distance;
    const z = origin.z + dz * distance;
    const hit = obstacles.near(x, z, 1.4, (point) => Math.hypot(point.x - x, point.z - z) <= 1.4 && point.y > 0.5 && point.y < origin.y - 0.5);
    if (hit.distance <= 1.4) return distance;
  }
  return 40;
}

function meshFrom(manifold: { getMesh(): { numProp: number; vertProperties: Float32Array; triVerts: Uint32Array } }): Mesh {
  const raw = manifold.getMesh();
  const stride = raw.numProp;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let vertex = 0; vertex < count; vertex += 1) {
    positions[vertex * 3] = raw.vertProperties[vertex * stride];
    positions[vertex * 3 + 1] = raw.vertProperties[vertex * stride + 1];
    positions[vertex * 3 + 2] = raw.vertProperties[vertex * stride + 2];
  }
  return { positions, indices: raw.triVerts };
}

function asMesh(mesh: IsoMesh): Mesh {
  return { positions: mesh.positions, indices: mesh.indices };
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
