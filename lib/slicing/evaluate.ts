import { contoursOf } from "./contours";
import { cuttingFrame } from "./plane";
import { resolveScope } from "./scope";
import type { PlaneSpec, PreviewModel, ScopeRequest, SliceEvaluation } from "./types";
import { unionClosedContours } from "./union";

export function evaluateSlice(model: PreviewModel, scope: ScopeRequest, plane: PlaneSpec, includeContext = true): SliceEvaluation {
  const cut = cuttingFrame(plane, model.anchor);
  const membership = resolveScope(model, scope);
  const byId = new Map(membership.map((item) => [item.id, item]));
  const raw = model.elements.flatMap((element) => {
    const item = byId.get(element.id);
    if (!item || (!includeContext && item.role !== "subject")) return [];
    return contoursOf(element, cut.frame, item);
  });
  const contours = [
    ...unionClosedContours(raw.filter((contour) => contour.closed), cut.frame),
    ...raw.filter((contour) => !contour.closed),
  ];
  return {
    plane: cut.plane,
    membership,
    contours,
    counts: {
      subjectElements: membership.filter((item) => item.role === "subject").length,
      contextElements: membership.filter((item) => item.role === "context").length,
      closedLoops: contours.filter((contour) => contour.closed && !contour.hole).length,
      holes: contours.filter((contour) => contour.hole).length,
      openChains: contours.filter((contour) => !contour.closed).length,
      subjectContours: contours.filter((contour) => contour.role === "subject").length,
      contextContours: contours.filter((contour) => contour.role === "context").length,
    },
  };
}

export function visibleContours(evaluation: SliceEvaluation, showContext: boolean) {
  return showContext ? evaluation.contours : evaluation.contours.filter((contour) => contour.role === "subject");
}
