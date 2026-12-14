import type { Cam } from "../walls-test-2/draw";
import type { Mesh } from "../walls-test-2/load-clusters";

function sub(a: number[], b: number[]) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function dot(a: number[], b: number[]) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a: number[], b: number[]) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function norm(a: number[]) { const L = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / L, a[1] / L, a[2] / L]; }

function vertexNormals(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const n = new Float32Array(p.length);
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const nx = (p[b + 1] - p[a + 1]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c + 1] - p[a + 1]);
    const ny = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2]);
    const nz = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
    n[a] += nx; n[a + 1] += ny; n[a + 2] += nz;
    n[b] += nx; n[b + 1] += ny; n[b + 2] += nz;
    n[c] += nx; n[c + 1] += ny; n[c + 2] += nz;
  }
  return n;
}

function paint(rgb: Buffer, depth: Float32Array, width: number, height: number, cam: Cam, mesh: Mesh, color: [number, number, number], alpha: number, smooth: boolean) {
  const { positions, indices } = mesh;
  const normals = smooth ? vertexNormals(mesh) : null;
  const light = norm([0.32, 0.86, 0.28]);
  const lambertAt = (i: number, face: number[]) => {
    if (!normals) return 0.32 + 0.68 * Math.abs(dot(face, light));
    const n = norm([normals[i], normals[i + 1], normals[i + 2]]);
    if (dot(n, face) < 0) { n[0] *= -1; n[1] *= -1; n[2] *= -1; }
    return 0.32 + 0.68 * Math.abs(dot(n, light));
  };
  const project = (x: number, y: number, z: number) => {
    const rx = x - cam.eye[0], ry = y - cam.eye[1], rz = z - cam.eye[2];
    const sx = rx * cam.right[0] + ry * cam.right[1] + rz * cam.right[2];
    const sy = rx * cam.up[0] + ry * cam.up[1] + rz * cam.up[2];
    const sz = rx * cam.forward[0] + ry * cam.forward[1] + rz * cam.forward[2];
    if (cam.ortho) return { x: cam.cx + sx * cam.scale, y: cam.cy - sy * cam.scale, z: sz, ok: sz > -1e6 };
    if (sz < 0.25) return { x: 0, y: 0, z: sz, ok: false };
    return { x: cam.cx + (sx / sz) * cam.scale, y: cam.cy - (sy / sz) * cam.scale, z: sz, ok: true };
  };
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i] * 3, ib = indices[i + 1] * 3, ic = indices[i + 2] * 3;
    const a = [positions[ia], positions[ia + 1], positions[ia + 2]];
    const b = [positions[ib], positions[ib + 1], positions[ib + 2]];
    const c = [positions[ic], positions[ic + 1], positions[ic + 2]];
    const pa = project(a[0], a[1], a[2]), pb = project(b[0], b[1], b[2]), pc = project(c[0], c[1], c[2]);
    if (!pa.ok || !pb.ok || !pc.ok) continue;
    const face = norm(cross(sub(b, a), sub(c, a)));
    const la = lambertAt(ia, face), lb = lambertAt(ib, face), lc = lambertAt(ic, face);
    const minX = Math.max(0, Math.floor(Math.min(pa.x, pb.x, pc.x)));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(pa.x, pb.x, pc.x)));
    const minY = Math.max(0, Math.floor(Math.min(pa.y, pb.y, pc.y)));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(pa.y, pb.y, pc.y)));
    const area = (pb.x - pa.x) * (pc.y - pa.y) - (pc.x - pa.x) * (pb.y - pa.y);
    if (Math.abs(area) < 1e-5) continue;
    for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= maxX; x += 1) {
      const w0 = ((pb.x - x) * (pc.y - y) - (pc.x - x) * (pb.y - y)) / area;
      const w1 = ((pc.x - x) * (pa.y - y) - (pa.x - x) * (pc.y - y)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 < -0.001 || w1 < -0.001 || w2 < -0.001) continue;
      const z = w0 * pa.z + w1 * pb.z + w2 * pc.z;
      const di = y * width + x;
      if (z >= depth[di]) continue;
      depth[di] = z;
      const lambert = smooth ? w0 * la + w1 * lb + w2 * lc : la;
      const o = di * 3;
      rgb[o] = rgb[o] * (1 - alpha) + color[0] * lambert * alpha;
      rgb[o + 1] = rgb[o + 1] * (1 - alpha) + color[1] * lambert * alpha;
      rgb[o + 2] = rgb[o + 2] * (1 - alpha) + color[2] * lambert * alpha;
    }
  }
}

export function renderShaded(width: number, height: number, cam: Cam, solid: Mesh | null, ghost: Mesh | null, ground: Mesh | null) {
  const rgb = Buffer.alloc(width * height * 3);
  const depth = new Float32Array(width * height);
  depth.fill(1e9);
  if (ground) paint(rgb, depth, width, height, cam, ground, [42, 46, 48], 1, false);
  if (solid) paint(rgb, depth, width, height, cam, solid, [214, 210, 202], 1, true);
  if (ghost) paint(rgb, depth, width, height, cam, ghost, [73, 215, 222], 0.38, true);
  return rgb;
}
