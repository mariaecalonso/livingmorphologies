export type FloorCell = { ix: number; iz: number; y: number };

export type FloorSolid = {
  id: string;
  positions: Float32Array;
  indices: Uint32Array;
  color: string;
  opacity: number;
};

/** Thin floor following sampled cells. The plan is the cell outline, not a bounding rectangle. */
export function floorSolid(id: string, cells: readonly FloorCell[], cellFt: number, offsetFt: number, color: string, opacity: number): FloorSolid {
  const positions = new Float32Array(cells.length * 24);
  const indices = new Uint32Array(cells.length * 36);
  const faces = [
    [0, 1, 2, 2, 3, 0],
    [4, 6, 5, 6, 4, 7],
    [0, 4, 5, 5, 1, 0],
    [1, 5, 6, 6, 2, 1],
    [2, 6, 7, 7, 3, 2],
    [3, 7, 4, 4, 0, 3],
  ];
  cells.forEach((cell, index) => {
    const x0 = cell.ix * cellFt;
    const x1 = x0 + cellFt;
    const z0 = cell.iz * cellFt;
    const z1 = z0 + cellFt;
    const y0 = cell.y + offsetFt;
    const y1 = y0 + 0.45;
    const corners = [
      [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1],
      [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1],
    ];
    const vertex = index * 8;
    corners.forEach((corner, cornerIndex) => {
      positions[(vertex + cornerIndex) * 3] = corner[0];
      positions[(vertex + cornerIndex) * 3 + 1] = corner[1];
      positions[(vertex + cornerIndex) * 3 + 2] = corner[2];
    });
    faces.flat().forEach((corner, cornerIndex) => {
      indices[index * 36 + cornerIndex] = vertex + corner;
    });
  });
  return { id, positions, indices, color, opacity };
}
