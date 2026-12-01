/**
 * Which meshes the Architectural Interpretation viewport shows.
 * Provisional mode is the cumulative endorsed model. An unendorsed experiment stays a separate preview.
 */
export type AtlasGeometryMode = "original" | "refined" | "proposed" | "provisional" | "accepted";

export type AtlasRevisionRef = {
  standing: string;
  execution: string;
  meshRef: string | null;
};

export type AtlasGeometrySelection = {
  cumulativeModel: boolean;
  /** Copper preview. Never an endorsed or accepted mesh. */
  experimentMeshRef: string | null;
  acceptedMeshRef: string | null;
};

function previewMesh(revision: AtlasRevisionRef | null) {
  if (!revision?.meshRef || revision.meshRef.startsWith("source:")) return null;
  return revision.meshRef;
}

export function atlasGeometrySelection(input: {
  mode: AtlasGeometryMode;
  revision: AtlasRevisionRef | null;
}): AtlasGeometrySelection {
  if (input.mode === "proposed" || input.mode === "provisional") {
    const revision = input.revision;
    const experimentMeshRef = revision && revision.standing === "provisional" && revision.execution === "experiment"
      ? previewMesh(revision)
      : null;
    return { cumulativeModel: input.mode === "provisional", experimentMeshRef, acceptedMeshRef: null };
  }
  if (input.mode === "accepted") {
    const revision = input.revision;
    const acceptedMeshRef = revision && revision.standing === "accepted" && revision.execution === "production"
      ? previewMesh(revision)
      : null;
    return { cumulativeModel: false, experimentMeshRef: null, acceptedMeshRef };
  }
  return { cumulativeModel: false, experimentMeshRef: null, acceptedMeshRef: null };
}
