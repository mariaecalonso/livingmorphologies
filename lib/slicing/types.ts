/**
 * Slicing geometry types.
 * Input authority remains the Final Enclosed Model.
 * A07 is a preview source only and is never written as that model.
 * Coordinates are site feet: x east, y up, z north.
 */

export const SLICING_AUTHORITY = "skill5-slicing-v1" as const;

export type SliceScope = "whole-building" | "selected-chunks" | "room-program";
export type SliceType = "horizontal" | "vertical";
export type SourceKind = "preview" | "final-enclosed-model";

export type Vec3 = { x: number; y: number; z: number };

export type Bounds = {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
};

export type PlaneSpec = {
  type: SliceType;
  offsetFt: number;
  rotationY: number;
};

export type SlicePlaneRecord = {
  origin: Vec3;
  normal: Vec3;
  rotationY: number;
  offsetFt: number;
};

export type SpatialRegion = { min: Vec3; max: Vec3 };

export type ScopeRequest = {
  scope: SliceScope;
  elementIds?: string[];
  region?: SpatialRegion | null;
  roomId?: string | null;
};

export type MorphElement = {
  id: string;
  zoneId: string;
  programLabel: string;
  /** Cluster meshes use room geometry tests. Slab pieces belong to their zone only. */
  solidKind: "cluster" | "ground-slab";
  positions: Float32Array;
  indices: Uint32Array;
  bounds: Bounds;
  /** Cell footprint of a ground-slab piece. Horizontal cuts trace these cells exactly. */
  plan?: { cellFt: number; y0: number; y1: number; cells: { ix: number; iz: number }[] };
};

export type ZoneVolume = {
  id: string;
  points: { x: number; z: number }[];
  baseFt: number;
  heightFt: number;
};

export type RoomAssociation = { roomId: string; zoneIds: string[] };

export type PreviewModel = {
  sourceKind: "preview";
  assemblyId: string;
  assemblyUpdatedAt: string;
  morphologyContract: string;
  morphologyRef: string;
  sourceRevision: string;
  finalEnclosedModelRevisionId: null;
  units: "foot";
  axes: { x: "east"; y: "up"; z: "north" };
  elements: MorphElement[];
  zones: ZoneVolume[];
  rooms: RoomAssociation[];
  bounds: Bounds;
  anchor: Vec3;
};

export type MembershipReason = "whole" | "selected" | "region" | "zone" | "geometry" | "connection" | "outside";

export type Membership = {
  id: string;
  role: "subject" | "context";
  reason: MembershipReason;
  zoneId: string;
  programLabel: string;
  sharedZone: boolean;
};

export type Contour = {
  /** One source element, or the first contributor when a region is a union. */
  elementId: string;
  /** Every cluster or slab piece that produced this region. */
  sources: string[];
  role: "subject" | "context";
  reason: MembershipReason;
  closed: boolean;
  hole: boolean;
  points: { x: number; y: number; z: number; u: number; v: number }[];
};

export type SliceEvaluation = {
  plane: SlicePlaneRecord;
  membership: Membership[];
  contours: Contour[];
  counts: {
    subjectElements: number;
    contextElements: number;
    closedLoops: number;
    holes: number;
    openChains: number;
    subjectContours: number;
    contextContours: number;
  };
};

export type SliceDefinition = {
  sliceId: string;
  name: string;
  type: SliceType;
  scope: SliceScope;
  elementIds: string[];
  region: SpatialRegion | null;
  roomId: string | null;
  plane: SlicePlaneRecord;
  showContext: boolean;
  sourceKind: SourceKind;
  sourceRevision: string;
  sourceFinalModelRevisionId: null | string;
  assemblyId: string | null;
  createdAt: string;
  updatedAt: string;
  geometryRef: string | null;
  evaluation: {
    subjectElements: number;
    contextElements: number;
    closedLoops: number;
    holes: number;
    openChains: number;
    reasons: Record<string, number>;
  } | null;
};
