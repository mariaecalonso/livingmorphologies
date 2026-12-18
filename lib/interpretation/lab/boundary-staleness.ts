import type { BoundaryStamp, StageMetrics, StageRecord } from "./types";

/** Stages that must be refit when the boundary config changes. Stored meshes stay in place. */
export function stageUsesBoundary(stage: Pick<StageRecord, "id" | "dependsOnBoundary">) {
  if (stage.dependsOnBoundary === true) return true;
  if (stage.dependsOnBoundary === false) return false;
  return stage.id === "openings" || stage.id === "fit-to-skin" || stage.id.startsWith("fit-");
}

export function stageIsStale(stage: StageRecord, current: BoundaryStamp | null) {
  if (!stageUsesBoundary(stage)) return false;
  if (!stage.mesh) return false;
  const recorded = stage.boundary;
  if (!recorded?.version || !recorded.hash || !current) return true;
  return recorded.version !== current.version || recorded.hash !== current.hash || recorded.status !== current.status;
}

export function sendWarnings(stage: StageRecord, current: BoundaryStamp | null) {
  const warnings: string[] = [];
  const metrics: StageMetrics = stage.metrics ?? {};
  if (metrics.checksFailed === true || metrics.checks === "failed") warnings.push("This stage's checks failed.");
  if (metrics.closedSolid === "no" || metrics.closedSolid === false) warnings.push("This mesh is not closed.");
  const status = stage.boundary?.status ?? (stageUsesBoundary(stage) && stage.mesh ? current?.status : undefined);
  if (status === "stand-in") warnings.push("This stage was built against a stand-in boundary.");
  return warnings;
}

export function boundaryLabel(version: string, status: string) {
  return `fitted to envelope ${version} (${status})`;
}
