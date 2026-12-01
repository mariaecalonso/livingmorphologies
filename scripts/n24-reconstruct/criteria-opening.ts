/**
 * Isolated snapshot used only by the N24 reconstruction check.
 * Not imported by the production generator.
 */
import type { ArchitecturalIntentProfile } from "@/lib/skill3/architectural-intent";

/**
 * Opening and enclosure from authored ratings and descriptors.
 * The archetype id is only used by the caller to load the profile.
 * This file does not branch on an archetype name.
 */

type Point = { u: number; v: number; w: number };

export type CriteriaOpening = {
  center: Point;
  neck: Point;
  alongU: number;
  alongV: number;
  sigmaAlong: number;
  sigmaAcross: number;
  sigmaW: number;
  rimScale: number;
  enclosure: number;
  anchorSource: string;
  orientationSource: string;
  readings: {
    openness: number;
    connectivity: number;
    directionality: number;
    centrality: number;
    horizontal: number;
  };
};

function clamp01(value: number) {
  return Math.min(1, Math.max(0, value));
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function ratingUnit(profile: ArchitecturalIntentProfile, group: "formal" | "spatial", id: string) {
  const found = profile[group].criteria.find((criterion) => criterion.id === id);
  return found ? found.rating / 2 : null;
}

/** Modest bias from the authored descriptor words. Ratings stay in charge. */
function descriptorBias(text: string) {
  const source = text.toLowerCase();
  return {
    core: /core|central/.test(source) ? 1 : 0,
    open: /\bopen\b/.test(source) ? 1 : 0,
    enclosed: /enclos|contain|isolat/.test(source) ? 1 : 0,
    directed: /linear|progress|spine|sequential/.test(source) ? 1 : 0,
    horizontal: /plate|horizontal|ground|terrace/.test(source) ? 1 : 0,
    distributed: /distribut/.test(source) ? 1 : 0,
    threshold: /threshold/.test(source) ? 1 : 0,
  };
}

export type AbsencePlate = {
  values: Float32Array;
  size: number;
  z: number;
  persistence: number;
  attractorU: number;
  attractorV: number;
};

/** Largest enclosed empty region on one trail plate. Exterior margin is not a void. */
function largestInterior(values: Float32Array, size: number) {
  const empty = new Uint8Array(values.length);
  for (let index = 0; index < values.length; index += 1) if (values[index] < 0.12) empty[index] = 1;
  const exterior = new Uint8Array(values.length);
  const stack: number[] = [];
  const markExterior = (index: number) => {
    if (index < 0 || index >= empty.length || !empty[index] || exterior[index]) return;
    exterior[index] = 1;
    stack.push(index);
  };
  for (let index = 0; index < size; index += 1) {
    markExterior(index);
    markExterior((size - 1) * size + index);
    markExterior(index * size);
    markExterior(index * size + size - 1);
  }
  while (stack.length) {
    const index = stack.pop() as number;
    const x = index % size;
    const y = (index - x) / size;
    if (x > 0) markExterior(index - 1);
    if (x + 1 < size) markExterior(index + 1);
    if (y > 0) markExterior(index - size);
    if (y + 1 < size) markExterior(index + size);
  }
  const seen = new Uint8Array(values.length);
  let count = 0;
  let u = 0;
  let v = 0;
  for (let start = 0; start < values.length; start += 1) {
    if (!empty[start] || exterior[start] || seen[start]) continue;
    const group: number[] = [];
    const flood = [start];
    seen[start] = 1;
    while (flood.length) {
      const index = flood.pop() as number;
      group.push(index);
      const x = index % size;
      const y = (index - x) / size;
      const step = (next: number) => {
        if (next < 0 || next >= values.length || !empty[next] || exterior[next] || seen[next]) return;
        seen[next] = 1;
        flood.push(next);
      };
      if (x > 0) step(index - 1);
      if (x + 1 < size) step(index + 1);
      if (y > 0) step(index - size);
      if (y + 1 < size) step(index + size);
    }
    if (group.length <= count) continue;
    count = group.length;
    let sumU = 0;
    let sumV = 0;
    for (const index of group) {
      sumU += ((index % size) + 0.5) / size;
      sumV += (Math.floor(index / size) + 0.5) / size;
    }
    u = sumU / group.length;
    v = sumV / group.length;
  }
  return { count, u, v };
}

/**
 * Where the opening sits. Enclosed empty cells come first.
 * Otherwise the center is low trail inside that continuation's occupied footprint.
 */
export function absenceCenterFromPlates(plates: AbsencePlate[]) {
  let u = 0;
  let v = 0;
  let w = 0;
  let weight = 0;
  let cells = 0;
  let used = 0;
  for (const plate of plates) {
    const hole = largestInterior(plate.values, plate.size);
    if (hole.count < 8) continue;
    const gain = (0.4 + 0.6 * plate.persistence) * hole.count;
    u += hole.u * gain;
    v += hole.v * gain;
    w += plate.z * gain;
    weight += gain;
    cells += hole.count;
    used += 1;
  }
  if (weight > 0) {
    return {
      center: { u: u / weight, v: v / weight, w: w / weight },
      source: "interior absence",
      cells,
      plates: used,
    };
  }
  return internalLowTrail(plates);
}

/** Low trail inside the occupied footprint. Used only when no plate encloses a void. */
function internalLowTrail(plates: AbsencePlate[]) {
  const size = plates[0]?.size ?? 1;
  const score = new Float64Array(size * size);
  const height = new Float64Array(size * size);
  let massU = 0;
  let massV = 0;
  let massZ = 0;
  let massWeight = 0;
  let contributed = 0;
  for (const plate of plates) {
    let occupied = 0;
    let occU = 0;
    let occV = 0;
    let occValue = 0;
    for (let index = 0; index < plate.values.length; index += 1) {
      const value = plate.values[index];
      if (value < 0.12) continue;
      occupied += 1;
      occValue += value;
      occU += ((index % size) + 0.5) / size * value;
      occV += (Math.floor(index / size) + 0.5) / size * value;
    }
    if (occupied < 4 || occValue <= 0) continue;
    const meanU = occU / occValue;
    const meanV = occV / occValue;
    const gain = 0.4 + 0.6 * plate.persistence;
    massU += meanU * occValue * gain;
    massV += meanV * occValue * gain;
    massZ += plate.z * occValue * gain;
    massWeight += occValue * gain;
    const near = new Uint8Array(plate.values.length);
    for (let index = 0; index < plate.values.length; index += 1) {
      if (plate.values[index] < 0.12) continue;
      const x = index % size;
      const y = (index - x) / size;
      for (let dy = -2; dy <= 2; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= size) continue;
        for (let dx = -2; dx <= 2; dx += 1) {
          if (dx * dx + dy * dy > 4) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= size) continue;
          near[ny * size + nx] = 1;
        }
      }
    }
    const meanTrail = occValue / occupied;
    let plateScore = 0;
    for (let index = 0; index < plate.values.length; index += 1) {
      if (!near[index]) continue;
      const deficit = meanTrail - plate.values[index];
      if (deficit <= 0.04) continue;
      const cellU = ((index % size) + 0.5) / size;
      const cellV = (Math.floor(index / size) + 0.5) / size;
      const dist = Math.hypot(cellU - meanU, cellV - meanV);
      const sample = deficit * deficit * gain / (0.12 + dist);
      score[index] += sample;
      height[index] += plate.z * sample;
      plateScore += sample;
    }
    if (plateScore > 0) contributed += 1;
  }
  let peak = 0;
  for (let index = 0; index < score.length; index += 1) if (score[index] > peak) peak = score[index];
  if (peak <= 0 || massWeight <= 0) {
    const divisor = massWeight || 1;
    return {
      center: { u: massU / divisor, v: massV / divisor, w: massZ / divisor },
      source: "trail centroid",
      cells: 0,
      plates: 0,
    };
  }
  const cutoff = peak * 0.5;
  let basinU = 0;
  let basinV = 0;
  let basinW = 0;
  let basin = 0;
  let cells = 0;
  for (let index = 0; index < score.length; index += 1) {
    if (score[index] < cutoff) continue;
    basinU += ((index % size) + 0.5) / size * score[index];
    basinV += (Math.floor(index / size) + 0.5) / size * score[index];
    basinW += height[index];
    basin += score[index];
    cells += 1;
  }
  return {
    center: { u: basinU / basin, v: basinV / basin, w: basinW / basin },
    source: "internal low trail",
    cells,
    plates: contributed,
  };
}

