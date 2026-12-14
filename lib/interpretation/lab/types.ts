/**
 * Chunk lab catalogue. The viewer reads this record and the mesh paths it names.
 * Metrics are optional. Missing metrics stay blank in the panel.
 */

export type PlanPoint = { x: number; z: number };

export type ChunkZone = {
  id: string;
  points: PlanPoint[];
  baseFt?: number;
  heightFt?: number;
};

export type BoundaryStamp = {
  version: string;
  hash: string;
  status: string;
};

export type StageMetrics = {
  partOfBuilding?: string;
  clusters?: string;
  levels?: string;
  floorArea?: string | number;
  entrances?: string | number;
  narrowestRoute?: string;
  resemblance?: string;
  closedSolid?: "yes" | "no" | boolean;
  skinContact?: string;
  checksFailed?: boolean;
  checks?: string;
};

export type SkinMode = "shell" | "ghost" | "off";

export type StageRecord = {
  id: string;
  label: string;
  /** Repo-relative mesh path. Null means the stage has not been built. */
  mesh: string | null;
  caption?: string;
  /** How the enclosure is drawn with this stage. The page does not use this yet. */
  skin?: SkinMode;
  metrics?: StageMetrics;
  /**
   * Smooth, join, and floor stay false. Openings and any fit-to-skin step are true.
   * When omitted, openings and fit-* ids count as boundary-dependent.
   */
  dependsOnBoundary?: boolean;
  /** Boundary used when this mesh was built. Null when the stage does not use the boundary. */
  boundary?: BoundaryStamp | null;
};

export type ChunkRecord = {
  id: string;
  label: string;
  rooms: string[];
  zoneIds: string[];
  clusterIds: string[];
  zones?: ChunkZone[];
  stages: StageRecord[];
  /** Decimated clipped skin, same coordinates as the enclosure stage. */
  skinGhost?: string;
};

export type ChunkCatalogue = {
  contract: "interpretation-lab-chunks-v1";
  site: [number, number][];
  chunks: ChunkRecord[];
};

export const PANEL_FIELDS = [
  ["partOfBuilding", "Part of building"],
  ["clusters", "Clusters"],
  ["levels", "Levels"],
  ["floorArea", "Floor area"],
  ["entrances", "Entrances"],
  ["narrowestRoute", "Narrowest route"],
  ["resemblance", "Resemblance to original clusters"],
  ["closedSolid", "Closed solid"],
  ["skinContact", "Skin contact"],
] as const;
