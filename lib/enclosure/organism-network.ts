/**
 * Display-only organism network across the void.
 * Growth tubes stay the authority for paths; this thickens them into the
 * rounded trabecular members from the enclosure reference (continuous white
 * struts, soft junctions, open cells) without rewriting locked Primary geometry.
 */

import type { GrowthState, VoidTube } from "./growth";
import { buildRoundTubeMesh } from "./tube-mesh";

/** Map crawl radii onto thinner display branches. */
function displayRadius(radius: number) {
  return Math.min(1.85, Math.max(0.55, radius * 1.35 + 0.22));
}

/**
 * Keep the primary veins and stronger forks so the network stays open and
 * trabecular like the reference — not a solid cloud of flanks and twigs.
 */
function displayPaths(tubes: readonly VoidTube[]) {
  const paths: { points: number[]; radius: number }[] = [];
  for (const tube of tubes) {
    if (tube.points.length < 12) continue;
    /** Main veins ~0.7–0.92, forks ~0.58; drop flank/twig chatter. */
    if (tube.radius < 0.55) continue;
    paths.push({ points: tube.points, radius: displayRadius(tube.radius) });
  }
  return paths;
}

/**
 * Soft junction bulbs so branches meet like the reference network,
 * not as hard T-joints. Cap density so Play stays interactive.
 */
function appendJunctions(
  positions: number[],
  normals: number[],
  along: number[],
  indices: number[],
  growth: GrowthState,
) {
  const count = growth.joinPoints.length / 3;
  if (count === 0) return;
  const stride = Math.max(1, Math.ceil(count / 28));
  for (let join = 0; join < count; join += stride) {
    const x = growth.joinPoints[join * 3];
    const y = growth.joinPoints[join * 3 + 1];
    const z = growth.joinPoints[join * 3 + 2];
    const owner = growth.joinOwner[join] ?? -1;
    const baseR = owner >= 0 && growth.tubes[owner] ? displayRadius(growth.tubes[owner].radius) : 0.95;
    if (baseR < 0.7) continue;
    appendBall(positions, normals, along, indices, x, y, z, baseR * 1.05);
  }
}

function appendBall(
  positions: number[],
  normals: number[],
  along: number[],
  indices: number[],
  x: number,
  y: number,
  z: number,
  radius: number,
) {
  /** Coarse icosphere — enough to read as a soft knuckle at junctions. */
  const rings = 5;
  const slices = 10;
  const start = positions.length / 3;
  for (let ring = 0; ring <= rings; ring += 1) {
    const v = ring / rings;
    const phi = v * Math.PI;
    const sy = Math.cos(phi);
    const sr = Math.sin(phi);
    for (let slice = 0; slice < slices; slice += 1) {
      const u = slice / slices;
      const theta = u * Math.PI * 2;
      const nx = Math.cos(theta) * sr;
      const ny = sy;
      const nz = Math.sin(theta) * sr;
      positions.push(x + nx * radius, y + ny * radius, z + nz * radius);
      normals.push(nx, ny, nz);
      along.push(1);
    }
  }
  for (let ring = 0; ring < rings; ring += 1) {
    for (let slice = 0; slice < slices; slice += 1) {
      const a = start + ring * slices + slice;
      const b = start + ring * slices + ((slice + 1) % slices);
      const c = start + (ring + 1) * slices + slice;
      const d = start + (ring + 1) * slices + ((slice + 1) % slices);
      indices.push(a, c, b, b, c, d);
    }
  }
}

/** Solid white organism network for the void crawl / branch phase. */
export function buildOrganismNetworkMesh(growth: GrowthState) {
  const paths = displayPaths(growth.tubes);
  if (paths.length === 0 && growth.joinPoints.length < 3) return null;
  const mesh = paths.length > 0 ? buildRoundTubeMesh(paths) : null;
  const positions = mesh ? Array.from(mesh.positions) : [];
  const normals = mesh ? Array.from(mesh.normals) : [];
  const along = mesh ? Array.from(mesh.along) : [];
  const indices = mesh ? Array.from(mesh.indices) : [];
  if (growth.joinPoints.length >= 3) {
    appendJunctions(positions, normals, along, indices, growth);
  }
  if (indices.length < 3) return null;
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    along: Float32Array.from(along),
    indices: Uint32Array.from(indices),
  };
}
