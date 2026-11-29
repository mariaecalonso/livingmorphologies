import { resolveDownstreamPipeline } from "@/lib/skill5/downstream-pipeline";
import type { EnclosureSubstrate } from "./substrate";

/**
 * Future provider.
 * When Architectural Interpretation publishes a complete Current Integrated
 * Architectural Model, build that model's outermost exterior here.
 * Do not read placed clusters, the habitable void, or Site Strategy.
 * Growth stays on EnclosureSubstrate either way.
 * Set `openness` from that model's program, one value per exterior face.
 * Set `span` from where that exterior sits on solid versus open span.
 */
export function interpretedBuildingReady() {
  const pipeline = resolveDownstreamPipeline();
  return pipeline.interpretation.geometryStatus === "complete" && Boolean(pipeline.interpretation.outputGeometryRef);
}

export function buildInterpretedBuildingSubstrate(): EnclosureSubstrate | null {
  return null;
}
