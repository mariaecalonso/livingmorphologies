/**
 * Display-only organism reveal.
 * Unlike fillEnvelopeReveal, this does NOT force the cluster coat fully visible —
 * cover follows the slime crawl only, so the enclosure grows through the geometry.
 */
import { ENVELOPE_STRIDE, type PorousEnvelope } from "./porous-envelope";

export function fillOrganismReveal(
  envelope: PorousEnvelope,
  step: number,
  cover: Float32Array,
  age: Float32Array,
) {
  const baseCover = envelope.scratchCover;
  const baseAge = envelope.scratchAge;
  const weight = envelope.scratchWeight;
  baseCover.fill(0);
  baseAge.fill(0);
  weight.fill(0);
  const faces = envelope.faceVerts.length / ENVELOPE_STRIDE;
  for (let face = 0; face < faces; face += 1) {
    const amount = envelope.shown[face] ?? 0;
    if (amount < 0.04) continue;
    const born = envelope.shownAt[face] ?? -1;
    const lived = born >= 0 ? Math.min(1, Math.max(0, (step - born) / 46)) : 0;
    const slot = face * ENVELOPE_STRIDE;
    for (let corner = 0; corner < ENVELOPE_STRIDE; corner += 1) {
      const vertex = envelope.faceVerts[slot + corner];
      if (vertex < 0) continue;
      baseCover[vertex] += amount;
      baseAge[vertex] += lived;
      weight[vertex] += 1;
    }
  }
  cover.fill(0);
  age.fill(0);
  const bases = envelope.baseCount;
  /** Write cover on primary verts first, then copy through basis — cheaper than a full dual pass. */
  for (let vertex = 0; vertex < bases; vertex += 1) {
    const scale = weight[vertex] || 0;
    if (scale <= 0) continue;
    cover[vertex] = baseCover[vertex] / scale;
    age[vertex] = baseAge[vertex] / scale;
  }
  for (let vertex = bases; vertex < envelope.vertexCount; vertex += 1) {
    const source = envelope.basis[vertex];
    cover[vertex] = cover[source];
    age[vertex] = age[source];
  }
}
