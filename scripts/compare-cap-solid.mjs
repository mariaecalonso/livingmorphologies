import { readFileSync } from "node:fs";

function floats(b64) {
  const raw = Buffer.from(b64, "base64");
  return new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
}

function loadHybrid(file) {
  const body = JSON.parse(readFileSync(file, "utf8"));
  const geometry = body.geometry ?? body;
  return floats(geometry.positions);
}

function loadSolid(file, key) {
  const body = JSON.parse(readFileSync(file, "utf8"));
  return floats(body[key].positions);
}

function summarize(name, positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k += 1) {
      min[k] = Math.min(min[k], positions[i + k]);
      max[k] = Math.max(max[k], positions[i + k]);
    }
  }
  console.log(name, { vertices: positions.length / 3, min, max });
}

function nearShare(source, target, limit) {
  const cell = 0.25;
  const bins = new Map();
  for (let i = 0; i < source.length; i += 3) {
    const key = (Math.floor(source[i] / cell) + 512) * 1000000
      + (Math.floor(source[i + 1] / cell) + 512) * 1000
      + (Math.floor(source[i + 2] / cell) + 512);
    const list = bins.get(key);
    if (list) list.push(i);
    else bins.set(key, [i]);
  }
  const limit2 = limit * limit;
  let near = 0;
  const count = target.length / 3;
  for (let v = 0; v < count; v += 1) {
    const i = v * 3;
    const x = target[i];
    const y = target[i + 1];
    const z = target[i + 2];
    const cx = Math.floor(x / cell);
    const cy = Math.floor(y / cell);
    const cz = Math.floor(z / cell);
    let best = Infinity;
    for (let dx = -3; dx <= 3 && best >= limit2; dx += 1) {
      for (let dy = -3; dy <= 3 && best >= limit2; dy += 1) {
        for (let dz = -3; dz <= 3 && best >= limit2; dz += 1) {
          const list = bins.get((cx + dx + 512) * 1000000 + (cy + dy + 512) * 1000 + (cz + dz + 512));
          if (!list) continue;
          for (let n = 0; n < list.length; n += 1) {
            const o = list[n];
            const ox = source[o] - x;
            const oy = source[o + 1] - y;
            const oz = source[o + 2] - z;
            const d = ox * ox + oy * oy + oz * oz;
            if (d < best) best = d;
          }
        }
      }
    }
    if (best < limit2) near += 1;
  }
  console.log(`  ${limit}: ${near}/${count} (${(near / count).toFixed(3)})`);
}

const capped = loadHybrid("data/experiments/criteria-hybrid-capped/vertical-void-351/N24.json");
const original = loadSolid("data/experiments/carved-mass-solidified/vertical-void-351-N24.json", "original");
const repaired = loadSolid("data/experiments/carved-mass-solidified/vertical-void-351-N24.json", "repaired");
summarize("capped", capped);
summarize("original", original);
summarize("repaired", repaired);
console.log("repaired near capped");
nearShare(capped, repaired, 0.5);
nearShare(capped, repaired, 1);
nearShare(capped, repaired, 2);
console.log("original near capped");
nearShare(capped, original, 0.15);
nearShare(capped, original, 0.5);
console.log("repaired near original");
nearShare(original, repaired, 0.15);
nearShare(original, repaired, 0.5);