/** Dominant plan direction of occupied trail. Used only when the continuation has no flow. */
export function occupiedAxisFromPlates(plates: Pick<AbsencePlate, "values" | "size" | "persistence">[]) {
  let u = 0;
  let v = 0;
  let weight = 0;
  const cells: { u: number; v: number; weight: number }[] = [];
  for (const plate of plates) {
    const gain = 0.4 + 0.6 * plate.persistence;
    for (let index = 0; index < plate.values.length; index += 1) {
      const value = plate.values[index];
      if (value < 0.12) continue;
      const cellU = ((index % plate.size) + 0.5) / plate.size;
      const cellV = (Math.floor(index / plate.size) + 0.5) / plate.size;
      const cellWeight = value * gain;
      u += cellU * cellWeight;
      v += cellV * cellWeight;
      weight += cellWeight;
      cells.push({ u: cellU, v: cellV, weight: cellWeight });
    }
  }
  if (weight <= 0) return { u: 1, v: 0 };
  const meanU = u / weight;
  const meanV = v / weight;
  let uu = 0;
  let vv = 0;
  let uv = 0;
  for (const cell of cells) {
    const du = cell.u - meanU;
    const dv = cell.v - meanV;
    uu += du * du * cell.weight;
    vv += dv * dv * cell.weight;
    uv += du * dv * cell.weight;
  }
  const halfTrace = (uu + vv) / 2;
  const root = Math.sqrt(Math.max(0, halfTrace * halfTrace - (uu * vv - uv * uv)));
  const lambda = halfTrace + root;
  let axisU = uv;
  let axisV = lambda - uu;
  if (Math.hypot(axisU, axisV) < 1e-8) {
    axisU = lambda - vv;
    axisV = uv;
  }
  const length = Math.hypot(axisU, axisV);
  if (length < 1e-8) return { u: 1, v: 0 };
  return { u: axisU / length, v: axisV / length };
}

