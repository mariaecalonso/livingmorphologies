/**
 * Trail map must keep a 2.35 ft centerline step connected on the 1.25 ft grid.
 * Snapped polylines must merge vertices within 1.5 ft into one component.
 */
import {
  graphComponentCount,
  graphFromSnappedCenterlines,
  rasterizeTrailMap,
  voxelComponentCount,
  TRAIL_CELL_FT,
} from "@/lib/enclosure/centerline-consolidate";

function assert(ok: unknown, message: string) {
  if (!ok) throw new Error(message);
}

const step = {
  radius: 1,
  points: [0, 0, 0, 2.35, 0, 0],
};

const trail = rasterizeTrailMap([step], TRAIL_CELL_FT);
assert(trail.size >= 2, `trail map too small: ${trail.size}`);
assert(voxelComponentCount(trail) === 1, `2.35 ft segment split into ${voxelComponentCount(trail)} trail components`);

const fine = rasterizeTrailMap([step], 0.4);
assert(voxelComponentCount(fine) === 1, `0.4 ft raster split the 2.35 ft segment`);

const merged = graphFromSnappedCenterlines([
  { radius: 1, points: [0, 0, 0, 2.35, 0, 0, 4.7, 0, 0] },
  { radius: 1, points: [2.35, 1.2, 0, 4.7, 1.2, 0] },
], 1.5);
assert(graphComponentCount(merged) === 1, `snapped polylines have ${graphComponentCount(merged)} components`);

console.log(JSON.stringify({
  ok: true,
  trailVoxels: trail.size,
  trailCellFt: TRAIL_CELL_FT,
  snappedNodes: merged.nodes.length,
  snappedEdges: merged.edges.length,
}, null, 2));
