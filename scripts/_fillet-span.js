const fs = require("fs");
const file = "data/interpretation/three-room-trial-geometry.json";
const j = JSON.parse(fs.readFileSync(file, "utf8"));
const growth = j.elements.filter((item) => String(item.id).startsWith("wall-growth:"));
let tris = 0;
let long = 0;
let maxEdge = 0;
let floor = 0;
let above = 0;
for (const el of growth) {
  tris += el.triangles;
  const bytes = Buffer.from(el.positions, "base64");
  const pos = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const ib = Buffer.from(el.indices, "base64");
  const idx = new Uint32Array(ib.buffer, ib.byteOffset, ib.byteLength / 4);
  for (let i = 1; i < pos.length; i += 3) {
    if (pos[i] < 0.5) floor += 1;
    if (pos[i] > 2) above += 1;
  }
  for (let t = 0; t < idx.length; t += 3) {
    for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
      const ia = idx[t + a] * 3;
      const ibb = idx[t + b] * 3;
      const span = Math.hypot(pos[ia] - pos[ibb], pos[ia + 1] - pos[ibb + 1], pos[ia + 2] - pos[ibb + 2]);
      if (span > maxEdge) maxEdge = span;
      if (span > 1.4) long += 1;
    }
  }
}
console.log({
  bytes: fs.statSync(file).size,
  parts: growth.length,
  tris,
  maxEdge: Number(maxEdge.toFixed(2)),
  edgesOver1_4ft: long,
  floorVerts: floor,
  vertsAbove2: above,
});