export function criteriaOpeningFromIntent(
  profile: ArchitecturalIntentProfile,
  mass: Point,
  flow: { u: number; v: number },
  anchor: Point,
  anchorSource: string,
  axis: { u: number; v: number },
): CriteriaOpening {
  const words = descriptorBias(`${profile.formal.descriptor} ${profile.spatial.descriptor}`);
  const openness = ratingUnit(profile, "spatial", "openness") ?? 0.5;
  const connectivity = ratingUnit(profile, "spatial", "connectivity") ?? 0.5;
  const directionality = ratingUnit(profile, "spatial", "directionality") ?? 0;
  const permanence = ratingUnit(profile, "spatial", "spatial-permanence") ?? 0;
  const modularity = ratingUnit(profile, "spatial", "modularity") ?? 0;
  const centrality = ratingUnit(profile, "formal", "centrality") ?? 0;
  const plate = ratingUnit(profile, "formal", "plate-articulation") ?? 0;
  const directed = clamp01(directionality + 0.25 * words.directed);
  const central = clamp01(centrality + 0.35 * words.core);
  const openAmount = clamp01(openness + 0.15 * words.open - 0.2 * words.enclosed);
  const horizontal = clamp01(plate * 0.8 + 0.45 * words.horizontal + 0.25 * words.distributed);
  const enclosure = clamp01((1 - connectivity) * 0.7 + permanence * 0.3 + 0.25 * words.enclosed - 0.15 * words.threshold);
  const center = {
    u: clamp(anchor.u, 0.02, 0.98),
    v: clamp(anchor.v, 0.02, 0.98),
    w: clamp(anchor.w, 0.02, 0.98),
  };
  let alongU = flow.u;
  let alongV = flow.v;
  let length = Math.hypot(alongU, alongV);
  let orientationSource = "continuation flow";
  if (length < 1e-4) {
    alongU = axis.u;
    alongV = axis.v;
    length = Math.hypot(alongU, alongV) || 1;
    orientationSource = "occupied axis";
  }
  alongU /= length;
  alongV /= length;
  const reach = 0.2 + 0.14 * openAmount;
  return {
    center,
    neck: {
      u: (mass.u + center.u) / 2,
      v: (mass.v + center.v) / 2,
      w: (mass.w + center.w) / 2,
    },
    alongU,
    alongV,
    sigmaAlong: clamp(reach * (1 + 0.8 * directed) * (1 - 0.2 * modularity), 0.12, 0.62),
    sigmaAcross: clamp(reach * (1.05 - 0.4 * directed) * (1 + 0.2 * words.distributed), 0.1, 0.42),
    sigmaW: clamp(reach * (1 + 1.1 * central) * (1 - 0.5 * horizontal), 0.12, 0.72),
    rimScale: clamp01(1 - enclosure),
    enclosure,
    anchorSource,
    orientationSource,
    readings: {
      openness: openAmount,
      connectivity,
      directionality: directed,
      centrality: central,
      horizontal,
    },
  };
}

export function sampleCriteriaOpening(opening: CriteriaOpening, u: number, v: number, w: number) {
  const du = u - opening.center.u;
  const dv = v - opening.center.v;
  const dw = w - opening.center.w;
  const along = du * opening.alongU + dv * opening.alongV;
  const across = du * -opening.alongV + dv * opening.alongU;
  const span = (along * along) / (opening.sigmaAlong * opening.sigmaAlong)
    + (across * across) / (opening.sigmaAcross * opening.sigmaAcross)
    + (dw * dw) / (opening.sigmaW * opening.sigmaW);
  return Math.exp(-0.5 * span);
}
