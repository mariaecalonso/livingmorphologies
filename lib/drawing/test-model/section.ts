import { contoursOf } from "@/lib/slicing/contours";
import type { EvaluatedSlice } from "@/lib/slicing/evaluated-slice";
import type { FaceFrame } from "@/lib/skill4/contract";
import type { Membership, MorphElement } from "@/lib/slicing/types";
import { projectToSheet } from "../sheet";
import { buildTestModel, TEST_ASSEMBLY_ID } from "./model";

function frameOf(slice: Pick<EvaluatedSlice, "plane">): FaceFrame {
  return {
    id: "T",
    origin: slice.plane.origin,
    normal: slice.plane.normal,
    u: slice.plane.u,
    v: slice.plane.v,
    extent: { u: 1, v: 1 },
  };
}

function membership(element: MorphElement): Membership {
  return { id: element.id, role: "subject", reason: "whole", zoneId: element.zoneId, programLabel: element.programLabel, sharedZone: false };
}

function ringsOf(element: MorphElement, slice: Pick<EvaluatedSlice, "plane" | "sheet">) {
  return contoursOf(element, frameOf(slice), membership(element)).flatMap((contour) => {
    if (contour.points.length < 2) return [];
    return [{
      closed: contour.closed,
      points: contour.points.map((point) => projectToSheet(point, slice.plane.origin, slice.sheet)),
    }];
  });
}

/** A jump much longer than the wall segments is an opening. It is not stroked shut. */
function splitOpenings(rings: { closed?: boolean; points: { x: number; y: number }[] }[]) {
  return rings.flatMap((ring) => {
    const points = ring.points;
    const closed = ring.closed !== false && points.length >= 3;
    const limit = closed ? points.length : points.length - 1;
    if (limit < 3) return [ring];
    const lengths = Array.from({ length: limit }, (_, index) => {
      const next = points[(index + 1) % points.length];
      const point = points[index];
      return Math.hypot(next.x - point.x, next.y - point.y);
    });
    const median = [...lengths].sort((left, right) => left - right)[Math.floor(lengths.length / 2)] ?? 0;
    const opening = lengths.map((length) => length > Math.max(4.5, median * 1.75));
    if (!opening.some(Boolean)) return [ring];
    const chains: { x: number; y: number }[][] = [];
    let current = [points[0]];
    for (let index = 0; index < limit; index += 1) {
      const next = points[(index + 1) % points.length];
      if (opening[index]) {
        if (current.length > 1) chains.push(current);
        current = [next];
      } else current.push(next);
    }
    if (current.length > 1) chains.push(current);
    return chains.filter((chain) => chain.length > 1).map((chain) => ({ closed: false, points: chain }));
  });
}

/** Sections the test model's enclosure, voids, and curved surfaces on the stored plane. */
export function readTestVerifiedGeometry(slice: Pick<EvaluatedSlice, "assemblyId" | "sourceRevision" | "plane" | "sheet">) {
  const empty = {
    enclosure: { status: "no-verified-enclosure", curves: [] },
    occupied: { status: "no-verified-occupation", regions: [] },
    surfaces: { status: "no-verified-surface", faces: [] },
  };
  if (slice.assemblyId !== TEST_ASSEMBLY_ID) return empty;
  const model = buildTestModel();
  if (model.preview.sourceRevision !== slice.sourceRevision) return empty;
  const enclosure = [];
  const enclosureRings = splitOpenings(ringsOf(model.enclosure, slice));
  if (enclosureRings.length) enclosure.push({ id: model.enclosure.id, rings: enclosureRings });
  const occupied = [];
  for (const voidSpace of model.occupied) {
    const rings = ringsOf(voidSpace.element, slice).filter((ring) => ring.closed);
    if (rings.length) occupied.push({ id: voidSpace.id, use: voidSpace.use, rings });
  }
  const faces = [];
  for (const surface of model.surfaces) {
    const rings = ringsOf(surface.element, slice);
    if (rings.length) faces.push({ id: surface.id, depth: surface.depth, rings });
  }
  return {
    enclosure: { status: enclosure.length ? "verified" : "no-verified-enclosure", curves: enclosure },
    occupied: { status: occupied.length ? "verified" : "no-verified-occupation", regions: occupied },
    surfaces: { status: faces.length ? "verified" : "no-verified-surface", faces },
  };
}
