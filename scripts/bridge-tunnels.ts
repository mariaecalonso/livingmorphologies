/**
 * Overlap of each J bridge with the carve-paths tunnels and door sweeps.
 * Usage: npx tsx scripts/bridge-tunnels.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const SOURCE = path.join(BLOCK, "S2g-fuse-interior-v3");
const UNIONS = path.join(ROOT, "data", "interpretation", "unions.json");
const PATHS = path.join(ROOT, "data", "interpretation", "circulation-paths.json");
const PLAN = path.join(ROOT, "data", "interpretation", "circulation-plan.json");

type Pt = { x: number; z: number };
type Section = { z: number; x1: number; x2: number; top: number };
type Loft = { filletRadius: number; overlap: number; sections: Section[] };
type Join = { id: string; axis?: string; site?: Pt; gap?: number; lofts: Loft[]; status?: string };
type PathItem = { id: string; points: Pt[]; kind?: string };
type Door = { id: string; status?: string; kind?: string; position?: Pt; direction?: Pt; overrideWidth?: number; overrideHeight?: number; route?: string };
type Segment = { id: string; ox: number; oz: number; dx: number; dz: number; length: number; width: number; height: number };

function clearPlane(value: number) {
  for (const plane of [4, 12, 24]) if (Math.abs(value - plane) < 0.08) return plane + 0.15;
  return value;
}

function ringOf(section: Section, radius: number, overlap: number) {
  const x1 = section.x1 - overlap;
  const x2 = section.x2 + overlap;
  const top = clearPlane(section.top);
  const fillet = Math.abs(clearPlane(radius) - radius) < 1e-6 ? radius : radius + 0.15;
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
      const a = at(sectionIndex, point), b = at(sectionIndex, next), c = at(sectionIndex + 1, next), d = at(sectionIndex + 1, point);
      indices.push(a, c, b, a, d, c);
    }
  }
  for (let point = 1; point < count - 1; point += 1) indices.push(0, point, point + 1);
  const last = (rings.length - 1) * count;
  for (let point = 1; point < count - 1; point += 1) indices.push(last, last + point + 1, last + point);
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function archProfile(width: number, height = 12) {
  const y0 = 0.05;
  const half = width / 2;
  const crown = height + 0.05;
  const rise = Math.min(half, Math.max(1, crown - y0 - 1));
  const spring = Math.max(y0 + 0.5, crown - rise);
  const ring: [number, number][] = [[-half, y0], [half, y0], [half, spring]];
  for (let step = 1; step <= 16; step += 1) {
    const angle = Math.PI * (step / 16);
    ring.push([Math.cos(angle) * half, spring + Math.sin(angle) * rise]);
  }
  ring.push([-half, spring]);
  return ring;
}

function simplify(points: Pt[], tolerance: number) {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const mark = (from: number, to: number) => {
    let farthest = from;
    let distance = 0;
    const a = points[from];
    const b = points[to];
    const span = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    for (let index = from + 1; index < to; index += 1) {
      const point = points[index];
      const gap = Math.abs((b.x - a.x) * (a.z - point.z) - (a.x - point.x) * (b.z - a.z)) / span;
      if (gap > distance) { distance = gap; farthest = index; }
    }
    if (distance > tolerance) { keep[farthest] = 1; mark(from, farthest); mark(farthest, to); }
  };
  mark(0, points.length - 1);
  return points.filter((_, index) => keep[index]);
}

function segmentsOf(item: PathItem): Segment[] {
  const width = item.kind === "main" ? 10 : 8;
  const points = simplify(item.points, 1.5);
  const out: Segment[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1];
    const to = points[index];
    let dx = to.x - from.x;
    let dz = to.z - from.z;
    let length = Math.hypot(dx, dz);
    if (length < 0.5) continue;
    dx /= length;
    dz /= length;
    let ox = from.x;
    let oz = from.z;
    if (index === 1) { ox -= dx * 10; oz -= dz * 10; length += 10; }
    else { ox -= dx * (width / 2); oz -= dz * (width / 2); length += width / 2; }
    if (index === points.length - 1) length += 10;
    else length += width / 2;
    out.push({ id: item.id, ox, oz, dx, dz, length, width, height: 12 });
  }
  return out;
}

function clipOpenings(segment: Segment, openings: { x: number; z: number; radius: number }[]): Segment[] {
  const cut: [number, number][] = [];
  for (const opening of openings) {
    const ax = segment.ox - opening.x;
    const az = segment.oz - opening.z;
    const b = 2 * (ax * segment.dx + az * segment.dz);
    const c = ax * ax + az * az - opening.radius * opening.radius;
    const disc = b * b - 4 * c;
    if (disc < 0) continue;
    const root = Math.sqrt(disc);
    const t0 = Math.max(0, (-b - root) / 2);
    const t1 = Math.min(segment.length, (-b + root) / 2);
    if (t1 - t0 > 0.2) cut.push([t0, t1]);
  }
  if (!cut.length) return [segment];
  cut.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const span of cut) {
    const last = merged[merged.length - 1];
    if (last && span[0] <= last[1] + 0.2) last[1] = Math.max(last[1], span[1]);
    else merged.push([span[0], span[1]]);
  }
  const kept: Segment[] = [];
  const emit = (from: number, to: number) => {
    if (to - from < 0.5) return;
    kept.push({ ...segment, ox: segment.ox + segment.dx * from, oz: segment.oz + segment.dz * from, length: to - from });
  };
  let cursor = 0;
  for (const [from, to] of merged) { emit(cursor, from); cursor = to; }
  emit(cursor, segment.length);
  return kept;
}

function segmentBox(segment: Segment) {
  const endX = segment.ox + segment.dx * segment.length;
  const endZ = segment.oz + segment.dz * segment.length;
  const pad = segment.width / 2 + 1;
  return {
    minX: Math.min(segment.ox, endX) - pad,
    maxX: Math.max(segment.ox, endX) + pad,
    minZ: Math.min(segment.oz, endZ) - pad,
    maxZ: Math.max(segment.oz, endZ) + pad,
  };
}

function bridgeBox(loft: Loft) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const section of loft.sections) {
    minX = Math.min(minX, section.x1 - loft.overlap - loft.filletRadius);
    maxX = Math.max(maxX, section.x2 + loft.overlap + loft.filletRadius);
    minZ = Math.min(minZ, section.z);
    maxZ = Math.max(maxZ, section.z);
  }
  return { minX, maxX, minZ, maxZ };
}

function boxesHit(a: { minX: number; maxX: number; minZ: number; maxZ: number }, b: { minX: number; maxX: number; minZ: number; maxZ: number }) {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minZ <= b.maxZ && a.maxZ >= b.minZ;
}

function distToPoly(points: Pt[], x: number, z: number) {
  let best = Infinity;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1];
    const b = points[index];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = dx * dx + dz * dz;
    const t = len < 1e-8 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / len));
    best = Math.min(best, Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t)));
  }
  if (points.length === 1) best = Math.hypot(points[0].x - x, points[0].z - z);
  return best;
}

function polyGap(a: Pt[], b: Pt[]) {
  let best = Infinity;
  for (const point of a) best = Math.min(best, distToPoly(b, point.x, point.z));
  for (const point of b) best = Math.min(best, distToPoly(a, point.x, point.z));
  return best;
}

async function main() {
  const book = JSON.parse(readFileSync(UNIONS, "utf8")) as { unions: Join[] };
  const joins = book.unions.filter((union) => union.id.startsWith("J") && union.status === "proposed" && union.applied !== false && union.lofts?.[0]);
  const pathBook = JSON.parse(readFileSync(PATHS, "utf8")) as { paths: PathItem[] };
  const plan = JSON.parse(readFileSync(PLAN, "utf8")) as { routes: PathItem[]; doors: Door[] };
  const carved = pathBook.paths.filter((item) => item.kind !== "entrance" && item.id !== "P02" && item.id !== "P07" && item.points.length >= 2);
  const doors = plan.doors.filter((door) => door.status !== "removed" && door.kind !== "existing" && door.position && door.direction);
  const existing = plan.doors.filter((door) => door.kind === "existing" && door.position);
  const wasm = await loadBooleanKernel();
  const sections = new Map<string, { extrude: (depth: number) => { transform: (matrix: number[]) => { delete: () => void; volume: () => number }; delete: () => void }; delete: () => void }>();
  const sectionFor = (width: number, height: number) => {
    const key = `${width}x${height}`;
    let section = sections.get(key);
    if (!section) {
      section = new wasm.CrossSection([archProfile(width, height)], "Positive");
      sections.set(key, section);
    }
    return section;
  };
  const tunnelOf = (segments: Segment[]) => {
    let solid: { volume: () => number; delete: () => void; status: () => string } | null = null;
    for (const segment of segments) {
      const section = sectionFor(segment.width, segment.height);
      const prism = section.extrude(segment.length);
      const tool = prism.transform([
        -segment.dz, 0, segment.dx, 0,
        0, 1, 0, 0,
        segment.dx, 0, segment.dz, 0,
        segment.ox, 0, segment.oz, 1,
      ]);
      prism.delete();
      if (!solid) solid = tool;
      else {
        const next = wasm.Manifold.union([solid as never, tool as never]);
        solid.delete();
        tool.delete();
        solid = next;
      }
    }
    return solid;
  };
  const doorSegments: Segment[] = doors.map((door) => {
    const span = Math.hypot(door.direction!.x, door.direction!.z) || 1;
    const dx = door.direction!.x / span;
    const dz = door.direction!.z / span;
    const custom = typeof door.overrideWidth === "number" && typeof door.overrideHeight === "number";
    return { id: door.id, ox: door.position!.x - dx * 20, oz: door.position!.z - dz * 20, dx, dz, length: 40, width: custom ? door.overrideWidth! : 10, height: custom ? door.overrideHeight! : 12 };
  });
  const groups = new Map<string, Segment[]>();
  const openings = existing.map((door) => ({ x: door.position!.x, z: door.position!.z, half: ((door as { width?: number }).width ?? 6) / 2 }));
  for (const item of carved) {
    const width = item.kind === "main" ? 10 : 8;
    groups.set(item.id, segmentsOf(item).flatMap((segment) => clipOpenings(segment, openings.map((opening) => ({ x: opening.x, z: opening.z, radius: opening.half + width / 2 + 10 })))));
  }
  for (const segment of doorSegments) {
    const list = groups.get(segment.id) ?? [];
    list.push(segment);
    groups.set(segment.id, list);
  }
  const tunnels = new Map<string, { solid: NonNullable<ReturnType<typeof tunnelOf>>; box: ReturnType<typeof segmentBox> }>();
  for (const [id, segments] of groups) {
    if (!segments.length) continue;
    const solid = tunnelOf(segments);
    if (!solid) continue;
    const box = segments.map(segmentBox).reduce((total, item) => ({
      minX: Math.min(total.minX, item.minX), maxX: Math.max(total.maxX, item.maxX),
      minZ: Math.min(total.minZ, item.minZ), maxZ: Math.max(total.maxZ, item.maxZ),
    }));
    tunnels.set(id, { solid, box });
  }
  const sourcePts: Pt[] = [];
  const { readdirSync } = await import("node:fs");
  for (const name of readdirSync(SOURCE).filter((file) => /^component-\d+\.obj$/.test(file))) {
    for (const line of readFileSync(path.join(SOURCE, name), "utf8").split("\n")) {
      if (!line.startsWith("v ")) continue;
      const part = line.trim().split(/\s+/);
      const y = Number(part[2]);
      if (y < 0.5 || y > 12) continue;
      if (sourcePts.length % 8 === 0) sourcePts.push({ x: Number(part[1]), z: Number(part[3]) });
    }
  }
  const nearSource = (x: number, z: number) => {
    let best = Infinity;
    for (let index = 0; index < sourcePts.length; index += 1) {
      const d = Math.hypot(sourcePts[index].x - x, sourcePts[index].z - z);
      if (d < best) best = d;
      if (d < 2) return d;
    }
    return best;
  };
  type Hit = { bridge: string; cutter: string; volume: number; fraction: number; x: number; z: number; bridgeOnly: boolean; opening: string };
  const hits: Hit[] = [];
  const bridgeVol = new Map<string, number>();
  const bridgeSolids = new Map<string, { volume: () => number; delete: () => void }>();
  for (const join of joins) {
    const mesh = loftMesh(join.lofts[0]);
    const solid = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    const volume = Math.abs(solid.volume());
    bridgeVol.set(join.id, volume);
    bridgeSolids.set(join.id, solid);
    const box = bridgeBox(join.lofts[0]);
    for (const [id, tunnel] of tunnels) {
      if (!boxesHit(box, tunnel.box)) continue;
      const overlap = wasm.Manifold.intersection(solid as never, tunnel.solid as never);
      const cut = Math.abs(overlap.volume());
      overlap.delete();
      if (cut < 1) continue;
      const x = join.site?.x ?? (box.minX + box.maxX) / 2;
      const z = join.site?.z ?? (box.minZ + box.maxZ) / 2;
      const opening = existing.find((door) => Math.hypot(door.position!.x - x, door.position!.z - z) <= 12);
      hits.push({
        bridge: join.id,
        cutter: id,
        volume: Number(cut.toFixed(1)),
        fraction: Number((cut / volume).toFixed(3)),
        x: Number(x.toFixed(1)),
        z: Number(z.toFixed(1)),
        bridgeOnly: nearSource(x, z) > 3,
        opening: opening?.id ?? "",
      });
    }
    console.log(join.id, volume.toFixed(0));
  }
  const reroutes: { path: string; bridge: string; through: string }[] = [];
  const rerouted = new Set<string>();
  for (const hit of hits) {
    if (!hit.opening || !hit.cutter.startsWith("P")) continue;
    const route = pathBook.paths.find((item) => item.id === hit.cutter);
    const door = existing.find((item) => item.id === hit.opening);
    if (!route || !door?.position) continue;
    if (distToPoly(route.points, door.position.x, door.position.z) <= 4) continue;
    const join = joins.find((item) => item.id === hit.bridge)!;
    const box = bridgeBox(join.lofts[0]);
    const doorPoint = { x: door.position.x, z: door.position.z };
    const next: Pt[] = [];
    let placed = false;
    for (const point of route.points) {
      const inside = point.x >= box.minX && point.x <= box.maxX && point.z >= box.minZ && point.z <= box.maxZ;
      if (inside) {
        if (!placed) { next.push(doorPoint); placed = true; }
      } else next.push(point);
    }
    if (!placed) {
      let cutAt = 0;
      let best = Infinity;
      route.points.forEach((point, index) => {
        const d = Math.hypot(point.x - hit.x, point.z - hit.z);
        if (d < best) { best = d; cutAt = index; }
      });
      next.push(...route.points.slice(0, cutAt), doorPoint, ...route.points.slice(cutAt + 1));
    }
    route.points = next.filter((point, index) => index === 0 || Math.hypot(point.x - next[index - 1].x, point.z - next[index - 1].z) > 0.5);
    const planRoute = plan.routes.find((item) => item.id === route.id);
    if (planRoute) planRoute.points = route.points.map((point) => ({ x: point.x, z: point.z }));
    reroutes.push({ path: route.id, bridge: hit.bridge, through: door.id });
    rerouted.add(`${hit.bridge}|${hit.cutter}`);
  }
  if (reroutes.length) {
    writeFileSync(PATHS, `${JSON.stringify(pathBook, null, 2)}\n`);
    writeFileSync(PLAN, `${JSON.stringify(plan, null, 2)}\n`);
  }
  const remain = hits.filter((hit) => !rerouted.has(`${hit.bridge}|${hit.cutter}`));
  const blocked: { path: string; bridge: string }[] = [];
  for (const join of joins) {
    const box = bridgeBox(join.lofts[0]);
    const cutters = new Set(remain.filter((hit) => hit.bridge === join.id).map((hit) => hit.cutter));
    for (const route of pathBook.paths) {
      if (cutters.has(route.id)) continue;
      if (distToPoly(route.points, (box.minX + box.maxX) / 2, (box.minZ + box.maxZ) / 2) > 2) continue;
      const crosses = route.points.some((point, index) => {
        if (index === 0) return false;
        const prev = route.points[index - 1];
        const steps = Math.ceil(Math.hypot(point.x - prev.x, point.z - prev.z));
        for (let step = 0; step <= steps; step += 1) {
          const x = prev.x + (point.x - prev.x) * step / Math.max(steps, 1);
          const z = prev.z + (point.z - prev.z) * step / Math.max(steps, 1);
          if (x >= box.minX && x <= box.maxX && z >= box.minZ && z <= box.maxZ) return true;
        }
        return false;
      });
      if (crosses) blocked.push({ path: route.id, bridge: join.id });
    }
  }
  const parent = pathBook.paths.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index])));
  for (let a = 0; a < pathBook.paths.length; a += 1) {
    for (let b = a + 1; b < pathBook.paths.length; b += 1) {
      if (polyGap(pathBook.paths[a].points, pathBook.paths[b].points) <= 4) parent[find(b)] = find(a);
    }
  }
  const components = new Map<number, string[]>();
  pathBook.paths.forEach((route, index) => {
    const root = find(index);
    const list = components.get(root) ?? [];
    list.push(route.id);
    components.set(root, list);
  });
  const rows = joins.map((join) => {
    const mine = hits.filter((hit) => hit.bridge === join.id);
    const kept = mine.filter((hit) => !rerouted.has(`${hit.bridge}|${hit.cutter}`));
    const volume = kept.reduce((sum, hit) => sum + hit.volume, 0);
    const bridge = bridgeVol.get(join.id) ?? 1;
    return {
      id: join.id,
      cutters: kept.map((hit) => hit.cutter).join(" ") || "none",
      removed: Number(volume.toFixed(1)),
      fraction: Number((volume / bridge).toFixed(3)),
      reason: kept.length
        ? kept.every((hit) => hit.bridgeOnly)
          ? "doorway through the joined wall"
          : kept.some((hit) => hit.bridgeOnly)
            ? "doorway; path also meets the original wall"
            : "path already crosses the original wall"
        : mine.length
          ? `rerouted ${mine.map((hit) => hit.cutter).join(" ")}`
          : "no tunnel",
    };
  });
  for (const solid of bridgeSolids.values()) solid.delete();
  for (const tunnel of tunnels.values()) tunnel.solid.delete();
  const report = {
    rows,
    conflicts: hits,
    reroutes,
    remainCut: rows.filter((row) => row.removed > 0),
    blocked,
    components: [...components.values()],
    connected: components.size === 1,
  };
  writeFileSync(path.join(BLOCK, "review", "bridge-tunnels.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ conflicts: hits.length, reroutes, remain: report.remainCut.length, blocked, components: report.components.length }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
