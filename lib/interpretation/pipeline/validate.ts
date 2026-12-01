import type { ExecutionMode, InterventionCategory, ValidationReport, VoidShellStanding } from "./contracts";
import { isVolumeCategory } from "./contracts";

export function validateForAcceptance(input: {
  instructionId: string;
  category: InterventionCategory;
  mode: ExecutionMode;
  voidStanding: VoidShellStanding;
  geometryGenerated: boolean;
  ownershipUnresolved: boolean;
}): ValidationReport {
  const issues: ValidationReport["issues"] = [{
    code: "area-benchmark",
    severity: "record",
    message: "Approved program areas are reference benchmarks. They do not accept or reject geometry.",
  }];
  const volume = isVolumeCategory(input.category);
  const shellUnverified = input.voidStanding !== "verified";
  if (volume && shellUnverified) {
    issues.push({
      code: "void-shell-unverified",
      severity: input.mode === "experiment" ? "mark-unvalidated" : "block-production",
      message: "The void outer shell is not verified. Experimental geometry stays unvalidated. Production acceptance is blocked.",
    });
  }
  if (input.mode === "experiment") {
    issues.push({
      code: "experimental-execution",
      severity: "mark-unvalidated",
      message: "Experimental execution is not a production result.",
    });
  }
  if (input.ownershipUnresolved) {
    issues.push({
      code: "zone-ownership-unresolved",
      severity: "block-production",
      message: "A zone in this instruction is assigned to more than one room.",
    });
  }
  if (volume && input.mode === "production" && !input.geometryGenerated) {
    issues.push({
      code: "geometry-missing",
      severity: "block-production",
      message: "No geometry was produced. A missing mesh is not treated as a successful result.",
    });
  }
  const blocking = issues.some((issue) => issue.severity === "block-production" || (input.mode === "experiment" && issue.severity === "mark-unvalidated"));
  const productionBlocked = issues.some((issue) => issue.severity === "block-production") || input.mode === "experiment" || (volume && !input.geometryGenerated);
  return {
    contract: "interpretation-pipeline-validation-v1",
    instructionId: input.instructionId,
    mode: input.mode,
    validated: !blocking && !(volume && !input.geometryGenerated),
    experimentAllowed: input.mode === "experiment",
    productionAcceptance: productionBlocked ? "blocked" : "eligible",
    issues,
  };
}

export function productionAcceptanceAllowed(report: ValidationReport): boolean {
  return report.mode === "production" && report.validated && report.productionAcceptance === "eligible";
}
