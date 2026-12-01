import { readFileSync } from "node:fs";
import path from "node:path";

export type ReformParameters = {
  voxelSize: number;
  mergeGap: number;
  closeRadius: number;
  thickenRadius: number;
  smoothSigma: number;
  floorThickness: number;
  floorCloseRadius: number;
  junctionRadius: number;
  /** 0 keeps the fixed junctionRadius. */
  junctionScale: number;
  junctionMin: number;
  junctionMax: number;
  /** cubic is the polynomial smooth union. fillet is a rolling-ball close. */
  junctionProfile: "cubic" | "fillet";
  floorOutline: string;
  openRadius: number;
  regularSigma: number;
  pocketMinDepth: number;
  pocketMinMouth: number;
  pocketMaxMouth: number;
  pocketMinHeight: number;
  pocketProtect: number;
  restoreWeight: number;
  restoreRange: number;
  creaseAngle: number;
  creaseIterations: number;
};

export const REFORM_DEFAULTS: ReformParameters = {
  voxelSize: 0.5,
  mergeGap: 1.5,
  closeRadius: 0.75,
  thickenRadius: 0.5,
  smoothSigma: 0.75,
  floorThickness: 0.5,
  floorCloseRadius: 60,
  junctionRadius: 2.5,
  junctionScale: 0,
  junctionMin: 3,
  junctionMax: 14,
  junctionProfile: "cubic",
  floorOutline: "",
  openRadius: 0,
  regularSigma: 0.75,
  pocketMinDepth: 3.5,
  pocketMinMouth: 5,
  pocketMaxMouth: 16,
  pocketMinHeight: 7,
  pocketProtect: 2,
  restoreWeight: 0.6,
  restoreRange: 1.5,
  creaseAngle: 25,
  creaseIterations: 10,
};

export type ChunkCluster = { occupancyId: string };

const ATLAS = path.join(process.cwd(), "data", "interpretation", "decision-atlas.json");

function finite(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function optionalNumber(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** Reads one chunk from the Atlas. An unapproved record still supplies parameters. */
export type ChunkFloorShape = {
  mode: "trim" | "union";
  roomIds: string[];
  cornerRadius: number;
  minPieceArea: number;
};

export function readChunk(chunkId: string): { occupancyIds: string[]; parameters: ReformParameters; parameterSource: string; floorShape: ChunkFloorShape } {
  const atlas = JSON.parse(readFileSync(ATLAS, "utf8")) as {
    rooms?: { roomId?: string; measuredConditions?: { clusters?: { occupancyId?: string }[] }; proposedInterventions?: { id?: string; parameters?: Record<string, unknown>; geometry?: { floorMode?: unknown; cornerRadius?: unknown; minPieceSf?: unknown; roomIds?: unknown } }[] }[];
  };
  const room = atlas.rooms?.find((item) => item.roomId === chunkId);
  if (!room) throw new Error(`The Atlas has no room ${chunkId}.`);
  const occupancyIds = [...new Set((room.measuredConditions?.clusters ?? []).flatMap((cluster) => cluster.occupancyId ? [cluster.occupancyId] : []))];
  if (occupancyIds.length === 0) throw new Error(`${chunkId} has no placed clusters.`);
  const record = room.proposedInterventions?.find((item) => item.id === `${chunkId}:develop-morphology`);
  const stored = record?.parameters ?? {};
  const geometry = record?.geometry ?? {};
  const roomIds = Array.isArray(geometry.roomIds) ? geometry.roomIds.filter((id): id is string => typeof id === "string") : [];
  return {
    occupancyIds,
    parameterSource: record ? `${record.id}` : "defaults",
    floorShape: {
      mode: geometry.floorMode === "union" ? "union" : "trim",
      roomIds,
      cornerRadius: typeof geometry.cornerRadius === "number" && geometry.cornerRadius > 0 ? geometry.cornerRadius : 0,
      minPieceArea: typeof geometry.minPieceSf === "number" && geometry.minPieceSf > 0 ? geometry.minPieceSf : 0,
    },
    parameters: {
      voxelSize: finite(stored.voxelSize, REFORM_DEFAULTS.voxelSize),
      mergeGap: finite(stored.mergeGap, REFORM_DEFAULTS.mergeGap),
      closeRadius: finite(stored.closeRadius, REFORM_DEFAULTS.closeRadius),
      thickenRadius: finite(stored.thickenRadius, REFORM_DEFAULTS.thickenRadius),
      smoothSigma: finite(stored.smoothSigma, REFORM_DEFAULTS.smoothSigma),
      floorThickness: finite(stored.floorThickness, REFORM_DEFAULTS.floorThickness),
      floorCloseRadius: finite(stored.floorCloseRadius, REFORM_DEFAULTS.floorCloseRadius),
      junctionRadius: finite(stored.junctionRadius, REFORM_DEFAULTS.junctionRadius),
      junctionScale: optionalNumber(stored.junctionScale, REFORM_DEFAULTS.junctionScale),
      junctionMin: finite(stored.junctionMin, REFORM_DEFAULTS.junctionMin),
      junctionMax: finite(stored.junctionMax, REFORM_DEFAULTS.junctionMax),
      junctionProfile: stored.junctionProfile === "fillet" ? "fillet" : "cubic",
      floorOutline: typeof stored.floorOutline === "string" ? stored.floorOutline : "",
      openRadius: optionalNumber(stored.openRadius, REFORM_DEFAULTS.openRadius),
      regularSigma: optionalNumber(stored.regularSigma, finite(stored.smoothSigma, REFORM_DEFAULTS.smoothSigma)),
      pocketMinDepth: finite(stored.pocketMinDepth, REFORM_DEFAULTS.pocketMinDepth),
      pocketMinMouth: finite(stored.pocketMinMouth, REFORM_DEFAULTS.pocketMinMouth),
      pocketMaxMouth: finite(stored.pocketMaxMouth, REFORM_DEFAULTS.pocketMaxMouth),
      pocketMinHeight: finite(stored.pocketMinHeight, REFORM_DEFAULTS.pocketMinHeight),
      pocketProtect: finite(stored.pocketProtect, REFORM_DEFAULTS.pocketProtect),
      restoreWeight: optionalNumber(stored.restoreWeight, REFORM_DEFAULTS.restoreWeight),
      restoreRange: finite(stored.restoreRange, REFORM_DEFAULTS.restoreRange),
      creaseAngle: finite(stored.creaseAngle, REFORM_DEFAULTS.creaseAngle),
      creaseIterations: finite(stored.creaseIterations, REFORM_DEFAULTS.creaseIterations),
    },
  };
}
