/** Recompare one cluster's independent SMOOTH-6 with every stage-3 component. */
import { join } from "node:path";
import { loadPosedCluster, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";
import { compareMeshes, smooth6OfCluster } from "../lib/interpretation/lab/chunk-1-v3/build";

const id = process.argv[2] || "occ-z16--22";

function componentsOf(mesh: Mesh): Mesh[] {
  const count = mesh.positions.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number): number => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) { const next = parent[a]; parent[a] = root; a = next; }
    return root;
  };
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const ra = find(ix[i]);
    const rb = find(ix[i + 1]);
    const rc = find(ix[i + 2]);
    if (ra !== rb) parent[rb] = ra;
    if (find(ix[i]) !== rc) parent[rc] = find(ix[i]);
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < ix.length; i += 3) {
    const root = find(ix[i]);
    const list = groups.get(root);
    if (list) list.push(ix[i], ix[i + 1], ix[i + 2]);
    else groups.set(root, [ix[i], ix[i + 1], ix[i + 2]]);
  }
  const parts: Mesh[] = [];
  for (const faces of groups.values()) {
    if (faces.length < 30) continue;
    const map = new Map<number, number>();
    const positions: number[] = [];
    const indices: number[] = [];
    for (const vertex of faces) {
      let nid = map.get(vertex);
      if (nid === undefined) {
        nid = positions.length / 3;
        map.set(vertex, nid);
        positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
      }
      indices.push(nid);
    }
    parts.push({ positions: Float32Array.from(positions), indices: Uint32Array.from(indices) });
  }
  return parts;
}

const stage3 = readObj(join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v3", "stage-3-smooth.obj"));
const parts = componentsOf(stage3);
console.log(`smooth ${id} against ${parts.length} components`);
const ours = smooth6OfCluster(loadPosedCluster(id));
let best = { index: -1, hausdorff: Infinity, mean: Infinity };
parts.forEach((mesh, index) => {
  const score = compareMeshes(ours, mesh);
  if (score.mean < best.mean) best = { index, hausdorff: score.hausdorff, mean: score.mean };
  if (score.mean < 0.05) console.log(`  component ${index} hausdorff ${score.hausdorff.toFixed(4)} mean ${score.mean.toFixed(4)}`);
});
console.log(`best component ${best.index} hausdorff ${best.hausdorff.toFixed(4)} mean ${best.mean.toFixed(4)}`);
